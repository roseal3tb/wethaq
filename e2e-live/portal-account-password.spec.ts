// Runs after live.spec.ts (file order): its sign-ins wait out the per-minute limit, live.spec.ts does not.
// A GP2-only account (no GP1 role) with a temporary password, in the browser: the Admin resets it, the GP1 sign-in
// shows only the password change (no dashboard, no GP1 data, no redirect loop), the GP1 session is then signed out
// and the user signs in to their own portal. GP1 access stays refused. Runs against the in-memory API in CI; set
// GP2_API and GP2_PASSWORD to run it against a sandbox API (that has suppliers and carriers for all four portals).
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const API = (process.env.GP2_API || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const tag = Date.now().toString(36);
const NEW_PASSWORD = `Portal${tag}9x`;

type Portal = 'ops' | 'unit' | 'supplier' | 'delivery';
interface Scopes { units: { id: string }[]; suppliers: { id: string }[]; carriers: { id: string }[] }

let adminToken: string | null = null;
async function admin(request: APIRequestContext): Promise<string> {
  if (adminToken) return adminToken;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await request.post(`${API}/api/v1/auth/login`, { data: { email: 'admin@wethaq.demo', password: PASSWORD, portal: 'ops' } });
    if (res.status() === 429) { await new Promise(r => setTimeout(r, 61_000)); continue; }
    expect(res.status()).toBe(200);
    adminToken = (await res.json()).token as string;
    return adminToken;
  }
  throw new Error('admin sign-in stayed rate limited');
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Creates a GP2-only account for the portal, then resets its password (the first temporary password stops working). */
async function gp2Account(request: APIRequestContext, portal: Portal, label: string = portal) {
  const token = await admin(request);
  const scopes = await (await request.get(`${API}/api/v1/ops/admin/scopes`, { headers: bearer(token) })).json() as Scopes;
  const access: Record<Portal, Record<string, unknown> | null> = {
    ops: { roles: ['Procurement'] },
    unit: scopes.units[0] ? { roles: ['Requester', 'Receiver'], unitId: scopes.units[0].id } : null,
    supplier: scopes.suppliers[0] ? { roles: ['Supplier'], supplierId: scopes.suppliers[0].id } : null,
    delivery: scopes.carriers[0] ? { roles: ['Delivery'], carrierId: scopes.carriers[0].id } : null
  };
  test.skip(!access[portal], `this API has no ${portal} scope (no supplier or carrier in its data)`);
  const email = `pw-${label}-${tag}@wethaq.demo`;
  const created = await request.post(`${API}/api/v1/ops/admin/users`, { headers: { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }, data: { name: `Password ${label} ${tag}`, email, ...access[portal] } });
  expect(created.status()).toBe(201);
  const { user, temporaryPassword: first } = await created.json() as { user: { id: string }; temporaryPassword: string };
  const reset = await request.post(`${API}/api/v1/ops/admin/users/${user.id}/reset-password`, { headers: { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() } });
  expect(reset.status()).toBe(200);
  return { id: user.id, email, first, temporary: (await reset.json()).temporaryPassword as string };
}

/** GP1 sign-in form; waits out the per-minute sign-in limit if an earlier test used it up. */
async function gp1SignIn(page: Page, email: string, password: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto('/login');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    const answer = page.waitForResponse(r => r.url().endsWith('/api/auth/login'));
    await page.getByRole('button', { name: 'Sign in to Wethaq' }).click();
    if ((await answer).status() !== 429) return;
    await page.waitForTimeout(61_000);
  }
  throw new Error('GP1 sign-in stayed rate limited');
}
async function portalSignIn(page: Page, portal: Portal, email: string, password: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(`/portal/${portal}/login`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    const answer = page.waitForResponse(r => r.url().endsWith('/api/v1/auth/login'));
    await page.getByRole('button', { name: 'Sign in' }).click();
    if ((await answer).status() !== 429) return;
    await page.waitForTimeout(61_000);
  }
  throw new Error('portal sign-in stayed rate limited');
}
const gp1Token = (page: Page) => page.evaluate(() => sessionStorage.getItem('wethaq.token'));
const status = async (request: APIRequestContext, method: 'get' | 'post', path: string, token: string) =>
  (await request[method](`${API}/api${path}`, { headers: bearer(token), ...(method === 'post' ? { data: { decision: 'approve', qty: 1, note: 'x' } } : {}) })).status();

