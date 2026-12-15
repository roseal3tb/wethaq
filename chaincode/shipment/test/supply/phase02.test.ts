// Phase 02 chaincode: Inventory & Fulfilment (P2-02, P2-03). CT-11-1..4, the pending-cancellation rule, CT-12-1,
// CT-X10 as a unit test (the opening balance is the supply here; ReceiveSupply comes in Phase 03), INV-8, INV-9a/b,
// CT-X11 for every rejection, and the shipment's visibility. Runs on the stub without read-your-writes (CT-X15).
// Concurrency (CT-12-2, CT-X2a..d, CT-X10 with a concurrent approval) is run on a real Fabric network.
import { beforeEach, describe, expect, it } from 'vitest';
import { SupplyContract } from '../../dist/supply/contract';
import { sha256 } from '../../dist/supply/canonical';
import { dispatchableQty, sidListHash } from '../../dist/supply/phase02';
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
type Fn = 'SetPolicy' | 'SetConfig' | 'RegisterOpeningStock' | 'SubmitRequest' | 'ApproveRequest' | 'RequestCancellation' | 'DecideCancellation' | 'DispatchShipment' | 'ContinueAllocation';

const T0 = Date.UTC(2026, 11, 15, 9) / 1000;
let clock = T0; let n = 0;
const nextOp = () => `op-${++n}`;
async function call(id: Identity, fn: Fn, body: Record<string, unknown>, opts: { operationId?: string } = {}) {
  clock += 1;
  const out = JSON.parse(await (c[fn] as (ctx: never, e: string) => Promise<string>)(context(stub, id, clock), JSON.stringify({ operationId: opts.operationId ?? nextOp(), actorId: 'u-x', ...body })));
  stub.commit();
  return out;
}
async function throws(id: Identity, fn: Fn, body: Record<string, unknown>) {
  const before = state();
  const err = await (c[fn] as (ctx: never, e: string) => Promise<string>)(context(stub, id, ++clock), JSON.stringify({ operationId: nextOp(), actorId: 'u-x', ...body })).then(() => null, (e: Error) => e);
  expect(stub.writeSet()).toEqual([]);
  stub.commit();
  expect(state()).toEqual(before);
  return err?.message ?? 'no error';
}
async function rejected(id: Identity, fn: Fn, body: Record<string, unknown>) {
  const before = state();
  const out = await call(id, fn, body);
  expect(out.outcome).toBe('Rejected');
  const after = state();
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(k => before.get(k) !== after.get(k));
  expect(changed.map(k => k.split('\u0000')[1]).sort()).toEqual(['op', 'rej']);                 // CT-X11
  return out;
}
const iso = (s: number) => new Date(s * 1000).toISOString();
const month = (s: number) => new Date(s * 1000 + 3 * 3600 * 1000).toISOString().slice(0, 7);
const wh = { actorId: 'u-wh-1' };

