// Optional browser check of the recovered dashboard: signs in to the original screens and to every portal and opens their
// main pages; fails on a page error, a blocked resource (CSP) or a missing page. Reads only. Needs Playwright on the host
// (npm ci in the repository). Run it from the repository root; the password is the original DEMO_PASSWORD.
//   WEB=http://localhost:8180 PASS=... [SHOTS=<folder>] [CHANNEL=chrome | CHROMIUM=<path>] node fabric/recovered/ui-check.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.cwd() + '/')('@playwright/test');
const { WEB = 'http://localhost:8180', PASS, SHOTS, CHANNEL, CHROMIUM } = process.env;
let pass = 0, fail = 0;
const check = (ok, name, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + JSON.stringify(detail) : ''}`); };
const browser = await chromium.launch({ ...(CHANNEL ? { channel: CHANNEL } : {}), ...(CHROMIUM ? { executablePath: CHROMIUM } : {}) });
async function visit(name, login, fill, pages) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 })).newPage(); const problems = [];
  page.on('pageerror', e => problems.push(e.message.slice(0, 160)));
  page.on('console', m => { if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text().slice(0, 160)); });
  await page.goto(WEB + login); await fill(page); await page.waitForURL(u => !u.pathname.endsWith('login'), { timeout: 20_000 }).catch(() => problems.push('sign-in did not finish'));
  const titles = [];
  for (const p of pages) {
    await page.goto(WEB + p); await page.getByRole('heading').first().waitFor({ timeout: 20_000 }).catch(() => problems.push(`${p}: no heading`)); await page.waitForTimeout(1200);
    const h = (await page.getByRole('heading').first().textContent().catch(() => ''))?.trim(); titles.push(h);
    if (/not found/i.test(h ?? '')) problems.push(`${p}: ${h}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${(name + p).replace(/[^a-z0-9]+/gi, '-')}.png` });
  }
  check(problems.length === 0, `${name}: ${pages.length} pages`, problems.length ? problems : titles); await page.context().close();
}
const portal = (id, email) => [`/portal/${id}/login`, async p => { await p.getByLabel('Email').fill(email); await p.getByLabel('Password').fill(PASS); await p.getByRole('button', { name: 'Sign in' }).click(); }];
await visit('original screens (Planner)', '/login', async p => { await p.getByLabel('Email address').fill('planner@wethaq.demo'); await p.getByLabel('Password', { exact: true }).fill(PASS); await p.getByRole('button', { name: 'Sign in to Wethaq' }).click(); }, ['/overview', '/forecasts', '/inventory', '/shipments', '/requests']);
await visit('operations portal (Management)', ...portal('ops', 'management@wethaq.demo'), ['/portal/ops', '/portal/ops/approvals', '/portal/ops/inventory', '/portal/ops/purchase-needs', '/portal/ops/forecasts', '/portal/ops/audit']);
await visit('unit portal (Requester)', ...portal('unit', 'unit@wethaq.demo'), ['/portal/unit', '/portal/unit/requests', '/portal/unit/shipments']);
await visit('supplier portal', ...portal('supplier', 'supplier1@wethaq.demo'), ['/portal/supplier', '/portal/supplier/purchase-orders']);
await visit('delivery portal', ...portal('delivery', 'carrier1@wethaq.demo'), ['/portal/delivery', '/portal/delivery/assignments']);
await browser.close();
console.log(`Browser: ${pass} PASS, ${fail} FAIL`); process.exit(fail ? 1 : 0);
