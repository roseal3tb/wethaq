// Separation of duties when an administrator changes an account's role between two steps (audit WA-01, WA-02, WA-10;
// Baseline V1.3 5.1), and what Warehouse and Procurement read through the chaincode (WA-08; Baseline V1.3 5.2).
// The chaincode sees a role change as the same actorId signing with another role's identity.
import { beforeEach, describe, expect, it } from 'vitest';
import { SupplyContract } from '../../dist/supply/contract';
import { sha256 } from '../../dist/supply/canonical';
import { sidListHash } from '../../dist/supply/phase02';
import { FabricLikeStub, context, ids, type Identity } from './fabricStub';

let stub: FabricLikeStub;
const c = new SupplyContract();
const H = (s: string) => sha256(s);
const key = (type: string, ...attrs: string[]) => `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`;
const state = () => new Map([...stub.committed].map(([k, v]) => [k, v.toString()]));
const read = (k: string) => { const v = stub.committed.get(k); return v ? JSON.parse(v.toString()) : null; };
const req = (id: string) => read(key('req', id));
const shp = (id: string) => read(key('shp', id));
const pn = (id: string) => read(key('pn', id));

const T0 = Date.UTC(2026, 11, 15, 9) / 1000;
let clock = T0; let n = 0;
const nextOp = () => `op-${++n}`;
type Fns = Record<string, (ctx: never, e: string) => Promise<string>>;
async function call(id: Identity, fn: string, body: Record<string, unknown>) {
  clock += 1;
  const out = JSON.parse(await (c as unknown as Fns)[fn](context(stub, id, clock), JSON.stringify({ operationId: nextOp(), actorId: 'u-x', ...body })));
  stub.commit();
  return out;
}
async function ok(id: Identity, fn: string, body: Record<string, unknown>) {
  const out = await call(id, fn, body);
  expect(out.outcome, JSON.stringify(out)).toBe('Committed');
  return out;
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
async function readAs(id: Identity, type: string, ...attrs: string[]) {
  return (c as unknown as Record<string, (ctx: never, t: string, a: string) => Promise<string>>).GetObject(context(stub, id, ++clock), type, JSON.stringify(attrs))
    .then(s => JSON.parse(s).value, (e: Error) => e.message);
}
const iso = (s: number) => new Date(s * 1000).toISOString();
const month = (s: number) => new Date(s * 1000 + 3 * 3600 * 1000).toISOString().slice(0, 7);
const wh = { actorId: 'u-wh-1' }; const mg = { actorId: 'u-mgmt-2' }; const dl = { actorId: 'u-car-1' }; const rc = { actorId: 'u-rcv-1' };
const sids = (k: number, tag = 's') => Array.from({ length: k }, (_, j) => H(`${tag}-${j}`));

async function setup(onHand = 20, serials?: string[]) {
  await ok(ids.management, 'SetConfig', { actorId: 'u-mgmt-1', key: 'warehouse_id', value: 'LOC-CW' });
  await ok(ids.management, 'SetPolicy', { actorId: 'u-mgmt-1', unitId: 'LOC-DS', partId: 'SP-001', authorized: true, monthlyQuota: 1000, validFrom: '2026-01-01' });
  if (onHand > 0) await ok(ids.warehouse, 'RegisterOpeningStock', { ...wh, partId: 'SP-001', locationId: 'LOC-CW', onHand, ...(serials ? { sids: serials } : {}), sourceHash: H('o') });
}
async function approved(id: string, qty: number) {
  await ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: id, unitId: 'LOC-DS', partId: 'SP-001', requestedQty: qty, priority: 'Routine', reasonCode: 'RC', reasonHash: H(id) });
  const t = clock + 1;
  await ok(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: id, approvedQty: qty, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: `PN-${id}` });
}
/** Approved, dispatched, assigned to CAR-1, accepted and moved to In Transit (and Delivered when asked). */
async function inTransit(id: string, qty: number, shipmentId: string, opts: { serials?: string[]; delivered?: boolean } = {}) {
  await approved(id, qty);
  await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId, requestId: id, qty, ...(opts.serials ? { sids: opts.serials, serialListHash: sidListHash(opts.serials) } : {}) });
  await ok(ids.warehouse, 'AssignCarrier', { ...wh, shipmentId, carrierId: 'CAR-1' });
  await ok(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId, accept: true });
  await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId, event: 'PickedUp' });
  await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId, event: 'InTransit' });
  if (opts.delivered) await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId, event: 'Delivered' });
}
let rcvNo = 0;
const receipt = (shipmentId: string, q: { a?: number; d?: number; s?: number; m?: number; final?: boolean; as?: string[]; ds?: string[]; ms?: string[]; ps?: string[]; actorId?: string }) => ({
  actorId: q.actorId ?? rc.actorId, shipmentId, receiptNo: ++rcvNo, acceptedQty: q.a ?? 0, damagedQty: q.d ?? 0, shortageQty: q.s ?? 0, mismatchQty: q.m ?? 0, final: q.final ?? false,
  ...(q.as ? { acceptedSids: q.as } : {}), ...(q.ds ? { damagedSids: q.ds } : {}), ...(q.ms ? { missingSids: q.ms } : {}), ...(q.ps ? { presentedUnknownSids: q.ps } : {}),
  damagedDiscrepancyId: `DD-${rcvNo}`, shortDiscrepancyId: `DS-${rcvNo}`
});

