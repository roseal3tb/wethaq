// Phase 05 screens in a browser on the running API (P5-06): P-04 the Warehouse runs a forecast -> the forecast service
// computes it -> P-05 the run with its sha256 checked again -> W-07 the alert for GP2_FORECAST_PART -> convert once to a
// purchase need, then the button is off. Management sees no run button and no convert form. axe in both themes.
// Needs the forecast service: GP2_FORECAST_DIR (forecast-service) and DATABASE_URL in the environment. The part must
// be requestable with an inventory position below its forecast (e2e-p5.mjs leaves SP-075 so).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.GP2_FORECAST_PART || 'SP-075';
const FORECAST_DIR = process.env.GP2_FORECAST_DIR || '';

async function signIn(page: Page, portal: string, email: string) {
  await page.goto(`/portal/${portal}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}
async function axe(page: Page, label: string) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
    const r = await new AxeBuilder({ page }).include('.gp2-root').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(r.violations.map(v => `${label} ${theme}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target}`)).toEqual([]);
  }
  await page.evaluate(() => { localStorage.setItem('wethaq.theme', 'light'); document.documentElement.dataset.theme = 'light'; });
}

test.describe.configure({ mode: 'serial' });
test.skip(!FORECAST_DIR, 'GP2_FORECAST_DIR is not set');

test('P-04 / P-05: the Warehouse runs a forecast and sees the run with its sha256 checked', async ({ page }) => {
  await signIn(page, 'ops', 'dispatcher@wethaq.demo');
  await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Forecasts' }).click();
  await expect(page.getByRole('heading', { name: 'Forecasts', level: 1 })).toBeVisible();
  await expect(page.getByTestId('forecasts-table')).toBeVisible();
  await axe(page, 'P-04');
  await page.getByRole('button', { name: 'Run forecast now' }).click();
  const queued = page.getByRole('button', { name: /^Run FR-\d{4}-\d{6} is (queued|running)/ });
  await expect(queued).toBeVisible();
  const runId = /FR-\d{4}-\d{6}/.exec((await queued.textContent()) ?? '')![0];
  execFileSync('python3', ['-m', 'wethaq_forecast.service', '--once', '--no-monthly'], { cwd: FORECAST_DIR, env: process.env });
  await expect(page.getByTestId('forecast-run')).toContainText(runId, { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Run forecast now' })).toBeEnabled();
  const row = page.getByTestId('forecasts-table').getByRole('row').filter({ hasText: PART });
  await expect(row).toContainText('Valid');
  await page.getByTestId('forecast-run').getByRole('link', { name: runId }).click();
  await expect(page.getByRole('heading', { name: `Forecast run ${runId}` })).toBeVisible();
  await expect(page.getByTestId('run-verification')).toContainText('Stored values match the SHA-256');
  await expect(page.getByTestId('run-facts')).toContainText('succeeded');
  await axe(page, 'P-05');
});

test('W-07: the alert for the part is converted once to a purchase need', async ({ page }) => {
  await signIn(page, 'ops', 'dispatcher@wethaq.demo');
  await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Alerts' }).click();
  await expect(page.getByRole('heading', { name: 'Forecast alerts' })).toBeVisible();
  const row = page.getByTestId('alerts-table').getByRole('row').filter({ hasText: PART });
  await expect(row).toHaveCount(1, { timeout: 15_000 });                     // one open alert per part (AI-T5)
  await axe(page, 'W-07');
  await row.getByRole('link', { name: /^FA-/ }).click();
  await expect(page.getByRole('heading', { name: /^Alert FA-/ })).toBeVisible();
  await expect(page.getByTestId('alert-conversion')).toHaveText('Not converted');
  await expect(page.getByLabel('Quantity')).not.toHaveValue('');
  await axe(page, 'W-07 alert');
  await page.getByRole('button', { name: 'Convert to purchase need' }).click();
  await expect(page.getByRole('alert')).toContainText('at least 15');          // a reason is required
  await page.getByLabel('Reason').fill('Forecast shortage during the lead time');
  await page.getByRole('button', { name: 'Convert to purchase need' }).click();
  await expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger', { timeout: 30_000 });
  await expect(page.getByTestId('alert-conversion')).toContainText(/PN-\d{4}-\d{6} \(Raised\)/, { timeout: 15_000 });
  await page.reload();
  await expect(page.getByTestId('convert-blocked')).toContainText('Already converted to PN-');
  await expect(page.getByRole('button', { name: 'Convert to purchase need' })).toBeDisabled();
});

test('Management sees forecasts and alerts but cannot run a forecast or convert (BR-14)', async ({ page }) => {
  await signIn(page, 'ops', 'management@wethaq.demo');
  await page.goto('/portal/ops/forecasts');
  await expect(page.getByRole('heading', { name: 'Forecasts', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run forecast now' })).toHaveCount(0);
  await page.goto('/portal/ops/alerts');
  // The alert of PART from the W-07 test (open, converted): the test needs no closed alert left by another fixture.
  const row = page.getByTestId('alerts-table').getByRole('row').filter({ hasText: PART });
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  await row.getByRole('link', { name: /^FA-/ }).click();
  await expect(page.getByRole('heading', { name: /^Alert FA-/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Convert to a purchase need' })).toHaveCount(0);
});
