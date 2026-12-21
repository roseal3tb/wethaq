// F-03 (DBC-33) in the browser: the manager who approved a request approves the shortfall need the system raised
// from it, and the need shows who raised it. Creates its own data through the API. Set GP2_API and GP2_PASSWORD to run
// it against a sandbox API. The ledger is whatever the API runs (local in CI): never Fabric evidence by itself.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const API = (process.env.GP2_API || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.F03_PART || 'SP-011';
const WAREHOUSE = process.env.PR3_WAREHOUSE || 'LOC-CW';
const REASON = 'Planned maintenance of two vehicles this week';

const tokens: Record<string, string> = {};
const bearer = (t: string) => ({ Authorization: `Bearer ${t}`, 'Idempotency-Key': crypto.randomUUID() });
async function retry429<T>(fn: () => Promise<{ status(): number } & T>): Promise<T> {
  for (let i = 0; i < 4; i++) { const r = await fn(); if (r.status() !== 429) return r; await new Promise(res => setTimeout(res, 61_000)); }
  throw new Error('still rate limited');
}
async function portalLogin(request: APIRequestContext, email: string, portal: string, password = PASSWORD) {
  const r = await retry429(() => request.post(`${API}/api/v1/auth/login`, { data: { email, password, portal } }));
  expect(r.status(), email).toBe(200);
  return (await r.json()).token as string;
}
/** Sends a ledger write and waits until it is committed and projected. */
async function write(request: APIRequestContext, portal: string, token: string, method: 'post' | 'put', path: string, data: unknown, okStatus = [200, 201]) {
  const r = await request[method](`${API}/api/v1${path}`, { headers: bearer(token), data });
  const body = await r.json();
  expect(okStatus, `${path}: ${JSON.stringify(body)}`).toContain(r.status());
  if (body.operationId) {
    await expect.poll(async () => (await (await request.get(`${API}/api/v1/${portal}/operations/${body.operationId}`, { headers: bearer(token) })).json()).projectionStatus, { timeout: 20_000 }).toBe('applied');
  }
  return body;
}
async function portalSignIn(page: Page, portal: string, email: string, password = PASSWORD) {
  for (let i = 0; i < 4; i++) {
    await page.goto(`/portal/${portal}/login`);
    await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(password);
    const answer = page.waitForResponse(r => r.url().endsWith('/api/v1/auth/login'));
    await page.getByRole('button', { name: 'Sign in' }).click();
    if ((await answer).status() !== 429) { await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible(); return; }
    await page.waitForTimeout(61_000);
  }
  throw new Error('portal sign-in stayed rate limited');
}

let needId = '';
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  tokens.mgt = await portalLogin(request, 'management@wethaq.demo', 'ops');
  tokens.wh = await portalLogin(request, 'dispatcher@wethaq.demo', 'ops');
  tokens.unit = await portalLogin(request, 'unit@wethaq.demo', 'unit');
  const wh = await request.put(`${API}/api/v1/ops/ledger-config/warehouse_id`, { headers: bearer(tokens.mgt), data: { value: WAREHOUSE } });
  expect([200, 409, 422], await wh.text()).toContain(wh.status());
  await write(request, 'ops', tokens.mgt, 'put', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 500, validFrom: '2026-01-01' });
  const stock = await (await request.get(`${API}/api/v1/ops/inventory`, { headers: bearer(tokens.wh) })).json();
  const row = (stock.items as { partId: string; locationId: string; available: number }[]).find(i => i.partId === PART && i.locationId === WAREHOUSE);
  if (!row) await write(request, 'ops', tokens.wh, 'post', '/ops/inventory/opening-stock', { partId: PART, locationId: WAREHOUSE, onHand: 1, source: 'Physical count for the F-03 browser test (synthetic)' });
  const available = row?.available ?? 1;
  const submitted = await write(request, 'unit', tokens.unit, 'post', '/unit/requests', { partId: PART, quantity: available + 2, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON });
  const requestId = submitted.result.requestId;
  const review = await (await request.get(`${API}/api/v1/ops/requests/${requestId}/review`, { headers: bearer(tokens.mgt) })).json();
  await write(request, 'ops', tokens.mgt, 'post', `/ops/requests/${requestId}/approval`, { approvedQty: available + 2,
    ...(review.repeatWarning?.required ? { acknowledgeRepeatWarning: true, repeatWarningReason: 'Second job for the same part this month' } : {}) });
  const list = await (await request.get(`${API}/api/v1/ops/purchase-needs`, { headers: bearer(tokens.mgt) })).json();
  needId = (list.items as { needId: string; requestId: string }[]).find(i => i.requestId === requestId)!.needId;
});

test('F-03: the manager who approved the request approves its system need; the need says the system raised it on that decision', async ({ page }) => {
  test.setTimeout(200_000);
  await portalSignIn(page, 'ops', 'management@wethaq.demo');
  await page.goto(`/portal/ops/purchase-needs/${needId}`);
  const raised = page.locator('dt', { hasText: 'Raised by' }).locator('xpath=following-sibling::dd[1]');
  await expect(raised).toHaveText(/^System, from the decision of .+/);
  await page.getByLabel('Decision note').fill('Shortfall confirmed for the open request');
  await page.getByRole('button', { name: 'Approve need' }).click();
  await expect(page.locator('dt', { hasText: 'Decided by' }).locator('xpath=following-sibling::dd[1]')).not.toHaveText('—', { timeout: 20_000 });
  await expect(page.getByText('Approved').first()).toBeVisible();
});
