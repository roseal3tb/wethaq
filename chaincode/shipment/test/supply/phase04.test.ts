// Phase 04 chaincode: Delivery & Receipt (P4-01..P4-04). CT-19..21, CT-23, CT-24 outbound, CT-25, SEC-5 and the
// outbound serial cases, on the stub without read-your-writes; every rejection leaves only op and rej (CT-X11).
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
const stock = (part = 'SP-001', loc = 'LOC-CW') => read(key('stock', part, loc));
const shp = (id: string) => read(key('shp', id));
const dsc = (id: string) => read(key('dsc', id));
const pn = (id: string) => read(key('pn', id));
const ser = (part: string, sid: string) => read(key('ser', part, sid));
const waiting = () => [...stub.committed.keys()].filter(k => k.startsWith('\u0000wait\u0000')).map(k => k.split('\u0000').slice(2, -1));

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
async function throws(id: Identity, fn: string, body: Record<string, unknown>) {
  const before = state();
  const err = await (c as unknown as Fns)[fn](context(stub, id, ++clock), JSON.stringify({ operationId: nextOp(), actorId: 'u-x', ...body })).then(() => null, (e: Error) => e);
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
const resolve = (discrepancyId: string, resolution: string, qty: number, extra: Record<string, unknown> = {}) =>
  call(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId, resolution, qty, decisionHash: H('d'), ...extra });
const sum = (q: Record<string, number>) => Object.values(q).reduce((a, b) => a + b, 0);

beforeEach(() => { stub = new FabricLikeStub(); clock = T0; n = 0; rcvNo = 0; });

describe('CC-19..21 carrier (P4-01)', () => {
  it('assigns, re-assigns before acceptance, and refuses after acceptance (CT-19-1)', async () => {
    await setup(); await approved('R1', 5);
    await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId: 'SH-1', requestId: 'R1', qty: 5 });
    expect((await ok(ids.warehouse, 'AssignCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-2' })).result).toMatchObject({ status: 'Assigned', carrierId: 'CAR-2' });
    await ok(ids.warehouse, 'AssignCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-1' });
    await ok(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: true });
    expect(shp('SH-1')).toMatchObject({ status: 'Assigned', carrierId: 'CAR-1', carrierAccepted: true, carrierActor: 'u-car-1' });
    expect((await rejected(ids.warehouse, 'AssignCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-2' })).rule).toBe('InvalidState');
    expect(await throws(ids.requesterDS, 'AssignCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-2' })).toMatch(/^UNAUTHORIZED_IDENTITY/);   // not the warehouse
  });

  it('only the assigned carrier answers; a decline needs a reason and returns the shipment to Created (CT-20-1)', async () => {
    await setup(); await approved('R1', 5);
    await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId: 'SH-1', requestId: 'R1', qty: 5, carrierId: 'CAR-1' });
    expect((await rejected(ids.carrier2, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: true })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await throws(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: false })).toMatch(/^INVALID_INPUT: a declined assignment needs reasonHash/);
    await ok(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: false, reasonHash: H('no truck') });
    const s = shp('SH-1');
    expect(s.status).toBe('Created'); expect(s.carrierId).toBeUndefined();
    expect(s.carrierDeclines).toEqual([{ carrierId: 'CAR-1', reasonHash: H('no truck'), at: expect.any(String) }]);
    expect((await rejected(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: true })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
  });

  it('moves Picked Up -> In Transit -> Delivered in order; Delivered changes no quantity; Issue is a note (CT-21-1, CT-21-2)', async () => {
    await setup(); await approved('R1', 5);
    await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId: 'SH-1', requestId: 'R1', qty: 5, carrierId: 'CAR-1' });
    expect((await rejected(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'PickedUp' })).rule).toBe('InvalidState');   // not accepted yet
    await ok(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: true });
    expect((await rejected(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'Delivered' })).rule).toBe('InvalidTransition');
    await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'PickedUp' });
    expect(await throws(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'Issue' })).toMatch(/^INVALID_INPUT: an Issue needs noteHash/);
    expect((await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'Issue', noteHash: H('flat tyre') })).result).toMatchObject({ status: 'Picked Up', effect: false });
    await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'InTransit' });
    const before = { r: req('R1'), s: stock() };
    await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'Delivered' });
    expect(shp('SH-1')).toMatchObject({ status: 'Delivered', deliveryConfirmedByCarrier: true, awaiting: 5, accepted: 0 });
    expect(req('R1')).toEqual(before.r); expect(stock()).toEqual(before.s);
    expect(shp('SH-1').transport.map((t: { event: string; effect: boolean }) => `${t.event}:${t.effect}`)).toEqual(['PickedUp:true', 'Issue:false', 'InTransit:true', 'Delivered:true']);
    expect((await rejected(ids.carrier2, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'Issue', noteHash: H('x') })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
  });

  it('a carrier reads its own shipment without serials or decline reasons; another carrier reads nothing', async () => {
    const s = sids(2);
    await setup(2, s); await approved('R1', 2);
    await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId: 'SH-1', requestId: 'R1', qty: 2, sids: s, serialListHash: sidListHash(s), carrierId: 'CAR-2' });
    await ok(ids.carrier2 as Identity, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: false, reasonHash: H('busy') });
    await ok(ids.warehouse, 'AssignCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-1' });
    const seen = await readAs(ids.carrier1, 'shp', 'SH-1');
    expect(seen).toMatchObject({ shipmentId: 'SH-1', carrierId: 'CAR-1', status: 'Assigned' });
    expect(seen.serialListHash).toBeUndefined(); expect(seen.carrierDeclines).toBeUndefined();
    expect(await readAs(ids.carrier2, 'shp', 'SH-1')).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
    expect(await readAs(ids.carrier1, 'req', 'R1')).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
  });
});

