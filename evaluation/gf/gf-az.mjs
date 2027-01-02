// GF E-05: the Final A–Z Acceptance Scenario S0..S15 (Implementation Plan V1 §12) on real Fabric through the running
// API, the forecast service and, for S2(b) and the Auditor's ledger read, the Fabric gateway directly.
// Invariants are checked after every step: INV-1 per request, PO-INV-1 per order, PN-INV-1 per need,
// reserved <= onHand, onOrder = open quantity of the part's orders, quota used <= 20.
// Usage (from wethaq-api): API=... PASS=<demo password> DATABASE_URL=... FORECAST_DIR=../forecast-service ROOT=.. \
//   node ../evaluation/gf/gf-az.mjs <part>       (part: an unused serialized part, gf-demo.sql P-1042..1049)
import { randomUUID, createHash, createPrivateKey } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');
const grpc = require('@grpc/grpc-js');
const { connect, signers } = require('@hyperledger/fabric-gateway');

const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? 'demo';
const ROOT = process.env.ROOT ?? '..';
const FDIR = process.env.FORECAST_DIR ?? '../forecast-service';
const [P] = process.argv.slice(2);
const tok = {}; const portal = {}; const users = {};
let failures = 0; let passes = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const check = (ok, what, extra) => { if (!ok) failures++; else passes++; log(ok ? 'PASS' : 'FAIL', what, extra === undefined ? '' : JSON.stringify(extra)); };
const step = s => log(`==== ${s}`);
const H = s => createHash('sha256').update(s).digest('hex');
const sleep = ms => new Promise(res => setTimeout(res, ms));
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
    await sleep(100);
  }
  throw new Error(`operation ${opId} did not settle`);
}
async function write(who, method, path, body) {
  const r = await http(who, method, path, body);
  if (r.status >= 400 && !r.body?.error?.operationId && !r.body?.operationId) return { http: r.status, error: r.body?.error };
  return { http: r.status, ...(await settle(who, r.body?.operationId ?? r.body.error.operationId)) };
}
const must = (r, what) => { check(r.state === 'committed', what, r.state === 'committed' ? undefined : { http: r.http, state: r.state, rule: r.rule, error: r.error }); return r; };
const rejected = (r, rule, what) => check(r.state === 'rejected' && r.rule === rule, `${what}: ${r.http} ${rule}, recorded on the ledger`, { http: r.http, state: r.state, rule: r.rule });
const today = new Date().toISOString().slice(0, 10);
const expected = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
const NOTE = 'Checked against the delivery papers today';

const req = async id => (await http('mgt', 'GET', `/ops/requests/${id}`)).body;
const stock = async (loc = 'LOC-CW') => (await http('wh', 'GET', '/ops/inventory')).body.items.find(s => s.partId === P && s.locationId === loc);
const needs = async () => (await http('proc', 'GET', '/ops/purchase-needs')).body.items.filter(n => n.partId === P);
const need = async id => (await needs()).find(n => n.needId === id);
const orders = async () => (await http('proc', 'GET', '/ops/purchase-orders')).body.items.filter(o => o.partId === P);
const po = async id => (await http('proc', 'GET', `/ops/purchase-orders/${id}`)).body;
const sum = q => Object.values(q).reduce((a, b) => a + b, 0);
const reqIds = [];

/** The invariants of §12, after each step. */
async function invariants(s) {
  const bad = [];
  for (const id of reqIds) { const r = await req(id); if (r.approvedQty == null) continue; if (sum(r.quantities) !== r.approvedQty) bad.push(`INV-1 ${id} ${JSON.stringify(r.quantities)} != ${r.approvedQty}`); }
  const os = await orders();
  for (const o of os) if (sum(o.quantities) !== o.ordered) bad.push(`PO-INV-1 ${o.poId}`);
  for (const n of await needs()) if (n.unordered + n.onOrder + n.delivered + n.closed !== n.qty) bad.push(`PN-INV-1 ${n.needId}`);
  const st = await stock();
  if (st && st.reserved > st.onHand) bad.push(`reserved ${st.reserved} > onHand ${st.onHand}`);
  const open = os.reduce((a, o) => a + o.open, 0);
  if (st && st.onOrder !== open) bad.push(`onOrder ${st.onOrder} != open ${open}`);
  const cat = (await http('unitA', 'GET', '/unit/catalog')).body.items.find(i => i.partId === P);
  if (cat && cat.usedThisMonth > 20) bad.push(`quota ${cat.usedThisMonth} > 20`);
  check(bad.length === 0, `${s}: invariants hold (INV-1, PO-INV-1, PN-INV-1, reserved <= onHand, onOrder = open, quota <= 20)`, bad.length ? bad : undefined);
}
async function transport(sh, events = ['PickedUp', 'InTransit', 'Delivered']) {
  must(await write('car1', 'POST', `/delivery/assignments/${sh}/response`, { accept: true }), `CAR-1 accepts ${sh}`);
  for (const event of events) must(await write('car1', 'POST', `/delivery/assignments/${sh}/transport`, { event }), `CAR-1 ${event} ${sh}`);
}

// ---- Fabric gateway (S2b and the Auditor's ledger read) ----------------------------------------------------------------------
const NET = `${ROOT}/fabric/fabric-samples/test-network`;
const tls = readFileSync(`${NET}/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt`);
const gclient = new grpc.Client('localhost:7051', grpc.credentials.createSsl(tls), { 'grpc.ssl_target_name_override': 'peer0.org1.example.com' });
const gw = name => { const dir = `${ROOT}/fabric/identities/org1/${name}/msp`;
  return connect({ client: gclient, identity: { mspId: 'Org1MSP', credentials: readFileSync(`${dir}/signcerts/cert.pem`) }, signer: signers.newPrivateKeySigner(createPrivateKey(readFileSync(`${dir}/keystore/key.pem`))) }); };
const supply = name => gw(name).getNetwork('wethaq').getContract('wethaq', 'WethaqSupply');
const gmsg = e => [e.message, ...(e.details ?? []).map(d => d.message)].join(' | ');

const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'],
  ['aud', 'auditor1@wethaq.demo', 'ops'], ['unitA', 'unita@wethaq.demo', 'unit'], ['sup1', 'supplier1@wethaq.demo', 'supplier'], ['sup2', 'supplier2@wethaq.demo', 'supplier'], ['car1', 'carrier1@wethaq.demo', 'delivery']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p; users[who] = b.user;
}
log('GF A–Z on Fabric, part', P, 'unitA roles', users.unitA.roles);
const S = n => `${P}-S${n}`, T = n => `${P}-T${n}`;

step('S0 set-up: SetPolicy A x P = 20, SetConfig, RegisterOpeningStock 6 (S1-S6)');
// Opt-in for the clean CI installation only; normal runs must use the existing warehouse setting.
if (process.env.GP2_AZ_FRESH === '1') {
  const cfg = await pg.query("SELECT value->>'value' AS id FROM ledger_state WHERE object_type = 'cfg' AND attributes = ARRAY['warehouse_id'] AND deleted_at IS NULL");
  if (cfg.rows.length && cfg.rows[0].id !== 'LOC-CW') throw new Error('Fresh CI requires LOC-CW; refusing to change an existing warehouse');
  if (!cfg.rows.length) {
    const set = must(await write('mgt', 'PUT', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' }), 'SetConfig warehouse_id = LOC-CW');
    if (set.state !== 'committed') throw new Error('Fresh CI warehouse setup failed');
  }
}
must(await write('mgt', 'PUT', `/ops/policies/LOC-DS/${P}`, { authorized: true, monthlyQuota: 20, validFrom: today }), `SetPolicy LOC-DS/${P} quota 20`);
must(await write('mgt', 'PUT', '/ops/ledger-config/max_allocations_per_tx', { value: 25 }), 'SetConfig max_allocations_per_tx = 25');
must(await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: P, locationId: 'LOC-CW', onHand: 6, serials: [1, 2, 3, 4, 5, 6].map(S), source: 'Physical count (synthetic) for the A-Z run' }), 'RegisterOpeningStock 6 serials');
let st = await stock();
check(st.onHand === 6 && st.reserved === 0, 'stock onHand 6, reserved 0', st);

