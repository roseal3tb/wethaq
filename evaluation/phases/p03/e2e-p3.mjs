// E2E-P3, supplier security, CT-X11 on Phase 03 rejections and NFR-03 Receive against the running Wethaq API on real
// Fabric (LEDGER_MODE=fabric). Usage: API=http://127.0.0.1:4000 PASS=<demo password> node e2e-p3.mjs <plain> <serialized> <decline> <nfr> [nfrOps]
// <serialized> must have parts.serialized = true before the run. Accounts: p3-demo-accounts.sql.
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS to the demo password') })();
const [PE, PS, PD, PN, NFR_OPS = '50'] = process.argv.slice(2);
const RUN = Date.now().toString(36).toUpperCase();
const tok = {}; const portal = {}; const timings = { ReceiveSupply: [], IssuePurchaseOrder: [] };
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
const NOTE = 'Checked against the purchase file today';
const today = new Date().toISOString().slice(0, 10);
const expected = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
const need = async id => (await http('proc', 'GET', `/ops/purchase-needs/${id}`)).body;
const po = async id => (await http('proc', 'GET', `/ops/purchase-orders/${id}`)).body;
const req = async id => (await http('mgt', 'GET', `/ops/requests/${id}`)).body;
const stockOf = async part => (await http('wh', 'GET', '/ops/inventory')).body.items.find(s => s.partId === part && s.locationId === 'LOC-CW');
const needsOf = async requestId => (await http('proc', 'GET', '/ops/purchase-needs')).body.items.filter(n => n.requestId === requestId);
async function submit(part, qty) {
  const r = must(await write('unit', 'POST', '/unit/requests', { partId: part, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Planned maintenance of the vehicles this week' }), `submit ${part} x${qty}`);
  return r.ref?.id ?? r.result?.requestId;
}
const approve = async (id, q) => must(await write('mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty: q, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate maintenance jobs for the same part' }), `approve ${id} ${q}`);
/** Every open order of the part adds up, and stock.onOrder = Σ open (FDP-01); every need's buckets add up (PN-INV-1). */
async function invariants(step, part) {
  const orders = (await http('proc', 'GET', '/ops/purchase-orders')).body.items.filter(o => o.partId === part);
  const badPo = orders.filter(o => Object.values(o.quantities).reduce((a, b) => a + b, 0) !== o.ordered);
  const needs = (await http('proc', 'GET', '/ops/purchase-needs')).body.items.filter(n => n.partId === part);
  const badPn = needs.filter(n => n.unordered + n.onOrder + n.delivered + n.closed !== n.qty);
  const open = orders.filter(o => !['Closed', 'Declined'].includes(o.status)).reduce((a, o) => a + o.open, 0);
  const s = await stockOf(part);
  const needOnOrder = needs.reduce((a, n) => a + n.onOrder, 0);
  check(badPo.length === 0 && badPn.length === 0 && (s?.onOrder ?? 0) === open && needOnOrder === open,
    `${step}: PO-INV-1, PN-INV-1, stock.onOrder = Σ open orders = Σ need onOrder (${part})`, { onOrder: s?.onOrder, open, needOnOrder, badPo: badPo.map(o => o.poId), badPn: badPn.map(n => n.needId) });
}

for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'],
  ['unit', 'unit@wethaq.demo', 'unit'], ['sup1', 'supplier1@wethaq.demo', 'supplier'], ['sup2', 'supplier2@wethaq.demo', 'supplier']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p;
}
log('E2E-P3 on Fabric, parts', { PE, PS, PD, PN, run: RUN });
for (const p of [PE, PS, PD, PN]) must(await write('mgt', 'PUT', `/ops/policies/LOC-DS/${p}`, { authorized: true, monthlyQuota: 500, validFrom: today }), `SetPolicy LOC-DS/${p}`);
must(await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: PE, locationId: 'LOC-CW', onHand: 2, source: 'Physical count (synthetic) for E2E-P3' }), `RegisterOpeningStock ${PE}=2`);

