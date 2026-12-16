// E2E-P4 + CT-X1 A-Z (FDP-07), delivery and unit security, CT-X11 on Phase 04 rejections and NFR-03 ConfirmReceipt
// against the running Wethaq API on real Fabric (LEDGER_MODE=fabric).
// Usage: API=http://127.0.0.1:4000 PASS=<demo password> node e2e-p4.mjs <plain> <serialized> <settle> <nfr> [nfrOps]
// <serialized> must have parts.serialized = true. Accounts and parts: p4-demo-accounts.sql (+ p3-demo-accounts.sql).
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS to the demo password') })();
const [PE, PS, PX, PN, NFR_OPS = '50'] = process.argv.slice(2);
const RUN = Date.now().toString(36).toUpperCase();
const tok = {}; const portal = {}; const timings = { ConfirmReceipt: [] };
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
async function write(who, method, path, body, kind) {
  const t0 = Date.now();
  const r = await http(who, method, path, body);
  if (r.status >= 400 && !r.body?.error?.operationId && !r.body?.operationId) return { http: r.status, error: r.body?.error };
  const opId = r.body?.operationId ?? r.body.error.operationId;
  const o = await settle(who, opId);
  if (kind && o.state === 'committed') timings[kind]?.push(Date.now() - t0);
  return { http: r.status, ...o };
}
const must = (r, what) => { check(r.state === 'committed', what, r.state === 'committed' ? undefined : { http: r.http, state: r.state, rule: r.rule, error: r.error }); return r; };
const rejected = (r, rule, http, what) => check(r.state === 'rejected' && r.rule === rule && (http === undefined || r.http === http), `${what}: ${http ?? ''} ${rule}, recorded (CT-X11)`, { http: r.http, state: r.state, rule: r.rule });
const today = new Date().toISOString().slice(0, 10);
const expected = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
const NOTE = 'Checked against the delivery note today';
const req = async id => (await http('mgt', 'GET', `/ops/requests/${id}`)).body;
const stockOf = async (part, loc = 'LOC-CW') => (await http('wh', 'GET', '/ops/inventory')).body.items.find(s => s.partId === part && s.locationId === loc);
const needsOf = async requestId => (await http('proc', 'GET', '/ops/purchase-needs')).body.items.filter(n => n.requestId === requestId);
const sum = q => Object.values(q).reduce((a, b) => a + b, 0);
async function submit(part, qty) {
  const r = must(await write('unit', 'POST', '/unit/requests', { partId: part, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Planned maintenance of the vehicles this week' }), `submit ${part} x${qty}`);
  return r.ref?.id ?? r.result?.requestId;
}
const approve = async (id, q) => must(await write('mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty: q, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' }), `approve ${id} ${q}`);
const transport = async (sh, events) => { for (const event of events) must(await write('car1', 'POST', `/delivery/assignments/${sh}/transport`, { event }), `CAR-1 ${event} ${sh}`); };
/** INV-1 on the request: the seven quantities add up to approved. */
async function reqInv(step, id) { const r = await req(id); check(sum(r.quantities) === r.approvedQty, `${step}: ${id} quantities add up to approved (INV-1)`, r.quantities); return r; }

for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'],
  ['unit', 'unit@wethaq.demo', 'unit'], ['rcv', 'receiver.ds@wethaq.demo', 'unit'], ['rcvDC', 'receiver.dc@wethaq.demo', 'unit'], ['sup1', 'supplier1@wethaq.demo', 'supplier'],
  ['car1', 'carrier1@wethaq.demo', 'delivery'], ['car2', 'carrier2@wethaq.demo', 'delivery']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p;
}
log('E2E-P4 on Fabric, parts', { PE, PS, PX, PN, run: RUN });
for (const p of [PE, PS, PX, PN]) must(await write('mgt', 'PUT', `/ops/policies/LOC-DS/${p}`, { authorized: true, monthlyQuota: 500, validFrom: today }), `SetPolicy LOC-DS/${p}`);
must(await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: PE, locationId: 'LOC-CW', onHand: 10, source: 'Physical count (synthetic) for E2E-P4' }), `RegisterOpeningStock ${PE}=10`);
const SER = ['A', 'B', 'C'].map(x => `${RUN}-${x}`);
must(await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: PS, locationId: 'LOC-CW', onHand: 3, serials: SER, source: 'Physical count (synthetic) for E2E-P4' }), `RegisterOpeningStock ${PS}=3 serialized`);

