// Phase 03 chaincode: Procurement & Supplier (P3-02..P3-09). CT-13..18, CT-22, CT-24 inbound, CT-PO-1..6,
// CT-PN-1..8, CT-SN-1..6, CT-X11 for every rejection (the rejected helper), on the stub without read-your-writes.
import { beforeEach, describe, expect, it } from 'vitest';
import { SupplyContract } from '../../dist/supply/contract';
import { sha256 } from '../../dist/supply/canonical';
import { PO_BUCKETS, derivePOStatus } from '../../dist/supply/model';
import { sidListHash } from '../../dist/supply/phase02';
import { FabricLikeStub, context, ids, type Identity } from './fabricStub';

let stub: FabricLikeStub;
const c = new SupplyContract();
const H = (s: string) => sha256(s);
const key = (type: string, ...attrs: string[]) => `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`;
const state = () => new Map([...stub.committed].map(([k, v]) => [k, v.toString()]));
const read = (k: string) => { const v = stub.committed.get(k); return v ? JSON.parse(v.toString()) : null; };
const all = (type: string) => [...stub.committed.entries()].filter(([k]) => k.startsWith(`\u0000${type}\u0000`)).map(([, v]) => JSON.parse(v.toString()));
const req = (id: string) => read(key('req', id));
const stock = (part = 'SP-001', loc = 'LOC-CW') => read(key('stock', part, loc));
const pn = (id: string) => read(key('pn', id));
const po = (id: string) => read(key('po', id));
const pol = (p: string, n: string) => read(key('pol', p, n));
const dsc = (id: string) => read(key('dsc', id));
const ser = (part: string, sid: string) => read(key('ser', part, sid));

const T0 = Date.UTC(2026, 11, 15, 9) / 1000;
let clock = T0; let n = 0;
const nextOp = () => `op-${++n}`;
async function call(id: Identity, fn: string, body: Record<string, unknown>) {
  clock += 1;
  const out = JSON.parse(await (c as unknown as Record<string, (ctx: never, e: string) => Promise<string>>)[fn](context(stub, id, clock), JSON.stringify({ operationId: nextOp(), actorId: 'u-x', ...body })));
  stub.commit();
  return out;
}
async function ok(id: Identity, fn: string, body: Record<string, unknown>) {
  const out = await call(id, fn, body);
  expect(out.outcome, JSON.stringify(out)).toBe('Committed');
  return out;
}
async function throws(id: Identity, fn: string, body: Record<string, unknown>) {
  const before = state();
  const err = await (c as unknown as Record<string, (ctx: never, e: string) => Promise<string>>)[fn](context(stub, id, ++clock), JSON.stringify({ operationId: nextOp(), actorId: 'u-x', ...body })).then(() => null, (e: Error) => e);
  expect(stub.writeSet()).toEqual([]);
  stub.commit();
  expect(state()).toEqual(before);
  return err?.message ?? 'no error';
}
async function rejected(id: Identity, fn: string, body: Record<string, unknown>) {
  const before = state();
  const out = await call(id, fn, body);
  expect(out.outcome, JSON.stringify(out)).toBe('Rejected');
  const after = state();
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(k => before.get(k) !== after.get(k));
  expect(changed.map(k => k.split('\u0000')[1]).sort()).toEqual(['op', 'rej']);                 // CT-X11
  return out;
}
const iso = (s: number) => new Date(s * 1000).toISOString();
const month = (s: number) => new Date(s * 1000 + 3 * 3600 * 1000).toISOString().slice(0, 7);
const wh = { actorId: 'u-wh-1' }; const mg = { actorId: 'u-mgmt-2' }; const pr = { actorId: 'u-proc-1' }; const sp = { actorId: 'u-sup-1' };

async function setup(part = 'SP-001', opening?: { onHand: number; sids?: string[] }) {
  await ok(ids.management, 'SetConfig', { actorId: 'u-mgmt-1', key: 'warehouse_id', value: 'LOC-CW' });
  await ok(ids.management, 'SetPolicy', { actorId: 'u-mgmt-1', unitId: 'LOC-DS', partId: part, authorized: true, monthlyQuota: 1000, validFrom: '2026-01-01' });
  if (opening) await ok(ids.warehouse, 'RegisterOpeningStock', { ...wh, partId: part, locationId: 'LOC-CW', onHand: opening.onHand, ...(opening.sids ? { sids: opening.sids } : {}), sourceHash: H('o') });
}
/** A request approved with no stock: the shortfall raises need PN-<id> (source shortfall), approved by another manager. */
async function shortfall(id: string, qty: number, part = 'SP-001', approveNeed = true) {
  await ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: id, unitId: 'LOC-DS', partId: part, requestedQty: qty, priority: 'Routine', reasonCode: 'RC', reasonHash: H(id) });
  const t = clock + 1;
  await ok(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: id, approvedQty: qty, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: `PN-${id}` });
  if (approveNeed) await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: `PN-${id}`, approve: true, decisionHash: H('ok') });
  return `PN-${id}`;
}
const issue = (poId: string, needs: { needId: string; qty: number }[], part = 'SP-001', supplierId = 'SUP-1', expectedDate = '2026-12-30') =>
  call(ids.procurement, 'IssuePurchaseOrder', { ...pr, poId, supplierId, partId: part, needs, expectedDate });
const accept = (poId: string, id: Identity = ids.supplier1) => call(id, 'RespondToPurchaseOrder', { ...sp, poId, accept: true });
const ship = (poId: string, shipmentId: string, qty: number, sids?: string[]) =>
  call(ids.supplier1, 'ShipPurchaseOrder', { ...sp, poId, shipmentId, qty, ...(sids ? { sids, serialListHash: sidListHash(sids) } : {}) });
let rcvNo = 0;
const receive = (shipmentId: string, q: { a?: number; d?: number; s?: number; m?: number; final?: boolean; as?: string[]; ds?: string[]; ms?: string[]; ps?: string[] }) =>
  call(ids.warehouse, 'ReceiveSupply', {
    ...wh, shipmentId, receiptNo: ++rcvNo, acceptedQty: q.a ?? 0, damagedQty: q.d ?? 0, shortageQty: q.s ?? 0, mismatchQty: q.m ?? 0, final: q.final ?? false,
    ...(q.as ? { acceptedSids: q.as } : {}), ...(q.ds ? { damagedSids: q.ds } : {}), ...(q.ms ? { missingSids: q.ms } : {}), ...(q.ps ? { presentedUnknownSids: q.ps } : {}),
    damagedDiscrepancyId: `DD-${rcvNo}`, shortDiscrepancyId: `DS-${rcvNo}`
  });
