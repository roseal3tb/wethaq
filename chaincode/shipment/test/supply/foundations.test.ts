// Phase 00B chaincode foundations (P0-06..P0-09): TxState, the fixed prelude, events, VoidOperation, GetOperation.
// Tests the compiled code (npm test builds first) on a stub that has no read-your-writes, like Fabric (CT-X15).
// MVCC races (CT-04-1, CT-04-3) need a real network and are run in the Fabric smoke test.
import { beforeEach, describe, expect, it } from 'vitest';
import { SupplyContract } from '../../dist/supply/contract';
import { runWrite, registerInvariant, type WriteSpec } from '../../dist/supply/operation';
import { TxState } from '../../dist/supply/txstate';
import { sha256, stableStringify } from '../../dist/supply/canonical';
import { riyadhMonth } from '../../dist/supply/time';
import { FabricLikeStub, context, ids, type Identity } from './fabricStub';

let stub: FabricLikeStub;
const contract = new SupplyContract();
const H = (s: string) => sha256(s);
const key = (type: string, ...attrs: string[]) => `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`;
const state = () => new Map([...stub.committed].map(([k, v]) => [k, v.toString()]));
const read = (k: string) => { const v = stub.committed.get(k); return v ? JSON.parse(v.toString()) : null; };

/** Calls a write and commits it when it returns (a thrown error commits nothing, as before ordering in Fabric). */
async function call(id: Identity, fn: (ctx: never) => Promise<string>, timeS?: number) {
  const ctx = context(stub, id, timeS);
  const out = JSON.parse(await fn(ctx));
  stub.commit();
  return out;
}
async function fails(id: Identity, fn: (ctx: never) => Promise<string>) {
  const ctx = context(stub, id);
  const before = state();
  const err = await fn(ctx).then(() => null, (e: Error) => e);
  expect(stub.writeSet()).toEqual([]);
  stub.commit();
  expect(state()).toEqual(before);
  return err?.message ?? 'no error';
}

/** A stand-in operation of a Unit requester, used where a test needs an "original" operation (not part of the contract). */
interface ProbeInput { operationId: string; actorId: string; requestRef: string; qty: number; approvedAt?: string; decide?: 'reject' | 'scope' | 'break' }
const PROBE: WriteSpec<ProbeInput> = {
  fn: 'ProbeRequest', event: 'ProbeDone',
  grants: [{ msp: 'Org2MSP', roles: ['requester'] }],
  schema: { requestRef: { type: 'id' }, qty: { type: 'int', min: 1, max: 1000 }, approvedAt: { type: 'instant', optional: true }, decide: { type: 'enum', values: ['reject', 'scope', 'break'], optional: true } },
  ref: i => i.requestRef,
  async execute(tx, input) {
    tx.put(tx.key('probe', [input.requestRef]), { qty: input.qty });      // staged before the rules decide
    tx.delete(tx.key('wait', ['SP-001', 'LOC-CW', '1', input.requestRef]));
    if (input.decide === 'reject') return { reject: 'QuantityAboveAllowance' };
    if (input.decide === 'scope') return { reject: 'NOT_FOUND_OR_OUT_OF_SCOPE' };
    return { result: { qty: input.qty } };
  }
};
const DATED: WriteSpec<ProbeInput> = { ...PROBE, fn: 'ProbeApprove', dated: true, schema: { ...PROBE.schema, approvedAt: { type: 'instant' } } };
let breakInvariant = false;
registerInvariant(tx => { if (breakInvariant && tx.changes().length) throw new Error('INVARIANT_VIOLATION: test'); });

const probe = (input: Partial<ProbeInput> & { operationId: string }, spec = PROBE) =>
  (ctx: never) => runWrite(ctx, spec, JSON.stringify({ actorId: 'u-req-1', requestRef: 'REQ-2026-0001', qty: 5, ...input }));
