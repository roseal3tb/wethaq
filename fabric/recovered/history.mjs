// Historical preservation in PostgreSQL: every row of the restored original database (database "baseline", loaded from
// the same dump and never opened by the application) must still be in the upgraded database.
//   node history.mjs strict   right after the upgrade, before any new operation
//   node history.mjs          later, when new operations exist: nothing may be missing and the records of past events
//                             (APPEND_ONLY) may not differ in any original column; current-state tables may move on.
// Exit code 1 if a row is missing or an unexpected row changed. Prints table names and counts only, no contents.
import { createRequire } from 'node:module';
const { Client } = createRequire('/work/node_modules/')('pg');
const strict = process.argv[2] === 'strict';
// Rewritten by the application itself, not history: the rebuild check's working copy.
const WORKING = new Set(['ledger_state_rebuild']);
// The upgrade may change these: the F-01 correction of the GP2 demonstration accounts, and the projector's position.
const UPGRADE_CHANGES = new Set(['users', 'event_checkpoints']);
const APPEND_ONLY = new Set(['ledger_records', 'ledger_operations', 'operations', 'operation_attempts', 'processed_events', 'shipment_events',
  'supply_request_events', 'gp2_events', 'gp2_content', 'receipts', 'serial_movements', 'audit_log', 'permission_changes', 'schema_migrations']);

const open = async url => { const c = new Client({ connectionString: url }); await c.connect(); return c; };
const base = await open(process.env.BASELINE_URL); const now = await open(process.env.DATABASE_URL);
const list = async (c, sql, v) => (await c.query(sql, v)).rows;
const tables = (await list(base, "SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).map(r => r.t);
const id = s => `"${s.replaceAll('"', '""')}"`;
let bad = 0; const total = { baseline: 0, same: 0, changed: 0, missing: 0, added: 0 };
console.log(`${'table'.padEnd(26)} original  same  changed  missing  new`);
for (const t of tables) {
  if (WORKING.has(t)) continue;
  const key = (await list(base, `SELECT a.attname AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
    WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY 1`, [t])).map(r => r.c);
  const cols = (await list(base, "SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY 1", [t])).map(r => r.c);
  const read = async c => (await c.query({ text: `SELECT ${cols.map(x => `${id(x)}::text`).join(', ')} FROM ${id(t)}`, rowMode: 'array' })).rows;
  const keyOf = r => JSON.stringify((key.length ? key : cols).map(c => r[cols.indexOf(c)]));
  const current = new Map((await read(now)).map(r => [keyOf(r), JSON.stringify(r)]));
  const n = { baseline: 0, same: 0, changed: 0, missing: 0 };
  for (const r of await read(base)) { n.baseline++; const c = current.get(keyOf(r)); if (c === undefined) n.missing++; else if (c === JSON.stringify(r)) n.same++; else n.changed++; }
  const added = current.size - n.same - n.changed;
  const mayChange = UPGRADE_CHANGES.has(t) || (!strict && !APPEND_ONLY.has(t));
  const ok = n.missing === 0 && (n.changed === 0 || mayChange);
  if (!ok) bad++;
  for (const k of ['baseline', 'same', 'changed', 'missing']) total[k] += n[k]; total.added += added;
  if (n.baseline || added) console.log(`${t.padEnd(26)} ${String(n.baseline).padStart(8)} ${String(n.same).padStart(5)} ${String(n.changed).padStart(8)} ${String(n.missing).padStart(8)} ${String(added).padStart(4)}${ok ? '' : '   <-- unexpected'}`);
}
console.log(`${tables.length} tables: ${total.baseline} original rows, ${total.same} identical, ${total.changed} changed, ${total.missing} missing; ${total.added} new rows; ${bad} table(s) with an unexpected difference`);
await base.end(); await now.end();
process.exit(bad ? 1 : 0);
