/**
 * The fixed prelude and closing of every GP2 write function (Chaincode Design V1.2 §2.3, §2.4, §7; DBC-09).
 *
 *   1. input      one JSON envelope checked against the function's schema      -> throw INVALID_INPUT
 *   2. identity   MSP + wq.role + scope from the certificate                   -> throw UNAUTHORIZED_IDENTITY
 *   3. op~        read op~operationId first; bound to type, actor, scope and payload hash:
 *                 same everything -> return the recorded outcome (IDEMPOTENT_REPLAY, nothing written)
 *                 other identity or actor -> throw ACCESS_DENIED; other type or payload -> throw OPERATION_CONFLICT;
 *                 voided -> throw OPERATION_VOIDED
 *   4. time       dated functions: |approvedAt - txTimestamp| <= max_clock_skew_s  -> recorded StaleOperation
 *   5. rules      the function decides; a violation is a recorded business rejection that writes ONLY
 *                 op~ (Rejected), rej~ and one OperationRejected event, never an operational key
 *   6. write      all reads and writes through TxState, then invariants, then one flush in key order
 *   7. close      op~ (Committed), rec~ref~txId, tx~txId and one event carrying every change
 */
import type { SupplyCtx } from './ctx';
import { sha256, stableStringify } from './canonical';
import { WqError } from './errors';
import { authorize, callerScope, sameScope, type Grant, type Scope } from './identity';
import { isIdentifier, parseEnvelope, type Schema } from './schema';
import { DEFAULT_MAX_CLOCK_SKEW_S, parseInstant, txTimeMs } from './time';
import { TxState, type LedgerChange } from './txstate';

/** DBC-33: the attribution of an automatic shortfall need. No caller may act under this id (runWrite). */
export const SYSTEM_ACTOR = 'system';
const isSystemActor = (v: string) => v.toLowerCase() === SYSTEM_ACTOR;
/** A recorded employee actor id: the actorId format, and never the system actor (any case). Accounts may since have left. */
export const isEmployeeActorId = (v: unknown): v is string => isIdentifier(v) && !isSystemActor(v);

export type Outcome = 'Committed' | 'Rejected' | 'Voided';

/** op~operationId: the one business outcome of an operation (DBC-07: the source of truth for the gateway). */
export interface OperationRecord {
  opType: string;
  actorId?: string;          // absent on an operation voided before it ran (the void knows only its scope)
  scope: Scope;
  payloadHash: string;
  outcome: Outcome;
  rule?: string;
  txId: string;
  txTimestamp: string;
  refHash: string;
  voidedBy?: string;
  reasonHash?: string;
}

/** What a function's rules decide: a recorded business rejection, or success (its writes are in the TxState). */
export type Decision = { reject: string; detail?: Record<string, unknown> } | { result?: Record<string, unknown> };

export interface OpContext {
  ctx: SupplyCtx;
  scope: Scope;
  txId: string;
  txTimeMs: number;
  operationId: string;
  actorId: string;
}

export interface WriteSpec<I> {
  fn: string;
  /** Event name on success; OperationRejected on a business rejection. */
  event: string;
  grants: Grant[];
  schema: Schema;
  /** The envelope carries approvedAt, which must be within max_clock_skew_s of the proposal time. */
  dated?: boolean;
  /** The object the operation is about: hashed into op~ and rej~, and the ref of rec~ref~txId. */
  ref(input: I): string;
  execute(tx: TxState, input: I, op: OpContext): Promise<Decision>;
}

export interface WriteResult {
  operationId: string;
  txId: string;
  outcome: Outcome;
  rule?: string;
  replay?: boolean;
  result?: Record<string, unknown>;
  detail?: Record<string, unknown>;
}

/** Cross-function invariants (INV-1..10), registered by the modules that own the keys. Run before every flush. */
const invariantChecks: ((tx: TxState, changes: LedgerChange[]) => Promise<void> | void)[] = [];
export function registerInvariant(check: (tx: TxState, changes: LedgerChange[]) => Promise<void> | void) { invariantChecks.push(check); }

export const opKey = (tx: TxState, operationId: string) => tx.key('op', [operationId]);

export async function maxClockSkewS(tx: TxState): Promise<number> {
  const cfg = await tx.get<{ value: number }>(tx.key('cfg', ['max_clock_skew_s']));
  return cfg && Number.isSafeInteger(cfg.value) && cfg.value > 0 ? cfg.value : DEFAULT_MAX_CLOCK_SKEW_S;
}

