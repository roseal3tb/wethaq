/**
 * WA-20 (audit of 2026-12-26): who approved, who received, the priority, the expected date and whole invented rows could
 * be changed in PostgreSQL without any check noticing, because the comparison listed its columns by hand. The list is now
 * TYPED_TABLES in projection.ts. These tests are generated from it and from the real table definitions: every column of
 * every typed table is changed once, one row per table is invented and one is removed, and each must be found.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { projectBlock } from '../src/gp2/projector.js';
import { compareRequest, demoRows, NOT_COMPARED, TYPED_TABLES, verifyTypedProjection } from '../src/gp2/projection.js';
import { testDb } from './helpers.js';
import { APPROVED, block, everyObject, REASON, referenceData, requestValue } from './supplyFixture.js';

let db: Db;
interface Column { name: string; type: string; generated: boolean }
const columns: Record<string, Column[]> = {};

/** A value of the column's type that differs from the stored one, as somebody with the database password would write it. */
const changed = ({ name: c, type }: Column) => ({
  text: `COALESCE(${c}, '') || 'X'`, character: `CASE WHEN ${c} LIKE '1999%' THEN '2000-01' ELSE '1999-01' END`, integer: `COALESCE(${c}, 0) + 1`, bigint: `COALESCE(${c}, 0) + 1`,
  boolean: `NOT COALESCE(${c}, false)`, date: `COALESCE(${c}, DATE '2020-01-01') + 1`, 'timestamp with time zone': `COALESCE(${c}, now()) + interval '1 minute'`,
  ARRAY: `array_append(${c}, 'X')`, jsonb: `${c} || '[{"event":"Delivered"}]'::jsonb`
} as Record<string, string>)[type] ?? expect.fail(`no way to change a ${type} column (${c})`);

const found = async () => (await verifyTypedProjection(db)).map(d => ({ type: d.type, fields: d.fields ?? null, detail: d.detail }));
/** Runs fn inside a transaction that is always rolled back. */
async function tampered(sql: string, check: () => Promise<void>) {
  await db.query('BEGIN');
  try { await db.query(sql); await check(); } finally { await db.query('ROLLBACK'); }
}

beforeAll(async () => {
  db = await testDb();
  await referenceData(db);
  await db.query(`INSERT INTO operations (operation_id, user_id, idempotency_key, request_payload_hash, portal, kind, ref_type, ref_id, fabric_identity, ledger_args, ledger_payload_hash)
    VALUES ('OP-1', 'USR-REQ', 'key-00000001', repeat('a', 64), 'unit', 'SubmitRequest', 'req', 'RQ-1', 'wq-requester-LOC-DS', '{}', repeat('a', 64))`);
  await db.query(`INSERT INTO gp2_content (ref_type, ref_id, field, operation_id, text, text_hash, created_by) VALUES ('req', 'RQ-1', 'reason', 'OP-1', $1, $2, 'USR-REQ')`, [REASON, requestValue('RQ-1').reasonHash]);
  await projectBlock(db, 1, block(1, ...everyObject()));
  for (const t of TYPED_TABLES) {
    columns[t.table] = (await db.query<{ name: string; type: string; generated: boolean }>(
      `SELECT column_name AS name, data_type AS type, is_generated = 'ALWAYS' AS generated FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position`, [t.table])).rows;
  }
  // The constraints would stop some edits; a person with the owner's password can drop them first.
  const rules = (await db.query<{ t: string; c: string }>(`SELECT conrelid::regclass::text AS t, conname AS c FROM pg_constraint WHERE contype IN ('c', 'f') AND conrelid::regclass::text = ANY($1)`, [TYPED_TABLES.map(t => t.table)])).rows;
  for (const r of rules) await db.query(`ALTER TABLE ${r.t} DROP CONSTRAINT ${r.c}`);
});
afterAll(async () => { await db?.close(); });

