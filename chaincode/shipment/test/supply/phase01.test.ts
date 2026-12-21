// Phase 01 chaincode: Request & Approval (P1-02..P1-09). CT-01..10, CT-X5 (Phase 01 rows), CT-X7, CT-X8 (sequential
// part; the concurrent part needs Fabric), CT-X11, CT-X13 and the FIFO unit tests (CT-12-1, CT-X10 as a unit).
// Runs the compiled code on a stub without read-your-writes (CT-X15). MVCC races (CT-06-1, CT-X8 concurrent,
// CT-07-2) are run on a real Fabric network, not here.
import { beforeEach, describe, expect, it } from 'vitest';
import { SupplyContract } from '../../dist/supply/contract';
import { sha256 } from '../../dist/supply/canonical';
import { deriveRequestStatus, zeroQuantities } from '../../dist/supply/model';
import { FabricLikeStub, context, ids, type Identity } from './fabricStub';

let stub: FabricLikeStub;
const c = new SupplyContract();
const H = (s: string) => sha256(s);
const key = (type: string, ...attrs: string[]) => `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`;
const state = () => new Map([...stub.committed].map(([k, v]) => [k, v.toString()]));
const read = (k: string) => { const v = stub.committed.get(k); return v ? JSON.parse(v.toString()) : null; };
const req = (id: string) => read(key('req', id));
const stock = (part = 'SP-001', loc = 'LOC-CW') => read(key('stock', part, loc));
type Fn = 'SetPolicy' | 'SetConfig' | 'RegisterOpeningStock' | 'SubmitRequest' | 'ApproveRequest' | 'RejectRequest' | 'CancelRequest' | 'RequestCancellation' | 'DecideCancellation';

const T0 = Date.UTC(2026, 11, 15, 9) / 1000;      // 2026-12-15 12:00 Riyadh
let clock = T0;
let n = 0;
const nextOp = () => `op-${++n}`;

/** Calls a write and commits it (a thrown error commits nothing). Returns the parsed result. */
async function call(id: Identity, fn: Fn, body: Record<string, unknown>, opts: { timeS?: number; operationId?: string } = {}) {
  clock = opts.timeS ?? clock + 1;
  const ctx = context(stub, id, clock);
  const out = JSON.parse(await (c[fn] as (ctx: never, e: string) => Promise<string>)(ctx, JSON.stringify({ operationId: opts.operationId ?? nextOp(), actorId: 'u-x', ...body })));
  stub.commit();
  return out;
}
async function throws(id: Identity, fn: Fn, body: Record<string, unknown>) {
  const ctx = context(stub, id, ++clock);
  const before = state();
  const err = await (c[fn] as (ctx: never, e: string) => Promise<string>)(ctx, JSON.stringify({ operationId: nextOp(), actorId: 'u-x', ...body })).then(() => null, (e: Error) => e);
  expect(stub.writeSet()).toEqual([]);
  stub.commit();
  expect(state()).toEqual(before);
  return err?.message ?? 'no error';
}
/** A business rejection must change only op~ and rej~ (CT-X11). */
async function rejected(id: Identity, fn: Fn, body: Record<string, unknown>, opts: { timeS?: number } = {}) {
  const before = state();
  const out = await call(id, fn, body, opts);
  expect(out.outcome).toBe('Rejected');
  const after = state();
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(k => before.get(k) !== after.get(k));
  expect(changed.map(k => k.split('\u0000')[1]).sort()).toEqual(['op', 'rej']);
  expect(stub.events.at(-1)?.name).toBe('OperationRejected');
  return out;
}

const mgmt = (actorId = 'u-mgmt-1') => ({ actorId });
const iso = (s: number) => new Date(s * 1000).toISOString();
const month = (s: number) => new Date(s * 1000 + 3 * 3600 * 1000).toISOString().slice(0, 7);

async function setup({ quota = 50, onHand = 10, opening = true }: { quota?: number; onHand?: number; opening?: boolean } = {}) {
  await call(ids.management, 'SetConfig', { ...mgmt(), key: 'warehouse_id', value: 'LOC-CW' });
  for (const unit of ['LOC-DS', 'LOC-DC']) await call(ids.management, 'SetPolicy', { ...mgmt(), unitId: unit, partId: 'SP-001', authorized: true, monthlyQuota: quota, validFrom: '2026-01-01' });
  if (opening) await call(ids.warehouse, 'RegisterOpeningStock', { actorId: 'u-wh-1', partId: 'SP-001', locationId: 'LOC-CW', onHand, sourceHash: H('opening') });
}
async function submit(id: string, qty: number, who: Identity = ids.requesterDS, actorId = 'u-req-1') {
  const unitId = (who.attrs as Record<string, string>)['wq.unit'];
  return call(who, 'SubmitRequest', { actorId, requestId: id, unitId, partId: 'SP-001', requestedQty: qty, priority: 'Routine', reasonCode: 'RC-MAINT', reasonHash: H(`reason ${id}`) });
}
function approveBody(id: string, qty: number, extra: Record<string, unknown> = {}, atS = clock + 1) {
  return { ...mgmt(), requestId: id, approvedQty: qty, approvedAt: iso(atS), quotaMonth: month(atS), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: `PN-${id}`, ...extra };
}
const approve = (id: string, qty: number, extra: Record<string, unknown> = {}) => call(ids.management, 'ApproveRequest', approveBody(id, qty, extra, clock + 1));

