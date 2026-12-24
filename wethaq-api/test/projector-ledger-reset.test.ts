import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { projectBlock, readCheckpoint } from '../src/gp2/projector.js';
import { testDb } from './helpers.js';

/**
 * Ledger-reset guard (Phase 2, item 6). The projector keys processed blocks by (block, tx_index), unique only
 * within one ledger incarnation. If the Fabric ledger is recreated without resetting the projection, a new block
 * reuses a position already recorded for a DIFFERENT transaction. The old behaviour skipped it silently (reads
 * stalled); the guard now fails loudly and names the fix.
 */
describe('projector ledger-reset guard', () => {
  let db: Db;
  beforeEach(async () => { db = await testDb(); });
  afterEach(async () => { await db?.close(); });

  const tx = (txId: string) => ({ txIndex: 0, txId, code: 'VALID' as const, writes: [] });

  it('throws when a block position is already recorded for a different tx_id (ledger recreated, projection not reset)', async () => {
    await db.query(
      'INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied) VALUES ($1,$2,$3,$4,$5)',
      [5, 0, 'stale_tx_from_old_ledger', 'VALID', false]);
    await expect(projectBlock(db, 5, [tx('fresh_tx_from_new_ledger')])).rejects.toThrow(/gp2_projector_ledger_reset/);
  });

  it('does not throw for a genuinely new block, and advances the checkpoint', async () => {
    await expect(projectBlock(db, 1, [tx('tx_block_1')])).resolves.toBeUndefined();
    const cp = await readCheckpoint(db);
    expect(cp?.block).toBe(1);
    expect(cp?.complete).toBe(true);
  });

  it('is idempotent when the same tx is re-delivered (ordinary restart / at-least-once)', async () => {
    await projectBlock(db, 2, [tx('tx_block_2')]);
    await expect(projectBlock(db, 2, [tx('tx_block_2')])).resolves.toBeUndefined();
    const n = (await db.query('SELECT count(*)::int AS n FROM processed_events WHERE block = 2')).rows[0].n;
    expect(n).toBe(1);
  });
});