step('S1 R1: request 10, Urgent');
const s1 = must(await write('unitA', 'POST', '/unit/requests', { partId: P, quantity: 10, priority: 'Urgent', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Radar overhaul of the squadron this month' }), 'R1 submitted');
const R1 = s1.result.requestId; reqIds.push(R1);
check((await req(R1)).status === 'Submitted', `${R1} Submitted`);

step('S2 separation of duties');
const opsBefore = (await pg.query('SELECT count(*)::int AS n FROM operations')).rows[0].n;
const a2 = await http('unitA', 'POST', `/ops/requests/${R1}/approval`, { approvedQty: 10 });
const opsAfter = (await pg.query('SELECT count(*)::int AS n FROM operations')).rows[0].n;
check([401, 403].includes(a2.status) && opsAfter === opsBefore, `(a) the requester forcing the approval route: ${a2.status}, nothing sent`, a2.body?.error);
const sodOp = `gf-sod-${randomUUID()}`;
const now = new Date(); const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);
let sod;
try {
  sod = JSON.parse(Buffer.from(await supply('wq-management').submitTransaction('ApproveRequest', JSON.stringify({ operationId: sodOp, actorId: users.unitA.id, requestId: R1, approvedQty: 10,
    approvedAt: now.toISOString().replace('Z', '+00:00'), quotaMonth: month, repeatWarningRequired: false, repeatWarningAcknowledged: false }))).toString());
} catch (e) { sod = { err: gmsg(e) }; }
check(sod.outcome === 'Rejected' && sod.rule === 'SOD_VIOLATION', '(b) direct ApproveRequest, Management identity, actorId = the requester: SOD_VIOLATION recorded (op~ Rejected + rej~)', sod);
check((await req(R1)).status === 'Submitted', `${R1} still Submitted`);
await invariants('S2');

step('S3 approve R1 10');
must(await write('mgt', 'POST', `/ops/requests/${R1}/approval`, { approvedQty: 10 }), `approve ${R1} 10`);
let r1 = await req(R1);
let ns = await needs();
const PN1 = ns.find(n => n.requestId === R1)?.needId;
check(r1.quantities.reserved === 6 && r1.quantities.unallocated === 4 && r1.status === 'Partially Reserved', `${R1}: reserved 6, unallocated 4, Partially Reserved`, { q: r1.quantities, status: r1.status, seq: r1.approvalSeq });
check(PN1 && ns.find(n => n.needId === PN1).qty === 4 && ns.find(n => n.needId === PN1).source === 'shortfall', `PN-1 ${PN1}: 4, shortfall`);
let cat = (await http('unitA', 'GET', '/unit/catalog')).body.items.find(i => i.partId === P);
check(cat.usedThisMonth === 10, 'quota used 10', cat);
await invariants('S3');

step('S4 R2: request 2; repeat warning must be acknowledged');
// A fresh isolated run deliberately uses the same synthetic reason as R1 to exercise randomized commitments.
const r2Op = must(await write('unitA', 'POST', '/unit/requests', { partId: P, quantity: 2, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE',
  reason: process.env.GP2_AZ_FRESH === '1' ? 'Radar overhaul of the squadron this month' : 'Second radar set needs the same module' }), 'R2 submitted');
const R2 = r2Op.result.requestId;
reqIds.push(R2);
const noAck = await http('mgt', 'POST', `/ops/requests/${R2}/approval`, { approvedQty: 2 });
check(noAck.status === 422 && noAck.body.error.code === 'REPEAT_WARNING_NOT_ACKNOWLEDGED' && !noAck.body.error.operationId, 'approval without acknowledgement: 422 before sending', noAck.body.error?.code);
must(await write('mgt', 'POST', `/ops/requests/${R2}/approval`, { approvedQty: 2, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate radar set, confirmed with the unit' }), `approve ${R2} 2 with acknowledgement`);
const r2 = await req(R2);
ns = await needs(); const PN2 = ns.find(n => n.requestId === R2)?.needId;
st = await stock();
check(r2.quantities.unallocated === 2 && PN2 && st.shortfall === 6, `${R2}: unallocated 2; PN-2 ${PN2}; shortfall 6`, { q: r2.quantities, shortfall: st.shortfall });
const onChainR2 = (await http('mgt', 'GET', `/ops/requests/${R2}/verify`)).body;
check(onChainR2.verified === true, `${R2} verified against the ledger (the repeat-warning fields are on chain)`, onChainR2.checks?.filter(c => /repeat/i.test(c.field ?? c.name ?? '')));
cat = (await http('unitA', 'GET', '/unit/catalog')).body.items.find(i => i.partId === P);
check(cat.usedThisMonth === 12, 'quota used 12', cat.usedThisMonth);
await invariants('S4');

step('S5 dispatch 6 (S1-S6) to R1, CAR-1, transport, receipt by serial');
const SH1 = must(await write('wh', 'POST', '/ops/shipments', { requestId: R1, qty: 6, serials: [1, 2, 3, 4, 5, 6].map(S), carrierId: 'CAR-1' }), 'dispatch 6 with CAR-1').result.shipmentId;
await transport(SH1);
must(await write('unitA', 'POST', `/unit/shipments/${SH1}/receipts`, { acceptedQty: 6, acceptedSerials: [1, 2, 3, 4, 5, 6].map(S), final: true }), 'unitA receives 6 by serial');
r1 = await req(R1);
check(r1.quantities.received === 6 && r1.quantities.unallocated === 4 && r1.status === 'Partially Received', `${R1}: received 6, unallocated 4, Partially Received`, { q: r1.quantities, status: r1.status });
await invariants('S5');

step('S6 approve PN-1 and PN-2, issue PO-1 to SUP-1 (PN-1 4 + PN-2 2)');
for (const id of [PN1, PN2]) {
  // Since F-03 (DBC-33, PR #49) a system need raised by a request approval may be approved by the manager whose approval
  // raised it; before F-03 that was SOD_VIOLATION and a second manager decided. Accept either outcome, never both.
  const self = await write('mgt', 'POST', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: NOTE });
  if (self?.state === 'committed') check(true, `approve ${id}: the manager whose approval raised the system need (DBC-33, F-03)`);
  else {
    if (self?.rule === 'SOD_VIOLATION') check(true, `${id} was raised by the approving manager: SOD_VIOLATION (pre-F-03 chaincode), decided by the second manager`);
    must(await write('mgt2', 'POST', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: NOTE }), `approve ${id}`);
  }
}
const cov = (await http('proc', 'GET', `/ops/purchase-needs/${PN1}`)).body.coverage;
check(cov && cov.uncovered === 6, 'coverage before the order: uncovered 6', cov);
const PO1 = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: P, needs: [{ needId: PN1, qty: 4 }, { needId: PN2, qty: 2 }], expectedDate: expected }), 'PO-1 issued').result.poId;
let o1 = await po(PO1); st = await stock();
check(o1.ordered === 6 && o1.quantities.unshipped === 6 && st.onOrder === 6, `${PO1}: ordered 6, unshipped 6; onOrder 6`, { q: o1.quantities, onOrder: st.onOrder });
check((await need(PN1)).status === 'Ordered' && (await need(PN2)).status === 'Ordered', 'PN-1 and PN-2 Ordered');
await invariants('S6');

step('S7 SUP-1 accepts with a date and ships 6 (T1-T6)');
must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO1}/response`, { accept: true, expectedDate: expected }), 'SUP-1 accepts');
const IB1 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO1}/shipments`, { qty: 6, serials: [1, 2, 3, 4, 5, 6].map(T) }), 'SUP-1 ships 6').result.shipmentId;
o1 = await po(PO1);
check(o1.quantities.inTransit === 6 && o1.status === 'Shipped', `${PO1}: inTransit 6, Shipped`, { q: o1.quantities, status: o1.status });
await invariants('S7');

step('S8 inbound receipt: 5 accepted (T1-T5), 1 damaged (T6)');
const rc = must(await write('wh', 'POST', `/ops/inbound-shipments/${IB1}/receipts`, { acceptedQty: 5, damagedQty: 1, acceptedSerials: [1, 2, 3, 4, 5].map(T), damagedSerials: [T(6)], final: true, note: 'T6 casing cracked on arrival' }), 'receive 5 + 1 damaged');
const DSC1 = rc.result.discrepancyIds?.[0];
o1 = await po(PO1); st = await stock(); r1 = await req(R1); let r2b = await req(R2);
check(o1.quantities.accepted === 5 && o1.quantities.disputed === 1, `${PO1}: accepted 5, disputed 1`, o1.quantities);
check(st.onHand === 5 && st.quarantined === 1 && st.onOrder === 1 && st.shortfall === 1, 'stock: onHand 5, quarantined 1, onOrder 1, shortfall 1', st);
check(r1.quantities.reserved === 4 && r2b.quantities.reserved === 1, `FIFO: ${R1} +4 (reserved 4), ${R2} +1`, { r1: r1.quantities, r2: r2b.quantities });
check((await need(PN1)).status === 'Closed – Fulfilled' && (await need(PN2)).delivered === 1 && (await need(PN2)).onOrder === 1, 'PN-1 Closed – Fulfilled; PN-2 delivered 1, onOrder 1');
check(!!DSC1, `DSC-1 ${DSC1} (Damaged 1)`);
await invariants('S8');

