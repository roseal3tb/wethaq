// GF E-06: accessibility sweep over every GP2 portal screen a role can open (UI/UX V1 Must screens), on the live API.
// Per screen: axe (WCAG 2.0/2.1/2.2 A+AA, which includes target-size 2.5.8) in light and dark, then the first detail
// page linked from its table, and the checks axe cannot make: reflow at 320 CSS px (no page-level horizontal
// scroll; wide tables may scroll inside their own box, 1.4.10), and a visible focus indicator on the first 6 Tab stops.
// Screens that answer "Not found or not available to you." for the role are skipped (scope, not a defect).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const SCREENS = ['', 'requests', 'requests/new', 'approvals', 'cancellations', 'inventory', 'fulfilment', 'shipments', 'policies', 'purchase-needs',
  'purchase-orders', 'inbound', 'discrepancies', 'assignments', 'forecasts', 'alerts', 'reconciliation', 'settings', 'admin/users', 'audit', 'suppliers', 'carriers', 'catalog'];
const ROLES: [string, string][] = [['unit', 'unita@wethaq.demo'], ['ops', 'management@wethaq.demo'], ['ops', 'dispatcher@wethaq.demo'], ['ops', 'procurement@wethaq.demo'],
  ['ops', 'auditor1@wethaq.demo'], ['ops', 'admin@wethaq.demo'], ['supplier', 'supplier1@wethaq.demo'], ['delivery', 'carrier1@wethaq.demo']];
const NOT_FOUND = 'Not found or not available to you.';

async function axe(page: Page, label: string, out: string[]) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
    const r = await new AxeBuilder({ page }).include('.gp2-root').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    out.push(...r.violations.map(v => `${label} ${theme}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(' ')}`));
  }
  await page.evaluate(() => { localStorage.setItem('wethaq.theme', 'light'); document.documentElement.dataset.theme = 'light'; });
}
// The portal keeps its event stream (SSE) open, so 'networkidle' never comes: wait for the heading and for loading to end.
async function settle(page: Page) {
  await page.locator('.gp2-root h1').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.gp2-root [aria-busy="true"]'), null, { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(400);
}
async function manual(page: Page, label: string, out: string[]) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(150);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (await page.locator('.gp2-root').count()) await axe(page, `${label} 320px`, out);
  if (over > 1) out.push(`${label}: reflow at 320 px overflows the page by ${over} px`);
  await page.setViewportSize(size);
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null; if (!e || e === document.body) return null;
      const s = getComputedStyle(e); const visible = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none');
      return { tag: e.tagName, text: (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 30), visible };
    });
    if (f && !f.visible) out.push(`${label}: Tab stop ${i + 1} (${f.tag} "${f.text}") has no visible focus indicator`);
  }
}

for (const [portal, email] of ROLES) {
  test(`E-06 ${portal} as ${email}`, async ({ page }) => {
    test.setTimeout(600_000);
    const problems: string[] = []; const seen: string[] = [];
    await page.goto(`/portal/${portal}/login`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('operation-center')).toBeVisible();
    for (const s of SCREENS) {
      await page.goto(`/portal/${portal}/${s}`);
      await settle(page);
      if (await page.getByRole('heading', { name: NOT_FOUND }).count()) continue;
      const label = `/portal/${portal}/${s}`; seen.push(label);
      await axe(page, label, problems); await manual(page, label, problems);
      const link = page.locator('.gp2-root main table a[href*="/portal/"]').first();
      if (await link.count()) {
        await link.click(); await settle(page);
        const d = new URL(page.url()).pathname; seen.push(d);
        await axe(page, d, problems); await manual(page, d, problems);
      }
      // The Audit screen holds its views behind tabs (AU-01..AU-03): check each one, not only the first.
      if (s === 'audit') await page.goto(`/portal/${portal}/audit`).then(() => settle(page));
      if (s === 'audit') for (const view of ['Audit log', 'Operation records', 'Integrity findings']) {
        const b = page.getByRole('button', { name: view, exact: true });
        if (!(await b.count())) continue;
        await b.click(); await settle(page);
        const l = `${label}#${view}`; seen.push(l);
        await axe(page, l, problems); await manual(page, l, problems);
      }
    }
    // PR 4: the filter notes only appear with a link from the suppliers/carriers lists. The regular list routes
    // above do not exercise that state, so render each filter explicitly (no write, and no fixture dependent rows).
    if (email === 'management@wethaq.demo') {
      for (const [path, name] of [['purchase-orders?supplierId=SUP-1', 'Clear supplier filter'], ['shipments?carrierId=CAR-1', 'Clear carrier filter']]) {
        await page.goto(`/portal/ops/${path}`); await settle(page);
        await expect(page.getByRole('link', { name })).toBeVisible();
        seen.push(`/portal/ops/${path}`);
        await axe(page, path, problems); await manual(page, path, problems);
      }
    }
    console.log(`${email}: ${seen.length} screens checked: ${seen.join(', ')}`);
    if (problems.length) console.log(problems.join('\n'));
    expect(problems).toEqual([]);
  });
}

// P-05 Forecast Evaluation (UI/UX V1, Must) is served by the GP1 page /forecasts, outside /portal: the same checks on
// the whole page (GP1 has no .gp2-root), signed in with a GP1 account that holds the forecasts permission.
test('E-06 P-05 Forecast Evaluation (GP1 /forecasts) as management@wethaq.demo', async ({ page }) => {
  test.setTimeout(180_000);
  const problems: string[] = [];
  await page.goto('/login');
  await page.getByLabel('Email address').fill('management@wethaq.demo');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in to Wethaq' }).click();
  await page.waitForURL(u => !u.pathname.endsWith('/login'));
  await page.goto('/forecasts');
  await page.locator('h1').first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
    // GP1 pages animate text colour on a theme change (appearance.css); measure the settled colours, not a frame mid-transition
    await page.waitForTimeout(800);
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    problems.push(...r.violations.map(v => `/forecasts ${theme}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(' ')}`));
  }
  await page.evaluate(() => { localStorage.setItem('wethaq.theme', 'light'); document.documentElement.dataset.theme = 'light'; });
  await manual(page, '/forecasts', problems);
  console.log(`P-05 /forecasts checked; heading: ${await page.locator('h1').first().textContent()}`);
  if (problems.length) console.log(problems.join('\n'));
  expect(problems).toEqual([]);
});