const resolve = (discrepancyId: string, resolution: string, qty: number, extra: Record<string, unknown> = {}) =>
  call(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId, resolution, qty, decisionHash: H('d'), ...extra });

const withdraw = (poId: string, qty: number, actorId = pr.actorId) => call(ids.procurement, 'WithdrawPurchaseOrder', { actorId, poId, qty, reasonHash: H('no answer') });

/** PO-INV-1, PN-INV-1 and stock.onOrder = Σ open of the part's orders; Σ open links per need = need.onOrder. */
function consistent(part = 'SP-001') {
  const orders = all('po').filter(p => p.partId === part);
  for (const p of orders) {
    expect(PO_BUCKETS.reduce((a: number, k: string) => a + (p[k] ?? 0), 0)).toBe(p.ordered);
    expect(p.status).toBe(derivePOStatus(p));
  }
  expect(stock(part)?.onOrder ?? 0).toBe(orders.reduce((a, p) => a + p.unshipped + p.inTransit + p.disputed, 0));
  for (const need of all('pn').filter(x => x.partId === part)) {
    expect(need.unordered + need.onOrder + need.delivered + need.closed).toBe(need.qty);
    const links = all('pol').filter(l => l.needId === need.needId);
    expect(links.reduce((a, l) => a + l.qty - l.delivered - l.returned, 0)).toBe(need.onOrder);
  }
  const s = stock(part);
  if (s) { expect(s.reserved).toBeLessThanOrEqual(s.onHand); for (const k of ['onHand', 'reserved', 'quarantined', 'shortfall', 'onOrder']) expect(s[k]).toBeGreaterThanOrEqual(0); }
}

beforeEach(() => { stub = new FabricLikeStub(); clock = T0; n = 0; rcvNo = 0; });

describe('CC-13 RaisePurchaseNeed and CC-14 DecidePurchaseNeed', () => {
  it('raises a manual need; forecast needs need their hash and convert an alert once (CT-13-1, CT-13-3); Procurement cannot raise (CT-13-2)', async () => {
    await setup();
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 30, source: 'manual', reasonHash: H('r') });
    expect(pn('N1')).toMatchObject({ status: 'Raised', unordered: 30, source: 'manual', loc: 'LOC-CW', raisedBy: 'u-wh-1' });
    expect((await rejected(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 1, source: 'manual', reasonHash: H('r') })).rule).toBe('NeedExists');
    expect((await rejected(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N2', partId: 'SP-001', qty: 5, source: 'forecast', alertId: 'AL-1', reasonHash: H('r') })).rule).toBe('ForecastHashMissing');
    const f = { ...wh, partId: 'SP-001', qty: 5, source: 'forecast', alertId: 'AL-1', forecastRunId: 'FR-1', forecastHash: H('f'), reasonHash: H('r') };
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...f, needId: 'N2' });
    expect((await rejected(ids.warehouse, 'RaisePurchaseNeed', { ...f, needId: 'N3' })).rule).toBe('AlertAlreadyConverted');
    expect(read(key('pnsrc', 'AL-1'))).toEqual({ needId: 'N2' });
    expect(await throws(ids.procurement, 'RaisePurchaseNeed', { ...pr, needId: 'N4', partId: 'SP-001', qty: 1, source: 'manual', reasonHash: H('r') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });

  it('refuses self-approval (CT-14-1) and Warehouse deciding (CT-14-2); approve -> Approved, reject -> Rejected with nothing left to order', async () => {
    await setup();
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 30, source: 'manual', reasonHash: H('r') });
    expect(await throws(ids.warehouse, 'DecidePurchaseNeed', { ...wh, needId: 'N1', approve: true, decisionHash: H('d') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect((await rejected(ids.management, 'DecidePurchaseNeed', { actorId: 'u-wh-1', needId: 'N1', approve: true, decisionHash: H('d') })).rule).toBe('SOD_VIOLATION');
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: true, decisionHash: H('d') });
    expect(pn('N1')).toMatchObject({ status: 'Approved', decidedBy: 'u-mgmt-2' });
    expect((await rejected(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: false, decisionHash: H('d') })).rule).toBe('InvalidState');
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N2', partId: 'SP-001', qty: 4, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N2', approve: false, decisionHash: H('d') });
    expect(pn('N2')).toMatchObject({ status: 'Rejected', unordered: 0, closed: 4, closeReason: 'PurchaseRejected',
      closureHistory: [{ qty: 4, reason: 'PurchaseRejected', actorId: mg.actorId, decisionHash: H('d'), at: iso(clock) }] });
  });
});