// ---- E2E-P3: shortfall 6 -> 2 needs -> both approved -> 1 PO with links -------------------------------------------
const RA = await submit(PE, 5); await approve(RA, 5);
const RB = await submit(PE, 3); await approve(RB, 3);
await new Promise(res => setTimeout(res, 300));
const [NA] = await needsOf(RA); const [NB] = await needsOf(RB);
check(NA?.qty === 3 && NB?.qty === 3 && NA.status === 'Raised', 'two shortfall needs of 3 + 3 (shortfall 6)', { NA, NB });
check((await stockOf(PE)).shortfall === 6, 'stock shortfall 6');
let r = await write('mgt', 'POST', `/ops/purchase-needs/${NA.needId}/decision`, { approve: true, reason: NOTE });
check(r.http === 403 && r.state === 'rejected' && r.rule === 'SOD_VIOLATION', 'the approver who raised the need cannot decide it: 403 SOD_VIOLATION, recorded (CT-14-1)', { http: r.http, state: r.state, rule: r.rule });
for (const n of [NA, NB]) must(await write('mgt2', 'POST', `/ops/purchase-needs/${n.needId}/decision`, { approve: true, reason: NOTE }), `second manager approves ${n.needId}`);
const issueBody = { supplierId: 'SUP-1', partId: PE, needs: [{ needId: NA.needId, qty: 3 }, { needId: NB.needId, qty: 3 }], expectedDate: expected };
r = await http('mgt', 'POST', '/ops/purchase-orders', issueBody);
check(r.status === 403, 'Management issuing a purchase order: 403 (only Procurement)', r.status);
r = await write('proc', 'POST', '/ops/purchase-orders', { ...issueBody, needs: [{ needId: NA.needId, qty: 4 }, { needId: NB.needId, qty: 3 }] });
check(r.state === 'rejected' && r.rule === 'QtyExceedsUnordered', 'more than unordered is a recorded rejection (CT-X11)', { state: r.state, rule: r.rule });
const PO1 = must(await write('proc', 'POST', '/ops/purchase-orders', issueBody, 'IssuePurchaseOrder'), 'Procurement issues one order for both needs').result.poId;
let o = await po(PO1);
check(o.status === 'Issued' && o.ordered === 6 && o.links.map(l => l.needId).join() === `${NA.needId},${NB.needId}`, `${PO1} Issued, 6, links in issue order`, { status: o.status, links: o.links });
check((await need(NA.needId)).status === 'Ordered' && (await stockOf(PE)).onOrder === 6, 'needs Ordered, stock onOrder 6');
await invariants('after issue', PE);

// ---- security -------------------------------------------------------------------------------------------------------
check((await http('sup2', 'GET', `/supplier/purchase-orders/${PO1}`)).status === 404, 'another supplier: GET order is 404 (CT-17-1)');
check((await http('sup2', 'POST', `/supplier/purchase-orders/${PO1}/response`, { accept: true })).status === 404, 'another supplier: respond is 404');
check((await http('sup2', 'POST', `/supplier/purchase-orders/${PO1}/shipments`, { qty: 1 })).status === 404, 'another supplier: ship is 404');
check((await http('sup1', 'GET', '/ops/purchase-orders')).status === 403, 'a supplier token cannot read the operations portal');

// ---- supplier accepts and ships 6 ----------------------------------------------------------------------------------------
r = await write('sup1', 'POST', `/supplier/purchase-orders/${PO1}/shipments`, { qty: 6 });
check(r.state === 'rejected' && r.rule === 'InvalidState', 'shipping before acceptance is a recorded rejection', { state: r.state, rule: r.rule });
must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO1}/response`, { accept: true }), 'SUP-1 accepts');
const SH1 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO1}/shipments`, { qty: 6 }), 'SUP-1 ships 6').result.shipmentId;
const ib = (await http('wh', 'GET', `/ops/inbound-shipments/${SH1}`)).body;
check(ib.status === 'In Transit' && ib.awaiting === 6, `${SH1} In Transit, awaiting 6, no carrier`, { status: ib.status, awaiting: ib.awaiting });
check((await http('sup1', 'POST', `/ops/inbound-shipments/${SH1}/receipts`, { acceptedQty: 6 })).status === 403, 'a supplier cannot receive (403)');