beforeEach(() => { stub = new FabricLikeStub(); clock = T0; n = 0; rcvNo = 0; });
const dispatch = (shipmentId: string, requestId: string, qty: number, actorId: string) => ({ actorId, shipmentId, requestId, qty });

describe('one account, two roles on the same request (WA-01, WA-10)', () => {
  it('who approved the request does not dispatch it; another warehouse account does', async () => {
    await setup(); await approved('R1', 5);
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 5, 'u-mgmt-1'))).rule).toBe('SOD_VIOLATION');
    await ok(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 5, 'u-wh-1'));
    expect(req('R1').dispatchedBy).toEqual(['u-wh-1']);
  });

  it('the rule is per request: the same account dispatches a request it did not decide', async () => {
    await setup(); await approved('R1', 2);
    await ok(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 1, 'u-mgmt-2'));
  });

  it('who decided a cancellation of the request does not dispatch the rest, and who dispatched does not decide one', async () => {
    await setup(); await approved('R1', 5);
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 1, reasonHash: H('c') });
    await ok(ids.management, 'DecideCancellation', { ...mg, requestId: 'R1', approve: true, decisionHash: H('d') });
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 4, mg.actorId))).rule).toBe('SOD_VIOLATION');
    await ok(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 2, 'u-wh-1'));
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 1, reasonHash: H('c') });
    expect((await rejected(ids.management, 'DecideCancellation', { actorId: 'u-wh-1', requestId: 'R1', approve: true, decisionHash: H('d') })).rule).toBe('SOD_VIOLATION');
  });

  it('who dispatched does not settle the rest, and who settled does not dispatch', async () => {
    await setup(4); await approved('R1', 10);
    await ok(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 1, 'u-wh-1'));
    expect((await rejected(ids.management, 'SettleQuantity', { actorId: 'u-wh-1', requestId: 'R1', qty: 1, reasonHash: H('r') })).rule).toBe('SOD_VIOLATION');
    await ok(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 1, reasonHash: H('r') });
    expect(req('R1').managedBy).toEqual([mg.actorId]);
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 1, mg.actorId))).rule).toBe('SOD_VIOLATION');
  });

  it('who dispatched or carried the shipment does not resolve its shortage, and who resolved does not dispatch the reissue', async () => {
    await setup(); await inTransit('R1', 5, 'SH-1');
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 4, s: 1, final: true }));
    const body = { discrepancyId: 'DS-1', resolution: 'Reissue', qty: 1, decisionHash: H('d'), needId: 'PN-X' };
    for (const actorId of ['u-wh-1', 'u-car-1', 'u-rcv-1']) expect((await rejected(ids.management, 'ResolveDiscrepancy', { ...body, actorId })).rule, actorId).toBe('SOD_VIOLATION');
    await ok(ids.management, 'ResolveDiscrepancy', { ...body, ...mg });
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 1, mg.actorId))).rule).toBe('SOD_VIOLATION');
    await ok(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 1, 'u-wh-1'));
  });

  it('a request written before this rule is still covered by the approver it already names', async () => {
    await setup(); await approved('R1', 5);
    const { managedBy: _m, dispatchedBy: _d, ...legacy } = req('R1');
    stub.committed.set(key('req', 'R1'), Buffer.from(JSON.stringify(legacy)));
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 5, 'u-mgmt-1'))).rule).toBe('SOD_VIOLATION');
  });

  // Limit of records written before the rule: the request does not name who settled it. The new contract does not guess.
  it('a settlement made before this rule: its author is not on the request, only in the operation record, and is not refused', async () => {
    await setup(4); await approved('R1', 10);
    await ok(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 1, reasonHash: H('r') });
    const { managedBy: _m, dispatchedBy: _d, ...legacy } = req('R1');
    stub.committed.set(key('req', 'R1'), Buffer.from(JSON.stringify(legacy)));
    // the approver is still refused, and the author of the old settlement is on the ledger for an auditor
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 1, 'u-mgmt-1'))).rule).toBe('SOD_VIOLATION');
    const records = [...stub.committed].filter(([k]) => k.startsWith('\u0000rec\u0000R1\u0000')).map(([, v]) => JSON.parse(v.toString()));
    expect(records.filter(r => r.fn === 'SettleQuantity').map(r => r.actorId)).toEqual([mg.actorId]);
    await ok(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 1, mg.actorId));
    // from the next settlement on the rule is complete again
    await ok(ids.management, 'SettleQuantity', { actorId: 'u-mgmt-3', requestId: 'R1', qty: 1, reasonHash: H('r') });
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 1, 'u-mgmt-3'))).rule).toBe('SOD_VIOLATION');
  });
});

