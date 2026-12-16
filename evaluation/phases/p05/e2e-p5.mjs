// E2E-P5 (Phase 05, AI & Forecasting) against the running Wethaq API on real Fabric (LEDGER_MODE=fabric) and the
// real forecast service (Python, database role wq_forecast).
// Usage (from wethaq-api, so 'pg' resolves): API=http://127.0.0.1:4000 PASS=<demo password> DATABASE_URL=... \
//   FORECAST_DIR=../forecast-service node /mnt/project-files/wethaq-p05/src/e2e-p5.mjs <part>
// <part>: an unused part with no policy yet. Accounts: p3/p4-demo-accounts.sql.
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS to the demo password') })();
const FDIR = process.env.FORECAST_DIR ?? '../forecast-service';
const [PF] = process.argv.slice(2);
const tok = {}; const portal = {};
let failures = 0; let passes = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const check = (ok, what, extra) => { if (!ok) failures++; else passes++; log(ok ? 'PASS' : 'FAIL', what, extra === undefined ? '' : JSON.stringify(extra)); };
async function http(who, method, path, body, key = randomUUID()) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = key;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined };
}
async function settle(who, opId) {
  for (let i = 0; i < 1200; i++) {
    const o = (await http(who, 'GET', `/${portal[who]}/operations/${opId}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return o;
    await new Promise(res => setTimeout(res, 100));
  }
  throw new Error(`operation ${opId} did not settle`);
}
async function write(who, method, path, body) {
  const r = await http(who, method, path, body);
  if (r.status >= 400 && !r.body?.error?.operationId && !r.body?.operationId) return { http: r.status, error: r.body?.error };
  return { http: r.status, ...(await settle(who, r.body?.operationId ?? r.body.error.operationId)) };
}
const must = (r, what) => { check(r.state === 'committed', what, r.state === 'committed' ? undefined : { http: r.http, state: r.state, rule: r.rule, error: r.error }); return r; };
const today = new Date().toISOString().slice(0, 10);
const sleep = ms => new Promise(res => setTimeout(res, ms));
const service = (...args) => execFileSync('python3', ['-m', 'wethaq_forecast.service', '--once', ...args], { cwd: FDIR, env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const openFor = async part => (await http('wh', 'GET', '/ops/alerts?status=Open')).body.items.filter(a => a.partId === part);
async function waitFor(fn, what, ms = 30000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`); await sleep(500); } }

const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'],
  ['unit', 'unit@wethaq.demo', 'unit']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p;
}
log('E2E-P5 on Fabric, part', PF);

