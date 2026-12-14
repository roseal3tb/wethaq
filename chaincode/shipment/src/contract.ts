import { Context, Contract, Info, Returns, Transaction } from 'fabric-contract-api';
import { applyOperation, checkRules, compareShipment, LEDGER_OPERATIONS, NEXT_STATUS, recordQuantity, type LedgerOperation, type LedgerRecord, type LedgerShipment } from './rules';
import { runRequestOperation, type LedgerRequest, type LedgerRequestRecord, type RequestInput, type RequestOperation } from './requestRules';

const RECORD = 'record';
/** Index from a transaction id to its record (composite key tx~txId), for ReadTransactionRecord. */
const TX_INDEX = 'tx';
/** Records of supply requests (composite key reqrecord~requestId~txId), kept apart from the shipment records. */
const REQUEST_RECORD = 'reqrecord';
const REQUEST_ID = /^REQ-\d{4}-\d{4,6}$/;
const MAX_PAGE = 200;

/** Serialises with sorted keys, so every endorsing peer writes byte-identical values. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export interface Outcome { passed: boolean; record: LedgerRecord; shipment?: LedgerShipment; failedRule?: string; failure?: string; reason?: string; }

/**
 * Wethaq shipment contract.
 * World state holds one entry per shipment (key = shipment id) and one entry per submitted operation
 * (composite key record~shipmentId~txId). A rejected operation does not change the shipment but is
 * still written as a record, so every attempt is kept on the ledger with its failed rule.
 * Only the limited transfer data of Table 4.8 is stored: no names, notes or inventory levels.
 */
@Info({ title: 'WethaqShipment', description: 'Shipment transfer records for Wethaq' })
export class ShipmentContract extends Contract {
  constructor() { super('WethaqShipment'); }

  private timestamp(ctx: Context): string {
    const ts = ctx.stub.getTxTimestamp();
    const raw = ts.seconds as unknown as number | { toNumber?: () => number; low?: number };
    const seconds = typeof raw === 'number' ? raw : raw.toNumber ? raw.toNumber() : Number(raw.low);
    return new Date(seconds * 1000 + Math.floor(ts.nanos / 1e6)).toISOString();
  }

  private async getShipment(ctx: Context, shipmentId: string): Promise<LedgerShipment | null> {
    const bytes = await ctx.stub.getState(shipmentId);
    return bytes && bytes.length ? JSON.parse(Buffer.from(bytes).toString('utf8')) as LedgerShipment : null;
  }

  private async putRecord(ctx: Context, record: LedgerRecord) {
    const key = ctx.stub.createCompositeKey(RECORD, [record.shipmentId, record.txId]);
    await ctx.stub.putState(key, Buffer.from(stableStringify(record)));
    await ctx.stub.putState(ctx.stub.createCompositeKey(TX_INDEX, [record.txId]), Buffer.from(stableStringify({ shipmentId: record.shipmentId })));
  }

  private static readonly SHIPMENT_ID = /^[A-Za-z0-9-]{1,64}$/;

  /** Registers a planner's approved request. Submitted by the issuing organization (Org1). */
  @Transaction()
  @Returns('string')
  public async RegisterRequest(ctx: Context, shipmentId: string, partId: string, requestedQty: string): Promise<string> {
    const msp = ctx.clientIdentity.getMSPID();
    if (msp !== 'Org1MSP') throw new Error(`Only Org1 (Issuing) can register shipment requests; caller is ${msp}`);
    if (!/^[A-Z0-9-]{1,64}$/.test(shipmentId) || !/^SP-\d{3}$/.test(partId)) throw new Error('Invalid shipment or part identifier');
    const qty = Number(requestedQty);
    if (!Number.isInteger(qty) || qty <= 0) throw new Error('Requested quantity must be a positive whole number');
    if (await this.getShipment(ctx, shipmentId)) throw new Error(`Shipment ${shipmentId} already exists`);
    const txId = ctx.stub.getTxID(); const timestamp = this.timestamp(ctx);
    const shipment: LedgerShipment = { docType: 'shipment', shipmentId, partId, requestedQty: qty, status: 'Requested', updatedAt: timestamp, lastTxId: txId };
    const record: LedgerRecord = { docType: 'record', txId, shipmentId, partId, operation: 'request', quantity: qty, org: msp, toStatus: 'Requested', status: 'Committed', timestamp };
    await ctx.stub.putState(shipmentId, Buffer.from(stableStringify(shipment)));
    await this.putRecord(ctx, record);
    ctx.stub.setEvent('ShipmentRegistered', Buffer.from(stableStringify(record)));
    return stableStringify({ passed: true, record, shipment } satisfies Outcome);
  }

