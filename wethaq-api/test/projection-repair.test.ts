import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import type { BlockTx, SupplyLedger } from '../src/gp2/ledger.js';
import { projectBlock } from '../src/gp2/projector.js';
import { verifyTypedProjection } from '../src/gp2/projection.js';
import { repairProjection } from '../src/gp2/repair.js';
import { testDb } from './helpers.js';
import { block, everyObject, referenceData } from './supplyFixture.js';

let db: Db;
let blocks: BlockTx[][];
function reader(tip = () => blocks.length - 1): Pick<SupplyLedger, 'blocks' | 'lastBlock'> {
  return {
    lastBlock: async () => tip(),
    blocks(from, onBlock, onError) {
      let stopped = false;
      void (async () => {
        try { for (let i = from; i < blocks.length && !stopped; i++) await onBlock(i, blocks[i]); }
        catch (err) { onError?.(err as Error); }
      })();
      return () => { stopped = true; };
    }
  };
}
const priority = async () => (await db.query<{ priority: string }>("SELECT priority FROM supply_requests WHERE request_id = 'RQ-1'")).rows[0].priority;
const damage = () => db.query("UPDATE supply_requests SET priority = 'Routine' WHERE request_id = 'RQ-1'");
beforeEach(async () => {
  db = await testDb();
  await referenceData(db);
  blocks = [[], block(1, ...everyObject())];
  for (let i = 0; i < blocks.length; i++) await projectBlock(db, i, blocks[i]);
});
afterEach(async () => { await db?.close(); });
describe('KB-10 offline projection reconciliation', () => {
  it('plans without writes, repairs existing derived cells atomically, and is idempotent', async () => {
    await damage();
    await db.query("UPDATE purchase_orders SET date_history = '[]'::jsonb WHERE po_id = 'PO-1'");
    const before = (await db.query('SELECT * FROM ledger_state_rebuild')).rows;
    const dry = await repairProjection(db, reader());
    expect(dry).toMatchObject({ repairable: true, applied: false, repairedRows: 0, checkedBlocks: 2, ledgerDifferences: 0 });
    expect(dry.typedDifferences.map(d => d.type).sort()).toEqual(['po', 'req']);
    expect(await priority()).toBe('Routine');
    expect((await db.query('SELECT * FROM ledger_state_rebuild')).rows).toEqual(before);
    expect(await repairProjection(db, reader(), { apply: true })).toMatchObject({ repairable: true, applied: true, repairedRows: 2 });
    expect(await priority()).toBe('Urgent');
    expect(await verifyTypedProjection(db)).toEqual([]);
    expect(await repairProjection(db, reader(), { apply: true })).toMatchObject({ applied: true, repairedRows: 0 });
  });
  it('refuses a corrupted ledger_state instead of trusting it', async () => {
    await damage();
    await db.query("UPDATE ledger_state SET value = jsonb_set(value, '{priority}', '\"Routine\"') WHERE object_type = 'req'");
    const report = await repairProjection(db, reader(), { apply: true });
    expect(report).toMatchObject({ repairable: false, applied: false, ledgerDifferences: 1 });
    expect(await priority()).toBe('Routine');
  });
  it('refuses missing rows without partially repairing other rows', async () => {
    await damage();
    await db.query("DELETE FROM fifo_waits");
    expect(await repairProjection(db, reader(), { apply: true })).toMatchObject({ repairable: false, applied: false, repairedRows: 0 });
    expect(await priority()).toBe('Routine');
  });
  it('does not erase modified private text or repair other rows when text differs', async () => {
    await damage();
    await db.query("UPDATE supply_requests SET reason = 'unverified text' WHERE request_id = 'RQ-1'");
    const report = await repairProjection(db, reader(), { apply: true });
    expect(report).toMatchObject({ repairable: false, applied: false });
    expect(await priority()).toBe('Routine');
    expect((await db.query("SELECT reason FROM supply_requests WHERE request_id = 'RQ-1'")).rows[0]).toEqual({ reason: 'unverified text' });
  });
  it('refuses event history from a different ledger', async () => {
    await damage();
    blocks[1][0] = { ...blocks[1][0], txId: 'another-transaction' };
    await expect(repairProjection(db, reader(), { apply: true })).rejects.toThrow(/event history differs/);
    expect(await priority()).toBe('Routine');
  });
  it('refuses an incomplete checkpoint or a newer ledger', async () => {
    await damage();
    await expect(repairProjection(db, reader(() => 2), { apply: true })).rejects.toThrow(/complete ledger tip/);
    expect(await priority()).toBe('Routine');
  });
  it('rolls back even after a repair if the ledger advances', async () => {
    await damage();
    let calls = 0;
    await expect(repairProjection(db, reader(() => ++calls < 3 ? 1 : 2), { apply: true })).rejects.toThrow(/advanced during repair/);
    expect(await priority()).toBe('Routine');
  });
});
