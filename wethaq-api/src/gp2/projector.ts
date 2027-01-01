/**
 * The GP2 Projector (P0-17; FDP-05, DESIGN_BASELINE DBC-13..19). One process (api-ops, database role wq_projector)
 * is the only writer of the GP2 projection. Its source is full blocks, not chaincode events: for every transaction,
 * in (block, txIndex) order, one PostgreSQL transaction records it in processed_events, applies its WethaqSupply
 * write set when it is VALID (PUT and DELETE), marks the related operation's projection applied, and moves the
 * checkpoint to (block, txIndex). Invalid, DUPLICATE_TXID and non-endorser transactions are recorded, not applied.
 * applyWriteSet is the same function the rebuild CLI uses, so the live projection and a rebuild cannot differ.
 */
import type { Db, Queryable } from '../db.js';
import { logger } from '../logger.js';
import { getOperation, notice } from './operations.js';
import { pgKey, type BlockTx, type SupplyLedger, type Write } from './ledger.js';
import { applyTyped, TYPED } from './projection.js';

export const CHECKPOINT = 'gp2-projector';
export const LOCK_ID = 7_141_201;   // pg advisory lock: one projector at a time (DBC-17)
// Opt-in diagnostics (WETHAQ_PROJECTOR_DEBUG=1): trace lock acquisition, start block and each projected block.
const DBG = process.env.WETHAQ_PROJECTOR_DEBUG === '1';

/** WethaqSupply key types. GP1's keys in the same namespace (plain shipment ids, record~, reqrecord~) are skipped. */
const GP2_TYPES = new Set(['op', 'rej', 'rec', 'cfg', 'policy', 'quota', 'req', 'appseq', 'wait', 'stock', 'pn', 'pnsrc', 'pnorig', 'po', 'pol', 'shp', 'rcv', 'dsc', 'ser']);

export function splitKey(key: string): { type: string; attributes: string[] } | null {
  if (!key.startsWith('\u0000') || !key.endsWith('\u0000')) return null;
  const parts = key.slice(1, -1).split('\u0000');
  return { type: parts[0], attributes: parts.slice(1) };
}

/** The writes of one transaction that belong to WethaqSupply. tx~ is shared with GP1 and kept only for GP2. */
export function supplyWrites(writes: Write[]): (Write & { type: string; attributes: string[] })[] {
  const out: (Write & { type: string; attributes: string[] })[] = [];
  for (const w of writes) {
    const k = splitKey(w.key);
    if (!k) continue;
    if (k.type === 'tx') {
      if (w.value === null) continue;
      try { if ((JSON.parse(w.value) as { contract?: string }).contract !== 'WethaqSupply') continue; } catch { continue; }
    } else if (!GP2_TYPES.has(k.type)) continue;
    out.push({ ...w, ...k });
  }
  return out;
}

/**
 * Applies one transaction's write set to a projection table, only where the stored row is older than (block, txIndex)
 * (DBC-16): a delivery out of order can never write an older value over a newer one or bring a deleted key back.
 */
export async function applyWriteSet(q: Queryable, table: 'ledger_state' | 'ledger_state_rebuild', block: number, txIndex: number, writes: Write[]): Promise<number> {
  let applied = 0;
  for (const w of supplyWrites(writes)) {
    const r = await q.query(`INSERT INTO ${table} AS s (key, object_type, attributes, value, ledger_block, ledger_tx_index, deleted_at)
      VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $4::jsonb IS NULL THEN now() END)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index, deleted_at = EXCLUDED.deleted_at
      WHERE (s.ledger_block, s.ledger_tx_index) < (EXCLUDED.ledger_block, EXCLUDED.ledger_tx_index) RETURNING key`,
    [pgKey(w.key), w.type, w.attributes, w.value, block, txIndex]);
    if (r.rows.length) {
      applied++;
      // Typed tables (Phase 01+) follow ledger_state in the same transaction; the rebuild compares ledger_state only.
      if (table === 'ledger_state' && TYPED.has(w.type)) await applyTyped(q, w.type, w.attributes, w.value === null ? null : JSON.parse(w.value), block, txIndex);
    } else logger.warn('gp2_projector_older_change_ignored', { key: w.type, block, txIndex });
  }
  return applied;
}

/** The operation a transaction belongs to: the op~ it wrote as Committed or Rejected (a void writes two op~). */
function operationsOf(writes: Write[]): string[] {
  return supplyWrites(writes).filter(w => w.type === 'op' && w.value !== null).map(w => w.attributes[0]);
}

export interface Checkpoint { block: number; lastTxIndex: number; complete: boolean }
export async function readCheckpoint(q: Queryable): Promise<Checkpoint | null> {
  const r = (await q.query<{ block: number; last_tx_index: number | null; block_complete: boolean | null }>('SELECT block, last_tx_index, block_complete FROM event_checkpoints WHERE name = $1', [CHECKPOINT])).rows[0];
  return r ? { block: Number(r.block), lastTxIndex: r.last_tx_index ?? -1, complete: !!r.block_complete } : null;
}

