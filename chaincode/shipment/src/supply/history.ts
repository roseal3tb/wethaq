/**
 * F-02: the ledger's own history, read-only (Chaincode Design V1.2 §CC-R, Proposal F-02).
 *
 * Two kinds, never mixed:
 *  - CC-R4 GetHistory: raw key history. Every committed version of one object's key, from the peer's history
 *    database (getHistoryForKey): txId, timestamp, isDelete and the value. It shows how the object changed, not who
 *    tried what.
 *  - CC-R5 QueryRecords: business-operation history. The committed operations recorded on rec~ref~txId, and the
 *    business rejections recorded on rej~ (refHash only, matched by hashing ref). Rejections made before submission
 *    (authentication, role, input) never reach the ledger and are not here.
 *
 * Access is the chaincode's: the object read rule of CC-R1 for the object, every historical version checked again
 * (a version the caller could not read then is withheld) and redacted, and canReadOperation for every operation.
 * Ordering and pages are deterministic and bounded; a bookmark that does not match the page boundary is refused.
 */
import { canReadOperation, redactFor } from './access';
import { sha256, stableStringify } from './canonical';
import type { SupplyCtx } from './ctx';
import { WqError } from './errors';
import { callerScope } from './identity';
import { opKey, type OperationRecord } from './operation';
import { mayReadObject, parseObjectRef } from './reads';
import { isIdentifier } from './schema';
import { TxState } from './txstate';

export const MAX_PAGE = 100;
/** The most versions one key may have for CC-R4 to answer (beyond it: INVALID_INPUT, never a silent cut). */
export const MAX_KEY_VERSIONS = 1000;
/** At most one native peer page per CC-R5 call, including nonmatching or inaccessible rows. */
export const RECORD_SCAN_LIMIT = MAX_PAGE;

function pageSizeOf(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PAGE) throw new WqError('INVALID_INPUT', `pageSize must be an integer from 1 to ${MAX_PAGE}`);
  return n;
}

function secondsOf(raw: unknown): number {
  if (typeof raw === 'number') return raw;
  const r = raw as { toNumber?: () => number; low?: number } | string | bigint;
  if (typeof r === 'string' || typeof r === 'bigint') return Number(r);
  return r.toNumber ? r.toNumber() : Number(r.low);
}

function parse(bytes: Uint8Array): Record<string, unknown> | null {
  if (!bytes || bytes.length === 0) return null;
  try { return JSON.parse(Buffer.from(bytes).toString('utf8')) as Record<string, unknown>; } catch { return null; }
}

/**
 * CC-R4. GetHistory("req", '["REQ-1"]', "50", "") -> the versions of req~REQ-1, oldest first.
 * bookmark: "" for the first page, then the returned one ("<index>:<txId of the last version returned>").
 */
export async function getHistory(ctx: SupplyCtx, objectType: string, attributes: string, pageSize: string, bookmark: string): Promise<string> {
  const attrs = parseObjectRef(objectType, attributes);
  const size = pageSizeOf(pageSize);
  const caller = callerScope(ctx);
  const tx = new TxState(ctx.stub);
  const key = tx.key(objectType, attrs);
  const current = await tx.get<Record<string, unknown>>(key);
  if (!current || !(await mayReadObject(tx, caller, objectType, attrs, current))) throw new WqError('NOT_FOUND_OR_OUT_OF_SCOPE');

  const versions: { txId: string; ms: number; isDelete: boolean; value: Record<string, unknown> | null }[] = [];
  const it = await ctx.stub.getHistoryForKey(key);
  try {
    for (let r = await it.next(); !r.done && r.value; r = await it.next()) {
      if (versions.length >= MAX_KEY_VERSIONS) throw new WqError('INVALID_INPUT', `the key has more than ${MAX_KEY_VERSIONS} versions`);
      const m = r.value;
      versions.push({ txId: m.txId, ms: secondsOf(m.timestamp.seconds) * 1000 + Math.floor((m.timestamp.nanos ?? 0) / 1e6), isDelete: m.isDelete, value: m.isDelete ? null : parse(m.value) });
    }
  } finally { await it.close(); }
  // Fabric returns the history newest first; the order here does not depend on that: transaction time, then txId.
  versions.sort((a, b) => a.ms - b.ms || (a.txId < b.txId ? -1 : a.txId > b.txId ? 1 : 0));

  let start = 0;
  if (bookmark !== '') {
    const m = /^(\d{1,4}):([0-9a-f]{1,128})$/.exec(bookmark);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > versions.length || versions[Number(m[1]) - 1].txId !== m[2]) throw new WqError('INVALID_INPUT', 'bookmark does not match this history');
    start = Number(m[1]);
  }
  const page = versions.slice(start, start + size);
  const org1 = caller.msp === 'Org1MSP';
  const items = [];
  for (const v of page) {
    const t = await tx.get<{ ref?: string; fn?: string }>(tx.key('tx', [v.txId]));
    const base = { txId: v.txId, timestamp: new Date(v.ms).toISOString(), isDelete: v.isDelete, fn: t?.fn ?? null, ...(org1 ? { ref: t?.ref ?? null } : {}) };
    if (v.isDelete || !v.value) { items.push({ ...base, value: null }); continue; }
    // the caller reads the object today; each version is checked on its own, so history shows nothing the caller could not have read
    if (!(await mayReadObject(tx, caller, objectType, attrs, v.value))) { items.push({ ...base, withheld: true }); continue; }
    items.push({ ...base, value: redactFor(caller, objectType, v.value) });
  }
  const end = start + page.length;
  return stableStringify({
    kind: 'keyHistory', objectType, attributes: attrs, total: versions.length, versions: items,
    bookmark: end < versions.length ? `${end}:${versions[end - 1].txId}` : null
  });
}

