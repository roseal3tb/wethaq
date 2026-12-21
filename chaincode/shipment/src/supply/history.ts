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
/** The most rej~ keys one CC-R5 call examines; the bookmark continues the scan. */
export const REJECTION_SCAN_LIMIT = 500;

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
 * CC-R5. QueryRecords("REQ-1", "committed" | "rejected", "50", "") -> the business operations whose ref is REQ-1.
 * committed: rec~REQ-1~txId in key order; bookmark = the last txId examined.
 * rejected: rej~ scanned (it carries refHash, not ref) at most REJECTION_SCAN_LIMIT keys per call; bookmark = the
 * last operationId examined. Pages may hold fewer items than pageSize; null bookmark = done.
 */
export async function queryRecords(ctx: SupplyCtx, ref: string, outcome: string, pageSize: string, bookmark: string): Promise<string> {
  if (!isIdentifier(ref)) throw new WqError('INVALID_INPUT', 'ref must be an identifier');
  if (outcome !== 'committed' && outcome !== 'rejected') throw new WqError('INVALID_INPUT', 'outcome must be committed or rejected');
  if (bookmark !== '' && !isIdentifier(bookmark)) throw new WqError('INVALID_INPUT', 'bookmark must be empty or an identifier');
  const size = pageSizeOf(pageSize);
  const caller = callerScope(ctx);
  const tx = new TxState(ctx.stub);
  const items: Record<string, unknown>[] = [];
  let last: string | null = null; let more = false;

  if (outcome === 'committed') {
    const it = await ctx.stub.getStateByPartialCompositeKey('rec', [ref]);
    try {
      for (let r = await it.next(); !r.done && r.value; r = await it.next()) {
        const txId = splitLast(r.value.key);
        if (bookmark !== '' && txId <= bookmark) continue;
        if (items.length >= size) { more = true; break; }
        last = txId;
        const rec = parse(r.value.value) as { fn: string; operationId: string; actorId?: string; scope: OperationRecord['scope']; txTimestamp?: string } | null;
        if (!rec || !canReadOperation(caller, { scope: rec.scope } as OperationRecord)) continue;
        items.push({ operationId: rec.operationId, fn: rec.fn, actorId: rec.actorId ?? null, outcome: 'Committed', rule: null, txId, txTimestamp: rec.txTimestamp ?? null });
      }
    } finally { await it.close(); }
  } else {
    const refHash = sha256(ref);
    let scanned = 0;
    const it = await ctx.stub.getStateByPartialCompositeKey('rej', []);
    try {
      for (let r = await it.next(); !r.done && r.value; r = await it.next()) {
        const operationId = splitLast(r.value.key);
        if (bookmark !== '' && operationId <= bookmark) continue;
        if (scanned >= REJECTION_SCAN_LIMIT || items.length >= size) { more = true; break; }
        scanned += 1; last = operationId;
        const rej = parse(r.value.value) as { fn: string; rule: string; refHash: string; actorId?: string; scope: OperationRecord['scope']; txId: string } | null;
        if (!rej || rej.refHash !== refHash || !canReadOperation(caller, { scope: rej.scope } as OperationRecord)) continue;
        const op = await tx.get<OperationRecord>(opKey(tx, operationId));
        items.push({ operationId, fn: rej.fn, actorId: rej.actorId ?? null, outcome: 'Rejected', rule: rej.rule, txId: rej.txId, txTimestamp: op?.txTimestamp ?? null });
      }
    } finally { await it.close(); }
  }
  return stableStringify({ kind: 'operations', ref, outcome, items, bookmark: more ? last : null });
}

/** The last attribute of a composite key (\u0000type\u0000a\u0000b\u0000 -> b). */
function splitLast(key: string): string {
  const parts = key.split('\u0000');
  return parts[parts.length - 2];
}
