// Phase 03 screens in a browser on the running API (P3-11, P3-12): W-06 raise a need -> M-04 decide (a second
// manager) -> P-01..P-03 coverage and Issue order -> supplier portal S-01..S-03 accept and ship -> W-05 / W-09
// Receive with a damaged unit -> M-05 resolve the discrepancy (CloseShort) -> the order closes. Another supplier
// sees "not available". axe in both themes on each screen. Accounts: p3-demo-accounts.sql (management2, procurement,
// supplier1, supplier2). GP2_PROC_PART: any part (no stock or policy needed).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.GP2_PROC_PART || '';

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
const confirmed = (page: Page) => expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger', { timeout: 30_000 });
const NOTE = 'Browser test: checked against the purchase file';

test.describe.serial('procurement and supplier', () => {
  test.skip(!PART, 'GP2_PROC_PART not set');
  test.setTimeout(120_000);
  let needId = ''; let poId = ''; let shipmentId = '';

  test('W-06: the Warehouse raises a need; M-04: the same account cannot decide, a second manager approves', async ({ page }) => {
    await signIn(page, 'ops', 'dispatcher@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Needs', exact: true }).click();
    await axe(page, 'W-06');
    await page.getByLabel('Part').fill(PART);
    await page.getByLabel('Quantity').fill('3');
    await page.getByRole('button', { name: 'Raise need' }).click();
    await expect(page.getByRole('alert')).toContainText('Give a reason of at least 15 characters.');        // nothing sent
    await page.getByLabel('Reason').fill('Browser test: safety stock for the exercise');
    await page.getByRole('button', { name: 'Raise need' }).click();
    await confirmed(page);
    const open = page.getByRole('link', { name: /^Open PN-/ });
    needId = (await open.textContent())!.replace('Open ', '').trim();
    await signIn(page, 'ops', 'management2@wethaq.demo');
    await page.goto(`/portal/ops/purchase-needs/${needId}`);
    await expect(page.getByTestId('coverage-panel')).toBeVisible();
    await axe(page, 'M-04 decide');
    await page.getByLabel('Decision note').fill(NOTE);
    await page.getByRole('button', { name: 'Approve need' }).click();
    await confirmed(page);
  });

  test('P-01..P-03: Procurement sees the coverage and issues the order', async ({ page }) => {
    await signIn(page, 'ops', 'procurement@wethaq.demo');
    await page.goto(`/portal/ops/purchase-needs/${needId}`);
    await expect(page.getByTestId('coverage-panel')).toContainText('Can be ordered now');
    await axe(page, 'P-02 issue');
    await page.getByLabel('Supplier').selectOption('SUP-1');
    await page.getByLabel('Expected delivery').fill('2020-01-01');
    await page.getByRole('button', { name: 'Issue order' }).click();
    await expect(page.getByRole('alert')).toContainText('The expected date is in the past.');
    await page.getByLabel('Expected delivery').fill('2027-06-30');
    await page.getByRole('button', { name: 'Issue order' }).click();
    await confirmed(page);
    const open = page.getByRole('link', { name: /^Open PO-/ });
    poId = (await open.textContent())!.replace('Open ', '').trim();
    await open.click();
    await expect(page.getByTestId('po-quantities')).toContainText('Not shipped');
    await expect(page.getByTestId('po-history')).toBeVisible();
    await axe(page, 'P-03 order');
  });

  test('S-01..S-03: another supplier cannot see the order; SUP-1 accepts and ships', async ({ page }) => {
    await signIn(page, 'supplier', 'supplier2@wethaq.demo');
    await page.goto(`/portal/supplier/purchase-orders/${poId}`);
    await expect(page.getByText(/not available/i)).toBeVisible();
    await signIn(page, 'supplier', 'supplier1@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Orders', exact: true }).click();
    await expect(page.getByTestId('orders-table')).toContainText(poId);
    await axe(page, 'S-01');
    await page.getByRole('link', { name: poId }).click();
    await axe(page, 'S-02');
    await page.getByRole('button', { name: 'Accept order' }).click();
    await confirmed(page);
    await page.reload();
    await page.getByRole('button', { name: 'Ship' }).click();
    await confirmed(page);
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'My shipments', exact: true }).click();
    const row = page.getByTestId('inbound-table').getByRole('row').filter({ hasText: poId });
    await expect(row).toBeVisible();
    shipmentId = (await row.getByRole('cell').first().textContent())!.trim();
    await axe(page, 'S-04');
  });

  test('W-05 / W-09: the Warehouse receives 2 + 1 damaged; M-05: Management closes the damaged unit short', async ({ page }) => {
    await signIn(page, 'ops', 'dispatcher@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Inbound', exact: true }).click();
    await expect(page.getByTestId('inbound-table')).toContainText(shipmentId);
    await axe(page, 'W-05');
    await page.getByRole('link', { name: shipmentId }).click();
    await page.getByLabel('Accepted', { exact: true }).fill('2');
    await page.getByLabel('Damaged', { exact: true }).fill('1');
    await page.getByRole('button', { name: 'Record receipt' }).click();
    await expect(page.getByRole('alert')).toContainText('Describe the damage or shortage');
    await page.getByLabel('Note on damage or shortage').fill('Browser test: one unit has a cracked housing');
    await axe(page, 'W-09 receive');
    await page.getByRole('button', { name: 'Record receipt' }).click();
    await confirmed(page);
    await signIn(page, 'ops', 'management@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Discrepancies', exact: true }).click();
    const row = page.getByTestId('discrepancies-table').getByRole('row').filter({ hasText: poId });
    await row.getByRole('link', { name: /^DS-/ }).click();
    await axe(page, 'M-05');
    await page.getByRole('radio', { name: /^CloseShort/ }).check();
    await page.getByLabel('Decision note').fill(NOTE);
    await page.getByLabel('Disposition of the damaged units').fill('Browser test: scrapped by the warehouse');
    await page.getByRole('button', { name: 'Resolve' }).click();
    await confirmed(page);
    await page.goto(`/portal/ops/purchase-orders/${poId}`);
    await expect(page.getByRole('heading', { level: 1, name: `Order ${poId}` })).toBeVisible();
    await expect(page.getByText('Closed', { exact: true })).toBeVisible();
  });
});