/**
 * CC-R5. Native read-only composite-key pagination, not an iterator that starts over at every bookmark.
 * A page may be sparse or empty after scope/ref filtering; its continuation is still the peer's bookmark.
 * The peer's range bookmarks (LevelDB on the team network) are full composite keys, encoded for transport.
 * They must stay inside the queried prefix; scope/ref checks apply on every row, regardless of cursor.
 */
function decodeRecordBookmark(token: string, prefix: string): string {
  if (token === '') return '';
  if (token.length > 512 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new WqError('INVALID_INPUT', 'invalid record bookmark');
  const key = Buffer.from(token, 'base64url').toString('utf8');
  if (Buffer.from(key, 'utf8').toString('base64url') !== token || !key.startsWith(prefix) || !isIdentifier(splitLast(key)) || key !== prefix + splitLast(key) + '\u0000') {
    throw new WqError('INVALID_INPUT', 'bookmark is outside the record range');
  }
  return key;
}

export async function queryRecords(ctx: SupplyCtx, ref: string, outcome: string, pageSize: string, bookmark: string): Promise<string> {
  if (!isIdentifier(ref)) throw new WqError('INVALID_INPUT', 'ref must be an identifier');
  if (outcome !== 'committed' && outcome !== 'rejected') throw new WqError('INVALID_INPUT', 'outcome must be committed or rejected');
  const size = Math.min(pageSizeOf(pageSize), RECORD_SCAN_LIMIT);
  const caller = callerScope(ctx);
  const tx = new TxState(ctx.stub);
  const items: Record<string, unknown>[] = [];
  const committed = outcome === 'committed';
  const type = committed ? 'rec' : 'rej';
  const attrs = committed ? [ref] : [];
  const prefix = ctx.stub.createCompositeKey(type, attrs);
  const start = decodeRecordBookmark(bookmark, prefix);
  const refHash = sha256(ref);
  const { iterator: it, metadata } = await ctx.stub.getStateByPartialCompositeKeyWithPagination(type, attrs, size, start);
  let scanned = 0; let last = '';
  try {
    for (let r = await it.next(); !r.done && r.value; r = await it.next()) {
      if (++scanned > size || !r.value.key.startsWith(prefix) ||
          r.value.key !== prefix + splitLast(r.value.key) + '\u0000' ||
          (start && r.value.key < start)) throw new WqError('INVARIANT_VIOLATION', 'peer returned records outside the requested page');
      if (last && r.value.key <= last) throw new WqError('INVARIANT_VIOLATION', 'peer returned unordered records');
      last = r.value.key;
      const id = splitLast(r.value.key);
      if (committed) {
        const rec = parse(r.value.value) as { fn: string; operationId: string; actorId?: string; scope: OperationRecord['scope']; txTimestamp?: string } | null;
        if (!rec || !canReadOperation(caller, { scope: rec.scope } as OperationRecord)) continue;
        items.push({ operationId: rec.operationId, fn: rec.fn, actorId: rec.actorId ?? null, outcome: 'Committed', rule: null, txId: id, txTimestamp: rec.txTimestamp ?? null });
      } else {
        const rej = parse(r.value.value) as { fn: string; rule: string; refHash: string; actorId?: string; scope: OperationRecord['scope']; txId: string } | null;
        if (!rej || rej.refHash !== refHash || !canReadOperation(caller, { scope: rej.scope } as OperationRecord)) continue;
        const op = await tx.get<OperationRecord>(opKey(tx, id));
        items.push({ operationId: id, fn: rej.fn, actorId: rej.actorId ?? null, outcome: 'Rejected', rule: rej.rule, txId: rej.txId, txTimestamp: op?.txTimestamp ?? null });
      }
    }
  } finally { await it.close(); }
  // A continuation must advance inside the same range. Fail explicitly rather than silently truncating on an invalid peer response.
  // Fabric 2.5.12 with shim 2.5.8 omits metadata when the native range is empty.
  // A raw page containing rows without metadata is unexpected: never report it as complete.
  if (!metadata && scanned !== 0) throw new WqError('INVARIANT_VIOLATION', 'peer omitted metadata for a nonempty record page');
  const next = metadata?.bookmark ?? '';
  if (next && (next <= (last || start) || !next.startsWith(prefix) || next !== prefix + splitLast(next) + '\u0000' || !isIdentifier(splitLast(next)))) {
    throw new WqError('INVARIANT_VIOLATION', 'peer returned an invalid record continuation');
  }
  return stableStringify({ kind: 'operations', ref, outcome, items, scanned, bookmark: next ? Buffer.from(next, 'utf8').toString('base64url') : null });
}

/** The last attribute of a composite key (\u0000type\u0000a\u0000b\u0000 -> b). */
function splitLast(key: string): string {
  const parts = key.split('\u0000');
  return parts[parts.length - 2];
}
