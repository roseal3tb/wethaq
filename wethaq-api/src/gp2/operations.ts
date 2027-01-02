/**
 * GP2 operation lifecycle (P0-15; API Design V1.1 §2.3-2.5, FDP-04, DESIGN_BASELINE DBC-05..12).
 *
 * TX1   one PostgreSQL transaction: INSERT operations ... ON CONFLICT (user_id, idempotency_key) DO NOTHING, with
 *       frozen ledger_args (every server-made value, approvedAt and quotaMonth included), both hashes, the holds.
 *       Same key + same HTTP payload -> the same operation (replay); other payload -> IDEMPOTENCY_KEY_REUSED.
 * drive under a lease (DBC-06): prepare (txId known) -> attempt row 'prepared' -> endorse -> submit -> 'submitted'
 *       -> wait commit_wait_ms -> 'valid' / 'invalid'. MVCC/phantom -> new attempt (new txId, same ledger_args) up
 *       to mvcc_retries. op~ in the chaincode is the business outcome (DBC-07). Nothing is ever closed by age.
 */
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Db, Queryable } from '../db.js';
import { logger } from '../logger.js';
import { sha256, stableStringify } from '../../../chaincode/shipment/src/supply/canonical.js';
import { riyadhMonth } from '../../../chaincode/shipment/src/supply/time.js';
import { EndorseError, LedgerUnavailable, type SupplyLedger } from './ledger.js';

export type Portal = 'ops' | 'unit' | 'supplier' | 'delivery';
export type OperationState = 'pending' | 'in_flight' | 'committed' | 'rejected' | 'failed' | 'unknown' | 'needs_reconciliation' | 'voided';
export const FINAL: OperationState[] = ['committed', 'rejected', 'failed', 'voided'];

export interface Gp2Settings { commitWaitMs: number; mvccRetries: number; leaseMs: number; processId: string; laneWaitMs?: number }
export const DEFAULT_SETTINGS: Gp2Settings = { commitWaitMs: 2000, mvccRetries: 1, leaseMs: 30_000, processId: `api-${process.pid}-${randomBytes(3).toString('hex')}` };

/** Test-only fault points (API-RC-1..6): a hook that throws SimulatedCrash stops the drive as a process stop would. */
export type FaultPoint = 'afterPrepared' | 'afterEndorse' | 'afterSubmit' | 'beforeStatus';
export class SimulatedCrash extends Error { constructor(point: string) { super(`simulated crash at ${point}`); } }
export interface Deps { db: Db; ledger: SupplyLedger; settings?: Partial<Gp2Settings>; faults?: Partial<Record<FaultPoint, () => void | Promise<void>>> }

export interface OperationRequest {
  userId: string;
  portal: Portal;
  idempotencyKey: string;
  /** The HTTP contract, hashed into request_payload_hash (method, route template, path parameters, body). */
  http: { method: string; route: string; params: Record<string, string>; body: unknown };
  kind: string;                    // chaincode function
  refType: string; refId: string;
  identity: string;                // Fabric role identity that signs every attempt
  ledgerArgs: Record<string, unknown>;
  dated?: boolean;
  /** The part whose stock, order or shipment this write changes: such writes are sent one after another (inLane, NFR-03). */
  lane?: string;
  holds?: { kind: 'stock' | 'quota'; partId: string; locationId: string; qty: number }[];
  /** 201 for an operation that creates a resource, 200 for an action. */
  createdStatus?: 200 | 201;
  /** Off-chain rows written in TX1 with the operation (the text behind a hash, serial numbers), before anything is sent. */
  tx1?: (q: Queryable, operationId: string) => Promise<void>;
}

/** A pending hold is informational only, not a stock reservation or a quota deduction. */
export interface PendingHold { holdId: string; kind: 'stock' | 'quota'; partId: string; locationId: string; month: string | null; qty: number }
export interface OperationRow {
  operation_id: string; user_id: string; portal: Portal; kind: string; ref_type: string; ref_id: string; fabric_identity: string;
  ledger_args: Record<string, unknown>; ledger_payload_hash: string; request_payload_hash: string; state: OperationState; rule: string | null;
  result: Record<string, unknown> | null; projection_status: string; created_at: string; resolved_at: string | null; pending_holds?: PendingHold[];
}
export interface OperationView { operationId: string; state: OperationState; ledgerStatus: OperationState; projectionStatus: string; rule?: string; result?: Record<string, unknown>; kind: string; ref: { type: string; id: string }; pendingHolds: PendingHold[] }
export const view = (r: OperationRow): OperationView => ({
  operationId: r.operation_id, state: r.state, ledgerStatus: r.state, projectionStatus: r.projection_status,
  ...(r.rule ? { rule: r.rule } : {}), ...(r.result ? { result: r.result } : {}), kind: r.kind, ref: { type: r.ref_type, id: r.ref_id }, pendingHolds: r.pending_holds ?? []
});

