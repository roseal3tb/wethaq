// F-03 (DBC-33 and the CC-15 actor check, FDP-08), on the stub without read-your-writes. The numbered cases are the
// 14 of the approved plan; every rejection goes through `rejected` (only op~ and rej~ change, CT-X11) and every
// throw through `throws` (nothing written).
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


const put = (k: string, v: unknown) => stub.committed.set(k, Buffer.from(JSON.stringify(v)));
const raise = (needId: string, source: 'manual' | 'forecast', actorId = 'u-wh-1') =>
  call(ids.warehouse, 'RaisePurchaseNeed', { actorId, needId, partId: 'SP-001', qty: 3, source, reasonHash: H(needId),
    ...(source === 'forecast' ? { alertId: `AL-${needId}`, forecastRunId: 'FR-1', forecastHash: H('f') } : {}) });
const decide = (needId: string, actorId: string, approve = true) =>
  call(ids.management, 'DecidePurchaseNeed', { actorId, needId, approve, decisionHash: H('ok') });
const issueAs = (actorId: string, poId: string, needs: { needId: string; qty: number }[]) =>
  call(ids.procurement, 'IssuePurchaseOrder', { actorId, poId, supplierId: 'SUP-1', partId: 'SP-001', needs, expectedDate: '2026-12-30' });
/** A legacy shortfall need as CC-06 wrote it before DBC-33: raisedBy is the manager who approved the request. */
function legacyNeed(needId: string, status: 'Raised' | 'Approved', raisedBy = 'u-mgmt-1', decidedBy?: string) {
  put(key('pn', needId), { needId, partId: 'SP-001', loc: 'LOC-CW', qty: 2, unordered: 2, onOrder: 0, delivered: 0, closed: 0,
    source: 'shortfall', requestId: 'R-OLD', status, raisedBy, ...(decidedBy ? { decidedBy } : {}) });
  const s = stock() ?? { onHand: 0, reserved: 0, quarantined: 0, shortfall: 0, onOrder: 0 }; put(key('stock', 'SP-001', 'LOC-CW'), { ...s, shortfall: s.shortfall + 2 });
}
async function approveShortfall(id: string, qty: number, manager = 'u-mgmt-1') {
  await ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: id, unitId: 'LOC-DS', partId: 'SP-001', requestedQty: qty, priority: 'Routine', reasonCode: 'RC', reasonHash: H(id) });
  const t = clock + 1;
  return ok(ids.management, 'ApproveRequest', { actorId: manager, requestId: id, approvedQty: qty, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: `PN-${id}` });
}

beforeEach(async () => { stub = new FabricLikeStub(); clock = T0; n = 0; rcvNo = 0; await setup(); });

