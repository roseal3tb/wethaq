/**
 * Phase 01 write functions: Request & Approval (Chaincode Design V1.2 §4 CC-01..03, CC-05..10; FDP-03, FDP-08,
 * FDP-12; Implementation Plan P1-02..P1-09). Each one is a WriteSpec run by the fixed prelude in operation.ts:
 * input and identity are thrown before anything is read, a business-rule violation is a recorded rejection that
 * writes only op~ and rej~, and every check is made before any operational key is staged.
 */
import { WqError } from './errors';
import { allocateFifo } from './fifo';
import {
  deriveRequestStatus, dispatchedFor, emptyStock, keys, openQty, zeroQuantities, SYSTEM_ACTOR,
  type NeedOriginRecord, type NeedRecord, type PolicyRecord, type QuotaRecord, type RequestRecord, type SerialRecord, type StockRecord
} from './model';
import type { OpContext, WriteSpec } from './operation';
import { parseInstant, riyadhMonth, RIYADH_OFFSET_MS } from './time';
import type { TxState } from './txstate';

const ORG1 = 'Org1MSP' as const;
const ORG2 = 'Org2MSP' as const;
const OUT_OF_SCOPE = { reject: 'NOT_FOUND_OR_OUT_OF_SCOPE' } as const;
const MAX_QTY = 1_000_000;
const iso = (op: OpContext) => new Date(op.txTimeMs).toISOString();
/** Today's date in Asia/Riyadh, from the proposal timestamp (never the peer's clock). */
const riyadhDate = (ms: number) => new Date(ms + RIYADH_OFFSET_MS).toISOString().slice(0, 10);

