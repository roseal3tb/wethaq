// GF E-01 / NFR-03 on real Fabric through the running API: at least 100 operations per write type, measured from the
// POST until the operation is committed on the ledger and applied to the projection; then 10 concurrent writes
// (requests, and approvals that all touch one stock key); reads p95. Mean, p50, p95, max and the MVCC retry ratio.
// Usage (from wethaq-api): API=... PASS=... DATABASE_URL=... node gf-nfr03.mjs <part> [n=100]
// <part>: an unused, non-serialized part (the script sets its policy and opening stock).
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? 'demo';
const [P, NS = '100'] = process.argv.slice(2); const N = Number(NS);
const tok = {}; const portal = {};
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const sleep = ms => new Promise(res => setTimeout(res, ms));
async function http(who, method, path, body, key = randomUUID()) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = key;
  const t0 = performance.now();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined, ms: performance.now() - t0 };
}
async function settle(who, opId) {
  for (let i = 0; i < 3000; i++) {
    const o = (await http(who, 'GET', `/${portal[who]}/operations/${opId}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return o;
    await sleep(20);
  }
  throw new Error(`operation ${opId} did not settle`);
}
const times = {}; const failed = {};
async function write(kind, who, method, path, body) {
  const t0 = performance.now();
  const r = await http(who, method, path, body);
  const id = r.body?.operationId ?? r.body?.error?.operationId;
  if (!id) { (failed[kind] ??= []).push({ http: r.status, error: r.body?.error }); return null; }
  const o = await settle(who, id);
  const ms = performance.now() - t0;
  if (o.state === 'committed') (times[kind] ??= []).push(ms); else (failed[kind] ??= []).push({ state: o.state, rule: o.rule });
  return o;
}
const stats = a => { const t = [...a].sort((x, y) => x - y); const q = p => t[Math.min(t.length - 1, Math.ceil(p / 100 * t.length) - 1)];
  return { n: t.length, mean: Math.round(t.reduce((x, y) => x + y, 0) / t.length), p50: Math.round(q(50)), p95: Math.round(q(95)), max: Math.round(t.at(-1)) }; };

const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unitA', 'unita@wethaq.demo', 'unit']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p;
}
const attemptsBefore = (await pg.query('SELECT max(created_at) AS t FROM operations')).rows[0].t;
const machine = { cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, memGiB: Math.round(os.totalmem() / 2 ** 30), platform: `${os.platform()} ${os.release()}`,
  note: 'Local sandbox: Fabric test-network (2 peers, 1 orderer, Org3/Org4 CAs) in Docker, PostgreSQL in Docker, the API with tsx, all on this one machine (K03: "the local set-up")' };
if (process.env.BASELINE_C) machine.note = 'E-08 Baseline C: the same API with LEDGER_MODE=local (the ledger is tables in the same PostgreSQL; no Fabric, no endorsement, no orderer), on the same machine';
log(process.env.BASELINE_C ? 'NFR-03 workload on Baseline C (no Fabric), part' : 'NFR-03 on Fabric, part', P, 'n', N, machine);
const today = new Date().toISOString().slice(0, 10);
const REASON = 'Planned maintenance of the vehicles this week';

// set-up (not measured)
await write('setup', 'mgt', 'PUT', `/ops/policies/LOC-DS/${P}`, { authorized: true, monthlyQuota: 100000, validFrom: today });
await write('setup', 'wh', 'POST', '/ops/inventory/opening-stock', { partId: P, locationId: 'LOC-CW', onHand: N + 300, source: 'Physical count (synthetic) for NFR-03' });

// 1. sequential, N per type
const reqs = [];
for (let i = 0; i < N; i++) reqs.push((await write('SubmitRequest', 'unitA', 'POST', '/unit/requests', { partId: P, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }))?.result?.requestId);
log('SubmitRequest', stats(times.SubmitRequest));
for (const id of reqs) await write('ApproveRequest', 'mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' });
log('ApproveRequest', stats(times.ApproveRequest));
for (const id of reqs) await write('DispatchShipment', 'wh', 'POST', '/ops/shipments', { requestId: id, qty: 1, carrierId: 'CAR-1' });
log('DispatchShipment', stats(times.DispatchShipment));
for (let i = 0; i < N; i++) await write('RaisePurchaseNeed', 'wh', 'POST', '/ops/purchase-needs', { partId: P, qty: 1, reason: 'NFR-03 measurement of the need path' });
log('RaisePurchaseNeed', stats(times.RaisePurchaseNeed));
// ConfirmReceipt: one request of N, one shipment, N receipts of 1 (as Phase 04)
const big = (await write('setup', 'unitA', 'POST', '/unit/requests', { partId: P, quantity: N, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON })).result.requestId;
await write('setup', 'mgt', 'POST', `/ops/requests/${big}/approval`, { approvedQty: N, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' });
const sh = (await write('setup', 'wh', 'POST', '/ops/shipments', { requestId: big, qty: N, carrierId: 'CAR-1' })).result.shipmentId;
const car = await (await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'carrier1@wethaq.demo', password: PASS, portal: 'delivery' }) })).json();
tok.car1 = car.token; portal.car1 = 'delivery';
await write('setup', 'car1', 'POST', `/delivery/assignments/${sh}/response`, { accept: true });
for (const event of ['PickedUp', 'InTransit']) await write('setup', 'car1', 'POST', `/delivery/assignments/${sh}/transport`, { event });
const rcv = await (await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'receiver.ds@wethaq.demo', password: PASS, portal: 'unit' }) })).json();
tok.rcv = rcv.token; portal.rcv = 'unit';
for (let i = 0; i < N; i++) await write('ConfirmReceipt', 'rcv', 'POST', `/unit/shipments/${sh}/receipts`, { acceptedQty: 1 });
log('ConfirmReceipt', stats(times.ConfirmReceipt));

// 2. 10 concurrent: SubmitRequest (independent keys) and ApproveRequest (all on one stock key: MVCC contention)
const conc = [];
for (let round = 0; round < 10; round++) {
  const got = await Promise.all(Array.from({ length: 10 }, () => write('SubmitRequest x10 concurrent', 'unitA', 'POST', '/unit/requests', { partId: P, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON })));
  conc.push(...got.map(o => o?.result?.requestId).filter(Boolean));
}
log('SubmitRequest x10 concurrent', stats(times['SubmitRequest x10 concurrent']));
for (let i = 0; i < conc.length; i += 10)
  await Promise.all(conc.slice(i, i + 10).map(id => write('ApproveRequest x10 concurrent (one stock key)', 'mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' })));
log('ApproveRequest x10 concurrent', stats(times['ApproveRequest x10 concurrent (one stock key)']));

// 3. reads, N each
const reads = { 'GET /ops/inventory': ['wh', '/ops/inventory'], 'GET /ops/requests/{id}': ['mgt', `/ops/requests/${big}`], 'GET /unit/requests': ['unitA', '/unit/requests'],
  'GET /ops/purchase-needs': ['wh', '/ops/purchase-needs'], 'GET /ops/forecasts': ['wh', '/ops/forecasts'], 'GET /ops/alerts': ['wh', '/ops/alerts'], 'GET /ops/shipments/{id}': ['wh', `/ops/shipments/${sh}`] };
const readStats = {};
for (const [name, [who, path]] of Object.entries(reads)) {
  const t = [];
  for (let i = 0; i < N; i++) { const r = await http(who, 'GET', path); if (r.status === 200) t.push(r.ms); }
  readStats[name] = stats(t); log(name, readStats[name]);
}

// MVCC: attempts of this run that the peers invalidated (MVCC_READ_CONFLICT) and were retried
const mv = (await pg.query(`SELECT o.kind, count(*) FILTER (WHERE a.validation_code = 'MVCC_READ_CONFLICT')::int AS mvcc, count(DISTINCT o.operation_id)::int AS ops, count(*)::int AS attempts
  FROM operations o JOIN operation_attempts a ON a.operation_id = o.operation_id WHERE o.created_at > $1 GROUP BY o.kind ORDER BY o.kind`, [attemptsBefore])).rows;
const writeStats = Object.fromEntries(Object.entries(times).filter(([k]) => k !== 'setup').map(([k, v]) => [k, stats(v)]));
const result = { machine, n: N, writeStats, readStats, failed, mvcc: mv,
  targets: { writeP95Ms: 2000, readP95Ms: 500 },
  verdict: { writes: Object.fromEntries(Object.entries(writeStats).map(([k, v]) => [k, v.p95 <= 2000])), reads: Object.fromEntries(Object.entries(readStats).map(([k, v]) => [k, v.p95 <= 500])) } };
console.log(JSON.stringify(result, null, 1));
await pg.end();
