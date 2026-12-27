/**
 * Development supply ledger (LEDGER_MODE=local). It runs the real WethaqSupply code (chaincode/shipment/src/supply)
 * in-process against a stub that behaves like Fabric inside a transaction (no read-your-writes), then orders
 * endorsed transactions into blocks and validates them like a peer: a duplicate txId is DUPLICATE_TXID, a read key
 * whose version changed is MVCC_READ_CONFLICT, a range whose keys changed is PHANTOM_READ_CONFLICT; only VALID
 * transactions change the state. Blocks are kept in local_supply_blocks, so the state survives a restart.
 * It has no peers, endorsement policy, orderer, certificates or signatures: identities are trusted by name from
 * fabric/role-identities.conf. It is never evidence of Fabric behaviour (the Fabric smoke test is).
 */
import { randomBytes } from 'node:crypto';
import type { Db } from '../db.js';
import { runWrite } from '../../../chaincode/shipment/src/supply/operation.js';
import { WRITE_FUNCTIONS } from '../../../chaincode/shipment/src/supply/functions.js';
import { READ_FUNCTIONS } from '../../../chaincode/shipment/src/supply/reads.js';
import type { SupplyCtx, SupplyStub } from '../../../chaincode/shipment/src/supply/ctx.js';
import { EndorseError, chaincodeErrorCode, type BlockHandler, type BlockTx, type CommitStatus, type PreparedAttempt, type RoleIdentity, type SupplyLedger, type TxLookup, type Write, fabricKey, pgKey } from './ledger.js';

interface Versioned { value: Buffer; version: string }
interface Endorsed { txId: string; reads: Map<string, string | null>; ranges: { prefix: string; seen: string }[]; writes: Write[]; event: { name: string; payload: string } | null }

export interface LocalSupplyLedger extends SupplyLedger {
  /** Tests: stop cutting blocks automatically, so several submissions land in one block; cut() orders them. */
  setAutoCut(on: boolean): void;
  cut(): Promise<number | null>;
  height(): number;
}

