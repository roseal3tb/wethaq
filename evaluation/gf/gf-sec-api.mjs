// GF E-02 / NFR-01, API side, on the running API (Fabric ledger):
//  1. role matrix: every GP2 route that names its roles, called by every demo account whose roles are not among them
//     (other portals included): 403, nothing recorded (operations count unchanged);
//  2. scope: another unit, supplier or carrier gets 404, the same as a missing id;
//  3. SSE: a unit's event stream never carries another unit's operation (positive control: the acting unit gets it);
//  4. Admin and Auditor: no business write (part of 1).
// Usage (from wethaq-api): API=... PASS=... DATABASE_URL=... REPO=.. node gf-sec-api.mjs
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? 'demo';
const REPO = process.env.REPO ?? '..';
let pass = 0, fail = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const check = (ok, what, extra) => { ok ? pass++ : fail++; log(ok ? 'PASS' : 'FAIL', what, extra === undefined ? '' : JSON.stringify(extra)); };
const sleep = ms => new Promise(res => setTimeout(res, ms));

const ACCOUNTS = { Requester: ['unit@wethaq.demo', 'unit'], Receiver: ['receiver.ds@wethaq.demo', 'unit'], Management: ['management@wethaq.demo', 'ops'], Warehouse: ['dispatcher@wethaq.demo', 'ops'],
  Procurement: ['procurement@wethaq.demo', 'ops'], Admin: ['admin@wethaq.demo', 'ops'], Auditor: ['auditor1@wethaq.demo', 'ops'], Supplier: ['supplier1@wethaq.demo', 'supplier'], Delivery: ['carrier1@wethaq.demo', 'delivery'] };