beforeEach(() => { stub = new FabricLikeStub(); clock = T0; n = 0; });

describe('CC-01 SetPolicy, CC-02 SetConfig (P1-02)', () => {
  it('lets only Management set a policy; a negative quota or validTo before validFrom is thrown (CT-01-1, CT-01-3)', async () => {
    const body = { ...mgmt(), unitId: 'LOC-DS', partId: 'SP-001', authorized: true, monthlyQuota: 10, validFrom: '2026-01-01' };
    expect(await throws(ids.warehouse, 'SetPolicy', body)).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await throws(ids.requesterDS, 'SetPolicy', body)).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await throws(ids.management, 'SetPolicy', { ...body, monthlyQuota: -1 })).toMatch(/^INVALID_INPUT: monthlyQuota/);
    expect(await throws(ids.management, 'SetPolicy', { ...body, validFrom: '2026-02-30' })).toMatch(/^INVALID_INPUT: validFrom/);
    expect(await throws(ids.management, 'SetPolicy', { ...body, validTo: '2025-12-31' })).toMatch(/^INVALID_INPUT: validTo/);
    expect((await call(ids.management, 'SetPolicy', body)).outcome).toBe('Committed');
    expect(read(key('policy', 'LOC-DS', 'SP-001'))).toMatchObject({ authorized: true, monthlyQuota: 10, setBy: 'u-mgmt-1' });
  });

  it('does not change quota already approved when the quota is lowered (CT-01-2)', async () => {
    await setup();
    await submit('R1', 30); await approve('R1', 30);
    await call(ids.management, 'SetPolicy', { ...mgmt(), unitId: 'LOC-DS', partId: 'SP-001', authorized: true, monthlyQuota: 5, validFrom: '2026-01-01' });
    expect(read(key('quota', 'LOC-DS', 'SP-001', month(clock)))).toEqual({ approved: 30, released: 0 });
  });

  it('accepts only known config keys and values in range (CT-02-1, CT-02-2)', async () => {
    expect(await throws(ids.management, 'SetConfig', { ...mgmt(), key: 'debug', value: 1 })).toMatch(/^INVALID_INPUT: key/);
    expect(await throws(ids.management, 'SetConfig', { ...mgmt(), key: 'max_allocations_per_tx', value: 0 })).toMatch(/^INVALID_INPUT: value is out of range/);
    expect(await throws(ids.management, 'SetConfig', { ...mgmt(), key: 'warehouse_id', value: 7 })).toMatch(/^INVALID_INPUT/);
    expect(await throws(ids.warehouse, 'SetConfig', { ...mgmt(), key: 'warehouse_id', value: 'LOC-CW' })).toMatch(/^UNAUTHORIZED_IDENTITY/);
    await call(ids.management, 'SetConfig', { ...mgmt(), key: 'max_allocations_per_tx', value: 25 });
    expect(read(key('cfg', 'max_allocations_per_tx'))).toEqual({ value: 25, setBy: 'u-mgmt-1' });
  });
});

describe('CC-03 RegisterOpeningStock (P1-03)', () => {
  const body = (extra: Record<string, unknown> = {}) => ({ actorId: 'u-wh-1', partId: 'SP-SER', locationId: 'LOC-CW', onHand: 2, sids: [H('a'), H('b')], sourceHash: H('src'), ...extra });

  it('registers once per part and location, with one In Stock serial per unit (CT-03-1)', async () => {
    expect((await call(ids.warehouse, 'RegisterOpeningStock', body())).outcome).toBe('Committed');
    expect(stock('SP-SER')).toMatchObject({ onHand: 2, reserved: 0, quarantined: 0, shortfall: 0, onOrder: 0 });
    expect(read(key('ser', 'SP-SER', H('a')))).toEqual({ custodyType: 'location', custodyRef: 'LOC-CW', status: 'In Stock' });
    expect((await rejected(ids.warehouse, 'RegisterOpeningStock', body({ sids: [H('c'), H('d')] }))).rule).toBe('StockAlreadyInitialized');
  });

  it('throws when the serial count differs from onHand or a serial repeats; records SerialExists for a known serial (CT-03-2)', async () => {
    expect(await throws(ids.warehouse, 'RegisterOpeningStock', body({ onHand: 3 }))).toMatch(/^INVALID_INPUT: sids must list exactly onHand/);
    expect(await throws(ids.warehouse, 'RegisterOpeningStock', body({ sids: [H('a'), H('a')] }))).toMatch(/^INVALID_INPUT: sids must not repeat/);
    expect(await throws(ids.warehouse, 'RegisterOpeningStock', body({ sids: ['12345'] , onHand: 1}))).toMatch(/^INVALID_INPUT: sids\[0\]/);
    expect(await throws(ids.management, 'RegisterOpeningStock', body())).toMatch(/^UNAUTHORIZED_IDENTITY/);
    await call(ids.warehouse, 'RegisterOpeningStock', body());
    expect((await rejected(ids.warehouse, 'RegisterOpeningStock', body({ locationId: 'LOC-DS', sids: [H('b'), H('z')] }))).rule).toBe('SerialExists');
  });

  it('gives an opening balance to requests that were approved before it, in approval order', async () => {
    await setup({ opening: false });
    await submit('R1', 4); await approve('R1', 4);
    await submit('R2', 6); await approve('R2', 6);
    expect(req('R1')).toMatchObject({ status: 'Awaiting Procurement', qty: { unallocated: 4 } });
    const out = await call(ids.warehouse, 'RegisterOpeningStock', { actorId: 'u-wh-1', partId: 'SP-001', locationId: 'LOC-CW', onHand: 7, sourceHash: H('o') });
    expect(out.result.allocations).toEqual([{ requestId: 'R1', qty: 4 }, { requestId: 'R2', qty: 3 }]);
    expect(req('R1')).toMatchObject({ status: 'Reserved', qty: { reserved: 4, unallocated: 0 } });
    expect(req('R2')).toMatchObject({ status: 'Partially Reserved', qty: { reserved: 3, unallocated: 3 } });
    expect(stock()).toMatchObject({ onHand: 7, reserved: 7, shortfall: 3 });
    expect(read(key('wait', 'SP-001', 'LOC-CW', '000000000001', 'R1'))).toBeNull();
    expect(read(key('wait', 'SP-001', 'LOC-CW', '000000000002', 'R2'))).toEqual({});
  });
});

