// FR-AI-08 in a browser (PR #53): a part with no approved demand and no group gets "No forecast" and asks for a
// documented manual estimate; Procurement records one (form checks first), it is listed with its basis, and the part
// says it is used from the next run. axe in both themes. Needs a GP2 install with the seeded demo accounts and the
// forecast service running (it authorizes SP-001 for LOC-DS through the API). Never run against the team database.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const API = `${(process.env.GP2_API || 'http://127.0.0.1:4000').replace(/\/+$/, '')}/api/v1`;
async function apiLogin(email: string) { for (let i = 0; i < 10; i++) { const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD, portal: 'ops' }) }); if (r.status === 429) { await new Promise(s => setTimeout(s, 10000)); continue; } return (await r.json()).token as string; } throw new Error('login'); }
async function axe(page: Page, label: string) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
    const r = await new AxeBuilder({ page }).include('.gp2-root').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(r.violations.map(v => `${label} ${theme}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target}`)).toEqual([]);
  }
}
test('FR-AI-08: the forecast page asks for, records and shows a documented manual estimate (axe in both themes)', async ({ page }) => {
  test.setTimeout(240_000);
  const mgt = await apiLogin('management@wethaq.demo'); const wh = await apiLogin('dispatcher@wethaq.demo');
  const h = (t: string) => ({ Authorization: `Bearer ${t}`, 'content-type': 'application/json', 'Idempotency-Key': crypto.randomUUID() });
  const pol = await fetch(`${API}/ops/policies/LOC-DS/SP-001`, { method: 'PUT', headers: h(mgt), body: JSON.stringify({ authorized: true, monthlyQuota: 50, validFrom: '2026-01-01' }) });
  expect(pol.status).toBe(200);
  await new Promise(s => setTimeout(s, 3000));
  const run = await fetch(`${API}/ops/forecasts/runs`, { method: 'POST', headers: h(wh) });
  expect([202, 409]).toContain(run.status);
  for (let i = 0; i < 60; i++) { const f = await (await fetch(`${API}/ops/forecasts?partId=SP-001`, { headers: h(wh) })).json(); if (f.items?.[0]?.manualEstimateNeeded) break; await new Promise(s => setTimeout(s, 2000)); }
  await page.goto('/portal/ops/login');
  await page.getByLabel('Email').fill('procurement@wethaq.demo'); await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.goto('/portal/ops/forecasts');
  await expect(page.getByTestId('needs-estimate-SP-001')).toHaveText(/Needs a documented manual estimate/);
  const panel = page.getByTestId('manual-estimates');
  await expect(panel.getByRole('heading', { name: 'Manual estimates (new parts)' })).toBeVisible();
  await axe(page, 'forecasts with manual-estimate form');
  await panel.getByRole('button', { name: 'Record estimate' }).click();
  await expect(panel.getByRole('alert')).toContainText('Choose a part.');
  await panel.getByLabel('Part').selectOption('SP-001');
  await panel.getByLabel('Estimate per month').fill('3'); await panel.getByLabel('Lowest likely').fill('4'); await panel.getByLabel('Highest likely').fill('6');
  await panel.getByLabel('Basis').fill('Fleet engineer expects about three a month');
  await panel.getByRole('button', { name: 'Record estimate' }).click();
  await expect(panel.getByRole('alert')).toContainText('The range must contain the estimate');
  await panel.getByLabel('Lowest likely').fill('1');
  await panel.getByRole('button', { name: 'Record estimate' }).click();
  await expect(panel.getByRole('status')).toContainText('Estimate for SP-001 recorded');
  await expect(page.getByTestId('manual-estimates-table')).toContainText('Fleet engineer expects about three a month');
  await expect(page.getByTestId('needs-estimate-SP-001')).toHaveText(/Manual estimate recorded; used from the next run/);
  await axe(page, 'forecasts after recording');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
});