// ---- the part: requestable, 2 in stock, 2 approved -> IP 0 ---------------------------------------------------------------
must(await write('mgt', 'PUT', `/ops/policies/LOC-DS/${PF}`, { authorized: true, monthlyQuota: 500, validFrom: today }), `SetPolicy LOC-DS/${PF}`);
must(await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: PF, locationId: 'LOC-CW', onHand: 2, source: 'Physical count (synthetic) for E2E-P5' }), `RegisterOpeningStock ${PF}=2`);
const sub = must(await write('unit', 'POST', '/unit/requests', { partId: PF, quantity: 2, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Planned maintenance of the vehicles this week' }), `submit ${PF} x2`);
must(await write('mgt', 'POST', `/ops/requests/${sub.result.requestId}/approval`, { approvedQty: 2, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' }), `approve ${sub.result.requestId} 2`);
const pos = (await http('wh', 'GET', '/ops/inventory')).body.items.find(s => s.partId === PF && s.locationId === 'LOC-CW');
check(pos?.ip === 0 && pos.onHand === 2 && pos.reserved === 2, `${PF} IP = on hand 2 + on order 0 - reserved 2 - shortfall 0 = 0 (AI-T1 view)`, pos);

// ---- runs: roles, one active at a time (API-AC-16) -----------------------------------------------------------------------
check((await http('mgt', 'POST', '/ops/forecasts/runs')).status === 403, 'Management cannot queue a forecast run (403)');
const q1 = await http('wh', 'POST', '/ops/forecasts/runs');
check(q1.status === 202 && q1.body.state === 'queued', 'Warehouse queues a manual run: 202 queued', q1.body);
const q2 = await http('proc', 'POST', '/ops/forecasts/runs');
check(q2.status === 409 && q2.body.error.code === 'FORECAST_RUN_ACTIVE', 'a second run while one is queued: 409 FORECAST_RUN_ACTIVE (API-AC-16)', q2.body.error);
const runId = q1.body.runId;
const out = service('--no-monthly');
check(out.includes(`${runId} succeeded`), `forecast service (role wq_forecast) ran ${runId}`, out);
const detail = (await http('proc', 'GET', `/ops/forecasts/runs/${runId}`)).body;
check(detail.state === 'succeeded' && /^[0-9a-f]{64}$/.test(detail.sha256) && detail.verification?.matches === true, 'run succeeded; sha256 recomputed from the stored values matches (FR-AI-05, NFR-05)',
  { sha256: detail.sha256, parts: detail.parts, regimes: detail.regimes, cutoff: detail.dataCutoff });
const fc = (await http('proc', 'GET', `/ops/forecasts?partId=${PF}`)).body.items[0];
check(fc.forecastStatus === 'valid' && fc.values.length === 6 && fc.values[0].value > 0, `${PF} forecast valid, 6 months, regime ${fc.regime} (${fc.method})`, { first: fc.values[0], history: fc.historyMonths });

// ---- AI-T4 / AI-T5: the evaluator raises one alert without any stock movement ---------------------------------------------
const [alert] = await waitFor(async () => { const a = await openFor(PF); return a.length ? a : null; }, 'alert');
const expected = fc.values[0].value * fc.leadDays / 30;
check(alert.forecast.runId === runId && alert.forecast.ip === 0 && Math.abs(alert.forecast.expectedDemand - expected) < 1e-3 && alert.forecast.recommendedQty === Math.ceil(expected),
  'AI-T4: a new forecast with no stock movement raised the alert within one evaluator cycle', alert.forecast);
await sleep(11000);                                                       // two more Resumer passes (RESUME_INTERVAL_S=5)
const again = await openFor(PF);
check(again.length === 1 && again[0].alertId === alert.alertId, 'AI-T5: after more evaluations there is still one open alert for the part', again.map(a => a.alertId));

// ---- alert -> purchase need on Fabric (CR-16, AI-T6) ---------------------------------------------------------------------
check((await http('mgt', 'POST', `/ops/alerts/${alert.alertId}/purchase-need`, { reason: 'Forecast shortage during the lead time' })).status === 403, 'Management cannot convert an alert (403)');
const conv = must(await write('wh', 'POST', `/ops/alerts/${alert.alertId}/purchase-need`, { reason: 'Forecast shortage during the lead time' }), `Warehouse converts ${alert.alertId} (CC-13 source forecast)`);
const needId = conv.result.needId;
const need = (await pg.query('SELECT source, source_alert_id, forecast_hash, qty, status, ledger_block FROM purchase_needs WHERE need_id = $1', [needId])).rows[0];
const runSha = (await pg.query('SELECT sha256 FROM forecast_runs WHERE run_id = $1', [runId])).rows[0].sha256;
check(need?.source === 'forecast' && need.source_alert_id === alert.alertId && need.qty === alert.forecast.recommendedQty && need.status === 'Raised', `${needId} Raised, source forecast, alert ${alert.alertId}`, need);
check(need?.forecast_hash === runSha, 'AI-T6: the need\'s forecastHash on the ledger equals forecast_runs.sha256', { forecastHash: need?.forecast_hash, runSha });
const twice = await http('wh', 'POST', `/ops/alerts/${alert.alertId}/purchase-need`, { reason: 'Forecast shortage during the lead time' });
check(twice.status === 409 && twice.body.error.code === 'ALERT_ALREADY_CONVERTED', 'a second conversion: 409 ALERT_ALREADY_CONVERTED (CR-16)', twice.body.error);
const shown = (await http('wh', 'GET', `/ops/alerts/${alert.alertId}`)).body;
check(shown.conversion?.needId === needId, 'W-07 shows the conversion', shown.conversion);
// BR-14: the need waits for Management like any need; nothing was approved or ordered by the forecast path
const orders = (await pg.query('SELECT count(*)::int AS n FROM purchase_order_needs WHERE need_id = $1', [needId])).rows[0].n;
check(orders === 0 && need.status === 'Raised', 'BR-14: the forecast path raised the need only; no decision and no order', { orders });
must(await write('mgt', 'POST', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: 'Approved after reviewing the forecast' }), `Management approves ${needId} (CC-14)`);

// ---- BR-14 / P5-09 in the database: wq_forecast cannot touch purchase, request, alert or ledger tables ---------------------
const denied = [];
for (const sql of ['SELECT 1 FROM purchase_needs LIMIT 1', "UPDATE purchase_needs SET status = status WHERE need_id = 'x'", 'SELECT 1 FROM purchase_orders LIMIT 1',
  'SELECT 1 FROM supply_requests LIMIT 1', "UPDATE alerts SET status = status WHERE alert_id = 'x'", 'SELECT 1 FROM operations LIMIT 1']) {
  await pg.query('BEGIN'); await pg.query('SET LOCAL ROLE wq_forecast');
  try { await pg.query(sql); denied.push(`ALLOWED ${sql}`); } catch (e) { denied.push(e.code === '42501' ? 'denied' : `other ${e.code}`); }
  await pg.query('ROLLBACK');
}
check(denied.every(d => d === 'denied'), 'P5-09: as wq_forecast every read or write of purchase, request, alert and operation tables is denied (42501)', denied);

// ---- the monthly run: last complete month, queued once per month; parts with no data there get no forecast (CR-17) --------
const before = (await pg.query("SELECT run_id FROM forecast_runs WHERE trigger = 'monthly' AND state <> 'failed'")).rows.map(r => r.run_id);
const mOut = service();
const mRun = /(FR-\d{4}-\d{6}) succeeded/.exec(mOut)?.[1];
if (before.length) {
  check(!mRun, `the monthly run for the last complete month exists (${before.join(', ')}); the service queues no second one`, mOut);
} else {
  const m = mRun && (await http('proc', 'GET', `/ops/forecasts/runs/${mRun}`)).body;
  check(m?.trigger === 'monthly' && m.state === 'succeeded' && m.verification.matches, `monthly run ${mRun} for the last complete month`, { cutoff: m?.dataCutoff, parts: m?.parts });
  const fm = (await http('proc', 'GET', `/ops/forecasts?partId=${PF}`)).body;
  check(fm.run.runId === mRun && (fm.items[0].forecastStatus !== 'none' || fm.items[0].values.length === 0), `${PF} under the monthly run: forecastStatus ${fm.items[0].forecastStatus}, no zero values`, { values: fm.items[0].values.length });
  const closed = await waitFor(async () => (await openFor(PF)).length === 0 ? true : null, 'alert closed');
  check(closed, 'with no forecast for the part in the latest run its open alert is closed (no alert without a forecast, AI-T2)');
}

await pg.end();
log(`E2E-P5: ${passes} PASS, ${failures} FAIL`);
process.exit(failures ? 1 : 0);