// ---- CC-19 / CC-20: dispatch, assign, decline, re-assign, accept ----------------------------------------------------------
const RA = await submit(PE, 10); await approve(RA, 10);
const SH = must(await write('wh', 'POST', '/ops/shipments', { requestId: RA, qty: 10 }), 'dispatch 10 (Created, no carrier)').result.shipmentId;
check((await http('mgt', 'POST', `/ops/shipments/${SH}/carrier`, { carrierId: 'CAR-1' })).status === 403, 'Management assigning a carrier: 403 (only Warehouse)');
must(await write('wh', 'POST', `/ops/shipments/${SH}/carrier`, { carrierId: 'CAR-1' }), 'Warehouse assigns CAR-1');
check((await http('car2', 'GET', `/delivery/assignments/${SH}`)).status === 404, 'another carrier: GET assignment is 404');
check((await http('car2', 'POST', `/delivery/assignments/${SH}/response`, { accept: true })).status === 404, 'another carrier: respond is 404');
check((await http('car1', 'POST', `/delivery/assignments/${SH}/response`, { accept: false })).status === 422, 'a decline without a reason: 422 before the ledger');
must(await write('car1', 'POST', `/delivery/assignments/${SH}/response`, { accept: false, reason: 'No covered truck free until next week' }), 'CAR-1 declines with a reason');
let sd = (await http('wh', 'GET', `/ops/shipments/${SH}`)).body;
check(sd.status === 'Created' && sd.carrierId === null && sd.carrierDeclines === 1, 'decline returns the shipment to Created with no carrier (CT-20)', { status: sd.status, carrierId: sd.carrierId, declines: sd.carrierDeclines });
must(await write('wh', 'POST', `/ops/shipments/${SH}/carrier`, { carrierId: 'CAR-1' }), 'Warehouse assigns CAR-1 again');
must(await write('car1', 'POST', `/delivery/assignments/${SH}/response`, { accept: true }), 'CAR-1 accepts');
rejected(await write('wh', 'POST', `/ops/shipments/${SH}/carrier`, { carrierId: 'CAR-2' }), 'InvalidState', 409, 're-assign after acceptance (CT-19-1)');

// ---- delivery portal sees no request, serials or reasons --------------------------------------------------------------------
const a = (await http('car1', 'GET', `/delivery/assignments/${SH}`)).body;
check(a.qty === 10 && a.accepted === true && a.next === 'PickedUp' && !/serial|reason|requestId|RQ-/i.test(JSON.stringify(a)), 'carrier view: where and how many, no request, serials or reasons (§5.2)', a);
check((await http('car1', 'GET', '/ops/shipments')).status === 403 && (await http('car1', 'GET', `/unit/shipments/${SH}`)).status === 403, 'a carrier token cannot read the operations or unit portal');

// ---- CC-21 transport and §2.12 -------------------------------------------------------------------------------------------
rejected(await write('rcv', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 1 }), 'InvalidState', 409, 'receipt while only Assigned (CT-23-2)');
rejected(await write('car1', 'POST', `/delivery/assignments/${SH}/transport`, { event: 'Delivered' }), 'InvalidTransition', 409, 'Delivered before Picked Up (CT-21-1)');
await transport(SH, ['PickedUp']);
rejected(await write('rcv', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 1 }), 'InvalidState', 409, 'receipt while Picked Up');
await transport(SH, ['InTransit']);
must(await write('car1', 'POST', `/delivery/assignments/${SH}/transport`, { event: 'Issue', note: 'Checkpoint delay of two hours on the highway' }), 'CAR-1 records an Issue (note only)');
const before = await req(RA);
await transport(SH, ['Delivered']);
const afterDel = await req(RA);
check(JSON.stringify(before.quantities) === JSON.stringify(afterDel.quantities) && afterDel.status === 'In Delivery', 'Delivered changes no quantity (CT-21-2)', afterDel.quantities);
let us = (await http('rcv', 'GET', `/unit/shipments/${SH}`)).body;
check(us.status === 'Delivered' && us.deliveryConfirmedByCarrier && us.transport.map(t => t.event).join() === 'PickedUp,InTransit,Issue,Delivered', 'unit sees Delivered with the four transport events', { status: us.status, events: us.transport.map(t => t.event) });

