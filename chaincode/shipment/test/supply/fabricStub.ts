// An in-memory stand-in for the Fabric stub that behaves like Fabric inside a transaction (CT-X15): writes are not
// visible to any read (getState or range) until the transaction commits, a deleted key stays in a range read, and
// only the last setEvent of a transaction is kept. commit() applies the writes, as a valid transaction would.
export class FabricLikeStub {
  committed = new Map<string, Buffer>();
  /** Key history as a peer's history database keeps it: every committed write, with its transaction. */
  history = new Map<string, { txId: string; value: Buffer; isDelete: boolean; seconds: number }[]>();
  private writes = new Map<string, Buffer | null>();
  event: { name: string; payload: string } | null = null;
  events: { name: string; payload: string }[] = [];
  txId = ''; time = Date.UTC(2026, 11, 15, 9) / 1000; private n = 0;

  begin(timeS?: number) { this.writes = new Map(); this.event = null; this.n += 1; this.txId = this.n.toString(16).padStart(64, '0'); this.time = timeS ?? this.time + 1; }
  commit() { for (const [k, v] of this.writes) { if (v === null) this.committed.delete(k); else this.committed.set(k, v); const h = this.history.get(k) ?? []; h.push({ txId: this.txId, value: v ?? Buffer.alloc(0), isDelete: v === null, seconds: this.time }); this.history.set(k, h); } if (this.event) this.events.push(this.event); this.writes = new Map(); }
  /** Keys written in the current transaction, in write order (each key once per Fabric write set). */
  writeSet() { return [...this.writes.entries()].map(([key, v]) => ({ key, deleted: v === null, value: v?.toString() })); }

  getTxID() { return this.txId; }
  getTxTimestamp() { return { seconds: { toNumber: () => this.time }, nanos: 0 }; }
  async getState(key: string) { return this.committed.get(key) ?? Buffer.alloc(0); }
  async putState(key: string, value: Buffer) { this.writes.set(key, Buffer.from(value)); }
  async deleteState(key: string) { this.writes.set(key, null); }
  createCompositeKey(type: string, attrs: string[]) { return `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`; }
  splitCompositeKey(key: string) { const parts = key.split('\u0000').slice(1, -1); return { objectType: parts[0], attributes: parts.slice(1) }; }
  async getStateByPartialCompositeKey(type: string, attrs: string[]) {
    const prefix = this.createCompositeKey(type, attrs);
    const items = [...this.committed.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    let i = 0;
    return { next: async () => i < items.length ? { done: false, value: { key: items[i][0], value: items[i++][1] } } : { done: true, value: undefined }, close: async () => undefined } as never;
  }
  /** LevelDB range pagination: next key is the inclusive start of the following page. */
  async getStateByPartialCompositeKeyWithPagination(type: string, attrs: string[], size: number, bookmark: string) {
    const prefix = this.createCompositeKey(type, attrs);
    const items = [...this.committed.entries()].filter(([k]) => k.startsWith(prefix) && (!bookmark || k >= bookmark)).sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const page = items.slice(0, size);
    let i = 0;
    return {
      iterator: { next: async () => i < page.length ? { done: false, value: { key: page[i][0], value: page[i++][1] } } : { done: true }, close: async () => undefined },
      // Real Fabric 2.5.12 / shim 2.5.8 can omit metadata entirely for an empty native range.
      ...(page.length ? { metadata: { bookmark: items[size]?.[0] ?? '', fetchedRecordsCount: page.length } } : {})
    };
  }
  /** Like Fabric 2.x: newest first. */
  async getHistoryForKey(key: string) {
    const items = [...(this.history.get(key) ?? [])].reverse();
    let i = 0;
    return { next: async () => i < items.length ? { done: false, value: { txId: items[i].txId, value: items[i].value, isDelete: items[i].isDelete, timestamp: { seconds: { toNumber: () => items[i++].seconds }, nanos: 0 } } } : { done: true, value: undefined }, close: async () => undefined } as never;
  }
  setEvent(name: string, payload: Buffer) { this.event = { name, payload: payload.toString() }; }
}

export type Identity = { msp: string; attrs: Record<string, string> };
export const ids = {
  reconciler: { msp: 'Org1MSP', attrs: { 'wq.role': 'reconciler' } },
  management: { msp: 'Org1MSP', attrs: { 'wq.role': 'management' } },
  auditor: { msp: 'Org1MSP', attrs: { 'wq.role': 'auditor' } },
  warehouse: { msp: 'Org1MSP', attrs: { 'wq.role': 'warehouse' } },
  procurement: { msp: 'Org1MSP', attrs: { 'wq.role': 'procurement' } },
  gp1App: { msp: 'Org1MSP', attrs: { 'wethaq.role': 'application' } },
  requesterDS: { msp: 'Org2MSP', attrs: { 'wq.role': 'requester', 'wq.unit': 'LOC-DS' } },
  requesterDC: { msp: 'Org2MSP', attrs: { 'wq.role': 'requester', 'wq.unit': 'LOC-DC' } },
  requesterNoUnit: { msp: 'Org2MSP', attrs: { 'wq.role': 'requester' } },
  supplier1: { msp: 'Org3MSP', attrs: { 'wq.role': 'supplier', 'wq.supplier': 'SUP-1' } },
  supplier2: { msp: 'Org3MSP', attrs: { 'wq.role': 'supplier', 'wq.supplier': 'SUP-2' } },
  carrier1: { msp: 'Org4MSP', attrs: { 'wq.role': 'delivery', 'wq.carrier': 'CAR-1' } },
  carrier2: { msp: 'Org4MSP', attrs: { 'wq.role': 'delivery', 'wq.carrier': 'CAR-2' } },
  receiverDS: { msp: 'Org2MSP', attrs: { 'wq.role': 'receiver', 'wq.unit': 'LOC-DS' } },
  receiverDC: { msp: 'Org2MSP', attrs: { 'wq.role': 'receiver', 'wq.unit': 'LOC-DC' } },
  org3AsManagement: { msp: 'Org3MSP', attrs: { 'wq.role': 'management' } }
} satisfies Record<string, Identity>;

export function context(stub: FabricLikeStub, id: Identity, timeS?: number) {
  stub.begin(timeS);
  return { stub, clientIdentity: { getMSPID: () => id.msp, getAttributeValue: (a: string) => id.attrs[a as keyof typeof id.attrs] ?? null } } as never;
}
