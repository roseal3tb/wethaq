// Steps 8 and 9 of the installation guide, only through the screens and without reloading a page: first set-up, then one
// request from submission to receipt. Run it on a new, disposable installation (it writes permanent ledger records):
//   GP2_GUIDE_PART=SP-004 GP2_PASSWORD=... npx playwright test -c playwright.gp2.config.ts guide-cycle --trace off
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env.GP2_PASSWORD || '';
const PART = process.env.GP2_GUIDE_PART || '';

async function signIn(page: Page, portal: string, email: string) {
  await page.context().clearCookies();
  await page.goto(`/portal/${portal}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
}
const open = (page: Page, name: string) => page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name, exact: true }).click();
const confirmed = (page: Page) => expect(page.getByTestId('operation-status').last()).toContainText('Confirmed on ledger', { timeout: 30_000 });
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

test.describe.serial('installation guide, steps 8 and 9', () => {
  test.skip(!PART || !PASSWORD, 'GP2_GUIDE_PART / GP2_PASSWORD not set');
  test.setTimeout(90_000);
  let requestId = ''; let shipmentId = '';

  test('8.1 and 8.2: Management sets the warehouse and a policy', async ({ page }) => {
    await signIn(page, 'ops', 'management@wethaq.demo');
    await open(page, 'Settings');
    await page.getByLabel('Warehouse location').fill('LOC-CW');
    await press(page, 'Set warehouse');
    await confirmed(page);
    await open(page, 'Policies');
    await press(page, 'New policy');
    await page.getByLabel('Unit', { exact: true }).fill('LOC-DS');
    await page.getByLabel('Part', { exact: true }).fill(PART);
    await page.getByLabel('Monthly quota').fill('10');
    await press(page, 'Save policy');
    await confirmed(page);
  });

  test('8.3: the Warehouse registers the opening stock', async ({ page }) => {
    await signIn(page, 'ops', 'planner@wethaq.demo');
    await open(page, 'Inventory');
    await page.locator('#os-part').fill(PART);
    await page.locator('#os-loc').fill('LOC-CW');
    await page.locator('#os-qty').fill('5');
    await page.locator('#os-src').fill('Trial count sheet');
    await press(page, 'Register');
    await confirmed(page);
  });

  test('9.1: the unit submits a request', async ({ page }) => {
    await signIn(page, 'unit', 'unit@wethaq.demo');
    await open(page, 'New request');
    await page.locator('#rq-part').selectOption(PART);
    await page.locator('#rq-qty').fill('2');
    await page.locator('#rq-code').selectOption({ label: 'Operational need' });
    await page.locator('#rq-reason').fill('Trial request made while following the installation guide');
    await press(page, 'Submit request');
    await confirmed(page);
    requestId = (await page.getByRole('button', { name: /^Open RQ-/ }).textContent())!.replace('Open ', '').trim();
  });

  test('9.2: Management approves it', async ({ page }) => {
    await signIn(page, 'ops', 'management@wethaq.demo');
    await open(page, 'Approvals');
    await page.getByTestId('approvals-table').getByRole('row').filter({ hasText: requestId }).getByRole('link').last().click();
    await expect(page.locator('#ap-qty')).toHaveValue('2');
    await press(page, 'Approve');
    await confirmed(page);
  });

  test('9.3 and 9.4: the Warehouse dispatches it and assigns a carrier', async ({ page }) => {
    await signIn(page, 'ops', 'planner@wethaq.demo');
    await open(page, 'Fulfilment');
    await page.getByTestId('fulfilment-table').getByRole('row').filter({ hasText: requestId }).getByRole('link', { name: /Dispatch/ }).click();
    await press(page, 'Dispatch');
    await confirmed(page);
    const link = page.getByRole('link', { name: /^Open SH-/ });
    shipmentId = (await link.textContent())!.replace('Open ', '').trim();
    await link.click();
    await page.locator('#cr-sel').selectOption('CAR-1');
    await press(page, 'Assign carrier');
    await confirmed(page);
  });

  test('9.5 and 9.6: the carrier accepts and records all steps without reloading the page', async ({ page }) => {
    let loads = 0;
    await signIn(page, 'delivery', 'carrier1@wethaq.demo');
    page.on('load', () => { loads += 1; });
    await open(page, 'Assignments');
    await page.getByRole('link', { name: shipmentId }).click();
    await page.getByRole('radio', { name: 'Accept' }).check();
    await press(page, 'Send answer');
    for (const step of ['Mark picked up', 'Mark in transit', 'Mark delivered']) {
      await press(page, step);
      await expect(page.getByRole('button', { name: step })).toHaveCount(0, { timeout: 30_000 });
    }
    await expect(page.getByRole('list', { name: 'Transport events' }).getByRole('listitem')).toHaveCount(3);
    expect(loads).toBe(0);
  });

  test('9.7: the receiver records two partial receipts without reloading', async ({ page }) => {
    await signIn(page, 'unit', 'receiver.ds@wethaq.demo');
    let loads = 0;
    page.on('load', () => { loads += 1; });
    await open(page, 'Shipments');
    await page.getByRole('link', { name: shipmentId }).click();
    const accepted = page.locator('#rc-acc');
    const finalCount = page.getByRole('checkbox', { name: /Final count/ });
    await expect(accepted).toHaveValue('2');
    await expect(finalCount).not.toBeChecked();
    await accepted.fill('1');
    await press(page, 'Record receipt');
    await confirmed(page);
    await expect(page.getByText('All units in this shipment are accounted for.')).toHaveCount(0);
    const again = page.getByRole('button', { name: 'Record another receipt', exact: true });
    // The action becomes available only after the first receipt's projection is applied.
    await expect(again).toBeVisible({ timeout: 30_000 });
    await again.click();
    await expect(accepted).toHaveValue('1');
    await expect(finalCount).not.toBeChecked();
    await expect(page.getByRole('region', { name: 'Receive', exact: true }).getByTestId('operation-status')).toHaveCount(0);
    await press(page, 'Record receipt');
    await confirmed(page);
    await expect(page.getByRole('button', { name: 'Record receipt', exact: true })).toHaveCount(0);
    await expect(page.getByText('All units in this shipment are accounted for.')).toBeVisible();
    await expect(again).toHaveCount(0);
    await expect(page.getByText('Only 0 units are still awaited in this shipment.')).toHaveCount(0);
    expect(loads).toBe(0);
  });

  test('9.8 and 9.9: the request is closed and the stock is right', async ({ page }) => {
    await signIn(page, 'unit', 'unit@wethaq.demo');
    await open(page, 'My requests');
    await press(page, 'All');
    await expect(page.getByRole('row').filter({ hasText: requestId })).toContainText('Closed – Fulfilled');
    await page.getByRole('link', { name: requestId, exact: true }).click();
    await expect(page.getByTestId('timeline')).toContainText('Receipt recorded');
    await signIn(page, 'ops', 'planner@wethaq.demo');
    await open(page, 'Inventory');
    const cells = page.getByTestId('inventory-table').getByRole('row').filter({ hasText: PART }).filter({ hasText: 'LOC-CW' }).getByRole('cell');
    await expect(cells.nth(2)).toHaveText('3');   // on hand
    await expect(cells.nth(5)).toHaveText('0');   // in transit
  });
});