// ---- CC-23 receipt security (SEC-5) and partial receipts ---------------------------------------------------------------------
check((await http('rcvDC', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 1 })).status === 404, 'another unit receiving: 404 (CT-23-1)');
check((await http('wh', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 1 })).status === 403, 'the sender (Warehouse) confirming receipt: 403 (SEC-5)');
check((await http('car1', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 1 })).status === 403, 'the carrier confirming receipt: 403 (SEC-5, FDP-08)');
check((await http('unit', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 1 })).status === 403, 'the Requester role confirming receipt: 403');
rejected(await write('rcv', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 11 }), 'ExcessQty', 422, 'more than awaiting (CT-23-4)');
let rr = must(await write('rcv', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 4 }, 'ConfirmReceipt'), 'unit receives 4 (partial)');
check(rr.result.shipmentStatus === 'Partially Received' && rr.result.awaiting === 6, 'shipment Partially Received, 6 awaited', rr.result);
let r = await reqInv('after partial receipt', RA);
check(r.quantities.received === 4 && r.quantities.inTransit === 6 && r.status === 'Partially Received', 'request: received 4, in transit 6', r.quantities);
check((await stockOf(PE, 'LOC-DS'))?.onHand === 4, 'unit stock LOC-DS onHand 4');
rr = must(await write('rcv', 'POST', `/unit/shipments/${SH}/receipts`, { acceptedQty: 4, damagedQty: 1, final: true, note: 'One box crushed, one missing from the pallet' }, 'ConfirmReceipt'), 'unit receives the rest: 4 + 1 damaged, final (1 short)');
const [DMG, SHORT] = rr.result.discrepancyIds;
check(rr.result.shipmentStatus === 'Received' && rr.result.damaged === 1 && rr.result.shortage === 1 && DMG && SHORT, 'shipment Received; two outbound discrepancies', rr.result);
r = await reqInv('after final receipt', RA);
check(r.quantities.received === 8 && r.quantities.disputed === 2 && r.quantities.inTransit === 0, 'request: received 8, disputed 2', r.quantities);
const us2 = await stockOf(PE, 'LOC-DS');
check(us2?.onHand === 8 && us2?.quarantined === 1, 'unit stock: onHand 8, quarantined 1', us2);
const ud = (await http('rcv', 'GET', '/unit/discrepancies')).body.items.filter(d => [DMG, SHORT].includes(d.discrepancyId));
check(ud.length === 2 && ud.every(d => d.direction === 'outbound' && d.requestId === RA && d.poId === undefined), 'the unit sees its two discrepancies, without order data', ud.map(d => d.discrepancyId));
check(!(await http('rcvDC', 'GET', '/unit/discrepancies')).body.items.some(d => [DMG, SHORT].includes(d.discrepancyId)), 'another unit does not see them');

// ---- CC-24 outbound: Found, Reissue (FDP-07), wrong resolution -----------------------------------------------------------------
rejected(await write('mgt', 'POST', `/ops/discrepancies/${DMG}/resolution`, { resolution: 'Replace', qty: 1, decision: 'Ask the supplier to replace it', disposition: 'Returned to the supplier crate' }), 'ResolutionNotAllowed', 422, 'an inbound resolution on an outbound discrepancy');
must(await write('mgt', 'POST', `/ops/discrepancies/${DMG}/resolution`, { resolution: 'Found', qty: 1, decision: 'Inspected again at the unit, the unit works' }), 'Found: the damaged unit is usable');
r = await reqInv('after Found', RA);
check(r.quantities.received === 9 && r.quantities.disputed === 1 && (await stockOf(PE, 'LOC-DS')).quarantined === 0, 'received 9, unit quarantine 0 (CT-24-6)', r.quantities);
const wh0 = await stockOf(PE);
check(wh0.available === 0, 'the warehouse has no free stock of the part', wh0);
const re = must(await write('mgt', 'POST', `/ops/discrepancies/${SHORT}/resolution`, { resolution: 'Reissue', qty: 1, decision: 'Send another unit to the unit' }), 'Reissue the missing unit');
r = await reqInv('after Reissue', RA);
const RN = re.result.needId;
check(RN && r.quantities.unallocated === 1 && r.quantities.disputed === 0, 'Reissue with no stock: request waits again (unallocated 1) and need raised (CT-24-7)', { needId: RN, q: r.quantities });
const nd = (await http('proc', 'GET', `/ops/purchase-needs/${RN}`)).body;
check(nd.source === 'shortfall' && nd.requestId === RA && nd.qty === 1 && nd.status === 'Raised', `need ${RN}: shortfall 1 for ${RA}`, { source: nd.source, requestId: nd.requestId, qty: nd.qty, status: nd.status });
check((await stockOf(PE)).shortfall === 1, 'warehouse shortfall 1');