  @Transaction()
  @Returns('string')
  public async Dispatch(ctx: Context, shipmentId: string, qty: string): Promise<string> { return this.operate(ctx, 'dispatch', shipmentId, Number(qty)); }

  @Transaction()
  @Returns('string')
  public async MarkInTransit(ctx: Context, shipmentId: string): Promise<string> { return this.operate(ctx, 'transit', shipmentId, 0); }

  @Transaction()
  @Returns('string')
  public async Receive(ctx: Context, shipmentId: string, qty: string): Promise<string> { return this.operate(ctx, 'receive', shipmentId, Number(qty)); }

  /** Records part of a receipt; the shipment stays open until the rest is received (version 2). */
  @Transaction()
  @Returns('string')
  public async ReceivePartial(ctx: Context, shipmentId: string, qty: string): Promise<string> { return this.operate(ctx, 'receivePartial', shipmentId, Number(qty)); }

  /** Cancels a shipment that is not yet in transit. Submitted by the issuing organization (version 2). */
  @Transaction()
  @Returns('string')
  public async Cancel(ctx: Context, shipmentId: string): Promise<string> { return this.operate(ctx, 'cancel', shipmentId, 0); }

  /** Returns received items to the issuing organization. Submitted by the receiving organization (version 2). */
  @Transaction()
  @Returns('string')
  public async Return(ctx: Context, shipmentId: string, qty: string): Promise<string> { return this.operate(ctx, 'return', shipmentId, Number(qty)); }

  private async operate(ctx: Context, operation: LedgerOperation, shipmentId: string, qty: number): Promise<string> {
    if (typeof shipmentId !== 'string' || !ShipmentContract.SHIPMENT_ID.test(shipmentId)) throw new Error('Invalid shipment identifier');
    const msp = ctx.clientIdentity.getMSPID();
    const txId = ctx.stub.getTxID(); const timestamp = this.timestamp(ctx);
    const current = await this.getShipment(ctx, shipmentId);
    const check = checkRules(operation, current, qty, msp);
    const record: LedgerRecord = {
      docType: 'record', txId, shipmentId, partId: current?.partId ?? 'N/A', operation,
      quantity: recordQuantity(operation, current, qty), org: msp,
      fromStatus: current?.status, toStatus: check.passed ? NEXT_STATUS[operation] : undefined,
      status: check.passed ? 'Committed' : 'Rejected', failedRule: check.failedRule, reason: check.reason, timestamp
    };
    let shipment = current ?? undefined;
    if (check.passed && current) {
      shipment = applyOperation(current, operation, record.quantity, txId, timestamp);
      await ctx.stub.putState(shipmentId, Buffer.from(stableStringify(shipment)));
    }
    await this.putRecord(ctx, record);
    ctx.stub.setEvent(check.passed ? 'ShipmentUpdated' : 'OperationRejected', Buffer.from(stableStringify(record)));
    return stableStringify({ passed: check.passed, record, shipment, failedRule: check.failedRule, failure: check.failure, reason: check.reason } satisfies Outcome);
  }

  @Transaction(false)
  @Returns('string')
  public async ReadShipment(ctx: Context, shipmentId: string): Promise<string> {
    const shipment = await this.getShipment(ctx, shipmentId);
    return shipment ? stableStringify(shipment) : '';
  }