describe('CC-15 IssuePurchaseOrder and CC-16 RejectPurchase (FDP-02, FDP-03)', () => {
  it('needs an approved need (CT-15-1) and orders it: links, onOrder, Ordered', async () => {
    await setup();
    const need = await shortfall('R1', 40, 'SP-001', false);
    expect((await rejected(ids.procurement, 'IssuePurchaseOrder', { ...pr, poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: need, qty: 40 }], expectedDate: '2026-12-30' })).rule).toBe('NeedNotApproved');
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: need, approve: true, decisionHash: H('ok') });
    expect((await issue('PO-1', [{ needId: need, qty: 40 }])).outcome).toBe('Committed');
    expect(po('PO-1')).toMatchObject({ ordered: 40, unshipped: 40, status: 'Issued', links: [need] });
    expect(pol('PO-1', need)).toMatchObject({ qty: 40, delivered: 0, returned: 0 });
    expect(pn(need)).toMatchObject({ status: 'Ordered', unordered: 0, onOrder: 40 });
    expect(stock()).toMatchObject({ shortfall: 40, onOrder: 40 });
    expect((await rejected(ids.procurement, 'IssuePurchaseOrder', { ...pr, poId: 'PO-2', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: need, qty: 1 }], expectedDate: '2026-12-30' })).rule).toBe('NeedNotApproved');   // CT-15-2
    expect((await issue('PO-1', [{ needId: need, qty: 1 }])).rule).toBe('PurchaseOrderExists');
    expect(await throws(ids.procurement, 'IssuePurchaseOrder', { ...pr, poId: 'PO-3', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: need, qty: 1 }, { needId: need, qty: 1 }], expectedDate: '2026-12-30' })).toMatch(/^INVALID_INPUT/);   // CT-PN-4
    expect(await throws(ids.management, 'IssuePurchaseOrder', { ...mg, poId: 'PO-3', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: need, qty: 1 }], expectedDate: '2026-12-30' })).toMatch(/^UNAUTHORIZED_IDENTITY/);   // Management cannot issue
    consistent();
  });

  it('rechecks the shortfall (CR-01): two needs for one shortfall of 40, the second is NeedNoLongerRequired (CT-15-4); a cancelled shortfall too (CT-15-3)', async () => {
    await setup();
    const a = await shortfall('R1', 40);
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'NX', partId: 'SP-001', qty: 40, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'NX', approve: true, decisionHash: H('d') });
    await issue('PO-1', [{ needId: a, qty: 40 }]);
    // a second shortfall need for part of the same 40 (CC-06 again would raise it): here R2 adds 10, so uncovered = 10
    const b = await shortfall('R2', 10);
    expect((await issue('PO-2', [{ needId: b, qty: 10 }])).outcome).toBe('Committed');
    const c2 = await shortfall('R3', 5);
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R3', qty: 5, reasonHash: H('cx') });
    await ok(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'R3', approve: true, decisionHash: H('ok') });
    const out = await rejected(ids.procurement, 'IssuePurchaseOrder', { ...pr, poId: 'PO-3', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: c2, qty: 5 }], expectedDate: '2026-12-30' });
    expect(out).toMatchObject({ rule: 'NeedNoLongerRequired' });
    // a manual need is not limited by the shortfall (CT-PN-8 first half)
    expect((await issue('PO-4', [{ needId: 'NX', qty: 40 }])).outcome).toBe('Committed');
    consistent();
  });

  it('orders part of a need, the rest stays unordered; Close as Covered only with nothing uncovered (CT-PN-5..7); not for a manual need (CT-PN-8)', async () => {
    await setup();
    const a = await shortfall('R1', 40);
    await issue('PO-1', [{ needId: a, qty: 15 }]);
    expect(pn(a)).toMatchObject({ status: 'Partially Ordered', unordered: 25, onOrder: 15 });
    expect((await rejected(ids.procurement, 'RejectPurchase', { ...pr, needId: a, reason: 'Covered', decisionHash: H('c') })).rule).toBe('NotCovered');   // uncovered 25
    expect((await issue('PO-2', [{ needId: a, qty: 26 }])).rule).toBe('QtyExceedsUnordered');               // CT-PN-3
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 25, reasonHash: H('cx') });
    await ok(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'R1', approve: true, decisionHash: H('ok') });
    expect(stock()).toMatchObject({ shortfall: 15, onOrder: 15 });
    await ok(ids.procurement, 'RejectPurchase', { ...pr, needId: a, reason: 'Covered', decisionHash: H('c') });
    expect(pn(a)).toMatchObject({ status: 'Ordered', unordered: 0, onOrder: 15, closed: 25, closeReason: 'Covered' });   // onOrder unchanged
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'NM', partId: 'SP-001', qty: 3, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'NM', approve: true, decisionHash: H('d') });
    expect((await rejected(ids.procurement, 'RejectPurchase', { ...pr, needId: 'NM', reason: 'Covered', decisionHash: H('c') })).rule).toBe('CoveredNotAllowed');
    await ok(ids.procurement, 'RejectPurchase', { ...pr, needId: 'NM', reason: 'Rejected', decisionHash: H('c') });
    expect(pn('NM')).toMatchObject({ status: 'Closed – Purchase Rejected', closed: 3 });
    expect((await rejected(ids.procurement, 'RejectPurchase', { ...pr, needId: 'NM', reason: 'Rejected', decisionHash: H('c') })).rule).toBe('InvalidState');   // CT-16-1
    consistent();
  });
});

describe('KB-3 purchase need closure history', () => {
  it('preserves Covered then PurchaseRejected decisions after a supplier decline reopens the remainder', async () => {
    await setup();
    const a = await shortfall('R1', 40);
    expect((await issue('PO-1', [{ needId: a, qty: 15 }])).outcome).toBe('Committed');
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 25, reasonHash: H('cx') });
    await ok(ids.management, 'DecideCancellation', { ...mg, requestId: 'R1', approve: true, decisionHash: H('ok') });
    const first = { ...pr, operationId: 'close-covered', needId: a, reason: 'Covered', decisionHash: H('covered') };
    await ok(ids.procurement, 'RejectPurchase', first);
    const h1 = pn(a).closureHistory[0];
    expect(h1).toMatchObject({ qty: 25, reason: 'Covered', operationId: 'close-covered', actorId: pr.actorId, decisionHash: H('covered'), at: iso(clock) });
    await ok(ids.procurement, 'RejectPurchase', first); // same operation is a replay, not a new closure
    expect(pn(a).closureHistory).toEqual([h1]);
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: false, declineReasonHash: H('decline') });
    expect(pn(a)).toMatchObject({ unordered: 15, closed: 25, closureHistory: [h1] });
    await ok(ids.procurement, 'RejectPurchase', { ...pr, operationId: 'close-rejected', needId: a, reason: 'Rejected', decisionHash: H('reject') });
    expect(pn(a)).toMatchObject({ closed: 40, unordered: 0, onOrder: 0, closeReason: 'PurchaseRejected',
      closureHistory: [h1, { qty: 15, reason: 'PurchaseRejected', operationId: 'close-rejected', actorId: pr.actorId, decisionHash: H('reject'), at: iso(clock) }] });
    expect((await rejected(ids.procurement, 'RejectPurchase', { ...pr, needId: a, reason: 'Rejected', decisionHash: H('reject') })).rule).toBe('InvalidState');
    expect(pn(a).closureHistory).toHaveLength(2);
    consistent();
  });

  it('preserves a legacy closed total and its last reason without fabricating earlier entries', async () => {
    await setup();
    const a = await shortfall('R1', 40);
    await issue('PO-1', [{ needId: a, qty: 15 }]);
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 25, reasonHash: H('cx') });
    await ok(ids.management, 'DecideCancellation', { ...mg, requestId: 'R1', approve: true, decisionHash: H('ok') });
    await ok(ids.procurement, 'RejectPurchase', { ...pr, needId: a, reason: 'Covered', decisionHash: H('c') });
    const old = pn(a); delete old.closureHistory; // simulate state written by pre-upgrade chaincode
    stub.committed.set(key('pn', a), Buffer.from(JSON.stringify(old)));
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: false, declineReasonHash: H('decline') });
    await ok(ids.procurement, 'RejectPurchase', { ...pr, needId: a, reason: 'Rejected', decisionHash: H('r') });
    expect(pn(a)).toMatchObject({ closed: 40, closeReason: 'PurchaseRejected', legacyClosure: { qty: 25, lastReason: 'Covered' }, closureHistory: [{ qty: 15, reason: 'PurchaseRejected' }] });
    consistent();
  });
});