step('S9 DSC-1 Replace 1 -> SUP-1 ships T7 -> receive');
must(await write('mgt', 'POST', `/ops/discrepancies/${DSC1}/resolution`, { resolution: 'Replace', qty: 1, serials: [T(6)], decision: 'Supplier replaces the cracked module', disposition: 'Written off and returned with the replacement' }), 'Replace 1');
const IB2 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO1}/shipments`, { qty: 1, serials: [T(7)] }), 'SUP-1 ships T7').result.shipmentId;
must(await write('wh', 'POST', `/ops/inbound-shipments/${IB2}/receipts`, { acceptedQty: 1, acceptedSerials: [T(7)], final: true }), 'receive T7');
o1 = await po(PO1); st = await stock(); r2b = await req(R2);
check(o1.quantities.accepted === 6 && o1.status === 'Closed', `${PO1}: accepted 6, Closed`, { q: o1.quantities, status: o1.status });
const ib1 = (await http('wh', 'GET', `/ops/inbound-shipments/${IB1}`)).body;
check(ib1.serials?.find(x => x.serialNo === T(6))?.status === 'WrittenOff', 'T6 WrittenOff', ib1.serials?.find(x => x.serialNo === T(6)));
check(r2b.quantities.reserved === 2 && (await need(PN2)).status === 'Closed – Fulfilled' && st.shortfall === 0 && st.onOrder === 0, `FIFO: ${R2} reserved 2; PN-2 Closed – Fulfilled; shortfall 0, onOrder 0`, { r2: r2b.quantities, st });
await invariants('S9');

step('S10 dispatch R2 2 (T5, T7) -> transport -> receive');
const SH2 = must(await write('wh', 'POST', '/ops/shipments', { requestId: R2, qty: 2, serials: [T(5), T(7)], carrierId: 'CAR-1' }), 'dispatch R2').result.shipmentId;
await transport(SH2);
must(await write('unitA', 'POST', `/unit/shipments/${SH2}/receipts`, { acceptedQty: 2, acceptedSerials: [T(5), T(7)], final: true }), 'receive 2');
check((await req(R2)).status === 'Closed – Fulfilled', `${R2} Closed – Fulfilled`);
await invariants('S10');

step('S11 dispatch R1 4 (T1-T4); the receiver finds X9 instead of T4');
const SH3 = must(await write('wh', 'POST', '/ops/shipments', { requestId: R1, qty: 4, serials: [1, 2, 3, 4].map(T), carrierId: 'CAR-1' }), 'dispatch R1 4').result.shipmentId;
await transport(SH3);
const before11 = JSON.stringify((await req(R1)).quantities);
rejected(await write('unitA', 'POST', `/unit/shipments/${SH3}/receipts`, { acceptedQty: 4, acceptedSerials: [T(1), T(2), T(3), `${P}-X9`] }), 'SerialNotInShipment', '(a) accepting X9');
check(JSON.stringify((await req(R1)).quantities) === before11, '(a) nothing changed');
const rc11 = must(await write('unitA', 'POST', `/unit/shipments/${SH3}/receipts`, { acceptedQty: 3, acceptedSerials: [1, 2, 3].map(T), missingSerials: [T(4)], presentedUnknownSerials: [`${P}-X9`], final: true, note: 'X9 arrived in place of T4' }), '(b) accept T1-T3, mismatch T4 / X9');
const DSC2 = rc11.result.discrepancyIds?.[0];
r1 = await req(R1);
const dsc2 = (await http('mgt', 'GET', `/ops/discrepancies/${DSC2}`)).body;
check(r1.quantities.received === 9 && r1.quantities.disputed === 1, `${R1}: received 9, disputed 1`, r1.quantities);
check(dsc2.type === 'SerialMismatch', `DSC-2 ${DSC2} SerialMismatch`, { type: dsc2.type, expected: dsc2.expectedSerials, presented: dsc2.presentedSerials });
const t4 = (await http('unitA', 'GET', `/unit/shipments/${SH3}`)).body.serials.find(x => x.serialNo === T(4));
check(t4?.status === 'Held', 'T4 Held', t4);
await invariants('S11');

step('S12 DSC-2 Reissue T4 (Management, not the receiver)');
const re = must(await write('mgt', 'POST', `/ops/discrepancies/${DSC2}/resolution`, { resolution: 'Reissue', qty: 1, serials: [T(4)], decision: 'Send another module, T4 declared lost' }), 'Reissue');
const PN3 = re.result.needId;
r1 = await req(R1); st = await stock();
const t4b = (await http('unitA', 'GET', `/unit/shipments/${SH3}`)).body.serials.find(x => x.serialNo === T(4));
check(t4b?.status === 'Lost', 'T4 Lost', t4b?.status);
check(r1.quantities.unallocated === 1 && st.onHand === 0 && PN3 && (await need(PN3)).source === 'shortfall' && (await need(PN3)).qty === 1, `${R1} unallocated 1, onHand 0, PN-3 ${PN3} (1, shortfall)`, { q: r1.quantities, onHand: st.onHand });
check(r1.status === 'Partially Received', `${R1} Partially Received (awaiting procurement)`, r1.status);
await invariants('S12');

step('S13 PN-3 -> PO-2 1 -> SUP-1 ships T8 -> receive -> FIFO -> dispatch -> transport -> receipt');
must(await write('mgt2', 'POST', `/ops/purchase-needs/${PN3}/decision`, { approve: true, reason: NOTE }), 'approve PN-3 (second manager; the reissuing manager raised it)');
const PO2 = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: P, needs: [{ needId: PN3, qty: 1 }], expectedDate: expected }), 'PO-2 issued').result.poId;
must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO2}/response`, { accept: true, expectedDate: expected }), 'SUP-1 accepts PO-2');
const IB3 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO2}/shipments`, { qty: 1, serials: [T(8)] }), 'SUP-1 ships T8').result.shipmentId;
must(await write('wh', 'POST', `/ops/inbound-shipments/${IB3}/receipts`, { acceptedQty: 1, acceptedSerials: [T(8)], final: true }), 'receive T8');
check((await req(R1)).quantities.reserved === 1, `FIFO reserves T8 for ${R1}`);
const SH4 = must(await write('wh', 'POST', '/ops/shipments', { requestId: R1, qty: 1, serials: [T(8)], carrierId: 'CAR-1' }), 'dispatch T8').result.shipmentId;
await transport(SH4);
must(await write('unitA', 'POST', `/unit/shipments/${SH4}/receipts`, { acceptedQty: 1, acceptedSerials: [T(8)], final: true }), 'receive T8');
r1 = await req(R1);
check((await po(PO2)).status === 'Closed' && (await need(PN3)).status === 'Closed – Fulfilled' && r1.quantities.received === 10 && r1.status === 'Closed – Fulfilled',
  `PO-2 Closed; PN-3 Closed – Fulfilled; ${R1} received 10, Closed – Fulfilled`, { q: r1.quantities, status: r1.status });
await invariants('S13');

step('S14 manual forecast -> alert without stock movement -> PN-4 -> second conversion 409 -> Management rejects PN-4');
const stockKey = (await pg.query('SELECT ledger_block, ledger_tx_index FROM gp2_stock WHERE part_id = $1 AND location_id = $2', [P, 'LOC-CW'])).rows[0];
const run = await http('wh', 'POST', '/ops/forecasts/runs');
check(run.status === 202, 'manual run queued', run.body);
const out = execFileSync('python3', ['-m', 'wethaq_forecast.service', '--once', '--no-monthly'], { cwd: FDIR, env: process.env, encoding: 'utf8' }).trim();
check(out.includes(`${run.body.runId} succeeded`), `forecast service ran ${run.body.runId}`, out);
let alert;
for (let i = 0; i < 60 && !alert; i++) { alert = (await http('wh', 'GET', '/ops/alerts?status=Open')).body.items.find(a => a.partId === P); if (!alert) await sleep(500); }
const stockKey2 = (await pg.query('SELECT ledger_block, ledger_tx_index FROM gp2_stock WHERE part_id = $1 AND location_id = $2', [P, 'LOC-CW'])).rows[0];
check(alert && alert.forecast.runId === run.body.runId && alert.forecast.recommendedQty > 0 && JSON.stringify(stockKey) === JSON.stringify(stockKey2),
  'alert for the part with a recommendation, with no new stock movement', { forecast: alert?.forecast, stock: stockKey2 });
const conv = must(await write('wh', 'POST', `/ops/alerts/${alert.alertId}/purchase-need`, { reason: 'Forecast shortage for the radar module' }), 'convert to PN-4');
const PN4 = conv.result.needId;
const pn4 = (await pg.query('SELECT forecast_hash, source FROM purchase_needs WHERE need_id = $1', [PN4])).rows[0];
const runSha = (await pg.query('SELECT sha256 FROM forecast_runs WHERE run_id = $1', [run.body.runId])).rows[0].sha256;
check(pn4.source === 'forecast' && pn4.forecast_hash === runSha, `PN-4 ${PN4}: forecast hash on the ledger = run sha256`, pn4);
const twice = await http('wh', 'POST', `/ops/alerts/${alert.alertId}/purchase-need`, { reason: 'Forecast shortage for the radar module' });
check(twice.status === 409, 'second conversion: 409', twice.body.error?.code);
must(await write('mgt', 'POST', `/ops/purchase-needs/${PN4}/decision`, { approve: false, reason: 'Stock plan covers next quarter already' }), 'Management rejects PN-4');
check((await need(PN4)).status === 'Rejected' && !(await orders()).some(o => o.links?.includes?.(PN4)), 'PN-4 Rejected; no purchase order from the forecast');
await invariants('S14');

step('S15 verification, tampering, rebuild, the Auditor');
let v = (await http('aud', 'GET', `/ops/requests/${R1}/verify`)).body;
check(v.verified === true && v.reason.status === 'Verified', `Auditor: ${R1} Verified`, { verified: v.verified, reason: v.reason?.status });
const content = (await pg.query("SELECT operation_id AS id, text FROM gp2_content WHERE ref_type = 'req' AND ref_id = $1 AND field = 'reason' ORDER BY created_at DESC LIMIT 1", [R1])).rows[0];
await pg.query("UPDATE gp2_content SET text = $2 WHERE operation_id = $1 AND field = 'reason'", [content.id, content.text + ' (edited)']);
v = (await http('aud', 'GET', `/ops/requests/${R1}/verify`)).body;
check(v.verified === false && v.reason.status === 'Integrity Mismatch', 'a manual edit of the R1 reason in PostgreSQL: Integrity Mismatch', v.reason);
await sleep(11000);
const still = (await pg.query("SELECT text FROM gp2_content WHERE operation_id = $1 AND field = 'reason'", [content.id])).rows[0].text;
const finding = (await pg.query("SELECT kind, status FROM integrity_findings WHERE ref_type = 'req' AND ref_id = $1 AND field = 'reason'", [R1])).rows;
check(still.endsWith('(edited)') && finding.some(f => f.kind === 'Integrity Mismatch' && f.status === 'Open'), 'finding recorded (Open); the text was not silently corrected', finding);
await pg.query("UPDATE gp2_content SET text = $2 WHERE operation_id = $1 AND field = 'reason'", [content.id, content.text]);          // restore the demo text by hand; the finding stays
check((await http('aud', 'GET', `/ops/requests/${R1}/verify`)).body.reason.status === 'Verified', 'after restoring the text by hand: Verified again (the finding stays on record)');
let ledgerOp;
try { ledgerOp = JSON.parse(Buffer.from(await supply('wq-auditor').evaluateTransaction('GetOperation', sodOp)).toString()); } catch (e) { ledgerOp = { err: gmsg(e) }; }
check(ledgerOp.outcome === 'Rejected' && ledgerOp.rule === 'SOD_VIOLATION', 'Auditor reads the S2(b) rejected attempt from the ledger', ledgerOp);
const tl = (await http('aud', 'GET', `/ops/requests/${R1}`)).body.timeline ?? [];
check(tl.length >= 2, `Auditor sees ${R1}'s committed operations in its timeline`, tl.map(t => `${t.kind}:${t.state ?? t.outcome}`));
const rej = await http('aud', 'GET', `/ops/shipments/${SH3}`);
check(rej.status === 200, `Auditor reads shipment ${SH3} (the S11 rejected receipt is on the ledger and in operations)`);
const rejRow = (await pg.query("SELECT state, rule FROM operations WHERE kind = 'ConfirmReceipt' AND ref_id = $1 AND state = 'rejected'", [SH3])).rows;
check(rejRow.some(x => x.rule === 'SerialNotInShipment'), 'the rejected receipt attempt is recorded', rejRow);

