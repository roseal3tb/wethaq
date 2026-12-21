// F-02: CC-R4 GetHistory (raw key history) and CC-R5 QueryRecords (business operations), read-only, on the stub.
// The stub keeps a history database like a peer's and returns it newest first, as Fabric 2.x does.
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
const issue = (poId: string, needs: { needId: string; qty: number }[], part = 'SP-001', supplierId = 'SUP-1') =>
  call(ids.procurement, 'IssuePurchaseOrder', { ...pr, poId, supplierId, partId: part, needs, expectedDate: '2026-12-30' });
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



type Read = (ctx: never, ...a: string[]) => Promise<string>;
const reads = c as unknown as Record<string, Read>;
const history = (id: Identity, type: string, attrs: string[], size = '50', bm = '') =>
  reads.GetHistory(context(stub, id, ++clock), type, JSON.stringify(attrs), size, bm).then(JSON.parse, (e: Error) => e.message);
const records = (id: Identity, ref: string, outcome: string, size = '50', bm = '') =>
  reads.QueryRecords(context(stub, id, ++clock), ref, outcome, size, bm).then(JSON.parse, (e: Error) => e.message);
const put = (k: string, v: unknown) => stub.committed.set(k, Buffer.from(JSON.stringify(v)));
async function submit(id: string, qty: number) {
  return ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: id, unitId: 'LOC-DS', partId: 'SP-001', requestedQty: qty, priority: 'Routine', reasonCode: 'RC', reasonHash: H(id) });
}
async function approve(id: string, qty: number) {
  const t = clock + 1;
  return ok(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: id, approvedQty: qty, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: `PN-${id}` });
}

beforeEach(async () => { stub = new FabricLikeStub(); clock = T0; n = 0; rcvNo = 0; await setup(); });

