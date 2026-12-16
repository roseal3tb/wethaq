// Closure / NFR-03: concurrent ReceiveSupply (Warehouse receiving supplier shipments into one stock key), 10 concurrent
// x 10 rounds, measured from the POST until committed on Fabric and applied to the projection (same rule as
// gf-nfr03.mjs and gf-nfr03-conc2.mjs). Set-up writes (need, order, 100 supplier shipments) are not measured.
// Usage (from wethaq-api): API=... PASS=... DATABASE_URL=... node ../evaluation/gf/gf-nfr03-receive-supply.mjs <new part id>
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
await pg.query(`INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized) VALUES ($1, 'NFR-03 ReceiveSupply concurrency part (synthetic)', 'Smooth', 'Standard', 'units', false) ON CONFLICT DO NOTHING`, [P]);
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'], ['sup1', 'supplier1@wethaq.demo', 'supplier']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p; }
const start = (await pg.query('SELECT now() AS t')).rows[0].t;
log('NFR-03 concurrency for ReceiveSupply on Fabric, part', P);
const today = new Date().toISOString().slice(0, 10); const expected = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
const par = async (items, f) => { for (let i = 0; i < items.length; i += 10) await Promise.all(items.slice(i, i + 10).map(f)); };
const must = (o, what) => { if (o?.state !== 'committed') throw new Error(`${what}: ${JSON.stringify(o)}`); return o; };
must(await write('setup', 'mgt', 'PUT', `/ops/policies/LOC-DS/${P}`, { authorized: true, monthlyQuota: 1000, validFrom: today }), 'policy');
const need = must(await write('setup', 'wh', 'POST', '/ops/purchase-needs', { partId: P, qty: N, reason: 'Stock for the NFR-03 receipt measurement (synthetic)' }), 'raise need').result.needId;
must(await write('setup', 'mgt', 'POST', `/ops/purchase-needs/${need}/decision`, { approve: true, reason: 'Approved for the NFR-03 measurement' }), 'approve need');
const poId = must(await write('setup', 'proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: P, needs: [{ needId: need, qty: N }], expectedDate: expected }), 'order').result.poId;
must(await write('setup', 'sup1', 'POST', `/supplier/purchase-orders/${poId}/response`, { accept: true }), 'accept');
const shs = [];
await par(Array.from({ length: N }), async () => { const o = await write('setup', 'sup1', 'POST', `/supplier/purchase-orders/${poId}/shipments`, { qty: 1 }); if (o?.result?.shipmentId) shs.push(o.result.shipmentId); });
log('set-up done:', need, poId, shs.length, 'inbound shipments of 1 unit');
const receiveStart = (await pg.query('SELECT now() AS t')).rows[0].t;
await par(shs, sh => write('ReceiveSupply x10 concurrent (one stock key)', 'wh', 'POST', `/ops/inbound-shipments/${sh}/receipts`, { acceptedQty: 1, final: true }));
log('ReceiveSupply x10 concurrent', stats(times['ReceiveSupply x10 concurrent (one stock key)'] ?? []));
const end = (await pg.query('SELECT now() AS t')).rows[0].t;
const mv = (await pg.query(`SELECT count(DISTINCT o.operation_id)::int AS ops, count(*)::int AS attempts, count(*) FILTER (WHERE x.validation_code = 'MVCC_READ_CONFLICT')::int AS mvcc,
  round(100.0 * count(*) FILTER (WHERE x.validation_code = 'MVCC_READ_CONFLICT') / count(*), 2) AS mvcc_pct, count(DISTINCT x.block) FILTER (WHERE x.validation_code = 'VALID')::int AS blocks
  FROM operations o JOIN operation_attempts x ON x.operation_id = o.operation_id WHERE o.kind = 'ReceiveSupply' AND o.created_at BETWEEN $1 AND $2`, [receiveStart, end])).rows[0];
const inv = (await pg.query(`SELECT s.on_hand, s.reserved FROM gp2_stock s WHERE s.part_id = $1 AND s.location_id = 'LOC-CW'`, [P])).rows[0];
const ops = (await pg.query(`SELECT kind, state, projection_status, count(*)::int FROM operations WHERE created_at BETWEEN $1 AND $2 GROUP BY 1,2,3 ORDER BY 1`, [start, end])).rows;
console.log(JSON.stringify({ part: P, need, poId, writeStats: Object.fromEntries(Object.entries(times).filter(([k]) => k !== 'setup').map(([k, v]) => [k, stats(v)])), failed,
  mvcc: { ReceiveSupply: mv }, stockAfter: inv, expectedOnHandIncrease: N, operations: ops }, null, 1));
await pg.end();