/** Projects one block, one PostgreSQL transaction per ledger transaction, resuming inside it if needed (DBC-13). */
export async function projectBlock(db: Db, block: number, txs: BlockTx[]): Promise<void> {
  const cp = await readCheckpoint(db);
  for (const tx of txs) {
    if (cp && (block < cp.block || (block === cp.block && (cp.complete || tx.txIndex <= cp.lastTxIndex)))) continue;
    await db.transaction(async q => {
      const valid = tx.code === 'VALID';
      const ops = valid ? operationsOf(tx.writes) : [];
      const fresh = (await q.query(`INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied, operation_id) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (block, tx_index) DO NOTHING RETURNING block`, [block, tx.txIndex, tx.txId, tx.code, valid && supplyWrites(tx.writes).length > 0, ops[0] ?? null])).rows.length;
      if (!fresh) {
        // Ledger-reset guard (DBC-17): (block, tx_index) is unique only within one ledger incarnation. If a row
        // for this position already exists with a DIFFERENT tx_id, the Fabric ledger was recreated without
        // resetting the projection — the old silent behaviour skipped the new write, stalling reads. Fail loudly
        // instead, naming the fix, rather than advancing past an unapplied transaction.
        const prior = (await q.query<{ tx_id: string }>('SELECT tx_id FROM processed_events WHERE block = $1 AND tx_index = $2', [block, tx.txIndex])).rows[0];
        if (prior && prior.tx_id !== tx.txId) {
          throw new Error(`gp2_projector_ledger_reset: block ${block}/${tx.txIndex} on the ledger is tx ${tx.txId.slice(0, 12)} but ${String(prior.tx_id).slice(0, 12)} is already recorded. The ledger was recreated without resetting the projection; run 'npm run seed -- --reset' (which now clears the projection) on a disposable environment, or recreate+reseed — never against the team ledger.`);
        }
      }
      if (fresh && valid) await applyWriteSet(q, 'ledger_state', block, tx.txIndex, tx.writes);
      if (fresh) {
        for (const id of ops) {
          const done = (await q.query(`UPDATE operations SET projection_status = 'applied', projected_at = now() WHERE operation_id = $1 AND projection_status <> 'applied' RETURNING operation_id`, [id])).rows.length;
          if (done) { const op = await getOperation(q, id); await notice(q, op, 'projection', { state: op.state, projectionStatus: 'applied' }); }
        }
      }
      await saveCheckpoint(q, block, tx.txIndex, false);
    });
  }
  await saveCheckpoint(db, block, txs.length ? txs[txs.length - 1].txIndex : -1, true);
}

async function saveCheckpoint(q: Queryable, block: number, txIndex: number, complete: boolean) {
  await q.query(`INSERT INTO event_checkpoints (name, block, last_tx_index, block_complete) VALUES ($1, $2, $3, $4)
    ON CONFLICT (name) DO UPDATE SET block = EXCLUDED.block, last_tx_index = EXCLUDED.last_tx_index, block_complete = EXCLUDED.block_complete, updated_at = now()
    WHERE (event_checkpoints.block, COALESCE(event_checkpoints.last_tx_index, -1), event_checkpoints.block_complete) <= (EXCLUDED.block, EXCLUDED.last_tx_index, EXCLUDED.block_complete)`,
  [CHECKPOINT, block, txIndex, complete]);
}

/**
 * Starts the projector: takes the advisory lock (a second copy waits and writes nothing), then follows blocks from
 * the checkpoint. On an error it stops and starts again from the checkpoint after retryMs.
 */
export function startProjector(db: Db, ledger: SupplyLedger, { retryMs = 3000, useLock = true } = {}) {
  let stop: (() => void) | undefined; let stopped = false; let timer: NodeJS.Timeout | undefined;
  const state = { running: false, lastError: null as string | null, lastBlock: null as number | null };
  let lock: { release(): void } | null = null;   // kept across retries: a retry must not compete with its own lock
  const again = () => { if (!stopped) { clearTimeout(timer); timer = setTimeout(() => { void start().catch(failed); }, retryMs); timer.unref?.(); } };
  const failed = (err: unknown) => { state.lastError = String(err); logger.error('gp2_projector_start_failed', { error: String(err) }); again(); };
  const start = async () => {
    if (stopped) return;
    if (useLock && db.lock) {
      lock ??= await db.lock(LOCK_ID, () => { lock = null; state.running = false; stop?.(); logger.warn('gp2_projector_lock_lost', { retryInMs: retryMs }); again(); });
      if (DBG) logger.info('gp2_projector_dbg', { phase: 'lock', acquired: !!lock });
      if (!lock) { again(); return; }
      if (stopped) { lock.release(); return; }
    } else if (useLock) {
      const ok = (await db.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_ID])).rows[0].ok;
      if (DBG) logger.info('gp2_projector_dbg', { phase: 'lock', acquired: ok });
      if (!ok) { again(); return; }
    }
    const cp = await readCheckpoint(db);
    if (stopped || (useLock && db.lock && !lock)) return;   // the lock was lost meanwhile: the next start is already planned
    const from = cp ? (cp.complete ? cp.block + 1 : cp.block) : 0;
    if (DBG) logger.info('gp2_projector_dbg', { phase: 'start', fromBlock: from, checkpoint: cp });
    state.running = true;
    stop = ledger.blocks(from, async (block, txs) => { if (DBG) logger.info('gp2_projector_dbg', { phase: 'block', block, txs: txs.length }); await projectBlock(db, block, txs); state.lastBlock = block; state.lastError = null; }, err => {
      state.running = false; state.lastError = String(err);
      logger.error('gp2_projector_failed', { error: String(err), retryInMs: retryMs });
      stop?.();
      again();
    });
    if (DBG) logger.info('gp2_projector_dbg', { phase: 'following', fromBlock: from });
  };
  const ready = start().catch(failed);
  return { ready, state, stop() { stopped = true; stop?.(); if (timer) clearTimeout(timer); lock?.release(); lock = null; } };
}