// ---- CT-X1 A-Z continued: need -> PO of 1 -> supplier ships -> receive -> FIFO -> dispatch -> carrier -> unit receipt -------------
rejected(await write('mgt', 'POST', `/ops/purchase-needs/${RN}/decision`, { approve: true, reason: NOTE }), 'SOD_VIOLATION', 403, 'the manager who reissued cannot approve the need it raised');
must(await write('mgt2', 'POST', `/ops/purchase-needs/${RN}/decision`, { approve: true, reason: NOTE }), 'second manager approves the need');
const PO = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: PE, needs: [{ needId: RN, qty: 1 }], expectedDate: expected }), 'Procurement orders 1').result.poId;
must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO}/response`, { accept: true }), 'SUP-1 accepts');
const IB = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO}/shipments`, { qty: 1 }), 'SUP-1 ships 1').result.shipmentId;
must(await write('wh', 'POST', `/ops/inbound-shipments/${IB}/receipts`, { acceptedQty: 1 }), 'Warehouse receives 1');
r = await reqInv('after inbound receipt (FIFO)', RA);
check(r.quantities.reserved === 1 && r.quantities.unallocated === 0, 'FIFO reserves the received unit for the request', r.quantities);
const SH2 = must(await write('wh', 'POST', '/ops/shipments', { requestId: RA, qty: 1, carrierId: 'CAR-1' }), 'dispatch 1 with CAR-1 assigned').result.shipmentId;
must(await write('car1', 'POST', `/delivery/assignments/${SH2}/response`, { accept: true }), 'CAR-1 accepts');
await transport(SH2, ['PickedUp', 'InTransit']);
rr = must(await write('rcv', 'POST', `/unit/shipments/${SH2}/receipts`, { acceptedQty: 1, final: true }, 'ConfirmReceipt'), 'unit receives 1 while In Transit (shortcut, §2.12)');
check(rr.result.shipmentStatus === 'Received' && rr.result.deliveryConfirmedByCarrier === false, 'Received without the carrier\'s Delivered', rr.result);
const late = must(await write('car1', 'POST', `/delivery/assignments/${SH2}/transport`, { event: 'Delivered' }), 'CAR-1 Delivered after the receipt');
check(late.result?.effect === false && late.result?.status === 'Received', 'a late Delivered is a note without effect', late.result);
r = await reqInv('A-Z end', RA);
check(r.status === 'Closed – Fulfilled' && r.quantities.received === 10, `CT-X1 A-Z: ${RA} Closed – Fulfilled, 10 received`, { status: r.status, q: r.quantities });
check((await stockOf(PE, 'LOC-DS')).onHand === 10, 'unit stock LOC-DS onHand 10');

// ---- CC-25 Settle -----------------------------------------------------------------------------------------------------------
const RX = await submit(PX, 3); await approve(RX, 3);
r = await req(RX);
check(r.quantities.unallocated === 3, `${RX}: 3 waiting for stock`, r.quantities);
rejected(await write('mgt', 'POST', `/ops/requests/${RX}/settlements`, { qty: 4, reason: 'Unit will source this part elsewhere' }), 'QtyExceedsUnallocated', 422, 'settle more than unallocated (CT-25-2)');
check((await http('wh', 'POST', `/ops/requests/${RX}/settlements`, { qty: 1, reason: 'Unit will source this part elsewhere' })).status === 403, 'Warehouse settling: 403 (only Management)');
must(await write('mgt', 'POST', `/ops/requests/${RX}/settlements`, { qty: 1, reason: 'Unit will source this part elsewhere' }), 'settle 1');
must(await write('mgt', 'POST', `/ops/requests/${RX}/settlements`, { qty: 2, reason: 'Unit will source this part elsewhere' }), 'settle the other 2');
r = await reqInv('after settle', RX);
check(r.status === 'Closed – Settled' && r.quantities.settled === 3 && (await stockOf(PX))?.shortfall === 0, `${RX} Closed – Settled, warehouse shortfall 0 (CT-25-1/3)`, { status: r.status, q: r.quantities });

