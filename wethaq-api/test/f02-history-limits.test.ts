import { describe, expect, it, vi } from 'vitest';
import { EndorseError, LedgerUnavailable, type SupplyLedger } from '../src/gp2/ledger.js';
import { HISTORY_MAX_ENTRIES, HISTORY_MAX_LEDGER_READS, requestHistory } from '../src/gp2/ledgerHistory.js';

const options = { limit: 100, versionsAfter: null, operationsAfter: null };
const version = (n = 0, extra: Record<string, unknown> = {}) => ({
  txId: String(n).padStart(64, '0'), timestamp: '2026-12-21T09:00:00.000Z', isDelete: false,
  fn: 'SubmitRequest', ref: 'R1', value: { requestId: 'R1' }, ...extra
});
const operation = (n: number) => ({ operationId: `op-${n}`, fn: 'SubmitRequest', actorId: 'U1', outcome: 'Committed', rule: null, txId: String(n).padStart(64, '0'), txTimestamp: '2026-12-21T09:00:00.000Z' });
const ledger = (fn: (method: string, args: string[]) => unknown) => {
  const evaluate = vi.fn(async (_identity: string, method: string, args: string[]) => JSON.stringify(fn(method, args)));
  return { kind: 'local', evaluate } as unknown as SupplyLedger & { evaluate: typeof evaluate };
};
const read = (l: SupplyLedger) => requestHistory(l, 'auditor', 'R1', options);

describe('F-02 bounded and honest history aggregation', () => {
  it('sparse empty pages cannot bypass the ledger-read budget', async () => {
    let n = 0;
    const l = ledger((fn, args) => fn === 'GetHistory'
      ? { versions: [version()], bookmark: null }
      : { items: [], bookmark: args[1] === 'rejected' ? String(++n) : null });
    const r = await read(l);
    expect(r.complete).toBe(false);
    expect(l.evaluate).toHaveBeenCalledTimes(HISTORY_MAX_LEDGER_READS);
    expect(r.notes.join(' ')).toMatch(/ledger-read limit.*Incomplete result/);
    expect(r.operations.total).toBe(0);
  });

  it('follows a finite empty page and finds a later matching rejection', async () => {
    const l = ledger((fn, args) => fn === 'GetHistory' ? { versions: [version()], bookmark: null } :
      args[1] !== 'rejected' ? { items: [], bookmark: null } :
        args[3] === '' ? { items: [], bookmark: 'next' } :
          { items: [{ ...operation(1), outcome: 'Rejected', rule: 'SOD_VIOLATION' }], bookmark: null });
    const r = await read(l);
    expect(r.complete).toBe(true);
    expect(r.operations.items).toMatchObject([{ outcome: 'Rejected', rule: 'SOD_VIOLATION' }]);
  });

  it('limits collected entries exactly even on the last partial page', async () => {
    let n = 0;
    const l = ledger((fn, args) => fn === 'GetHistory' ? { versions: [version()], bookmark: null } :
      { items: Array.from({ length: Number(args[2]) }, () => operation(++n)), bookmark: String(n) });
    const r = await read(l);
    expect(r.complete).toBe(false);
    expect(r.keyVersions.total + r.operations.total).toBe(HISTORY_MAX_ENTRIES);
    expect(l.evaluate.mock.calls.at(-1)?.[2][2]).toBe('99');
    expect(r.notes.join(' ')).toMatch(/2000-entry limit/);
  });

  it('rejects a non-advancing continuation rather than looping', async () => {
    const l = ledger((fn) => fn === 'GetHistory' ? { versions: [version()], bookmark: null } :
      { items: [], bookmark: 'same' });
    await expect(read(l)).rejects.toMatchObject({ code: 'INVARIANT_VIOLATION' });
    expect(l.evaluate).toHaveBeenCalledTimes(3);
  });

  it('a failed linked shipment read is not silently reported as complete', async () => {
    const make = (err: Error) => ledger((fn, args) => {
      if (fn === 'GetHistory') return { versions: [version(1, { fn: 'DispatchShipment', ref: 'S1' })], bookmark: null };
      if (fn === 'GetObject' && args[0] === 'shp') throw err;
      return { items: [], bookmark: null };
    });
    const unavailable = new LedgerUnavailable('offline');
    await expect(read(make(unavailable))).rejects.toBe(unavailable);
    const r = await read(make(new EndorseError('NOT_FOUND_OR_OUT_OF_SCOPE', 'not readable')));
    expect(r.complete).toBe(false);
    expect(r.linked.shipments).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/shipment referenced.*not readable/);
  });

  it('does not accept a peer page larger than the requested size', async () => {
    const l = ledger(() => ({ versions: Array.from({ length: 101 }, (_, n) => version(n)), bookmark: null }));
    await expect(read(l)).rejects.toMatchObject({ code: 'INVARIANT_VIOLATION' });
  });
});