describe('CC-05 SubmitRequest (P1-05)', () => {
  it('records a request for an authorized part of the caller\'s own unit', async () => {
    await setup();
    const out = await submit('R1', 5);
    expect(out).toMatchObject({ outcome: 'Committed', result: { requestId: 'R1', status: 'Submitted', warehouseId: 'LOC-CW' } });
    expect(req('R1')).toMatchObject({ unitId: 'LOC-DS', partId: 'SP-001', warehouseId: 'LOC-CW', requestedQty: 5, status: 'Submitted', submittedBy: 'u-req-1' });
    expect(req('R1').reason).toBeUndefined();                               // only the hash is on the ledger
  });

  it('records ItemNotAuthorized, PolicyExpired, RequestExists and an out-of-scope unit; the request does not exist (CT-05-1..3)', async () => {
    await setup();
    await call(ids.management, 'SetPolicy', { ...mgmt(), unitId: 'LOC-DS', partId: 'SP-002', authorized: false, monthlyQuota: 5, validFrom: '2026-01-01' });
    await call(ids.management, 'SetPolicy', { ...mgmt(), unitId: 'LOC-DS', partId: 'SP-003', authorized: true, monthlyQuota: 5, validFrom: '2026-01-01', validTo: '2026-11-30' });
    const base = { actorId: 'u-req-1', unitId: 'LOC-DS', requestedQty: 1, priority: 'Urgent', reasonCode: 'RC-1', reasonHash: H('r') };
    expect((await rejected(ids.requesterDS, 'SubmitRequest', { ...base, requestId: 'R9', partId: 'SP-002' })).rule).toBe('ItemNotAuthorized');
    expect((await rejected(ids.requesterDS, 'SubmitRequest', { ...base, requestId: 'R9', partId: 'SP-404' })).rule).toBe('ItemNotAuthorized');
    expect((await rejected(ids.requesterDS, 'SubmitRequest', { ...base, requestId: 'R9', partId: 'SP-003' })).rule).toBe('PolicyExpired');
    expect((await rejected(ids.requesterDC, 'SubmitRequest', { ...base, requestId: 'R9', partId: 'SP-001' })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(req('R9')).toBeNull();
    await submit('R1', 1);
    expect((await rejected(ids.requesterDS, 'SubmitRequest', { ...base, requestId: 'R1', partId: 'SP-001' })).rule).toBe('RequestExists');
  });

  it('throws for Management, a zero quantity or an unknown priority', async () => {
    await setup();
    const body = { actorId: 'u-req-1', requestId: 'R1', unitId: 'LOC-DS', partId: 'SP-001', requestedQty: 1, priority: 'Routine', reasonCode: 'RC-1', reasonHash: H('r') };
    expect(await throws(ids.management, 'SubmitRequest', body)).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await throws(ids.requesterDS, 'SubmitRequest', { ...body, requestedQty: 0 })).toMatch(/^INVALID_INPUT: requestedQty/);
    expect(await throws(ids.requesterDS, 'SubmitRequest', { ...body, priority: 'Now' })).toMatch(/^INVALID_INPUT: priority/);
  });

  it('records WarehouseNotConfigured before warehouse_id is set', async () => {
    await call(ids.management, 'SetPolicy', { ...mgmt(), unitId: 'LOC-DS', partId: 'SP-001', authorized: true, monthlyQuota: 5, validFrom: '2026-01-01' });
    expect((await rejected(ids.requesterDS, 'SubmitRequest', { actorId: 'u', requestId: 'R1', unitId: 'LOC-DS', partId: 'SP-001', requestedQty: 1, priority: 'Routine', reasonCode: 'RC', reasonHash: H('r') })).rule).toBe('WarehouseNotConfigured');
  });
});

describe('CC-06 ApproveRequest (P1-07)', () => {
  it('reserves what is available and records the rest as a shortfall with a purchase need (FR-IN-03)', async () => {
    await setup({ onHand: 6 });
    await submit('R1', 10);
    const out = await approve('R1', 10);
    expect(out.result).toMatchObject({ status: 'Partially Reserved', reserved: 6, unallocated: 4, approvalSeq: 1, needId: 'PN-R1', allocationPending: false });
    expect(req('R1')).toMatchObject({ approvedQty: 10, decidedBy: 'u-mgmt-1', quotaMonth: '2026-12', approvalSeq: 1, qty: { ...zeroQuantities(), reserved: 6, unallocated: 4 } });
    expect(stock()).toMatchObject({ onHand: 6, reserved: 6, shortfall: 4 });
    expect(read(key('pn', 'PN-R1'))).toMatchObject({ qty: 4, unordered: 4, onOrder: 0, delivered: 0, closed: 0, source: 'shortfall', requestId: 'R1', status: 'Raised', raisedBy: 'system', triggeredBy: 'u-mgmt-1', sourceOperationId: out.operationId });   // DBC-33
    expect(read(key('wait', 'SP-001', 'LOC-CW', '000000000001', 'R1'))).toEqual({});
    expect(read(key('quota', 'LOC-DS', 'SP-001', '2026-12'))).toEqual({ approved: 10, released: 0 });
    expect(read(key('appseq', 'SP-001', 'LOC-CW'))).toEqual({ next: 2 });
  });

  it('reserves everything when stock suffices: Reserved, no wait key, no need', async () => {
    await setup({ onHand: 10 });
    await submit('R1', 4);
    expect((await approve('R1', 4)).result).toMatchObject({ status: 'Reserved', reserved: 4, unallocated: 0 });
    expect(read(key('pn', 'PN-R1'))).toBeNull();
    expect([...stub.committed.keys()].some(k => k.startsWith('\u0000wait'))).toBe(false);
  });

  it('records QuotaExceeded with the remaining quantity (CT-06-2) and SOD_VIOLATION for the requester\'s own account (CT-06-3)', async () => {
    await setup({ quota: 50, onHand: 100 });
    await submit('R1', 45); await approve('R1', 45);
    await submit('R2', 10);
    const out = await rejected(ids.management, 'ApproveRequest', approveBody('R2', 10));
    expect(out).toMatchObject({ rule: 'QuotaExceeded', detail: { remaining: 5, monthlyQuota: 50 } });
    expect((await rejected(ids.management, 'ApproveRequest', { ...approveBody('R2', 5), actorId: 'u-req-1' })).rule).toBe('SOD_VIOLATION');
    expect((await approve('R2', 5, { reductionReasonHash: H('quota') })).outcome).toBe('Committed');
  });

  it('counts the quota of a retry after midnight at month end in the original month (CT-06-4, CT-X7)', async () => {
    await setup({ quota: 10 });
    await submit('R1', 10);
    const at = Date.UTC(2026, 11, 31, 20, 59, 0) / 1000;    // 23:59 Riyadh, 31 Dec
    const body = approveBody('R1', 10, {}, at);
    const out = await call(ids.management, 'ApproveRequest', body, { timeS: at + 120 });   // committed at 00:01 on 1 Jan
    expect(out.outcome).toBe('Committed');
    expect(req('R1').quotaMonth).toBe('2026-12');
    expect(read(key('quota', 'LOC-DS', 'SP-001', '2026-12'))).toEqual({ approved: 10, released: 0 });
    expect(read(key('quota', 'LOC-DS', 'SP-001', '2027-01'))).toBeNull();
  });

  it('records StaleOperation for approvedAt outside the skew (CT-06-5) and throws for a quotaMonth that is not its month', async () => {
    await setup();
    await submit('R1', 1);
    expect((await rejected(ids.management, 'ApproveRequest', approveBody('R1', 1, {}, clock - 1000), { timeS: clock + 1 })).rule).toBe('StaleOperation');
    expect(await throws(ids.management, 'ApproveRequest', { ...approveBody('R1', 1), quotaMonth: '2026-11' })).toMatch(/^INVALID_INPUT: quotaMonth/);
  });

  it('does not reserve for a new approval while an older one waits (CT-06-6, FDP-12; the AllocationPending case is in the FIFO tests)', async () => {
    await setup({ onHand: 5 });
    await submit('R1', 8); await approve('R1', 8);            // reserves 5, waits for 3
    await submit('R2', 2, ids.requesterDC, 'u-req-2');
    const out = await approve('R2', 2);
    expect(out.result).toMatchObject({ reserved: 0, unallocated: 2, approvalSeq: 2 });
    expect(stock()).toMatchObject({ reserved: 5, shortfall: 5 });
  });

  it('throws for a required repeat warning without acknowledgement and reason (CT-06-7), a reduced quantity without a reason, or more than requested', async () => {
    await setup();
    await submit('R1', 5);
    expect(await throws(ids.management, 'ApproveRequest', approveBody('R1', 5, { repeatWarningRequired: true }))).toMatch(/^INVALID_INPUT: a required repeat warning/);
    expect(await throws(ids.management, 'ApproveRequest', approveBody('R1', 5, { repeatWarningRequired: true, repeatWarningAcknowledged: true }))).toMatch(/^INVALID_INPUT: a required repeat warning/);
    expect(await throws(ids.management, 'ApproveRequest', approveBody('R1', 4))).toMatch(/^INVALID_INPUT: a reduced approval/);
    expect(await throws(ids.management, 'ApproveRequest', approveBody('R1', 6))).toMatch(/^INVALID_INPUT: approvedQty must be 1..5/);
    const ok = await approve('R1', 5, { repeatWarningRequired: true, repeatWarningAcknowledged: true, repeatWarningReasonHash: H('again') });
    expect(ok.outcome).toBe('Committed');
    expect(req('R1').repeatWarning).toEqual({ required: true, acknowledged: true, reasonHash: H('again') });
  });

  it('records InvalidState for a decided request, NOT_FOUND_OR_OUT_OF_SCOPE for a missing one; Warehouse and Admin-less identities cannot approve', async () => {
    await setup();
    await submit('R1', 1); await approve('R1', 1);
    expect((await rejected(ids.management, 'ApproveRequest', approveBody('R1', 1))).rule).toBe('InvalidState');
    expect((await rejected(ids.management, 'ApproveRequest', approveBody('R404', 1))).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await throws(ids.warehouse, 'ApproveRequest', approveBody('R1', 1))).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await throws(ids.auditor, 'ApproveRequest', approveBody('R1', 1))).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await throws(ids.requesterDS, 'ApproveRequest', approveBody('R1', 1))).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });

  it('applies approvals one after another like Fabric would after a retry: one Reserved 10, the other waits for 10 (CT-06-1, sequential part)', async () => {
    await setup({ onHand: 10 });
    await submit('R1', 10); await submit('R2', 10, ids.requesterDC, 'u-req-2');
    await approve('R1', 10); await approve('R2', 10);
    expect(req('R1').status).toBe('Reserved');
    expect(req('R2')).toMatchObject({ status: 'Awaiting Procurement', qty: { unallocated: 10 } });
    expect(stock().reserved).toBe(10);
  });

  it('keeps the quota at 50 when the second of two approvals would pass it (CT-X8, sequential part)', async () => {
    await setup({ quota: 50, onHand: 100 });
    await submit('R0', 40); await approve('R0', 40);
    await submit('R1', 10); await submit('R2', 10);
    await approve('R1', 10);
    expect((await rejected(ids.management, 'ApproveRequest', approveBody('R2', 10))).rule).toBe('QuotaExceeded');
    expect(read(key('quota', 'LOC-DS', 'SP-001', '2026-12'))).toEqual({ approved: 50, released: 0 });
  });
});

