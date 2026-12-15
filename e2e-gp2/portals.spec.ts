// P0-19 portal foundations in a browser: portal sign-in with roles, WRONG portal, Operation Center, the
// Management void with the operation status card (UI-AC-01/03), the same 404 text (UI-AC-05), and axe.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const STUCK = (process.env.GP2_STUCK || '').split(',').filter(Boolean);

async function signIn(page: Page, portal: string, email: string) {
  await page.goto(`/portal/${portal}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
async function axe(page: Page, label: string) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
    const r = await new AxeBuilder({ page }).include('.gp2-root').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(r.violations.map(v => `${label} ${theme}: ${v.id} (${v.nodes.length})`)).toEqual([]);
  }
  await page.evaluate(() => { localStorage.setItem('wethaq.theme', 'light'); document.documentElement.dataset.theme = 'light'; });
}

test('portal chooser and sign-in pages pass axe', async ({ page }) => {
  await page.goto('/portal');
  await expect(page.getByRole('heading', { name: 'Wethaq portals' })).toBeVisible();
  await axe(page, '/portal');
  await page.getByRole('link', { name: /Unit portal/ }).click();
  await expect(page.getByRole('heading', { name: 'Unit portal' })).toBeVisible();
  await axe(page, '/portal/unit/login');
});

test('an account without a role in the portal is refused with the role message', async ({ page }) => {
  await signIn(page, 'ops', 'unit@wethaq.demo');
  await expect(page.getByTestId('error-banner')).toContainText('Your role cannot perform this action.');
  await expect(page).toHaveURL(/\/portal\/ops\/login$/);
});

test('a unit user sees their portal, the Operation Center, and the same 404 for another portal page', async ({ page }) => {
  await signIn(page, 'unit', 'unit@wethaq.demo');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('Requester · LOC-DS')).toBeVisible();
  await expect(page.getByTestId('operation-center')).toBeVisible();
  await expect(page.getByText('Live')).toBeVisible();
  await axe(page, '/portal/unit');
  await page.goto('/portal/unit/reconciliation');
  await expect(page.getByRole('heading', { name: 'Not found or not available to you.' })).toBeVisible();
  await page.goto('/portal/ops');
  await expect(page).toHaveURL(/\/portal\/ops\/login$/);                  // the unit token is not an ops session
});

test('Management voids a stuck operation: one operation for a double click, status card until confirmed', async ({ page }) => {
  test.skip(STUCK.length === 0, 'GP2_STUCK not set');
  await signIn(page, 'ops', 'management@wethaq.demo');
  await page.getByRole('link', { name: 'Reconciliation' }).click();
  const row = page.getByRole('row').filter({ hasText: STUCK[0] });
  await expect(row).toBeVisible();
  await axe(page, '/portal/ops/reconciliation');
  await row.getByRole('button', { name: 'Void…' }).click();
  await page.getByLabel('Reason (10–500 characters)').fill('Browser test: the ledger did not answer for this operation');
  const submit = page.getByRole('button', { name: 'Void operation' });
  await submit.dblclick();
  const card = page.getByTestId('operation-status');
  await expect(card).toContainText(/Waiting for ledger confirmation|Confirmed on ledger/);
  await expect(card).toContainText('Confirmed on ledger', { timeout: 15_000 });
  await expect(card).toContainText('Recorded on ledger');
  await axe(page, '/portal/ops/reconciliation (after void)');
  // The double click made one operation (UI-AC-03): the Operation Center of the API lists one void for the target.
  const token = await page.evaluate(() => sessionStorage.getItem('wethaq.gp2.ops'));
  const res = await page.request.get('/api/v1/ops/operations?mine=true', { headers: { Authorization: `Bearer ${token}` } });
  const voids = (await res.json()).items.filter((i: { ref?: { id: string } }) => i.ref?.id === STUCK[0]);
  expect(voids).toHaveLength(1);
  // The target is gone from the list (it is still open locally until its process follows it up: Check says so).
  await page.getByRole('button', { name: 'Close' }).click();
});

test('Check reports the ledger outcome, or which process still follows the operation', async ({ page }) => {
  test.skip(STUCK.length < 2, 'GP2_STUCK needs two ids');
  await signIn(page, 'ops', 'management@wethaq.demo');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.goto('/portal/ops/reconciliation');
  const row = page.getByRole('row').filter({ hasText: STUCK[1] });
  await row.getByRole('button', { name: 'Check' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Checked|Still being followed/ })).toBeVisible();
});
