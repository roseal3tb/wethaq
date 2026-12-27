/**
 * Projector health (WA-19): is the PostgreSQL projection following the ledger? A projector that fails on one block
 * retries it for ever and every later block waits, so the screens stop changing while the ledger still commits. This
 * compares the projector's checkpoint with the last block on the ledger. Behind is normal for a moment; behind (or
 * ahead: the two were restored from different points) with no progress for stallMs is a stalled projection. It is
 * logged once as an error (gp2_projector_stalled) and turns GET /api/health/ready to 503.
 */
import type { Db } from '../db.js';
import { logger } from '../logger.js';
import type { SupplyLedger } from './ledger.js';
import { readCheckpoint } from './projector.js';

export interface ProjectorHealth {
  ok: boolean; detail: string;
  /** The last block applied to PostgreSQL and the last block on the ledger (null: the ledger did not answer). */
  projectedBlock: number | null; ledgerBlock: number | null;
  /** ledgerBlock - projectedBlock; negative when the database is ahead of the ledger. */
  lagBlocks: number | null;
  noProgressSince: string | null; lastError: string | null;
}

interface ProjectorState { lastError: string | null }

export function watchProjector(db: Db, ledger: Pick<SupplyLedger, 'lastBlock'>, state: ProjectorState, { stallMs = 30_000, intervalMs = 10_000, now = Date.now } = {}) {
  let since: number | null = null; let lastProjected: number | null = null; let stalled = false;

  async function check(): Promise<ProjectorHealth> {
    // The checkpoint is read first, so a block committed between the two reads can only make the lag larger, not negative.
    const cp = await readCheckpoint(db);
    const projected = cp ? (cp.complete ? cp.block : cp.block - 1) : -1;
    const last = await ledger.lastBlock().catch(() => null);          // the ledger's own health is reported separately
    const lag = last === null ? null : last - projected;
    if (lag === 0) since = null;
    else if (lag !== null && (since === null || projected !== lastProjected)) since = now();
    lastProjected = projected;
    const waitedMs = since === null ? 0 : now() - since;
    const isStalled = lag !== null && lag !== 0 && waitedMs >= stallMs;
    const seconds = Math.round(waitedMs / 1000);
    const detail = lag === null ? 'The ledger height is not known now'
      : lag === 0 ? 'The database follows the ledger'
      : !isStalled ? `Applying blocks (${lag} to go)`
      : lag > 0 ? `Stopped before block ${projected + 1} for ${seconds} s; ${lag} block(s) wait. New operations stay "pending" until it continues`
      : `The database is ${-lag} block(s) ahead of the ledger: they were not restored from the same point`;
    if (isStalled && !stalled) logger.error('gp2_projector_stalled', { projectedBlock: projected, ledgerBlock: last, lagBlocks: lag, seconds, error: state.lastError });
    if (!isStalled && stalled && lag !== null) logger.info('gp2_projector_recovered', { projectedBlock: projected, ledgerBlock: last });
    if (lag !== null) stalled = isStalled;
    return {
      ok: !isStalled, detail, projectedBlock: projected < 0 ? null : projected, ledgerBlock: last === null || last < 0 ? null : last, lagBlocks: lag,
      noProgressSince: since === null ? null : new Date(since).toISOString(), lastError: state.lastError ? state.lastError.slice(0, 200) : null
    };
  }

  const timer = setInterval(() => { void check().catch(() => undefined); }, intervalMs);   // a database error shows in /health/ready itself
  timer.unref?.();
  return { check, stop() { clearInterval(timer); } };
}
