/**
 * The Resumer (P0-16; FDP-04 §3, DESIGN_BASELINE DBC-05..12). Runs in each portal's API process for that portal's
 * operations only (DBC-05), because only that process holds the organization's identity.
 *
 * After a restart every attempt left 'prepared' or 'submitted' becomes 'possibly_submitted': an attempt that was
 * not seen to fail inside the live process may have been sent. Then, for each open operation:
 *   1. ask the ledger about every recorded txId. A VALID one -> the outcome is op~ (GetOperation), applied once.
 *   2. none found -> a new attempt with the same operationId and ledger_args and a new txId. Safe: if an earlier
 *      attempt committed, the new one reads op~ and replays; if both are in flight, op~ lets only one commit.
 *   3. the ledger cannot be reached -> 'unknown', the hold stays; after reconcile_alert_ms -> 'needs_reconciliation'.
 * A revoked user/role/scope (DBC-11) is never resent; earlier attempts are still looked up.
 * Nothing is ever closed because of its age or a block height; only a committed VoidOperation or a known outcome.
 */
import { logger } from '../logger.js';
import { blockRevokedActor, drive, getOperation, lease, notice, setState, DEFAULT_SETTINGS, type Deps, type OperationState, type Portal } from './operations.js';

export interface ResumerOptions {
  portals: Portal[]; reconcileAlertMs: number;
  /** Runs before each pass, e.g. the ops gateway queuing ContinueAllocation after AllocationPending (P2-03). */
  beforePass?: () => Promise<unknown>;
}

export async function markAfterRestart(deps: Deps, portals: Portal[]): Promise<number> {
  const rows = (await deps.db.query(`UPDATE operation_attempts a SET state = 'possibly_submitted', updated_at = now()
    FROM operations o WHERE a.operation_id = o.operation_id AND o.portal = ANY($1) AND o.resolved_at IS NULL AND a.state IN ('prepared', 'submitted')
    RETURNING a.tx_id`, [portals])).rows;
  // A process that stopped cannot hold a lease any longer.
  await deps.db.query(`UPDATE operations SET lease_owner = NULL, lease_until = NULL WHERE portal = ANY($1) AND resolved_at IS NULL`, [portals]);
  return rows.length;
}

const OUTCOME: Record<string, OperationState> = { Committed: 'committed', Rejected: 'rejected', Voided: 'voided' };

/** One pass over the open operations of the given portals. Returns how many it resolved or resent. */
export async function resumeOnce(deps: Deps, opts: ResumerOptions): Promise<number> {
  const open = (await deps.db.query<{ operation_id: string }>(`SELECT operation_id FROM operations
    WHERE portal = ANY($1) AND resolved_at IS NULL AND (lease_until IS NULL OR lease_until < now()) ORDER BY created_at`, [opts.portals])).rows;
  let handled = 0;
  for (const { operation_id: id } of open) if (await resumeOne(deps, id, opts.reconcileAlertMs)) handled++;
  return handled;
}

/**
 * Follows up one open operation (also the Management "check" action, API Design §6). Returns false if it is final
 * or another process holds its lease.
 */
export async function resumeOne(deps: Deps, id: string, reconcileAlertMs: number): Promise<boolean> {
  const s = { ...DEFAULT_SETTINGS, ...deps.settings };
  {
    if (!(await lease(deps, id, s))) return false;
    const op = await getOperation(deps.db, id);
    if (!op || op.resolved_at) { await release(deps, id, s.processId); return false; }
    const attempts = (await deps.db.query<{ tx_id: string }>(`SELECT tx_id FROM operation_attempts WHERE operation_id = $1 AND state IN ('prepared', 'submitted', 'possibly_submitted', 'valid') ORDER BY attempt_no`, [id])).rows;
    let validTx: string | null = null; let unreachable = false;
    for (const a of attempts) {
      try {
        const found = await deps.ledger.lookup(a.tx_id);
        if (!found.found) continue;
        await deps.db.query(`UPDATE operation_attempts SET state = $2, validation_code = $3, block = $4, tx_index = $5, updated_at = now() WHERE tx_id = $1`,
          [a.tx_id, found.code === 'VALID' ? 'valid' : 'invalid', found.code, found.block ?? null, found.txIndex ?? null]);
        if (found.code === 'VALID') validTx = a.tx_id;
      } catch (err) { unreachable = true; logger.warn('gp2_resumer_lookup_failed', { operationId: id, error: String(err) }); break; }
    }
    if (validTx) {
      try {
        const rec = JSON.parse(await deps.ledger.evaluate(op.fabric_identity, 'GetOperation', [id])) as { outcome: string; rule?: string };
        await setState(deps.db, id, OUTCOME[rec.outcome] ?? 'unknown', { rule: rec.rule ?? null });
      } catch (err) {
        logger.warn('gp2_resumer_outcome_failed', { operationId: id, error: String(err) });
        await blockRevokedActor(deps, op);
      }
      await release(deps, id, s.processId); return true;
    }
    // Check the current grant even when the ledger is unreachable: a revoked actor cannot be retried.
    if (await blockRevokedActor(deps, op)) {
      await release(deps, id, s.processId); return true;
    }
    if (unreachable) {
      const late = Date.now() - new Date(op.created_at).getTime() > reconcileAlertMs;
      await setState(deps.db, id, late ? 'needs_reconciliation' : 'unknown');
      if (late && op.state !== 'needs_reconciliation') await notice(deps.db, op, 'reconciliation', { state: 'needs_reconciliation' });
      await release(deps, id, s.processId); return true;
    }
    // No attempt is known to the ledger: send a new one with the same ledger_args (drive takes the lease again).
    await release(deps, id, s.processId);
    await drive(deps, id);
    return true;
  }
}

const release = (deps: Deps, id: string, owner: string) => deps.db.query('UPDATE operations SET lease_owner = NULL, lease_until = NULL WHERE operation_id = $1 AND lease_owner = $2', [id, owner]);

/** Starts the Resumer for this process's portals: a restart pass, then one pass every intervalMs. */
export function startResumer(deps: Deps, opts: ResumerOptions & { intervalMs: number }) {
  let timer: NodeJS.Timeout | undefined; let stopped = false; let running = false;
  const pass = async () => {
    if (running || stopped) return; running = true;
    // A failing beforePass (the automatic ContinueAllocation) must not stop the follow-up of open operations.
    try { await opts.beforePass?.(); } catch (err) { logger.error('gp2_resumer_before_pass_failed', { error: String(err) }); }
    try { await resumeOnce(deps, opts); } catch (err) { logger.error('gp2_resumer_pass_failed', { error: String(err) }); } finally { running = false; }
  };
  const ready = markAfterRestart(deps, opts.portals).then(n => { if (n) logger.info('gp2_resumer_restart', { possiblySubmitted: n }); return pass(); });
  if (opts.intervalMs > 0) { timer = setInterval(() => { void pass(); }, opts.intervalMs); timer.unref?.(); }
  return { ready, pass, stop() { stopped = true; if (timer) clearInterval(timer); } };
}