describe('CC-23 ConfirmReceipt (P4-02)', () => {
  it('only the receiving unit confirms; never the sender or the carrier (CT-23-1, SEC-5, FDP-08)', async () => {
    await setup(); await inTransit('R1', 5, 'SH-1');
    expect((await rejected(ids.receiverDC, 'ConfirmReceipt', receipt('SH-1', { a: 5, final: true }))).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 5, final: true, actorId: 'u-wh-1' }))).rule).toBe('SOD_VIOLATION');
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 5, final: true, actorId: 'u-car-1' }))).rule).toBe('SOD_VIOLATION');
    expect(await throws(ids.carrier1, 'ConfirmReceipt', receipt('SH-1', { a: 5, final: true }))).toMatch(/^UNAUTHORIZED_IDENTITY/);   // Org4 has no grant
    expect(await throws(ids.warehouse, 'ConfirmReceipt', receipt('SH-1', { a: 5, final: true }))).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });

  it('refuses before the carrier left (Assigned, Picked Up) and accepts the In Transit shortcut (CT-23-2, §2.12)', async () => {
    await setup(); await approved('R1', 5);
    await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId: 'SH-1', requestId: 'R1', qty: 5, carrierId: 'CAR-1' });
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 5 }))).rule).toBe('InvalidState');
    await ok(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: true });
    await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'PickedUp' });
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 5 }))).rule).toBe('InvalidState');
    await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'InTransit' });
    const out = await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 5, final: true }));
    expect(out.result).toMatchObject({ shipmentStatus: 'Received', deliveryConfirmedByCarrier: false, requestStatus: 'Closed – Fulfilled' });
    // a late Delivered after the shortcut is a note without effect
    const late = await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'Delivered' });
    expect(late.result).toMatchObject({ status: 'Received', effect: false });
    expect(shp('SH-1').deliveryConfirmedByCarrier).toBe(false);
  });

  it('partial receipts then the rest: request quantities, unit stock and shipment move together (CT-23-3)', async () => {
    await setup(); await inTransit('R1', 10, 'SH-1', { delivered: true });
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 4 }));
    expect(shp('SH-1')).toMatchObject({ status: 'Partially Received', accepted: 4, awaiting: 6 });
    expect(req('R1').qty).toMatchObject({ inTransit: 6, received: 4 });
    expect(stock('SP-001', 'LOC-DS')).toMatchObject({ onHand: 4 });
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 6, final: true }));
    expect(shp('SH-1')).toMatchObject({ status: 'Received', accepted: 10, awaiting: 0 });
    expect(req('R1')).toMatchObject({ status: 'Closed – Fulfilled' });
    expect(req('R1').qty).toMatchObject({ inTransit: 0, received: 10 });
    expect(stock('SP-001', 'LOC-DS')).toMatchObject({ onHand: 10 });
    expect(sum(req('R1').qty)).toBe(10);
  });

  it('rejects more than awaiting, a used receipt number, and a used discrepancy id (CT-23-4..6)', async () => {
    await setup(); await inTransit('R1', 5, 'SH-1');
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 6 }))).rule).toBe('ExcessQty');
    const r = receipt('SH-1', { a: 1 });
    await ok(ids.receiverDS, 'ConfirmReceipt', r);
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', r)).rule).toBe('ReceiptExists');
    const d1 = receipt('SH-1', { d: 1 });
    await ok(ids.receiverDS, 'ConfirmReceipt', d1);
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', { ...receipt('SH-1', { d: 1 }), damagedDiscrepancyId: d1.damagedDiscrepancyId })).rule).toBe('DiscrepancyExists');
    expect(await throws(ids.receiverDS, 'ConfirmReceipt', { ...receipt('SH-1', { s: 1 }), shortDiscrepancyId: undefined })).toMatch(/shortDiscrepancyId is required/);
  });

  it('damaged goes to quarantine and shortage to disputed, each with an outbound discrepancy (CT-23-7)', async () => {
    await setup(); await inTransit('R1', 10, 'SH-1', { delivered: true });
    const out = await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 6, d: 2, s: 2, final: true }));
    expect(out.result.discrepancyIds).toEqual(['DD-1', 'DS-1']);
    expect(req('R1').qty).toMatchObject({ received: 6, disputed: 4, inTransit: 0 });
    expect(req('R1').status).not.toBe('Received');
    expect(stock('SP-001', 'LOC-DS')).toMatchObject({ onHand: 6, quarantined: 2 });
    expect(dsc('DD-1')).toMatchObject({ direction: 'outbound', type: 'Damaged', qty: 2, requestId: 'R1', loc: 'LOC-DS', status: 'Open', raisedBy: 'u-rcv-1' });
    expect(dsc('DS-1')).toMatchObject({ direction: 'outbound', type: 'Shortage', qty: 2 });
    expect(shp('SH-1')).toMatchObject({ status: 'Received', accepted: 6, rejected: 2, shortDeclared: 2 });
    expect(await readAs(ids.receiverDS, 'dsc', 'DD-1')).toMatchObject({ qty: 2 });
    expect(await readAs(ids.receiverDS, 'rcv', 'SH-1', '000001')).toMatchObject({ accepted: 6 });
    expect(await readAs(ids.receiverDC, 'rcv', 'SH-1', '000001')).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
    expect(await readAs(ids.receiverDC, 'dsc', 'DD-1')).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
  });

  it('serials: accepted Received at the unit, damaged Rejected, missing Held on the shipment; others refused (CT-SN outbound, CT-23-10)', async () => {
    const s = sids(4);
    await setup(4, s); await inTransit('R1', 4, 'SH-1', { serials: s });
    expect((await rejected(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 1, as: [H('stranger')] }))).rule).toBe('SerialNotInShipment');
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 2, d: 1, m: 1, as: [s[0], s[1]], ds: [s[2]], ms: [s[3]], ps: [H('unknown')], final: true }));
    expect(ser('SP-001', s[0])).toEqual({ custodyType: 'location', custodyRef: 'LOC-DS', status: 'Received' });
    expect(ser('SP-001', s[2])).toEqual({ custodyType: 'location', custodyRef: 'LOC-DS', status: 'Rejected' });
    expect(ser('SP-001', s[3])).toEqual({ custodyType: 'shipment', custodyRef: 'SH-1', status: 'Held' });
    expect(dsc('DS-2')).toMatchObject({ type: 'SerialMismatch', expectedSids: [s[3]], presentedSids: [H('unknown')] });
  });
});

