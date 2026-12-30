// Phase 04 screens in a browser on the running API (P4-08): W-04 assign a carrier -> D-01 / D-02 the carrier
// accepts and records Picked Up, In Transit -> U-05..U-07 the unit receives 2 + 1 damaged (In Transit shortcut) ->
// M-05 Management resolves the outbound discrepancy (Found) -> M-08 Settle on a request waiting for stock. Another
// carrier sees "not available". axe in both themes on each screen. Accounts: p3- and p4-demo-accounts.sql.
// GP2_DELIVERY_PART and GP2_SETTLE_PART: unused parts (the test sets the LOC-DS policy and, for the first, stock 3).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.GP2_DELIVERY_PART || '';
const SETTLE_PART = process.env.GP2_SETTLE_PART || '';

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

/** API set-up (not under test here): sign-in, writes that wait for the projection. */
function apiOf(api: APIRequestContext) {
  const tokens: Record<string, string> = {};
  const token = async (email: string, portal: string) => (tokens[email] ??= (await (await api.post('/api/v1/auth/login', { data: { email, password: PASSWORD, portal } })).json()).token);
  async function write(email: string, portal: string, method: 'post' | 'put', path: string, data: unknown) {
    const tok = await token(email, portal);
    const r = await (await api[method](`/api/v1${path}`, { headers: { Authorization: `Bearer ${tok}`, 'Idempotency-Key': randomUUID() }, data })).json();
    const id = r.operationId ?? r.error?.operationId;
    for (let i = 0; i < 300; i++) {
      const o = await (await api.get(`/api/v1/${portal}/operations/${id}`, { headers: { Authorization: `Bearer ${tok}` } })).json();
      if (o.state === 'committed' && o.projectionStatus === 'applied') return o;
      if (['rejected', 'failed'].includes(o.state)) throw new Error(`${path}: ${JSON.stringify(o)}`);
      await new Promise(res => setTimeout(res, 200));
    }
    throw new Error(`${path} did not settle`);
  }
  return {
    write,
    async approvedRequest(partId: string, qty: number) {
      const s = await write('unit@wethaq.demo', 'unit', 'post', '/unit/requests', { partId, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Browser test: planned maintenance of the vehicles' });
      const requestId = s.result?.requestId ?? s.ref?.id;
      await write('management@wethaq.demo', 'ops', 'post', `/ops/requests/${requestId}/approval`, { approvedQty: qty, acknowledgeRepeatWarning: true, repeatWarningReason: 'Browser test: separate maintenance job' });
      return requestId as string;
    }
  };
}

test.describe.serial('delivery and receipt', () => {
  test.skip(!PART || !SETTLE_PART, 'GP2_DELIVERY_PART / GP2_SETTLE_PART not set');
  test.setTimeout(120_000);
  let shipmentId = ''; let discrepancyId = '';

  test('W-04: the Warehouse assigns CAR-1 to a dispatched shipment', async ({ page, request }) => {
    const a = apiOf(request);
    const today = new Date().toISOString().slice(0, 10);
    for (const p of [PART, SETTLE_PART]) await a.write('management@wethaq.demo', 'ops', 'put', `/ops/policies/LOC-DS/${p}`, { authorized: true, monthlyQuota: 100, validFrom: today });
    await a.write('dispatcher@wethaq.demo', 'ops', 'post', '/ops/inventory/opening-stock', { partId: PART, locationId: 'LOC-CW', onHand: 3, source: 'Browser test: physical count (synthetic)' });
    const requestId = await a.approvedRequest(PART, 3);
    shipmentId = (await a.write('dispatcher@wethaq.demo', 'ops', 'post', '/ops/shipments', { requestId, qty: 3 })).result.shipmentId;
    await signIn(page, 'ops', 'dispatcher@wethaq.demo');
    await page.goto(`/portal/ops/shipments/${shipmentId}`);
    await expect(page.getByRole('heading', { name: 'Carrier' })).toBeVisible();
    await page.getByRole('button', { name: 'Assign carrier' }).click();
    await expect(page.getByRole('alert')).toContainText('Choose a carrier.');                                // nothing sent
    await page.getByLabel('Assign a carrier').selectOption('CAR-1');
    await axe(page, 'W-04');
    await page.getByRole('button', { name: 'Assign carrier' }).click();
    await confirmed(page);
  });

  test('D-01 / D-02: another carrier sees nothing; CAR-1 accepts and records Picked Up and In Transit', async ({ page }) => {
    await signIn(page, 'delivery', 'carrier2@wethaq.demo');
    await page.goto(`/portal/delivery/assignments/${shipmentId}`);
    await expect(page.getByText(/not available/i)).toBeVisible();
    await signIn(page, 'delivery', 'carrier1@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Assignments', exact: true }).click();
    await expect(page.getByTestId('assignments')).toContainText(shipmentId);
    await axe(page, 'D-01');
    await page.getByRole('link', { name: shipmentId }).click();
    await expect(page.locator('.gp2-main')).not.toContainText(/RQ-|serial/i);                               // no request, no serials
    await page.getByRole('radio', { name: /^Decline/ }).check();
    await page.getByRole('button', { name: 'Send answer' }).click();
    await expect(page.getByRole('alert')).toContainText('Give a reason of at least 15 characters.');
    await page.getByRole('radio', { name: 'Accept' }).check();
    await axe(page, 'D-02 respond');
    await page.getByRole('button', { name: 'Send answer' }).click();
    await confirmed(page);
    for (const step of ['Mark picked up', 'Mark in transit']) {
      await page.getByRole('button', { name: step }).click();                                                // no reload between steps (KB-16)
      await expect(page.getByRole('button', { name: step })).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByTestId('operation-status').last()).toContainText('Confirmed on ledger', { timeout: 30_000 }); // the first card is the answer
    }
    await expect(page.getByRole('button', { name: 'Mark delivered' })).toBeVisible();
    await axe(page, 'D-02 transport');
  });

  test('U-05..U-07: the unit receives 2 + 1 damaged while In Transit; the discrepancy is listed', async ({ page }) => {
    await signIn(page, 'unit', 'receiver.ds@wethaq.demo');
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Shipments', exact: true }).click();
    await expect(page.getByTestId('unit-shipments')).toContainText(shipmentId);
    await axe(page, 'U-05');
    await page.getByRole('link', { name: shipmentId }).click();
    await page.getByLabel('Accepted', { exact: true }).fill('2');
    await page.getByLabel('Damaged', { exact: true }).fill('1');
    await page.getByRole('button', { name: 'Record receipt' }).click();
    await expect(page.getByRole('alert')).toContainText('Describe the damage or shortage');
    await page.getByLabel('Note on damage or shortage').fill('Browser test: one unit has a dented casing');
    await axe(page, 'U-06 / U-07');
    await page.getByRole('button', { name: 'Record receipt' }).click();
    await confirmed(page);
    await page.getByRole('navigation', { name: 'Portal' }).getByRole('link', { name: 'Discrepancies', exact: true }).click();
    const row = page.getByTestId('unit-discrepancies').getByRole('row').filter({ hasText: shipmentId });
    await expect(row).toContainText('Damaged');
    discrepancyId = (await row.getByRole('cell').first().textContent())!.trim();
    await axe(page, 'U discrepancies');
  });

  test('M-05: Management resolves the outbound discrepancy as Found', async ({ page }) => {
    await signIn(page, 'ops', 'management@wethaq.demo');
    await page.goto(`/portal/ops/discrepancies/${discrepancyId}`);
    await expect(page.getByRole('radio', { name: /^Reissue/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Replace/ })).toHaveCount(0);                          // inbound only
    await axe(page, 'M-05 outbound');
    await page.getByRole('radio', { name: /^Found/ }).check();
    await page.getByLabel('Decision note').fill('Browser test: inspected again, the unit works');
    await page.getByRole('button', { name: 'Resolve' }).click();
    await confirmed(page);
  });

  test('M-08: Management settles a request that waits for stock', async ({ page, request }) => {
    const requestId = await apiOf(request).approvedRequest(SETTLE_PART, 2);
    await signIn(page, 'ops', 'management@wethaq.demo');
    await page.goto(`/portal/ops/requests/${requestId}`);
    await expect(page.getByRole('heading', { name: 'Settle' })).toBeVisible();
    await page.getByLabel('Quantity').fill('3');
    await page.getByRole('button', { name: 'Settle' }).click();
    await expect(page.getByRole('alert')).toContainText('Only 2 is still waiting for stock');
    await page.getByLabel('Quantity').fill('2');
    await page.getByLabel('Reason').fill('Browser test: the unit sources it elsewhere');
    await axe(page, 'M-08');
    await page.getByRole('button', { name: 'Settle' }).click();
    await confirmed(page);
    await page.reload();
    await expect(page.getByText('Closed – Settled').first()).toBeVisible();
  });
});