const voidOf = (operationId: string, target: string, extra: Record<string, unknown> = {}) => (ctx: never) => contract.VoidOperation(ctx, JSON.stringify({
  operationId, actorId: 'u-mgmt-1', targetOperationId: target, targetOpType: 'ProbeRequest',
  targetScope: { msp: 'Org2MSP', role: 'requester', unit: 'LOC-DS' }, targetPayloadHash: H('payload'), reasonHash: H('reason'), ...extra
}));

beforeEach(() => { stub = new FabricLikeStub(); breakInvariant = false; });

describe('Fabric-like stub (CT-X15)', () => {
  it('does not show a write to getState or a range in the same transaction', async () => {
    stub.committed.set(key('wait', 'A'), Buffer.from('{"n":1}'));
    context(stub, ids.requesterDS);
    await stub.putState(key('wait', 'A'), Buffer.from('{"n":2}'));
    await stub.deleteState(key('wait', 'A'));
    await stub.putState(key('wait', 'B'), Buffer.from('{}'));
    expect((await stub.getState(key('wait', 'A'))).toString()).toBe('{"n":1}');
    const it = await stub.getStateByPartialCompositeKey('wait', []) as unknown as { next(): Promise<{ done: boolean; value?: { key: string } }> };
    expect((await it.next()).value?.key).toBe(key('wait', 'A'));
    expect((await it.next()).done).toBe(true);
  });
});

describe('TxState (P0-06)', () => {
  it('reads its own writes and merges them into a range in key order', async () => {
    for (const k of ['A', 'C', 'E']) stub.committed.set(key('wait', 'SP-1', k), Buffer.from(`{"k":"${k}"}`));
    context(stub, ids.warehouse);
    const tx = new TxState(stub as never);
    tx.put(key('wait', 'SP-1', 'B'), { k: 'B' });
    tx.delete(key('wait', 'SP-1', 'C'));
    tx.put(key('wait', 'SP-1', 'E'), { k: 'E2' });
    expect(await tx.get(key('wait', 'SP-1', 'C'))).toBeNull();
    expect(await tx.get(key('wait', 'SP-1', 'E'))).toEqual({ k: 'E2' });
    expect((await tx.range('wait', ['SP-1'])).map(r => r.value)).toEqual([{ k: 'A' }, { k: 'B' }, { k: 'E2' }]);
    expect(await tx.range('wait', ['SP-2'])).toEqual([]);
  });

  it('writes each key once, in key order, and reports PUT and DELETE changes', async () => {
    stub.committed.set(key('wait', 'X'), Buffer.from('{}'));
    context(stub, ids.warehouse);
    const tx = new TxState(stub as never);
    tx.put(key('stock', 'SP-1', 'LOC-CW'), { onHand: 1 });
    tx.put(key('stock', 'SP-1', 'LOC-CW'), { onHand: 2 });
    tx.delete(key('wait', 'X'));
    tx.put(key('appseq', 'SP-1', 'LOC-CW'), { next: 4 });
    const changes = await tx.flush();
    expect(changes).toEqual([
      { action: 'PUT', key: key('appseq', 'SP-1', 'LOC-CW'), value: { next: 4 } },
      { action: 'PUT', key: key('stock', 'SP-1', 'LOC-CW'), value: { onHand: 2 } },
      { action: 'DELETE', key: key('wait', 'X') }
    ]);
    expect(stub.writeSet().map(w => w.key)).toEqual(changes.map(c => c.key));
    expect(() => tx.put('k', 1)).toThrow(/flushed/);
  });

  it('does not let a caller change a staged value through a returned object', async () => {
    context(stub, ids.warehouse);
    const tx = new TxState(stub as never);
    const v = { onHand: 1 }; tx.put('k', v); v.onHand = 99;
    const got = await tx.get<{ onHand: number }>('k'); got!.onHand = 50;
    expect(await tx.get('k')).toEqual({ onHand: 1 });
  });
});