describe('CC-17 RespondToPurchaseOrder and CC-18 ShipPurchaseOrder', () => {
  it('another supplier gets 404 (CT-17-1); a decline gives the need back and lowers onOrder, a new order to another supplier works (CT-PN-1, CT-17-2)', async () => {
    await setup();
    const a = await shortfall('R1', 40);
    await issue('PO-1', [{ needId: a, qty: 40 }]);
    expect((await rejected(ids.supplier2, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: true })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await throws(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: false })).toMatch(/^INVALID_INPUT/);
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: false, declineReasonHash: H('no') });
    expect(po('PO-1')).toMatchObject({ status: 'Declined', declined: 40, unshipped: 0 });
    expect(pol('PO-1', a)).toMatchObject({ returned: 40 });
    expect(pn(a)).toMatchObject({ status: 'Approved', unordered: 40, onOrder: 0 });
    expect(stock()).toMatchObject({ onOrder: 0 });
    expect((await accept('PO-1')).rule).toBe('InvalidState');
    expect((await issue('PO-2', [{ needId: a, qty: 40 }], 'SP-001', 'SUP-2')).outcome).toBe('Committed');
    expect((await accept('PO-2', ids.supplier2)).outcome).toBe('Committed');
    expect(po('PO-2').status).toBe('Accepted');
    consistent();
  });

  it('ships only after acceptance and within unshipped (CT-18-1); a serial that exists is DuplicateSerial (CT-18-2); Closed orders cannot ship (CT-PO-4)', async () => {
    await setup('SP-SER', { onHand: 1, sids: [H('s0')] });
    const a = await shortfall('R1', 3, 'SP-SER');
    await issue('PO-1', [{ needId: a, qty: 2 }], 'SP-SER');
    expect((await ship('PO-1', 'IS-1', 1, [H('s1')])).rule).toBe('InvalidState');                           // not accepted yet
    await accept('PO-1');
    expect((await ship('PO-1', 'IS-1', 3, [H('s1'), H('s2'), H('s3')])).rule).toBe('QtyExceedsOrdered');
    expect((await ship('PO-1', 'IS-1', 1, [H('s0')])).rule).toBe('DuplicateSerial');                       // already in the warehouse
    expect((await ship('PO-1', 'IS-1', 1)).rule).toBe('SerialsRequired');
    expect((await ship('PO-1', 'IS-1', 2, [H('s1'), H('s2')])).outcome).toBe('Committed');
    expect(read(key('shp', 'IS-1'))).toMatchObject({ direction: 'inbound', poId: 'PO-1', from: 'SUP-1', to: 'LOC-CW', shipped: 2, awaiting: 2, status: 'In Transit', serialized: true });
    expect(ser('SP-SER', H('s1'))).toEqual({ custodyType: 'shipment', custodyRef: 'IS-1', status: 'In Transit' });
    expect(po('PO-1')).toMatchObject({ status: 'Shipped', unshipped: 0, inTransit: 2, history: { shippedTotal: 2 } });
    await receive('IS-1', { a: 2, as: [H('s1'), H('s2')] });
    expect(po('PO-1').status).toBe('Closed');
    expect((await ship('PO-1', 'IS-2', 1, [H('s9')])).rule).toBe('InvalidState');
    consistent('SP-SER');
  });
});