/** BR-01: the unit may request the part today. Returns the rule that is broken, if any. */
function policyRule(policy: PolicyRecord | null, today: string): string | null {
  if (!policy || !policy.authorized) return 'ItemNotAuthorized';
  if (today < policy.validFrom || (policy.validTo !== undefined && today > policy.validTo)) return 'PolicyExpired';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// CC-01 SetPolicy

export interface SetPolicyInput { operationId: string; actorId: string; unitId: string; partId: string; authorized: boolean; monthlyQuota: number; validFrom: string; validTo?: string }

export const SET_POLICY: WriteSpec<SetPolicyInput> = {
  fn: 'SetPolicy', event: 'PolicySet',
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: { unitId: { type: 'id' }, partId: { type: 'id' }, authorized: { type: 'bool' }, monthlyQuota: { type: 'int', min: 0, max: MAX_QTY }, validFrom: { type: 'date' }, validTo: { type: 'date', optional: true } },
  ref: i => `${i.unitId}/${i.partId}`,
  async execute(tx, i) {
    if (i.validTo !== undefined && i.validTo < i.validFrom) throw new WqError('INVALID_INPUT', 'validTo must not be before validFrom');
    // Applies to later approvals only: quota~ already counted is never changed (CT-01-2).
    tx.put(keys.policy(tx, i.unitId, i.partId), { unitId: i.unitId, partId: i.partId, authorized: i.authorized, monthlyQuota: i.monthlyQuota, validFrom: i.validFrom, validTo: i.validTo, setBy: i.actorId } satisfies PolicyRecord);
    return { result: { unitId: i.unitId, partId: i.partId } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-02 SetConfig

const CONFIG: Record<string, (v: unknown) => boolean> = {
  max_clock_skew_s: v => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 3600,
  max_allocations_per_tx: v => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 200,
  warehouse_id: v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)
};
export interface SetConfigInput { operationId: string; actorId: string; key: string; value: number | string }

export const SET_CONFIG: WriteSpec<SetConfigInput> = {
  fn: 'SetConfig', event: 'ConfigSet',
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: { key: { type: 'enum', values: Object.keys(CONFIG) }, value: { type: 'scalar' } },
  ref: i => `cfg/${i.key}`,
  async execute(tx, i) {
    if (!CONFIG[i.key](i.value)) throw new WqError('INVALID_INPUT', `value is out of range for ${i.key}`);
    tx.put(keys.cfg(tx, i.key), { value: i.value, setBy: i.actorId });
    return { result: { key: i.key } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-03 RegisterOpeningStock

export interface OpeningStockInput { operationId: string; actorId: string; partId: string; locationId: string; onHand: number; sids?: string[]; sourceHash: string }

export const REGISTER_OPENING_STOCK: WriteSpec<OpeningStockInput> = {
  fn: 'RegisterOpeningStock', event: 'OpeningStockRegistered',
  grants: [{ msp: ORG1, roles: ['warehouse'] }],
  schema: { partId: { type: 'id' }, locationId: { type: 'id' }, onHand: { type: 'int', min: 0, max: MAX_QTY }, sids: { type: 'list', of: { type: 'hash' }, maxItems: 5000, unique: true, optional: true }, sourceHash: { type: 'hash' } },
  ref: i => `${i.partId}/${i.locationId}`,
  async execute(tx, i, op) {
    if (i.sids && i.sids.length !== i.onHand) throw new WqError('INVALID_INPUT', `sids must list exactly onHand (${i.onHand}) serials`);
    const stockKey = keys.stock(tx, i.partId, i.locationId);
    // A stock key may already exist with zero on hand when an approval came first (it records the shortfall);
    // the opening balance is registered once per part and location.
    const stock = (await tx.get<StockRecord>(stockKey)) ?? emptyStock();
    if (stock.opening) return { reject: 'StockAlreadyInitialized' };
    for (const sid of i.sids ?? []) if (await tx.get(keys.ser(tx, i.partId, sid))) return { reject: 'SerialExists' };
    stock.onHand += i.onHand;
    stock.opening = { qty: i.onHand, txId: op.txId };
    // BR-11 on the ledger: stock opened with serials is serialized, so a later dispatch must name its serials.
    if (i.sids && i.sids.length > 0) stock.serialized = true;
    tx.put(stockKey, stock);
    for (const sid of i.sids ?? []) tx.put(keys.ser(tx, i.partId, sid), { custodyType: 'location', custodyRef: i.locationId, status: 'In Stock' } satisfies SerialRecord);
    // Requests approved before the opening balance wait for it: they get it in approval order (FIFO, §5).
    const fifo = await allocateFifo(tx, i.partId, i.locationId);
    return { result: { onHand: stock.onHand, ...fifo } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-05 SubmitRequest

export const PRIORITIES = ['Routine', 'Urgent'] as const;
export interface SubmitInput {
  operationId: string; actorId: string; requestId: string; requestGroupId?: string; unitId: string; partId: string;
  requestedQty: number; priority: string; reasonCode: string; reasonHash: string;
}

export const SUBMIT_REQUEST: WriteSpec<SubmitInput> = {
  fn: 'SubmitRequest', event: 'RequestSubmitted',
  grants: [{ msp: ORG2, roles: ['requester'] }],
  schema: {
    requestId: { type: 'id' }, requestGroupId: { type: 'id', optional: true }, unitId: { type: 'id' }, partId: { type: 'id' },
    requestedQty: { type: 'int', min: 1, max: MAX_QTY }, priority: { type: 'enum', values: PRIORITIES }, reasonCode: { type: 'id' }, reasonHash: { type: 'hash' }
  },
  ref: i => i.requestId,
  async execute(tx, i, op) {
    if (i.unitId !== op.scope.unit) return OUT_OF_SCOPE;                    // CT-05-2: another unit's name
    const reqKey = keys.req(tx, i.requestId);
    if (await tx.get(reqKey)) return { reject: 'RequestExists' };
    const rule = policyRule(await tx.get<PolicyRecord>(keys.policy(tx, i.unitId, i.partId)), riyadhDate(op.txTimeMs));
    if (rule) return { reject: rule };
    const wh = await tx.get<{ value: string }>(keys.cfg(tx, 'warehouse_id'));
    if (!wh) return { reject: 'WarehouseNotConfigured' };
    tx.put(reqKey, {
      requestId: i.requestId, requestGroupId: i.requestGroupId, unitId: i.unitId, partId: i.partId, warehouseId: wh.value,
      requestedQty: i.requestedQty, priority: i.priority, reasonCode: i.reasonCode, reasonHash: i.reasonHash,
      status: 'Submitted', submittedBy: i.actorId, submittedAt: iso(op)
    } satisfies RequestRecord);
    return { result: { requestId: i.requestId, status: 'Submitted', warehouseId: wh.value } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-06 ApproveRequest

export interface ApproveInput {
  operationId: string; actorId: string; requestId: string; approvedQty: number; reductionReasonHash?: string;
  approvedAt: string; quotaMonth: string;
  repeatWarningRequired: boolean; repeatWarningAcknowledged: boolean; repeatWarningReasonHash?: string;
  shortfallNeedId?: string;
}

export const APPROVE_REQUEST: WriteSpec<ApproveInput> = {
  fn: 'ApproveRequest', event: 'RequestApproved', dated: true,
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: {
    requestId: { type: 'id' }, approvedQty: { type: 'int', min: 1, max: MAX_QTY }, reductionReasonHash: { type: 'hash', optional: true },
    approvedAt: { type: 'instant' }, quotaMonth: { type: 'id' },
    repeatWarningRequired: { type: 'bool' }, repeatWarningAcknowledged: { type: 'bool' }, repeatWarningReasonHash: { type: 'hash', optional: true },
    shortfallNeedId: { type: 'id', optional: true }
  },
  ref: i => i.requestId,
  async execute(tx, i, op) {
    // CR-12: a required repeat warning needs the approver's acknowledgement and reason (input, thrown: CT-06-7)
    if (i.repeatWarningRequired && !(i.repeatWarningAcknowledged && i.repeatWarningReasonHash)) throw new WqError('INVALID_INPUT', 'a required repeat warning needs acknowledgement and a reason');
    if (i.quotaMonth !== riyadhMonth(parseInstant(i.approvedAt)!)) throw new WqError('INVALID_INPUT', 'quotaMonth must be the Asia/Riyadh month of approvedAt');

    const reqKey = keys.req(tx, i.requestId);
    const req = await tx.get<RequestRecord>(reqKey);
    if (!req) return OUT_OF_SCOPE;
    if (req.status !== 'Submitted') return { reject: 'InvalidState', detail: { status: req.status } };
    if (i.actorId === req.submittedBy) return { reject: 'SOD_VIOLATION' };                       // BR-06, FDP-08
    if (i.approvedQty > req.requestedQty) throw new WqError('INVALID_INPUT', `approvedQty must be 1..${req.requestedQty}`);
    if (i.approvedQty < req.requestedQty && !i.reductionReasonHash) throw new WqError('INVALID_INPUT', 'a reduced approval needs reductionReasonHash');
    const rule = policyRule(await tx.get<PolicyRecord>(keys.policy(tx, req.unitId, req.partId)), riyadhDate(op.txTimeMs));
    if (rule) return { reject: rule };
    const policy = (await tx.get<PolicyRecord>(keys.policy(tx, req.unitId, req.partId)))!;
    const quotaKey = keys.quota(tx, req.unitId, req.partId, i.quotaMonth);
    const quota = (await tx.get<QuotaRecord>(quotaKey)) ?? { approved: 0, released: 0 };
    const remaining = policy.monthlyQuota - (quota.approved - quota.released);
    if (i.approvedQty > remaining) return { reject: 'QuotaExceeded', detail: { remaining: Math.max(0, remaining), monthlyQuota: policy.monthlyQuota, quotaMonth: i.quotaMonth } };

    // FIFO (FDP-12): a new approval reserves nothing while an older approval of the same part and warehouse waits.
    const loc = req.warehouseId;
    const stockKey = keys.stock(tx, req.partId, loc);
    const stock = (await tx.get<StockRecord>(stockKey)) ?? emptyStock();
    const waiters = await tx.range('wait', [req.partId, loc]);
    const available = stock.onHand - stock.reserved;
    const reserve = waiters.length ? 0 : Math.min(i.approvedQty, available);
    const unallocated = i.approvedQty - reserve;
    if (unallocated > 0 && !i.shortfallNeedId) throw new WqError('INVALID_INPUT', 'shortfallNeedId is required: the approval leaves a shortfall');
    if (unallocated > 0 && await tx.get(keys.pn(tx, i.shortfallNeedId!))) throw new WqError('INVALID_INPUT', `purchase need ${i.shortfallNeedId} already exists`);

    // writes (all rules have passed)
    const seqKey = keys.appseq(tx, req.partId, loc);
    const seq = (await tx.get<{ next: number }>(seqKey))?.next ?? 1;
    tx.put(seqKey, { next: seq + 1 });
    tx.put(quotaKey, { approved: quota.approved + i.approvedQty, released: quota.released } satisfies QuotaRecord);
    stock.reserved += reserve;
    stock.shortfall += unallocated;
    tx.put(stockKey, stock);
    const q = { ...zeroQuantities(), reserved: reserve, unallocated };
    Object.assign(req, {
      decidedBy: i.actorId, approvedQty: i.approvedQty, approvedAt: i.approvedAt, quotaMonth: i.quotaMonth, approvalSeq: seq,
      reductionReasonHash: i.reductionReasonHash,
      repeatWarning: { required: i.repeatWarningRequired, acknowledged: i.repeatWarningAcknowledged, reasonHash: i.repeatWarningReasonHash },
      qty: q, status: deriveRequestStatus(q, i.approvedQty)
    } satisfies Partial<RequestRecord>);
    if (unallocated > 0) {
      tx.put(keys.wait(tx, req.partId, loc, seq, req.requestId), {});
      // FR-IN-03, FDP-03: the shortfall raises a purchase need; Management decides it (CC-14) like any other need.
      tx.put(keys.pn(tx, i.shortfallNeedId!), {
        needId: i.shortfallNeedId!, partId: req.partId, loc, qty: unallocated, unordered: unallocated, onOrder: 0, delivered: 0, closed: 0,
        source: 'shortfall', requestId: req.requestId, status: 'Raised',
        raisedBy: SYSTEM_ACTOR, triggeredBy: i.actorId, sourceOperationId: op.operationId                    // DBC-33
      } satisfies NeedRecord);
      tx.put(keys.pnorig(tx, op.operationId), { needId: i.shortfallNeedId!, requestId: req.requestId, fn: 'ApproveRequest', txId: op.txId } satisfies NeedOriginRecord);
      req.shortfallNeedIds = [...(req.shortfallNeedIds ?? []), i.shortfallNeedId!];
    }
    tx.put(reqKey, req);
    return { result: {
      requestId: req.requestId, status: req.status, approvalSeq: seq, reserved: reserve, unallocated,
      needId: unallocated > 0 ? i.shortfallNeedId : undefined,
      allocationPending: waiters.length > 0 && available > 0                                  // CT-06-6
    } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-07 RejectRequest

export interface RejectInput { operationId: string; actorId: string; requestId: string; decisionHash: string }

export const REJECT_REQUEST: WriteSpec<RejectInput> = {
  fn: 'RejectRequest', event: 'RequestRejected',
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: { requestId: { type: 'id' }, decisionHash: { type: 'hash' } },
  ref: i => i.requestId,
  async execute(tx, i) {
    const reqKey = keys.req(tx, i.requestId);
    const req = await tx.get<RequestRecord>(reqKey);
    if (!req) return OUT_OF_SCOPE;
    if (req.status !== 'Submitted') return { reject: 'InvalidState', detail: { status: req.status } };
    if (i.actorId === req.submittedBy) return { reject: 'SOD_VIOLATION' };
    tx.put(reqKey, { ...req, status: 'Rejected', decidedBy: i.actorId, decisionHash: i.decisionHash } satisfies RequestRecord);
    return { result: { requestId: req.requestId, status: 'Rejected' } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-08 CancelRequest (before approval)

export interface CancelInput { operationId: string; actorId: string; requestId: string; reasonHash: string }

/** The request, if it exists and belongs to the calling unit; otherwise null (the same answer for both, §2.3). */
async function ownRequest(tx: TxState, requestId: string, op: OpContext): Promise<RequestRecord | null> {
  const req = await tx.get<RequestRecord>(keys.req(tx, requestId));
  return req && req.unitId === op.scope.unit ? req : null;
}

export const CANCEL_REQUEST: WriteSpec<CancelInput> = {
  fn: 'CancelRequest', event: 'RequestCancelled',
  grants: [{ msp: ORG2, roles: ['requester'] }],
  schema: { requestId: { type: 'id' }, reasonHash: { type: 'hash' } },
  ref: i => i.requestId,
  async execute(tx, i, op) {
    const req = await ownRequest(tx, i.requestId, op);
    if (!req) return OUT_OF_SCOPE;
    if (req.status !== 'Submitted') return { reject: 'InvalidState', detail: { status: req.status } };   // after approval: CC-09
    tx.put(keys.req(tx, req.requestId), { ...req, status: 'Cancelled', cancelledBy: i.actorId, cancelReasonHash: i.reasonHash } satisfies RequestRecord);
    return { result: { requestId: req.requestId, status: 'Cancelled' } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-09 RequestCancellation (after approval)

export interface RequestCancellationInput { operationId: string; actorId: string; requestId: string; qty: number; reasonHash: string }

export const REQUEST_CANCELLATION: WriteSpec<RequestCancellationInput> = {
  fn: 'RequestCancellation', event: 'CancellationRequested',
  grants: [{ msp: ORG2, roles: ['requester'] }],
  schema: { requestId: { type: 'id' }, qty: { type: 'int', min: 1, max: MAX_QTY }, reasonHash: { type: 'hash' } },
  ref: i => i.requestId,
  async execute(tx, i, op) {
    const req = await ownRequest(tx, i.requestId, op);
    if (!req) return OUT_OF_SCOPE;
    if (!req.qty || openQty(req.qty) === 0) return { reject: 'InvalidState', detail: { status: req.status } };
    if (req.pendingAction) return { reject: 'PendingCancellation' };
    const cancellable = req.qty.unallocated + req.qty.reserved;                       // BR-12: what left the warehouse cannot be cancelled
    if (i.qty > cancellable) return { reject: 'QtyExceedsCancellable', detail: { cancellable } };
    tx.put(keys.req(tx, req.requestId), { ...req, pendingAction: 'CancellationRequested', cancelRequest: { qty: i.qty, actorId: i.actorId, reasonHash: i.reasonHash, requestedAt: iso(op) } } satisfies RequestRecord);
    return { result: { requestId: req.requestId, status: req.status, pendingAction: 'CancellationRequested', qty: i.qty } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-10 DecideCancellation

export interface DecideCancellationInput { operationId: string; actorId: string; requestId: string; approve: boolean; decisionHash: string }

export const DECIDE_CANCELLATION: WriteSpec<DecideCancellationInput> = {
  fn: 'DecideCancellation', event: 'CancellationDecided',
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: { requestId: { type: 'id' }, approve: { type: 'bool' }, decisionHash: { type: 'hash' } },
  ref: i => i.requestId,
  async execute(tx, i, op) {
    const reqKey = keys.req(tx, i.requestId);
    const req = await tx.get<RequestRecord>(reqKey);
    if (!req) return OUT_OF_SCOPE;
    if (req.pendingAction !== 'CancellationRequested' || !req.cancelRequest || !req.qty || req.approvedQty === undefined) return { reject: 'InvalidState', detail: { status: req.status } };
    if (i.actorId === req.submittedBy || i.actorId === req.cancelRequest.actorId || dispatchedFor(req, i.actorId)) return { reject: 'SOD_VIOLATION' };
    const cr = req.cancelRequest;
    const q = req.qty;
    const record = { qty: cr.qty, approved: i.approve, requestedBy: cr.actorId, decidedBy: i.actorId, decisionHash: i.decisionHash, decidedAt: iso(op) };
    let fifo = { allocations: [] as { requestId: string; qty: number }[], allocationPending: false };
    if (i.approve) {
      if (cr.qty > q.unallocated + q.reserved) return { reject: 'QtyExceedsCancellable', detail: { cancellable: q.unallocated + q.reserved } };   // CT-10-3
      const loc = req.warehouseId;
      const stockKey = keys.stock(tx, req.partId, loc);
      const stock = (await tx.get<StockRecord>(stockKey)) ?? emptyStock();
      const fromUnallocated = Math.min(cr.qty, q.unallocated);
      const fromReserved = cr.qty - fromUnallocated;
      q.unallocated -= fromUnallocated; stock.shortfall -= fromUnallocated;
      q.reserved -= fromReserved; stock.reserved -= fromReserved;
      q.cancelled += cr.qty;
      if (fromUnallocated > 0 && q.unallocated === 0) tx.delete(keys.wait(tx, req.partId, loc, req.approvalSeq!, req.requestId));
      // BR-16: the quota is released in the month of the original approval, whatever month it is now
      const quotaKey = keys.quota(tx, req.unitId, req.partId, req.quotaMonth!);
      const quota = (await tx.get<QuotaRecord>(quotaKey)) ?? { approved: 0, released: 0 };
      tx.put(quotaKey, { approved: quota.approved, released: quota.released + cr.qty } satisfies QuotaRecord);
      tx.put(stockKey, stock);
      req.status = deriveRequestStatus(q, req.approvedQty);
      delete req.pendingAction; delete req.cancelRequest;
      req.cancellations = [...(req.cancellations ?? []), record];
      tx.put(reqKey, req);
      // Freed reservations go to the waiting requests, oldest approval first, in this transaction (CT-10-2, CT-10-5).
      if (fromReserved > 0) fifo = await allocateFifo(tx, req.partId, loc);
    } else {
      delete req.pendingAction; delete req.cancelRequest;
      req.cancellations = [...(req.cancellations ?? []), record];
      tx.put(reqKey, req);
    }
    return { result: { requestId: req.requestId, approved: i.approve, status: req.status, ...fifo } };
  }
};

export const PHASE01_FUNCTIONS = {
  SetPolicy: SET_POLICY, SetConfig: SET_CONFIG, RegisterOpeningStock: REGISTER_OPENING_STOCK,
  SubmitRequest: SUBMIT_REQUEST, ApproveRequest: APPROVE_REQUEST, RejectRequest: REJECT_REQUEST, CancelRequest: CANCEL_REQUEST,
  RequestCancellation: REQUEST_CANCELLATION, DecideCancellation: DECIDE_CANCELLATION
};