describe('CC-07 RejectRequest, CC-08 CancelRequest (P1-08)', () => {
  it('rejects a submitted request with a reason; a rejection without reason is thrown (CT-07-1)', async () => {
    await setup();
    await submit('R1', 1);
    expect(await throws(ids.management, 'RejectRequest', { ...mgmt(), requestId: 'R1' })).toMatch(/^INVALID_INPUT: decisionHash is required/);
    expect((await rejected(ids.management, 'RejectRequest', { actorId: 'u-req-1', requestId: 'R1', decisionHash: H('no') })).rule).toBe('SOD_VIOLATION');
    await call(ids.management, 'RejectRequest', { ...mgmt(), requestId: 'R1', decisionHash: H('no') });
    expect(req('R1')).toMatchObject({ status: 'Rejected', decidedBy: 'u-mgmt-1', decisionHash: H('no') });
    expect((await rejected(ids.management, 'ApproveRequest', approveBody('R1', 1))).rule).toBe('InvalidState');
    expect(stock()).toMatchObject({ reserved: 0, shortfall: 0 });
  });

  it('lets the unit cancel before approval only (CT-08-1), and gives another unit NOT_FOUND_OR_OUT_OF_SCOPE (CT-08-2)', async () => {
    await setup();
    await submit('R1', 1); await submit('R2', 1);
    expect((await rejected(ids.requesterDC, 'CancelRequest', { actorId: 'u-req-2', requestId: 'R1', reasonHash: H('c') })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    await call(ids.requesterDS, 'CancelRequest', { actorId: 'u-req-1', requestId: 'R1', reasonHash: H('c') });
    expect(req('R1')).toMatchObject({ status: 'Cancelled', cancelledBy: 'u-req-1' });
    await approve('R2', 1);
    expect((await rejected(ids.requesterDS, 'CancelRequest', { actorId: 'u-req-1', requestId: 'R2', reasonHash: H('c') })).rule).toBe('InvalidState');
    expect(await throws(ids.management, 'CancelRequest', { actorId: 'u', requestId: 'R2', reasonHash: H('c') })).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });
});

describe('CC-09 RequestCancellation, CC-10 DecideCancellation (P1-09)', () => {
  const ask = (id: string, qty: number, who: Identity = ids.requesterDS) => call(who, 'RequestCancellation', { actorId: 'u-req-1', requestId: id, qty, reasonHash: H('no longer needed') });
  const decide = (id: string, approve: boolean, actorId = 'u-mgmt-2') => call(ids.management, 'DecideCancellation', { actorId, requestId: id, approve, decisionHash: H('decision') });

  it('marks a pending cancellation without changing the status; a second request or more than cancellable is rejected (CT-09-2)', async () => {
    await setup({ onHand: 3 });
    await submit('R1', 5); await approve('R1', 5);
    expect((await rejected(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 6, reasonHash: H('x') })).rule).toBe('QtyExceedsCancellable');
    await ask('R1', 2);
    expect(req('R1')).toMatchObject({ status: 'Partially Reserved', pendingAction: 'CancellationRequested', cancelRequest: { qty: 2, actorId: 'u-req-1' } });
    expect((await rejected(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 1, reasonHash: H('x') })).rule).toBe('PendingCancellation');
    expect((await rejected(ids.requesterDC, 'RequestCancellation', { actorId: 'u-req-2', requestId: 'R1', qty: 1, reasonHash: H('x') })).rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
  });

  it('rejects a cancellation of a request that is not approved', async () => {
    await setup();
    await submit('R1', 5);
    expect((await rejected(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 1, reasonHash: H('x') })).rule).toBe('InvalidState');
  });

  it('releases the quota in the month of the approval, whatever month the decision is in (CT-10-1)', async () => {
    await setup({ quota: 50, onHand: 100 });
    await submit('R1', 30);
    const jan = Date.UTC(2027, 0, 10, 9) / 1000;
    await call(ids.management, 'ApproveRequest', approveBody('R1', 30, {}, jan), { timeS: jan });
    await call(ids.requesterDS, 'RequestCancellation', { actorId: 'u-req-1', requestId: 'R1', qty: 10, reasonHash: H('x') }, { timeS: Date.UTC(2027, 1, 3, 9) / 1000 });
    await call(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'R1', approve: true, decisionHash: H('d') }, { timeS: Date.UTC(2027, 1, 4, 9) / 1000 });
    expect(read(key('quota', 'LOC-DS', 'SP-001', '2027-01'))).toEqual({ approved: 30, released: 10 });
    expect(read(key('quota', 'LOC-DS', 'SP-001', '2027-02'))).toBeNull();
    expect(req('R1')).toMatchObject({ status: 'Reserved', qty: { reserved: 20, cancelled: 10 } });
    expect(req('R1').pendingAction).toBeUndefined();
    expect(stock()).toMatchObject({ onHand: 100, reserved: 20 });
  });

  it('gives freed reserved stock to the oldest waiter in the same transaction (CT-10-2)', async () => {
    await setup({ onHand: 5 });
    await submit('R1', 5); await approve('R1', 5);                    // reserved 5
    await submit('R2', 4, ids.requesterDC, 'u-req-2'); await approve('R2', 4);   // waits for 4
    await ask('R1', 5);
    const out = await decide('R1', true);
    expect(out.result.allocations).toEqual([{ requestId: 'R2', qty: 4 }]);
    expect(req('R1')).toMatchObject({ status: 'Cancelled', qty: { cancelled: 5, reserved: 0 } });
    expect(req('R2')).toMatchObject({ status: 'Reserved', qty: { reserved: 4, unallocated: 0 } });
    expect(stock()).toMatchObject({ onHand: 5, reserved: 4, shortfall: 0 });
    expect(read(key('wait', 'SP-001', 'LOC-CW', '000000000002', 'R2'))).toBeNull();
  });

  it('takes the cancelled quantity from unallocated first, so an older waiter gets what A held (CT-10-5)', async () => {
    await setup({ onHand: 0, opening: false });
    await submit('B', 5, ids.requesterDC, 'u-req-2'); await approve('B', 5);        // seq 1: waits for 5
    await call(ids.warehouse, 'RegisterOpeningStock', { actorId: 'u-wh-1', partId: 'SP-001', locationId: 'LOC-CW', onHand: 5, sourceHash: H('o') });
    expect(req('B').qty.reserved).toBe(5);
    await submit('A', 10); await approve('A', 10);                                // seq 2: nothing free, waits for 10
    // give A 5 reserved: B cancels its 5, which go to A (the only waiter)
    await ask('B', 5, ids.requesterDC);
    await call(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'B', approve: true, decisionHash: H('d') });
    expect(req('A')).toMatchObject({ status: 'Partially Reserved', qty: { reserved: 5, unallocated: 5 } });
    // now B2 (seq 3) waits behind A; A cancels all 10: 5 from unallocated, 5 from reserved -> B2 gets the 5
    await submit('B2', 5, ids.requesterDC, 'u-req-2'); await approve('B2', 5);
    await ask('A', 10);
    const out = await decide('A', true);
    expect(out.result.allocations).toEqual([{ requestId: 'B2', qty: 5 }]);
    expect(req('A')).toMatchObject({ status: 'Cancelled', qty: { cancelled: 10, reserved: 0, unallocated: 0 } });
    expect(req('B2').status).toBe('Reserved');
    expect(stock()).toMatchObject({ onHand: 5, reserved: 5, shortfall: 0 });
    expect([...stub.committed.keys()].filter(k => k.startsWith('\u0000wait'))).toEqual([]);
  });

  it('records QtyExceedsCancellable when the cancellable quantity fell after the request (CT-10-3 frame) and SOD_VIOLATION for the requester or submitter', async () => {
    await setup({ onHand: 10 });
    await submit('R1', 5); await approve('R1', 5);
    await ask('R1', 5);
    // dispatch (CC-11) arrives in Phase 02; here the reservation shrinks by a stored change, as a dispatch would make it
    const r = req('R1'); r.qty.reserved = 3; r.qty.inTransit = 2; r.status = deriveRequestStatus(r.qty, 5);
    stub.committed.set(key('req', 'R1'), Buffer.from(JSON.stringify(r)));
    expect((await rejected(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'R1', approve: true, decisionHash: H('d') })).rule).toBe('QtyExceedsCancellable');
    expect((await rejected(ids.management, 'DecideCancellation', { actorId: 'u-req-1', requestId: 'R1', approve: false, decisionHash: H('d') })).rule).toBe('SOD_VIOLATION');
    expect((await rejected(ids.management, 'DecideCancellation', { actorId: 'u-req-1', requestId: 'R1', approve: true, decisionHash: H('d') })).rule).toBe('SOD_VIOLATION');
  });

  it('closes a partly received request as Closed – Partially Fulfilled and releases 20 (CT-10-4 frame)', async () => {
    await setup({ onHand: 100, quota: 100 });
    await submit('R1', 100); await approve('R1', 100);
    await ask('R1', 20);
    const r = req('R1'); r.qty = { ...zeroQuantities(), reserved: 20, received: 80 }; r.status = deriveRequestStatus(r.qty, 100);
    stub.committed.set(key('req', 'R1'), Buffer.from(JSON.stringify(r)));
    stub.committed.set(key('stock', 'SP-001', 'LOC-CW'), Buffer.from(JSON.stringify({ onHand: 20, reserved: 20, quarantined: 0, shortfall: 0, onOrder: 0, opening: { qty: 100, txId: 'x' } })));
    await decide('R1', true);
    expect(req('R1')).toMatchObject({ status: 'Closed – Partially Fulfilled', qty: { cancelled: 20, received: 80, reserved: 0 } });
    expect(read(key('quota', 'LOC-DS', 'SP-001', '2026-12'))).toEqual({ approved: 100, released: 20 });
  });

  it('keeps everything when Management declines the cancellation, and records the decision', async () => {
    await setup({ onHand: 10 });
    await submit('R1', 5); await approve('R1', 5);
    await ask('R1', 2);
    await decide('R1', false);
    expect(req('R1')).toMatchObject({ status: 'Reserved', qty: { reserved: 5, cancelled: 0 }, cancellations: [{ qty: 2, approved: false, decidedBy: 'u-mgmt-2' }] });
    expect(req('R1').pendingAction).toBeUndefined();
    expect((await rejected(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: 'R1', approve: true, decisionHash: H('d') })).rule).toBe('InvalidState');
  });
});

