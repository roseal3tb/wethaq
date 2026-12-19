// Phase 02 screens in a browser on the running API (P2-06): W-02 Fulfilment queue -> W-03 Dispatch (quantity and
// SerialEntry) -> Dispatch, the shipment detail, W-04 Shipments with GP1 rows as Legacy, W-01 Inventory and the
// shipments on the request detail (U-03). axe in both themes on each screen.
// GP2_DISPATCH_PART must have a LOC-DS policy and free opening stock (at least 2). The request is set up through the API.
// GP2_SERIAL_PART (optional): a serialized part with a LOC-DS policy and GP2_SERIALS (comma-separated) in stock.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.GP2_DISPATCH_PART || '';
const SERIAL_PART = process.env.GP2_SERIAL_PART || '';
const SERIALS = (process.env.GP2_SERIALS || '').split(',').filter(Boolean);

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

/** A reserved request through the API: the unit submits, Management approves; waits until both are projected. */
async function reservedRequest(api: APIRequestContext, partId: string, qty: number) {
  const token = async (email: string, portal: string) => (await (await api.post('/api/v1/auth/login', { data: { email, password: PASSWORD, portal } })).json()).token as string;
  const settle = async (portal: string, tok: string, id: string) => {
    for (let i = 0; i < 300; i++) {
      const o = await (await api.get(`/api/v1/${portal}/operations/${id}`, { headers: { Authorization: `Bearer ${tok}` } })).json();
      if (o.state === 'committed' && o.projectionStatus === 'applied') return o;
      if (['rejected', 'failed'].includes(o.state)) throw new Error(JSON.stringify(o));
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`operation ${id} did not settle`);
  };
  const unit = await token('unit@wethaq.demo', 'unit'); const mgt = await token('management@wethaq.demo', 'ops');
  const s = await (await api.post('/api/v1/unit/requests', { headers: { Authorization: `Bearer ${unit}`, 'Idempotency-Key': randomUUID() },
    data: { partId, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Browser test: planned maintenance of the vehicles' } })).json();
  const submitted = await settle('unit', unit, s.operationId);
  const requestId = submitted.result?.requestId ?? submitted.ref?.id;
  const a = await (await api.post(`/api/v1/ops/requests/${requestId}/approval`, { headers: { Authorization: `Bearer ${mgt}`, 'Idempotency-Key': randomUUID() },
    data: { approvedQty: qty, acknowledgeRepeatWarning: true, repeatWarningReason: 'Browser test: separate maintenance job' } })).json();
  await settle('ops', mgt, a.operationId);
  return requestId as string;
}

test.describe.serial('fulfilment and dispatch', () => {
  test.skip(!PART, 'GP2_DISPATCH_PART not set');
  let requestId = ''; let shipmentId = '';

  test('W-02 -> W-03: the Warehouse dispatches part of a reserved request in four steps', async ({ page, request }) => {
    requestId = await reservedRequest(request, PART, 2);
    await signIn(page, 'ops', 'dispatcher@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Fulfilment', exact: true }).click();                                            // 1. W-02
    const row = page.getByRole('row').filter({ hasText: requestId });
    await expect(row).toBeVisible();
    await axe(page, 'W-02');
    await row.getByRole('link', { name: `Dispatch ${requestId}` }).click();                                  // 2. W-03
    await expect(page.getByRole('heading', { level: 1, name: `Dispatch ${requestId}` })).toBeVisible();
    await axe(page, 'W-03');
    await page.getByLabel('Quantity to dispatch').fill('3');
    await page.getByRole('button', { name: 'Dispatch' }).click();
    await expect(page.getByRole('alert')).toContainText('At most 2 can be dispatched now');                  // nothing sent
    await page.getByLabel('Quantity to dispatch').fill('1');                                                // 3. quantity
    await page.getByRole('button', { name: 'Dispatch' }).click();                                            // 4. Dispatch
    const card = page.getByTestId('operation-status');
    await expect(card).toContainText('Confirmed on ledger', { timeout: 30_000 });
    const open = page.getByRole('link', { name: /^Open SH-/ });
    await expect(open).toBeVisible();
    shipmentId = (await open.textContent())!.replace('Open ', '').trim();
    await open.click();
    await expect(page.getByRole('heading', { level: 1, name: shipmentId })).toBeVisible();
    await axe(page, 'shipment detail');
  });

  test('W-04 lists the shipment and GP1 shipments as Legacy; W-01 shows in transit; the request shows its shipment', async ({ page }) => {
    await signIn(page, 'ops', 'dispatcher@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Shipments', exact: true }).click();
    const table = page.getByTestId('shipments-table');
    await expect(table).toContainText(shipmentId);
    await expect(table.getByText('Legacy').first()).toBeVisible();
    await axe(page, 'W-04');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Inventory', exact: true }).click();
    await expect(page.getByTestId('inventory-table')).toContainText('In transit');
    await axe(page, 'W-01');
    await page.goto(`/portal/ops/requests/${requestId}`);
    await expect(page.getByTestId('request-shipments')).toContainText(shipmentId);
    await expect(page.getByTestId('timeline')).toContainText('Dispatched');
  });

  test('U-03: the unit sees the shipment on its request', async ({ page }) => {
    await signIn(page, 'unit', 'unit@wethaq.demo');
    await page.goto(`/portal/unit/requests/${requestId}`);
    await expect(page.getByTestId('request-shipments')).toContainText(shipmentId);
    await axe(page, 'U-03 with shipments');
  });

  test('W-03 SerialEntry: a serialized part needs one serial per unit', async ({ page, request }) => {
    test.skip(!SERIAL_PART || SERIALS.length < 1, 'GP2_SERIAL_PART / GP2_SERIALS not set');
    const id = await reservedRequest(request, SERIAL_PART, 1);
    await signIn(page, 'ops', 'dispatcher@wethaq.demo');
    await page.goto(`/portal/ops/dispatch/${id}`);
    await expect(page.getByLabel('Serial numbers (one per unit)')).toBeVisible();
    await page.getByRole('button', { name: 'Dispatch' }).click();
    await expect(page.getByRole('alert')).toContainText('Enter exactly 1 serial number (0 entered).');
    await page.getByLabel('Serial numbers (one per unit)').fill(SERIALS[0]);
    await expect(page.getByText('1 of 1 entered · ready')).toBeVisible();
    await axe(page, 'W-03 serial entry');
    await page.getByRole('button', { name: 'Dispatch' }).click();
    await expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger', { timeout: 30_000 });
    await page.getByRole('link', { name: /^Open SH-/ }).click();
    await expect(page.getByRole('cell', { name: SERIALS[0] })).toBeVisible();
  });
});