export class OperationError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly extra: Record<string, unknown> = {}) { super(message); }
}

/** Sortable, unique operation id (ULID layout: 48-bit time + 80-bit random, Crockford base32). */
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function newOperationId(now = Date.now()): string {
  let t = now; let time = '';
  for (let i = 0; i < 10; i++) { time = B32[t % 32] + time; t = Math.floor(t / 32); }
  const rnd = randomBytes(16); let r = '';
  for (let i = 0; i < 16; i++) r += B32[rnd[i] % 32];
  return time + r;
}

/** approvedAt in Asia/Riyadh (+03:00), as the gateway fixes it once per operation (§2.7). */
export function riyadhInstant(ms: number): string {
  return new Date(ms + 3 * 3600_000).toISOString().replace(/\.\d{3}Z$/, '+03:00');
}

/** The payload hash the chaincode keeps in op~ (WethaqSupply operation.ts): opType + every input but operationId. */
export function ledgerPayloadHash(kind: string, envelope: Record<string, unknown>): string {
  const { operationId: _omit, ...rest } = envelope;
  return sha256(stableStringify({ opType: kind, input: rest }));
}

/** Used only in reads; the outer query must scope operations and use alias o. A resolved operation never shows a pending hold. */
export const PENDING_HOLDS_SELECT = `CASE WHEN o.resolved_at IS NOT NULL THEN '[]'::jsonb ELSE COALESCE(
  (SELECT jsonb_agg(jsonb_build_object('holdId', h.hold_id::text, 'kind', h.kind, 'partId', h.part_id,
    'locationId', h.location_id, 'month', h.month, 'qty', h.qty) ORDER BY h.hold_id)
    FROM holds h WHERE h.operation_id = o.operation_id AND h.state = 'pending'), '[]'::jsonb) END AS pending_holds`;
const SELECT = `SELECT operation_id, user_id, portal, kind, ref_type, ref_id, fabric_identity, ledger_args, ledger_payload_hash, request_payload_hash, state, rule, result, projection_status, created_at, resolved_at, ${PENDING_HOLDS_SELECT} FROM operations o`;
export const getOperation = async (q: Queryable, id: string) => (await q.query<OperationRow>(`${SELECT} WHERE operation_id = $1`, [id])).rows[0];

export async function notice(q: Queryable, row: Pick<OperationRow, 'operation_id' | 'portal' | 'user_id'>, kind: string, payload: Record<string, unknown>) {
  await q.query('INSERT INTO gp2_events (portal, user_id, operation_id, kind, payload) VALUES ($1, $2, $3, $4, $5)', [row.portal, row.user_id, row.operation_id, kind, JSON.stringify(payload)]);
}

/** Moves an operation to a state, releasing its holds when the state is final, and announces it. */
export async function setState(q: Queryable, id: string, state: OperationState, extra: { rule?: string | null; result?: Record<string, unknown> | null } = {}) {
  const final = FINAL.includes(state);
  const row = (await q.query<OperationRow>(`UPDATE operations SET state = $2, rule = CASE WHEN $5 AND rule = 'ACTOR_ACCESS_REVOKED' THEN $3 ELSE COALESCE($3, rule) END, result = COALESCE($4, result),
      resolved_at = CASE WHEN $5 THEN COALESCE(resolved_at, now()) ELSE NULL END
    WHERE operation_id = $1 AND state NOT IN ('committed', 'rejected', 'failed', 'voided') RETURNING *`,
  [id, state, extra.rule ?? null, extra.result ? JSON.stringify(extra.result) : null, final])).rows[0];
  if (!row) return;                                           // already final (DBC-07): a late outcome changes nothing
  if (final) {
    // A committed operation's holds are replaced by the projected values; the others are released.
    await q.query(`UPDATE holds SET state = $2, resolved_at = now() WHERE operation_id = $1 AND state = 'pending'`, [id, state === 'committed' ? 'replaced' : 'released']);
  }
  await notice(q, row, 'operation', { state, rule: row.rule ?? undefined, projectionStatus: row.projection_status });
}