describe('CC-24 ResolveDiscrepancy outbound (P4-03)', () => {
  async function disputed(dmg = 2, short = 2) {
    await setup(20); await inTransit('R1', 10, 'SH-1', { delivered: true });
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 10 - dmg - short, d: dmg, s: short, final: true }));
  }

  it('Found: disputed -> received, out of quarantine into on hand (CT-24-6)', async () => {
    await disputed();
    await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DD-1', resolution: 'Found', qty: 2, decisionHash: H('d') });
    expect(req('R1').qty).toMatchObject({ received: 8, disputed: 2 });
    expect(stock('SP-001', 'LOC-DS')).toMatchObject({ onHand: 8, quarantined: 0 });
    expect(dsc('DD-1')).toMatchObject({ status: 'Resolved', resolvedQty: 2 });
  });

  it('Settle closes the shortage without releasing the quota; the request closes as Settled (CT-24-2)', async () => {
    await disputed(0, 3);
    const quotaBefore = JSON.stringify([...stub.committed.entries()].filter(([k]) => k.startsWith('\u0000quota\u0000')).map(([, v]) => v.toString()));
    await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Settle', qty: 3, decisionHash: H('d') });
    expect(req('R1').qty).toMatchObject({ received: 7, disputed: 0, settled: 3 });
    expect(req('R1').status).toBe('Closed – Settled');
    expect(JSON.stringify([...stub.committed.entries()].filter(([k]) => k.startsWith('\u0000quota\u0000')).map(([, v]) => v.toString()))).toBe(quotaBefore);
  });

  it('Reissue with stock: back to its original FIFO place and allocated in the same transaction (CT-24-1)', async () => {
    await disputed(0, 2);
    expect(await throws(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Reissue', qty: 2, decisionHash: H('d') })).toMatch(/needId is required/);
    const out = await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Reissue', qty: 2, needId: 'PN-RE-1', decisionHash: H('d') });
    expect(req('R1').qty).toMatchObject({ disputed: 0, reserved: 2, unallocated: 0 });
    expect(out.result.needId).toBeUndefined(); expect(pn('PN-RE-1')).toBeNull();
    expect(stock()).toMatchObject({ reserved: 2, shortfall: 0 });
    expect(waiting()).toEqual([]);
  });

  it('F-03 DBC-33: the manager who resolved by Reissue approves the system need it raised (CT-14-R)', async () => {
    await setup(10); await inTransit('R1', 10, 'SH-1', { delivered: true });
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 8, s: 2, final: true }));
    const out = await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Reissue', qty: 2, needId: 'PN-RE-1', decisionHash: H('d') });
    expect(pn('PN-RE-1')).toMatchObject({ raisedBy: 'system', triggeredBy: 'u-mgmt-2', sourceOperationId: out.operationId });
    await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'PN-RE-1', approve: true, decisionHash: H('ok') });
    expect(pn('PN-RE-1')).toMatchObject({ status: 'Approved', decidedBy: 'u-mgmt-2' });
  });

  it('F-03 review: a different committed ResolveDiscrepancy by the same manager (Found, no need) is not the origin of the Reissue need', async () => {
    await setup(10); await inTransit('R1', 10, 'SH-1', { delivered: true });
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 8, s: 2, final: true }));
    const found = await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Found', qty: 1, decisionHash: H('f') });
    const reissue = await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Reissue', qty: 1, needId: 'PN-RE-1', decisionHash: H('d') });
    expect(read(key('pnorig', reissue.operationId))).toMatchObject({ needId: 'PN-RE-1', requestId: 'R1', fn: 'ResolveDiscrepancy' });
    expect(read(key('pnorig', found.operationId))).toBeNull();                           // Found raised no need
    const good = pn('PN-RE-1');
    stub.committed.set(key('pn', 'PN-RE-1'), Buffer.from(JSON.stringify({ ...good, sourceOperationId: found.operationId })));
    const before = state();
    const out = await call(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'PN-RE-1', approve: true, decisionHash: H('ok') });
    expect(out).toMatchObject({ outcome: 'Rejected', rule: 'INVALID_ATTRIBUTION' });
    expect([...state().keys()].filter(k => before.get(k) !== state().get(k)).map(k => k.split('\u0000')[1]).sort()).toEqual(['op', 'rej']);
    stub.committed.set(key('pn', 'PN-RE-1'), Buffer.from(JSON.stringify(good)));
    expect((await ok(ids.management, 'DecidePurchaseNeed', { ...mg, needId: 'PN-RE-1', approve: true, decisionHash: H('ok') })).outcome).toBe('Committed');
  });

  it('Reissue without stock raises a shortfall need for the rest (CT-24-7, FDP-07)', async () => {
    await setup(10); await inTransit('R1', 10, 'SH-1', { delivered: true });
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 8, s: 2, final: true }));
    const out = await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Reissue', qty: 2, needId: 'PN-RE-1', decisionHash: H('d') });
    expect(out.result.needId).toBe('PN-RE-1');
    expect(req('R1').qty).toMatchObject({ disputed: 0, unallocated: 2 });
    expect(req('R1').shortfallNeedIds).toContain('PN-RE-1');
    expect(pn('PN-RE-1')).toMatchObject({ qty: 2, unordered: 2, source: 'shortfall', requestId: 'R1', status: 'Raised', raisedBy: 'system', triggeredBy: 'u-mgmt-2', sourceOperationId: out.operationId });   // DBC-33
    expect(stock()).toMatchObject({ shortfall: 2 });
    expect(waiting().length).toBe(1);
    expect((await rejected(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Found', qty: 1, decisionHash: H('d') })).rule).toBe('InvalidState');   // resolved
  });

  it('missing serials become Lost on the shipment; quarantined ones WrittenOff (CT-SN outbound)', async () => {
    const s = sids(4);
    await setup(4, s); await inTransit('R1', 4, 'SH-1', { serials: s });
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 2, d: 1, s: 1, as: [s[0], s[1]], ds: [s[2]], ms: [s[3]], final: true }));
    await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DD-1', resolution: 'Settle', qty: 1, sids: [s[2]], decisionHash: H('d'), dispositionHash: H('scrap') });
    await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DS-1', resolution: 'Settle', qty: 1, sids: [s[3]], decisionHash: H('d') });
    expect(ser('SP-001', s[2])).toEqual({ custodyType: 'location', custodyRef: 'LOC-DS', status: 'WrittenOff' });
    expect(ser('SP-001', s[3])).toEqual({ custodyType: 'shipment', custodyRef: 'SH-1', status: 'Lost' });
  });

  it('refuses inbound-only resolutions, the raiser as resolver, and more than open (SoD both directions)', async () => {
    await disputed();
    expect((await rejected(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DD-1', resolution: 'Replace', qty: 1, decisionHash: H('d') })).rule).toBe('ResolutionNotAllowed');
    expect((await rejected(ids.management, 'ResolveDiscrepancy', { actorId: 'u-rcv-1', discrepancyId: 'DD-1', resolution: 'Found', qty: 1, decisionHash: H('d') })).rule).toBe('SOD_VIOLATION');
    expect((await resolve('DD-1', 'Found', 3)).outcome).toBe('Rejected');
    await ok(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'DD-1', resolution: 'Found', qty: 1, decisionHash: H('d') });
    expect(dsc('DD-1')).toMatchObject({ status: 'Partially Resolved', resolvedQty: 1 });
  });
});