// ---- receive 5 + 1 damaged -> FIFO --------------------------------------------------------------------------------------
r = must(await write('wh', 'POST', `/ops/inbound-shipments/${SH1}/receipts`, { acceptedQty: 5, damagedQty: 1, note: 'One unit arrived with a cracked housing' }, 'ReceiveSupply'), 'receive 5 + 1 damaged');
const DMG = r.result.discrepancyIds[0];
let a = await req(RA); let b = await req(RB);
check(a.quantities.reserved === 5 && a.quantities.unallocated === 0 && b.quantities.reserved === 2 && b.quantities.unallocated === 1, 'FIFO: the older request gets 3, the next 2 (one still waiting)', { A: a.quantities, B: b.quantities });
let s = await stockOf(PE);
check(s.onHand === 7 && s.reserved === 7 && s.quarantined === 1 && s.onOrder === 1 && s.shortfall === 1, 'stock: onHand 7, reserved 7, quarantined 1, onOrder 1, shortfall 1', s);
o = await po(PO1);
check(o.quantities.accepted === 5 && o.quantities.disputed === 1 && o.history.rejected === 1 && o.links[0].delivered === 3 && o.links[1].delivered === 2, 'order: 5 accepted, 1 disputed; links filled in issue order', { q: o.quantities, links: o.links });
await invariants('after receipt', PE);