describe('FR-PR-05: the supplier offers a date, Procurement decides (CC-17, CC-26, CC-27)', () => {
  const propose = (proposedDate: string, id: Identity = ids.supplier1) => call(id, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate, reasonHash: H('late') });
  const offerId = () => po('PO-1').dateProposal!.proposalId;
  const decide = (proposedDate: string, approve: boolean, proposalId = offerId()) => call(ids.procurement, 'DecideDeliveryDate', { ...pr, poId: 'PO-1', proposalId, proposedDate, approve, decisionHash: H('dec') });
  const order = async () => { await setup(); const a = await shortfall('R1', 10); expect((await issue('PO-1', [{ needId: a, qty: 10 }])).outcome).toBe('Committed'); };

  it('WA-16: an acceptance cannot change the date; the order\'s own date, or none, accepts it', async () => {
    await order();
    expect((await rejected(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: true, expectedDate: '2027-06-01' })).rule).toBe('DateNotApproved');
    expect(po('PO-1')).toMatchObject({ status: 'Issued', expectedDate: '2026-12-30', supplierAccepted: false });
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: true, expectedDate: '2026-12-30' });
    expect(po('PO-1')).toMatchObject({ status: 'Accepted', expectedDate: '2026-12-30' });
    expect(po('PO-1').dateHistory).toBeUndefined();
    expect((await rejected(ids.supplier1, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2027-01-05', reasonHash: H('late') })).rule).toBe('InvalidState');
    consistent();
  });

  it('a proposal changes nothing until Procurement approves it; the approval sets the date, accepts the order and records both sides', async () => {
    await order();
    const before = po('PO-1');
    expect((await propose('2027-01-10')).outcome).toBe('Committed');
    const { dateProposal, ...rest } = po('PO-1');
    expect(rest).toEqual(before);
    expect(dateProposal).toMatchObject({ proposalId: expect.stringMatching(/./), date: '2027-01-10', reasonHash: H('late'), by: 'u-sup-1' });
    expect((await ship('PO-1', 'IS-1', 1)).rule).toBe('InvalidState');                                      // nothing ships on an undecided date
    expect((await decide('2027-01-10', true)).result).toMatchObject({ status: 'Accepted', expectedDate: '2027-01-10' });
    expect(po('PO-1')).toMatchObject({ status: 'Accepted', supplierAccepted: true, expectedDate: '2027-01-10',
      dateHistory: [{ proposalId: dateProposal!.proposalId, date: '2027-01-10', previousDate: '2026-12-30', outcome: 'Approved', by: 'u-sup-1', decidedBy: 'u-proc-1', reasonHash: H('late'), decisionHash: H('dec') }] });
    expect(po('PO-1').dateProposal).toBeUndefined();
    expect((await ship('PO-1', 'IS-1', 10)).outcome).toBe('Committed');
    consistent();
  });

  it('a refusal keeps the date and the order open: the supplier proposes again, accepts the original date or declines', async () => {
    await order();
    await propose('2027-01-10');
    expect((await decide('2027-01-10', false)).outcome).toBe('Committed');
    expect(po('PO-1')).toMatchObject({ status: 'Issued', supplierAccepted: false, expectedDate: '2026-12-30', dateHistory: [{ outcome: 'Rejected' }] });
    expect((await propose('2027-01-03')).outcome).toBe('Committed');
    const second = offerId();
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: true, expectedDate: '2026-12-30' });   // withdraws the second offer
    expect(po('PO-1')).toMatchObject({ status: 'Accepted', expectedDate: '2026-12-30', dateHistory: [{ outcome: 'Rejected' }, { outcome: 'Withdrawn', date: '2027-01-03', decidedBy: 'u-sup-1' }] });
    expect(po('PO-1').dateProposal).toBeUndefined();
    expect((await rejected(ids.procurement, 'DecideDeliveryDate', { ...pr, poId: 'PO-1', proposalId: second, proposedDate: '2027-01-03', approve: true, decisionHash: H('d') })).rule).toBe('NoSuchDateProposal');
    consistent();
  });

  it('a decline while a proposal waits closes both and returns the need', async () => {
    await order();
    await propose('2027-01-10');
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', accept: false, declineReasonHash: H('no') });
    expect(po('PO-1')).toMatchObject({ status: 'Declined', dateHistory: [{ outcome: 'Withdrawn' }] });
    expect(pn('PN-R1')).toMatchObject({ unordered: 10, onOrder: 0 });
    consistent();
  });

  it('one proposal at a time, another date than the order\'s, and a decision only on the date that was seen', async () => {
    await order();
    expect((await rejected(ids.supplier1, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2026-12-30', reasonHash: H('r') })).rule).toBe('SameDate');
    expect((await rejected(ids.procurement, 'DecideDeliveryDate', { ...pr, poId: 'PO-1', proposalId: 'none', proposedDate: '2027-01-10', approve: true, decisionHash: H('d') })).rule).toBe('NoSuchDateProposal');
    await propose('2027-01-10');
    expect((await rejected(ids.supplier1, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2027-01-11', reasonHash: H('r') })).rule).toBe('DateProposalPending');
    expect((await rejected(ids.procurement, 'DecideDeliveryDate', { ...pr, poId: 'PO-1', proposalId: offerId(), proposedDate: '2027-01-11', approve: true, decisionHash: H('d') })).rule).toBe('NoSuchDateProposal');
    expect(await throws(ids.supplier1, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2027-02-30', reasonHash: H('r') })).toMatch(/^INVALID_INPUT/);
  });

  it('the same date offered twice is two offers: a decision made on the first never closes the second', async () => {
    await order();
    const offer = (reason: string) => call(ids.supplier1, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2027-01-10', reasonHash: H(reason) });
    const one = await offer('first reason'); const first = offerId();
    expect(one).toMatchObject({ operationId: first, result: { proposalId: first } });
    expect((await decide('2027-01-10', false, first)).result).toMatchObject({ proposalId: first, status: 'Issued' });
    await offer('second reason'); const second = offerId();
    expect(second).not.toBe(first);
    for (const approve of [true, false]) expect((await decide('2027-01-10', approve, first)).rule).toBe('NoSuchDateProposal');   // an old page, still open
    expect(po('PO-1')).toMatchObject({ status: 'Issued', expectedDate: '2026-12-30', dateProposal: { proposalId: second, reasonHash: H('second reason') } });
    expect((await decide('2027-01-10', true, second)).outcome).toBe('Committed');
    expect(po('PO-1').dateHistory!.map((x: { proposalId: string; outcome: string }) => [x.proposalId, x.outcome])).toEqual([[first, 'Rejected'], [second, 'Approved']]);
    expect(await throws(ids.procurement, 'DecideDeliveryDate', { ...pr, poId: 'PO-1', proposedDate: '2027-01-10', approve: true, decisionHash: H('d') })).toMatch(/^INVALID_INPUT/);   // a decision without the id
    consistent();
  });

  it('only the order\'s supplier proposes and only Procurement decides', async () => {
    await order();
    expect((await rejected(ids.supplier2, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2027-01-10', reasonHash: H('r') })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await throws(ids.procurement, 'ProposeDeliveryDate', { ...pr, poId: 'PO-1', proposedDate: '2027-01-10', reasonHash: H('r') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
    await propose('2027-01-10');
    for (const id of [ids.supplier1, ids.management, ids.warehouse])
      expect(await throws(id, 'DecideDeliveryDate', { ...pr, poId: 'PO-1', proposalId: offerId(), proposedDate: '2027-01-10', approve: true, decisionHash: H('d') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect((await rejected(ids.procurement, 'DecideDeliveryDate', { actorId: 'u-sup-1', poId: 'PO-1', proposalId: offerId(), proposedDate: '2027-01-10', approve: true, decisionHash: H('d') })).rule).toBe('SOD_VIOLATION');
    expect(po('PO-1')).toMatchObject({ expectedDate: '2026-12-30', status: 'Issued' });
  });
});

describe('CC-22 ReceiveSupply and CC-24 inbound (FDP-01, FDP-06)', () => {
  it('accepts 40 and quarantines 5: Available excludes the 5, a Damaged discrepancy, the order stays open (CT-22-1, CT-22-6)', async () => {
    await setup();
    const a = await shortfall('R1', 45);
    await issue('PO-1', [{ needId: a, qty: 45 }]); await accept('PO-1'); await ship('PO-1', 'IS-1', 45);
    const out = await receive('IS-1', { a: 40, d: 5 });
    expect(out.outcome).toBe('Committed');
    expect(stock()).toMatchObject({ onHand: 40, quarantined: 5, reserved: 40, onOrder: 5, shortfall: 5 });
    expect(req('R1').qty).toMatchObject({ reserved: 40, unallocated: 5 });                                 // FIFO from the receipt
    expect(po('PO-1')).toMatchObject({ accepted: 40, disputed: 5, inTransit: 0, status: 'Shipped', history: { rejectedTotal: 5 } });
    expect(dsc('DD-1')).toMatchObject({ direction: 'inbound', type: 'Damaged', qty: 5, poId: 'PO-1', status: 'Open' });
    expect(dsc('DD-1').requestId).toBeUndefined();
    expect(pn(a)).toMatchObject({ delivered: 40, onOrder: 5 });
    expect(read(key('shp', 'IS-1'))).toMatchObject({ status: 'Received', awaiting: 0, accepted: 40, rejected: 5 });
    consistent();
  });

  it('gives a receipt to waiters in approval order: 20, 10, 30 waiting and 25 received -> 20, 5, 0 (CT-22-2); no allocation from an order alone (CT-22-4)', async () => {
    await setup();
    const n1 = await shortfall('R1', 20); await shortfall('R2', 10); await shortfall('R3', 30);
    await issue('PO-1', [{ needId: n1, qty: 20 }, { needId: 'PN-R2', qty: 5 }]);
    expect(req('R1').qty.reserved).toBe(0);
    await accept('PO-1'); await ship('PO-1', 'IS-1', 25);
    await receive('IS-1', { a: 25 });
    expect([req('R1').qty.reserved, req('R2').qty.reserved, req('R3').qty.reserved]).toEqual([20, 5, 0]);
    expect(po('PO-1').status).toBe('Closed');
    expect(pn(n1)).toMatchObject({ status: 'Closed – Fulfilled', delivered: 20 });
    expect(pn('PN-R2')).toMatchObject({ status: 'Approved', delivered: 5, unordered: 5 });
    consistent();
  });

  it('refuses excess, a repeated receipt number, a serial not in the shipment, and a receipt before pickup is impossible inbound (CT-22-3)', async () => {
    await setup('SP-SER', { onHand: 0 });
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-SER', qty: 3, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: true, decisionHash: H('d') });
    await issue('PO-1', [{ needId: 'N1', qty: 3 }], 'SP-SER'); await accept('PO-1');
    const s = [H('a'), H('b'), H('c')];
    await ship('PO-1', 'IS-1', 3, s);
    expect((await receive('IS-1', { a: 4, as: [...s, H('d')] })).rule).toBe('ExcessQty');
    expect((await receive('IS-1', { a: 1, as: [H('zz')] })).rule).toBe('SerialNotInShipment');
    expect(await throws(ids.warehouse, 'ReceiveSupply', { ...wh, shipmentId: 'IS-1', receiptNo: 50, acceptedQty: 2, damagedQty: 0, shortageQty: 0, mismatchQty: 0, final: false, acceptedSids: [s[0], s[0]] })).toMatch(/^INVALID_INPUT/);
    await receive('IS-1', { a: 1, as: [s[0]] });
    expect((await call(ids.warehouse, 'ReceiveSupply', { ...wh, shipmentId: 'IS-1', receiptNo: rcvNo, acceptedQty: 1, damagedQty: 0, shortageQty: 0, mismatchQty: 0, final: false, acceptedSids: [s[1]] })).rule).toBe('ReceiptExists');
    expect((await receive('IS-1', { a: 1, as: [s[0]] })).rule).toBe('SerialNotInShipment');               // already received
    expect(ser('SP-SER', s[0])).toEqual({ custodyType: 'location', custodyRef: 'LOC-CW', status: 'In Stock' });
    expect(await throws(ids.supplier1, 'ReceiveSupply', { ...sp, shipmentId: 'IS-1', receiptNo: 99, acceptedQty: 1, damagedQty: 0, shortageQty: 0, mismatchQty: 0, final: false })).toMatch(/^UNAUTHORIZED_IDENTITY/);   // the supplier cannot receive its own shipment
  });

  it('CT-PO-1: 100 shipped, 95 + 5 damaged, Replace 5, ship 5, receive 5 -> Closed; history 105 / 5 / 5', async () => {
    await setup();
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 100, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: true, decisionHash: H('d') });
    await issue('PO-1', [{ needId: 'N1', qty: 100 }]); await accept('PO-1'); await ship('PO-1', 'IS-1', 100);
    await receive('IS-1', { a: 95, d: 5 }); consistent();
    expect(await throws(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DD-1', resolution: 'Replace', qty: 5, decisionHash: H('d') })).toMatch(/^INVALID_INPUT: dispositionHash/);
    expect((await resolve('DD-1', 'Reissue', 5)).rule).toBe('ResolutionNotAllowed');
    expect((await resolve('DD-1', 'Replace', 6, { dispositionHash: H('x') })).rule).toBe('QtyExceedsDispute');   // CT-PO-5
    await resolve('DD-1', 'Replace', 5, { dispositionHash: H('scrap') });
    expect(po('PO-1')).toMatchObject({ status: 'Partially Shipped', unshipped: 5, disputed: 0 });
    expect(stock()).toMatchObject({ quarantined: 0, onOrder: 5, onHand: 95 });
    consistent();
    await ship('PO-1', 'IS-2', 5); await receive('IS-2', { a: 5 });
    expect(po('PO-1')).toMatchObject({ status: 'Closed', accepted: 100, history: { shippedTotal: 105, rejectedTotal: 5, replacedTotal: 5 } });
    expect(pn('N1').status).toBe('Closed – Fulfilled');
    expect(dsc('DD-1').status).toBe('Resolved');
    consistent();
  });

  it('CT-PO-2 / CT-PN-2: Replace 2 of 5 then CloseShort 3 -> Closed, onOrder 0; the closed 3 go back to the last link first', async () => {
    await setup();
    const n1 = await shortfall('R1', 25); const n2 = await shortfall('R2', 15);
    await issue('PO-1', [{ needId: n1, qty: 25 }, { needId: n2, qty: 15 }]); await accept('PO-1'); await ship('PO-1', 'IS-1', 40);
    await receive('IS-1', { a: 35, s: 5 });
    expect(dsc('DS-1')).toMatchObject({ type: 'Shortage', qty: 5 });
    await resolve('DS-1', 'Replace', 2);
    expect(dsc('DS-1')).toMatchObject({ status: 'Partially Resolved', resolvedQty: 2 });
    await resolve('DS-1', 'CloseShort', 3);
    await ship('PO-1', 'IS-2', 2); await receive('IS-2', { a: 2 });
    expect(po('PO-1')).toMatchObject({ status: 'Closed', accepted: 37, shortClosed: 3 });
    expect(stock().onOrder).toBe(0);
    expect(pn(n1)).toMatchObject({ delivered: 25, status: 'Closed – Fulfilled' });
    expect(pn(n2)).toMatchObject({ delivered: 12, unordered: 3, status: 'Approved' });                     // ready for a new order
    expect(stock()).toMatchObject({ shortfall: 3 });
    expect((await issue('PO-2', [{ needId: n2, qty: 3 }])).outcome).toBe('Committed');                     // CT-24-4: still short, orderable
    consistent();
  });

  it('CT-PO-3: Found 5 -> accepted 100, Closed, onHand +5; a resolved discrepancy changes no request (CT-24-5)', async () => {
    await setup();
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 100, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: true, decisionHash: H('d') });
    await issue('PO-1', [{ needId: 'N1', qty: 100 }]); await accept('PO-1'); await ship('PO-1', 'IS-1', 100);
    await receive('IS-1', { a: 95, final: true });
    expect(dsc('DS-1')).toMatchObject({ type: 'Shortage', qty: 5 });
    await resolve('DS-1', 'Found', 5);
    expect(po('PO-1')).toMatchObject({ status: 'Closed', accepted: 100, history: { foundTotal: 5 } });
    expect(stock()).toMatchObject({ onHand: 100, onOrder: 0 });
    expect((await resolve('DS-1', 'Found', 1)).rule).toBe('InvalidState');
    consistent();
  });

  it('CT-SN-1..6: 4 serialized, 3 accepted + 1 mismatch -> one SerialMismatch, expected sid Held; partial resolution by sid', async () => {
    await setup('SP-SER', { onHand: 0 });
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-SER', qty: 6, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: true, decisionHash: H('d') });
    await issue('PO-1', [{ needId: 'N1', qty: 6 }], 'SP-SER'); await accept('PO-1');
    const s = ['1', '2', '3', '4', '5', '6'].map(x => H(`sn${x}`));
    await ship('PO-1', 'IS-1', 6, s);
    // CT-SN-2: a mismatch without its missing sid is input
    expect(await throws(ids.warehouse, 'ReceiveSupply', { ...wh, shipmentId: 'IS-1', receiptNo: 77, acceptedQty: 3, damagedQty: 0, shortageQty: 0, mismatchQty: 1, final: false, acceptedSids: s.slice(0, 3), presentedUnknownSids: [H('other')] })).toMatch(/^INVALID_INPUT/);
    // 3 accepted, 1 presented that does not belong (mismatch), 2 short: one discrepancy of 3
    await receive('IS-1', { a: 3, s: 2, m: 1, as: s.slice(0, 3), ms: s.slice(3), ps: [H('other')] });
    expect(dsc('DS-1')).toMatchObject({ type: 'SerialMismatch', qty: 3, expectedSids: s.slice(3), presentedSids: [H('other')] });
    expect(ser('SP-SER', s[3])).toEqual({ custodyType: 'shipment', custodyRef: 'IS-1', status: 'Held' });
    expect(ser('SP-SER', H('other'))).toBeNull();                                                          // no ser~ for the presented piece
    expect(read(key('shp', 'IS-1'))).toMatchObject({ status: 'Received', accepted: 3, shortDeclared: 3, awaiting: 0 });
    // CT-SN-4: Found one sid -> Partially Resolved, 2 open
    await resolve('DS-1', 'Found', 1, { sids: [s[3]] });
    expect(dsc('DS-1')).toMatchObject({ status: 'Partially Resolved', resolvedQty: 1 });
    expect(ser('SP-SER', s[3])).toEqual({ custodyType: 'location', custodyRef: 'LOC-CW', status: 'In Stock' });
    expect((await resolve('DS-1', 'CloseShort', 1, { sids: [H('nope')] })).rule).toBe('ResolutionSerialMismatch');   // CT-SN-5
    expect((await resolve('DS-1', 'CloseShort', 1, { sids: [s[3]] })).rule).toBe('ResolutionSerialMismatch');        // already resolved
    expect((await resolve('DS-1', 'CloseShort', 3, { sids: s.slice(3) })).rule).toBe('QtyExceedsDispute');          // CT-SN-6
    expect(await throws(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'CloseShort', qty: 2, sids: [s[4]], decisionHash: H('d') })).toMatch(/^INVALID_INPUT/);
    await resolve('DS-1', 'CloseShort', 2, { sids: [s[4], s[5]] });
    expect(ser('SP-SER', s[4])).toMatchObject({ status: 'Lost' });
    expect(po('PO-1')).toMatchObject({ status: 'Closed', accepted: 4, shortClosed: 2 });
    expect(pn('N1')).toMatchObject({ delivered: 4, unordered: 2, status: 'Approved' });
    consistent('SP-SER');
  });

  it('CT-PO-6: a random sequence of order operations keeps PO-INV-1, PN-INV-1 and onOrder = Σ open at every step', async () => {
    await setup();
    let seed = 7; const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 60, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: true, decisionHash: H('d') });
    await issue('PO-1', [{ needId: 'N1', qty: 60 }], 'SP-001', 'SUP-1', '2026-12-01'); await accept('PO-1');
    let shp = 0;
    for (let step = 0; step < 60; step++) {
      const p = po('PO-1');
      if (p.status === 'Closed') break;
      if (step % 9 === 8 && p.unshipped > 0) { expect((await withdraw('PO-1', p.unshipped)).outcome).toBe('Committed'); consistent(); continue; }
      const open = all('dsc').filter(d => d.status !== 'Resolved');
      const shipments = all('shp').filter(h => h.awaiting > 0);
      const choice = rnd(3);
      if (choice === 0 && p.unshipped > 0) await ship('PO-1', `IS-${++shp}`, 1 + rnd(p.unshipped));
      else if (choice === 1 && shipments.length) {
        const h = shipments[0]; const a = rnd(h.awaiting + 1); const d = rnd(h.awaiting - a + 1);
        if (a + d > 0) await receive(h.shipmentId, { a, d, s: rnd(2) && h.awaiting - a - d > 0 ? 1 : 0 });
      } else if (open.length) {
        const d = open[0]; const q = 1 + rnd(d.qty - d.resolvedQty);
        await resolve(d.discrepancyId, ['Found', 'Replace', 'CloseShort'][rnd(3)], q, { dispositionHash: H('x') });
      }
      consistent();
    }
  });
});

describe('CC-28 WithdrawPurchaseOrder (WA-13)', () => {
  it('an order the supplier never answers goes back to its need and is ordered elsewhere; a late answer finds nothing to accept', async () => {
    await setup();
    const a = await shortfall('R1', 40);
    await issue('PO-1', [{ needId: a, qty: 40 }]);
    expect((await issue('PO-2', [{ needId: a, qty: 40 }], 'SP-001', 'SUP-2')).rule).toBe('NeedNotApproved');       // the dead end of WA-13
    expect((await withdraw('PO-1', 40)).result).toMatchObject({ status: 'Withdrawn', withdrawn: 40, onOrder: 0 });
    expect(po('PO-1')).toMatchObject({ status: 'Withdrawn', withdrawn: 40, unshipped: 0, declined: 0, supplierAccepted: false });
    expect(po('PO-1').withdrawals).toEqual([{ qty: 40, supplierAccepted: false, expectedDate: '2026-12-30', reasonHash: H('no answer'), operationId: expect.any(String), by: 'u-proc-1', at: expect.any(String) }]);
    expect(pn(a)).toMatchObject({ status: 'Approved', unordered: 40, onOrder: 0 });
    for (const body of [{ accept: true }, { accept: false, declineReasonHash: H('late') }]) expect((await rejected(ids.supplier1, 'RespondToPurchaseOrder', { ...sp, poId: 'PO-1', ...body })).rule).toBe('InvalidState');
    expect((await rejected(ids.supplier1, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2027-01-09', reasonHash: H('late') })).rule).toBe('InvalidState');
    expect((await rejected(ids.supplier1, 'ShipPurchaseOrder', { ...sp, poId: 'PO-1', shipmentId: 'IS-9', qty: 1 })).rule).toBe('InvalidState');
    expect((await rejected(ids.procurement, 'WithdrawPurchaseOrder', { ...pr, poId: 'PO-1', qty: 40, reasonHash: H('again') })).rule).toBe('InvalidState');
    expect((await issue('PO-2', [{ needId: a, qty: 40 }], 'SP-001', 'SUP-2')).outcome).toBe('Committed');
    expect((await issue('PO-3', [{ needId: a, qty: 40 }], 'SP-001', 'SUP-1')).rule).toBe('NeedNotApproved');       // never ordered twice
    expect(stock().onOrder).toBe(40);
    consistent();
  });

  it('a waiting date offer closes with the order', async () => {
    await setup();
    const a = await shortfall('R1', 10);
    await issue('PO-1', [{ needId: a, qty: 10 }]);
    await ok(ids.supplier1, 'ProposeDeliveryDate', { ...sp, poId: 'PO-1', proposedDate: '2027-01-09', reasonHash: H('later') });
    const proposalId = po('PO-1').dateProposal.proposalId;
    expect((await withdraw('PO-1', 10)).outcome).toBe('Committed');
    expect(po('PO-1').dateProposal).toBeUndefined();
    expect(po('PO-1').dateHistory).toMatchObject([{ proposalId, outcome: 'Withdrawn', decidedBy: 'u-proc-1' }]);
    expect((await rejected(ids.procurement, 'DecideDeliveryDate', { ...pr, poId: 'PO-1', proposalId, proposedDate: '2027-01-09', approve: true, decisionHash: H('d') })).rule).toBe('NoSuchDateProposal');
  });

  it('an accepted order is bound until its date has passed; then only what is not shipped comes back', async () => {
    await setup();
    const a = await shortfall('R1', 10);
    await issue('PO-1', [{ needId: a, qty: 10 }], 'SP-001', 'SUP-1', '2026-12-16'); await accept('PO-1');
    await ship('PO-1', 'IS-1', 4);
    expect((await withdraw('PO-1', 6)).rule).toBe('DeliveryDateNotPassed');
    clock = Date.UTC(2026, 11, 16, 23) / 1000;
    expect((await withdraw('PO-1', 6)).rule).toBe('DeliveryDateNotPassed');                                        // the day itself still counts
    clock = Date.UTC(2026, 11, 17) / 1000;
    expect((await rejected(ids.procurement, 'WithdrawPurchaseOrder', { ...pr, poId: 'PO-1', qty: 10, reasonHash: H('x') })).detail).toEqual({ unshipped: 6 });   // read before the shipment left
    expect((await withdraw('PO-1', 6)).outcome).toBe('Committed');
    expect(po('PO-1')).toMatchObject({ status: 'Shipped', inTransit: 4, withdrawn: 6, unshipped: 0 });
    expect(pn(a)).toMatchObject({ unordered: 6, onOrder: 4 }); consistent();
    await receive('IS-1', { a: 4 });
    expect(po('PO-1')).toMatchObject({ status: 'Closed', accepted: 4, withdrawn: 6 });
    expect((await issue('PO-2', [{ needId: a, qty: 7 }])).rule).toBe('QtyExceedsUnordered');
    expect((await issue('PO-2', [{ needId: a, qty: 6 }])).outcome).toBe('Committed');
    consistent();
  });

  it('a replacement that never comes can be withdrawn too', async () => {
    await setup();
    const a = await shortfall('R1', 5);
    await issue('PO-1', [{ needId: a, qty: 5 }], 'SP-001', 'SUP-1', '2026-12-01'); await accept('PO-1'); await ship('PO-1', 'IS-1', 5);
    await receive('IS-1', { a: 3, s: 2 }); await resolve(`DS-${rcvNo}`, 'Replace', 2);
    expect((await withdraw('PO-1', 2)).outcome).toBe('Committed');
    expect(po('PO-1')).toMatchObject({ status: 'Closed', accepted: 3, withdrawn: 2 });
    consistent();
  });

  it('only Procurement withdraws, never an account that shipped, received or offered the date; and who withdrew does not receive the rest', async () => {
    await setup();
    const a = await shortfall('R1', 10);
    await issue('PO-1', [{ needId: a, qty: 10 }], 'SP-001', 'SUP-1', '2026-12-01'); await accept('PO-1');
    for (const id of [ids.management, ids.warehouse, ids.supplier1, ids.requesterDS]) expect(await throws(id, 'WithdrawPurchaseOrder', { actorId: 'u-z', poId: 'PO-1', qty: 10, reasonHash: H('x') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
    await ship('PO-1', 'IS-1', 4); await receive('IS-1', { a: 2 });
    for (const actorId of [sp.actorId, wh.actorId]) expect((await withdraw('PO-1', 6, actorId)).rule).toBe('SOD_VIOLATION');
    expect((await withdraw('PO-1', 6, 'u-proc-2')).outcome).toBe('Committed');
    expect((await rejected(ids.warehouse, 'ReceiveSupply', { actorId: 'u-proc-2', shipmentId: 'IS-1', receiptNo: 9, acceptedQty: 2, damagedQty: 0, shortageQty: 0, mismatchQty: 0, final: false })).rule).toBe('SOD_VIOLATION');
    expect((await receive('IS-1', { a: 2 })).outcome).toBe('Committed');
    expect((await call(ids.procurement, 'WithdrawPurchaseOrder', { ...pr, poId: 'PO-404', qty: 1, reasonHash: H('x') })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
  });

  it('the same operation sent again answers with the recorded outcome and returns the quantity once', async () => {
    await setup();
    const a = await shortfall('R1', 10);
    await issue('PO-1', [{ needId: a, qty: 10 }]);
    const body = { ...pr, operationId: 'op-w', poId: 'PO-1', qty: 10, reasonHash: H('x') };
    await ok(ids.procurement, 'WithdrawPurchaseOrder', body);
    expect((await call(ids.procurement, 'WithdrawPurchaseOrder', body)).replay).toBe(true);
    expect(pn(a)).toMatchObject({ unordered: 10, onOrder: 0 });
  });
});