/** TX1, then drive. Returns the operation as the HTTP response should show it. */
export async function runOperation(deps: Deps, req: OperationRequest): Promise<{ status: number; replayed: boolean; operation: OperationView }> {
  const requestPayloadHash = sha256(stableStringify(req.http));
  const now = Date.now();
  const operationId = newOperationId(now);
  const dated = req.dated ? { approvedAt: riyadhInstant(now), quotaMonth: riyadhMonth(now) } : null;
  // A dated operation carries the gateway's approvedAt and its Asia/Riyadh quota month, fixed here for every attempt.
  const envelope = { ...req.ledgerArgs, ...(dated ? { approvedAt: dated.approvedAt, quotaMonth: dated.quotaMonth } : {}), operationId, actorId: req.userId };
  const inserted = await deps.db.transaction(async q => {
    const row = (await q.query<{ operation_id: string }>(`INSERT INTO operations (operation_id, user_id, idempotency_key, request_payload_hash, portal, kind, ref_type, ref_id,
        fabric_identity, ledger_args, ledger_payload_hash, approved_at, quota_month)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING operation_id`,
    [operationId, req.userId, req.idempotencyKey, requestPayloadHash, req.portal, req.kind, req.refType, req.refId, req.identity,
      JSON.stringify(envelope), ledgerPayloadHash(req.kind, envelope), dated?.approvedAt ?? null, dated?.quotaMonth ?? null])).rows[0];
    if (!row) return false;
    await req.tx1?.(q, operationId);
    for (const h of req.holds ?? []) {
      await q.query('INSERT INTO holds (operation_id, kind, part_id, location_id, month, qty) VALUES ($1, $2, $3, $4, $5, $6)',
        [operationId, h.kind, h.partId, h.locationId, h.kind === 'quota' ? dated?.quotaMonth ?? riyadhMonth(now) : null, h.qty]);
    }
    await notice(q, { operation_id: operationId, portal: req.portal, user_id: req.userId }, 'operation', { state: 'pending' });
    return true;
  });
  if (!inserted) {
    const existing = (await deps.db.query<OperationRow>(`${SELECT} WHERE user_id = $1 AND idempotency_key = $2`, [req.userId, req.idempotencyKey])).rows[0];
    if (existing.request_payload_hash !== requestPayloadHash) {
      throw new OperationError(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request', { operationId: existing.operation_id });
    }
    return { status: httpStatus(existing, req.createdStatus), replayed: true, operation: view(existing) };
  }
  await inLane(deps.db, req.lane, () => drive(deps, operationId), deps.settings?.laneWaitMs);
  const row = await getOperation(deps.db, operationId);
  return { status: httpStatus(row, req.createdStatus), replayed: false, operation: view(row) };
}

const lanes = new WeakMap<Db, Map<string, Promise<void>>>();
/** How long a write waits for the earlier writes to its part before it is sent anyway. */
const LANE_WAIT_MS = 10_000;
/**
 * Sends the writes to one part in arrival order (NFR-03). Of several writes to one ledger key only one is valid per block;
 * the others are refused by the peers and sent again, and with short blocks some run out of attempts (CONCURRENT_UPDATE).
 * Sent in turn, each is normally valid the first time. This only paces one API process: it is not a lock and no rule
 * depends on it. The ledger's own conflict check still decides, also for another process, the Resumer, or a write that waited too long.
 */
async function inLane(db: Db, part: string | undefined, work: () => Promise<void>, waitMs = LANE_WAIT_MS): Promise<void> {
  if (!part) return work();
  const mine = lanes.get(db) ?? new Map<string, Promise<void>>();
  lanes.set(db, mine);
  const before = mine.get(part);
  let done!: () => void;
  const finished = new Promise<void>(res => { done = res; });
  const tail = Promise.all([before, finished]).then(() => undefined);
  mine.set(part, tail);
  try {
    if (before) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([before, new Promise<void>(res => { timer = setTimeout(res, waitMs); })]);
      clearTimeout(timer);
    }
    await work();
  } finally {
    done();
    if (mine.get(part) === tail) mine.delete(part);
  }
}