describe('CC-25 SettleQuantity (P4-04)', () => {
  it('rejects settlement overlapping a full pending cancellation and allows it after rejection (DBC-28, KB-1)', async () => {
    await setup(0); await approved('R1', 5);
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 5, reasonHash: H('cancel') });
    expect((await rejected(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 1, reasonHash: H('r') })).rule).toBe('PendingCancellation');
    expect(req('R1')).toMatchObject({ pendingAction: 'CancellationRequested', qty: { unallocated: 5, settled: 0 } });
    expect(stock()).toMatchObject({ shortfall: 5 });
    expect(waiting()).toHaveLength(1);
    await ok(ids.management, 'DecideCancellation', { ...mg, requestId: 'R1', approve: false, decisionHash: H('reject') });
    await ok(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 5, reasonHash: H('r') });
    expect(req('R1').pendingAction).toBeUndefined();
    expect(req('R1').qty).toMatchObject({ unallocated: 0, settled: 5, cancelled: 0 });
    expect(stock()).toMatchObject({ shortfall: 0 });
    expect(waiting()).toEqual([]);
  });
  it('allows only non-overlapping settlement and preserves approval of a pending cancellation (DBC-27/28)', async () => {
    await setup(2); await approved('R1', 5);
    expect(req('R1').qty).toMatchObject({ reserved: 2, unallocated: 3 });
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 3, reasonHash: H('cancel') });
    expect((await rejected(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 3, reasonHash: H('r') })).rule).toBe('PendingCancellation');
    await ok(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 2, reasonHash: H('r') });
    expect(req('R1')).toMatchObject({ pendingAction: 'CancellationRequested', qty: { unallocated: 1, reserved: 2, settled: 2 } });
    expect(stock()).toMatchObject({ shortfall: 1, reserved: 2 });
    await ok(ids.management, 'DecideCancellation', { ...mg, requestId: 'R1', approve: true, decisionHash: H('approve') });
    expect(req('R1').pendingAction).toBeUndefined();
    expect(req('R1').qty).toMatchObject({ unallocated: 0, reserved: 0, settled: 2, cancelled: 3 });
    expect(stock()).toMatchObject({ shortfall: 0, reserved: 0 });
    expect(waiting()).toEqual([]);
  });
  it('allows settling all unallocated units when reserved units cover the cancellation (DBC-27/28)', async () => {
    await setup(2); await approved('R1', 5);
    await ok(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 2, reasonHash: H('cancel') });
    await ok(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 3, reasonHash: H('r') });
    expect(req('R1')).toMatchObject({ pendingAction: 'CancellationRequested', qty: { unallocated: 0, reserved: 2, settled: 3 } });
    await ok(ids.management, 'DecideCancellation', { ...mg, requestId: 'R1', approve: true, decisionHash: H('approve') });
    expect(req('R1').pendingAction).toBeUndefined();
    expect(req('R1').qty).toMatchObject({ unallocated: 0, reserved: 0, settled: 3, cancelled: 2 });
    expect(waiting()).toEqual([]);
  });
  it('settles part of the unallocated, refuses more, and drops the wait key at 0 (CT-25-1..3)', async () => {
    await setup(0); await approved('R1', 5);
    expect(waiting().length).toBe(1);
    expect((await rejected(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 6, reasonHash: H('r') })).rule).toBe('QtyExceedsUnallocated');
    expect((await rejected(ids.management, 'SettleQuantity', { actorId: 'u-req-1', requestId: 'R1', qty: 1, reasonHash: H('r') })).rule).toBe('SOD_VIOLATION');
    await ok(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 2, reasonHash: H('r') });
    expect(req('R1').qty).toMatchObject({ unallocated: 3, settled: 2 });
    expect(stock()).toMatchObject({ shortfall: 3 });
    await ok(ids.management, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 3, reasonHash: H('r') });
    expect(req('R1').qty).toMatchObject({ unallocated: 0, settled: 5 });
    expect(stock()).toMatchObject({ shortfall: 0 });
    expect(waiting()).toEqual([]);
    expect(await throws(ids.warehouse, 'SettleQuantity', { ...mg, requestId: 'R1', qty: 1, reasonHash: H('r') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });
});

