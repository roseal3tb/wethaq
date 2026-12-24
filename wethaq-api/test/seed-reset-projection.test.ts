import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

/**
 * Regression for the fabric-mode projector stall (laptop validation, 2026-12-24).
 *
 * The GP2 projector keys processed blocks by (block, tx_index) in `processed_events`. That key is unique only
 * within ONE ledger incarnation. When the Fabric network is recreated (`./fabric/up.sh --recreate`), block
 * numbers restart at 0. If `seed --reset` leaves stale `processed_events` rows from the previous ledger, the
 * projector finds the new ledger's blocks already recorded, treats their transactions as duplicates and skips
 * their write sets — so reads after a write 404 forever (the demo A-to-Z halted at the first need).
 *
 * The fix adds the GP2 projection tables to the reset list. This test reproduces the stale state and verifies
 * the reset purges it.
 */
describe('seed --reset purges GP2 projection state (ledger-recreate safety)', () => {
  let db: Db;
  beforeAll(async () => { db = await testDb(); });
  afterAll(async () => { await db?.close(); });

  it('removes stale processed_events so a recreated ledger is not mistaken for already-processed', async () => {
    const ledger = localLedger(db);
    await seed(db, ledger, { password: 'test-pass' });

    // Stale row left by a previous (now-recreated) Fabric ledger incarnation.
    const staleTx = 'a'.repeat(64);
    await db.query(
      'INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied) VALUES ($1, $2, $3, $4, $5)',
      [67, 0, staleTx, 'VALID', true]);
    expect((await db.query('SELECT count(*)::int AS n FROM processed_events WHERE tx_id = $1', [staleTx])).rows[0].n).toBe(1);

    // Before the fix this row survived --reset and shadowed the fresh ledger's low block numbers.
    await seed(db, ledger, { password: 'test-pass', reset: true });

    expect((await db.query('SELECT count(*)::int AS n FROM processed_events WHERE tx_id = $1', [staleTx])).rows[0].n).toBe(0);
    expect((await db.query('SELECT count(*)::int AS n FROM processed_events WHERE block = 67', [])).rows[0].n).toBe(0);
  });

  it('refuses to reset PostgreSQL while the Fabric ledger still holds the demonstration shipments', async () => {
    // Before the check, PostgreSQL was emptied first and the replay then failed on the first shipment, which left a
    // half-seeded database behind (laptop run, 2026-12-24).
    const kept = { ...localLedger(db), kind: 'fabric' as const };
    const count = async () => (await db.query('SELECT (SELECT count(*) FROM shipments)::int AS shipments, (SELECT count(*) FROM ledger_records)::int AS records, (SELECT count(*) FROM users)::int AS users')).rows[0];
    const before = await count();
    expect(before.shipments).toBeGreaterThan(0);
    await expect(seed(db, kept, { password: 'test-pass', reset: true })).rejects.toThrow(/already holds SHP-2026-0001.*Nothing was changed/);
    expect(await count()).toEqual(before);
  });
});
