// F-02: the Ledger history panel on the Operations request page, opened by the read-only Auditor, checked with axe in
// both themes at 1440 and 320 px. Runs against a live API (sandbox or a Fabric-backed one); the panel's source line is
// checked against the ledger the API reports. GP2_API (default http://127.0.0.1:4000), GP2_AUDITOR, GP2_PASSWORD.
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const API = (process.env.GP2_API || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const AUDITOR = process.env.GP2_AUDITOR || 'auditor1@wethaq.demo';

test('Ledger history panel: Auditor reads it; axe clean in both themes at 1440 and 320 px', async ({ page, request }, info) => {
  test.setTimeout(180_000);
  const login = await request.post(`${API}/api/v1/auth/login`, { data: { email: AUDITOR, password: PASSWORD, portal: 'ops' } });
  expect(login.status(), AUDITOR).toBe(200);
  const token = (await login.json()).token as string;
  const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const list = await (await request.get(`${API}/api/v1/ops/requests`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const requestId = (list.items as { requestId: string }[])[0]?.requestId;
  test.skip(!requestId, 'no request on this ledger yet');

  await page.goto('/portal/ops/login');
  await page.getByLabel('Email').fill(AUDITOR);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 900 });
    await page.goto(`/portal/ops/requests/${requestId}`);
    await page.getByRole('button', { name: 'Read ledger history' }).click();
    const source = page.getByTestId('ledger-history-source');
    await expect(source).toBeVisible({ timeout: 30_000 });
    await expect(source).toContainText(me.ledgerKind === 'fabric' ? 'Read from: Hyperledger Fabric.' : 'local development ledger (not Hyperledger Fabric)');
    await expect(page.getByRole('region', { name: 'Object versions table', exact: true }).getByRole('table')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Ledger operations table', exact: true }).getByRole('table')).toBeVisible();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
      const result = await new AxeBuilder({ page }).include('[aria-labelledby="ledger-history-title"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
      expect(result.violations.map(v => ({ id: v.id, target: v.nodes[0]?.target })), `${width} ${theme}`).toEqual([]);
      const file = info.outputPath(`ledger-history-${width}-${theme}.png`);
      await page.getByRole('region', { name: 'Object versions table', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: file, fullPage: width === 320 });
      await info.attach(`ledger-history-${width}-${theme}`, { path: file, contentType: 'image/png' });
    }
  }
});