describe('Prelude: input and identity (P0-07)', () => {
  it('throws INVALID_INPUT for bad JSON, a missing or unknown field, a bad hash or a non-integer, and writes nothing', async () => {
    expect(await fails(ids.reconciler, ctx => contract.VoidOperation(ctx, 'not json'))).toMatch(/^INVALID_INPUT/);
    expect(await fails(ids.reconciler, voidOf('op-v1', 'op-1', { reasonHash: 'XYZ' }))).toMatch(/^INVALID_INPUT: reasonHash/);
    expect(await fails(ids.reconciler, voidOf('op-v1', 'op-1', { extra: 1 }))).toMatch(/^INVALID_INPUT: extra is not an accepted field/);
    expect(await fails(ids.reconciler, voidOf('op-v1', 'op-1', { targetOperationId: undefined }))).toMatch(/^INVALID_INPUT: targetOperationId is required/);
    expect(await fails(ids.reconciler, voidOf('op-v1', 'op-v1'))).toMatch(/^INVALID_INPUT: an operation cannot void itself/);
    expect(await fails(ids.requesterDS, probe({ operationId: 'op-1', qty: 2.5 }))).toMatch(/^INVALID_INPUT: qty must be a whole number/);
    expect(await fails(ids.requesterDS, probe({ operationId: 'op 1' }))).toMatch(/^INVALID_INPUT: operationId/);
  });

  it('throws UNAUTHORIZED_IDENTITY for a role without the function, a missing scope or a role of another organization', async () => {
    expect(await fails(ids.gp1App, voidOf('op-v1', 'op-1'))).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await fails(ids.management, voidOf('op-v1', 'op-1'))).toMatch(/^UNAUTHORIZED_IDENTITY: Org1MSP\/management may not call VoidOperation/);
    expect(await fails(ids.requesterNoUnit, probe({ operationId: 'op-1' }))).toMatch(/^UNAUTHORIZED_IDENTITY: role requester needs wq.unit/);
    expect(await fails(ids.org3AsManagement, voidOf('op-v1', 'op-1'))).toMatch(/^UNAUTHORIZED_IDENTITY: role management is not a role of Org3MSP/);
    expect(await fails(ids.supplier1, probe({ operationId: 'op-1' }))).toMatch(/^UNAUTHORIZED_IDENTITY/);
    expect(await fails(ids.carrier1, probe({ operationId: 'op-1' }))).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });

  it('rejects inherited JavaScript property names as MSPs and roles', async () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(await fails({ msp: name, attrs: { 'wq.role': 'management' } }, probe({ operationId: 'op-1' }))).toMatch(/^UNAUTHORIZED_IDENTITY/);
      expect(await fails({ msp: 'Org1MSP', attrs: { 'wq.role': name } }, probe({ operationId: 'op-1' }))).toMatch(/^UNAUTHORIZED_IDENTITY/);
    }
  });

  it('refuses every write to the Auditor identity (DBC-34)', async () => {
    expect(await fails(ids.auditor, voidOf('op-v1', 'op-1'))).toMatch(/^UNAUTHORIZED_IDENTITY: Org1MSP\/auditor may not call VoidOperation/);
    expect(await fails(ids.auditor, probe({ operationId: 'op-1' }))).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });
});

