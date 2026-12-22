// Deterministic fixture for e2e-gp2/forecasting.spec.ts. Through the API only (valid operations), for an unused part
// with no policy: authorize it for LOC-DS, register an opening stock of 2 at LOC-CW, and have the unit request 2 and
// Management approve them. The spec then runs a forecast (P-04), the Alert Evaluator raises one open, unconverted
// alert (inventory position 0 against the expected demand in the lead time), and W-07 converts it once.
// Usage: API=http://127.0.0.1:4000 PASS=<demo password> node evaluation/phases/p05/forecasting-spec-fixture.mjs SP-074
// then:  GP2_FORECAST_PART=SP-074 GP2_FORECAST_DIR=<forecast-service> DATABASE_URL=... npx playwright test e2e-gp2/forecasting.spec.ts
// Scratch installs only: never the team database.
import { randomUUID } from 'node:crypto';

const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS to the demo password'); })();
const [PART] = process.argv.slice(2);
if (!/^[A-Za-z0-9_-]{1,64}$/.test(PART ?? '')) throw new Error('usage: forecasting-spec-fixture.mjs <unused part id>');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function login(email, portal) {
  for (let i = 0; i < 12; i++) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal }) });
    if (r.status === 429) { await sleep(10_000); continue; }
    const b = await r.json(); if (!b.token) throw new Error(`login ${email}: ${r.status}`); return { token: b.token, portal };
  }
  throw new Error(`login ${email}: rate limited`);
}
async function write(who, method, path, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${who.token}`, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
  const b = await r.json().catch(() => null);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(b?.error ?? b)}`);
  const op = b?.operationId;
  if (op) for (let i = 0; i < 300; i++) {
    const o = await (await fetch(`${API}/${who.portal}/operations/${op}`, { headers: { Authorization: `Bearer ${who.token}` } })).json();
    if (o.state === 'committed' && o.projectionStatus === 'applied') return o;
    if (['rejected', 'failed', 'voided'].includes(o.state)) throw new Error(`${path}: ${o.state} ${o.rule}`);
    await sleep(200);
  }
  return b;
}

const mgt = await login('management@wethaq.demo', 'ops');
const wh = await login('dispatcher@wethaq.demo', 'ops');
const unit = await login('unit@wethaq.demo', 'unit');
const today = new Date().toISOString().slice(0, 10);
await write(mgt, 'PUT', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 500, validFrom: today });
await write(wh, 'POST', '/ops/inventory/opening-stock', { partId: PART, locationId: 'LOC-CW', onHand: 2, source: 'Physical count (synthetic) for forecasting.spec' });
const sub = await write(unit, 'POST', '/unit/requests', { partId: PART, quantity: 2, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Planned maintenance of the vehicles this week' });
const requestId = sub.result?.requestId;
await write(mgt, 'POST', `/ops/requests/${requestId}/approval`, { approvedQty: 2, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' });
console.log(JSON.stringify({ part: PART, requestId, approved: 2, openingStock: 2 }));
