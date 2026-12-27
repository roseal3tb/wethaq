/**
 * Ledger rebuild (P0-17, DBC-18; Architecture V1.3 rebuild vs backup). Replays every block from 0 up to a target
 * block into ledger_state_rebuild with the projector's own applyWriteSet, then compares the result with ledger_state.
 * A difference is a projection fault: the CLI prints it and exits with code 1. It is a CLI step, never an API call.
 * Rows that the live projector changed after the target block are left out of the comparison.
 */
import type { Db } from '../db.js';
import { applyWriteSet, readCheckpoint } from './projector.js';
import type { SupplyLedger } from './ledger.js';
import { demoRows, verifyTypedProjection, type TypedDifference } from './projection.js';

export interface RebuildDifference { key: string; live: unknown; rebuilt: unknown }
export interface RebuildReport { untilBlock: number; blocks: number; keys: number; differences: RebuildDifference[]; typedDifferences: TypedDifference[]; demoRows: number }

export async function rebuild(db: Db, ledger: SupplyLedger, opts: { untilBlock?: number } = {}): Promise<RebuildReport> {
  const cp = await readCheckpoint(db);
  const untilBlock = opts.untilBlock ?? (cp ? (cp.complete ? cp.block : cp.block - 1) : -1);
  await db.query('DELETE FROM ledger_state_rebuild');
  let blocks = 0;
  if (untilBlock >= 0) {
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const stop = ledger.blocks(0, async (block, txs) => {
        if (done || block > untilBlock) return;
        await db.transaction(async q => { for (const tx of txs) if (tx.code === 'VALID') await applyWriteSet(q, 'ledger_state_rebuild', block, tx.txIndex, tx.writes); });
        blocks++;
        if (block >= untilBlock) { done = true; stop(); resolve(); }
      }, err => { done = true; reject(err); });
    });
  }
  const rows = (await db.query<{ key: string; live: unknown; rebuilt: unknown }>(`
    SELECT COALESCE(l.key, r.key) AS key,
      CASE WHEN l.key IS NULL THEN NULL ELSE jsonb_build_object('value', l.value, 'block', l.ledger_block, 'txIndex', l.ledger_tx_index) END AS live,
      CASE WHEN r.key IS NULL THEN NULL ELSE jsonb_build_object('value', r.value, 'block', r.ledger_block, 'txIndex', r.ledger_tx_index) END AS rebuilt
    FROM ledger_state l FULL JOIN ledger_state_rebuild r ON r.key = l.key
    WHERE (l.key IS NULL OR l.ledger_block <= $1)
      AND (l.key IS NULL OR r.key IS NULL OR l.value IS DISTINCT FROM r.value OR l.ledger_block <> r.ledger_block OR l.ledger_tx_index <> r.ledger_tx_index)
    ORDER BY 1`, [untilBlock])).rows;
  const keys = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM ledger_state_rebuild')).rows[0].n;
  // The typed tables must equal ledger_state, which the comparison above shows equals the replay (G1 item 4).
  const typedDifferences = await verifyTypedProjection(db);
  return { untilBlock, blocks, keys, differences: rows, typedDifferences, demoRows: await demoRows(db) };
}