describe('Prelude: op~ binding, replay and conflicts (P0-07, CT-X9)', () => {
  it('commits once, then replays the same request without writing or emitting anything', async () => {
    const first = await call(ids.requesterDS, probe({ operationId: 'op-1' }));
    expect(first).toMatchObject({ operationId: 'op-1', outcome: 'Committed', result: { qty: 5 } });
    const before = state(); const events = stub.events.length;
    const again = await call(ids.requesterDS, probe({ operationId: 'op-1' }));
    expect(again).toEqual({ operationId: 'op-1', txId: first.txId, outcome: 'Committed', replay: true });
    expect(state()).toEqual(before);
    expect(stub.events.length).toBe(events);
  });

  it('binds op~ to type, actor, scope and payload hash', async () => {
    await call(ids.requesterDS, probe({ operationId: 'op-1' }));
    expect(read(key('op', 'op-1'))).toMatchObject({
      opType: 'ProbeRequest', actorId: 'u-req-1', scope: { msp: 'Org2MSP', role: 'requester', unit: 'LOC-DS' }, outcome: 'Committed',
      payloadHash: H(stableStringify({ opType: 'ProbeRequest', input: { actorId: 'u-req-1', qty: 5, requestRef: 'REQ-2026-0001' } })),
      refHash: H('REQ-2026-0001'), txTimestamp: expect.stringMatching(/^2026-12-15T09:00:0\dZ$|^2026-12-15T09:00:0\d\.000Z$/)
    });
  });

  it('gives OPERATION_CONFLICT for another payload and ACCESS_DENIED for another actor or scope, without detail', async () => {
    await call(ids.requesterDS, probe({ operationId: 'op-1' }));
    expect(await fails(ids.requesterDS, probe({ operationId: 'op-1', qty: 6 }))).toMatch(/^OPERATION_CONFLICT/);
    expect(await fails(ids.requesterDS, probe({ operationId: 'op-1', actorId: 'u-req-2' }))).toBe('ACCESS_DENIED');
    expect(await fails(ids.requesterDC, probe({ operationId: 'op-1' }))).toBe('ACCESS_DENIED');
  });

  it('replays a recorded rejection: a new attempt needs a new operationId', async () => {
    const r = await call(ids.requesterDS, probe({ operationId: 'op-1', decide: 'reject' }));
    expect(await call(ids.requesterDS, probe({ operationId: 'op-1', decide: 'reject' }))).toEqual({ operationId: 'op-1', txId: r.txId, outcome: 'Rejected', rule: 'QuantityAboveAllowance', replay: true });
    expect(await call(ids.requesterDS, probe({ operationId: 'op-2' }))).toMatchObject({ outcome: 'Committed' });
  });
});

describe('Business rejection and events (P0-07, P0-08; CT-X11 and CT-X12 frame)', () => {
  it('writes only op~ and rej~ and one OperationRejected event, even when the rules staged other writes', async () => {
    stub.committed.set(key('wait', 'SP-001', 'LOC-CW', '1', 'REQ-2026-0001'), Buffer.from('{}'));
    const before = state();
    const ctx = context(stub, ids.requesterDS);
    const out = JSON.parse(await probe({ operationId: 'op-1', decide: 'reject' })(ctx));
    expect(stub.writeSet().map(w => w.key)).toEqual([key('op', 'op-1'), key('rej', 'op-1')]);
    stub.commit();
    const after = state();
    for (const [k, v] of before) expect(after.get(k)).toBe(v);
    expect([...after.keys()].filter(k => !before.has(k))).toEqual([key('op', 'op-1'), key('rej', 'op-1')]);
    expect(out).toMatchObject({ outcome: 'Rejected', rule: 'QuantityAboveAllowance' });
    expect(read(key('rej', 'op-1'))).toEqual({ fn: 'ProbeRequest', rule: 'QuantityAboveAllowance', refHash: H('REQ-2026-0001'), actorId: 'u-req-1', scope: { msp: 'Org2MSP', role: 'requester', unit: 'LOC-DS' }, txId: stub.txId });
    const event = stub.events.at(-1)!;
    expect(event.name).toBe('OperationRejected');
    expect(Object.keys(JSON.parse(event.payload)).sort()).toEqual(['changes', 'fn', 'operationId', 'outcome', 'rule', 'txId']);
  });

  it('gives the same rule and the same shape for an object out of scope and one that does not exist (CT-X12)', async () => {
    const a = await call(ids.requesterDS, probe({ operationId: 'op-a', requestRef: 'REQ-2026-0001', decide: 'scope' }));
    const b = await call(ids.requesterDS, probe({ operationId: 'op-b', requestRef: 'REQ-2026-9999', decide: 'scope' }));
    const shape = (o: Record<string, unknown>) => Object.keys(o).sort();
    expect(a.rule).toBe('NOT_FOUND_OR_OUT_OF_SCOPE'); expect(b.rule).toBe(a.rule);
    expect(shape(a)).toEqual(shape(b));
    const payloads = stub.events.slice(-2).map(e => e.payload);
    expect(payloads.join()).not.toContain('REQ-2026');
  });

  it('emits one event per committed transaction carrying every PUT and DELETE, matching the write set (CT-X16 frame)', async () => {
    stub.committed.set(key('wait', 'SP-001', 'LOC-CW', '1', 'REQ-2026-0001'), Buffer.from('{}'));
    const ctx = context(stub, ids.requesterDS);
    await probe({ operationId: 'op-1' })(ctx);
    const writes = stub.writeSet();
    stub.commit();
    const event = stub.events.at(-1)!;
    expect(event.name).toBe('ProbeDone');
    const payload = JSON.parse(event.payload);
    expect(payload).toMatchObject({ operationId: 'op-1', fn: 'ProbeRequest', actorId: 'u-req-1', outcome: 'Committed' });
    expect(payload.changes.map((c: { action: string; key: string }) => [c.action, c.key]))
      .toEqual(writes.map(w => [w.deleted ? 'DELETE' : 'PUT', w.key]).sort((x, y) => Buffer.compare(Buffer.from(x[1]), Buffer.from(y[1]))));
    expect(payload.changes.map((c: { key: string }) => c.key)).toEqual(expect.arrayContaining([key('op', 'op-1'), key('rec', 'REQ-2026-0001', stub.txId), key('tx', stub.txId)]));
    expect(read(key('tx', stub.txId))).toEqual({ ref: 'REQ-2026-0001', fn: 'ProbeRequest', contract: 'WethaqSupply' });
  });

  it('throws on an invariant failure, so nothing is committed', async () => {
    breakInvariant = true;
    expect(await fails(ids.requesterDS, probe({ operationId: 'op-1' }))).toMatch(/INVARIANT_VIOLATION/);
  });
});

