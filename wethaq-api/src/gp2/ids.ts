import type { Queryable } from '../db.js';

/** Identifier prefixes of ledger objects, with their object type in ledger_state. */
const LEDGER_TYPE: Record<string, string> = { RQ: 'req', PN: 'pn', PO: 'po', SH: 'shp', DS: 'dsc' };

/**
 * The next identifier from a PostgreSQL sequence. After PostgreSQL is restored from a backup older than the ledger, the
 * projector applies the missed blocks again but the sequence stays behind them, so its next numbers are already on the
 * ledger, which refuses each one (RequestExists, NeedExists, ShipmentExists, ...). Those numbers are skipped here.
 */
export async function seqId(q: Queryable, seq: string, prefix: string): Promise<string> {
  const type = LEDGER_TYPE[prefix];
  for (;;) {
    const n = (await q.query<{ n: string }>(`SELECT nextval('${seq}') AS n`)).rows[0].n;
    const id = `${prefix}-${new Date().getUTCFullYear()}-${String(n).padStart(6, '0')}`;
    if (!type || !(await q.query('SELECT 1 FROM ledger_state WHERE object_type = $1 AND attributes = ARRAY[$2]::text[]', [type, id])).rows.length) return id;
  }
}