describe('F-03 DBC-33: automatic shortfall needs', () => {
  it('1. the manager who approved the request approves its system need by direct invocation; attribution is the chaincode\'s', async () => {
    const approved = await approveShortfall('R1', 4);
    expect(pn('PN-R1')).toMatchObject({ source: 'shortfall', status: 'Raised', raisedBy: 'system', triggeredBy: 'u-mgmt-1', sourceOperationId: approved.operationId });
    const out = await decide('PN-R1', 'u-mgmt-1');
    expect(out.outcome).toBe('Committed');
    expect(pn('PN-R1')).toMatchObject({ status: 'Approved', decidedBy: 'u-mgmt-1', raisedBy: 'system', triggeredBy: 'u-mgmt-1', sourceOperationId: approved.operationId });
  });

  it('6. a system need without triggeredBy or without sourceOperationId is a recorded INVALID_ATTRIBUTION; the need stays Raised', async () => {
    await approveShortfall('R1', 4);
    const good = pn('PN-R1');
    for (const drop of ['triggeredBy', 'sourceOperationId']) {
      const { [drop]: _gone, ...broken } = good;
      put(key('pn', 'PN-R1'), broken);
      expect((await rejected(ids.management, 'DecidePurchaseNeed', { actorId: 'u-mgmt-1', needId: 'PN-R1', approve: true, decisionHash: H('ok') })).rule).toBe('INVALID_ATTRIBUTION');
      expect(pn('PN-R1').status).toBe('Raised');
    }
  });

  it('7. sourceOperationId that is missing, rejected, of another kind, by another actor, or a system attribution on a manual need: INVALID_ATTRIBUTION', async () => {
    const approved = await approveShortfall('R1', 4);
    const good = pn('PN-R1');
    const rej = await call(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-proc-1', poId: 'PO-X', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'NONE', qty: 1 }], expectedDate: '2026-12-30' });
    expect(rej.outcome).toBe('Rejected');
    const other = await ok(ids.management, 'SetConfig', { actorId: 'u-mgmt-1', key: 'max_clock_skew_s', value: 300 });
    const cases: Record<string, unknown>[] = [
      { ...good, sourceOperationId: 'op-does-not-exist' },
      { ...good, sourceOperationId: rej.operationId },                       // a rejected operation
      { ...good, sourceOperationId: other.operationId },                     // committed, but not ApproveRequest/ResolveDiscrepancy
      { ...good, triggeredBy: 'u-mgmt-2' },                                  // the source operation was by u-mgmt-1
      { ...good, source: 'manual' }                                          // system attribution only on shortfall needs
    ];
    for (const rec of cases) {
      put(key('pn', 'PN-R1'), rec);
      expect((await rejected(ids.management, 'DecidePurchaseNeed', { actorId: 'u-mgmt-1', needId: 'PN-R1', approve: true, decisionHash: H('ok') })).rule).toBe('INVALID_ATTRIBUTION');
    }
    put(key('pn', 'PN-R1'), good);
    expect((await decide('PN-R1', 'u-mgmt-1')).outcome).toBe('Committed');
    expect(approved.outcome).toBe('Committed');
  });

  it('review: the source operation must be the one that created this exact need (pnorig~ keyed by the operation)', async () => {
    const r1 = await approveShortfall('R1', 2);
    const r2 = await approveShortfall('R2', 3);                                               // same actor, another committed ApproveRequest
    expect(read(key('pnorig', r1.operationId))).toEqual({ needId: 'PN-R1', requestId: 'R1', fn: 'ApproveRequest', txId: r1.txId });
    await ok(ids.warehouse, 'RegisterOpeningStock', { ...wh, partId: 'SP-002', locationId: 'LOC-CW', onHand: 5, sourceHash: H('o2') });
    await ok(ids.management, 'SetPolicy', { actorId: 'u-mgmt-1', unitId: 'LOC-DS', partId: 'SP-002', authorized: true, monthlyQuota: 1000, validFrom: '2026-01-01' });
    await ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: 'R3', unitId: 'LOC-DS', partId: 'SP-002', requestedQty: 2, priority: 'Routine', reasonCode: 'RC', reasonHash: H('R3') });
    const t = clock + 1;
    const r3 = await ok(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: 'R3', approvedQty: 2, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: 'PN-R3' });
    expect(r3.result.unallocated).toBe(0); expect(read(key('pnorig', r3.operationId))).toBeNull();   // committed, created no need
    const good = pn('PN-R1');
    const reqR1 = req('R1');
    const decideR1 = () => rejected(ids.management, 'DecidePurchaseNeed', { actorId: 'u-mgmt-1', needId: 'PN-R1', approve: true, decisionHash: H('ok') });
    const cases: [string, () => void][] = [
      ['a different committed ApproveRequest by the same actor', () => put(key('pn', 'PN-R1'), { ...good, sourceOperationId: r2.operationId })],
      ['a committed source operation that created no shortage need', () => put(key('pn', 'PN-R1'), { ...good, sourceOperationId: r3.operationId })],
      ['the need names another request', () => put(key('pn', 'PN-R1'), { ...good, requestId: 'R2' })],
      ['the request does not list the need', () => put(key('req', 'R1'), { ...reqR1, shortfallNeedIds: [] })],
      ['the origin record names another transaction', () => put(key('pnorig', r1.operationId), { needId: 'PN-R1', requestId: 'R1', fn: 'ApproveRequest', txId: r2.txId })],
      ['the origin record names another need', () => put(key('pnorig', r1.operationId), { needId: 'PN-R2', requestId: 'R1', fn: 'ApproveRequest', txId: r1.txId })],
      ['triggeredBy is the reserved system actor', () => put(key('pn', 'PN-R1'), { ...good, triggeredBy: 'System' })],
      ['sourceOperationId is malformed', () => put(key('pn', 'PN-R1'), { ...good, sourceOperationId: 'op 1!' })]
    ];
    const origin = read(key('pnorig', r1.operationId));
    for (const [label, apply] of cases) {
      apply();
      expect((await decideR1()).rule, label).toBe('INVALID_ATTRIBUTION');
      put(key('pn', 'PN-R1'), good); put(key('req', 'R1'), reqR1); put(key('pnorig', r1.operationId), origin);   // restore
    }
    expect((await decide('PN-R1', 'u-mgmt-1')).outcome).toBe('Committed');
    expect((await decide('PN-R2', 'u-mgmt-1')).outcome).toBe('Committed');                     // R2's own need is fine
  });

  it('8. no caller can send raisedBy or triggeredBy (CC-06, CC-13, CC-24): INVALID_INPUT, nothing written', async () => {
    await ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: 'R1', unitId: 'LOC-DS', partId: 'SP-001', requestedQty: 2, priority: 'Routine', reasonCode: 'RC', reasonHash: H('R1') });
    const t = clock + 1;
    for (const extra of [{ raisedBy: 'system' }, { triggeredBy: 'u-mgmt-9' }, { sourceOperationId: 'op-1' }])
      expect(await throws(ids.management, 'ApproveRequest', { actorId: 'u-mgmt-1', requestId: 'R1', approvedQty: 2, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: 'PN-R1', ...extra })).toMatch(/INVALID_INPUT/);
    for (const extra of [{ raisedBy: 'system' }, { triggeredBy: 'u-mgmt-9' }])
      expect(await throws(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 1, source: 'manual', reasonHash: H('r'), ...extra })).toMatch(/INVALID_INPUT/);
    expect(await throws(ids.warehouse, 'RaisePurchaseNeed', { ...wh, needId: 'N1', partId: 'SP-001', qty: 1, source: 'shortfall', reasonHash: H('r') })).toMatch(/INVALID_INPUT/);   // CT-14-Y
    for (const extra of [{ raisedBy: 'system' }, { triggeredBy: 'u-mgmt-9' }])
      expect(await throws(ids.management, 'ResolveDiscrepancy', { ...mg, discrepancyId: 'D-1', resolution: 'Reissue', qty: 1, needId: 'PN-X', decisionHash: H('d'), ...extra })).toMatch(/INVALID_INPUT/);
  });

  it('9. manual and forecast needs keep actor ≠ raisedBy: the raiser cannot approve (SOD_VIOLATION), another manager can', async () => {
    // the raiser is warehouse; a person holding both roles is modelled by the same actorId under the management identity
    await ok(ids.warehouse, 'RaisePurchaseNeed', { actorId: 'u-dual', needId: 'NM', partId: 'SP-001', qty: 3, source: 'manual', reasonHash: H('m') });
    await ok(ids.warehouse, 'RaisePurchaseNeed', { actorId: 'u-dual', needId: 'NF', partId: 'SP-001', qty: 3, source: 'forecast', alertId: 'AL-1', forecastRunId: 'FR-1', forecastHash: H('f'), reasonHash: H('f') });
    for (const needId of ['NM', 'NF']) {
      expect((await rejected(ids.management, 'DecidePurchaseNeed', { actorId: 'u-dual', needId, approve: true, decisionHash: H('ok') })).rule).toBe('SOD_VIOLATION');
      expect((await decide(needId, 'u-mgmt-1')).outcome).toBe('Committed');
    }
    expect(pn('NM')).toMatchObject({ raisedBy: 'u-dual', decidedBy: 'u-mgmt-1' });
    expect(pn('NM').triggeredBy).toBeUndefined();
  });

  it('10. a legacy shortfall need (raisedBy = a person) keeps the old rule: that person cannot approve it, another manager can', async () => {
    legacyNeed('PN-OLD', 'Raised');
    expect((await rejected(ids.management, 'DecidePurchaseNeed', { actorId: 'u-mgmt-1', needId: 'PN-OLD', approve: true, decisionHash: H('ok') })).rule).toBe('SOD_VIOLATION');
    expect((await decide('PN-OLD', 'u-mgmt-2')).outcome).toBe('Committed');
    expect(pn('PN-OLD')).toMatchObject({ raisedBy: 'u-mgmt-1', decidedBy: 'u-mgmt-2', status: 'Approved' });      // history not rewritten
    expect(pn('PN-OLD').triggeredBy).toBeUndefined();
  });

  it('12. actorId "system" in any letter case is refused before anything is read or written', async () => {
    for (const actorId of ['system', 'System', 'SYSTEM']) {
      expect(await throws(ids.management, 'DecidePurchaseNeed', { actorId, needId: 'PN-R1', approve: true, decisionHash: H('ok') })).toMatch(/INVALID_INPUT/);
      expect(await throws(ids.procurement, 'IssuePurchaseOrder', { actorId, poId: 'PO-S', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-R1', qty: 1 }], expectedDate: '2026-12-30' })).toMatch(/INVALID_INPUT/);
      expect(await throws(ids.warehouse, 'RaisePurchaseNeed', { actorId, needId: 'N1', partId: 'SP-001', qty: 1, source: 'manual', reasonHash: H('r') })).toMatch(/INVALID_INPUT/);
    }
  });

  it('replay: CC-06 and CC-14 retried with the same operation id return the recorded outcome and write nothing', async () => {
    await ok(ids.requesterDS, 'SubmitRequest', { actorId: 'u-req-1', requestId: 'R1', unitId: 'LOC-DS', partId: 'SP-001', requestedQty: 4, priority: 'Routine', reasonCode: 'RC', reasonHash: H('R1') });
    const t = clock + 1;
    const body = { operationId: 'op-approve-R1', actorId: 'u-mgmt-1', requestId: 'R1', approvedQty: 4, approvedAt: iso(t), quotaMonth: month(t), repeatWarningRequired: false, repeatWarningAcknowledged: false, shortfallNeedId: 'PN-R1' };
    expect((await call(ids.management, 'ApproveRequest', body)).outcome).toBe('Committed');
    const after = state();
    const again = await call(ids.management, 'ApproveRequest', body);
    expect(again).toMatchObject({ outcome: 'Committed', replay: true });
    expect(state()).toEqual(after);
    expect(pn('PN-R1').sourceOperationId).toBe('op-approve-R1');
    const dec = { operationId: 'op-decide', actorId: 'u-mgmt-1', needId: 'PN-R1', approve: true, decisionHash: H('ok') };
    await call(ids.management, 'DecidePurchaseNeed', dec);
    const after2 = state();
    expect(await call(ids.management, 'DecidePurchaseNeed', dec)).toMatchObject({ outcome: 'Committed', replay: true });
    expect(state()).toEqual(after2);
  });
});

describe('F-03 CC-15: who approved a need does not issue its purchase order (FDP-08)', () => {
  it('2. direct invocation with the actorId that decided the need: recorded SOD_VIOLATION naming the need', async () => {
    await approveShortfall('R1', 4);
    await decide('PN-R1', 'u-mgmt-1');
    const out = await rejected(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-mgmt-1', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-R1', qty: 4 }], expectedDate: '2026-12-30' });
    expect(out).toMatchObject({ rule: 'SOD_VIOLATION', detail: { needId: 'PN-R1' } });
    expect(read(key('rej', out.operationId))).toMatchObject({ fn: 'IssuePurchaseOrder', rule: 'SOD_VIOLATION', actorId: 'u-mgmt-1' });
    expect(po('PO-1')).toBeNull();
  });

  it('3. role reassignment: u-mgmt-2 decided as Management, now signs as Procurement and issues the order: SOD_VIOLATION (was committed before F-03)', async () => {
    await approveShortfall('R1', 4);
    await decide('PN-R1', 'u-mgmt-2');
    expect((await rejected(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-mgmt-2', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-R1', qty: 4 }], expectedDate: '2026-12-30' })).rule).toBe('SOD_VIOLATION');
    expect((await issueAs('u-proc-1', 'PO-1', [{ needId: 'PN-R1', qty: 4 }])).outcome).toBe('Committed');
  });

  it('4. three needs, one decided by the issuer (mixed eligible and ineligible): the whole order is rejected and nothing changes', async () => {
    await approveShortfall('R1', 2); await decide('PN-R1', 'u-mgmt-1');                          // DBC-33 system need
    await raise('NM', 'manual'); await decide('NM', 'u-mgmt-2');                                    // manual need
    legacyNeed('PN-OLD', 'Approved', 'u-mgmt-1', 'u-proc-1');                                       // legacy need decided by the issuer
    const needsBefore = ['PN-R1', 'NM', 'PN-OLD'].map(pn); const stockBefore = stock();
    const out = await rejected(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-proc-1', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001',
      needs: [{ needId: 'PN-R1', qty: 2 }, { needId: 'NM', qty: 3 }, { needId: 'PN-OLD', qty: 2 }], expectedDate: '2026-12-30' });
    expect(out).toMatchObject({ rule: 'SOD_VIOLATION', detail: { needId: 'PN-OLD' } });
    expect(['PN-R1', 'NM', 'PN-OLD'].map(pn)).toEqual(needsBefore);
    expect(stock()).toEqual(stockBefore);
    expect(po('PO-1')).toBeNull(); expect(pol('PO-1', 'PN-R1')).toBeNull();
  });

  it('5. three valid needs from different deciders: committed, all three linked', async () => {
    await approveShortfall('R1', 2); await decide('PN-R1', 'u-mgmt-1');
    await raise('NM', 'manual'); await decide('NM', 'u-mgmt-2');
    legacyNeed('PN-OLD', 'Approved', 'u-mgmt-1', 'u-mgmt-2');
    const out = await issueAs('u-proc-1', 'PO-1', [{ needId: 'PN-R1', qty: 2 }, { needId: 'NM', qty: 3 }, { needId: 'PN-OLD', qty: 2 }]);
    expect(out.outcome).toBe('Committed');
    expect(po('PO-1')).toMatchObject({ ordered: 7, links: ['PN-R1', 'NM', 'PN-OLD'], issuedBy: 'u-proc-1' });
  });

  it('11. a legacy need approved before the upgrade: its decider cannot issue its order; another Procurement actor can', async () => {
    legacyNeed('PN-OLD', 'Approved', 'u-mgmt-1', 'u-mgmt-2');
    expect((await rejected(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-mgmt-2', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-OLD', qty: 2 }], expectedDate: '2026-12-30' })).rule).toBe('SOD_VIOLATION');
    expect((await issueAs('u-proc-1', 'PO-1', [{ needId: 'PN-OLD', qty: 2 }])).outcome).toBe('Committed');
  });

  it('an approved need with no recorded decider is refused as INVALID_ATTRIBUTION (missing attribution is never treated as different)', async () => {
    legacyNeed('PN-OLD', 'Approved');
    expect((await rejected(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-proc-1', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-OLD', qty: 2 }], expectedDate: '2026-12-30' })).rule).toBe('INVALID_ATTRIBUTION');
  });

  it('review: decidedBy that is missing, empty, malformed or the system actor rejects the whole order; a historical user id is accepted', async () => {
    await approveShortfall('R1', 2); await decide('PN-R1', 'u-mgmt-1');                       // a valid need in the same order
    for (const bad of [undefined, '', 'system', 'System', 'SYSTEM', 'bad id!', 42, 'x'.repeat(65), { id: 'u-mgmt-1' }]) {
      legacyNeed('PN-OLD', 'Approved');
      const rec = pn('PN-OLD'); put(key('pn', 'PN-OLD'), bad === undefined ? rec : { ...rec, decidedBy: bad });
      const before = [pn('PN-R1'), pn('PN-OLD'), stock()];
      const out = await rejected(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-proc-1', poId: `PO-${String(bad).slice(0, 8).replace(/[^A-Za-z0-9]/g, '_')}`, supplierId: 'SUP-1', partId: 'SP-001',
        needs: [{ needId: 'PN-R1', qty: 2 }, { needId: 'PN-OLD', qty: 2 }], expectedDate: '2026-12-30' });
      expect(out, JSON.stringify(bad)).toMatchObject({ rule: 'INVALID_ATTRIBUTION', detail: { needId: 'PN-OLD' } });
      expect([pn('PN-R1'), pn('PN-OLD'), stock()]).toEqual(before);
    }
    legacyNeed('PN-OLD', 'Approved', 'u-mgmt-1', 'u-retired-2019');                            // an account that may no longer exist
    expect((await issueAs('u-proc-1', 'PO-OK', [{ needId: 'PN-R1', qty: 2 }, { needId: 'PN-OLD', qty: 2 }])).outcome).toBe('Committed');
  });

  it('replay of a rejected order returns the recorded rejection; the same order by another actor id is ACCESS_DENIED', async () => {
    await approveShortfall('R1', 4); await decide('PN-R1', 'u-mgmt-1');
    const body = { operationId: 'op-po', actorId: 'u-mgmt-1', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-R1', qty: 4 }], expectedDate: '2026-12-30' };
    expect((await call(ids.procurement, 'IssuePurchaseOrder', body)).rule).toBe('SOD_VIOLATION');
    const after = state();
    expect(await call(ids.procurement, 'IssuePurchaseOrder', body)).toMatchObject({ outcome: 'Rejected', rule: 'SOD_VIOLATION', replay: true });
    expect(state()).toEqual(after);
    expect(await throws(ids.procurement, 'IssuePurchaseOrder', { ...body, actorId: 'u-proc-1' })).toMatch(/ACCESS_DENIED/);
  });
});

