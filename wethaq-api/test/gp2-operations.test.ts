// GP2 operation lifecycle (P0-15), Resumer (P0-16) and Projector + rebuild (P0-17) on PGlite with the local supply
// ledger, which runs the real WethaqSupply code (VoidOperation is the only write function in Phase 00B).
// The local ledger is not Fabric: the same paths are run on the real network separately (P0-15..17 Fabric run).
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { EndorseError, LedgerUnavailable, endorsementErrorCode, pgKey, readRoleIdentities, type SupplyLedger } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { OperationError, SimulatedCrash, getOperation, runOperation, type Deps, type OperationRequest } from '../src/gp2/operations.js';
import { markAfterRestart, resumeOnce } from '../src/gp2/resumer.js';
import { applyWriteSet, projectBlock, readCheckpoint, startProjector } from '../src/gp2/projector.js';
import { rebuild } from '../src/gp2/rebuild.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
const H = (c: string) => c.repeat(64);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | undefined | null | false>, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(10); }
}

let db: Db; let ledger: LocalSupplyLedger; let deps: Deps;

function voidReq(target: string, key: string, reason = 'a'): OperationRequest {
  const body = { targetOperationId: target, reason };
  return {
    userId: 'U-MGT', portal: 'ops', idempotencyKey: key, kind: 'VoidOperation', refType: 'operation', refId: target, identity: 'wq-reconciler',
    http: { method: 'POST', route: '/api/v1/ops/operations/:operationId/void', params: { operationId: target }, body },
    ledgerArgs: { targetOperationId: target, targetOpType: 'SubmitRequest', targetScope: { msp: 'Org2MSP', role: 'requester', unit: 'LOC-DS' }, targetPayloadHash: H('b'), reasonHash: H(reason) }
  };
}
const attempts = async (id: string) => (await db.query<{ attempt_no: number; state: string; validation_code: string | null; error: string | null }>(
  'SELECT attempt_no, state, validation_code, error FROM operation_attempts WHERE operation_id = $1 ORDER BY attempt_no', [id])).rows;
const opIdOf = async (key: string) => (await db.query<{ operation_id: string }>('SELECT operation_id FROM operations WHERE idempotency_key = $1', [key])).rows[0].operation_id;
const submittedCount = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM operation_attempts WHERE state = 'submitted'")).rows[0].n;

beforeEach(async () => {
  db = await testDb();
  await db.query("INSERT INTO organizations (org_id, name) VALUES ('ORG-T', 'Test')");
  await db.query("INSERT INTO roles (role_id, name) VALUES ('ROLE-APPROVER', 'Approver')");
  await db.query("INSERT INTO users (user_id, name, email, password_hash, role_id, org_id) VALUES ('U-MGT', 'M', 'm@t.test', 'x', 'ROLE-APPROVER', 'ORG-T')");
  ledger = await localSupplyLedger({ identities, db, batchMs: 5 });
  deps = { db, ledger, settings: { commitWaitMs: 1000, processId: 'test-1' } };
});
afterEach(async () => { await ledger.close(); await db.close(); });