export async function runWrite<I>(ctx: SupplyCtx, spec: WriteSpec<I>, envelope: string): Promise<string> {
  // 1-2. input, then identity (nothing is read from the ledger before both pass)
  const input = parseEnvelope<I>(envelope, spec.schema);
  const scope = callerScope(ctx);
  authorize(scope, spec.grants, spec.fn);
  const { operationId, actorId } = input;
  // DBC-33: 'system' marks needs the chaincode raised itself; no caller may act under it (any letter case).
  if (isSystemActor(actorId)) throw new WqError('INVALID_INPUT', 'actorId may not be the system actor');
  const { operationId: _omit, ...rest } = input as Record<string, unknown>;
  const payloadHash = sha256(stableStringify({ opType: spec.fn, input: rest }));
  const txId = ctx.stub.getTxID(); const now = txTimeMs(ctx);
  const txTimestamp = new Date(now).toISOString();
  const refHash = sha256(spec.ref(input));

  // 3. op~ first: replay, conflict, access denied or voided
  const tx = new TxState(ctx.stub);
  const existing = await tx.get<OperationRecord>(opKey(tx, operationId));
  if (existing) {
    if (!sameScope(existing.scope, scope) || (existing.actorId !== undefined && existing.actorId !== actorId)) throw new WqError('ACCESS_DENIED');
    if (existing.opType !== spec.fn || existing.payloadHash !== payloadHash) throw new WqError('OPERATION_CONFLICT', `operation ${operationId} was recorded with another type or payload`);
    if (existing.outcome === 'Voided') throw new WqError('OPERATION_VOIDED', `operation ${operationId} was voided`);
    return stableStringify({ operationId, txId: existing.txId, outcome: existing.outcome, rule: existing.rule, replay: true } satisfies WriteResult);
  }
  const base = { opType: spec.fn, actorId, scope, payloadHash, txId, txTimestamp, refHash };
  const op: OpContext = { ctx, scope, txId, txTimeMs: now, operationId, actorId };

  // 4. time, after the replay check (a retried committed operation is never rejected for its age)
  let decision: Decision;
  if (spec.dated) {
    const approvedAt = parseInstant((input as { approvedAt?: string }).approvedAt ?? '');
    if (approvedAt === null) throw new WqError('INVALID_INPUT', 'approvedAt must be an ISO-8601 instant with an offset');
    decision = Math.abs(approvedAt - now) > (await maxClockSkewS(tx)) * 1000 ? { reject: 'StaleOperation' } : await spec.execute(tx, input, op);
  } else {
    decision = await spec.execute(tx, input, op);
  }

  // 5. business rejection: a fresh state, so nothing the rules may have staged is written
  if ('reject' in decision) {
    const rej = new TxState(ctx.stub);
    rej.put(opKey(rej, operationId), { ...base, outcome: 'Rejected', rule: decision.reject } satisfies OperationRecord);
    rej.put(rej.key('rej', [operationId]), { fn: spec.fn, rule: decision.reject, refHash, actorId, scope, txId });
    const changes = await rej.flush();
    ctx.stub.setEvent('OperationRejected', Buffer.from(stableStringify({ operationId, txId, fn: spec.fn, outcome: 'Rejected', rule: decision.reject, changes })));
    return stableStringify({ operationId, txId, outcome: 'Rejected', rule: decision.reject, detail: decision.detail } satisfies WriteResult);
  }

  // 6-7. invariants on the final values, then op~, rec~, tx~ and one flush
  for (const check of invariantChecks) await check(tx, tx.changes());
  const ref = spec.ref(input);
  tx.put(opKey(tx, operationId), { ...base, outcome: 'Committed' } satisfies OperationRecord);
  tx.put(tx.key('rec', [ref, txId]), { fn: spec.fn, operationId, actorId, scope, outcome: 'Committed', txId, txTimestamp });
  tx.put(tx.key('tx', [txId]), { ref, fn: spec.fn, contract: 'WethaqSupply' });
  const changes = await tx.flush();
  ctx.stub.setEvent(spec.event, Buffer.from(stableStringify({ operationId, txId, fn: spec.fn, actorId, outcome: 'Committed', changes })));
  return stableStringify({ operationId, txId, outcome: 'Committed', result: decision.result } satisfies WriteResult);
}
