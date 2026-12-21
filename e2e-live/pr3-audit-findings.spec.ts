// PR 3 audit findings in the browser (F-02, F-06, F-11). Runs after live.spec.ts (file order) and creates its own data
// through the API: warehouse, a policy, opening stock, a request with a shortfall, and two accounts made by Admin
// (Procurement, a second Management for the need decision). Set GP2_API and GP2_PASSWORD to run it against a sandbox API.
import { expect, test, type APIRequestContext, type Page, type Locator } from '@playwright/test';

const API = (process.env.GP2_API || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const tag = Date.now().toString(36);
const PART = process.env.PR3_PART || 'SP-012';
const WAREHOUSE = process.env.PR3_WAREHOUSE || 'LOC-CW';
const NEW_PASSWORD = `Pr3${tag}Pass9`;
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
/** An ops account made by Admin, with its temporary password changed once through GP1 (the documented flow). */
async function adminMadeAccount(request: APIRequestContext, role: string, label: string) {
  const email = `pr3-${label}-${tag}@wethaq.demo`;
  const made = await request.post(`${API}/api/v1/ops/admin/users`, { headers: bearer(tokens.admin), data: { name: `PR3 ${label} ${tag}`, email, roles: [role] } });
  expect(made.status()).toBe(201);
  const temp = (await made.json()).temporaryPassword as string;
  const gp1 = await retry429(() => request.post(`${API}/api/auth/login`, { data: { email, password: temp } }));
  const t = (await gp1.json()).token as string;
  expect((await request.post(`${API}/api/auth/password`, { headers: { Authorization: `Bearer ${t}` }, data: { currentPassword: temp, newPassword: NEW_PASSWORD } })).status()).toBe(200);
  return { email, token: await portalLogin(request, email, 'ops', NEW_PASSWORD) };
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
// PR 4: text links need both an underline (not colour alone) and a 4.5:1 contrast ratio.
async function checkNoticeLink(link: Locator) {
  await expect(link).toBeVisible();
  await expect(link).toHaveCSS('text-decoration-line', 'underline');
  const ratio = await link.evaluate(el => {
    const rgba = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const luminosity = (rgb: number[]) => rgb.slice(0, 3).map(c => {
      const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const fg = rgba(getComputedStyle(el).color);
    let parent: Element | null = el; let bg: number[] = [];
    while (parent) {
      bg = rgba(getComputedStyle(parent).backgroundColor);
      if (bg.length === 3 || bg[3] === 1) break;
      parent = parent.parentElement;
    }
    if (!parent) throw new Error('No opaque background found for notice link');
    const a = luminosity(fg), b = luminosity(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

async function checkBothThemes(page: Page, link: Locator) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark'] as const) {
      // Exercise the actual CSS of a signed-in portal, without using a responsive drawer to change theme.
      await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      await checkNoticeLink(link);
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.setViewportSize({ width: 1440, height: 900 });
}

const setMin = (request: APIRequestContext, value: number) => request.put(`${API}/api/v1/ops/settings/min_reason_chars`, { headers: bearer(tokens.mgt), data: { value } });

let requestId = ''; let needId = ''; let procurement = { email: '', token: '' };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000);
  tokens.mgt = await portalLogin(request, 'management@wethaq.demo', 'ops');
  tokens.wh = await portalLogin(request, 'dispatcher@wethaq.demo', 'ops');
  tokens.unit = await portalLogin(request, 'unit@wethaq.demo', 'unit');
  tokens.admin = await portalLogin(request, 'admin@wethaq.demo', 'ops');
  const wh = await request.put(`${API}/api/v1/ops/ledger-config/warehouse_id`, { headers: bearer(tokens.mgt), data: { value: WAREHOUSE } });
  expect([200, 409, 422], await wh.text()).toContain(wh.status());                       // already set by an earlier run is fine
  await write(request, 'ops', tokens.mgt, 'put', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 500, validFrom: '2026-01-01' });
  const stock = await (await request.get(`${API}/api/v1/ops/inventory`, { headers: bearer(tokens.wh) })).json();
  const row = (stock.items as { partId: string; locationId: string; available: number }[]).find(i => i.partId === PART && i.locationId === WAREHOUSE);
  if (!row) await write(request, 'ops', tokens.wh, 'post', '/ops/inventory/opening-stock', { partId: PART, locationId: WAREHOUSE, onHand: 3, source: 'Physical count for the PR 3 browser test (synthetic)' });
  const available = row?.available ?? 3;
  // A request larger than what is available: the rest is a shortfall and a Raised need.
  const submitted = await write(request, 'unit', tokens.unit, 'post', '/unit/requests', { partId: PART, quantity: available + 2, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON });
  requestId = submitted.result.requestId;
  const review = await (await request.get(`${API}/api/v1/ops/requests/${requestId}/review`, { headers: bearer(tokens.mgt) })).json();
  await write(request, 'ops', tokens.mgt, 'post', `/ops/requests/${requestId}/approval`, { approvedQty: available + 2,
    ...(review.repeatWarning?.required ? { acknowledgeRepeatWarning: true, repeatWarningReason: 'Second job for the same part this month' } : {}) });
  procurement = await adminMadeAccount(request, 'Procurement', 'proc');
  const mgt2 = await adminMadeAccount(request, 'Management', 'mgt2');
  const list = await (await request.get(`${API}/api/v1/ops/purchase-needs`, { headers: bearer(tokens.mgt) })).json();
  needId = (list.items as { needId: string; requestId: string }[]).find(i => i.requestId === requestId)!.needId;
  await write(request, 'ops', mgt2.token, 'post', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: 'Shortfall confirmed for the open request' });
  // The unit no longer needs the two missing units: cancelling them leaves nothing uncovered while the need stays open.
  await write(request, 'unit', tokens.unit, 'post', `/unit/requests/${requestId}/cancellation-requests`, { quantity: 2, reason: 'The second vehicle went to the depot instead' });
  await write(request, 'ops', tokens.mgt, 'post', `/ops/requests/${requestId}/cancellation-decision`, { approve: true, reason: 'Agreed, two units are no longer needed' });
  const after = await (await request.get(`${API}/api/v1/ops/purchase-needs/${needId}`, { headers: bearer(tokens.mgt) })).json();
  expect(after, JSON.stringify(after)).toMatchObject({ status: 'Approved', coverage: { uncovered: 0 }, closableAsCovered: true });
});

test.afterAll(async ({ request }) => { if (tokens.mgt) await setMin(request, 15); });

test('F-06: Management sees nothing uncovered and the need waiting for Procurement; Procurement can close it as covered', async ({ page }) => {
  test.setTimeout(300_000);
  await portalSignIn(page, 'ops', 'management@wethaq.demo');
  await page.goto('/portal/ops/purchase-needs');
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: needId }) });
  await expect(row).toContainText('Approved');
  await expect(row.getByTestId('no-uncovered')).toHaveText('Nothing uncovered now · still open until Procurement closes it as covered');
  await page.getByRole('link', { name: needId }).click();
  await expect(page.getByTestId('coverage-panel').getByTestId('no-uncovered')).toContainText('still open until Procurement closes it as covered');
  await expect(page.getByRole('button', { name: 'Close as covered' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();

  await portalSignIn(page, 'ops', procurement.email, NEW_PASSWORD);
  await page.goto('/portal/ops/purchase-needs');
  const prow = page.getByRole('row').filter({ has: page.getByRole('link', { name: needId }) });
  await expect(prow).toContainText('Approved');
  await checkBothThemes(page, prow.getByRole('link', { name: 'close as covered' }));
  await prow.getByRole('link', { name: 'close as covered' }).click();
  await expect(page).toHaveURL(new RegExp(`/portal/ops/purchase-needs/${needId}$`));
  await expect(page.getByTestId('coverage-panel').getByTestId('no-uncovered')).toContainText('you can close the unordered quantity as covered below');
  await expect(page.getByRole('button', { name: 'Close as covered' })).toBeVisible();
  await page.getByLabel(/note/i).first().fill('Nothing is uncovered after the cancellation');
  await page.getByRole('button', { name: 'Close as covered' }).click();
  await expect(page.getByText('Closed – Covered').first()).toBeVisible({ timeout: 20_000 });           // the ledger closed it
  await page.goto('/portal/ops/purchase-needs');
  await expect(page.getByRole('row').filter({ has: page.getByRole('link', { name: needId }) }).getByTestId('no-uncovered')).toHaveCount(0);
});

test('F-02: the audit tab says where its records come from, and Verify says it reads the current state from the ledger', async ({ page }) => {
  test.setTimeout(300_000);
  await portalSignIn(page, 'ops', 'management@wethaq.demo');
  await page.goto('/portal/ops/purchase-orders?supplierId=SUP-1');
  await checkBothThemes(page, page.getByRole('link', { name: 'Clear supplier filter' }));
  await page.goto('/portal/ops/shipments?carrierId=CAR-1');
  await checkBothThemes(page, page.getByRole('link', { name: 'Clear carrier filter' }));
  await page.goto('/portal/ops/audit');
  await expect(page.getByRole('button', { name: 'Ledger records' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Operation records' })).toBeVisible();
  await expect(page.getByTestId('records-source')).toContainText('the Wethaq database (PostgreSQL)');
  await expect(page.getByTestId('records-source')).toContainText('not read from the ledger');
  await page.goto(`/portal/ops/requests/${requestId}`);
  await expect(page.getByTestId('verify-source')).toContainText('current state from the ledger this system is connected to');
  await expect(page.getByTestId('verify-source')).toContainText('does not read the ledger\'s history');
  await expect(page.getByTestId('verify-source')).not.toContainText('Fabric');
  // The answer names the ledger that answered, as the API reports it (local in CI and in the sandbox; Fabric only on the team's network).
  const kind = (await (await page.request.get(`${API}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${tokens.mgt}` } })).json()).ledgerKind;
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('verify-ledger')).toHaveText(kind === 'fabric' ? 'Read from: Hyperledger Fabric.' : 'Read from: the local development ledger (not Hyperledger Fabric).');
  await expect(page.getByTestId('timeline-source')).toHaveText('Operation outcomes recorded in the Wethaq database, not read from the ledger.');
});

test('F-11: settings show only what the system uses, and every form follows min_reason_chars, also in a session opened before the change', async ({ page, browser, request }) => {
  test.setTimeout(400_000);
  // A Warehouse session opened while the minimum is 15.
  const whContext = await browser.newContext(); const wh = await whContext.newPage();
  await portalSignIn(wh, 'ops', 'dispatcher@wethaq.demo');
  await wh.goto('/portal/ops/purchase-needs');
  const reason = wh.getByLabel('Reason');
  await reason.fill('Sixteen chars ok');
  await expect(wh.getByText('16 characters, at least 15')).toBeVisible();

  // Management changes the minimum in M-07, where only real, editable settings have a field.
  await portalSignIn(page, 'ops', 'management@wethaq.demo');
  await page.goto('/portal/ops/settings');
  const table = page.getByRole('table', { name: 'System settings' });
  await expect(table).not.toContainText('mvcc_retries');
  await expect(table).not.toContainText('Automatic retries');
  await expect(table).not.toContainText('Alert after an operation is held');
  await expect(table.getByRole('spinbutton')).toHaveCount(2);                                                  // repeat window and minimum length
  await expect(table.getByRole('row', { name: /Forecast results usable for/ })).toContainText('read-only');
  await table.getByLabel('Minimum reason length (characters)').fill('20');
  await table.getByRole('row', { name: /Minimum reason length/ }).getByRole('button', { name: 'Save' }).click();
  await expect(table.getByRole('row', { name: /Minimum reason length/ }).getByRole('status')).toHaveText('Saved');
  try {
    // Management's own forms follow at once.
    await page.goto(`/portal/ops/purchase-needs`);
    // The stale Warehouse session: the form still says 15, the server refuses 16 characters with the current minimum,
    // and the form corrects itself without a new sign-in.
    await wh.getByLabel('Part').fill(PART);
    await wh.getByLabel('Quantity').fill('1');
    await wh.getByRole('button', { name: /Raise need/ }).click();
    await expect(wh.getByTestId('error-banner')).toContainText('at least 20 characters');                       // the server's answer
    await expect(wh.locator('ul.gp2-problems[role=alert]')).toContainText('Give a reason of at least 20 characters.');   // the form, corrected
    await expect(wh.getByText('16 characters, at least 20')).toBeVisible();

    // 20 -> 15 with the same form open: no refused answer will come, the session asks again (here: the page comes
    // back into view; otherwise every 30 s), and the same 16 characters are accepted without a new sign-in.
    expect((await setMin(request, 15)).status()).toBe(200);
    await wh.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(wh.getByText('16 characters, at least 15')).toBeVisible();
    const raised = wh.waitForResponse(r => r.url().endsWith('/api/v1/ops/purchase-needs') && r.request().method() === 'POST');
    await wh.getByRole('button', { name: /Raise need/ }).click();
    expect([200, 201, 202]).toContain((await raised).status());
    expect((await setMin(request, 20)).status()).toBe(200);

    // The unit's request form, in a new session.
    const unitContext = await browser.newContext(); const unit = await unitContext.newPage();
    await portalSignIn(unit, 'unit', 'unit@wethaq.demo');
    await unit.goto('/portal/unit/requests/new');
    await unit.getByLabel('Details').fill('Sixteen chars ok');
    await expect(unit.getByText('16 / at least 20 characters')).toBeVisible();
    await expect(unit.getByRole('button', { name: 'Submit request' })).toBeDisabled();
    await unitContext.close();
  } finally {
    expect((await setMin(request, 15)).status()).toBe(200);
  }
  await whContext.close();
});