/** HTTP status for an operation's current state (API Design V1.1 §2.4 and §2.5). */
export function httpStatus(row: Pick<OperationRow, 'state' | 'rule'>, created: 200 | 201 = 200): number {
  switch (row.state) {
    case 'committed': return created;
    case 'rejected': return ruleStatus(row.rule ?? '');
    case 'voided': return 409;
    case 'failed': return row.rule === 'LEDGER_UNAVAILABLE' ? 503 : row.rule === 'CONCURRENT_UPDATE' || row.rule === 'OPERATION_CONFLICT' || row.rule === 'OPERATION_VOIDED' ? 409 : row.rule === 'INVALID_INPUT' ? 400 : row.rule === 'UNAUTHORIZED_IDENTITY' || row.rule === 'ACCESS_DENIED' ? 403 : 500;
    default: return 202;
  }
}
export function ruleStatus(rule: string): number {
  if (rule === 'SOD_VIOLATION') return 403;
  if (rule === 'NOT_FOUND_OR_OUT_OF_SCOPE') return 404;
  if (['OperationAlreadyResolved', 'INVALID_STATE', 'ALREADY_EXISTS', 'PENDING_CANCELLATION', 'NeedNoLongerRequired',
    'InvalidState', 'RequestExists', 'PendingCancellation', 'StockAlreadyInitialized', 'WarehouseNotConfigured', 'ShipmentExists', 'NothingToAllocate',
    'NeedExists', 'AlertAlreadyConverted', 'PurchaseOrderExists', 'ReceiptExists', 'DiscrepancyExists', 'InvalidTransition', 'QuantityChanged', 'CarrierChanged'].includes(rule)) return 409;
  return 422;
}

const ACCESS_REVOKED = 'ACTOR_ACCESS_REVOKED';

/**
 * DBC-11: the saved signing identity is not a perpetual grant. Check current account, portal, role and scope
 * against the same signer naming/mapping used by the portal routes. The reconciler is a Management-only signer.
 * Once blocked, only an authoritative ledger outcome or void can resolve this operation; reactivation alone
 * does not authorize replay of the old intent.
 */
export async function blockRevokedActor(deps: Deps, op: OperationRow): Promise<boolean> {
  const authorized = op.rule !== ACCESS_REVOKED && (await deps.db.query(`SELECT 1
    FROM users u JOIN user_roles ur ON ur.user_id = u.user_id
    LEFT JOIN suppliers s ON s.supplier_id = u.supplier_id
    LEFT JOIN carriers c ON c.carrier_id = u.carrier_id
    WHERE u.user_id = $1 AND u.active AND u.portal = $2 AND (
      (ur.role = 'Management' AND $3 IN ('wq-management', 'wq-reconciler')) OR
      (ur.role = 'Warehouse' AND $3 = 'wq-warehouse') OR
      (ur.role = 'Procurement' AND $3 = 'wq-procurement') OR
      (ur.role = 'Requester' AND $3 = 'wq-requester-' || u.location_id) OR
      (ur.role = 'Receiver' AND $3 = 'wq-receiver-' || u.location_id) OR
      (ur.role = 'Supplier' AND s.active AND $3 = s.fabric_identity) OR
      (ur.role = 'Delivery' AND c.active AND $3 = c.fabric_identity)
    )`, [op.user_id, op.portal, op.fabric_identity])).rows.length > 0;
  if (authorized) return false;
  if (op.state !== 'needs_reconciliation' || op.rule !== ACCESS_REVOKED) {
    await setState(deps.db, op.operation_id, 'needs_reconciliation', { rule: ACCESS_REVOKED });
    await notice(deps.db, op, 'reconciliation', { state: 'needs_reconciliation', rule: ACCESS_REVOKED });
  }
  return true;
}

async function fault(deps: Deps, point: FaultPoint) { await deps.faults?.[point]?.(); }

/** Takes the operation's lease, or returns false if another process holds it (DBC-06). */
export async function lease(deps: Deps, id: string, s: Gp2Settings): Promise<boolean> {
  return (await deps.db.query(`UPDATE operations SET lease_owner = $2, lease_until = now() + ($3 || ' milliseconds')::interval
    WHERE operation_id = $1 AND resolved_at IS NULL AND (lease_until IS NULL OR lease_until < now() OR lease_owner = $2) RETURNING operation_id`,
  [id, s.processId, String(s.leaseMs)])).rows.length === 1;
}
// Renew only a lease this driver still owns; never continue after losing it while waiting to retry.
const renew = async (deps: Deps, id: string, s: Gp2Settings) => (await deps.db.query(`UPDATE operations SET lease_until = now() + ($3 || ' milliseconds')::interval
  WHERE operation_id = $1 AND lease_owner = $2 AND lease_until > now() AND resolved_at IS NULL RETURNING operation_id`, [id, s.processId, String(s.leaseMs)])).rows.length === 1;