describe('F-03 13. A–Z with one Management account and a separate Procurement actor (chaincode)', () => {
  it('request, approval and its need by u-mgmt-1 only; order by u-proc-1; supplier ships; the warehouse receives; FIFO reserves the request', async () => {
    await approveShortfall('R1', 5);                                                              // no stock: 5 short
    expect((await decide('PN-R1', 'u-mgmt-1')).outcome).toBe('Committed');                        // same manager (DBC-33)
    expect((await rejected(ids.procurement, 'IssuePurchaseOrder', { actorId: 'u-mgmt-1', poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: 'PN-R1', qty: 5 }], expectedDate: '2026-12-30' })).rule).toBe('SOD_VIOLATION');
    expect((await issueAs('u-proc-1', 'PO-1', [{ needId: 'PN-R1', qty: 5 }])).outcome).toBe('Committed');
    expect((await accept('PO-1')).outcome).toBe('Committed');
    expect((await ship('PO-1', 'SH-1', 5)).outcome).toBe('Committed');
    expect((await receive('SH-1', { a: 5, final: true })).outcome).toBe('Committed');
    expect(req('R1').qty).toMatchObject({ reserved: 5, unallocated: 0 });
    expect(pn('PN-R1')).toMatchObject({ raisedBy: 'system', triggeredBy: 'u-mgmt-1', decidedBy: 'u-mgmt-1', delivered: 5 });
    expect(po('PO-1')).toMatchObject({ issuedBy: 'u-proc-1', accepted: 5 });
    // and with a manual need the raiser still cannot approve
    await raise('NM', 'manual', 'u-mgmt-1');
    expect((await rejected(ids.management, 'DecidePurchaseNeed', { actorId: 'u-mgmt-1', needId: 'NM', approve: true, decisionHash: H('ok') })).rule).toBe('SOD_VIOLATION');
  });
});
