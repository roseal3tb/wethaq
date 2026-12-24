/**
 * GP1 identifiers (SHP-<year>-<n>, REQ-<year>-<n>) when PostgreSQL is behind the ledger.
 *
 * The next number is normally one more than the highest in PostgreSQL. That is only right while PostgreSQL knows
 * every identifier the ledger holds. It does not after a supported recovery: when PostgreSQL is restored from a
 * backup that is older than the ledger (docs/gp482/BACKUP_AND_RECOVERY.md section 2), a shipment or request created
 * after the backup is on the ledger but has no row, because the ledger does not hold the fields the row needs. The
 * same happens after `seed --reset` on a ledger that is kept. The ledger then refuses the number, the pending row is
 * removed again, and without this file the same number would be proposed, and refused, for ever.
 *
 * The ledger is the authority: a refused identifier that is really on it is skipped, never reused or overwritten.
 */

/** Submissions per request: the first, and two more if other clients take the identifiers found free. */
export const MAX_ID_ATTEMPTS = 3;

export const yearlyId = (prefix: 'SHP' | 'REQ', n: number, year = new Date().getUTCFullYear()) => `${prefix}-${year}-${String(n).padStart(4, '0')}`;
export const idNumber = (id: string) => Number(id.split('-')[2]);

/**
 * A number above `taken` that is not on the ledger, right after one that is. Doubles the distance until a free number
 * is found, then halves the gap, so a ledger that is hundreds of shipments ahead costs a few reads, not hundreds.
 */
export async function firstFreeNumber(taken: number, onLedger: (n: number) => Promise<boolean>): Promise<number> {
  let last = taken; let free = taken + 1;
  for (let step = 1; await onLedger(free); step *= 2) { last = free; free += step * 2; }
  while (free - last > 1) {
    const middle = Math.floor((last + free) / 2);
    if (await onLedger(middle)) last = middle; else free = middle;
  }
  return free;
}
