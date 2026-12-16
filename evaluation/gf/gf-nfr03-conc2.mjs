// GF E-01 / NFR-03, completing the concurrency part for the two other main write types: DispatchShipment and
// ConfirmReceipt, 10 concurrent x 10 rounds, measured from the POST until committed on Fabric and applied to the
// projection (same rule as gf-nfr03.mjs). Set-up writes are not measured. Usage (from wethaq-api):
// API=... PASS=... DATABASE_URL=... node ../evaluation/gf/gf-nfr03-conc2.mjs <new part id>
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1'; const PASS = process.env.PASS ?? 'demo';
const [P] = process.argv.slice(2); const N = 100;
const tok = {}; const portal = {}; const times = {}; const failed = {};
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function http(who, method, path, body) { const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json'; if (method !== 'GET') headers['Idempotency-Key'] = randomUUID();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined }; }
async function write(kind, who, method, path, body) {
  const t0 = performance.now(); const r = await http(who, method, path, body); const id = r.body?.operationId ?? r.body?.error?.operationId;
  if (!id) { (failed[kind] ??= []).push({ http: r.status, error: r.body?.error }); return null; }
  let o; for (let i = 0; i < 3000; i++) { o = (await http(who, 'GET', `/${portal[who]}/operations/${id}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) break; await sleep(20); }
  const ms = performance.now() - t0;
  if (o.state === 'committed') (times[kind] ??= []).push(ms); else (failed[kind] ??= []).push({ state: o.state, rule: o.rule });
  return o;
}
const stats = a => { const t = [...a].sort((x, y) => x - y); const q = p => t[Math.min(t.length - 1, Math.ceil(p / 100 * t.length) - 1)];
  return { n: t.length, mean: Math.round(t.reduce((x, y) => x + y, 0) / t.length), p50: Math.round(q(50)), p95: Math.round(q(95)), max: Math.round(t.at(-1)) }; };
const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();
await pg.query(`INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized) VALUES ($1, 'NFR-03 concurrency part (synthetic)', 'Smooth', 'Standard', 'units', false) ON CONFLICT DO NOTHING`, [P]);
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unitA', 'unita@wethaq.demo', 'unit'], ['car1', 'carrier1@wethaq.demo', 'delivery'], ['rcv', 'receiver.ds@wethaq.demo', 'unit']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p; }
const start = (await pg.query('SELECT now() AS t')).rows[0].t;
log('NFR-03 concurrency for DispatchShipment and ConfirmReceipt on Fabric, part', P);
const today = new Date().toISOString().slice(0, 10); const REASON = 'Planned maintenance of the vehicles this week';
const par = async (items, f) => { for (let i = 0; i < items.length; i += 10) await Promise.all(items.slice(i, i + 10).map(f)); };
await write('setup', 'mgt', 'PUT', `/ops/policies/LOC-DS/${P}`, { authorized: true, monthlyQuota: 100000, validFrom: today });
await write('setup', 'wh', 'POST', '/ops/inventory/opening-stock', { partId: P, locationId: 'LOC-CW', onHand: N + 50, source: 'Physical count (synthetic) for NFR-03' });
const reqs = [];
await par(Array.from({ length: N }), async () => { const o = await write('setup', 'unitA', 'POST', '/unit/requests', { partId: P, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }); reqs.push(o.result.requestId); });
for (const id of reqs) await write('setup', 'mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' });
log('set-up done:', reqs.length, 'approved requests');
const dispatchStart = (await pg.query('SELECT now() AS t')).rows[0].t;
const shs = [];
await par(reqs, async id => { const o = await write('DispatchShipment x10 concurrent (one stock key)', 'wh', 'POST', '/ops/shipments', { requestId: id, qty: 1, carrierId: 'CAR-1' }); if (o?.result?.shipmentId) shs.push(o.result.shipmentId); });
log('DispatchShipment x10 concurrent', stats(times['DispatchShipment x10 concurrent (one stock key)']));
const dispatchEnd = (await pg.query('SELECT now() AS t')).rows[0].t;
await par(shs, async sh => { await write('setup', 'car1', 'POST', `/delivery/assignments/${sh}/response`, { accept: true });
  for (const event of ['PickedUp', 'InTransit']) await write('setup', 'car1', 'POST', `/delivery/assignments/${sh}/transport`, { event }); });
log('carrier set-up done');
const receiveStart = (await pg.query('SELECT now() AS t')).rows[0].t;
await par(shs, sh => write('ConfirmReceipt x10 concurrent', 'rcv', 'POST', `/unit/shipments/${sh}/receipts`, { acceptedQty: 1, final: true }));
log('ConfirmReceipt x10 concurrent', stats(times['ConfirmReceipt x10 concurrent']));
const end = (await pg.query('SELECT now() AS t')).rows[0].t;
const mv = async (kind, a, b) => (await pg.query(`SELECT count(DISTINCT o.operation_id)::int AS ops, count(*)::int AS attempts, count(*) FILTER (WHERE x.validation_code = 'MVCC_READ_CONFLICT')::int AS mvcc,
  round(100.0 * count(*) FILTER (WHERE x.validation_code = 'MVCC_READ_CONFLICT') / count(*), 2) AS mvcc_pct, count(DISTINCT x.block) FILTER (WHERE x.validation_code = 'VALID')::int AS blocks
  FROM operations o JOIN operation_attempts x ON x.operation_id = o.operation_id WHERE o.kind = $1 AND o.created_at BETWEEN $2 AND $3`, [kind, a, b])).rows[0];
const inv = (await pg.query(`SELECT s.on_hand, s.reserved, (SELECT sum(reserved_qty) FROM supply_requests WHERE part_id = $1) AS sum_reserved,
  (SELECT count(*) FROM supply_requests WHERE part_id = $1 AND approved_qty <> unallocated_qty+reserved_qty+in_transit_qty+disputed_qty+received_qty+settled_qty+cancelled_qty) AS inv1_broken,
  (SELECT count(*) FROM supply_requests WHERE part_id = $1 AND received_qty = 1) AS received_requests FROM gp2_stock s WHERE s.part_id = $1 AND s.location_id = 'LOC-CW'`, [P])).rows[0];
const ops = (await pg.query(`SELECT kind, state, projection_status, count(*)::int FROM operations WHERE created_at BETWEEN $1 AND $2 GROUP BY 1,2,3 ORDER BY 1`, [start, end])).rows;
console.log(JSON.stringify({ part: P, writeStats: Object.fromEntries(Object.entries(times).filter(([k]) => k !== 'setup').map(([k, v]) => [k, stats(v)])), failed,
  mvcc: { DispatchShipment: await mv('DispatchShipment', dispatchStart, dispatchEnd), ConfirmReceipt: await mv('ConfirmReceipt', receiveStart, end) }, invariants: inv, operations: ops }, null, 1));
await pg.end();
