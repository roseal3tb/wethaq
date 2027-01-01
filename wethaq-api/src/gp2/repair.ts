/** KB-10: an offline, transactional repair of existing typed projection rows only. */
import type { Db, Queryable } from '../db.js';
import type { SupplyLedger } from './ledger.js';
import { applyWriteSet, LOCK_ID, readCheckpoint, supplyWrites } from './projector.js';
import { repairExistingTyped, TYPED_TABLES, verifyTypedProjection, type TypedDifference } from './projection.js';

export interface RepairReport {
  block: number; checkedBlocks: number; ledgerDifferences: number;
  typedDifferences: TypedDifference[]; repairable: boolean; applied: boolean; repairedRows: number;
}
class DryRun extends Error { constructor(readonly report: RepairReport) { super('Dry run rollback'); } }

/** Check the event index as well as state: never trust a database from another ledger incarnation. */
async function replay(q: Queryable, ledger: Pick<SupplyLedger, 'blocks'>, target: number, idleMs: number) {
  let next = 0; let lastTxIndex = -1; let stop = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (err?: Error) => {
        if (finished) return;
        finished = true; clearTimeout(timer);
        if (err) reject(err); else resolve();
      };
      const arm = () => { timer = setTimeout(() => finish(new Error('Repair refused: ledger replay timed out')), idleMs); };
      arm();
      stop = ledger.blocks(0, async (block, txs) => {
        if (finished) return;
        clearTimeout(timer);
        try {
          if (block !== next || block > target) throw new Error('Repair refused: incomplete or non-contiguous ledger replay');
          const index = (await q.query<{ tx_index: number; tx_id: string; validation_code: string; applied: boolean }>(
            'SELECT tx_index, tx_id, validation_code, applied FROM processed_events WHERE block = $1 ORDER BY tx_index', [block])).rows;
          if (index.length !== txs.length || txs.some((t, i) => Number(index[i].tx_index) !== t.txIndex || index[i].tx_id !== t.txId ||
            index[i].validation_code !== t.code || index[i].applied !== (t.code === 'VALID' && supplyWrites(t.writes).length > 0))) {
            throw new Error('Repair refused: processed event history differs from ledger');
          }
          for (const tx of txs) if (tx.code === 'VALID') await applyWriteSet(q, 'ledger_state_rebuild', block, tx.txIndex, tx.writes);
          lastTxIndex = txs.length ? txs[txs.length - 1].txIndex : -1;
          next++;
          if (block === target) finish(); else arm();
        } catch (err) { finish(err as Error); }
      }, err => finish(err));
    });
  } finally { clearTimeout(timer); stop(); }
  return { blocks: next, lastTxIndex };
}

/** Dry-run rolls back even the staging table. Apply is intended only on a restored, isolated DB copy.
 * The caller must stop API writers and freeze ledger submissions for the maintenance window.
 */
export async function repairProjection(db: Db, ledger: Pick<SupplyLedger, 'blocks' | 'lastBlock'>,
  { apply = false, idleMs = 30_000 }: { apply?: boolean; idleMs?: number } = {}): Promise<RepairReport> {
  try {
    return await db.transaction(async q => {
      const locked = (await q.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_ID])).rows[0].ok;
      if (!locked) throw new Error('Repair refused: projector is running');
      const tables = ['event_checkpoints', 'processed_events', 'ledger_state', 'ledger_state_rebuild', 'gp2_content', 'serial_movements', ...TYPED_TABLES.map(t => t.table)];
      await q.query(`LOCK TABLE ${tables.sort().join(', ')} IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
      const cp = await readCheckpoint(q);
      const tip = await ledger.lastBlock();
      if (!cp?.complete || cp.block !== tip || !Number.isSafeInteger(tip) || tip < 0) throw new Error('Repair refused: projector is not at a complete ledger tip');
      if ((await q.query('SELECT 1 FROM processed_events WHERE block > $1 LIMIT 1', [tip])).rows.length) throw new Error('Repair refused: event rows beyond ledger tip');
      await q.query('DELETE FROM ledger_state_rebuild');
      const replayed = await replay(q, ledger, tip, idleMs);
      if (replayed.lastTxIndex !== cp.lastTxIndex) throw new Error('Repair refused: checkpoint transaction index differs from ledger');
      const ledgerDifferences = (await q.query<{ n: number }>(`
        SELECT count(*)::int AS n FROM ledger_state l FULL JOIN ledger_state_rebuild r ON r.key = l.key
        WHERE l.key IS NULL OR r.key IS NULL OR l.object_type IS DISTINCT FROM r.object_type
          OR l.attributes IS DISTINCT FROM r.attributes OR l.value IS DISTINCT FROM r.value
          OR l.ledger_block IS DISTINCT FROM r.ledger_block OR l.ledger_tx_index IS DISTINCT FROM r.ledger_tx_index
          OR (l.deleted_at IS NULL) IS DISTINCT FROM (r.deleted_at IS NULL)`)).rows[0].n;
      const typedDifferences = await verifyTypedProjection(q);
      const repairable = ledgerDifferences === 0 && typedDifferences.every(d => !!d.fields?.length && !d.fields.includes('reason'));
      const report: RepairReport = { block: tip, checkedBlocks: replayed.blocks, ledgerDifferences, typedDifferences,
        repairable, applied: false, repairedRows: 0 };
      if (await ledger.lastBlock() !== tip) throw new Error('Repair refused: ledger advanced during replay');
      if (!apply || !repairable) throw new DryRun(report);
      report.repairedRows = await repairExistingTyped(q, typedDifferences);
      if (await ledger.lastBlock() !== tip) throw new Error('Repair refused: ledger advanced during repair');
      report.applied = true;
      return report;
    });
  } catch (err) {
    if (err instanceof DryRun) return err.report;
    throw err;
  }
}