describe('Time (P0-07, §2.7, DBC-09)', () => {
  const t0 = Date.UTC(2026, 11, 31, 20, 58) / 1000;  // 31 Dec 23:58 Riyadh
  it('records StaleOperation when approvedAt is outside max_clock_skew_s, and accepts it inside', async () => {
    expect(await call(ids.requesterDS, probe({ operationId: 'op-old', approvedAt: '2026-12-31T23:50:00+03:00' }, DATED), t0))
      .toMatchObject({ outcome: 'Rejected', rule: 'StaleOperation' });
    expect(await call(ids.requesterDS, probe({ operationId: 'op-ok', approvedAt: '2026-12-31T23:57:00+03:00' }, DATED), t0))
      .toMatchObject({ outcome: 'Committed' });
  });

  it('replays a committed dated operation even after the skew has passed (the replay check comes first)', async () => {
    const first = await call(ids.requesterDS, probe({ operationId: 'op-ok', approvedAt: '2026-12-31T23:57:00+03:00' }, DATED), t0);
    expect(await call(ids.requesterDS, probe({ operationId: 'op-ok', approvedAt: '2026-12-31T23:57:00+03:00' }, DATED), t0 + 3600))
      .toEqual({ operationId: 'op-ok', txId: first.txId, outcome: 'Committed', replay: true });
  });

  it('reads max_clock_skew_s from cfg~ when set', async () => {
    stub.committed.set(key('cfg', 'max_clock_skew_s'), Buffer.from('{"value":900}'));
    expect(await call(ids.requesterDS, probe({ operationId: 'op-1', approvedAt: '2026-12-31T23:45:00+03:00' }, DATED), t0)).toMatchObject({ outcome: 'Committed' });
  });

  it('computes the quota month in Asia/Riyadh (+03:00)', () => {
    expect(riyadhMonth(Date.parse('2026-12-31T20:59:59Z'))).toBe('2026-12');
    expect(riyadhMonth(Date.parse('2026-12-31T21:00:00Z'))).toBe('2027-01');
  });
});