/** The page shows the required password change and nothing of the GP1 dashboard. */
async function onlyThePasswordChange(page: Page) {
  await expect(page.getByRole('dialog', { name: 'Choose a new password' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
  await expect(page.locator('tbody tr')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
}

for (const portal of ['ops', 'unit', 'supplier', 'delivery'] as const) {
  test(`${portal} portal: a reset GP2-only account changes its temporary password and signs in to its portal only`, async ({ page, request }) => {
    test.setTimeout(300_000);
    const account = await gp2Account(request, portal);

    // The portal refuses the temporary password and points to the password change.
    await portalSignIn(page, portal, account.email, account.temporary);
    await expect(page.getByRole('alert')).toContainText('Choose your own password first.');
    await page.getByRole('link', { name: 'Choose a new password on the Wethaq sign-in page' }).click();
    await expect(page).toHaveURL(/\/login$/);

    // GP1 sign-in with the temporary password: only the password change, no dashboard and no redirect loop.
    await gp1SignIn(page, account.email, account.temporary);
    await onlyThePasswordChange(page);
    await page.keyboard.press('Escape');
    await onlyThePasswordChange(page);
    const temporaryToken = await gp1Token(page);
    expect(temporaryToken).toBeTruthy();
    // The temporary-password session reads no GP1 records and makes no decision.
    for (const path of ['/state', '/shipments', '/requests', '/inventory']) expect(await status(request, 'get', path, temporaryToken!)).toBe(403);
    expect(await status(request, 'post', '/requests/REQ-2026-0001/decision', temporaryToken!)).toBe(403);

    // Refresh and a protected GP1 address keep the user on the password change.
    await page.reload();
    await onlyThePasswordChange(page);
    await page.goto('/shipments');
    await onlyThePasswordChange(page);
    await page.goto('/users');
    await onlyThePasswordChange(page);

    // A wrong confirmation is refused in the dialog.
    const dialog = page.getByRole('dialog', { name: 'Choose a new password' });
    await dialog.getByLabel('Temporary password').fill(account.temporary);
    await dialog.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
    await dialog.getByLabel('Confirm new password').fill(`${NEW_PASSWORD}-other`);
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('The two new passwords do not match');
    await onlyThePasswordChange(page);

    // The change: this GP1 session is then signed out and the user continues to the portals.
    await dialog.getByLabel('Confirm new password').fill(NEW_PASSWORD);
    const changed = page.waitForResponse(r => r.url().endsWith('/api/auth/password'));
    await dialog.getByRole('button', { name: 'Change password' }).click();
    const afterChange = await changed;
    expect(afterChange.status()).toBe(200);
    const changeToken = (await afterChange.json()).token as string;
    await expect(page).toHaveURL(/\/portal$/);
    await expect(page.getByRole('status').filter({ hasText: 'Password changed.' })).toBeVisible();
    expect(await gp1Token(page)).toBeNull();
    // Both GP1 sessions of this account have ended.
    await expect.poll(() => status(request, 'get', '/auth/me', changeToken)).toBe(401);
    expect(await status(request, 'get', '/auth/me', temporaryToken!)).toBe(401);
    expect(await status(request, 'get', '/state', changeToken)).toBe(401);

    // Back navigation and a GP1 address do not reopen anything.
    await page.goBack();
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Choose a new password' })).toHaveCount(0);
    await page.goto('/overview');
    await expect(page).toHaveURL(/\/login$/);

    // GP1 stays refused with the new password; the first (replaced) temporary password is refused as well.
    await gp1SignIn(page, account.email, NEW_PASSWORD);
    await expect(page.getByRole('alert')).toContainText('This account uses the Wethaq portals');
    await expect(page).toHaveURL(/\/login$/);
    expect(await gp1Token(page)).toBeNull();

    // The portal accepts the new password, then signs out.
    await portalSignIn(page, portal, account.email, NEW_PASSWORD);
    await expect(page).toHaveURL(new RegExp(`/portal/${portal}(/|$)`));
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    expect(await page.evaluate(p => sessionStorage.getItem(`wethaq.gp2.${p}`), portal)).toBeTruthy();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect.poll(() => page.evaluate(p => sessionStorage.getItem(`wethaq.gp2.${p}`), portal)).toBeNull();
  });
}

test('A replaced temporary password is refused, and signing out of the password change ends the session', async ({ page, request }) => {
  test.setTimeout(300_000);
  const account = await gp2Account(request, 'ops', 'signout');
  await gp1SignIn(page, account.email, account.first);
  await expect(page.getByRole('alert')).toContainText('Incorrect email or password');
  expect(await gp1Token(page)).toBeNull();

  await gp1SignIn(page, account.email, account.temporary);
  await onlyThePasswordChange(page);
  const token = await gp1Token(page);
  await page.getByRole('dialog', { name: 'Choose a new password' }).getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await gp1Token(page)).toBeNull();
  await expect.poll(() => status(request, 'get', '/auth/me', token!)).toBe(401);
  // The password was not changed: the portal still asks for the change.
  await portalSignIn(page, 'ops', account.email, account.temporary);
  await expect(page.getByRole('alert')).toContainText('Choose your own password first.');
});

test('GP1 and dual-access accounts keep the GP1 dashboard and their portal', async ({ page }) => {
  test.setTimeout(300_000);
  // management@ has a GP1 role (Approver) and a GP2 role (Management, Operations portal).
  await gp1SignIn(page, 'management@wethaq.demo', PASSWORD);
  await expect(page).toHaveURL(/\/requests/);
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Choose a new password' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await portalSignIn(page, 'ops', 'management@wethaq.demo', PASSWORD);
  await expect(page.getByTestId('operation-center')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  // A GP1-only role keeps its dashboard.
  await gp1SignIn(page, 'planner@wethaq.demo', PASSWORD);
  await expect(page).toHaveURL(/\/overview/);
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
});