describe('CC-29 ReleaseCarrier (WA-14)', () => {
  const release = (carrierId = 'CAR-1', actorId = wh.actorId) => call(ids.warehouse, 'ReleaseCarrier', { actorId, shipmentId: 'SH-1', carrierId, reasonHash: H('never came') });
  async function acceptedBy1(serials?: string[]) {
    await setup(serials?.length ?? 20, serials); await approved('R1', serials?.length ?? 5);
    await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId: 'SH-1', requestId: 'R1', qty: serials?.length ?? 5, ...(serials ? { sids: serials, serialListHash: sidListHash(serials) } : {}), carrierId: 'CAR-1' });
    await ok(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: true });
  }

  it('a carrier that accepted and never came is released, another one delivers, and quantities never move', async () => {
    await acceptedBy1();
    await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'Issue', noteHash: H('truck broke') });
    const before = { r: req('R1'), s: stock() };
    expect((await release()).result).toMatchObject({ status: 'Created', released: 'CAR-1' });
    expect(req('R1')).toEqual(before.r); expect(stock()).toEqual(before.s);
    const s = shp('SH-1');
    for (const k of ['carrierId', 'carrierAccepted', 'carrierActor', 'transport']) expect(s[k]).toBeUndefined();
    expect(s.carrierReleases).toEqual([{ carrierId: 'CAR-1', carrierActor: 'u-car-1', reasonHash: H('never came'), by: 'u-wh-1', at: expect.any(String), transport: [expect.objectContaining({ event: 'Issue', noteHash: H('truck broke') })] }]);
    expect((await rejected(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'PickedUp' })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');   // it turns up late
    await ok(ids.warehouse, 'AssignCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-2' });
    const two = { actorId: 'u-car-2', shipmentId: 'SH-1' };
    await ok(ids.carrier2, 'RespondToAssignment', { ...two, accept: true });
    expect((await rejected(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'PickedUp' })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    for (const event of ['PickedUp', 'InTransit', 'Delivered']) await ok(ids.carrier2, 'RecordTransport', { ...two, event });
    const seen = await readAs(ids.carrier2, 'shp', 'SH-1');
    expect(seen.carrierReleases).toBeUndefined(); expect(seen.transport).toHaveLength(3);                           // nothing of the first carrier
    expect(await readAs(ids.carrier1, 'shp', 'SH-1')).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
    await ok(ids.receiverDS, 'ConfirmReceipt', receipt('SH-1', { a: 5 }));
    expect(req('R1').status).toBe('Closed – Fulfilled');
  });

  it('the same carrier may be assigned again and must accept again; serials stay on the shipment', async () => {
    const serials = sids(2); await acceptedBy1(serials);
    expect((await release()).outcome).toBe('Committed');
    for (const x of serials) expect(ser('SP-001', x)).toMatchObject({ custodyType: 'shipment', custodyRef: 'SH-1', status: 'In Transit' });
    await ok(ids.warehouse, 'AssignCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-1' });
    expect((await rejected(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event: 'PickedUp' })).rule).toBe('InvalidState');
  });

  it('refused before acceptance, for another carrier than the one read, and once the goods were collected', async () => {
    await setup(); await approved('R1', 5);
    await ok(ids.warehouse, 'DispatchShipment', { ...wh, shipmentId: 'SH-1', requestId: 'R1', qty: 5, carrierId: 'CAR-1' });
    expect((await release()).rule).toBe('InvalidState');
    await ok(ids.carrier1, 'RespondToAssignment', { ...dl, shipmentId: 'SH-1', accept: true });
    expect((await rejected(ids.warehouse, 'ReleaseCarrier', { ...wh, shipmentId: 'SH-1', carrierId: 'CAR-2', reasonHash: H('x') })).rule).toBe('CarrierChanged');
    for (const event of ['PickedUp', 'InTransit', 'Delivered']) {
      await ok(ids.carrier1, 'RecordTransport', { ...dl, shipmentId: 'SH-1', event });
      expect((await release()).rule).toBe('InvalidState');
    }
  });

  it('only the Warehouse releases, and not the account that accepted for the carrier', async () => {
    await acceptedBy1();
    for (const id of [ids.management, ids.procurement, ids.carrier1, ids.receiverDS]) expect(await throws(id, 'ReleaseCarrier', { actorId: 'u-z', shipmentId: 'SH-1', carrierId: 'CAR-1', reasonHash: H('x') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect((await release('CAR-1', dl.actorId)).rule).toBe('SOD_VIOLATION');
    expect(shp('SH-1').carrierId).toBe('CAR-1');
  });
});