// ---- S15b: private text commitments, disposable CI only; never print text or nonce values -------------------------
if (process.env.GP2_AZ_FRESH === '1') {
  step('S15b: private randomized commitments (fresh Fabric only)');
  const rows = (await pg.query("SELECT operation_id, ref_id, text, text_hash, commitment_nonce FROM gp2_content WHERE ref_type = 'req' AND ref_id = ANY($1) AND field = 'reason'", [[R1, R2]])).rows;
  const a = rows.find(x => x.ref_id === R1), b = rows.find(x => x.ref_id === R2);
  if (rows.length !== 2 || !a || !b || ![a,b].every(x => /^[0-9a-f]{64}$/.test(x.commitment_nonce ?? ''))) {
    throw new Error('Expected two fresh request reason commitments with private 256-bit nonces');
  }
  check(a.text === b.text && a.commitment_nonce !== b.commitment_nonce && a.text_hash !== b.text_hash,
    'same request reason generates different private nonces and commitments');
  check([a,b].every(x => x.text_hash === H('wethaq:text:v1:' + x.text + ':' + x.commitment_nonce) && x.text_hash !== H(x.text)),
    'both commitments recompute from their private nonce, not plain SHA-256');
  const av = (await http('aud', 'GET', `/ops/requests/${R1}/verify`)).body;
  const bv = (await http('aud', 'GET', `/ops/requests/${R2}/verify`)).body;
  check(av.verified === true && bv.verified === true && av.reason.onChainHash === a.text_hash && bv.reason.onChainHash === b.text_hash,
    'Auditor verifies both commitments against Fabric');
  const apiBodies = [av, bv, s1, r2Op, await req(R1), await req(R2)];
  const serialized = JSON.stringify(apiBodies);
  check([a,b].every(x => !serialized.includes(x.commitment_nonce)) && !/"(?:commitment_nonce|commitmentNonce|nonce)"\s*:/i.test(serialized),
    'sampled request, verification and operation DTOs contain no nonce');
  const allPrivate = (await pg.query('SELECT commitment_nonce FROM gp2_content WHERE commitment_nonce IS NOT NULL')).rows.map(x => x.commitment_nonce);
  check(allPrivate.length >= 2 && allPrivate.every(n => /^[0-9a-f]{64}$/.test(n)) && new Set(allPrivate).size === allPrivate.length,
    'all new private content rows in this run have distinct 256-bit nonces', { rows: allPrivate.length });
  // Read full serialized blocks from Fabric's QSCC, including proposal arguments and write sets (not the DB projection).
  // Exact UTF-8 byte search of known synthetic plaintext and nonce strings, not a general proof against all encodings.
  const { common } = require('@hyperledger/fabric-protos');
  const qscc = gw('wq-auditor').getNetwork('wethaq').getContract('qscc');
  const info = common.BlockchainInfo.deserializeBinary(await qscc.evaluateTransaction('GetChainInfo', 'wethaq'));
  const height = Number(info.getHeight());
  if (!Number.isSafeInteger(height) || height < 1 || height > 1000) throw new Error('Unexpected disposable channel height');
  let nonceFound = false, textFound = false;
  const foundHashes = new Set();
  for (let i = 0; i < height; i++) {
    const bytes = Buffer.from(await qscc.evaluateTransaction('GetBlockByNumber', 'wethaq', String(i)));
    if (allPrivate.some(n => bytes.includes(Buffer.from(n, 'utf8')))) nonceFound = true;
    if (bytes.includes(Buffer.from(a.text, 'utf8'))) textFound = true;
    for (const x of [a,b]) if (bytes.includes(Buffer.from(x.text_hash, 'utf8'))) foundHashes.add(x.text_hash);
  }
  check(!nonceFound && !textFound && foundHashes.size === 2,
    'raw Fabric blocks contain both commitments but neither known request plaintext nor any sampled private nonce',
    { blocks: height, nonceRows: allPrivate.length, matchedCommitments: foundHashes.size });
  // Bounded reversible fault injection on the disposable CI database only.
  try {
    await pg.query("UPDATE gp2_content SET commitment_nonce = $2 WHERE operation_id = $1 AND field = 'reason'", [a.operation_id, b.commitment_nonce]);
    const changed = (await http('aud', 'GET', `/ops/requests/${R1}/verify`)).body;
    check(changed.verified === false && changed.reason.status === 'Integrity Mismatch', 'wrong private nonce detected as Integrity Mismatch');
  } finally {
    await pg.query("UPDATE gp2_content SET commitment_nonce = $2 WHERE operation_id = $1 AND field = 'reason'", [a.operation_id, a.commitment_nonce]);
  }
  check((await http('aud', 'GET', `/ops/requests/${R1}/verify`)).body.reason.status === 'Verified',
    'restoring the original private nonce restores verification');
}