async function setup({ quota = 1000, onHand = 25, opening = true, part = 'SP-001', sids }: { quota?: number; onHand?: number; opening?: boolean; part?: string; sids?: string[] } = {}) {
  await call(ids.management, 'SetConfig', { actorId: 'u-mgmt-1', key: 'warehouse_id', value: 'LOC-CW' });
  for (const unit of ['LOC-DS', 'LOC-DC']) await call(ids.management, 'SetPolicy', { actorId: 'u-mgmt-1', unitId: unit, partId: part, authorized: true, monthlyQuota: quota, validFrom: '2026-01-01' });
  if (opening) await call(ids.warehouse, 'RegisterOpeningStock', { ...wh, partId: part, locationId: 'LOC-CW', onHand, ...(sids ? { sids } : {}), sourceHash: H('opening') });
}
async function approved(id: string, qty: number, { part = 'SP-001', who = ids.requesterDS as Identity } = {}) {
  const unitId = who.attrs['wq.unit'];
  await call(who, 'SubmitRequest', { actorId: 'u-req-1', requestId: id, unitId, partId: part, requestedQty: qty, priority: 'Routine', reasonCode: 'RC', reasonHash: H(`r ${id}`) });
  const at = clock + 1;
  const out = await call(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: id, approvedQty: qty, approvedAt: iso(at), quotaMonth: month(at), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: `PN-${id}` });
  expect(out.outcome).toBe('Committed');
  return out;
}
const dispatch = (shipmentId: string, requestId: string, qty: number, extra: Record<string, unknown> = {}) => ({ ...wh, shipmentId, requestId, qty, ...extra });
/** Σ request.reserved over every request equals stock.reserved, and reserved ≤ onHand (INV-5 across objects). */
function balanced(part = 'SP-001') {
  const reqs = [...stub.committed.entries()].filter(([k]) => k.startsWith('\u0000req\u0000')).map(([, v]) => JSON.parse(v.toString())).filter(r => r.partId === part && r.qty);
  const s = stock(part);
  expect(reqs.reduce((a, r) => a + r.qty.reserved, 0)).toBe(s.reserved);
  expect(s.reserved).toBeLessThanOrEqual(s.onHand);
  for (const r of reqs) expect(Object.values(r.qty as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(r.approvedQty);
}

beforeEach(() => { stub = new FabricLikeStub(); clock = T0; n = 0; });

describe('CC-11 DispatchShipment (P2-02)', () => {
  it('refuses more than reserved and changes nothing (CT-11-1)', async () => {
    await setup(); await approved('R1', 25);
    const out = await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 30));
    expect(out.rule).toBe('QtyExceedsReserved');
  });

  it('dispatches part of a reservation: reserved 15, in transit 10, on hand -10, request In Delivery (CT-11-2)', async () => {
    await setup(); await approved('R1', 25);
    const out = await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 10));
    expect(out.outcome).toBe('Committed');
    expect(req('R1')).toMatchObject({ status: 'In Delivery', qty: { reserved: 15, inTransit: 10, unallocated: 0 } });
    expect(stock()).toMatchObject({ onHand: 15, reserved: 15 });
    expect(shp('SH-1')).toMatchObject({ direction: 'outbound', requestId: 'R1', partId: 'SP-001', from: 'LOC-CW', to: 'LOC-DS', shipped: 10, awaiting: 10, accepted: 0, status: 'Created', serialized: false, dispatchedBy: 'u-wh-1' });
    expect(stub.events.at(-1)?.name).toBe('ShipmentDispatched');
    balanced();
  });

  it('accepts two partial dispatches 10 and 15; the first again with the same operationId is a replay (CT-11-4)', async () => {
    await setup(); await approved('R1', 25);
    expect((await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 10), { operationId: 'disp-1' })).outcome).toBe('Committed');
    expect((await call(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 15))).outcome).toBe('Committed');
    const before = state();
    const again = await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 10), { operationId: 'disp-1' });
    expect(again).toMatchObject({ outcome: 'Committed', replay: true });
    expect(state()).toEqual(before);
    expect(req('R1')).toMatchObject({ status: 'In Delivery', qty: { reserved: 0, inTransit: 25 } });
    expect(stock()).toMatchObject({ onHand: 0, reserved: 0 });
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-3', 'R1', 1))).rule).toBe('QtyExceedsReserved');   // nothing reserved left
  });

  it('moves serials into the shipment; a serial already in another shipment is refused (CT-11-3, INV-9b)', async () => {
    const sids = ['a', 'b', 'c'].map(H);
    await setup({ part: 'SP-SER', onHand: 3, sids }); await approved('R1', 3, { part: 'SP-SER' });
    const first = [sids[0], sids[1]];
    await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 2, { sids: first, serialListHash: sidListHash(first) }));
    expect(read(key('ser', 'SP-SER', sids[0]))).toEqual({ custodyType: 'shipment', custodyRef: 'SH-1', status: 'In Transit' });
    expect(shp('SH-1')).toMatchObject({ serialized: true, serialListHash: sidListHash(first) });
    const again = [sids[1]];
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 1, { sids: again, serialListHash: sidListHash(again) }))).rule).toBe('SerialNotInStock');
    const unknown = [H('zzz')];
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 1, { sids: unknown, serialListHash: sidListHash(unknown) }))).rule).toBe('SerialNotInStock');
    const last = [sids[2]];
    expect((await call(ids.warehouse, 'DispatchShipment', dispatch('SH-2', 'R1', 1, { sids: last, serialListHash: sidListHash(last) }))).outcome).toBe('Committed');
    expect(read(key('ser', 'SP-SER', sids[2]))).toMatchObject({ custodyRef: 'SH-2' });
  });

  it('throws on a serial list that does not match the quantity or its hash (§2.11 (1)-(3))', async () => {
    const sids = ['a', 'b'].map(H);
    await setup({ part: 'SP-SER', onHand: 2, sids }); await approved('R1', 2, { part: 'SP-SER' });
    expect(await throws(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 2, { sids: [sids[0]], serialListHash: sidListHash([sids[0]]) }))).toMatch(/^INVALID_INPUT: sids must list exactly qty/);
    expect(await throws(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 2, { sids, serialListHash: H('other') }))).toMatch(/^INVALID_INPUT: serialListHash does not match/);
    expect(await throws(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 2, { sids: [sids[0], sids[0]], serialListHash: H('x') }))).toMatch(/^INVALID_INPUT: sids must not repeat/);
  });

  it('keeps the quantity under a pending cancellation in the warehouse (FR-RQ-06)', async () => {
    await setup(); await approved('R1', 25);
    await call(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 10, reasonHash: H('cx') });
    const out = await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 20));
    expect(out).toMatchObject({ rule: 'QtyExceedsReserved' });
    expect((await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 15))).outcome).toBe('Committed');
    // after the dispatch, only the 10 under decision are left reserved, and approving the cancellation releases them
    await call(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'R1', approve: true, decisionHash: H('ok') });
    expect(req('R1')).toMatchObject({ status: 'In Delivery', qty: { reserved: 0, inTransit: 15, cancelled: 10 } });
    balanced();
  });

  it('lets the reserved quantity leave when a pending cancellation is covered by the waiting quantity (CC-10 takes unallocated first)', async () => {
    await setup({ onHand: 5 }); await approved('R1', 25);                              // reserved 5, waiting 20
    await call(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 20, reasonHash: H('cx') });
    expect(dispatchableQty({ reserved: 5, unallocated: 20 }, 20)).toBe(5);
    expect(dispatchableQty({ reserved: 5, unallocated: 20 }, 22)).toBe(3);
    expect((await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 5))).outcome).toBe('Committed');
    await call(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'R1', approve: true, decisionHash: H('ok') });
    expect(req('R1')).toMatchObject({ qty: { unallocated: 0, reserved: 0, inTransit: 5, cancelled: 20 } });
    balanced();
  });

  it('refuses to move serialized stock without its serials (BR-11 on the ledger: SerialsRequired)', async () => {
    const sids = ['a', 'b'].map(H);
    await setup({ part: 'SP-SER', onHand: 2, sids }); await approved('R1', 2, { part: 'SP-SER' });
    expect(read(key('stock', 'SP-SER', 'LOC-CW'))).toMatchObject({ serialized: true });
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 2))).rule).toBe('SerialsRequired');
    expect(read(key('ser', 'SP-SER', sids[0]))).toMatchObject({ status: 'In Stock' });
  });

  it('records ShipmentExists, out-of-scope requests, and a request not approved yet; only Warehouse may dispatch', async () => {
    await setup(); await approved('R1', 5);
    await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 2));
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 1))).rule).toBe('ShipmentExists');
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-9', 'NOPE', 1))).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    await call(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: 'R2', unitId: 'LOC-DS', partId: 'SP-001', requestedQty: 1, priority: 'Routine', reasonCode: 'RC', reasonHash: H('r2') });
    expect((await rejected(ids.warehouse, 'DispatchShipment', dispatch('SH-9', 'R2', 1))).rule).toBe('InvalidState');
    for (const who of [ids.management, ids.requesterDS, ids.auditor, ids.carrier1]) expect(await throws(who, 'DispatchShipment', dispatch('SH-8', 'R1', 1))).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await throws(ids.warehouse, 'DispatchShipment', dispatch('SH-8', 'R1', 0))).toMatch(/^INVALID_INPUT: qty/);
  });

  it('marks the shipment Assigned when a carrier is given', async () => {
    await setup(); await approved('R1', 5);
    await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 5, { carrierId: 'CAR-1' }));
    expect(shp('SH-1')).toMatchObject({ status: 'Assigned', carrierId: 'CAR-1' });
  });

  it('shows a shipment to Operations and to the receiving unit only (CC-R1)', async () => {
    await setup(); await approved('R1', 5);
    await call(ids.warehouse, 'DispatchShipment', dispatch('SH-1', 'R1', 5));
    const get = (id: Identity) => c.GetObject(context(stub, id), 'shp', JSON.stringify(['SH-1'])).then(JSON.parse, (e: Error) => e.message);
    expect(await get(ids.warehouse)).toMatchObject({ value: { shipmentId: 'SH-1' } });
    expect(await get(ids.requesterDS)).toMatchObject({ value: { shipmentId: 'SH-1' } });
    expect(await get(ids.requesterDC)).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
  });
});