// ---- Replace -> ship 1 -> receive 1 -> Closed ----------------------------------------------------------------------------
r = await write('mgt', 'POST', `/ops/discrepancies/${DMG}/resolution`, { resolution: 'Settle', qty: 1, decision: 'Supplier replaces the cracked unit', disposition: 'Returned to the supplier' });
check(r.state === 'rejected' && r.rule === 'ResolutionNotAllowed', 'Settle on an inbound discrepancy is a recorded rejection', { state: r.state, rule: r.rule });
must(await write('mgt', 'POST', `/ops/discrepancies/${DMG}/resolution`, { resolution: 'Replace', qty: 1, decision: 'Supplier replaces the cracked unit', disposition: 'Returned to the supplier with the replacement' }), 'Replace 1');
o = await po(PO1);
check(o.status === 'Partially Shipped' && o.quantities.unshipped === 1 && o.history.replaced === 1 && (await stockOf(PE)).onOrder === 1, 'Replace: back to not shipped, onOrder unchanged', { status: o.status, q: o.quantities });
const SH2 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO1}/shipments`, { qty: 1 }), 'SUP-1 ships the replacement').result.shipmentId;
must(await write('wh', 'POST', `/ops/inbound-shipments/${SH2}/receipts`, { acceptedQty: 1 }, 'ReceiveSupply'), 'receive the replacement');
o = await po(PO1);
check(o.status === 'Closed' && o.quantities.accepted === 6 && o.history.shipped === 7, `${PO1} Closed, accepted 6, shipped history 7`, { status: o.status, q: o.quantities, h: o.history });
const na = await need(NA.needId); const nb = await need(NB.needId);
check(na.status === 'Closed – Fulfilled' && nb.status === 'Closed – Fulfilled', 'both needs Closed – Fulfilled', { a: na.status, b: nb.status });
b = await req(RB);
check(b.status === 'Reserved' && b.quantities.reserved === 3, `${RB} fully reserved`, { status: b.status, q: b.quantities });
s = await stockOf(PE);
check(s.onOrder === 0 && s.shortfall === 0 && s.quarantined === 0 && s.onHand === 8, 'stock: onHand 8, onOrder 0, shortfall 0', s);
await invariants('after close', PE);

// ---- decline, re-order, CloseShort, purchase rejection: every unit of the need has a fate ----------------------------------
const ND = must(await write('wh', 'POST', '/ops/purchase-needs', { partId: PD, qty: 4, reason: 'Safety stock for the next exercise' }), 'Warehouse raises a manual need of 4').result.needId;
must(await write('mgt', 'POST', `/ops/purchase-needs/${ND}/decision`, { approve: true, reason: NOTE }), 'Management approves it');
const PO2 = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-2', partId: PD, needs: [{ needId: ND, qty: 4 }], expectedDate: expected }), 'order to SUP-2').result.poId;
must(await write('sup2', 'POST', `/supplier/purchase-orders/${PO2}/response`, { accept: false, reason: 'No production slot before March' }), 'SUP-2 declines with a reason');
let n = await need(ND);
check(n.status === 'Approved' && n.quantities.unordered === 4 && n.coverage.onOrder === 0 && (await po(PO2)).status === 'Declined', 'decline: the need is orderable again, onOrder 0, order Declined (CT-PN-1)', { status: n.status, q: n.quantities });
r = await write('proc', 'POST', `/ops/purchase-needs/${ND}/purchase-rejection`, { reason: 'Covered', note: NOTE });
check(r.state === 'rejected' && r.rule === 'CoveredNotAllowed', 'a manual need cannot close as Covered (CT-PN-8)', { state: r.state, rule: r.rule });
const PO3 = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: PD, needs: [{ needId: ND, qty: 4 }], expectedDate: expected }), 'order again to SUP-1').result.poId;
must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO3}/response`, { accept: true }), 'SUP-1 accepts');
const SH3 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO3}/shipments`, { qty: 4 }), 'SUP-1 ships 4').result.shipmentId;
const SHORT = must(await write('wh', 'POST', `/ops/inbound-shipments/${SH3}/receipts`, { acceptedQty: 3, final: true, note: 'Only three units in the crate on arrival' }, 'ReceiveSupply'), 'receive 3, final (1 short)').result.discrepancyIds[0];
must(await write('mgt', 'POST', `/ops/discrepancies/${SHORT}/resolution`, { resolution: 'CloseShort', qty: 1, decision: 'Supplier will not send the missing unit' }), 'CloseShort 1');
n = await need(ND);
check((await po(PO3)).status === 'Closed' && n.quantities.delivered === 3 && n.quantities.unordered === 1, 'CloseShort: order Closed, the unit goes back to the need as unordered', { q: n.quantities, status: n.status });
must(await write('proc', 'POST', `/ops/purchase-needs/${ND}/purchase-rejection`, { reason: 'Rejected', note: NOTE }), 'Procurement closes the last unit');
n = await need(ND);
check(n.status === 'Closed – Partially Fulfilled' && n.quantities.delivered + n.quantities.closed === 4 && n.quantities.onOrder === 0 && n.quantities.unordered === 0, 'every unit of the need has a fate: 3 delivered + 1 closed', { status: n.status, q: n.quantities });
await invariants('decline path', PD);

// ---- serialized: ship with serials, receive 1 + final -> SerialMismatch, Found by serial --------------------------------------
const NS = must(await write('wh', 'POST', '/ops/purchase-needs', { partId: PS, qty: 2, reason: 'Replacement units for the radar sets' }), 'need for the serialized part').result.needId;
must(await write('mgt', 'POST', `/ops/purchase-needs/${NS}/decision`, { approve: true, reason: NOTE }), 'approve it');
const PO4 = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: PS, needs: [{ needId: NS, qty: 2 }], expectedDate: expected }), 'order serialized').result.poId;
must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO4}/response`, { accept: true }), 'accept');
const SNS = [`SN3-${RUN}-A`, `SN3-${RUN}-B`];
const SH4 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO4}/shipments`, { qty: 1, serials: [SNS[0]] }), 'ship 1 with a serial').result.shipmentId;
r = await write('sup1', 'POST', `/supplier/purchase-orders/${PO4}/shipments`, { qty: 1, serials: [SNS[0]] });
check(r.state === 'rejected' && r.rule === 'DuplicateSerial', 'a serial already on the ledger is DuplicateSerial (CT-18-2)', { state: r.state, rule: r.rule });
const SH4b = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO4}/shipments`, { qty: 1, serials: [SNS[1]] }), 'ship the second unit').result.shipmentId;
r = await write('wh', 'POST', `/ops/inbound-shipments/${SH4}/receipts`, { acceptedQty: 1, acceptedSerials: [SNS[1]] });
check(r.state === 'rejected' && r.rule === 'SerialNotInShipment', 'a serial of another shipment is SerialNotInShipment (CT-22-3)', { state: r.state, rule: r.rule });
must(await write('wh', 'POST', `/ops/inbound-shipments/${SH4}/receipts`, { acceptedQty: 1, acceptedSerials: [SNS[0]] }, 'ReceiveSupply'), 'receive the first unit by serial');
const MIS = must(await write('wh', 'POST', `/ops/inbound-shipments/${SH4b}/receipts`, { acceptedQty: 0, final: true, note: 'Second unit not in the crate' }, 'ReceiveSupply'), 'second shipment: final, nothing there').result.discrepancyIds[0];
const dd = (await http('mgt', 'GET', `/ops/discrepancies/${MIS}`)).body;
check(dd.type === 'SerialMismatch' && dd.expectedSerials[0]?.serialNo === SNS[1], 'one SerialMismatch naming the missing serial (CT-SN-1)', { type: dd.type, expected: dd.expectedSerials });
r = await write('mgt', 'POST', `/ops/discrepancies/${MIS}/resolution`, { resolution: 'Found', qty: 1, serials: [SNS[0]], decision: 'Found in the second crate later' });
check(r.state === 'rejected' && r.rule === 'ResolutionSerialMismatch', 'Found with a serial not in the discrepancy is a recorded rejection (CT-SN-5)', { state: r.state, rule: r.rule });
must(await write('mgt', 'POST', `/ops/discrepancies/${MIS}/resolution`, { resolution: 'Found', qty: 1, serials: [SNS[1]], decision: 'Found in the second crate later' }), 'Found by serial');
const sh4 = [...(await http('wh', 'GET', `/ops/inbound-shipments/${SH4}`)).body.serials, ...(await http('wh', 'GET', `/ops/inbound-shipments/${SH4b}`)).body.serials];
check((await po(PO4)).status === 'Closed' && sh4.length === 2 && sh4.every(x => x.status === 'In Stock'), 'order Closed, both serials In Stock', sh4);
await invariants('serialized', PS);