describe('F-02 CC-R4 GetHistory: raw key history', () => {
  it('every committed version of req~R1, oldest first, with the transaction and its function; Org1 also sees the ref', async () => {
    const s = await submit('R1', 4); const a = await approve('R1', 4);
    const h = await history(ids.auditor, 'req', ['R1']);
    expect(h).toMatchObject({ kind: 'keyHistory', objectType: 'req', attributes: ['R1'], total: 2, bookmark: null });
    expect(h.versions.map((v: { txId: string }) => v.txId)).toEqual([s.txId, a.txId]);
    expect(h.versions.map((v: { fn: string }) => v.fn)).toEqual(['SubmitRequest', 'ApproveRequest']);
    expect(h.versions[0]).toMatchObject({ ref: 'R1', isDelete: false, value: { requestId: 'R1', status: 'Submitted' } });
    expect(h.versions[1].value.status).not.toBe('Submitted');
    expect(h.versions[0].timestamp < h.versions[1].timestamp).toBe(true);
    const unit = await history(ids.requesterDS, 'req', ['R1']);                                 // the unit reads its own request's history
    expect(unit.total).toBe(2); expect(unit.versions[0].ref).toBeUndefined();                    // without other objects' ids
  });

  it('scope: another unit, a supplier and a carrier get NOT_FOUND_OR_OUT_OF_SCOPE, as for a missing object; a need is Operations only', async () => {
    await submit('R1', 4); await approve('R1', 4);
    for (const id of [ids.requesterDC, ids.supplier1, ids.carrier1]) expect(await history(id, 'req', ['R1'])).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
    expect(await history(ids.auditor, 'req', ['NOPE'])).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
    expect(await history(ids.requesterDS, 'pn', ['PN-R1'])).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);
    expect((await history(ids.management, 'pn', ['PN-R1'])).total).toBe(1);
    expect(await history(ids.auditor, 'op', ['x'])).toMatch(/INVALID_INPUT/);                  // only CC-R1's readable types
  });

  it('each historical version is checked on its own: a carrier sees the shipment only from when it was its, and never the serials or declines', async () => {
    const k = key('shp', 'SH-9');
    const v1 = { shipmentId: 'SH-9', direction: 'outbound', requestId: 'R1', to: 'LOC-DS', carrierId: 'CAR-1', serialListHash: H('s'), carrierDeclines: [] };
    const v2 = { ...v1, carrierId: 'CAR-2', carrierDeclines: [{ carrierId: 'CAR-1', reasonHash: H('r') }] };
    stub.history.set(k, [{ txId: 'a'.repeat(64), value: Buffer.from(JSON.stringify(v1)), isDelete: false, seconds: 100 }, { txId: 'b'.repeat(64), value: Buffer.from(JSON.stringify(v2)), isDelete: false, seconds: 200 }]);
    put(k, v2);
    const h = await history(ids.carrier2, 'shp', ['SH-9']);
    expect(h.versions[0]).toMatchObject({ txId: 'a'.repeat(64), withheld: true }); expect(h.versions[0].value).toBeUndefined();
    expect(h.versions[1].value).toMatchObject({ carrierId: 'CAR-2' });
    expect(h.versions[1].value.serialListHash).toBeUndefined(); expect(h.versions[1].value.carrierDeclines).toBeUndefined();
    expect(await history(ids.carrier1, 'shp', ['SH-9'])).toMatch(/NOT_FOUND_OR_OUT_OF_SCOPE/);  // not its shipment today
    expect((await history(ids.auditor, 'shp', ['SH-9'])).versions[0].value.serialListHash).toBe(H('s'));
  });

  it('order does not depend on the iterator: time, then txId on equal times', async () => {
    const k = key('req', 'RX'); const v = { requestId: 'RX', unitId: 'LOC-DS' };
    stub.history.set(k, [['c', 300], ['b', 100], ['a', 100]].map(([t, s]) => ({ txId: String(t).repeat(64), value: Buffer.from(JSON.stringify(v)), isDelete: false, seconds: Number(s) })));
    put(k, v);
    expect((await history(ids.auditor, 'req', ['RX'])).versions.map((x: { txId: string }) => x.txId[0])).toEqual(['a', 'b', 'c']);
  });

  it('pages of 1 walk the whole history; a bookmark that does not match, and bad page sizes, are refused', async () => {
    await submit('R1', 4); await approve('R1', 4);
    await ok(ids.management, 'SettleQuantity', { actorId: 'u-mgmt-1', requestId: 'R1', qty: 1, reasonHash: H('s') }).catch(() => undefined);
    const all = (await history(ids.auditor, 'req', ['R1'])).versions.map((v: { txId: string }) => v.txId);
    const walked: string[] = []; let bm = '';
    for (let i = 0; i < 10; i++) {
      const p = await history(ids.auditor, 'req', ['R1'], '1', bm);
      walked.push(...p.versions.map((v: { txId: string }) => v.txId));
      if (!p.bookmark) break; bm = p.bookmark;
    }
    expect(walked).toEqual(all);
    for (const bad of ['1:' + 'f'.repeat(64), '99:' + all[0], '0:' + all[0], 'x', `1:${all[0]};drop`])
      expect(await history(ids.auditor, 'req', ['R1'], '1', bad), bad).toMatch(/INVALID_INPUT/);
    for (const size of ['0', '101', 'x', '1.5']) expect(await history(ids.auditor, 'req', ['R1'], size), size).toMatch(/INVALID_INPUT/);
  });

  it('accepts 1000 historical versions and explicitly rejects version 1001', async () => {
    const k = key('req', 'R-LIMIT');
    const value = Buffer.from(JSON.stringify({ requestId: 'R-LIMIT', unitId: 'LOC-DS' }));
    const entries = Array.from({ length: 1001 }, (_, i) => ({
      txId: i.toString(16).padStart(64, '0'), value, isDelete: false, seconds: T0 + i
    }));
    stub.committed.set(k, value);
    stub.history.set(k, entries.slice(0, 1000));
    expect(await history(ids.auditor, 'req', ['R-LIMIT'], '100')).toMatchObject({ total: 1000, versions: expect.any(Array), bookmark: expect.any(String) });
    stub.history.set(k, entries);
    expect(await history(ids.auditor, 'req', ['R-LIMIT'], '100')).toMatch(/INVALID_INPUT.*more than 1000 versions/);
  });

  it('is read-only: nothing is written', async () => {
    await submit('R1', 4);
    const before = state();
    await history(ids.auditor, 'req', ['R1']); expect(stub.writeSet()).toEqual([]); stub.commit();
    await records(ids.auditor, 'R1', 'committed'); expect(stub.writeSet()).toEqual([]); stub.commit();
    await records(ids.auditor, 'R1', 'rejected'); expect(stub.writeSet()).toEqual([]); stub.commit();
    expect(state()).toEqual(before);
  });
});