describe('FIFO allocation (P1-06; CT-12-1 and CT-X10 as units)', () => {
  it('allocates in approval order and stops at max_allocations_per_tx with allocationPending (CT-X10 unit)', async () => {
    await setup({ onHand: 0, opening: false, quota: 1000 });
    await call(ids.management, 'SetConfig', { ...mgmt(), key: 'max_allocations_per_tx', value: 3 });
    for (let k = 1; k <= 5; k++) { await submit(`R${k}`, 2); await approve(`R${k}`, 2); }
    const out = await call(ids.warehouse, 'RegisterOpeningStock', { actorId: 'u-wh-1', partId: 'SP-001', locationId: 'LOC-CW', onHand: 9, sourceHash: H('o') });
    expect(out.result.allocations.map((a: { requestId: string }) => a.requestId)).toEqual(['R1', 'R2', 'R3']);
    expect(out.result.allocationPending).toBe(true);
    expect(stock()).toMatchObject({ onHand: 9, reserved: 6, shortfall: 4 });
    // a new approval while R4 and R5 wait does not jump the queue
    await submit('R6', 1); const r6 = await approve('R6', 1);
    expect(r6.result).toMatchObject({ reserved: 0, allocationPending: true, approvalSeq: 6 });
  });

  it('orders wait keys by a fixed-width sequence, so seq 10 comes after seq 9', async () => {
    await setup({ onHand: 0, opening: false, quota: 1000 });
    for (let k = 1; k <= 10; k++) { await submit(`R${k}`, 1); await approve(`R${k}`, 1); }
    const out = await call(ids.warehouse, 'RegisterOpeningStock', { actorId: 'u-wh-1', partId: 'SP-001', locationId: 'LOC-CW', onHand: 10, sourceHash: H('o') });
    expect(out.result.allocations.map((a: { requestId: string }) => a.requestId)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10']);
  });
});

describe('deriveRequestStatus and invariants (P1-04; CT-X13)', () => {
  it('derives each status of §2.10', () => {
    const q = (o: Record<string, number>) => ({ ...zeroQuantities(), ...o });
    expect(deriveRequestStatus(q({ received: 10 }), 10)).toBe('Closed – Fulfilled');
    expect(deriveRequestStatus(q({ cancelled: 10 }), 10)).toBe('Cancelled');
    expect(deriveRequestStatus(q({ settled: 2, received: 8 }), 10)).toBe('Closed – Settled');
    expect(deriveRequestStatus(q({ cancelled: 2, received: 8 }), 10)).toBe('Closed – Partially Fulfilled');
    expect(deriveRequestStatus(q({ received: 2, reserved: 8 }), 10)).toBe('Partially Received');
    expect(deriveRequestStatus(q({ inTransit: 2, reserved: 8 }), 10)).toBe('In Delivery');
    expect(deriveRequestStatus(q({ reserved: 2, unallocated: 8 }), 10)).toBe('Partially Reserved');
    expect(deriveRequestStatus(q({ reserved: 10 }), 10)).toBe('Reserved');
    expect(deriveRequestStatus(q({ unallocated: 10 }), 10)).toBe('Awaiting Procurement');
  });

  it('property test: a seeded random sequence of Phase 01 operations keeps INV-1, 2, 5, 10, PN-INV-1 and stored status = derived status (CT-X13)', async () => {
    let seed = 20261215;
    const rnd = (m: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % m; };
    await setup({ onHand: 0, opening: false, quota: 100000 });
    const units: [Identity, string][] = [[ids.requesterDS, 'u-req-1'], [ids.requesterDC, 'u-req-2']];
    let opened = false;
    for (let step = 0; step < 150; step++) {
      const ids_ = [...stub.committed.keys()].filter(k => k.startsWith('\u0000req')).map(k => JSON.parse(stub.committed.get(k)!.toString()));
      const choice = rnd(6);
      if (choice === 0 || ids_.length === 0) { const [who, actor] = units[rnd(2)]; await submit(`P${step}`, 1 + rnd(9), who, actor); }
      else {
        const r = ids_[rnd(ids_.length)];
        const who = r.unitId === 'LOC-DS' ? ids.requesterDS : ids.requesterDC;
        if (choice === 1) await approve(r.requestId, r.requestedQty);
        else if (choice === 2) await call(ids.management, 'RejectRequest', { ...mgmt(), requestId: r.requestId, decisionHash: H('n') });
        else if (choice === 3) await call(who, 'RequestCancellation', { actorId: r.submittedBy, requestId: r.requestId, qty: 1 + rnd(4), reasonHash: H('c') });
        else if (choice === 4) await call(ids.management, 'DecideCancellation', { actorId: 'u-mgmt-2', requestId: r.requestId, approve: rnd(2) === 0, decisionHash: H('d') });
        else if (!opened) { opened = true; await call(ids.warehouse, 'RegisterOpeningStock', { actorId: 'u-wh-1', partId: 'SP-001', locationId: 'LOC-CW', onHand: 40, sourceHash: H('o') }); }
        else await call(who, 'CancelRequest', { actorId: r.submittedBy, requestId: r.requestId, reasonHash: H('c') });
      }
      // global checks the chaincode cannot make cheaply in one transaction: INV-5 sums and the shortfall
      const reqs = [...stub.committed.keys()].filter(k => k.startsWith('\u0000req')).map(k => JSON.parse(stub.committed.get(k)!.toString()));
      const s = stock() ?? { onHand: 0, reserved: 0, shortfall: 0 };
      const sum = (f: (q: Record<string, number>) => number) => reqs.filter(r => r.qty).reduce((a, r) => a + f(r.qty), 0);
      expect(sum(q => q.reserved)).toBe(s.reserved);
      expect(sum(q => q.unallocated)).toBe(s.shortfall);
      expect(s.reserved).toBeLessThanOrEqual(s.onHand);
      for (const r of reqs.filter(x => x.qty)) expect(r.status).toBe(deriveRequestStatus(r.qty, r.approvedQty));
    }
    expect(stub.events.filter(e => e.name === 'RequestApproved').length).toBeGreaterThan(5);
  });
});

describe('CC-R1 GetObject (visibility)', () => {
  it('shows a request to Operations and its own unit; another unit gets the same answer as for a missing one', async () => {
    await setup();
    await submit('R1', 1);
    const get = (id: Identity, type: string, attrs: string[]) => c.GetObject(context(stub, id), type, JSON.stringify(attrs)).then(JSON.parse, (e: Error) => e.message);
    expect((await get(ids.management, 'req', ['R1'])).value.requestId).toBe('R1');
    expect((await get(ids.requesterDS, 'req', ['R1'])).value.status).toBe('Submitted');
    expect(await get(ids.requesterDC, 'req', ['R1'])).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.requesterDC, 'req', ['R404'])).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.requesterDS, 'policy', ['LOC-DS', 'SP-001'])).toMatchObject({ value: { monthlyQuota: 50 } });
    expect(await get(ids.requesterDS, 'policy', ['LOC-DC', 'SP-001'])).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.requesterDS, 'stock', ['SP-001', 'LOC-CW'])).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.warehouse, 'stock', ['SP-001', 'LOC-CW'])).toMatchObject({ value: { onHand: 10 } });
    expect(await get(ids.warehouse, 'op', ['x'])).toMatch(/^INVALID_INPUT/);
  });
});
