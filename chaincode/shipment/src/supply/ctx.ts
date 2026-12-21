/**
 * The part of Fabric's transaction context that WethaqSupply uses. Declared here instead of importing
 * fabric-contract-api, so the same code runs in the chaincode (where Fabric's Context satisfies it) and in the
 * API's local development ledger (LEDGER_MODE=local), which has no Fabric packages.
 */
export interface StateIterator {
  next(): Promise<{ done?: boolean; value?: { key: string; value: Uint8Array } }>;
  close(): Promise<void>;
}

/** One committed version of a key (Fabric's history database, via getHistoryForKey). */
export interface KeyModification { txId: string; value: Uint8Array; isDelete: boolean; timestamp: { seconds: unknown; nanos: number } }
export interface HistoryIterator {
  next(): Promise<{ done?: boolean; value?: KeyModification }>;
  close(): Promise<void>;
}

export interface SupplyStub {
  getState(key: string): Promise<Uint8Array>;
  putState(key: string, value: Uint8Array): Promise<void>;
  deleteState(key: string): Promise<void>;
  createCompositeKey(objectType: string, attributes: string[]): string;
  getStateByPartialCompositeKey(objectType: string, attributes: string[]): Promise<StateIterator>;
  /** Fabric's native range pagination, read-only CC-R5. The shim can omit metadata for an empty range. */
  getStateByPartialCompositeKeyWithPagination(objectType: string, attributes: string[], pageSize: number, bookmark: string): Promise<{ iterator: StateIterator; metadata?: { bookmark: string; fetchedRecordsCount: number } }>;
  /** Read-only functions only (CC-R4): never used in a write, so it adds nothing to a write's read set. */
  getHistoryForKey(key: string): Promise<HistoryIterator>;
  getTxID(): string;
  getTxTimestamp(): { seconds: unknown; nanos: number };
  setEvent(name: string, payload: Uint8Array): void;
}

export interface SupplyCtx {
  stub: SupplyStub;
  clientIdentity: { getMSPID(): string; getAttributeValue(name: string): string | null };
}