describe('one account, two roles on the same purchase (WA-02)', () => {
  const order = (actorId: string) => ({ actorId, poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'N1', qty: 3 }], expectedDate: '2026-12-30' });
  const receive = (actorId: string) => ({ actorId, shipmentId: 'IB-1', receiptNo: 1, acceptedQty: 3, damagedQty: 0, shortageQty: 0, mismatchQty: 0, final: true });
  it('raise, decide, issue, ship and receive need an account that did not do the conflicting step', async () => {
    await setup();
    await ok(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 3, source: 'manual', reasonHash: H('r') });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'N1', approve: true, decisionHash: H('d') });
    expect(await rejected(ids.procurement, 'IssuePurchaseOrder', order('u-wh-1'))).toMatchObject({ rule: 'SOD_VIOLATION', detail: { needId: 'N1' } });
    await ok(ids.procurement, 'IssuePurchaseOrder', order('u-proc-1'));
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { actorId: 'u-sup-1', poId: 'PO-1', accept: true });
    await ok(ids.supplier1, 'ShipPurchaseOrder', { actorId: 'u-sup-1', poId: 'PO-1', shipmentId: 'IB-1', qty: 3 });
    for (const actorId of ['u-proc-1', 'u-sup-1']) expect((await rejected(ids.warehouse, 'ReceiveSupply', receive(actorId))).rule, actorId).toBe('SOD_VIOLATION');
    await ok(ids.warehouse, 'ReceiveSupply', receive('u-wh-1'));          // the warehouse that raised the need may receive it
    expect(pn('N1').status).toBe('Closed – Fulfilled');
  });
});

describe('what Warehouse and Procurement read (WA-08)', () => {
  const HIDDEN = 'NOT_FOUND_OR_OUT_OF_SCOPE';
  it('Warehouse: a request once approved, not while it is submitted', async () => {
    await setup();
    await ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: 'R0', unitId: 'LOC-DS', partId: 'SP-001', requestedQty: 1, priority: 'Routine', reasonCode: 'RC', reasonHash: H('x') });
    await approved('R1', 5);
    expect(await readAs(ids.warehouse, 'req', 'R0')).toBe(HIDDEN);
    expect(await readAs(ids.management, 'req', 'R0')).toMatchObject({ requestId: 'R0' });
    expect(await readAs(ids.warehouse, 'req', 'R1')).toMatchObject({ requestId: 'R1' });
  });

  it('Procurement: only a request behind a purchase need, and only the supplier side of shipments, receipts and discrepancies', async () => {
    await setup(5); await inTransit('R1', 5, 'SH-1'); await approved('R2', 2);
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 4, s: 1, final: true }));
    expect(await readAs(ids.procurement, 'req', 'R1')).toBe(HIDDEN);
    expect(await readAs(ids.procurement, 'req', 'R2')).toMatchObject({ shortfallNeedIds: ['PN-R2'] });
    for (const [type, ...attrs] of [['shp', 'SH-1'], ['dsc', 'DS-1'], ['rcv', 'SH-1', '000001']]) {
      expect(await readAs(ids.procurement, type, ...attrs), type).toBe(HIDDEN);
      expect(typeof await readAs(ids.warehouse, type, ...attrs), type).toBe('object');
    }
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'PN-R2', approve: true, decisionHash: H('d') });
    await ok(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-proc-1', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-R2', qty: 2 }], expectedDate: '2026-12-30' });
    await ok(ids.supplier1, 'RespondToPurchaseOrder', { actorId: 'u-sup-1', poId: 'PO-1', accept: true });
    const list = sids(2);
    await ok(ids.supplier1, 'ShipPurchaseOrder', { actorId: 'u-sup-1', poId: 'PO-1', shipmentId: 'IB-1', qty: 2, sids: list, serialListHash: sidListHash(list) });
    expect(shp('IB-1').serialListHash).toBeTruthy();
    const seen = await readAs(ids.procurement, 'shp', 'IB-1');
    expect(seen).toMatchObject({ shipmentId: 'IB-1' });
    expect(seen).not.toHaveProperty('serialListHash');
    await ok(ids.warehouse, 'ReceiveSupply', { ...wh, shipmentId: 'IB-1', receiptNo: 1, acceptedQty: 1, damagedQty: 0, shortageQty: 1, mismatchQty: 0, final: true, acceptedSids: [list[0]], missingSids: [list[1]], shortDiscrepancyId: 'DI-1' });
    expect(await readAs(ids.procurement, 'rcv', 'IB-1', '000001')).toMatchObject({ accepted: 1 });
    const d = await readAs(ids.procurement, 'dsc', 'DI-1');
    expect(d).toMatchObject({ direction: 'inbound', qty: 1 });
    expect(JSON.stringify(d)).not.toContain(list[1]);
  });
});