// S16: same-part concurrent approvals, isolated synthetic case (no forced endorsement divergence).
if (process.env.GP2_AZ_FRESH === '1') {
  step('S16 concurrent approval safety and cleanup');
  const baseline = await stock();
  const quota0 = (await http('unitA','GET','/unit/catalog')).body.items.find(i=>i.partId===P).usedThisMonth;
  const requests = await Promise.all([1,2].map(n=>write('unitA','POST','/unit/requests',{partId:P,quantity:1,priority:'Routine',
    reasonCode:'SCHEDULED_MAINTENANCE',reason:'Synthetic concurrent approval trial '+n})));
  if(!requests.every(o=>o.state==='committed'&&o.result?.requestId)) throw Error('Concurrent test setup did not commit');
  const ids=requests.map(o=>o.result.requestId);
  reqIds.push(...ids);
  const approve=(i)=>write(i===0?'mgt':'mgt2','POST',`/ops/requests/${ids[i]}/approval`,{approvedQty:1,acknowledgeRepeatWarning:true,repeatWarningReason:'Concurrent independent synthetic request'});
  const first=await Promise.all([0,1].map(approve));
  check(first.every(o=>o.state==='committed'||(o.state==='failed'&&o.rule==='CONCURRENT_UPDATE')),
    'concurrent approvals either commit or explicitly refuse a bounded concurrency conflict',first.map(o=>({state:o.state,rule:o.rule})));
  const final=[];
  for(let i=0;i<2;i++){
    if(first[i].state==='failed'&&first[i].rule==='CONCURRENT_UPDATE') final.push(await approve(i)); // explicit new key, no blind duplicate retry
    else final.push(first[i]);
  }
  check(final.every(o=>o.state==='committed'),'both requests eventually commit one approval each');
  const opIds=[...new Set([...first,...final].map(o=>o.operationId).filter(Boolean))];
  const att=(await pg.query('SELECT state, validation_code FROM operation_attempts WHERE operation_id = ANY($1)',[opIds])).rows;
  log('INFO concurrency observations (not a forced divergent-peer case)',{attempts:att.length,endorseFailed:att.filter(x=>x.state==='endorse_failed').length,
    invalid:att.filter(x=>x.state==='invalid').length,valid:att.filter(x=>x.state==='valid').length});
  const rr=await Promise.all(ids.map(req)), nn=(await needs()).filter(n=>ids.includes(n.requestId));
  const ss=await stock(), quota1=(await http('unitA','GET','/unit/catalog')).body.items.find(i=>i.partId===P).usedThisMonth;
  check(rr.every(r=>r.approvedQty===1&&r.quantities.unallocated===1)&&nn.length===2&&ids.every(id=>nn.filter(n=>n.requestId===id&&n.qty===1).length===1),
    'each request has one unallocated unit and one purchase need with no duplicate issuance');
  check(ss.shortfall===baseline.shortfall+2&&ss.onHand===baseline.onHand&&ss.reserved===baseline.reserved&&quota1===quota0+2,
    'both approvals conserve stock and consume exactly two quota units');
  await invariants('S16 concurrent approvals');
  for(const id of ids){
    must(await write('unitA','POST',`/unit/requests/${id}/cancellation-requests`,{quantity:1,reason:'Cleanup of synthetic concurrent approval trial'}),'request cancellation after concurrence');
    must(await write('mgt','POST',`/ops/requests/${id}/cancellation-decision`,{approve:true,reason:'Close synthetic concurrent approval trial'}),'approve cancellation after concurrence');
  }
  check((await Promise.all(ids.map(req))).every(r=>r.status==='Cancelled'&&r.quantities.cancelled===1)&&
    (await stock()).shortfall===baseline.shortfall&&(await http('unitA','GET','/unit/catalog')).body.items.find(i=>i.partId===P).usedThisMonth===quota0,
    'both trial requests cancel cleanly and restore the prior shortfall and quota');
  await invariants('S16 cleanup');
}

