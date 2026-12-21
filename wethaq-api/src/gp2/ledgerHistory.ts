/**
 * F-02: a request's history as the ledger records it, assembled from the chaincode's read functions only
 * (CC-R4 GetHistory, CC-R5 QueryRecords, CC-R1 GetObject). Nothing here comes from PostgreSQL.
 *
 * Two lists, never mixed:
 *  - keyVersions: raw key history. Each committed version of req~<id>, of the outbound shipments that carried it and
 *    of its shortfall needs (the peer's history database through getHistoryForKey; on LEDGER_MODE=local, the local
 *    development ledger's blocks).
 *  - operations: business operations recorded on the ledger about those objects: committed (rec~) and business
 *    rejections (rej~). Rejections made before submission (sign-in, role, input checks in the API) are not ledger
 *    records and are never listed.
 *
 * Access: the route allows Management and Auditor and reads with the read-only auditor identity (DBC-34); the chaincode
 * applies its own object, per-version and operation scope checks and redaction. Ordering: transaction time, then txId,
 * then object, then operation. Pages: at most 100 items, keyset cursors that only mark a position in this sorted
 * list (every page is read again under the caller's role, so a changed cursor can move the position, never widen
 * what is returned).
 */
import { EndorseError, type SupplyLedger } from './ledger.js';

export const HISTORY_MAX_LIMIT = 100;
/** The most entries gathered for one request; beyond it the answer says complete: false. */
export const HISTORY_MAX_ENTRIES = 2000;
/** Also bound work on sparse or even empty pages; matched-entry limits alone do not do that. */
export const HISTORY_MAX_LEDGER_READS = 80;
const CHAINCODE_PAGE = 100;
const SHIPMENT_FUNCTIONS = new Set(['DispatchShipment', 'ConfirmReceipt']);

export interface KeyVersion {
  object: string; objectType: string; objectId: string; txId: string; timestamp: string; fn: string | null; ref: string | null;
  isDelete: boolean; withheld: boolean; value: Record<string, unknown> | null;
}
export interface LedgerOperation {
  object: string; ref: string; operationId: string; fn: string; actorId: string | null; outcome: 'Committed' | 'Rejected'; rule: string | null; txId: string; timestamp: string | null;
}
export interface RequestHistory {
  requestId: string; source: 'fabric' | 'local'; readAt: string; complete: boolean;
  linked: { shipments: string[]; needs: string[] };
  keyVersions: { total: number; items: KeyVersion[]; nextCursor: string | null };
  operations: { total: number; items: LedgerOperation[]; nextCursor: string | null };
  notes: string[];
}

export class HistoryCursorError extends Error {}

type Raw = { txId: string; timestamp: string; isDelete: boolean; fn: string | null; ref?: string | null; withheld?: boolean; value?: Record<string, unknown> | null };

/** A position in a sorted list: the sort key of the last item returned. */
const sortKey = (timestamp: string | null, txId: string, object: string, operationId = '') => [timestamp ?? '', txId, object, operationId];
const compare = (a: string[], b: string[]) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };

export function encodeCursor(key: string[]): string { return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url'); }
export function decodeCursor(raw: unknown): string[] | null {
  if (raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' || raw.length > 600 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new HistoryCursorError('cursor is not valid');
  let v: unknown;
  try { v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { throw new HistoryCursorError('cursor is not valid'); }
  if (!Array.isArray(v) || v.length !== 4 || !v.every(x => typeof x === 'string' && x.length <= 200)) throw new HistoryCursorError('cursor is not valid');
  return v as string[];
}

function page<T>(all: T[], keyOf: (t: T) => string[], after: string[] | null, limit: number) {
  const rest = after ? all.filter(t => compare(keyOf(t), after) > 0) : all;
  const items = rest.slice(0, limit);
  return { total: all.length, items, nextCursor: rest.length > limit ? encodeCursor(keyOf(items[items.length - 1])) : null };
}

/** Reads the whole history of one request from the ledger (bounded), then returns the requested pages of both lists. */
export async function requestHistory(ledger: SupplyLedger, identity: string, requestId: string,
  opts: { limit: number; versionsAfter: string[] | null; operationsAfter: string[] | null; now?: () => Date }): Promise<RequestHistory> {
  let budget = HISTORY_MAX_ENTRIES;
  let readings = 0;
  const incomplete = new Set<string>();
  const canReadMore = () => {
    if (budget <= 0) { incomplete.add(`The history reached the ${HISTORY_MAX_ENTRIES}-entry limit.`); return false; }
    if (readings >= HISTORY_MAX_LEDGER_READS) { incomplete.add(`The history reached the ${HISTORY_MAX_LEDGER_READS}-ledger-read limit (including empty pages and linked records).`); return false; }
    return true;
  };
  const read = async (fn: string, args: string[]) => {
    readings += 1;
    return JSON.parse(await ledger.evaluate(identity, fn, args)) as Record<string, unknown>;
  };
  const size = () => String(Math.min(CHAINCODE_PAGE, budget));
  const nextBookmark = (previous: string, next: string | null) => {
    if (next && next === previous) throw new EndorseError('INVARIANT_VIOLATION', 'The ledger did not advance the history bookmark');
    return next ?? '';
  };

  async function versionsOf(objectType: string, id: string): Promise<KeyVersion[]> {
    const out: KeyVersion[] = []; let bm = '';
    do {
      if (!canReadMore()) break;
      const r = await read('GetHistory', [objectType, JSON.stringify([id]), size(), bm]) as { versions: Raw[]; bookmark: string | null };
      if (!Array.isArray(r.versions) || r.versions.length > Math.min(CHAINCODE_PAGE, budget)) throw new EndorseError('INVARIANT_VIOLATION', 'The ledger returned an oversized history page');
      for (const v of r.versions) {
        out.push({ object: `${objectType}~${id}`, objectType, objectId: id, txId: v.txId, timestamp: v.timestamp, fn: v.fn, ref: v.ref ?? null,
          isDelete: v.isDelete, withheld: v.withheld === true, value: v.withheld ? null : (v.value ?? null) });
      }
      budget -= r.versions.length; bm = nextBookmark(bm, r.bookmark);
    } while (bm);
    return out;
  }
  async function operationsOf(object: string, ref: string): Promise<LedgerOperation[]> {
    const out: LedgerOperation[] = [];
    for (const outcome of ['committed', 'rejected']) {
      let bm = '';
      do {
        if (!canReadMore()) break;
        type Item = Omit<LedgerOperation, 'object' | 'ref' | 'timestamp'> & { txTimestamp: string | null };
        const r = await read('QueryRecords', [ref, outcome, size(), bm]) as { items: Item[]; bookmark: string | null };
        if (!Array.isArray(r.items) || r.items.length > Math.min(CHAINCODE_PAGE, budget)) throw new EndorseError('INVARIANT_VIOLATION', 'The ledger returned an oversized operation page');
        for (const o of r.items) {
          out.push({ object, ref, operationId: o.operationId, fn: o.fn, actorId: o.actorId, outcome: o.outcome, rule: o.rule, txId: o.txId, timestamp: o.txTimestamp });
        }
        budget -= r.items.length; bm = nextBookmark(bm, r.bookmark);
      } while (bm);
    }
    return out;
  }

  const reqVersions = await versionsOf('req', requestId);
  // Linked records, from the ledger itself: the needs the request names, and the outbound shipments of the
  // transactions that changed it (their ref), kept only if the shipment says it carries this request.
  const needs = [...new Set(reqVersions.flatMap(v => Array.isArray(v.value?.shortfallNeedIds) ? v.value!.shortfallNeedIds as string[] : []))].sort();
  const candidates = [...new Set(reqVersions.filter(v => v.fn && SHIPMENT_FUNCTIONS.has(v.fn) && v.ref && v.ref !== requestId).map(v => v.ref!))].sort();
  const shipments: string[] = [];
  const keyVersions = [...reqVersions];
  const operations = await operationsOf(`req~${requestId}`, requestId);
  for (const sid of candidates) {
    if (!canReadMore()) break;
    try {
      const shp = (await read('GetObject', ['shp', JSON.stringify([sid])])).value as Record<string, unknown>;
      if (shp.direction !== 'outbound' || shp.requestId !== requestId) {
        incomplete.add('A shipment referenced by the request history could not be confirmed as linked.');
        continue;
      }
      shipments.push(sid);
    } catch (err) {
      if (!(err instanceof EndorseError) || err.code !== 'NOT_FOUND_OR_OUT_OF_SCOPE') throw err;
      incomplete.add('A shipment referenced by the request history was not readable.');
      continue;
    }
    keyVersions.push(...await versionsOf('shp', sid));
    operations.push(...await operationsOf(`shp~${sid}`, sid));
  }
  for (const nid of needs) {
    if (!canReadMore()) break;
    keyVersions.push(...await versionsOf('pn', nid));
    operations.push(...await operationsOf(`pn~${nid}`, nid));
  }

  const vKey = (v: KeyVersion) => sortKey(v.timestamp, v.txId, v.object);
  const oKey = (o: LedgerOperation) => sortKey(o.timestamp, o.txId, o.object, o.operationId);
  keyVersions.sort((a, b) => compare(vKey(a), vKey(b)));
  operations.sort((a, b) => compare(oKey(a), oKey(b)));

  const notes = [
    ledger.kind === 'fabric' ? 'Read from Hyperledger Fabric (key history from the peer\'s history database).'
      : 'Read from the local development ledger (LEDGER_MODE=local), not Hyperledger Fabric.',
    'Only operations recorded on the ledger are listed. Requests refused before submission (sign-in, role or input checks in the API) are not ledger records.',
    'Times are the transaction timestamps set when each transaction was proposed; the txId locates its block.'
  ];
  const complete = incomplete.size === 0;
  if (!complete) notes.push(...incomplete, 'Incomplete result: more records may exist. Totals count only the records retrieved, not the full ledger history.');
  return {
    requestId, source: ledger.kind, readAt: (opts.now ?? (() => new Date()))().toISOString(), complete,
    linked: { shipments, needs },
    keyVersions: page(keyVersions, vKey, opts.versionsAfter, opts.limit),
    operations: page(operations, oKey, opts.operationsAfter, opts.limit),
    notes
  };
}