describe('F-02 CC-R5 QueryRecords: business operations', () => {
  it('committed operations of a ref from rec~, with function, actor and time; the unit sees only its own scope\'s operations', async () => {
    const s = await submit('R1', 4); const a = await approve('R1', 4);
    const all = await records(ids.auditor, 'R1', 'committed');
    expect(all).toMatchObject({ kind: 'operations', ref: 'R1', outcome: 'committed', bookmark: null });
    expect(all.items.map((i: { operationId: string }) => i.operationId).sort()).toEqual([s.operationId, a.operationId].sort());
    expect(all.items.find((i: { fn: string }) => i.fn === 'ApproveRequest')).toMatchObject({ actorId: 'u-mgmt-1', outcome: 'Committed', txId: a.txId, txTimestamp: expect.any(String) });
    const unit = await records(ids.requesterDS, 'R1', 'committed');
    expect(unit.items.map((i: { fn: string }) => i.fn)).toEqual(['SubmitRequest']);           // Management's approval is not its scope
    expect((await records(ids.requesterDC, 'R1', 'committed')).items).toEqual([]);
  });

  it('business rejections recorded on the ledger appear with their rule; a refused call (throw) is not a ledger record and never appears', async () => {
    await submit('R1', 4); await approve('R1', 4);
    const t = clock + 1;
    const rej = await call(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: 'R1', approvedQty: 4, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: 'PN-X' });
    expect(rej.outcome).toBe('Rejected');
    await throws(ids.requesterDS, 'ApproveRequest', { actorId: 'u-req-1', requestId: 'R1', approvedQty: 4, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false });
    const r = await records(ids.auditor, 'R1', 'rejected');
    expect(r.items).toEqual([expect.objectContaining({ operationId: rej.operationId, fn: 'ApproveRequest', outcome: 'Rejected', rule: rej.rule, actorId: 'u-mgmt-1', txId: rej.txId })]);
    expect((await records(ids.requesterDS, 'R1', 'rejected')).items).toEqual([]);              // Management's rejection is not the unit's scope
    expect((await records(ids.auditor, 'R2', 'rejected')).items).toEqual([]);
  });

  it('pages: committed by txId, rejected by operationId; every item once; bad arguments refused', async () => {
    await submit('R1', 4); await approve('R1', 4);
    const t = clock + 1;
    for (let i = 0; i < 3; i++) await call(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: 'R1', approvedQty: 4, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: `PN-X${i}` });
    for (const outcome of ['committed', 'rejected']) {
      const full = (await records(ids.auditor, 'R1', outcome)).items.map((i: { operationId: string }) => i.operationId);
      const seen: string[] = []; let bm = '';
      for (let i = 0; i < 10; i++) {
        const p = await records(ids.auditor, 'R1', outcome, '1', bm);
        seen.push(...p.items.map((x: { operationId: string }) => x.operationId));
        if (!p.bookmark) break; bm = p.bookmark;
      }
      expect(seen, outcome).toEqual(full);
      expect(new Set(seen).size).toBe(seen.length);
    }
    expect(await records(ids.auditor, 'R1', 'all')).toMatch(/INVALID_INPUT/);
    expect(await records(ids.auditor, 'R 1', 'committed')).toMatch(/INVALID_INPUT/);
    expect(await records(ids.auditor, 'R1', 'committed', '50', 'a~b')).toMatch(/INVALID_INPUT/);
    expect(await records(ids.auditor, 'R1', 'committed', '500')).toMatch(/INVALID_INPUT/);
  });
});

