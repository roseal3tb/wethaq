// F-02 in the browser: Management and the Auditor read a request's ledger history from the request page; the panel
// names the ledger that answered (local in CI, Fabric only when the API says fabric). Other Operations roles do not see
// it. axe for the panel is in e2e-gp2/ledger-history.spec.ts (axe is not installed in the CI live job). Set GP2_API
// and GP2_PASSWORD to run it against a sandbox API.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const API = (process.env.GP2_API || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.F02_PART || 'SP-010';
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

let requestId = ''; let ledgerKind = '';
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  tokens.mgt = await portalLogin(request, 'management@wethaq.demo', 'ops');
  tokens.unit = await portalLogin(request, 'unit@wethaq.demo', 'unit');
  const me = await (await request.get(`${API}/api/v1/auth/me`, { headers: bearer(tokens.mgt) })).json();
  ledgerKind = me.ledgerKind;
  const wh = await request.put(`${API}/api/v1/ops/ledger-config/warehouse_id`, { headers: bearer(tokens.mgt), data: { value: WAREHOUSE } });
  expect([200, 409, 422], await wh.text()).toContain(wh.status());
  await write(request, 'ops', tokens.mgt, 'put', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 500, validFrom: '2026-01-01' });
  const submitted = await write(request, 'unit', tokens.unit, 'post', '/unit/requests', { partId: PART, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON });
  requestId = submitted.result.requestId;
  const review = await (await request.get(`${API}/api/v1/ops/requests/${requestId}/review`, { headers: bearer(tokens.mgt) })).json();
  await write(request, 'ops', tokens.mgt, 'post', `/ops/requests/${requestId}/approval`, { approvedQty: 1,
    ...(review.repeatWarning?.required ? { acknowledgeRepeatWarning: true, repeatWarningReason: 'Second job for the same part this month' } : {}) });
});

test('F-02: Management reads the ledger history; it names the ledger that answered and keeps versions and operations apart', async ({ page }) => {
  test.setTimeout(200_000);
  await portalSignIn(page, 'ops', 'management@wethaq.demo');
  await page.goto(`/portal/ops/requests/${requestId}`);
  await page.getByRole('button', { name: 'Read ledger history' }).click();
  const source = page.getByTestId('ledger-history-source');
  await expect(source).toBeVisible({ timeout: 30_000 });
  if (ledgerKind === 'fabric') await expect(source).toContainText('Hyperledger Fabric');
  else { await expect(source).toContainText('local development ledger (not Hyperledger Fabric)'); }
  const versions = page.getByTestId('ledger-versions');
  await expect(versions.getByRole('row').filter({ hasText: `req~${requestId}` }).filter({ hasText: 'SubmitRequest' })).toHaveCount(1);
  await expect(versions.getByRole('row').filter({ hasText: 'ApproveRequest' }).first()).toBeVisible();
  const ops = page.getByTestId('ledger-operations');
  await expect(ops.getByRole('row').filter({ hasText: 'SubmitRequest' }).filter({ hasText: 'Committed' })).toHaveCount(1);
  // UI-only controlled partial response. The actual history above was read from the configured ledger.
  // Simulate a capped second page to assert the warning survives pagination and is cleared by Read again.
  let calls = 0;
  await page.route('**/api/v1/ops/audit/objects/req/**/history*', async route => {
    const response = await route.fetch({ url: route.request().url().split('?')[0] });
    const body = await response.json();
    calls += 1;
    if (calls === 1) {
      body.keyVersions = { ...body.keyVersions, items: body.keyVersions.items.slice(0, 1), nextCursor: 'dGVzdA' };
    } else if (calls === 2) {
      body.complete = false;
      body.notes.push('The history reached the 80-ledger-read limit (including empty pages and linked records).');
      body.keyVersions = { ...body.keyVersions, items: body.keyVersions.items.slice(1), nextCursor: null };
    }
    await route.fulfill({ response, json: body });
  });
  await page.getByRole('button', { name: 'Read again' }).click();
  await page.getByRole('button', { name: 'More versions' }).click();
  const incomplete = page.getByTestId('ledger-history-incomplete');
  await expect(incomplete).toContainText('Incomplete history');
  await expect(incomplete).toContainText('80-ledger-read limit');
  await page.getByRole('button', { name: 'Read again' }).click();
  await expect(incomplete).toHaveCount(0);

});
