// NFR-03 controlled experiment (post-merge): ApproveRequest on ONE stock key, sequential and 10 concurrent, through
// the running API on Fabric. Same measurement rule as gf-nfr03.mjs: from the POST until the operation is committed on
// the ledger and applied to the projection. Records per phase: n, mean, p50, p95, max, wall time, throughput, attempts,
// MVCC conflicts, distinct blocks of the valid writes, and the stock invariants after the run.
// The network configuration (BatchTimeout etc.) is set outside this script and passed in NETWORK for the record.
// Usage (from wethaq-api): API=... PASS=... DATABASE_URL=... NETWORK='...' node ../evaluation/gf/nfr03-batch-experiment.mjs <unused part> [rounds=10] [sequential=30]
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS'); })();
const [P, RS = '10', SS = '30'] = process.argv.slice(2); const ROUNDS = Number(RS); const SEQ = Number(SS);
const tok = {}; const portal = {};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
async function http(who, method, path, body) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = randomUUID();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined };
}
async function settle(who, id) {
  for (let i = 0; i < 6000; i++) {
    const o = (await http(who, 'GET', `/${portal[who]}/operations/${id}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return o;
    await sleep(20);
  }
  throw new Error(`operation ${id} did not settle`);
}
const ops = { seq: [], conc: [] }; const times = { seq: [], conc: [] }; const failed = { seq: [], conc: [] };
async function write(phase, who, method, path, body) {
  const t0 = performance.now(); const r = await http(who, method, path, body);
  const id = r.body?.operationId ?? r.body?.error?.operationId;
  if (!id) { failed[phase]?.push({ http: r.status, error: r.body?.error }); return null; }
  const o = await settle(who, id); const ms = performance.now() - t0;
  if (phase) { ops[phase].push(id); if (o.state === 'committed') times[phase].push(ms); else failed[phase].push({ state: o.state, rule: o.rule }); }
  return o;
}
const stats = a => { if (!a.length) return { n: 0 }; const t = [...a].sort((x, y) => x - y); const q = p => t[Math.min(t.length - 1, Math.ceil(p / 100 * t.length) - 1)];
  return { n: t.length, mean: Math.round(t.reduce((x, y) => x + y, 0) / t.length), p50: Math.round(q(50)), p95: Math.round(q(95)), max: Math.round(t.at(-1)) }; };

const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unitA', 'unita@wethaq.demo', 'unit']]) {
  // The sign-in limit (10 a minute) stays on: after the A-Z scenario the script waits as the 429 says, at most twice.
  const signIn = () => fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  let r = await signIn();
  for (let n = 0; r.status === 429 && n < 2; n++) { const s = Number(r.headers.get('retry-after')) || 60; console.log(`sign-in limit reached, waiting ${s} s`); await new Promise((done) => setTimeout(done, (s + 1) * 1000)); r = await signIn(); }
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${r.status}`); tok[who] = b.token; portal[who] = p;
}
const today = new Date().toISOString().slice(0, 10);
const REASON = 'Planned maintenance of the vehicles this week';
const need = SEQ + ROUNDS * 10;
await pg.query(`INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized) VALUES ($1, 'NFR-03 experiment part (synthetic)', 'Smooth', 'Standard', 'units', false) ON CONFLICT DO NOTHING`, [P]);
await write(null, 'mgt', 'PUT', `/ops/policies/LOC-DS/${P}`, { authorized: true, monthlyQuota: 100000, validFrom: today });
await write(null, 'wh', 'POST', '/ops/inventory/opening-stock', { partId: P, locationId: 'LOC-CW', onHand: need, source: 'NFR-03 experiment opening stock (synthetic)' });
async function submitMany(k) {   // set-up, not measured: one at a time, so submissions do not contend
  const ids = [];
  for (let i = 0; i < k; i++) { const o = await write(null, 'unitA', 'POST', '/unit/requests', { partId: P, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }); const id = o?.result?.requestId ?? o?.ref?.id; if (o?.state !== 'committed' || !id) throw new Error(`set-up submit failed: ${JSON.stringify(o)}`); ids.push(id); }
  return ids;
}
const approve = (phase, id) => write(phase, 'mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs, NFR-03 experiment' });
const wall = {};
log('NFR-03 experiment', { part: P, rounds: ROUNDS, sequential: SEQ, network: process.env.NETWORK ?? '(not given)' });
const seqIds = await submitMany(SEQ);
let t0 = performance.now(); for (const id of seqIds) await approve('seq', id); wall.seq = performance.now() - t0;
log('sequential ApproveRequest', stats(times.seq));
wall.conc = 0;
for (let r = 0; r < ROUNDS; r++) {
  const ids = await submitMany(10);
  t0 = performance.now(); await Promise.all(ids.map(id => approve('conc', id))); wall.conc += performance.now() - t0;
}
log('10 concurrent ApproveRequest (one stock key)', stats(times.conc));
async function attempts(list) {
  if (!list.length) return null;
  return (await pg.query(`SELECT count(DISTINCT a.operation_id)::int AS ops, count(*)::int AS attempts,
    count(*) FILTER (WHERE a.validation_code = 'MVCC_READ_CONFLICT')::int AS mvcc, count(*) FILTER (WHERE a.validation_code = 'PHANTOM_READ_CONFLICT')::int AS phantom,
    count(DISTINCT a.block) FILTER (WHERE a.validation_code = 'VALID')::int AS blocks FROM operation_attempts a WHERE a.operation_id = ANY($1)`, [list])).rows[0];
}
const stock = (await pg.query('SELECT on_hand, reserved FROM gp2_stock WHERE part_id = $1 AND location_id = $2', [P, 'LOC-CW'])).rows[0];
const approvedReserved = (await pg.query(`SELECT coalesce(sum(approved_qty),0)::int AS approved FROM supply_requests WHERE part_id = $1 AND status <> 'Rejected'`, [P])).rows[0];
const result = {
  part: P, network: process.env.NETWORK ?? null,
  sequential: { ...stats(times.seq), wallMs: Math.round(wall.seq), throughputPerS: +(times.seq.length / (wall.seq / 1000)).toFixed(2), ledger: await attempts(ops.seq), failed: failed.seq },
  concurrent10: { ...stats(times.conc), wallMs: Math.round(wall.conc), throughputPerS: +(times.conc.length / (wall.conc / 1000)).toFixed(2), ledger: await attempts(ops.conc), failed: failed.conc },
  correctness: { onHand: stock?.on_hand, reserved: stock?.reserved, approvedQty: approvedReserved.approved, reservedEqualsApproved: stock?.reserved === approvedReserved.approved, reservedWithinOnHand: stock?.reserved <= stock?.on_hand },
  target: { writeP95Ms: 2000, source: 'Requirements Baseline V1.3, NFR-03' }
};
console.log(JSON.stringify(result, null, 1));
await pg.end();