describe('F-02 bounded peer pages', () => {
  it('empty committed prefix: Fabric may omit metadata; return an empty terminal page', async () => {
    const raw = await stub.getStateByPartialCompositeKeyWithPagination('rec', ['NO-RECORDS'], 1, '');
    expect(raw).not.toHaveProperty('metadata');
    expect(await records(ids.auditor, 'NO-RECORDS', 'committed', '1')).toMatchObject({
      kind: 'operations', items: [], scanned: 0, bookmark: null
    });
  });

  it('empty rejection range on a ledger with no rejections is a normal terminal page', async () => {
    await submit('R1', 1);
    const raw = await stub.getStateByPartialCompositeKeyWithPagination('rej', [], 100, '');
    expect(raw).not.toHaveProperty('metadata');
    expect(await records(ids.auditor, 'R1', 'rejected', '100')).toMatchObject({
      kind: 'operations', items: [], scanned: 0, bookmark: null
    });
  });

  it('a valid same-prefix bookmark beyond the last raw row can return no metadata', async () => {
    await submit('R1', 1);
    const beyond = Buffer.from(key('rec', 'R1', 'z'.repeat(64))).toString('base64url');
    expect(await records(ids.auditor, 'R1', 'committed', '1', beyond)).toMatchObject({
      items: [], scanned: 0, bookmark: null
    });
  });

  it('missing metadata with raw rows is an invariant failure, not silent truncation', async () => {
    await submit('R1', 1);
    const native = stub.getStateByPartialCompositeKeyWithPagination.bind(stub);
    stub.getStateByPartialCompositeKeyWithPagination = async (...args) => {
      const { iterator } = await native(...args);
      return { iterator };
    };
    expect(await records(ids.auditor, 'R1', 'committed', '1')).toMatch(/INVARIANT_VIOLATION/);
  });


  it('continues across an entire sparse page without rescanning it and never exceeds the page size', async () => {
    const opScope = { msp: 'Org1MSP', role: 'management' };
    for (let i = 0; i < 250; i++) {
      const opId = `scan-${String(i).padStart(3, '0')}`;
      put(key('rej', opId), { fn: 'ApproveRequest', rule: 'InvalidState', scope: opScope, refHash: H(i === 249 ? 'MATCH' : 'OTHER'), txId: 'a'.repeat(64) });
    }
    const seeks: string[] = [];
    const native = stub.getStateByPartialCompositeKeyWithPagination.bind(stub);
    stub.getStateByPartialCompositeKeyWithPagination = (...args) => { seeks.push(args[3]); return native(...args); };
    const first = await records(ids.auditor, 'MATCH', 'rejected', '100');
    expect(first).toMatchObject({ items: [], scanned: 100 });
    expect(first.bookmark).toBeTruthy();
    const second = await records(ids.auditor, 'MATCH', 'rejected', '100', first.bookmark);
    expect(second).toMatchObject({ items: [], scanned: 100 });
    const third = await records(ids.auditor, 'MATCH', 'rejected', '100', second.bookmark);
    expect(third).toMatchObject({ scanned: 50, bookmark: null, items: [expect.objectContaining({ operationId: 'scan-249' })] });
    expect(seeks).toEqual(['', key('rej', 'scan-100'), key('rej', 'scan-200')]);
    const forged = Buffer.from(key('rec', 'MATCH', 'a'.repeat(64))).toString('base64url');
    expect(await records(ids.auditor, 'MATCH', 'rejected', '100', forged)).toMatch(/INVALID_INPUT/);
    const own = await records(ids.requesterDS, 'MATCH', 'rejected', '100', second.bookmark);
    expect(own.items).toEqual([]); // cursor from a wider role cannot widen the unit's scope
  });

  it('a committed record bookmark cannot escape the requested ref', async () => {
    await submit('R1', 1); await approve('R1', 1);
    const first = await records(ids.auditor, 'R1', 'committed', '1');
    expect(first.bookmark).toBeTruthy();
    expect(await records(ids.auditor, 'R2', 'committed', '1', first.bookmark)).toMatch(/INVALID_INPUT/);
  });
});