  /** One transaction record by its Fabric transaction id, or '' when the ledger has no such record. */
  @Transaction(false)
  @Returns('string')
  public async ReadTransactionRecord(ctx: Context, txId: string): Promise<string> {
    if (!/^[0-9a-f]{64}$/.test(txId)) throw new Error('Invalid transaction id');
    const pointer = await ctx.stub.getState(ctx.stub.createCompositeKey(TX_INDEX, [txId]));
    if (!pointer || !pointer.length) return '';
    const { shipmentId, requestId } = JSON.parse(Buffer.from(pointer).toString('utf8')) as { shipmentId?: string; requestId?: string };
    // GP2 (WethaqSupply) transactions share the tx~ index; their records are read with WethaqSupply functions.
    if (!shipmentId && !requestId) return '';
    const bytes = requestId
      ? await ctx.stub.getState(ctx.stub.createCompositeKey(REQUEST_RECORD, [requestId, txId]))
      : await ctx.stub.getState(ctx.stub.createCompositeKey(RECORD, [shipmentId!, txId]));
    return bytes && bytes.length ? Buffer.from(bytes).toString('utf8') : '';
  }

  /**
   * Transaction records, optionally for one shipment and filtered by operation and outcome, one page at a time.
   * Arguments: shipmentId ('' for all), operation ('' or request, dispatch, transit, receive, receivePartial, cancel, return),
   * status ('' or Committed/Rejected), pageSize (1-200), bookmark ('' for the first page).
   */
  @Transaction(false)
  @Returns('string')
  public async QueryTransactionRecords(ctx: Context, shipmentId: string, operation: string, status: string, pageSize: string, bookmark: string): Promise<string> {
    if (shipmentId && !ShipmentContract.SHIPMENT_ID.test(shipmentId)) throw new Error('Invalid shipment identifier');
    if (operation && operation !== 'request' && !LEDGER_OPERATIONS.includes(operation as LedgerOperation)) throw new Error('Invalid operation');
    if (status && !['Committed', 'Rejected'].includes(status)) throw new Error('Invalid status');
    const size = Number(pageSize || 50);
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE) throw new Error(`pageSize must be between 1 and ${MAX_PAGE}`);
    const { iterator, metadata } = await ctx.stub.getStateByPartialCompositeKeyWithPagination(RECORD, shipmentId ? [shipmentId] : [], size, bookmark || '');
    const records: LedgerRecord[] = [];
    try {
      for (let res = await iterator.next(); !res.done; res = await iterator.next()) {
        const record = JSON.parse(Buffer.from(res.value.value).toString('utf8')) as LedgerRecord;
        if ((!operation || record.operation === operation) && (!status || record.status === status)) records.push(record);
      }
    } finally { await iterator.close(); }
    return stableStringify({ records, bookmark: metadata?.bookmark ?? '', fetched: metadata?.fetchedRecordsCount ?? records.length });
  }

  /**
   * Compares an off-chain copy of a shipment with the ledger state, on the peer.
   * expected: JSON with any of partId, requestedQty, dispatchedQty, receivedQty, returnedQty, status, lastTxId.
   * Returns { found, match, differences[], ledger }. Read-only: it never changes the ledger.
   */
  @Transaction(false)
  @Returns('string')
  public async VerifyShipment(ctx: Context, shipmentId: string, expected: string): Promise<string> {
    let claim: Record<string, unknown>;
    try { claim = JSON.parse(expected || '{}'); } catch { throw new Error('expected must be JSON'); }
    const shipment = await this.getShipment(ctx, shipmentId);
    if (!shipment) return stableStringify({ found: false, match: false, differences: ['The shipment has no ledger record'] });
    const differences = compareShipment(claim, shipment);
    return stableStringify({ found: true, match: differences.length === 0, differences, ledger: shipment });
  }

  /** Every record (accepted or rejected) for one shipment, in commit order. */
  @Transaction(false)
  @Returns('string')
  public async GetHistory(ctx: Context, shipmentId: string): Promise<string> {
    const records: LedgerRecord[] = [];
    const iterator = await ctx.stub.getStateByPartialCompositeKey(RECORD, [shipmentId]);
    try {
      for (let res = await iterator.next(); !res.done; res = await iterator.next()) {
        records.push(JSON.parse(Buffer.from(res.value.value).toString('utf8')));
      }
    } finally { await iterator.close(); }
    records.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.txId.localeCompare(b.txId));
    return stableStringify(records);
  }

  // -------------------------------------------------------------------------------------------------
  // Supply requests (version 3): request -> management decision -> fulfilment. Rules in requestRules.ts.
  // -------------------------------------------------------------------------------------------------

  private async getRequest(ctx: Context, requestId: string): Promise<LedgerRequest | null> {
    const bytes = await ctx.stub.getState(requestId);
    return bytes && bytes.length ? JSON.parse(Buffer.from(bytes).toString('utf8')) as LedgerRequest : null;
  }

  private async requestOperation(ctx: Context, operation: RequestOperation, requestId: string, input: RequestInput): Promise<string> {
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId)) throw new Error('Invalid request identifier');
    const msp = ctx.clientIdentity.getMSPID();
    const txId = ctx.stub.getTxID(); const timestamp = this.timestamp(ctx);
    const current = await this.getRequest(ctx, requestId);
    const { check, record, request } = runRequestOperation(requestId, current, operation, input, msp, txId, timestamp);
    if (check.passed && request) await ctx.stub.putState(requestId, Buffer.from(stableStringify(request)));
    await ctx.stub.putState(ctx.stub.createCompositeKey(REQUEST_RECORD, [requestId, txId]), Buffer.from(stableStringify(record)));
    await ctx.stub.putState(ctx.stub.createCompositeKey(TX_INDEX, [txId]), Buffer.from(stableStringify({ requestId })));
    ctx.stub.setEvent(check.passed ? 'SupplyRequestUpdated' : 'SupplyRequestRejected', Buffer.from(stableStringify(record)));
    return stableStringify({ passed: check.passed, record, request, failedRule: check.failedRule, failure: check.failure, reason: check.reason });
  }

  /** A requesting unit asks for items. Submitted by Org2. reasonHash is the SHA-256 of the written reason. */
  @Transaction()
  @Returns('string')
  public async SubmitSupplyRequest(ctx: Context, requestId: string, partId: string, qty: string, reasonHash: string): Promise<string> {
    return this.requestOperation(ctx, 'submit', requestId, { partId, qty: Number(qty), textHash: reasonHash });
  }

  /** Depot management approves a request, for all or part of the requested quantity. Submitted by Org1. */
  @Transaction()
  @Returns('string')
  public async ApproveSupplyRequest(ctx: Context, requestId: string, approvedQty: string): Promise<string> {
    return this.requestOperation(ctx, 'approve', requestId, { qty: Number(approvedQty) });
  }

  /** Depot management rejects a request; decisionHash is the SHA-256 of the written rejection reason. Submitted by Org1. */
  @Transaction()
  @Returns('string')
  public async RejectSupplyRequest(ctx: Context, requestId: string, decisionHash: string): Promise<string> {
    return this.requestOperation(ctx, 'reject', requestId, { qty: 0, textHash: decisionHash });
  }

  /** The warehouse does not have enough stock: the items must be purchased first. Submitted by Org1. */
  @Transaction()
  @Returns('string')
  public async RaisePurchaseNeed(ctx: Context, requestId: string): Promise<string> {
    return this.requestOperation(ctx, 'needPurchase', requestId, { qty: 0 });
  }

  /** The warehouse fulfils the request with a shipment. Submitted by Org1. */
  @Transaction()
  @Returns('string')
  public async FulfilSupplyRequest(ctx: Context, requestId: string, shipmentId: string): Promise<string> {
    return this.requestOperation(ctx, 'fulfil', requestId, { qty: 0, shipmentId });
  }

  @Transaction(false)
  @Returns('string')
  public async ReadSupplyRequest(ctx: Context, requestId: string): Promise<string> {
    const request = await this.getRequest(ctx, requestId);
    return request ? stableStringify(request) : '';
  }

  /** Every record (accepted or rejected) for one supply request, in commit order. */
  @Transaction(false)
  @Returns('string')
  public async GetSupplyRequestHistory(ctx: Context, requestId: string): Promise<string> {
    const records: LedgerRequestRecord[] = [];
    const iterator = await ctx.stub.getStateByPartialCompositeKey(REQUEST_RECORD, [requestId]);
    try {
      for (let res = await iterator.next(); !res.done; res = await iterator.next()) {
        records.push(JSON.parse(Buffer.from(res.value.value).toString('utf8')));
      }
    } finally { await iterator.close(); }
    records.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.txId.localeCompare(b.txId));
    return stableStringify(records);
  }
}