// ---- NFR-03 Receive: N receipts of one unit -------------------------------------------------------------------------------
const NN = must(await write('wh', 'POST', '/ops/purchase-needs', { partId: PN, qty: Number(NFR_OPS), reason: 'NFR-03 receipt measurement stock' }), 'NFR need').result.needId;
must(await write('mgt', 'POST', `/ops/purchase-needs/${NN}/decision`, { approve: true, reason: NOTE }), 'approve NFR need');
const PO5 = must(await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: PN, needs: [{ needId: NN, qty: Number(NFR_OPS) }], expectedDate: expected }), 'NFR order').result.poId;
must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO5}/response`, { accept: true }), 'accept NFR order');
const SH5 = must(await write('sup1', 'POST', `/supplier/purchase-orders/${PO5}/shipments`, { qty: Number(NFR_OPS) }), `ship ${NFR_OPS}`).result.shipmentId;
timings.ReceiveSupply.length = 0;
let okN = 0;
for (let i = 0; i < Number(NFR_OPS); i++) { const x = await write('wh', 'POST', `/ops/inbound-shipments/${SH5}/receipts`, { acceptedQty: 1 }, 'ReceiveSupply'); if (x.state === 'committed') okN++; }
check(okN === Number(NFR_OPS) && (await po(PO5)).status === 'Closed', `NFR-03: ${okN}/${NFR_OPS} receipts committed, order Closed`);
await invariants('after NFR', PN);
const pct = (arr, p) => { const v = [...arr].sort((x, y) => x - y); return v[Math.min(v.length - 1, Math.floor(p * v.length))]; };
const t = timings.ReceiveSupply;
log('NFR-03 ReceiveSupply (submit -> committed and projected, ms)', { n: t.length, p50: pct(t, 0.5), p95: pct(t, 0.95), max: Math.max(...t) });
check(pct(t, 0.95) < 3000, 'NFR-03 p95 under 3 s', { p95: pct(t, 0.95) });
log(failures === 0 ? 'E2E-P3: ALL PASSED' : `E2E-P3: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