// S17: close the proactive replenishment loop, using a distinct clean synthetic part.
if (process.env.GP2_AZ_FRESH === '1') {
  step('S17 approved demand -> forecast -> purchase -> receipt -> renewed demand and forecast');
  const part = 'P-1043';
  if(P === part) throw Error('S17 requires the reserved independent part P-1043');
  const fetchStock = async () => (await http('wh','GET','/ops/inventory')).body.items.find(s=>s.partId===part&&s.locationId==='LOC-CW');
  const fetchAlerts = async () => (await http('wh','GET','/ops/alerts?status=Open')).body.items.filter(a=>a.partId===part&&a.locationId==='LOC-CW'&&a.type==='Forecast shortage');
  const waitFor = async (f,label) => {
    for(let i=0;i<90;i++){const v=await f();if(v)return v;await sleep(500);}
    throw Error('S17 timeout: '+label);
  };
  const demand = async cutoff => (await pg.query('SELECT approved_qty FROM approved_demand_monthly WHERE part_id=$1 AND month=$2',[part,cutoff])).rows[0]?.approved_qty ?? 0;
  const runForecast = async () => {
    const q=await http('wh','POST','/ops/forecasts/runs');
    if(q.status!==202) throw Error('S17 forecast queue failed: '+q.status);
    const output=execFileSync('python3',['-m','wethaq_forecast.service','--once','--no-monthly'],{cwd:FDIR,env:process.env,encoding:'utf8'}).trim();
    if(!output.includes(q.body.runId+' succeeded')) throw Error('S17 forecast worker did not succeed');
    const detail=(await http('proc','GET','/ops/forecasts/runs/'+q.body.runId)).body;
    const forecast=(await http('wh','GET','/ops/forecasts?partId='+part)).body.items[0];
    check(detail.state==='succeeded'&&detail.verification?.matches===true&&forecast.forecastStatus==='valid'&&forecast.values.length===6,
      'S17 forecast run succeeded with verified digest and valid six-month forecast',{runId:detail.runId,cutoff:detail.dataCutoff,first:forecast.values[0]?.value});
    return {detail,forecast};
  };
  const fresh = await pg.query('SELECT count(*)::int AS n FROM supply_requests WHERE part_id=$1',[part]);
  if(fresh.rows[0].n!==0||await fetchStock()) throw Error('S17 requires unused part and no stock row');
  const initialSerials=[part+'-F1',part+'-F2'];
  must(await write('mgt','PUT','/ops/policies/LOC-DS/'+part,{authorized:true,monthlyQuota:500,validFrom:today}),'S17 authorize distinct part');
  must(await write('wh','POST','/ops/inventory/opening-stock',{partId:part,locationId:'LOC-CW',onHand:2,serials:initialSerials,source:'Synthetic physical count for feedback loop'}),'S17 register two units');
  const fulfill = async (serials,reason) => {
    const n=serials.length;
    const rq=must(await write('unitA','POST','/unit/requests',{partId:part,quantity:n,priority:'Routine',reasonCode:'SCHEDULED_MAINTENANCE',reason}),'S17 submit demand').result.requestId;
    must(await write('mgt','POST','/ops/requests/'+rq+'/approval',{approvedQty:n,acknowledgeRepeatWarning:true,repeatWarningReason:'Separate synthetic maintenance demand'}),'S17 approve demand');
    const sh=must(await write('wh','POST','/ops/shipments',{requestId:rq,qty:n,serials,carrierId:'CAR-1'}),'S17 dispatch reserved stock').result.shipmentId;
    await transport(sh);
    must(await write('unitA','POST','/unit/shipments/'+sh+'/receipts',{acceptedQty:n,acceptedSerials:serials,final:true}),'S17 receive demand at unit');
    const rr=await req(rq);
    check(rr.status==='Closed – Fulfilled'&&rr.quantities.received===n&&rr.approvedQty===n,'S17 fulfilled request quantity reconciles',{requestId:rq,quantity:n});
  };
  await fulfill(initialSerials,'Initial synthetic maintenance demand for the feedback loop');
  const first=await runForecast();
  check(await demand(first.detail.dataCutoff)===2,'S17 first forecast input reflects two approved units, not purchase receipts');
  const a=await waitFor(async()=> (await fetchAlerts()).find(x=>x.forecast.runId===first.detail.runId),'first forecast shortage');
  const qty=a.forecast.recommendedQty;
  if(!Number.isInteger(qty)||qty<1||qty>25) throw Error('S17 synthetic order must be within the test allocation cap (1–25)');
  check(a.forecast.ip===0&&qty===Math.ceil(a.forecast.expectedDemand-1e-9),'S17 shortage recommendation corresponds to inventory position and lead-time demand',{qty,forecast:a.forecast});
  const conv=must(await write('wh','POST','/ops/alerts/'+a.alertId+'/purchase-need',{reason:'Synthetic forecast replenishment to cover lead-time demand'}),'S17 convert shortage into a need');
  const pn=conv.result.needId;
  const pnRow=(await pg.query('SELECT source, source_alert_id, forecast_hash, qty, status FROM purchase_needs WHERE need_id=$1',[pn])).rows[0];
  check(pnRow.source==='forecast'&&pnRow.source_alert_id===a.alertId&&pnRow.forecast_hash===first.detail.sha256&&pnRow.qty===qty&&pnRow.status==='Raised',
    'S17 forecast need is linked to its run hash and awaits human approval');
  must(await write('mgt','POST','/ops/purchase-needs/'+pn+'/decision',{approve:true,reason:'Reviewed forecast replenishment for the synthetic trial'}),'S17 Management approves the need');
  const purchase=must(await write('proc','POST','/ops/purchase-orders',{supplierId:'SUP-1',partId:part,needs:[{needId:pn,qty}],expectedDate:expected}),'S17 procurement issues replenishment').result.poId;
  const ordered=await fetchStock();
  check(ordered.onHand===0&&ordered.onOrder===qty&&ordered.ip===qty,'S17 inventory position includes open order, not physical receipt',{onHand:ordered.onHand,onOrder:ordered.onOrder,ip:ordered.ip});
  const closed=await waitFor(async()=>{const x=(await http('wh','GET','/ops/alerts/'+a.alertId)).body;return x.status==='Closed'?x:null;},'alert closes on inventory position coverage');
  check(closed.conversion?.needId===pn&&closed.forecast.ip===qty,'S17 alert closes on order coverage while the need remains traceable');
  must(await write('sup1','POST','/supplier/purchase-orders/'+purchase+'/response',{accept:true,expectedDate:expected}),'S17 supplier accepts replenishment');
  const incomingSerials=Array.from({length:qty},(_,i)=>part+'-R'+(i+1));
  const incoming=must(await write('sup1','POST','/supplier/purchase-orders/'+purchase+'/shipments',{qty,serials:incomingSerials}),'S17 supplier ships replenishment').result.shipmentId;
  must(await write('wh','POST','/ops/inbound-shipments/'+incoming+'/receipts',{acceptedQty:qty,acceptedSerials:incomingSerials,final:true}),'S17 warehouse receives replenishment');
  const received=await fetchStock(), needDetail=(await http('proc','GET','/ops/purchase-needs/'+pn)).body;
  check(received.onHand===qty&&received.onOrder===0&&received.ip===qty&&needDetail.status==='Closed – Fulfilled'&&(await po(purchase)).status==='Closed',
    'S17 physical replenishment reconciles and closes the purchase order and need');
  check(await demand(first.detail.dataCutoff)===2,'S17 procurement receipt does not double-count demand');
  await fulfill(incomingSerials,'New synthetic approved maintenance demand consumes the replenishment');
  const second=await runForecast();
  check(second.detail.runId!==first.detail.runId&&second.detail.dataCutoff===first.detail.dataCutoff&&await demand(second.detail.dataCutoff)===2+qty,
    'S17 second run sees subsequent approved demand in the same monthly input',{first:first.detail.runId,second:second.detail.runId,approved:2+qty});
  const prior=(await http('proc','GET','/ops/forecasts/runs/'+first.detail.runId)).body;
  check(prior.sha256===first.detail.sha256&&prior.verification?.matches===true,'S17 earlier forecast run remains immutable and verifiable');
  const next=await waitFor(async()=> (await fetchAlerts()).find(x=>x.forecast.runId===second.detail.runId),'new forecast shortage');
  check(next.alertId!==a.alertId&&!next.conversion&&next.forecast.ip===0&&(await fetchStock()).onHand===0,
    'S17 feedback loop raises a distinct actionable shortage after replenishment is consumed');

  step('S18 Management rejects the forecast need -> only a later run plans again');
  const getAlert = async id => (await http('wh','GET','/ops/alerts/'+id)).body;
  const convert = (id,reason) => write('wh','POST','/ops/alerts/'+id+'/purchase-need',{reason});
  const refused=must(await convert(next.alertId,'Synthetic forecast need that Management will reject'),'S18 convert the new shortage into a need').result.needId;
  must(await write('mgt','POST','/ops/purchase-needs/'+refused+'/decision',{approve:false,reason:'Synthetic rejection: wait for the next forecast'}),'S18 Management rejects the need');
  // read the refusal itself: its body names the first conversion, which write() would follow and report as committed
  const again=await http('wh','POST','/ops/alerts/'+next.alertId+'/purchase-need',{reason:'Second conversion of the same alert must be refused'});
  const held=await getAlert(next.alertId);
  check(again.status===409&&again.body?.error?.code==='ALERT_ALREADY_CONVERTED'&&held.status==='Open'&&(await fetchAlerts()).length===1,
    'S18 within the same run the rejection stands: no second conversion and no new alert',{http:again.status,code:again.body?.error?.code,alert:held.status});
  const third=await runForecast();
  const replanned=await waitFor(async()=> (await fetchAlerts()).find(x=>x.forecast.runId===third.detail.runId&&x.alertId!==next.alertId),'new alert after the rejected need');
  const old=await getAlert(next.alertId);
  check(old.status==='Closed'&&old.conversion?.needId===refused&&!replanned.conversion&&(await fetchAlerts()).length===1,
    'S18 the later run closes the old alert, keeps its trace, and raises one new alert',{old:old.alertId,new:replanned.alertId});
  const pn2=must(await convert(replanned.alertId,'Synthetic forecast need after the rejected one'),'S18 a person converts the new alert').result.needId;
  const rows=(await pg.query('SELECT need_id, status, source_alert_id, forecast_hash FROM purchase_needs WHERE need_id = ANY($1)',[[refused,pn2]])).rows;
  const r0=rows.find(r=>r.need_id===refused), r1=rows.find(r=>r.need_id===pn2);
  check(pn2!==refused&&r0.status==='Rejected'&&r1.status==='Raised'&&r1.source_alert_id===replanned.alertId&&r1.forecast_hash===third.detail.sha256,
    'S18 the rejected need stays rejected and the new need waits for Management');
  must(await write('mgt','POST','/ops/purchase-needs/'+pn2+'/decision',{approve:true,reason:'Reviewed again after the later forecast'}),'S18 Management approves the new need');
}

