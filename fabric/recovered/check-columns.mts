/**
 * WA-20: changes every column of the 12 tables that are derived from the ledger, one at a time, in one row that came from a
 * block, and asks the release that runs this file whether its comparison notices. Every change is rolled back.
 * serial_movements is reported apart: it is a history that both releases compare only by serial and shipment, not by column.
 * Run by check-fixes.sh on a database copy, in the application image of the old and of the new release.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const app = (f: string) => import(pathToFileURL(path.resolve('src', f)).href);
const { postgres } = await app('db.ts');
const { verifyTypedProjection } = await app('gp2/projection.ts');
const url = process.env.DATABASE_URL ?? '';
if (!/\/fixcheck_\w+$/.test(url)) throw new Error('Only for a database copy named fixcheck_*');

const TABLES = ['policies', 'quota_usage', 'gp2_stock', 'fifo_waits', 'purchase_needs', 'serials', 'supply_requests', 'gp2_shipments', 'purchase_orders', 'purchase_order_needs', 'receipts', 'discrepancies'];
/** A value of the same type that differs from the stored one. */
const changed = (c: string, type: string) => ({
  text: `COALESCE(${c}, '') || 'X'`, character: `CASE WHEN ${c} LIKE '1999%' THEN '2000-01' ELSE '1999-01' END`, integer: `COALESCE(${c}, 0) + 1`, bigint: `COALESCE(${c}, 0) + 1`,
  boolean: `NOT COALESCE(${c}, false)`, date: `COALESCE(${c}, DATE '2020-01-01') + 1`, 'timestamp with time zone': `COALESCE(${c}, now()) + interval '1 minute'`,
  ARRAY: `array_append(${c}, 'X')`, jsonb: `${c} || '[{"event":"Delivered"}]'::jsonb`
} as Record<string, string>)[type];

const db = postgres(url);
const undo = new Error('rolled back');
let edited = 0; let found = 0; let empty = 0;
try {
  const before = await verifyTypedProjection(db);
  if (before.length) throw new Error(`${before.length} differences before any edit`);
  // The owner of the database can drop the rules that would stop some of these edits.
  for (const r of (await db.query(`SELECT conrelid::regclass::text AS t, conname AS c FROM pg_constraint WHERE contype IN ('c', 'f') AND conrelid::regclass::text = ANY($1)`, [[...TABLES, 'serial_movements']])).rows) {
    await db.query(`ALTER TABLE ${r.t} DROP CONSTRAINT ${r.c}`);
  }
  /** Makes one change in a transaction that is always undone; true when the comparison reports anything. */
  const noticed = async (sql: string, id: string) => {
    let seen = false;
    await db.transaction(async (q: typeof db) => {
      const n = (await q.query(`${sql} WHERE ctid = $1::tid RETURNING 1`, [id])).rows.length;
      if (n !== 1) throw new Error(`${n} rows changed by: ${sql}`);
      seen = (await verifyTypedProjection(q)).length > 0;
      throw undo;
    }).catch((e: unknown) => { if (e !== undo) throw e; });
    return seen;
  };
  const rowOf = async (table: string, only: string) => (await db.query(`SELECT ctid::text AS id FROM ${table} WHERE ${only} ORDER BY ledger_block DESC, ledger_tx_index DESC LIMIT 1`)).rows[0]?.id as string | undefined;
  /** Edits every column of one row and returns the names that were not noticed. */
  const sweep = async (table: string, id: string) => {
    const columns = (await db.query(`SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [table])).rows;
    const missed: string[] = [];
    for (const { name, type } of columns) {
      const value = name === 'ledger_kind' ? "'legacy_request_loop'" : changed(name, type);
      if (!value) throw new Error(`no way to change ${table}.${name} (${type})`);
      if (!await noticed(`UPDATE ${table} SET ${name} = ${value}`, id)) missed.push(name);
    }
    const n = columns.length;
    return { n, missed, text: `${n} columns edited, ${n - missed.length} found${missed.length ? `; not found: ${missed.join(', ')}` : ''}` };
  };
  for (const table of TABLES) {
    const id = await rowOf(table, table === 'supply_requests' ? "ledger_kind = 'supply' AND ledger_block > 0" : 'ledger_block > 0');
    if (!id) { empty++; console.log(`${table}: no row from the ledger in this database, not tested`); continue; }
    const r = await sweep(table, id);
    edited += r.n; found += r.n - r.missed.length; console.log(`${table}: ${r.text}`);
  }
  const move = await rowOf('serial_movements', 'true');
  if (!move) console.log('APART serial_movements: no row in this database, not tested');
  else console.log(`APART serial_movements: ${(await sweep('serial_movements', move)).text}; a removed row: ${await noticed('DELETE FROM serial_movements', move) ? 'found' : 'not found'}`);
  const after = await verifyTypedProjection(db);
  if (after.length) throw new Error(`${after.length} differences after the rollback`);
  console.log(`TOTAL ${edited} columns edited, ${found} found, ${edited - found} not found, ${empty} tables without a row`);
} finally { await db.close(); }
