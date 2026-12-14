/**
 * TxState (Chaincode Design V1.2 §2.9, CR-06). Fabric has no read-your-writes: getState after putState in the same
 * transaction returns the committed value, and deleteState does not remove a key from a range read. Every GP2
 * function reads and writes through this layer, which keeps the transaction's writes in memory, merges them into
 * reads and range reads, and writes each changed key once, in key order, at flush().
 */
import type { ChaincodeStub } from 'fabric-shim';
import { stableStringify } from './canonical';

/** One change of the world state, as events and the projector carry it (CR-07). */
export type LedgerChange =
  | { action: 'PUT'; key: string; value: unknown }
  | { action: 'DELETE'; key: string };

type Pending = { value: unknown } | { deleted: true };
export type Stub = Pick<ChaincodeStub, 'getState' | 'putState' | 'deleteState' | 'createCompositeKey' | 'getStateByPartialCompositeKey' | 'splitCompositeKey'>;

/** Byte order of keys, which is how Fabric sorts a range. */
const byKey = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

export class TxState {
  private readonly pending = new Map<string, Pending>();
  private flushed = false;

  constructor(private readonly stub: Stub) {}

  key(type: string, attrs: string[]): string { return this.stub.createCompositeKey(type, attrs); }

  async get<T>(key: string): Promise<T | null> {
    const p = this.pending.get(key);
    if (p) return 'deleted' in p ? null : structuredClone(p.value) as T;
    const bytes = await this.stub.getState(key);
    return bytes && bytes.length ? JSON.parse(Buffer.from(bytes).toString('utf8')) as T : null;
  }

  put(key: string, value: unknown): void { this.assertOpen(); this.pending.set(key, { value: structuredClone(value) }); }

  delete(key: string): void { this.assertOpen(); this.pending.set(key, { deleted: true }); }

  /**
   * Range read over a composite-key prefix, merged with this transaction's writes: keys deleted here are left out,
   * keys created here are added, all in key order. Only getStateByPartialCompositeKey is used (§2.5), so Fabric
   * detects phantom reads at validation.
   */
  async range<T>(type: string, attrs: string[]): Promise<{ key: string; value: T }[]> {
    const prefix = this.key(type, attrs);
    const found = new Map<string, T>();
    const it = await this.stub.getStateByPartialCompositeKey(type, attrs);
    try {
      for (let r = await it.next(); !r.done; r = await it.next()) {
        found.set(r.value.key, JSON.parse(Buffer.from(r.value.value).toString('utf8')) as T);
      }
    } finally { await it.close(); }
    for (const [key, p] of this.pending) {
      if (!key.startsWith(prefix)) continue;
      if ('deleted' in p) found.delete(key); else found.set(key, structuredClone(p.value) as T);
    }
    return [...found.keys()].sort(byKey).map(key => ({ key, value: found.get(key)! }));
  }

  /** Changes so far, in key order (also what flush() writes). */
  changes(): LedgerChange[] {
    return [...this.pending.keys()].sort(byKey).map(key => {
      const p = this.pending.get(key)!;
      return 'deleted' in p ? { action: 'DELETE', key } : { action: 'PUT', key, value: p.value };
    });
  }

  /** Writes every changed key once, in key order, and returns the changes. The state is closed afterwards. */
  async flush(): Promise<LedgerChange[]> {
    this.assertOpen();
    const changes = this.changes();
    for (const c of changes) {
      if (c.action === 'DELETE') await this.stub.deleteState(c.key);
      else await this.stub.putState(c.key, Buffer.from(stableStringify(c.value)));
    }
    this.flushed = true;
    return changes;
  }

  private assertOpen() { if (this.flushed) throw new Error('TxState already flushed'); }
}
