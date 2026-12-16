// E2E-P2, CT-X2a..d, CT-X10 and NFR-03 Dispatch against the running Wethaq API on real Fabric (LEDGER_MODE=fabric).
// Usage: API=http://127.0.0.1:4000 PASS=<demo password> node e2e-p2.mjs <plain> <serialized> <ctx2> <ctx10> <nfr> [nfrOps]
// <serialized> must have parts.serialized = true before the run (there is no API for that flag).
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS to the demo password') })();
const [PE, PS, PX, PY, PN, NFR_OPS = '100'] = process.argv.slice(2);
const RUN = Date.now().toString(36).toUpperCase();
const tok = {}; const timings = { DispatchShipment: [], ApproveRequest: [] };
let failures = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const check = (ok, what, extra) => { if (!ok) failures++; log(ok ? 'PASS' : 'FAIL', what, extra === undefined ? '' : JSON.stringify(extra)); };
async function http(who, method, path, body, key = randomUUID()) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = key;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined };
}
const portalOf = who => (who === 'unit' ? 'unit' : 'ops');
async function settle(who, opId) {
  for (let i = 0; i < 1200; i++) {
    const o = (await http(who, 'GET', `/${portalOf(who)}/operations/${opId}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return o;
    await new Promise(res => setTimeout(res, 100));
  }
  throw new Error(`operation ${opId} did not settle`);
}
async function write(who, method, path, body, kind, key) {
  const t0 = Date.now();
  const r = await http(who, method, path, body, key);
  if (r.status >= 400 && !r.body?.error?.operationId) return { http: r.status, error: r.body?.error };
  const opId = r.body?.operationId ?? r.body.error.operationId;
  const o = await settle(who, opId);
  if (kind && o.state === 'committed') timings[kind]?.push(Date.now() - t0);
  return { http: r.status, replayed: r.body?.replayed, ...o };
}
const reason = 'Planned maintenance of the vehicles this week';
async function submit(part, qty) {
  const r = await write('unit', 'POST', '/unit/requests', { partId: part, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason });
  if (r.state !== 'committed') throw new Error(`submit failed ${JSON.stringify(r)}`);
  return r.ref?.id ?? r.result?.requestId;
}
const approveBody = q => ({ approvedQty: q, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' });
const approve = (id, q, key) => write('mgt', 'POST', `/ops/requests/${id}/approval`, approveBody(q), 'ApproveRequest', key);
const dispatch = (body, key) => write('wh', 'POST', '/ops/shipments', body, 'DispatchShipment', key);
const detail = async id => (await http('mgt', 'GET', `/ops/requests/${id}`)).body;
const stockOf = async part => (await http('wh', 'GET', '/ops/inventory')).body.items.find(s => s.partId === part && s.locationId === 'LOC-CW');
async function invariants(step, part) {
  const reqs = (await http('mgt', 'GET', `/ops/requests?partId=${part}`)).body.items;
  const bad = reqs.filter(r => r.approvedQty !== null && Object.values(r.quantities).reduce((a, b) => a + b, 0) !== r.approvedQty);
  const stock = await stockOf(part);
  const reserved = reqs.reduce((a, r) => a + (r.quantities?.reserved ?? 0), 0);
  check(bad.length === 0, `${step}: approved = sum of the seven states for every ${part} request`, bad.map(r => r.requestId));
  check(stock && stock.reserved <= stock.onHand && stock.reserved === reserved && stock.onHand >= 0, `${step}: Σreserved ≤ onHand, stock.reserved = Σ request reserved (${part})`, stock && { onHand: stock.onHand, reserved: stock.reserved, sumReqReserved: reserved, inTransit: stock.inTransit });
  return { reqs, stock };
}
const today = new Date().toISOString().slice(0, 10);

for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token;
}
log('E2E-P2 on Fabric, parts', { PE, PS, PX, PY, PN, run: RUN });
let r;
for (const [p, quota] of [[PE, 100], [PS, 100], [PX, 200], [PY, 100], [PN, 500]]) {
  r = await write('mgt', 'PUT', `/ops/policies/LOC-DS/${p}`, { authorized: true, monthlyQuota: quota, validFrom: today }); check(r.state === 'committed', `SetPolicy LOC-DS/${p} quota ${quota}`, r.state);
}
const SER = [1, 2, 3, 4].map(i => `SN-${RUN}-${i}`);
for (const [p, n, serials] of [[PE, 30], [PS, 4, SER], [PX, 50], [PN, Number(NFR_OPS)]]) {
  r = await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: p, locationId: 'LOC-CW', onHand: n, serials, source: 'Physical count (synthetic) for E2E-P2' });
  check(r.state === 'committed', `RegisterOpeningStock ${p}=${n}${serials ? ' with serials' : ''}`, { state: r.state, rule: r.rule, error: r.error });
}

// ---- E2E-P2: reserved request -> two partial dispatches -> In Delivery -> inventory updated ----------------------
const R1 = await submit(PE, 25);
r = await approve(R1, 25); check(r.state === 'committed', `approve ${R1} 25`, { state: r.state, rule: r.rule });
let d = await detail(R1); check(d.status === 'Reserved' && d.quantities.reserved === 25, `${R1} Reserved 25`, { status: d.status, q: d.quantities });
const queue = (await http('wh', 'GET', '/ops/fulfilment-queue')).body.items.find(x => x.requestId === R1);
check(queue?.dispatchable === 25, 'W-02 fulfilment queue shows it with dispatchable 25', queue && { dispatchable: queue.dispatchable });
r = await dispatch({ requestId: R1, qty: 10 }); check(r.state === 'committed' && r.http === 201, 'DispatchShipment 10 of 25 (201)', { http: r.http, state: r.state, rule: r.rule });
d = await detail(R1); check(d.quantities.reserved === 15 && d.quantities.inTransit === 10, `${R1}: reserved 15, in transit 10`, { status: d.status, q: d.quantities });
r = await dispatch({ requestId: R1, qty: 16 }); check(r.state === 'rejected' && r.rule === 'QtyExceedsReserved', 'dispatch 16 > 15 reserved: rejected on the ledger (QtyExceedsReserved)', { state: r.state, rule: r.rule });
r = await dispatch({ requestId: R1, qty: 15 }); check(r.state === 'committed', 'DispatchShipment the other 15', { state: r.state, rule: r.rule });
d = await detail(R1); check(d.status === 'In Delivery' && d.quantities.inTransit === 25 && d.quantities.reserved === 0, `${R1} In Delivery, in transit 25`, { status: d.status, q: d.quantities });
check(d.shipments?.length === 2 && d.timeline.filter(t => t.step === 'Dispatched' && t.state === 'committed').length === 2, 'request detail lists both shipments and both dispatches in its timeline', d.shipments?.map(s => s.shipmentId));
const st = await stockOf(PE); check(st.onHand === 5 && st.reserved === 0 && st.inTransit === 25, `W-01 inventory ${PE}: on hand 5, reserved 0, in transit 25`, st);
await invariants('E2E-P2 after dispatch', PE);
const ship = (await http('wh', 'GET', '/ops/shipments')).body.items;
check(ship.filter(s => s.requestId === R1 && !s.legacy).length === 2 && ship.some(s => s.legacy), 'W-04 lists the GP2 shipments and GP1 shipments as Legacy', { gp2: ship.filter(s => !s.legacy).length, legacy: ship.filter(s => s.legacy).length });

// ---- Security --------------------------------------------------------------------------------------------------
const R2 = await submit(PE, 3);
let h = await http('wh', 'POST', `/ops/requests/${R2}/approval`, approveBody(3)); check(h.status === 403, 'Warehouse cannot approve (403)', h.status);
r = await approve(R2, 3); check(r.state === 'committed', `approve ${R2} 3`, r.state);
h = await http('unit', 'POST', '/ops/shipments', { requestId: R2, qty: 1 }); check(h.status === 403, 'a unit account (Requester/Receiver) cannot dispatch (403)', h.status);
h = await http('mgt', 'POST', '/ops/shipments', { requestId: R2, qty: 1 }); check(h.status === 403, 'Management cannot dispatch (403)', h.status);
// pending cancellation: the quantity asked to cancel cannot be dispatched
r = await write('unit', 'POST', `/unit/requests/${R2}/cancellation-requests`, { quantity: 3, reason: 'The vehicle was repaired with another part' }); check(r.state === 'committed', `RequestCancellation ${R2} 3`, r.state);
r = await dispatch({ requestId: R2, qty: 1 }); check(r.state === 'rejected' && r.rule === 'QtyExceedsReserved', 'a pending cancellation blocks dispatch of that quantity (QtyExceedsReserved on the ledger)', { state: r.state, rule: r.rule, result: r.result });
r = await write('mgt', 'POST', `/ops/requests/${R2}/cancellation-decision`, { approve: false, reason: 'The part is still needed for the second vehicle' }); check(r.state === 'committed', 'DecideCancellation refuse', r.state);
r = await dispatch({ requestId: R2, qty: 3 }); check(r.state === 'committed', 'after the refusal the 3 can be dispatched', r.state);

// ---- Serials ---------------------------------------------------------------------------------------------------
const RS = await submit(PS, 2);
r = await approve(RS, 2); check(r.state === 'committed', `approve ${RS} 2 (serialized ${PS})`, r.state);
r = await dispatch({ requestId: RS, qty: 2 }); check(r.http === 422 && r.error?.code === 'SERIAL_COUNT_MISMATCH', 'serialized part without serials: 422 before sending', r.error?.code);
r = await dispatch({ requestId: RS, qty: 2, serials: [SER[0], 'SN-NOT-REGISTERED'] }); check(r.http === 422 && r.error?.code === 'UNKNOWN_SERIAL', 'unknown serial: 422 before sending', r.error?.code);
r = await dispatch({ requestId: RS, qty: 2, serials: [SER[1], SER[0]] }); check(r.state === 'committed', 'DispatchShipment with 2 serials', { state: r.state, rule: r.rule });
const sd = (await http('wh', 'GET', `/ops/shipments/${r.result?.shipmentId ?? r.ref?.id}`)).body;
check(sd.serialized === true && sd.serials?.length === 2 && sd.serials.every(s => s.event === 'Listed' && s.from === 'LOC-CW' && s.to === 'LOC-DS'), 'shipment detail: 2 serials Listed LOC-CW -> LOC-DS', sd.serials);
const RS2 = await submit(PS, 1);
r = await approve(RS2, 1); check(r.state === 'committed', `approve ${RS2} 1`, r.state);
r = await dispatch({ requestId: RS2, qty: 1, serials: [SER[0]] }); check(r.state === 'rejected' && r.rule === 'SerialNotInStock', 'a serial already in another custody (a shipment): rejected on the ledger (SerialNotInStock)', { state: r.state, rule: r.rule });
r = await dispatch({ requestId: RS2, qty: 1, serials: [SER[2]] }); check(r.state === 'committed', 'the same request with a serial in stock', r.state);
await invariants('serials', PS);

// ---- CT-X2a..d: 20 concurrent approvals on Available 50 -----------------------------------------------------------
const X = []; for (let i = 0; i < 20; i++) X.push(await submit(PX, 5));
const keys = X.map(() => randomUUID());
const t0 = Date.now();
const out = await Promise.all(X.map((id, i) => approve(id, 5, keys[i])));
log(`CT-X2: 20 concurrent approvals in ${Date.now() - t0} ms`, out.reduce((a, o) => ({ ...a, [`${o.state}${o.rule ? ':' + o.rule : ''}`]: (a[`${o.state}${o.rule ? ':' + o.rule : ''}`] ?? 0) + 1 }), {}));
const committed = out.filter(o => o.state === 'committed').length;
let sx = await invariants('CT-X2b', PX);
const approvedSum = sx.reqs.filter(q => X.includes(q.requestId) && q.approvedQty).reduce((a, q) => a + q.approvedQty, 0);
check(committed === 20 || process.env.MVCC_RETRIES_EXPECTED === 'low', `CT-X2c liveness: ${committed} of 20 approvals committed (MVCC_RETRIES ${process.env.MVCC_RETRIES_EXPECTED ?? 'high'}); the rest end failed CONCURRENT_UPDATE, never half-applied`, { committed, failed: out.filter(o => o.state === 'failed').map(o => o.rule) });
check(sx.stock.reserved === Math.min(50, approvedSum), 'CT-X2c: Σreserved = min(50, Σapproved committed)', { reserved: sx.stock.reserved, approvedSum });
const xr = sx.reqs.filter(q => X.includes(q.requestId));
check(xr.every(q => q.approvedQty === null || q.quantities.reserved + q.quantities.unallocated === q.approvedQty), 'CT-X2b: no request above its approved quantity', xr.map(q => q.quantities));
const order = xr.filter(q => q.approvalSeq !== null).sort((a, b) => a.approvalSeq - b.approvalSeq);
const firstWaiter = order.findIndex(q => q.quantities.unallocated > 0);
check(firstWaiter < 0 || order.slice(firstWaiter + 1).every(q => q.quantities.reserved === 0), 'CT-X2: reservations follow approval order (no later approval reserved ahead of an earlier waiter)', order.map(q => `${q.approvalSeq}:${q.quantities.reserved}/${q.quantities.unallocated}`));
const replay = await Promise.all(X.map((id, i) => approve(id, 5, keys[i])));
sx = await invariants('CT-X2d replay', PX);
check(replay.every((o, i) => o.operationId === out[i].operationId && o.state === out[i].state) && sx.stock.reserved === Math.min(50, approvedSum), 'CT-X2d: resending the same 20 keys returns the same 20 operations, no double reservation', { reserved: sx.stock.reserved, same: replay.filter((o, i) => o.operationId === out[i].operationId).length });

// ---- CT-X10: 40 waiters, 25 per transaction, then ContinueAllocation; a later approval waits behind them -----------
const W = []; for (let i = 0; i < 41; i++) W.push(await submit(PY, 1));
const late = W.pop();
for (let i = 0; i < 40; i += 20) {
  const o = await Promise.all(W.slice(i, i + 20).map(id => approve(id, 1)));
  check(o.every(x => x.state === 'committed'), `CT-X10: approvals ${i + 1}..${i + 20} committed (20 concurrent, no stock yet)`, o.filter(x => x.state !== 'committed').map(x => x.rule));
  // an approval that ended failed CONCURRENT_UPDATE is sent again by the user with a new key (the UI's "Try again")
  for (const [j, x] of o.entries()) if (x.state === 'failed') { const again = await approve(W[i + j], 1); check(again.state === 'committed', `CT-X10: ${W[i + j]} approved on a second try`, again.state); }
}
r = await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: PY, locationId: 'LOC-CW', onHand: 40, source: 'Delivery counted in (synthetic) for CT-X10' });
check(r.state === 'committed', `RegisterOpeningStock ${PY}=40 allocates FIFO`, { state: r.state, result: r.result });
let sy = await stockOf(PY); log('after opening stock', { reserved: sy.reserved, available: sy.available, waiting: sy.waitingRequests, allocationPending: sy.allocationPending });
check(sy.reserved === 25 && sy.allocationPending === true, 'CT-X10: the first transaction allocates 25 (cap) and leaves AllocationPending', { reserved: sy.reserved });
const lateApproval = approve(late, 1);                       // a new approval while the gateway continues
let waited = 0;
for (; waited < 120; waited++) { sy = await stockOf(PY); if (sy.reserved === 40) break; await new Promise(res => setTimeout(res, 1000)); }
const la = await lateApproval;
check(la.state === 'committed', 'CT-X10: the late approval commits', { state: la.state, rule: la.rule });
sy = await stockOf(PY);
check(sy.reserved === 40 && sy.available === 0, `CT-X10: the gateway's ContinueAllocation gave the other 15 (after ${waited} s)`, { reserved: sy.reserved, available: sy.available, waiting: sy.waitingRequests });
const yr = (await http('mgt', 'GET', `/ops/requests?partId=${PY}`)).body.items;
const yOrdered = yr.filter(q => q.approvalSeq !== null).sort((a, b) => a.approvalSeq - b.approvalSeq);
check(W.every(id => yr.find(q => q.requestId === id)?.quantities.reserved === 1) && yr.find(q => q.requestId === late)?.quantities.unallocated === 1,
  'CT-X10: all 40 earlier waiters reserved in approval order; the later approval waits behind them', yOrdered.map(q => `${q.approvalSeq}:${q.quantities.reserved}`).join(' '));
const autoOps = (await http('wh', 'GET', '/ops/operations?kind=ContinueAllocation')).body;
log('ContinueAllocation operations seen', JSON.stringify(autoOps?.items?.filter?.(o => o.kind === 'ContinueAllocation').map(o => ({ state: o.state, rule: o.rule, ref: o.ref })) ?? autoOps).slice(0, 600));
await invariants('CT-X10', PY);

// ---- NFR-03 Dispatch: one request, N dispatches of 1 ---------------------------------------------------------------
const n = Number(NFR_OPS);
const RN = await submit(PN, n);
r = await approve(RN, n); check(r.state === 'committed', `approve ${RN} ${n}`, r.state);
timings.DispatchShipment = [];
let ok = 0;
for (let i = 0; i < n; i++) { const o = await dispatch({ requestId: RN, qty: 1 }); if (o.state === 'committed') ok++; }
check(ok === n, `NFR-03: ${n} dispatches committed`, { ok });
await invariants('NFR-03', PN);

const stats = a => { const x = [...a].sort((p, q) => p - q); return { n: x.length, min: x[0], p50: x[Math.floor(x.length / 2)], p95: x[Math.min(x.length - 1, Math.floor(x.length * 0.95))], max: x.at(-1) }; };
log('NFR-03 Dispatch (ms from POST to committed + projected):', JSON.stringify(stats(timings.DispatchShipment)));
log(failures === 0 ? 'E2E-P2: ALL CHECKS PASSED' : `E2E-P2: ${failures} CHECK(S) FAILED`);
process.exit(failures ? 1 : 0);