describe('CC-04 VoidOperation and CC-R2 GetOperation (P0-09)', () => {
  it('voids an operation that has no outcome, so the original can never run (CT-04-4)', async () => {
    const out = await call(ids.reconciler, voidOf('op-v1', 'op-1'));
    expect(out).toMatchObject({ operationId: 'op-v1', outcome: 'Committed', result: { targetOperationId: 'op-1', outcome: 'Voided' } });
    expect(read(key('op', 'op-1'))).toMatchObject({ outcome: 'Voided', opType: 'ProbeRequest', voidedBy: 'op-v1', reasonHash: H('reason'), txId: out.txId });
    expect(read(key('op', 'op-v1'))).toMatchObject({ outcome: 'Committed', opType: 'VoidOperation', actorId: 'u-mgmt-1', scope: { msp: 'Org1MSP', role: 'reconciler' } });
    expect(stub.events.at(-1)!.name).toBe('OperationVoided');
    // The original, retried after the void, with the same payload hash the void recorded:
    const original = JSON.stringify({ actorId: 'u-req-1', requestRef: 'REQ-2026-0001', qty: 5 });
    const voidedHash = H(stableStringify({ opType: 'ProbeRequest', input: JSON.parse(original) }));
    stub = new FabricLikeStub();
    await call(ids.reconciler, voidOf('op-v1', 'op-1', { targetPayloadHash: voidedHash }));
    expect(await fails(ids.requesterDS, probe({ operationId: 'op-1' }))).toMatch(/^OPERATION_VOIDED/);
    expect(await fails(ids.requesterDS, probe({ operationId: 'op-1', qty: 7 }))).toMatch(/^OPERATION_CONFLICT/);
    expect(await fails(ids.requesterDC, probe({ operationId: 'op-1' }))).toBe('ACCESS_DENIED');
  });

  it('never voids an operation that has an outcome: a recorded OperationAlreadyResolved carrying it (CT-04-2)', async () => {
    const original = await call(ids.requesterDS, probe({ operationId: 'op-1' }));
    const before = read(key('op', 'op-1'));
    const out = await call(ids.reconciler, voidOf('op-v1', 'op-1'));
    expect(out).toMatchObject({ outcome: 'Rejected', rule: 'OperationAlreadyResolved', detail: { outcome: 'Committed', txId: original.txId } });
    expect(read(key('op', 'op-1'))).toEqual(before);
    expect(read(key('probe', 'REQ-2026-0001'))).toEqual({ qty: 5 });
  });

  it('replays a committed void', async () => {
    const first = await call(ids.reconciler, voidOf('op-v1', 'op-1'));
    expect(await call(ids.reconciler, voidOf('op-v1', 'op-1'))).toMatchObject({ outcome: 'Committed', replay: true, txId: first.txId });
  });

  it('shows an operation to its own scope and to Management, Auditor and Reconciler; others get NOT_FOUND_OR_OUT_OF_SCOPE (CT-R-1 frame)', async () => {
    await call(ids.requesterDS, probe({ operationId: 'op-1' }));
    const get = (id: Identity, opId = 'op-1') => contract.GetOperation(context(stub, id), opId).then(r => JSON.parse(r), (e: Error) => e.message);
    expect(await get(ids.requesterDS)).toMatchObject({ operationId: 'op-1', outcome: 'Committed', actorId: 'u-req-1' });
    for (const id of [ids.management, ids.auditor, ids.reconciler]) expect(await get(id)).toMatchObject({ outcome: 'Committed' });
    expect(await get(ids.requesterDC)).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.warehouse)).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.supplier1)).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.requesterDC, 'op-missing')).toBe('NOT_FOUND_OR_OUT_OF_SCOPE');
    expect(await get(ids.gp1App)).toMatch(/^UNAUTHORIZED_IDENTITY/);
  });
});