describe('CC-12 ContinueAllocation (P2-03)', () => {
  it('gives the rest in approval order after a capped allocation; nothing left is NothingToAllocate (CT-12-1)', async () => {
    await setup({ opening: false });
    for (let i = 1; i <= 30; i++) await approved(`R${String(i).padStart(2, '0')}`, 1);
    const open = await call(ids.warehouse, 'RegisterOpeningStock', { ...wh, partId: 'SP-001', locationId: 'LOC-CW', onHand: 30, sourceHash: H('o') });
    expect(open.outcome).toBe('Committed');
    const reservedIds = () => [...Array(30).keys()].map(i => `R${String(i + 1).padStart(2, '0')}`).filter(id => req(id).qty.reserved === 1);
    expect(reservedIds()).toEqual([...Array(25).keys()].map(i => `R${String(i + 1).padStart(2, '0')}`));          // first 25 by seq
    const cont = await call(ids.warehouse, 'ContinueAllocation', { ...wh, partId: 'SP-001', locationId: 'LOC-CW' });
    expect(cont.outcome).toBe('Committed');
    expect(stub.events.at(-1)?.name).toBe('AllocationContinued');
    expect(reservedIds()).toHaveLength(30);
    expect(stock()).toMatchObject({ onHand: 30, reserved: 30, shortfall: 0 });
    expect([...stub.committed.keys()].filter(k => k.startsWith('\u0000wait\u0000'))).toEqual([]);
    balanced();
    expect((await rejected(ids.warehouse, 'ContinueAllocation', { ...wh, partId: 'SP-001', locationId: 'LOC-CW' })).rule).toBe('NothingToAllocate');
    expect(await throws(ids.management, 'ContinueAllocation', { ...wh, partId: 'SP-001', locationId: 'LOC-CW' })).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });

  it('keeps FIFO when a new approval arrives between the batches: it waits behind the forty (CT-X10, unit)', async () => {
    await setup({ opening: false });
    const ids40 = [...Array(40).keys()].map(i => `W${String(i + 1).padStart(2, '0')}`);
    for (const id of ids40) await approved(id, 1);
    await call(ids.warehouse, 'RegisterOpeningStock', { ...wh, partId: 'SP-001', locationId: 'LOC-CW', onHand: 40, sourceHash: H('o') });
    expect(ids40.filter(id => req(id).qty.reserved === 1)).toHaveLength(25);
    const late = await approved('LATE', 1);
    expect(late.result).toMatchObject({ reserved: 0, unallocated: 1, allocationPending: true });          // CT-06-6: no jumping the queue
    await call(ids.warehouse, 'ContinueAllocation', { ...wh, partId: 'SP-001', locationId: 'LOC-CW' });
    expect(ids40.every(id => req(id).qty.reserved === 1)).toBe(true);
    expect(req('LATE').qty).toMatchObject({ reserved: 0, unallocated: 1 });
    balanced();
  });
});