const compositeKey = (type: string, attrs: string[]) => `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`;
const byKey = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export async function localSupplyLedger(opts: { identities: Map<string, RoleIdentity>; db?: Db; batchMs?: number; now?: () => number }): Promise<LocalSupplyLedger> {
  const state = new Map<string, Versioned>();
  const index = new Map<string, { block: number; txIndex: number; code: string }>();
  const blocks: { block: number; txs: BlockTx[] }[] = [];
  const queue: Endorsed[] = [];
  const waiters = new Map<string, ((s: CommitStatus) => void)[]>();
  const listeners = new Set<(b: { block: number; txs: BlockTx[] }) => void>();
  const now = opts.now ?? (() => Date.now());
  let autoCut = true; let timer: NodeJS.Timeout | undefined; let closed = false;

  const apply = (block: number, tx: BlockTx) => {
    if (!index.has(tx.txId)) index.set(tx.txId, { block, txIndex: tx.txIndex, code: tx.code });
    if (tx.code !== 'VALID') return;
    for (const w of tx.writes) {
      if (w.value === null) state.delete(w.key); else state.set(w.key, { value: Buffer.from(w.value), version: `${block}:${tx.txIndex}` });
    }
  };
  if (opts.db) {
    const rows = (await opts.db.query<{ block: string; tx_index: number; tx_id: string; code: string; writes: Write[] }>('SELECT block, tx_index, tx_id, code, writes FROM local_supply_blocks ORDER BY block, tx_index')).rows;
    for (const r of rows) {
      const b = Number(r.block); let entry = blocks.at(-1);
      if (!entry || entry.block !== b) { entry = { block: b, txs: [] }; blocks.push(entry); }
      const tx = { txIndex: r.tx_index, txId: r.tx_id, code: r.code, writes: r.writes.map(w => ({ key: fabricKey(w.key), value: w.value })) };
      entry.txs.push(tx); apply(b, tx);
    }
  }

  function identity(name: string): RoleIdentity {
    const id = opts.identities.get(name);
    if (!id) throw new EndorseError('UNAUTHORIZED_IDENTITY', `UNAUTHORIZED_IDENTITY: unknown identity ${name}`);
    return id;
  }

  /** A stub over the committed state that records what the transaction read (for MVCC) and buffers its writes. */
  function stubFor(txId: string, record: Endorsed | null): SupplyStub {
    const writes = new Map<string, string | null>();
    const ms = now();
    const stub: SupplyStub = {
      async getState(key) { const v = state.get(key); if (record && !record.reads.has(key)) record.reads.set(key, v?.version ?? null); return v ? new Uint8Array(v.value) : new Uint8Array(0); },
      async putState(key, value) { writes.set(key, Buffer.from(value).toString('utf8')); },
      async deleteState(key) { writes.set(key, null); },
      createCompositeKey: compositeKey,
      async getStateByPartialCompositeKey(type, attrs) {
        const prefix = compositeKey(type, attrs);
        const items = [...state.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => byKey(a, b));
        if (record) record.ranges.push({ prefix, seen: items.map(([k, v]) => `${k}@${v.version}`).join('|') });
        let i = 0;
        return { next: async () => i < items.length ? { done: false, value: { key: items[i][0], value: new Uint8Array(items[i++][1].value) } } : { done: true }, close: async () => undefined };
      },
      async getStateByPartialCompositeKeyWithPagination(type, attrs, size, bookmark) {
        // Only CC-R5 uses this read-only query. Emulate the team's LevelDB continuation (inclusive next key).
        if (record) throw new Error('paginated reads are not permitted in write transactions');
        const prefix = compositeKey(type, attrs);
        const items = [...state.entries()].filter(([k]) => k.startsWith(prefix) && (!bookmark || byKey(k, bookmark) >= 0)).sort(([a], [b]) => byKey(a, b));
        const page = items.slice(0, size);
        let i = 0;
        return {
          iterator: { next: async () => i < page.length ? { done: false, value: { key: page[i][0], value: new Uint8Array(page[i++][1].value) } } : { done: true }, close: async () => undefined },
          // Match the Fabric shim: no pagination metadata on an empty raw range.
          ...(page.length ? { metadata: { bookmark: items[size]?.[0] ?? '', fetchedRecordsCount: page.length } } : {})
        };
      },
      async getHistoryForKey(key) {
        // The local development ledger's equivalent of a peer's history database: the VALID writes of the key in block
        // order. A transaction's time is the txTimestamp its own op~ record carries (local blocks keep no timestamp).
        const items: { txId: string; value: Uint8Array; isDelete: boolean; timestamp: { seconds: number; nanos: number } }[] = [];
        for (const b of blocks) for (const t of b.txs) {
          if (t.code !== 'VALID') continue;
          const w = t.writes.find(x => x.key === key);
          if (!w) continue;
          const op = t.writes.find(x => x.key.startsWith('\u0000op\u0000') && x.value !== null);
          const ms = op ? Date.parse(String((JSON.parse(op.value!) as { txTimestamp?: string }).txTimestamp)) : NaN;
          const at = Number.isFinite(ms) ? ms : 0;
          items.push({ txId: t.txId, value: w.value === null ? new Uint8Array(0) : new Uint8Array(Buffer.from(w.value)), isDelete: w.value === null, timestamp: { seconds: Math.floor(at / 1000), nanos: (at % 1000) * 1e6 } });
        }
        items.reverse();                                                                    // newest first, as Fabric 2.x
        let i = 0;
        return { next: async () => i < items.length ? { done: false, value: items[i++] } : { done: true }, close: async () => undefined };
      },
      getTxID: () => txId,
      getTxTimestamp: () => ({ seconds: Math.floor(ms / 1000), nanos: (ms % 1000) * 1e6 }),
      setEvent(name, payload) { if (record) record.event = { name, payload: Buffer.from(payload).toString('utf8') }; }
    };
    if (record) Object.defineProperty(record, 'writes', { get: () => [...writes.entries()].map(([key, value]) => ({ key, value })), enumerable: true });
    return stub;
  }
  const ctxFor = (stub: SupplyStub, id: RoleIdentity): SupplyCtx => ({
    stub,
    clientIdentity: { getMSPID: () => id.msp, getAttributeValue: name => name === 'wq.role' ? id.role : name === id.scopeAttr ? id.scopeValue : null }
  });
  const rethrow = (err: unknown): never => {
    if (err instanceof EndorseError) throw err;
    const message = (err as Error).message ?? String(err);
    throw new EndorseError(chaincodeErrorCode(message), message);
  };

  async function cut(): Promise<number | null> {
    timer = undefined;
    if (!queue.length) return null;
    const block = (blocks.at(-1)?.block ?? 0) + 1;
    const txs: BlockTx[] = [];
    for (const [txIndex, e] of queue.splice(0).entries()) {
      let code = 'VALID';
      if (index.has(e.txId) || txs.some(t => t.txId === e.txId)) code = 'DUPLICATE_TXID';
      else if ([...e.reads].some(([k, v]) => (state.get(k)?.version ?? null) !== v)) code = 'MVCC_READ_CONFLICT';
      else if (e.ranges.some(r => [...state.entries()].filter(([k]) => k.startsWith(r.prefix)).sort(([a], [b]) => byKey(a, b)).map(([k, v]) => `${k}@${v.version}`).join('|') !== r.seen)) code = 'PHANTOM_READ_CONFLICT';
      const tx: BlockTx = { txIndex, txId: e.txId, code, writes: e.writes };
      txs.push(tx);
      // A duplicate changes nothing, and the txId keeps pointing at the first transaction (Phase 00A F-5).
      if (code !== 'DUPLICATE_TXID') apply(block, tx);
    }
    if (opts.db) {
      for (const tx of txs) {
        await opts.db.query('INSERT INTO local_supply_blocks (block, tx_index, tx_id, code, writes) VALUES ($1, $2, $3, $4, $5)', [block, tx.txIndex, tx.txId, tx.code, JSON.stringify(tx.writes.map(w => ({ key: pgKey(w.key), value: w.value })))]);
      }
    }
    const entry = { block, txs }; blocks.push(entry);
    for (const tx of txs) {
      for (const w of waiters.get(tx.txId) ?? []) w({ code: tx.code, block });
      waiters.delete(tx.txId);
    }
    for (const l of listeners) l(entry);
    return block;
  }
  const schedule = () => { if (autoCut && !timer && !closed) timer = setTimeout(() => { void cut(); }, opts.batchMs ?? 20); };

  const ledger: LocalSupplyLedger = {
    kind: 'local',
    async prepare(identityName, fn, args) {
      const id = identity(identityName);
      const txId = randomBytes(32).toString('hex');
      let endorsed: Endorsed | null = null;
      const attempt: PreparedAttempt = {
        txId,
        async endorse() {
          const spec = WRITE_FUNCTIONS[fn];
          if (!spec) throw new EndorseError('INTERNAL', `unknown write function ${fn}`);
          const record: Endorsed = { txId, reads: new Map(), ranges: [], writes: [], event: null };
          const stub = stubFor(txId, record);
          let result: string;
          try { result = await runWrite(ctxFor(stub, id), spec, args[0]); } catch (err) { return rethrow(err); }
          endorsed = { ...record, writes: record.writes };
          return result;
        },
        async submit() {
          if (!endorsed) throw new Error('submit before endorse');
          queue.push(endorsed); schedule();
        },
        status(timeoutMs) {
          const known = index.get(txId);
          if (known) return Promise.resolve({ code: known.code, block: known.block });
          return new Promise(resolve => {
            const t = setTimeout(() => resolve(null), timeoutMs);
            const list = waiters.get(txId) ?? []; list.push(s => { clearTimeout(t); resolve(s); }); waiters.set(txId, list);
          });
        }
      };
      return attempt;
    },
    async evaluate(identityName, fn, args) {
      const id = identity(identityName);
      const read = READ_FUNCTIONS[fn];
      if (!read) throw new EndorseError('INTERNAL', `unknown read function ${fn}`);
      try { return await read(ctxFor(stubFor(randomBytes(32).toString('hex'), null), id), ...args); } catch (err) { return rethrow(err); }
    },
    async lookup(txId): Promise<TxLookup> {
      const known = index.get(txId);
      return known ? { found: true, code: known.code, block: known.block, txIndex: known.txIndex } : { found: false };
    },
    blocks(fromBlock, onBlock: BlockHandler, onError) {
      let stopped = false; let chain = Promise.resolve();
      const deliver = (b: { block: number; txs: BlockTx[] }) => {
        if (b.block < fromBlock) return;
        chain = chain.then(() => stopped ? undefined : onBlock(b.block, b.txs)).catch(err => { stopped = true; onError?.(err as Error); });
      };
      for (const b of blocks) deliver(b);
      listeners.add(deliver);
      return () => { stopped = true; listeners.delete(deliver); };
    },
    async lastBlock() { return blocks.at(-1)?.block ?? -1; },
    async close() { closed = true; if (timer) clearTimeout(timer); listeners.clear(); },
    setAutoCut(on) { autoCut = on; if (on && queue.length) schedule(); },
    cut,
    height: () => blocks.at(-1)?.block ?? 0
  };
  return ledger;
}