// ---- serialized outbound (CT-SN): accepted Received, missing Held -> Lost on Settle ----------------------------------------------
const RS = await submit(PS, 3); await approve(RS, 3);
const SHS = must(await write('wh', 'POST', '/ops/shipments', { requestId: RS, qty: 3, serials: SER, carrierId: 'CAR-1' }), 'dispatch 3 serials with CAR-1').result.shipmentId;
check(!JSON.stringify((await http('car1', 'GET', `/delivery/assignments/${SHS}`)).body).includes(RUN), 'carrier view of a serialized shipment has no serial numbers');
must(await write('car1', 'POST', `/delivery/assignments/${SHS}/response`, { accept: true }), 'CAR-1 accepts');
await transport(SHS, ['PickedUp', 'InTransit']);
rejected(await write('rcv', 'POST', `/unit/shipments/${SHS}/receipts`, { acceptedQty: 1, acceptedSerials: [`${RUN}-Z`] }), 'SerialNotInShipment', 422, 'a serial that is not in the shipment (CT-23-10)');
rr = must(await write('rcv', 'POST', `/unit/shipments/${SHS}/receipts`, { acceptedQty: 2, acceptedSerials: SER.slice(0, 2), final: true, note: `Serial ${SER[2]} was not in the crate` }), 'unit receives 2 serials, final (1 missing)');
const DS = rr.result.discrepancyIds[0];
must(await write('mgt', 'POST', `/ops/discrepancies/${DS}/resolution`, { resolution: 'Settle', qty: 1, serials: [SER[2]], decision: 'Declared lost after a search of the truck' }), 'Settle the missing serial');
const ss = (await http('rcv', 'GET', `/unit/shipments/${SHS}`)).body.serials;
const byNo = Object.fromEntries(ss.map(x => [x.serialNo, x]));
check(byNo[SER[0]]?.status === 'Received' && byNo[SER[2]]?.status === 'Lost' && byNo[SER[2]]?.events.join() === 'Listed,Held,Lost', 'serials: two Received at the unit, the missing one Listed -> Held -> Lost', ss);
r = await reqInv('serialized end', RS);
check(r.status === 'Closed – Settled' && r.quantities.received === 2 && r.quantities.settled === 1, `${RS} Closed – Settled (2 received, 1 settled)`, r.quantities);

// ---- NFR-03 ConfirmReceipt -----------------------------------------------------------------------------------------------------
const N = Number(NFR_OPS);
must(await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: PN, locationId: 'LOC-CW', onHand: N, source: 'Physical count (synthetic) for NFR-03' }), `RegisterOpeningStock ${PN}=${N}`);
const RNF = await submit(PN, N); await approve(RNF, N);
const SHN = must(await write('wh', 'POST', '/ops/shipments', { requestId: RNF, qty: N, carrierId: 'CAR-1' }), `dispatch ${N}`).result.shipmentId;
must(await write('car1', 'POST', `/delivery/assignments/${SHN}/response`, { accept: true }), 'CAR-1 accepts');
await transport(SHN, ['PickedUp', 'InTransit']);
timings.ConfirmReceipt = [];
for (let i = 0; i < N; i++) must(await write('rcv', 'POST', `/unit/shipments/${SHN}/receipts`, { acceptedQty: 1 }, 'ConfirmReceipt'), `NFR receipt ${i + 1}/${N}`);
const t = [...timings.ConfirmReceipt].sort((x, y) => x - y);
const pct = p => t[Math.min(t.length - 1, Math.ceil(p / 100 * t.length) - 1)];
log('NFR-03 ConfirmReceipt', { n: t.length, p50: pct(50), p95: pct(95), max: t.at(-1) });
check(pct(95) <= 3000, `NFR-03: ConfirmReceipt p95 ${pct(95)} ms <= 3000 ms`);
r = await reqInv('NFR end', RNF);
check(r.status === 'Closed – Fulfilled', `${RNF} Closed – Fulfilled after ${N} receipts`, r.status);

log(`DONE: ${passes} PASS, ${failures} FAIL`);
process.exit(failures ? 1 : 0);