// S19: separation of duties follows the person's account, not the role it has today, and each Operations role reads only its
// rows (Baseline V1.3 5.1 and 5.2; WA-01, WA-02, WA-08). The same role identities as the API, straight to the gateway.
if (process.env.GP2_AZ_FRESH === '1') {
  step('S19 conflicting steps by one account after a role change, and what each Operations role may read');
  const direct = async (identity, fn, input) => { const operationId = `gf-s19-${randomUUID()}`;
    try { return JSON.parse(Buffer.from(await supply(identity).submitTransaction(fn, JSON.stringify({ operationId, ...input }))).toString()); } catch (e) { return { err: gmsg(e) }; } };
  const reads = async (identity, type, id) => { try { await supply(identity).evaluateTransaction('GetObject', type, JSON.stringify([id])); return 'read'; }
    catch (e) { return gmsg(e).includes('NOT_FOUND_OR_OUT_OF_SCOPE') ? 'hidden' : gmsg(e); } };
  const sodRejected = (r, what) => check(r.outcome === 'Rejected' && r.rule === 'SOD_VIOLATION', `S19 ${what}: SOD_VIOLATION recorded`, r);

  const rq = must(await write('unitA', 'POST', '/unit/requests', { partId: P, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Synthetic request for the visibility check' }), 'S19 request submitted').result.requestId;
  reqIds.push(rq);
  const seen = async () => ({ wh: (await http('wh', 'GET', `/ops/requests/${rq}`)).status, proc: (await http('proc', 'GET', `/ops/requests/${rq}`)).status, mgt: (await http('mgt', 'GET', `/ops/requests/${rq}`)).status,
    whList: (await http('wh', 'GET', '/ops/requests')).body.items.some(x => x.requestId === rq), procList: (await http('proc', 'GET', '/ops/requests')).body.items.some(x => x.requestId === rq),
    whLedger: await reads('wq-warehouse', 'req', rq), procLedger: await reads('wq-procurement', 'req', rq), mgtLedger: await reads('wq-management', 'req', rq) });
  const a = await seen();
  check(a.wh === 404 && a.proc === 404 && a.mgt === 200 && !a.whList && !a.procList && a.whLedger === 'hidden' && a.procLedger === 'hidden' && a.mgtLedger === 'read',
    'S19 a request waiting for approval is hidden from Warehouse and Procurement, in the API and on the ledger', a);
  must(await write('mgt', 'POST', `/ops/requests/${rq}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate synthetic request for the check' }), 'S19 approve the request');
  const b = await seen();
  check(b.wh === 200 && b.proc === 200 && b.whList && b.procList && b.whLedger === 'read' && b.procLedger === 'read', 'S19 once approved with a shortfall, Warehouse and Procurement may read it', b);
  const ship = await Promise.all([http('proc', 'GET', '/ops/shipments'), http('proc', 'GET', `/ops/shipments/${SH3}`)]);
  const shipLedger = { proc: await reads('wq-procurement', 'shp', SH3), wh: await reads('wq-warehouse', 'shp', SH3) };
  check(ship.every(x => x.status === 403) && shipLedger.proc === 'hidden' && shipLedger.wh === 'read', 'S19 Procurement reads no outbound shipment, in the API or on the ledger', { http: ship.map(x => x.status), shipLedger });

  const before = (await req(rq)).quantities;
  sodRejected(await direct('wq-warehouse', 'DispatchShipment', { actorId: users.mgt.id, shipmentId: `SH-S19-${Date.now()}`, requestId: rq, qty: 1 }), 'the manager who approved the request dispatches it as Warehouse');
  check(JSON.stringify((await req(rq)).quantities) === JSON.stringify(before), 'S19 the refused dispatch changed no quantity', before);

  // The need raised by the warehouse account in S18 and approved by Management: ordered, shipped and received by the right people only.
  const pn = (await http('mgt', 'GET', '/ops/purchase-needs')).body.items.find(n => n.partId === 'P-1043' && n.status === 'Approved' && n.unordered > 0);
  if (!pn) throw Error('S19 needs the approved need of S18');
  const order = { supplierId: 'SUP-1', partId: 'P-1043', needs: [{ needId: pn.needId, qty: pn.unordered }], expectedDate: expected };
  sodRejected(await direct('wq-procurement', 'IssuePurchaseOrder', { actorId: users.wh.id, poId: `PO-S19-${Date.now()}`, ...order }), 'the account that raised the need issues its order as Procurement');
  const poId = must(await write('proc', 'POST', '/ops/purchase-orders', order), 'S19 another Procurement account issues the order').result.poId;
  must(await write('sup1', 'POST', `/supplier/purchase-orders/${poId}/response`, { accept: true, expectedDate: expected }), 'S19 supplier accepts');
  const sns = Array.from({ length: pn.unordered }, (_, i) => `P-1043-V${i + 1}`);
  const inb = must(await write('sup1', 'POST', `/supplier/purchase-orders/${poId}/shipments`, { qty: pn.unordered, serials: sns }), 'S19 supplier ships').result.shipmentId;
  sodRejected(await direct('wq-warehouse', 'ReceiveSupply', { actorId: users.proc.id, shipmentId: inb, receiptNo: 1, acceptedQty: pn.unordered, damagedQty: 0, shortageQty: 0, mismatchQty: 0, final: true }), 'the account that issued the order receives it as Warehouse');
  must(await write('wh', 'POST', `/ops/inbound-shipments/${inb}/receipts`, { acceptedQty: pn.unordered, acceptedSerials: sns, final: true }), 'S19 the warehouse account receives the supply');
  const inbProc = await http('proc', 'GET', `/ops/inbound-shipments/${inb}`), inbWh = await http('wh', 'GET', `/ops/inbound-shipments/${inb}`);
  check(inbProc.status === 200 && !JSON.stringify(inbProc.body).includes('P-1043-V') && JSON.stringify(inbWh.body).includes('P-1043-V1') && await reads('wq-procurement', 'shp', inb) === 'read',
    'S19 Procurement follows its order to the inbound shipment without serial numbers; Warehouse sees them');
  check((await http('proc', 'GET', `/ops/purchase-needs/${pn.needId}`)).body.status === 'Closed – Fulfilled', 'S19 the replanned need is fulfilled: the loop of S18 is closed too', { needId: pn.needId, poId });

  must(await write('unitA', 'POST', `/unit/requests/${rq}/cancellation-requests`, { quantity: 1, reason: 'Cleanup of the synthetic visibility check' }), 'S19 cancellation requested');
  must(await write('mgt', 'POST', `/ops/requests/${rq}/cancellation-decision`, { approve: true, reason: 'Close the synthetic visibility check' }), 'S19 cancellation approved');
  await invariants('S19');
}

// S20: the exceptions of the closed loop, on a separate non-serialized synthetic part: a purchase Management rejects while
// the shortage stays, a repeated receipt, and a request cancelled after its supply was ordered.
if (process.env.GP2_AZ_FRESH === '1') {
  step('S20 rejected purchase with a lasting shortage, repeated receipt, and cancellation after ordering');
  const part = 'SP-LOOP';
  await pg.query(`INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized) VALUES ($1, 'Closed-loop exceptions part (synthetic)', 'Smooth', 'Standard', 'units', false)`, [part]);
  must(await write('mgt', 'PUT', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 100, validFrom: today }), 'S20 authorize the part');
  const stk = async () => { const x = (await http('wh', 'GET', '/ops/inventory')).body.items.find(i => i.partId === part && i.locationId === 'LOC-CW');
    return { onHand: x?.onHand ?? 0, reserved: x?.reserved ?? 0, onOrder: x?.onOrder ?? 0, shortfall: x?.shortfall ?? 0 }; };
  const isStock = async (want, what) => { const got = await stk(); check(Object.entries(want).every(([k, v]) => got[k] === v), what, got); };
  const ask = async n => { const id = must(await write('unitA', 'POST', '/unit/requests', { partId: part, quantity: n, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Synthetic request for the loop exceptions' }), `S20 request ${n}`).result.requestId;
    must(await write('mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty: n, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate synthetic request for the loop' }), `S20 approve ${n}`); return id; };
  const needsFor = async id => (await http('mgt', 'GET', '/ops/purchase-needs')).body.items.filter(n => n.requestId === id);
  const needStatus = async id => (await http('mgt', 'GET', `/ops/purchase-needs/${id}`)).body.status;
  const decide = async (id, approve) => must(await write('mgt', 'POST', `/ops/purchase-needs/${id}/decision`, { approve, reason: 'Synthetic decision for the loop exceptions' }), `S20 Management ${approve ? 'approves' : 'rejects'} ${id}`);
  const buy = async (needId, qty) => { const poId = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: part, needs: [{ needId, qty }], expectedDate: expected }), 'S20 order issued').result.poId;
    must(await write('sup1', 'POST', `/supplier/purchase-orders/${poId}/response`, { accept: true, expectedDate: expected }), 'S20 supplier accepts');
    return { poId, inbound: must(await write('sup1', 'POST', `/supplier/purchase-orders/${poId}/shipments`, { qty }), 'S20 supplier ships').result.shipmentId }; };

  const rq = await ask(4); const first = (await needsFor(rq))[0].needId;
  await decide(first, false);
  const refused = await http('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: part, needs: [{ needId: first, qty: 4 }], expectedDate: expected });
  check(refused.status >= 400 && (await needsFor(rq)).length === 1 && (await req(rq)).quantities.unallocated === 4, 'S20 after the rejection nothing is ordered or raised again by itself, and the request still shows its shortage', { http: refused.status, code: refused.body?.error?.code });
  await isStock({ onHand: 0, onOrder: 0, shortfall: 4 }, 'S20 the shortage stays visible in stock');
  const second = must(await write('wh', 'POST', '/ops/purchase-needs', { partId: part, qty: 4, reason: 'The unit still waits for the four parts' }), 'S20 the warehouse raises a new need').result.needId;
  await decide(second, true);
  const a = await buy(second, 4);
  await isStock({ onHand: 0, onOrder: 4, shortfall: 4 }, 'S20 ordered and travelling goods are not counted as stock');
  const key = randomUUID(); const rcpt = { acceptedQty: 4, final: true };
  const one = await http('wh', 'POST', `/ops/inbound-shipments/${a.inbound}/receipts`, rcpt, key); await settle('wh', one.body.operationId);
  const two = await http('wh', 'POST', `/ops/inbound-shipments/${a.inbound}/receipts`, rcpt, key);
  const three = await http('wh', 'POST', `/ops/inbound-shipments/${a.inbound}/receipts`, rcpt);
  check(two.body.operationId === one.body.operationId && three.status >= 400, 'S20 the same receipt sent again is the same operation, and a second receipt is refused', { replay: two.status, second: three.status });
  await isStock({ onHand: 4, reserved: 4, onOrder: 0, shortfall: 0 }, 'S20 received once: four in stock, all reserved for the waiting request');
  check((await needStatus(first)) === 'Rejected' && (await needStatus(second)) === 'Closed – Fulfilled' && (await req(rq)).quantities.reserved === 4, 'S20 the loop closes through the new need; the rejected one keeps its decision');

  const rc2 = await ask(3); const n3 = (await needsFor(rc2))[0].needId; await decide(n3, true);
  const b = await buy(n3, 3);
  must(await write('unitA', 'POST', `/unit/requests/${rc2}/cancellation-requests`, { quantity: 3, reason: 'The vehicles were sent to another workshop' }), 'S20 cancellation requested after ordering');
  must(await write('mgt', 'POST', `/ops/requests/${rc2}/cancellation-decision`, { approve: true, reason: 'Synthetic confirmation of the cancellation' }), 'S20 cancellation approved');
  await isStock({ onHand: 4, reserved: 4, onOrder: 3, shortfall: 0 }, 'S20 the cancelled request leaves no shortage and the order stays open');
  must(await write('wh', 'POST', `/ops/inbound-shipments/${b.inbound}/receipts`, { acceptedQty: 3, final: true }), 'S20 the goods arrive');
  await isStock({ onHand: 7, reserved: 4, onOrder: 0, shortfall: 0 }, 'S20 they become available stock');
  const rc3 = await ask(2);
  check((await req(rc3)).quantities.reserved === 2 && (await needsFor(rc3)).length === 0, 'S20 the next request uses them without another purchase');
}

// S21: the two exceptions that had no way out before (WA-13, WA-14): a supplier that never answers or never ships, and a
// carrier that accepts and never collects. CAR-2 has no certificate on this network, so CAR-1 itself delivers in the end.
if (process.env.GP2_AZ_FRESH === '1') {
  step('S21 an unanswered order, an accepted order past its date, and a carrier that never comes');
  const part = 'SP-LOOP';
  const ins = async () => (await http('wh', 'GET', '/ops/inventory')).body.items.find(i => i.partId === part && i.locationId === 'LOC-CW');
  const needView = async id => (await http('mgt', 'GET', `/ops/purchase-needs/${id}`)).body;
  const needId = must(await write('wh', 'POST', '/ops/purchase-needs', { partId: part, qty: 6, reason: 'Synthetic stock need for the supplier exceptions' }), 'S21 need of 6').result.needId;
  must(await write('mgt', 'POST', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: 'Synthetic decision for the supplier exceptions' }), 'S21 Management approves the need');
  const order = async (supplierId, qty, expectedDate = expected) => must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId, partId: part, needs: [{ needId, qty }], expectedDate }), `S21 order of ${qty} to ${supplierId}`).result.poId;
  const back = (id, qty, key) => http('proc', 'POST', `/ops/purchase-orders/${id}/withdrawal`, { qty, reason: 'Synthetic: no answer after three calls' }, key);
  const settled = async r => { const id = r.body?.operationId ?? r.body?.error?.operationId; return id ? { http: r.status, ...(await settle('proc', id)) } : { http: r.status, error: r.body?.error }; };

  const silent = await order('SUP-1', 6);
  const again = await http('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-2', partId: part, needs: [{ needId, qty: 6 }], expectedDate: expected });
  check(again.status >= 400, 'S21 while the order waits, its quantity cannot be ordered a second time', { http: again.status, code: again.body?.error?.code });
  rejected(await settled(await back(silent, 5)), 'QuantityChanged', 'S21 a withdrawal of another quantity than the one on the order');
  const wrong = await http('sup1', 'POST', `/ops/purchase-orders/${silent}/withdrawal`, { qty: 6, reason: 'Synthetic attempt by the supplier' });
  check([403, 404].includes(wrong.status), 'S21 the supplier cannot withdraw the order', { http: wrong.status });
  const key = randomUUID(); const one = await back(silent, 6, key); must(await settled(one), 'S21 Procurement withdraws the unanswered order');
  const two = await back(silent, 6, key); const v = await needView(needId);
  check(two.body.operationId === one.body.operationId && v.quantities.unordered === 6 && v.quantities.onOrder === 0 && (await ins()).onOrder === 0 && (await po(silent)).status === 'Withdrawn',
    'S21 the quantity returned once to its need, and the repeated click is the same operation', v.quantities);
  rejected(await write('sup1', 'POST', `/supplier/purchase-orders/${silent}/response`, { accept: true, expectedDate: expected }), 'InvalidState', 'S21 the late acceptance of the withdrawn order');

  const past = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  const slow = await order('SUP-2', 4, past);
  must(await write('sup2', 'POST', `/supplier/purchase-orders/${slow}/response`, { accept: true }), 'S21 another supplier accepts');
  const inb = must(await write('sup2', 'POST', `/supplier/purchase-orders/${slow}/shipments`, { qty: 1 }), 'S21 it ships one of four').result.shipmentId;
  const good = await order('SUP-1', 2);
  must(await write('sup1', 'POST', `/supplier/purchase-orders/${good}/response`, { accept: true, expectedDate: expected }), 'S21 an order with a future date is accepted');
  rejected(await settled(await back(good, 2)), 'DeliveryDateNotPassed', 'S21 withdrawing an accepted order before its date');
  must(await settled(await back(slow, 3)), 'S21 after the date, the three never shipped are withdrawn');
  must(await write('wh', 'POST', `/ops/inbound-shipments/${inb}/receipts`, { acceptedQty: 1, final: true }), 'S21 the one that travelled is received');
  const w = await needView(needId); const s = await po(slow);
  check(s.status === 'Closed' && s.quantities.accepted === 1 && s.quantities.withdrawn === 3 && w.quantities.unordered === 3 && w.quantities.onOrder === 2 && w.quantities.delivered === 1 && (await ins()).onOrder === 2,
    'S21 partly delivered, partly withdrawn: order, need and stock agree', { order: s.quantities, need: w.quantities });

  const rq = must(await write('unitA', 'POST', '/unit/requests', { partId: part, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Synthetic request for the carrier exception' }), 'S21 request 1').result.requestId;
  must(await write('mgt', 'POST', `/ops/requests/${rq}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate synthetic request for the carrier' }), 'S21 approve 1');
  const sh = must(await write('wh', 'POST', '/ops/shipments', { requestId: rq, qty: 1, carrierId: 'CAR-1' }), 'S21 dispatched with CAR-1').result.shipmentId;
  const release = { carrierId: 'CAR-1', reason: 'Synthetic: the truck did not come for two days' };
  must(await write('car1', 'POST', `/delivery/assignments/${sh}/response`, { accept: true }), 'S21 CAR-1 accepts');
  rejected(await write('wh', 'POST', `/ops/shipments/${sh}/carrier`, { carrierId: 'CAR-2' }), 'InvalidState', 'S21 replacing a carrier that accepted');
  const q = JSON.stringify((await req(rq)).quantities);
  must(await write('wh', 'POST', `/ops/shipments/${sh}/carrier-release`, release), 'S21 the warehouse releases CAR-1');
  const gone = await http('car1', 'POST', `/delivery/assignments/${sh}/transport`, { event: 'PickedUp' });
  const view = (await http('wh', 'GET', `/ops/shipments/${sh}`)).body;
  check(gone.status === 404 && view.status === 'Created' && view.carrierReleases?.length === 1 && view.carrierReleases[0].carrierId === 'CAR-1' && JSON.stringify((await req(rq)).quantities) === q,
    'S21 the released carrier can record nothing, the release is kept, and no quantity moved', { http: gone.status, status: view.status });
  must(await write('wh', 'POST', `/ops/shipments/${sh}/carrier`, { carrierId: 'CAR-2' }), 'S21 another carrier is assigned');
  must(await write('wh', 'POST', `/ops/shipments/${sh}/carrier`, { carrierId: 'CAR-1' }), 'S21 and replaced before it answers');
  await transport(sh);
  rejected(await write('wh', 'POST', `/ops/shipments/${sh}/carrier-release`, release), 'InvalidState', 'S21 releasing a carrier after pick-up');
  check((await req(rq)).quantities.inTransit === 1, 'S21 the delivery goes on after the release: one shipment, one unit in transit');
}

await pg.end(); gclient.close();
log(`GF A–Z: ${passes} PASS, ${failures} FAIL`, { R1, R2, PO1, PO2, PN1, PN2, PN3, PN4, DSC1, DSC2 });
process.exit(failures ? 1 : 0);