const unlease = (deps: Deps, id: string, s: Gp2Settings) => deps.db.query('UPDATE operations SET lease_owner = NULL, lease_until = NULL WHERE operation_id = $1 AND lease_owner = $2', [id, s.processId]);

/**
 * Sends attempts for one operation until it has an outcome, is waiting for a commit status, or needs the Resumer.
 * Every attempt sends the frozen ledger_args unchanged with a new txId (DBC-12).
 */
export async function drive(deps: Deps, id: string): Promise<void> {
  const s = { ...DEFAULT_SETTINGS, ...deps.settings };
  if (!(await lease(deps, id, s))) return;
  let crashed = false;
  try {
    for (;;) {
      const op = await getOperation(deps.db, id);
      if (FINAL.includes(op.state)) return;
      if (!(await renew(deps, id, s))) return;
      if (await blockRevokedActor(deps, op)) return;
      // Each operation gets mvcc_retries new attempts after a concurrency conflict, across restarts too.
      const conflicts = (await deps.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM operation_attempts WHERE operation_id = $1 AND state = 'invalid' AND validation_code IN ('MVCC_READ_CONFLICT', 'PHANTOM_READ_CONFLICT')`, [id])).rows[0].n;
      // Pre-submit mismatches are separate from block validation conflicts; persisted diagnostics survive restart.
      const mismatches = (await deps.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM operation_attempts WHERE operation_id = $1 AND state = 'endorse_failed' AND error LIKE 'ENDORSEMENT_MISMATCH:%'`, [id])).rows[0].n;
      const mismatchRetries = Math.min(2, s.mvccRetries);
      if (conflicts > s.mvccRetries || mismatches > mismatchRetries) {
        await conflictExhausted(deps, id); return;
      }
      const attemptNo = ((await deps.db.query<{ n: number }>('SELECT COALESCE(max(attempt_no), 0)::int AS n FROM operation_attempts WHERE operation_id = $1', [id])).rows[0].n) + 1;
      let attempt;
      try { attempt = await deps.ledger.prepare(op.fabric_identity, op.kind, [JSON.stringify(op.ledger_args)]); } catch (err) {
        return await notSent(deps, id, err);
      }
      await deps.db.query(`INSERT INTO operation_attempts (tx_id, operation_id, attempt_no, state) VALUES ($1, $2, $3, 'prepared')`, [attempt.txId, id, attemptNo]);
      await deps.db.query(`UPDATE operations SET state = 'in_flight' WHERE operation_id = $1 AND state IN ('pending', 'unknown', 'needs_reconciliation')`, [id]);
      await fault(deps, 'afterPrepared');
      let resultText: string;
      try { resultText = await attempt.endorse(); } catch (err) {
        if (err instanceof EndorseError) {
          await deps.db.query(`UPDATE operation_attempts SET state = 'endorse_failed', error = $2, updated_at = now() WHERE tx_id = $1`, [attempt.txId, (err.code === 'ENDORSEMENT_MISMATCH' ? 'ENDORSEMENT_MISMATCH: ' + err.message : err.message).slice(0, 2000)]);
          if (err.code === 'ENDORSEMENT_MISMATCH') {
            // No submit was invoked. Record a distinct diagnostic, not a made-up block validation code.
            const last = mismatches >= mismatchRetries;
            (last ? logger.error : logger.warn)(last ? 'gp2_endorsement_divergence' : 'gp2_endorsement_retry',
              { operationId: id, fn: op.kind, txId: attempt.txId, mismatches: mismatches + 1, retriesLeft: Math.max(0, mismatchRetries - mismatches), reason: 'ProposalResponsePayloads do not match', submitted: false });
            if (mismatches < mismatchRetries) {
              // Fresh proposal/txId, identical operationId and frozen ledger_args. Short jitter avoids a synchronized retry.
              await delay(75 * (mismatches + 1) + Math.floor(Math.random() * 75));
            }
            continue; // durable budget check and lease renewal before retrying
          }
          // The chaincode threw: nothing reached the orderer. OPERATION_VOIDED means the operation was voided earlier.
          await setState(deps.db, id, err.code === 'OPERATION_VOIDED' ? 'voided' : 'failed', { rule: err.code });
          return;
        }
        await deps.db.query(`UPDATE operation_attempts SET state = 'not_sent', error = $2, updated_at = now() WHERE tx_id = $1`, [attempt.txId, String((err as Error).message).slice(0, 2000)]);
        return await notSent(deps, id, err);
      }
      await fault(deps, 'afterEndorse');
      const result = JSON.parse(resultText) as { outcome: 'Committed' | 'Rejected'; rule?: string; replay?: boolean; result?: Record<string, unknown>; detail?: Record<string, unknown> };
      if (result.replay) {
        // op~ already holds the outcome of an earlier attempt: it is the answer, and this attempt need not be sent.
        await deps.db.query(`UPDATE operation_attempts SET state = 'not_sent', error = 'IDEMPOTENT_REPLAY', updated_at = now() WHERE tx_id = $1`, [attempt.txId]);
        await setState(deps.db, id, result.outcome === 'Committed' ? 'committed' : 'rejected', { rule: result.rule ?? null });
        return;
      }
      // Permission may have changed during endorsement. This attempt has not been submitted yet.
      if (await blockRevokedActor(deps, op)) {
        await deps.db.query(`UPDATE operation_attempts SET state = 'not_sent', error = $2, updated_at = now() WHERE tx_id = $1`, [attempt.txId, ACCESS_REVOKED]);
        return;
      }
      try { await attempt.submit(); } catch (err) {
        // The envelope may have reached the orderer: the outcome is unknown until the ledger says (never 'failed').
        await deps.db.query(`UPDATE operation_attempts SET state = 'possibly_submitted', error = $2, updated_at = now() WHERE tx_id = $1`, [attempt.txId, String((err as Error).message).slice(0, 2000)]);
        await setState(deps.db, id, 'unknown');
        return;
      }
      await deps.db.query(`UPDATE operation_attempts SET state = 'submitted', updated_at = now() WHERE tx_id = $1`, [attempt.txId]);
      await fault(deps, 'afterSubmit');
      await fault(deps, 'beforeStatus');
      const status = await attempt.status(s.commitWaitMs);
      if (!status) return;                                    // still in flight: 202, the Resumer follows it up
      const valid = status.code === 'VALID';
      await deps.db.query(`UPDATE operation_attempts SET state = $2, validation_code = $3, block = $4, updated_at = now() WHERE tx_id = $1`,
        [attempt.txId, valid ? 'valid' : 'invalid', status.code, status.block]);
      if (valid) {
        await setState(deps.db, id, result.outcome === 'Committed' ? 'committed' : 'rejected', { rule: result.rule ?? null, result: result.result ?? result.detail ?? null });
        return;
      }
      if (status.code !== 'MVCC_READ_CONFLICT' && status.code !== 'PHANTOM_READ_CONFLICT') {
        // Another validation failure (endorsement policy, bad signature...): the attempt changed nothing.
        await setState(deps.db, id, 'failed', { rule: status.code });
        return;
      }
    }
  } catch (err) {
    if (err instanceof SimulatedCrash) { crashed = true; throw err; }
    logger.error('gp2_operation_drive_failed', { operationId: id, error: String(err) });
    throw err;
  } finally {
    // A simulated crash leaves the lease to expire, as a stopped process would.
    if (!crashed) await unlease(deps, id, s).catch(() => undefined);
  }
}

/** Exhaustion must not conceal an earlier possibly submitted transaction (DBC-08). */
async function conflictExhausted(deps: Deps, id: string) {
  const unresolved = (await deps.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM operation_attempts WHERE operation_id = $1 AND state IN ('prepared', 'submitted', 'possibly_submitted', 'valid')`, [id])).rows[0].n;
  if (unresolved) { await setState(deps.db, id, 'unknown'); return; }
  await setState(deps.db, id, 'failed', { rule: 'CONCURRENT_UPDATE' });
}

/** An error before anything was sent, in this live process: failed only if no earlier attempt may have been sent (DBC-08). */
async function notSent(deps: Deps, id: string, err: unknown) {
  const open = (await deps.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM operation_attempts WHERE operation_id = $1 AND state IN ('submitted', 'possibly_submitted', 'valid')`, [id])).rows[0].n;
  if (open) { await setState(deps.db, id, 'unknown'); return; }
  await setState(deps.db, id, 'failed', { rule: err instanceof LedgerUnavailable ? 'LEDGER_UNAVAILABLE' : 'INTERNAL' });
}
