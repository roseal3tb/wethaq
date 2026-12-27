// Messages after a failure, in a browser on the running API (audit findings WA-47, WA-48 and WA-20): a reply that is lost
// after the server committed the request is followed up and never called "nothing was sent"; a wrong password is not an
// ended session; Verify lists what it compared. GP2_PART must have a LOC-DS policy and opening stock.
import { expect, test, type Page, type Route } from '@playwright/test';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const PART = process.env.GP2_PART || '';
const isPost = (route: Route) => route.request().method() === 'POST';

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/portal/unit/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
async function fillRequest(page: Page, details: string) {
  await signIn(page, 'unit@wethaq.demo', PASSWORD);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.getByRole('link', { name: 'New request' }).first().click();
  await page.getByLabel('Part').selectOption(PART);
  await page.getByLabel('Quantity').fill('1');
  await page.getByLabel('Reason code').selectOption('SCHEDULED_MAINTENANCE');
  await page.getByLabel('Details').fill(details);
}
async function requestsWith(page: Page, details: string) {
  const token = await page.evaluate(() => sessionStorage.getItem('wethaq.gp2.unit'));
  const res = await page.request.get('/api/v1/unit/requests', { headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok()).toBe(true);
  return ((await res.json()).items as { reason?: string }[]).filter(r => r.reason === details).length;
}

test('WA-48: a wrong password says so, and too many attempts say so', async ({ page }) => {
  await signIn(page, 'unit@wethaq.demo', 'not-the-password');
  const banner = page.getByTestId('error-banner');
  await expect(banner).toContainText('Incorrect email or password');
  await expect(banner).not.toContainText('session');
  await page.route('**/api/v1/auth/login', route => route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":{"code":"RATE_LIMITED","message":"Too many sign-in attempts. Wait a minute and try again."}}' }));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(banner).toContainText('Too many sign-in attempts');
});

test.describe('WA-47: the reply of a request is lost', () => {
  test.skip(!PART, 'GP2_PART not set');

  test('after the server committed it: the page finds it by its key and shows it confirmed, once', async ({ page }) => {
    const details = `Lost reply test ${Date.now()}: committed, the answer never arrives`;
    await fillRequest(page, details);
    let sent = 0;
    await page.route('**/api/v1/unit/requests', async route => {
      if (!isPost(route)) return route.fallback();
      sent += 1;
      await route.fetch();                                    // the server handles it completely
      await route.abort('connectionreset');                   // the browser never gets the answer
    });
    await page.getByRole('button', { name: 'Submit request' }).click();
    await expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger', { timeout: 30_000 });
    await expect(page.getByText('Nothing new was sent')).toHaveCount(0);
    expect(sent).toBe(3);                                     // the same key each time
    expect(await requestsWith(page, details)).toBe(1);
    // Verify on the new request lists the fields it compared with the ledger (WA-20).
    await page.getByRole('button', { name: /^Open RQ-/ }).click();
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('verify-result')).toContainText('Verified', { timeout: 20_000 });
    await page.getByTestId('verify-fields').locator('summary').click();
    await expect(page.getByTestId('verify-fields')).toContainText('Requested by');
  });

  test('before the server saw it: the page asks, says that nothing was recorded, and the same form can be sent again', async ({ page }) => {
    const details = `Lost request test ${Date.now()}: the server never sees the first attempts`;
    await fillRequest(page, details);
    await page.route('**/api/v1/unit/requests', route => isPost(route) ? route.abort('connectionrefused') : route.fallback());
    await page.getByRole('button', { name: 'Submit request' }).click();
    await expect(page.getByText('the server has no record of this form')).toBeVisible({ timeout: 30_000 });
    expect(await requestsWith(page, details)).toBe(0);
    await page.unroute('**/api/v1/unit/requests');
    await page.getByRole('button', { name: 'Submit request' }).click();
    await expect(page.getByTestId('operation-status')).toContainText('Confirmed on ledger', { timeout: 20_000 });
    expect(await requestsWith(page, details)).toBe(1);
  });

  test('and the server cannot be asked: the page says that it does not know', async ({ page }) => {
    const details = `Lost connection test ${Date.now()}: committed, then no connection at all`;
    await fillRequest(page, details);
    await page.route('**/api/v1/unit/requests', async route => {
      if (!isPost(route)) return route.fallback();
      await route.fetch(); await route.abort('connectionreset');
    });
    await page.route('**/api/v1/unit/operations?*idempotencyKey=*', route => route.abort('internetdisconnected'));
    await page.getByRole('button', { name: 'Submit request' }).click();
    await expect(page.getByText('We could not confirm the result. It may have been recorded')).toBeVisible({ timeout: 30_000 });
    expect(await requestsWith(page, details)).toBe(1);
  });
});
