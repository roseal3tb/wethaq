// E-04 usability sessions (UI/UX §10, NFR-04): fresh synthetic data for one participant, so every task starts from the
// same state. Run once per participant before the session (any ledger mode). Prints the participant's task card values.
// Usage (from wethaq-api): API=... PASS=... DATABASE_URL=... node ../evaluation/gf/e04-prep.mjs <participant number 1-99>
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');

const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? 'demo';
const k = String(Number(process.argv[2] ?? NaN)).padStart(2, '0');
if (k === 'NaN') throw new Error('give the participant number');
const A = `UX${k}-A`, S = `UX${k}-S`, B = `UX${k}-B`;               // stocked part, serialized part, part with no stock
const ser = n => `${S}-${n}`;
const tok = {}; const portal = {};
const sleep = ms => new Promise(res => setTimeout(res, ms));
async function http(who, method, path, body) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = randomUUID();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined };
}
async function write(who, method, path, body, what) {
  const r = await http(who, method, path, body);
  const id = r.body?.operationId ?? r.body?.error?.operationId;
  let o = { state: 'http', http: r.status, error: r.body?.error };
  if (id) for (let i = 0; i < 1200; i++) {
    o = (await http(who, 'GET', `/${portal[who]}/operations/${id}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) break;
    await sleep(100);
  }
  if (o.state !== 'committed') throw new Error(`${what}: ${JSON.stringify({ state: o.state, rule: o.rule, http: o.http, error: o.error })}`);
  console.log('ok', what); return o.result ?? {};
}
const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();
await pg.query(`INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized) VALUES
  ($1, 'Hydraulic filter (usability test ' || $4 || ')', 'Smooth', 'Standard', 'units', false),
  ($2, 'Radar module (usability test ' || $4 || ')', 'Lumpy', 'Critical', 'units', true),
  ($3, 'Brake valve (usability test ' || $4 || ')', 'Intermittent', 'Standard', 'units', false) ON CONFLICT DO NOTHING`, [A, S, B, k]);
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'],
  ['proc', 'procurement@wethaq.demo', 'ops'], ['unitA', 'unita@wethaq.demo', 'unit'], ['car1', 'carrier1@wethaq.demo', 'delivery']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p;
}
const today = new Date().toISOString().slice(0, 10);
const later = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
const ask = (part, quantity, reason) => write('unitA', 'POST', '/unit/requests', { partId: part, quantity, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason }, `request ${part} x${quantity}`);

for (const p of [A, S, B]) await write('mgt', 'PUT', `/ops/policies/LOC-DS/${p}`, { authorized: true, monthlyQuota: 50, validFrom: today }, `policy LOC-DS/${p}`);
await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: A, locationId: 'LOC-CW', onHand: 20, source: 'Physical count (synthetic) for usability test' }, `stock ${A} 20`);
await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: S, locationId: 'LOC-CW', onHand: 3, serials: [1, 2, 3].map(ser), source: 'Physical count (synthetic) for usability test' }, `stock ${S} 3 serials`);

// Task 2 (approve with repeat warning) and task 4 (dispatch): RA1 approved and reserved, RA2 waiting with a repeat warning.
const RA1 = (await ask(A, 2, 'Filter change on two generators this week')).requestId;
await write('mgt', 'POST', `/ops/requests/${RA1}/approval`, { approvedQty: 2 }, `approve ${RA1}`);
const RA2 = (await ask(A, 1, 'Third generator also needs the same filter')).requestId;

// Task 3 (receive with a serial that does not match): RS1 dispatched with S-1, S-2 and delivered by CAR-1.
const RS1 = (await ask(S, 2, 'Radar overhaul of the squadron')).requestId;
await write('mgt', 'POST', `/ops/requests/${RS1}/approval`, { approvedQty: 2 }, `approve ${RS1}`);
const SH1 = (await write('wh', 'POST', '/ops/shipments', { requestId: RS1, qty: 2, serials: [ser(1), ser(2)], carrierId: 'CAR-1' }, `dispatch ${RS1}`)).shipmentId;
await write('car1', 'POST', `/delivery/assignments/${SH1}/response`, { accept: true }, 'carrier accepts');
for (const event of ['PickedUp', 'InTransit', 'Delivered']) await write('car1', 'POST', `/delivery/assignments/${SH1}/transport`, { event }, `carrier ${event}`);

// Task 6 (resolve a discrepancy): RS2 dispatched with S-3 and received as missing, so a shortage discrepancy is open.
const RS2 = (await ask(S, 1, 'Spare radar module for the second set')).requestId;
await write('mgt', 'POST', `/ops/requests/${RS2}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Second radar set, confirmed with the unit' }, `approve ${RS2}`);
const SH2 = (await write('wh', 'POST', '/ops/shipments', { requestId: RS2, qty: 1, serials: [ser(3)], carrierId: 'CAR-1' }, `dispatch ${RS2}`)).shipmentId;
await write('car1', 'POST', `/delivery/assignments/${SH2}/response`, { accept: true }, 'carrier accepts');
for (const event of ['PickedUp', 'InTransit', 'Delivered']) await write('car1', 'POST', `/delivery/assignments/${SH2}/transport`, { event }, `carrier ${event}`);
const rc = await write('unitA', 'POST', `/unit/shipments/${SH2}/receipts`, { acceptedQty: 0, missingSerials: [ser(3)], final: true, note: 'The crate arrived empty' }, `receive ${SH2} with S-3 missing`);
const DSC = rc.discrepancyIds?.[0];

// Task 5 (purchase order after partial coverage): RB1 for 5 of a part with no stock -> need of 5; a first order covers 2.
const RB1 = (await ask(B, 5, 'Brake valves for the convoy vehicles')).requestId;
await write('mgt', 'POST', `/ops/requests/${RB1}/approval`, { approvedQty: 5 }, `approve ${RB1}`);
const need = (await http('proc', 'GET', '/ops/purchase-needs')).body.items.find(n => n.partId === B);
await write('mgt2', 'POST', `/ops/purchase-needs/${need.needId}/decision`, { approve: true, reason: 'Shortfall confirmed against stock' }, `approve ${need.needId}`);
const PO1 = (await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: B, needs: [{ needId: need.needId, qty: 2 }], expectedDate: later }, 'first order covers 2')).poId;

await pg.end();
console.log(`\nParticipant ${k} is ready. Task card values:
  T1 submit:    unit portal, unita@ -> part ${A}, quantity 3, any reason
  T2 approve:   ops portal, management@ -> request ${RA2} (repeat warning appears; acknowledge with a reason)
  T3 receive:   unit portal, unita@ -> shipment ${SH1}; the crate holds ${ser(1)} and ${S}-X9 (not ${ser(2)})
  T4 dispatch:  ops portal, dispatcher@ -> request ${RA1}, 2 units, carrier CAR-1
  T5 order:     ops portal, procurement@ -> need ${need.needId} (2 of 5 already on ${PO1}); order the other 3 from SUP-1
  T6 resolve:   ops portal, management@ -> discrepancy ${DSC} (S-3 missing); choose Settle or Reissue`);