describe('P0-15 operation lifecycle', () => {
  it('commits, replays the same key, refuses the key with another payload', async () => {
    const first = await runOperation(deps, voidReq('T-1', 'k1'));
    expect(first).toMatchObject({ status: 200, replayed: false, operation: { state: 'committed', result: { targetOperationId: 'T-1', outcome: 'Voided' } } });
    expect(await attempts(first.operation.operationId)).toMatchObject([{ attempt_no: 1, state: 'valid', validation_code: 'VALID' }]);
    const again = await runOperation(deps, voidReq('T-1', 'k1'));
    expect(again).toMatchObject({ status: 200, replayed: true, operation: { operationId: first.operation.operationId, state: 'committed' } });
    const reused = await runOperation(deps, voidReq('T-1', 'k1', 'b')).catch((e: OperationError) => e);
    expect(reused).toBeInstanceOf(OperationError);
    expect(reused).toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    expect((await db.query('SELECT 1 FROM operations')).rows).toHaveLength(1);
  });

  it('records a business rejection as rejected with its rule (409 OperationAlreadyResolved)', async () => {
    await runOperation(deps, voidReq('T-1', 'k1'));
    const second = await runOperation(deps, voidReq('T-1', 'k2'));
    expect(second).toMatchObject({ status: 409, operation: { state: 'rejected', rule: 'OperationAlreadyResolved' } });
    expect(await attempts(second.operation.operationId)).toMatchObject([{ state: 'valid', validation_code: 'VALID' }]);
  });

  it('turns a chaincode throw into failed without sending (endorse_failed)', async () => {
    const bad = voidReq('T-1', 'k1'); bad.ledgerArgs = { ...bad.ledgerArgs, targetPayloadHash: 'nothex' };
    const r = await runOperation(deps, bad);
    expect(r).toMatchObject({ status: 400, operation: { state: 'failed', rule: 'INVALID_INPUT' } });
    expect(await attempts(r.operation.operationId)).toMatchObject([{ state: 'endorse_failed' }]);
    expect(ledger.height()).toBe(0);
  });

  it('KB-14: an explicit peer transport failure before submit is 503 and never sent', async () => {
    expect(endorsementErrorCode('failed to collect enough transaction endorsements; Org2MSP: connection refused')).toBe('LEDGER_UNAVAILABLE');
    expect(endorsementErrorCode('rpc error: code = Unavailable desc = no connection established')).toBe('LEDGER_UNAVAILABLE');
    expect(endorsementErrorCode('INVALID_INPUT: incorrect value; connection refused')).toBe('INVALID_INPUT');
    expect(endorsementErrorCode('failed to collect enough transaction endorsements')).toBe('INTERNAL');
    let submitted = false;
    const wrapped: SupplyLedger = { ...ledger, async prepare(identity, fn, args) {
      const attempt = await ledger.prepare(identity, fn, args);
      return { ...attempt, async endorse() { throw new LedgerUnavailable('peer connection refused'); }, async submit() { submitted = true; throw new Error('unexpected submit'); } };
    } };
    const r = await runOperation({ ...deps, ledger: wrapped }, voidReq('T-1', 'k-unavailable'));
    expect(r).toMatchObject({ status: 503, operation: { state: 'failed', rule: 'LEDGER_UNAVAILABLE' } });
    expect(await attempts(r.operation.operationId)).toMatchObject([{ state: 'not_sent' }]);
    expect(submitted).toBe(false);
    expect(ledger.height()).toBe(0);
  });

  it('an unknown role identity fails with UNAUTHORIZED_IDENTITY before anything is sent', async () => {
    const r = await runOperation(deps, { ...voidReq('T-1', 'k1'), identity: 'wq-management' });
    expect(r).toMatchObject({ status: 403, operation: { state: 'failed', rule: 'UNAUTHORIZED_IDENTITY' } });
  });

  it('MVCC race in one block: the loser retries once and gets the recorded outcome', async () => {
    ledger.setAutoCut(false);
    const a = runOperation(deps, voidReq('T-2', 'ka'));
    const b = runOperation(deps, voidReq('T-2', 'kb'));
    await until(async () => (await submittedCount()) === 2);
    expect(await ledger.cut()).toBe(1);
    ledger.setAutoCut(true);
    const [ra, rb] = await Promise.all([a, b]);
    const states = [ra.operation.state, rb.operation.state].sort();
    expect(states).toEqual(['committed', 'rejected']);
    const loser = ra.operation.state === 'rejected' ? ra : rb;
    expect(loser.operation.rule).toBe('OperationAlreadyResolved');
    expect(await attempts(loser.operation.operationId)).toMatchObject([{ state: 'invalid', validation_code: 'MVCC_READ_CONFLICT' }, { state: 'valid', validation_code: 'VALID' }]);
  });

  it('MVCC race with mvccRetries 0: the loser fails with CONCURRENT_UPDATE (409)', async () => {
    deps.settings = { ...deps.settings, mvccRetries: 0 };
    ledger.setAutoCut(false);
    const a = runOperation(deps, voidReq('T-3', 'ka'));
    const b = runOperation(deps, voidReq('T-3', 'kb'));
    await until(async () => (await submittedCount()) === 2);
    await ledger.cut(); ledger.setAutoCut(true);
    const loser = (await Promise.all([a, b])).find(r => r.operation.state !== 'committed')!;
    expect(loser).toMatchObject({ status: 409, operation: { state: 'failed', rule: 'CONCURRENT_UPDATE' } });
  });

  // KB-6: fault-inject the Fabric diagnostic before submit; local ledger does not simulate divergent peers.
  const mismatch = () => new EndorseError('ENDORSEMENT_MISMATCH', 'ProposalResponsePayloads do not match');
  function mismatchLedger(failures: number) {
    const proposals: { txId: string; args: string[] }[] = [];
    let submits = 0;
    const wrapped: SupplyLedger = { ...ledger, async prepare(identity, fn, args) {
      const attempt = await ledger.prepare(identity, fn, args);
      proposals.push({ txId: attempt.txId, args });
      const fails = proposals.length <= failures;
      return { ...attempt, async endorse() { if (fails) throw mismatch(); return attempt.endorse(); },
        async submit() { submits++; return attempt.submit(); } };
    } };
    return { wrapped, proposals, submits: () => submits };
  }

  it('NFR-03: concurrent writes with the same lane are sent one after another and each commits at its first attempt', async () => {
    let inside = 0; let most = 0;
    const counted: SupplyLedger = { ...ledger, height: ledger.height, prepare: async (...args: Parameters<SupplyLedger['prepare']>) => {
      const a = await ledger.prepare(...args);
      return { ...a, endorse: async () => { most = Math.max(most, ++inside); return a.endorse(); }, submit: () => a.submit(), status: async (ms: number) => { const r = await a.status(ms); inside--; return r; } };
    } } as unknown as SupplyLedger;
    const d = { ...deps, ledger: counted };
    const order: string[] = [];
    const all = await Promise.all(['a', 'b', 'c', 'd'].map(async x => { const r = await runOperation(d, { ...voidReq(`L-${x}`, `lane-${x}`), lane: 'SP-001' }); order.push(x); return r; }));
    expect(all.map(r => r.operation.state)).toEqual(['committed', 'committed', 'committed', 'committed']);
    expect(order).toEqual(['a', 'b', 'c', 'd']);
    expect(most).toBe(1);
    for (const r of all) expect(await attempts(r.operation.operationId)).toHaveLength(1);
    most = 0;
    await Promise.all(['e', 'f'].map(x => runOperation(d, { ...voidReq(`L-${x}`, `lane-${x}`), lane: `part-${x}` })));
    expect(most).toBe(2);                                                          // another part does not wait
  });

  it('NFR-03: a write does not wait for ever behind a slow one, and a failure does not block the next', async () => {
    let free!: () => void; const gate = new Promise<void>(res => { free = res; });
    const slow = runOperation({ ...deps, settings: { ...deps.settings, laneWaitMs: 40 }, faults: { afterPrepared: () => gate } }, { ...voidReq('S-1', 'slow'), lane: 'SP-001' });
    await sleep(20);
    const quick = await runOperation({ ...deps, settings: { ...deps.settings, laneWaitMs: 40 } }, { ...voidReq('S-2', 'quick'), lane: 'SP-001' });
    expect(quick.operation.state).toBe('committed');
    free(); expect((await slow).operation.state).toBe('committed');
    const crash = runOperation({ ...deps, faults: { afterPrepared: () => { throw new SimulatedCrash('afterPrepared'); } } }, { ...voidReq('S-3', 'crash'), lane: 'SP-001' });
    const next = runOperation(deps, { ...voidReq('S-4', 'next'), lane: 'SP-001' });
    await expect(crash).rejects.toBeInstanceOf(SimulatedCrash);
    expect((await next).operation.state).toBe('committed');
  });

  it('classifies explicit peer mismatch but not deterministic chaincode errors or vague gateway failures', () => {
    expect(endorsementErrorCode('failed to collect enough transaction endorsements; Org2MSP: ProposalResponsePayloads do not match')).toBe('ENDORSEMENT_MISMATCH');
    expect(endorsementErrorCode('failed to collect enough transaction endorsements')).toBe('INTERNAL');
    expect(endorsementErrorCode('INVALID_INPUT: invalid quantity; ProposalResponsePayloads do not match')).toBe('INVALID_INPUT');
    expect(endorsementErrorCode('UNAUTHORIZED_IDENTITY: denied')).toBe('UNAUTHORIZED_IDENTITY');
    // KB-14: the second form of the same outage, recorded on Fabric on 2 Jan 2027 after the stopped peer left the discovery view
    expect(endorsementErrorCode('9 FAILED_PRECONDITION: no combination of peers can be derived which satisfy the endorsement policy: no peer combination can satisfy the endorsement policy')).toBe('LEDGER_UNAVAILABLE');
  });

  it('retries an unsent endorsement mismatch with fresh txId, same payload and one submission', async () => {
    const m = mismatchLedger(1);
    const result = await runOperation({ ...deps, ledger: m.wrapped }, voidReq('T-kb6', 'k6-once'));
    expect(result).toMatchObject({ status: 200, operation: { state: 'committed' } });
    expect(await attempts(result.operation.operationId)).toMatchObject([
      { state: 'endorse_failed', validation_code: null, error: expect.stringContaining('ENDORSEMENT_MISMATCH:') },
      { state: 'valid', validation_code: 'VALID' }
    ]);
    expect(m.proposals).toHaveLength(2);
    expect(m.proposals[1].txId).not.toBe(m.proposals[0].txId);
    expect(m.proposals[1].args).toEqual(m.proposals[0].args);
    expect(m.submits()).toBe(1);
    const replay = await runOperation({ ...deps, ledger: m.wrapped }, voidReq('T-kb6', 'k6-once'));
    expect(replay).toMatchObject({ replayed: true, operation: { operationId: result.operation.operationId } });
    expect(m.submits()).toBe(1);
  });

  it('caps persistent mismatches at two retries, returns 409 and submits nothing', async () => {
    const m = mismatchLedger(100);
    const result = await runOperation({ ...deps, settings: { ...deps.settings, mvccRetries: 20 }, ledger: m.wrapped }, voidReq('T-kb6', 'k6-persistent'));
    expect(result).toMatchObject({ status: 409, operation: { state: 'failed', rule: 'CONCURRENT_UPDATE' } });
    expect(m.proposals).toHaveLength(3);
    expect(m.submits()).toBe(0);
    expect(ledger.height()).toBe(0);
    expect(await attempts(result.operation.operationId)).toHaveLength(3);
  });

  it('honors zero retries and preserves an unresolved earlier submission on retry exhaustion', async () => {
    const first = mismatchLedger(100);
    const stopped = await runOperation({ ...deps, ledger: first.wrapped, settings: { ...deps.settings, mvccRetries: 0 } }, voidReq('T-kb6a', 'k6-zero'));
    expect(stopped).toMatchObject({ status: 409, operation: { state: 'failed', rule: 'CONCURRENT_UPDATE' } });
    expect(first.proposals).toHaveLength(1);
    // A preceding submission may still commit. The next proposal's mismatch cannot justify releasing the operation.
    ledger.setAutoCut(false);
    await expect(runOperation({ ...deps, faults: { afterSubmit: () => { throw new SimulatedCrash('afterSubmit'); } } }, voidReq('T-kb6b', 'k6-unknown'))).rejects.toBeInstanceOf(SimulatedCrash);
    await markAfterRestart(deps, ['ops']);
    const second = mismatchLedger(100);
    await resumeOnce({ ...deps, ledger: second.wrapped, settings: { ...deps.settings, mvccRetries: 0 } }, { portals: ['ops'], reconcileAlertMs: 60_000 });
    const id = await opIdOf('k6-unknown');
    expect(await getOperation(db, id)).toMatchObject({ state: 'unknown', resolved_at: null });
    expect(second.submits()).toBe(0);
    await ledger.cut();
    await resumeOnce(deps, { portals: ['ops'], reconcileAlertMs: 60_000 });
    expect(await getOperation(db, id)).toMatchObject({ state: 'committed' });
  });

  it('answers 202 when the commit status does not come within commit_wait_ms', async () => {
    deps.settings = { ...deps.settings, commitWaitMs: 30 };
    ledger.setAutoCut(false);
    const r = await runOperation(deps, voidReq('T-4', 'k1'));
    expect(r).toMatchObject({ status: 202, operation: { state: 'in_flight' } });
    await ledger.cut();
  });

  it('the local ledger keeps its blocks across a restart', async () => {
    const r = await runOperation(deps, voidReq('T-5', 'k1'));
    const txId = (await db.query<{ tx_id: string }>('SELECT tx_id FROM operation_attempts WHERE operation_id = $1', [r.operation.operationId])).rows[0].tx_id;
    await ledger.close();
    ledger = await localSupplyLedger({ identities, db, batchMs: 5 });
    expect(ledger.height()).toBe(1);
    expect(await ledger.lookup(txId)).toMatchObject({ found: true, code: 'VALID', block: 1, txIndex: 0 });
    const again = await runOperation({ ...deps, ledger }, voidReq('T-5', 'k2'));
    expect(again.operation).toMatchObject({ state: 'rejected', rule: 'OperationAlreadyResolved' });
  });
});

