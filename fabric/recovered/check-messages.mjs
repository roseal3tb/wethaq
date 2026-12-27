// Browser check of the corrected messages on the recovered environment (audit findings WA-47, WA-48). It writes nothing: the browser
// drops the form before it leaves, so the server never gets it, and the number of requests must be the same at the end. The third case of
// WA-47 (the server commits and the reply is lost) writes a request; it is tested on disposable networks only (e2e-gp2/lost-reply.spec.ts).
// Needs Playwright on the host (npm ci in the repository). Run it from the repository root; it makes three sign-ins.
//   WEB=http://localhost:8180 PASS=... [CHANNEL=chrome | CHROMIUM=<path>] node fabric/recovered/check-messages.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/')('@playwright/test');
const { WEB = 'http://localhost:8180', PASS, CHANNEL, CHROMIUM } = process.env;
if (!PASS) { console.log('PASS (the demo password) is not set'); process.exit(2); }
let failed = 0;
const check = (ok, name, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); };
const browser = await chromium.launch({ ...(CHANNEL ? { channel: CHANNEL } : {}), ...(CHROMIUM ? { executablePath: CHROMIUM } : {}) });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
page.setDefaultTimeout(30_000);
const signIn = async password => {
  await page.goto(`${WEB}/portal/unit/login`);
  await page.getByLabel('Email').fill('unit@wethaq.demo'); await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
};
const count = async () => page.evaluate(async () => {
  const r = await fetch('/api/v1/unit/requests', { headers: { Authorization: `Bearer ${sessionStorage.getItem('wethaq.gp2.unit')}` } });
  return r.ok ? (await r.json()).items.length : `status ${r.status}`;
});
const shows = async text => page.getByText(text).first().waitFor().then(() => true, () => false);
const main = async () => (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 200);

try {
  // WA-48
  await signIn('not-the-password');
  const banner = page.getByTestId('error-banner'); await banner.waitFor();
  const text = (await banner.innerText()).replace(/\s+/g, ' ');
  check(/Incorrect email or password/.test(text) && !/session/i.test(text), 'WA-48: a wrong password is called a wrong password', text);

  // WA-47: no request leaves the browser from here on
  await signIn(PASS); await page.getByRole('heading', { name: 'Overview' }).waitFor();
  const before = await count(); check(Number.isInteger(before), 'requests of the unit before', String(before));
  let dropped = 0;
  await page.route('**/api/v1/unit/requests', r => { if (r.request().method() !== 'POST') return r.fallback(); dropped++; return r.abort('connectionrefused'); });
  const form = async () => {
    await page.goto(`${WEB}/portal/unit`); await page.getByRole('link', { name: 'New request' }).first().click();
    const part = page.getByLabel('Part'); await part.locator('option').nth(1).waitFor({ state: 'attached' }); await part.selectOption({ index: 1 });
    await page.getByLabel('Quantity').fill('1'); await page.getByLabel('Reason code').selectOption('SCHEDULED_MAINTENANCE');
    await page.getByLabel('Details').fill('Message check: this form never reaches the server');
    await page.getByRole('button', { name: 'Submit request' }).click();
  };
  await form();
  check(await shows('the server has no record of this form'), 'WA-47: the server never got the form, and the page says so after asking it');
  await page.route('**/api/v1/unit/operations?*idempotencyKey=*', r => r.abort('internetdisconnected'));
  await form();
  check(await shows('We could not confirm the result. It may have been recorded'), 'WA-47: no connection at all, and the page says that it does not know');
  check(await page.getByText('Nothing new was sent').count() === 0, 'the old message "Nothing new was sent" is not shown');
  check(dropped >= 2, 'forms dropped in the browser', String(dropped));
  const after = await count(); check(after === before, 'requests of the unit afterwards', String(after));
} catch (e) { check(false, 'stopped', `${String(e.message).split('\n')[0]} | ${await main().catch(() => '')}`); }
await browser.close();
console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`); process.exit(failed ? 1 : 0);