const tok = {};
async function login(email, portal) {
  for (;;) {
    const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal }) });
    const b = await r.json(); if (r.status === 200) return b.token;
    if (b.error?.code === 'RATE_LIMITED') { await sleep(65000); continue; }
    throw new Error(`${email}: ${JSON.stringify(b)}`);
  }
}
async function http(t, method, path, body) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${t}` };
  if (method !== 'GET') { headers['Idempotency-Key'] = randomUUID(); headers['Content-Type'] = 'application/json'; }
  const r = await fetch(API + path, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  const x = await r.text(); return { status: r.status, body: x ? JSON.parse(x) : undefined };
}
for (const [role, [email, portal]] of Object.entries(ACCOUNTS)) tok[role] = await login(email, portal);
tok.unitDC = await login('receiver.dc@wethaq.demo', 'unit');
tok.sup2 = await login('supplier2@wethaq.demo', 'supplier');
tok.car2 = await login('carrier2@wethaq.demo', 'delivery');
tok.unitA = await login('unita@wethaq.demo', 'unit');
const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();
const opCount = async () => (await pg.query('SELECT count(*)::int AS n FROM operations')).rows[0].n;

// ---- 1. role matrix -------------------------------------------------------------------------------------------------------
const dir = `${REPO}/wethaq-api/src/gp2`;
const routes = [];
for (const f of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
  const src = readFileSync(`${dir}/${f}`, 'utf8');
  for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\('([^']+)', roles\(([^)]*)\)/g)) {
    const allowed = m[3].includes('FORECAST_ROLES') ? ['Warehouse', 'Management', 'Procurement', 'Auditor'] : [...m[3].matchAll(/'([A-Za-z]+)'/g)].map(x => x[1]);
    routes.push({ method: m[1].toUpperCase(), path: m[2], allowed, file: f });
  }
}
// A route the sweep cannot read must be one of these: they are open to every signed-in account of the portal and show its own rows.
const OPEN = ["'/auth/login'", "'/auth/me'", "'/auth/logout'", '`${base}/health`', '`${base}/operations`', '`${base}/operations/:operationId`', '`${base}/events`'];
const unread = [];
for (const f of readdirSync(dir).filter(f => f.endsWith('.ts'))) for (const m of readFileSync(`${dir}/${f}`, 'utf8').matchAll(/router\.(get|post|put|patch|delete)\(([^,]+),( roles\((?:'|\.\.\.FORECAST_ROLES))?/g)) if (!m[3] && !OPEN.includes(m[2])) unread.push(`${f} ${m[1]} ${m[2]}`);
check(unread.length === 0 && routes.every(r => r.allowed.length), 'every route names its roles, except the seven open to any account of the portal', unread.length ? unread : undefined);
const before = await opCount();
let calls = 0; const leaks = [];
for (const r of routes) {
  const path = r.path.replace(/:[A-Za-z]+/g, 'SEC-X1');
  for (const role of Object.keys(ACCOUNTS)) {
    if (r.allowed.includes(role)) continue;
    const res = await http(tok[role], r.method, path, {});
    calls++;
    if (res.status !== 403) leaks.push({ route: `${r.method} ${r.path}`, role, status: res.status, code: res.body?.error?.code });
  }
}
const after = await opCount();
check(leaks.length === 0, `role matrix: ${routes.length} routes x the roles they do not name = ${calls} calls, all 403`, leaks.length ? leaks : undefined);
check(after === before, 'no operation was recorded by any refused call', { before, after });

// ---- 2. scope -------------------------------------------------------------------------------------------------------------
const one = async sql => (await pg.query(sql)).rows[0];
const dsReq = await one("SELECT request_id FROM supply_requests WHERE ledger_kind = 'supply' AND location_id = 'LOC-DS' ORDER BY request_id DESC LIMIT 1");
const dsShip = await one("SELECT shipment_id FROM gp2_shipments WHERE direction = 'outbound' AND to_ref = 'LOC-DS' AND carrier_id = 'CAR-1' ORDER BY shipment_id DESC LIMIT 1");
const sup1Po = await one("SELECT po_id FROM purchase_orders WHERE supplier_id = 'SUP-1' ORDER BY po_id DESC LIMIT 1");
const same = (a, b) => a.status === 404 && b.status === 404 && a.body?.error?.code === b.body?.error?.code;
const pairs = [
  ['unitDC', `/unit/requests/${dsReq.request_id}`, '/unit/requests/RQ-0000-999999', 'another unit reading a LOC-DS request'],
  ['unitDC', `/unit/shipments/${dsShip.shipment_id}`, '/unit/shipments/SH-0000-999999', 'another unit reading a LOC-DS shipment'],
  ['sup2', `/supplier/purchase-orders/${sup1Po.po_id}`, '/supplier/purchase-orders/PO-0000-999999', 'SUP-2 reading a SUP-1 order'],
  ['car2', `/delivery/assignments/${dsShip.shipment_id}`, '/delivery/assignments/SH-0000-999999', 'CAR-2 reading a CAR-1 assignment']];
for (const [who, p, missing, what] of pairs) { const a = await http(tok[who], 'GET', p); const b = await http(tok[who], 'GET', missing); check(same(a, b), `${what}: 404, the same as a missing id`, { status: a.status, code: a.body?.error?.code }); }
const own = await http(tok.unitA, 'GET', `/unit/requests/${dsReq.request_id}`);
check(own.status === 200, 'positive control: LOC-DS reads its own request');
const wr = await http(tok.unitDC, 'POST', `/unit/shipments/${dsShip.shipment_id}/receipts`, { acceptedQty: 1 });
check(wr.status === 404, 'another unit writing a receipt for a LOC-DS shipment: 404', wr.status);
const sw = await http(tok.sup2, 'POST', `/supplier/purchase-orders/${sup1Po.po_id}/response`, { accept: true });
check(sw.status === 404, 'SUP-2 responding to a SUP-1 order: 404', sw.status);

// ---- 3. SSE: no leak across units ------------------------------------------------------------------------------------------
async function listen(t, path, ms) {
  const ctl = new AbortController(); const got = [];
  const res = await fetch(API + path, { headers: { Authorization: `Bearer ${t}`, Accept: 'text/event-stream' }, signal: ctl.signal });
  const reader = res.body.getReader(); const dec = new TextDecoder();
  const stop = setTimeout(() => ctl.abort(), ms);
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; got.push(dec.decode(value)); } } catch { /* aborted */ }
  clearTimeout(stop); return got.join('');
}
const dcStream = listen(tok.unitDC, '/unit/events', 8000);
const dsStream = listen(tok.unitA, '/unit/events', 8000);
await sleep(500);
const s = await http(tok.unitA, 'POST', '/unit/requests', { partId: process.env.SEC_PART ?? 'SP-085', quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'SSE isolation check of the unit portal' });
const opId = s.body?.operationId;
const [dc, ds] = await Promise.all([dcStream, dsStream]);
check(!!opId && ds.includes(opId), 'positive control: the acting unit (LOC-DS) receives its operation notice', { opId });
check(!dc.includes(opId) && !/RQ-\d{4}-\d{6}/.test(dc.split(opId)[0] ?? ''), 'another unit (LOC-DC) receives nothing about it', { bytes: dc.length });
check(!/reason|serial/i.test(ds), 'the notice carries no reason text or serial numbers (DBC-35)');

await pg.end();
log(`E-02 API: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
