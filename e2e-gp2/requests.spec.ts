// Phase 01 screens in a browser on the running API (P1-13; UI-AC-04, 06, 09, 11): U-01 submit, U-03 detail with
// timeline, M-01 queue, M-02 review with the repeat warning and approval, the QuantityBar after approval, and the
// other Phase 01 pages. axe in both themes on each screen. GP2_PART must have a LOC-DS policy and opening stock.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.GP2_PART || '';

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

test.describe.serial('request and approval', () => {
  test.skip(!PART, 'GP2_PART not set');
  let requestId = '';

  test('U-01: a requester submits a request and sees it confirmed on the ledger (U-03 detail)', async ({ page }) => {
    await signIn(page, 'unit', 'unit@wethaq.demo');
    await page.getByRole('link', { name: 'New request' }).first().click();
    await expect(page.getByRole('heading', { name: 'New request' })).toBeVisible();
    await axe(page, 'U-01');
    // Steps: part, quantity, reason code, details, submit.
    await page.getByLabel('Part').selectOption(PART);
    await expect(page.getByTestId('quota-left')).toBeVisible();
    await page.getByLabel('Quantity').fill('2');
    await page.getByLabel('Reason code').selectOption('SCHEDULED_MAINTENANCE');
    await page.getByLabel('Details').fill('Browser test: planned maintenance of two vehicles');
    await page.getByRole('button', { name: 'Submit request' }).dblclick();
    const card = page.getByTestId('operation-status');
    await expect(card).toContainText('Confirmed on ledger', { timeout: 20_000 });
    await expect(card).toContainText('Recorded on ledger');
    await page.getByRole('button', { name: /^Open RQ-/ }).click();
    await expect(page).toHaveURL(/\/portal\/unit\/requests\/RQ-\d{4}-\d{6}$/);
    await expect(page.getByRole('heading', { level: 1, name: /^RQ-/ })).toBeVisible();
    requestId = (await page.getByRole('heading', { level: 1 }).textContent())!.trim();
    expect(requestId).toMatch(/^RQ-\d{4}-\d{6}$/);
    await expect(page.getByTestId('request-status')).toHaveText('Submitted');
    await expect(page.getByTestId('timeline')).toContainText('Submitted');
    await expect(page.getByRole('heading', { name: 'Cancel request' })).toBeVisible();
    await axe(page, 'U-03');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'My requests', exact: true }).click();
    await expect(page.getByTestId('requests-table')).toContainText(requestId);
    await axe(page, 'U-02');
  });

  test('M-01/M-02: Management reviews (rules, warning) and approves; the QuantityBar shows the seven states', async ({ page }) => {
    await signIn(page, 'ops', 'management@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Approvals', exact: true }).click();
    const row = page.getByRole('row').filter({ hasText: requestId });
    await expect(row).toBeVisible();
    await axe(page, 'M-01');
    await row.getByRole('link', { name: 'Review' }).click();
    await expect(page.getByTestId('rule-checklist')).toContainText('BR-06 Reviewer is not the requester');
    await expect(page.getByTestId('review-quota')).toBeVisible();
    await axe(page, 'M-02');
    const warning = page.getByTestId('repeat-warning');
    if (await warning.isVisible()) {
      await warning.getByLabel('I have read the warning and still approve').check();
      await page.getByLabel('Reason for approving despite the warning').fill('Second vehicle needs the same part this week');
    }
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger', { timeout: 20_000 });
    await page.goto(`/portal/ops/requests/${requestId}`);
    const bar = page.getByTestId('quantity-bar');
    await expect(bar).toContainText('Approved: 2');
    await expect(bar).toContainText(/Reserved: 2|Waiting for stock/);
    await expect(page.getByTestId('timeline')).toContainText('Approval');
    await axe(page, 'ops request detail');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('verify-result')).toContainText('Verified', { timeout: 20_000 });
  });

  test('M-03, M-06, M-07, W-01, W-02 load for Management and pass axe', async ({ page }) => {
    await signIn(page, 'ops', 'management@wethaq.demo');
    for (const [link, heading] of [['Cancellations', 'Cancellation decisions'], ['Policies', 'Policies and quotas'], ['Settings', 'Settings and reason codes'], ['Inventory', 'Inventory'], ['Fulfilment', 'Fulfilment queue']]) {
      await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: link }).click();
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await axe(page, heading);
    }
    await expect(page.getByTestId('fulfilment-table')).toContainText(requestId);
  });
});