describe('the projection against the ledger, column by column (WA-20)', () => {
  it('projects one object of every type and finds nothing to report', async () => {
    for (const t of TYPED_TABLES) expect((await db.query(`SELECT 1 FROM ${t.table} x WHERE ${t.only ?? 'true'}`)).rows, t.table).toHaveLength(1);
    expect((await db.query<{ reason: string }>("SELECT reason FROM supply_requests WHERE request_id = 'RQ-1'")).rows[0].reason).toBe(REASON);
    expect(await verifyTypedProjection(db)).toEqual([]);
  });

  it('has a rule for every column of every typed table', () => {
    for (const t of TYPED_TABLES) {
      const known = [...Object.keys(t.key), ...Object.keys(t.columns), 'ledger_block', 'ledger_tx_index', ...NOT_COMPARED.filter(c => c.startsWith(`${t.table}.`)).map(c => c.split('.')[1])];
      expect(columns[t.table].map(c => c.name).sort(), t.table).toEqual(known.sort());
    }
  });

  it.each(TYPED_TABLES.map(t => [t.table, t] as const))('finds a change of any column of %s', async (_name, t) => {
    let tested = 0;
    for (const c of columns[t.table].filter(x => !x.generated && x.name !== 'ledger_kind')) {
      await tampered(`UPDATE ${t.table} SET ${c.name} = ${changed(c)}`, async () => {
        const r = (await found()).filter(d => d.type !== 'movement');
        if (c.name in t.key) expect(r.map(d => d.detail).sort(), c.name).toEqual([`${t.table}: a row without a ledger object`, `${t.table}: the row is missing`]);
        else expect(r, c.name).toEqual([{ type: t.type, fields: [c.name], detail: `${t.table} differs in ${c.name}` }]);
      });
      tested++;
    }
    expect(tested).toBeGreaterThan(3);
    expect(await verifyTypedProjection(db)).toEqual([]);
  });

  it.each(TYPED_TABLES.map(t => [t.table, t] as const))('finds an invented and a removed row in %s', async (_name, t) => {
    const own = columns[t.table].filter(c => !c.generated).map(c => c.name);
    const id = Object.keys(t.key)[0]; const last = Object.keys(t.key).at(-1)!;
    const value = columns[t.table].find(c => c.name === last)!.type === 'integer' ? `x.${last} + 1` : `'FAKE'`;
    const select = own.map(c => (c === last && t.type !== 'ser' ? value : c === 'sid' ? `repeat('0', 64)` : `x.${c}`));
    await tampered(`INSERT INTO ${t.table} (${own.join(', ')}) SELECT ${select.join(', ')} FROM ${t.table} x WHERE x.${id} IS NOT NULL`, async () => {
      expect((await found()).filter(d => d.type === t.type)).toEqual([{ type: t.type, fields: null, detail: `${t.table}: a row without a ledger object` }]);
    });
    await tampered(`DELETE FROM ${t.table}`, async () => {
      expect((await found()).filter(d => d.type === t.type)).toEqual([{ type: t.type, fields: null, detail: `${t.table}: the row is missing` }]);
    });
  });

  it('finds a GP2 request that is hidden as an old request, and an invented serial movement', async () => {
    await tampered("UPDATE supply_requests SET ledger_kind = 'legacy_request_loop'", async () => expect(await found()).toEqual([{ type: 'req', fields: null, detail: 'supply_requests: the row is missing' }]));
    await tampered(`INSERT INTO serial_movements (sid, part_id, shipment_id, event, ledger_block, ledger_tx_index) VALUES (repeat('9', 64), 'SP-001', 'SH-FAKE', 'Listed', 1, 0)`, async () =>
      expect((await found()).map(d => d.type)).toEqual(['movement']));
  });

  it('counts the synthetic demonstration history apart from the ledger data, and only that', async () => {
    const copy = (id: string, blockNo: number) => {
      const own = columns.supply_requests.filter(c => !c.generated).map(c => c.name);
      return `INSERT INTO supply_requests (${own.join(', ')}) SELECT ${own.map(c => (c === 'request_id' ? `'${id}'` : c === 'ledger_block' ? String(blockNo) : c)).join(', ')} FROM supply_requests WHERE request_id = 'RQ-1'`;
    };
    expect(await demoRows(db)).toBe(0);
    await tampered(copy('RQ-HX-SP001-202601', 0), async () => { expect(await verifyTypedProjection(db)).toEqual([]); expect(await demoRows(db)).toBe(1); });
    await tampered(copy('RQ-HX-SP001-202601', 1), async () => expect(await found()).toHaveLength(1));
    await tampered(copy('RQ-2', 0), async () => expect(await found()).toHaveLength(1));
  });
});

describe('Verify against the value read from the ledger (WA-20)', () => {
  it('compares every column of the request and names the one that was changed', async () => {
    const onChain = requestValue('RQ-1', APPROVED);
    const req = TYPED_TABLES.find(t => t.type === 'req')!;
    const clean = (await compareRequest(db, 'RQ-1', onChain))!;
    expect(clean.map(c => c.field).sort()).toEqual(Object.keys(req.columns).filter(c => c !== 'reason').sort());
    expect(clean.filter(c => !c.ok)).toEqual([]);
    for (const c of columns.supply_requests.filter(x => x.name in req.columns && x.name !== 'reason')) {
      await tampered(`UPDATE supply_requests SET ${c.name} = ${changed(c)}`, async () =>
        expect((await compareRequest(db, 'RQ-1', onChain))!.filter(x => !x.ok).map(x => x.field), c.name).toEqual([c.name]));
    }
  });
});