describe('P0-16 Resumer (API-RC)', () => {
  const crashAt = (point: 'afterPrepared' | 'afterEndorse' | 'afterSubmit'): Deps => ({ ...deps, faults: { [point]: () => { throw new SimulatedCrash(point); } } });
  const opts = { portals: ['ops' as const], reconcileAlertMs: 60_000 };

  it('RC-1 crash after submit: the restart marks possibly_submitted, the ledger says VALID, the outcome is op~', async () => {
    await expect(runOperation(crashAt('afterSubmit'), voidReq('T-1', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    await until(async () => ledger.height() === 1);
    expect(await markAfterRestart(deps, ['ops'])).toBe(1);
    expect(await attempts(id)).toMatchObject([{ state: 'possibly_submitted' }]);
    expect(await resumeOnce(deps, opts)).toBe(1);
    expect(await getOperation(db, id)).toMatchObject({ state: 'committed' });
    expect(await attempts(id)).toMatchObject([{ state: 'valid', validation_code: 'VALID' }]);
  });

  it('RC-2 crash before endorsement: nothing on the ledger, a new attempt with the same operationId commits', async () => {
    await expect(runOperation(crashAt('afterPrepared'), voidReq('T-1', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    await markAfterRestart(deps, ['ops']);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'committed' });
    expect(await attempts(id)).toMatchObject([{ attempt_no: 1, state: 'possibly_submitted' }, { attempt_no: 2, state: 'valid' }]);
  });

  it('DBC-11 blocks a disabled actor, leaves the operation open, and never resends even after reactivation', async () => {
    const pending = voidReq('T-1', 'k1');
    await expect(runOperation(crashAt('afterPrepared'), pending)).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    await db.query("UPDATE users SET active = false WHERE user_id = 'U-MGT'");
    await markAfterRestart(deps, ['ops']);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'needs_reconciliation', rule: 'ACTOR_ACCESS_REVOKED', resolved_at: null });
    expect(await attempts(id)).toHaveLength(1);
    expect(ledger.height()).toBe(0);
    await db.query("UPDATE users SET active = true WHERE user_id = 'U-MGT'");
    await resumeOnce(deps, opts);
    expect(await attempts(id)).toHaveLength(1);
    expect((await db.query("SELECT 1 FROM gp2_events WHERE operation_id = $1 AND kind = 'reconciliation'", [id])).rows).toHaveLength(1);
  });

  it('DBC-11 preserves a known committed outcome even after the actor is disabled', async () => {
    await expect(runOperation(crashAt('afterSubmit'), voidReq('T-1', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    await until(async () => ledger.height() === 1);
    await db.query("UPDATE users SET active = false WHERE user_id = 'U-MGT'");
    await markAfterRestart(deps, ['ops']);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'committed', rule: null });
    expect(await attempts(id)).toMatchObject([{ state: 'valid' }]);
  });

  it('DBC-11 reconciles an earlier attempt that commits after it was blocked without resending', async () => {
    ledger.setAutoCut(false);
    await expect(runOperation(crashAt('afterSubmit'), voidReq('T-1', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    await db.query("UPDATE users SET active = false WHERE user_id = 'U-MGT'");
    await markAfterRestart(deps, ['ops']);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'needs_reconciliation', rule: 'ACTOR_ACCESS_REVOKED' });
    expect(await attempts(id)).toHaveLength(1);
    await ledger.cut(); ledger.setAutoCut(true);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'committed', rule: null });
    expect(await attempts(id)).toMatchObject([{ state: 'valid' }]);
  });

  it('DBC-11 blocks a removed Management role even while the account remains active', async () => {
    await expect(runOperation(crashAt('afterEndorse'), voidReq('T-1', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    await db.query("DELETE FROM user_roles WHERE user_id = 'U-MGT' AND role = 'Management'");
    await markAfterRestart(deps, ['ops']);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'needs_reconciliation', rule: 'ACTOR_ACCESS_REVOKED' });
    expect(await attempts(id)).toHaveLength(1);
    expect(ledger.height()).toBe(0);
  });

  it('DBC-11 rechecks authorization after endorsement but before submit', async () => {
    const r = await runOperation({ ...deps, faults: { afterEndorse: async () => {
      await db.query("UPDATE users SET active = false WHERE user_id = 'U-MGT'");
    } } }, voidReq('T-1', 'k1'));
    expect(r).toMatchObject({ status: 202, operation: { state: 'needs_reconciliation', rule: 'ACTOR_ACCESS_REVOKED' } });
    expect(await attempts(r.operation.operationId)).toMatchObject([{ state: 'not_sent', error: 'ACTOR_ACCESS_REVOKED' }]);
    expect(ledger.height()).toBe(0);
  });

  it('RC-3 resend while the first attempt is still in flight: op~ lets only one commit, the second replays', async () => {
    ledger.setAutoCut(false);
    await expect(runOperation(crashAt('afterSubmit'), voidReq('T-1', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    await markAfterRestart(deps, ['ops']);
    const pass = resumeOnce(deps, opts);                 // the first txId is not in a block yet: a second attempt is sent
    await until(async () => (await submittedCount()) === 1);
    await ledger.cut(); ledger.setAutoCut(true);
    await pass;
    expect(await getOperation(db, id)).toMatchObject({ state: 'committed' });
    const rows = await attempts(id);
    expect(rows[0]).toMatchObject({ attempt_no: 1, state: 'possibly_submitted' });
    expect(rows[1]).toMatchObject({ attempt_no: 2, state: 'invalid', validation_code: 'MVCC_READ_CONFLICT' });
    expect(rows[2]).toMatchObject({ attempt_no: 3, state: 'not_sent', error: 'IDEMPOTENT_REPLAY' });
    // A later pass finds the first attempt VALID and changes nothing: the state is final.
    expect(await resumeOnce(deps, opts)).toBe(0);
  });

  it('RC-4 ledger unreachable: unknown, then needs_reconciliation after the alert time; never failed by age', async () => {
    await expect(runOperation(crashAt('afterSubmit'), voidReq('T-1', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    const down: SupplyLedger = { ...ledger, lookup: async () => { throw new Error('UNAVAILABLE'); } };
    const downDeps = { ...deps, ledger: down };
    await markAfterRestart(downDeps, ['ops']);
    await resumeOnce(downDeps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'unknown' });
    await resumeOnce(downDeps, { ...opts, reconcileAlertMs: 0 });
    expect(await getOperation(db, id)).toMatchObject({ state: 'needs_reconciliation' });
    expect((await db.query("SELECT 1 FROM gp2_events WHERE operation_id = $1 AND kind = 'reconciliation'", [id])).rows).toHaveLength(1);
    // The ledger comes back: the attempt was VALID, so the operation takes its committed outcome.
    await until(async () => ledger.height() === 1);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'committed' });
  });

  it('RC-5 a void that commits first makes the original attempt end as voided', async () => {
    // The original (a void of T-9, signed by the reconciler) crashes before endorsement; Management then voids it.
    await expect(runOperation(crashAt('afterPrepared'), voidReq('T-9', 'k1'))).rejects.toBeInstanceOf(SimulatedCrash);
    const id = await opIdOf('k1');
    const original = await getOperation(db, id);
    const v = voidReq(id, 'kv');
    v.ledgerArgs = { ...v.ledgerArgs, targetOpType: 'VoidOperation', targetScope: { msp: 'Org1MSP', role: 'reconciler' }, targetPayloadHash: original.ledger_payload_hash };
    expect((await runOperation(deps, v)).operation.state).toBe('committed');
    await markAfterRestart(deps, ['ops']);
    await resumeOnce(deps, opts);
    expect(await getOperation(db, id)).toMatchObject({ state: 'voided', rule: 'OPERATION_VOIDED' });
  });

  it('RC-6 a held lease is respected: a second process does not drive the same operation', async () => {
    ledger.setAutoCut(false);
    deps.settings = { ...deps.settings, commitWaitMs: 20, leaseMs: 60_000 };
    const r = await runOperation(deps, voidReq('T-1', 'k1'));
    expect(r.operation.state).toBe('in_flight');
    await db.query("UPDATE operations SET lease_owner = 'other', lease_until = now() + interval '1 minute'");
    expect(await resumeOnce({ ...deps, settings: { ...deps.settings, processId: 'test-2' } }, opts)).toBe(0);
    expect(await attempts(r.operation.operationId)).toHaveLength(1);
    await ledger.cut();
  });
});

describe('P0-17 Projector and rebuild', () => {
  it('projects committed and rejected operations from full blocks and marks projection applied', async () => {
    const p = startProjector(db, ledger, { retryMs: 50 });
    await p.ready;
    const ok = await runOperation(deps, voidReq('T-1', 'k1'));
    const rej = await runOperation(deps, voidReq('T-1', 'k2'));
    await until(async () => (await getOperation(db, rej.operation.operationId)).projection_status === 'applied');
    expect((await getOperation(db, ok.operation.operationId)).projection_status).toBe('applied');
    const types = (await db.query<{ object_type: string }>('SELECT object_type FROM ledger_state ORDER BY 1')).rows.map(r => r.object_type);
    expect(types).toEqual(expect.arrayContaining(['op', 'rej', 'tx']));
    const target = (await db.query<{ value: { outcome: string } }>("SELECT value FROM ledger_state WHERE object_type = 'op' AND attributes = ARRAY['T-1']")).rows[0];
    expect(target.value.outcome).toBe('Voided');
    expect(await readCheckpoint(db)).toMatchObject({ block: 2, complete: true });
    expect((await db.query("SELECT 1 FROM gp2_events WHERE kind = 'projection'")).rows).toHaveLength(2);
    p.stop();
    const report = await rebuild(db, ledger);
    expect(report).toMatchObject({ untilBlock: 2, blocks: 2, differences: [] });
    expect(report.keys).toBeGreaterThan(3);
    // A changed projection row is found.
    await db.query(`UPDATE ledger_state SET value = '{"outcome":"Committed"}' WHERE object_type = 'op' AND attributes = ARRAY['T-1']`);
    expect((await rebuild(db, ledger)).differences).toHaveLength(1);
  });

  it('records invalid transactions without applying them', async () => {
    const p = startProjector(db, ledger, { retryMs: 50 });
    ledger.setAutoCut(false);
    const a = runOperation(deps, voidReq('T-2', 'ka')); const b = runOperation(deps, voidReq('T-2', 'kb'));
    await until(async () => (await submittedCount()) === 2);
    await ledger.cut(); ledger.setAutoCut(true);
    await Promise.all([a, b]);
    await until(async () => (await readCheckpoint(db))?.block === 2 && (await readCheckpoint(db))?.complete);
    const pe = (await db.query<{ block: string; tx_index: number; validation_code: string; applied: boolean }>('SELECT block, tx_index, validation_code, applied FROM processed_events ORDER BY block, tx_index')).rows;
    expect(pe.map(r => [Number(r.block), r.tx_index, r.validation_code, r.applied])).toEqual([[1, 0, 'VALID', true], [1, 1, 'MVCC_READ_CONFLICT', false], [2, 0, 'VALID', true]]);
    p.stop();
    expect((await rebuild(db, ledger)).differences).toEqual([]);
  });

  it('ordering guard: an older change never overwrites a newer one or revives a deleted key', async () => {
    const key = '\u0000stock\u0000SP-001\u0000LOC-CW\u0000';
    expect(await applyWriteSet(db, 'ledger_state', 5, 1, [{ key, value: '{"onHand":3}' }])).toBe(1);
    expect(await applyWriteSet(db, 'ledger_state', 5, 0, [{ key, value: '{"onHand":1}' }])).toBe(0);
    expect(await applyWriteSet(db, 'ledger_state', 6, 0, [{ key, value: null }])).toBe(1);
    expect(await applyWriteSet(db, 'ledger_state', 5, 2, [{ key, value: '{"onHand":9}' }])).toBe(0);
    const row = (await db.query<{ value: unknown; deleted_at: string | null; ledger_block: string }>('SELECT value, deleted_at, ledger_block FROM ledger_state WHERE key = $1', [pgKey(key)])).rows[0];
    expect(row.value).toBeNull(); expect(row.deleted_at).not.toBeNull(); expect(Number(row.ledger_block)).toBe(6);
    // GP1 keys and GP1 tx~ pointers are not projected.
    expect(await applyWriteSet(db, 'ledger_state', 7, 0, [{ key: 'SHP-1', value: '{}' }, { key: '\u0000tx\u0000abc\u0000', value: '{"contract":"WethaqShipment"}' }])).toBe(0);
  });

  it('resumes inside a block it did not finish, without applying a transaction twice', async () => {
    const k = (n: string) => `\u0000op\u0000${n}\u0000`;
    const txs = [0, 1, 2].map(i => ({ txIndex: i, txId: `t${i}`, code: 'VALID', writes: [{ key: k(`X-${i}`), value: `{"n":${i}}` }] }));
    await projectBlock(db, 1, txs.slice(0, 2).map(t => ({ ...t })));          // stopped after tx 1 (block not complete)
    await db.query("UPDATE event_checkpoints SET block_complete = false WHERE name = 'gp2-projector'");
    await db.query(`UPDATE ledger_state SET value = '{"n":"kept"}' WHERE key = $1`, [pgKey(k('X-1'))]);
    await projectBlock(db, 1, txs);                                            // the whole block again
    expect(await readCheckpoint(db)).toMatchObject({ block: 1, lastTxIndex: 2, complete: true });
    const vals = (await db.query<{ key: string; value: { n: unknown } }>('SELECT key, value FROM ledger_state ORDER BY key')).rows.map(r => r.value.n);
    expect(vals).toEqual([0, 'kept', 2]);
    expect((await db.query('SELECT 1 FROM processed_events')).rows).toHaveLength(3);
  });
});
