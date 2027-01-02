/**
 * Ledger objects of Phases 01-02 (Chaincode Design V1.2 §2.1, §2.8, §2.10; FDP-03, FDP-12) and the invariants every
 * write is checked against before flush (INV-1, 2, 4, 5, 10 and PN-INV-1). A failed invariant is a programming
 * error: it throws, so nothing is committed.
 */
import { WqError } from './errors';
import { registerInvariant } from './operation';
import type { TxState, LedgerChange } from './txstate';

/** The seven non-overlapping states of an approved quantity (§2.8). approved = their sum. */
export interface Quantities {
  unallocated: number; reserved: number; inTransit: number; disputed: number; received: number; settled: number; cancelled: number;
}
export const QUANTITY_STATES = ['unallocated', 'reserved', 'inTransit', 'disputed', 'received', 'settled', 'cancelled'] as const;
export const zeroQuantities = (): Quantities => ({ unallocated: 0, reserved: 0, inTransit: 0, disputed: 0, received: 0, settled: 0, cancelled: 0 });

export type RequestStatus =
  | 'Submitted' | 'Rejected' | 'Cancelled'
  | 'Reserved' | 'Partially Reserved' | 'Awaiting Procurement' | 'In Delivery' | 'Partially Received'
  | 'Closed – Fulfilled' | 'Closed – Settled' | 'Closed – Partially Fulfilled';

export interface RequestRecord {
  requestId: string;
  requestGroupId?: string;
  unitId: string;
  partId: string;
  warehouseId: string;
  requestedQty: number;
  priority: string;
  reasonCode: string;
  reasonHash: string;
  status: RequestStatus;
  submittedBy: string;
  submittedAt: string;
  // decision (CC-06 / CC-07)
  decidedBy?: string;
  decisionHash?: string;
  approvedQty?: number;
  approvedAt?: string;
  quotaMonth?: string;
  approvalSeq?: number;
  reductionReasonHash?: string;
  repeatWarning?: { required: boolean; acknowledged: boolean; reasonHash?: string };
  shortfallNeedIds?: string[];
  qty?: Quantities;
  // cancellation before approval (CC-08)
  cancelledBy?: string;
  cancelReasonHash?: string;
  // cancellation after approval (CC-09, CC-10): pendingAction sits next to the status, it does not replace it
  pendingAction?: 'CancellationRequested';
  cancelRequest?: { qty: number; actorId: string; reasonHash: string; requestedAt: string };
  cancellations?: { qty: number; approved: boolean; requestedBy: string; decidedBy: string; decisionHash: string; decidedAt: string }[];
  // Separation of duties across a role change (WA-01, WA-10): who settled or resolved for Management, and who dispatched.
  // Approval and cancellation decisions are already named above. Absent on requests written before this rule.
  managedBy?: string[];
  dispatchedBy?: string[];
}

/** Baseline 5.1: "Warehouse + Management for the request it carries out" is forbidden for one account, whatever its role is today. */
export const decidedForManagement = (r: RequestRecord, actorId: string): boolean =>
  r.decidedBy === actorId || !!r.managedBy?.includes(actorId) || !!r.cancellations?.some(c => c.decidedBy === actorId);
export const dispatchedFor = (r: RequestRecord, actorId: string): boolean => !!r.dispatchedBy?.includes(actorId);
export const withActor = (list: string[] | undefined, actorId: string): string[] => list?.includes(actorId) ? list : [...(list ?? []), actorId];

export interface StockRecord { onHand: number; reserved: number; quarantined: number; shortfall: number; onOrder: number; opening?: { qty: number; txId: string }; serialized?: boolean }
export const emptyStock = (): StockRecord => ({ onHand: 0, reserved: 0, quarantined: 0, shortfall: 0, onOrder: 0 });

export interface PolicyRecord { unitId: string; partId: string; authorized: boolean; monthlyQuota: number; validFrom: string; validTo?: string; setBy: string }
export interface QuotaRecord { approved: number; released: number }

export type NeedSource = 'shortfall' | 'forecast' | 'manual';
export type NeedCloseReason = 'Covered' | 'PurchaseRejected';
export interface NeedClosure {
  qty: number; reason: NeedCloseReason; operationId: string; actorId: string; at: string; decisionHash: string;
}
/** Legacy records can contain a total and the last reason only; never invent a reason/operation for every unit. */
export interface LegacyNeedClosure { qty: number; lastReason?: NeedCloseReason }

export interface NeedRecord {
  needId: string; partId: string; loc: string; qty: number;
  unordered: number; onOrder: number; delivered: number; closed: number; closeReason?: NeedCloseReason;
  /** Append-only closure decisions (KB-3). closeReason remains the last reason for existing status consumers. */
  closureHistory?: NeedClosure[]; legacyClosure?: LegacyNeedClosure;
  source: NeedSource; requestId?: string; alertId?: string; forecastHash?: string;
  status: string; raisedBy: string; decidedBy?: string;
  /** DBC-33: set only by the chaincode on a shortfall need raised by CC-06 or CC-24 Reissue (raisedBy = SYSTEM_ACTOR):
   *  the employee whose operation raised it, and that operation. Absent on needs raised before this rule (legacy). */
  triggeredBy?: string; sourceOperationId?: string;
}
/** pnorig~operationId: written by CC-06 / CC-24 Reissue in the transaction that raises a system shortfall need, keyed
 *  by that operation, so the operation provably names the exact need it created (F-03 review). */
export interface NeedOriginRecord { needId: string; requestId: string; fn: 'ApproveRequest' | 'ResolveDiscrepancy'; txId: string }
export { SYSTEM_ACTOR } from './operation';
/** The operations that may raise an automatic shortfall need (FDP-03). */
export const SHORTFALL_SOURCES = ['ApproveRequest', 'ResolveDiscrepancy'] as const;

/** shp~shipmentId (CC-11, later CC-18..24). awaiting = shipped - accepted - rejected - shortDeclared (CR-03, INV-8). */
export type ShipmentStatus = 'Created' | 'Assigned' | 'Picked Up' | 'In Transit' | 'Delivered' | 'Partially Received' | 'Received';
export interface ShipmentRecord {
  shipmentId: string; direction: 'outbound' | 'inbound'; requestId?: string; poId?: string; partId: string;
  from: string; to: string; shipped: number; accepted: number; rejected: number; shortDeclared: number; awaiting: number;
  status: ShipmentStatus; carrierId?: string; serialized: boolean; serialListHash?: string;
  deliveryConfirmedByCarrier: boolean; dispatchedBy: string; dispatchedAt: string;
  // Phase 04 (CC-19..21): the carrier's answer, who accepted (SoD for CC-23), and every transport event, a late
  // Delivered after the unit's shortcut receipt included as a note without effect (§2.12).
  carrierAccepted?: boolean; carrierActor?: string;
  carrierDeclines?: { carrierId: string; reasonHash: string; at: string }[];
  transport?: { event: string; by: string; at: string; noteHash?: string; effect: boolean }[];
  /** CC-29: carriers that accepted, never collected and were released; each keeps the notes it wrote. Absent if there was none. */
  carrierReleases?: CarrierRelease[];
}
export interface CarrierRelease { carrierId: string; carrierActor?: string; reasonHash: string; by: string; at: string; transport?: NonNullable<ShipmentRecord['transport']> }

export interface SerialRecord { custodyType: 'location' | 'shipment'; custodyRef: string; status: 'In Stock' | 'In Transit' | 'Received' | 'Rejected' | 'Held' | 'Lost' | 'WrittenOff' }

/**
 * po~poId (FDP-01): one part. Operational buckets never overlap and always add up to ordered (PO-INV-1); the history
 * counters only grow. links = the needs in issue order (FDP-02), each with a pol~poId~needId record.
 */
export const PO_BUCKETS = ['unshipped', 'inTransit', 'disputed', 'accepted', 'shortClosed', 'declined', 'withdrawn'] as const;
/**
 * A delivery date the supplier offers instead of the order's (FR-PR-05): it changes nothing until Procurement decides.
 * proposalId = the operation that offered it, so every offer has its own, also when the same date is offered twice.
 */
export interface DateProposal { proposalId: string; date: string; reasonHash: string; by: string; at: string }
/** One closed proposal: the order's date when it closed, and who closed it (Procurement, or the supplier's own answer). */
export interface DateDecision extends DateProposal { previousDate: string; outcome: 'Approved' | 'Rejected' | 'Withdrawn'; decisionHash?: string; decidedBy: string; decidedAt: string }
export interface PurchaseOrderRecord {
  poId: string; supplierId: string; partId: string; loc: string; ordered: number;
  unshipped: number; inTransit: number; disputed: number; accepted: number; shortClosed: number; declined: number;
  history: { shippedTotal: number; rejectedTotal: number; shortDeclaredTotal: number; foundTotal: number; replacedTotal: number; closedShortTotal: number };
  supplierAccepted: boolean; links: string[]; expectedDate: string; status: string; issuedBy: string; issuedAt: string;
  dateProposal?: DateProposal; dateHistory?: DateDecision[];
  /** CC-28: what Procurement took back before it was shipped, and each decision. Absent on orders without one. */
  withdrawn?: number; withdrawals?: PoWithdrawal[];
  /** Who shipped or received on this order, for the separation of duties of CC-28. Absent on older orders. */
  movedBy?: string[];
}
export interface PoWithdrawal { qty: number; supplierAccepted: boolean; expectedDate: string; reasonHash: string; operationId: string; by: string; at: string }
/** pol~poId~needId (FDP-02): open = qty - delivered - returned. */
export interface PoLinkRecord { poId: string; needId: string; qty: number; delivered: number; returned: number }
/** rcv~shipmentId~receiptNo: one receipt (CC-22, later CC-23). */
export interface ReceiptRecord { shipmentId: string; receiptNo: number; accepted: number; damaged: number; shortage: number; mismatch: number; total: number; final: boolean; receivedBy: string; receivedAt: string; discrepancyIds: string[] }
/** dsc~discrepancyId (FDP-06): partial resolutions until resolvedQty = qty. */
export interface DiscrepancyRecord {
  discrepancyId: string; direction: 'inbound' | 'outbound'; type: 'Damaged' | 'Shortage' | 'SerialMismatch';
  qty: number; resolvedQty: number; shipmentId: string; poId?: string; requestId?: string; partId: string; loc: string;
  expectedSids: string[]; presentedSids: string[]; status: 'Open' | 'Partially Resolved' | 'Resolved';
  resolutions: { resolution: string; qty: number; sids?: string[]; decisionHash: string; dispositionHash?: string; by: string; at: string }[];
  raisedBy: string; raisedAt: string;
}

/** derivePOStatus (FDP-01): the status of a purchase order follows from its buckets only. */
export function derivePOStatus(p: Pick<PurchaseOrderRecord, PoBucket | 'ordered' | 'supplierAccepted'>): string {
  const open = p.unshipped + p.inTransit + p.disputed;
  if (p.declined === p.ordered) return 'Declined';
  if (p.withdrawn === p.ordered) return 'Withdrawn';
  if (open === 0) return 'Closed';
  if (!p.supplierAccepted) return 'Issued';
  if (p.inTransit + p.disputed + p.accepted + p.shortClosed === 0) return 'Accepted';
  return p.unshipped > 0 ? 'Partially Shipped' : 'Shipped';
}
export type PoBucket = typeof PO_BUCKETS[number];
export const poOpen = (p: Pick<PurchaseOrderRecord, 'unshipped' | 'inTransit' | 'disputed'>) => p.unshipped + p.inTransit + p.disputed;

/** Width of the approval sequence inside wait~ keys, so that Fabric's key order is the approval order (§5). */
export const SEQ_WIDTH = 12;
export const seqText = (seq: number) => String(seq).padStart(SEQ_WIDTH, '0');

export const keys = {
  cfg: (tx: TxState, name: string) => tx.key('cfg', [name]),
  policy: (tx: TxState, unit: string, part: string) => tx.key('policy', [unit, part]),
  quota: (tx: TxState, unit: string, part: string, month: string) => tx.key('quota', [unit, part, month]),
  req: (tx: TxState, id: string) => tx.key('req', [id]),
  stock: (tx: TxState, part: string, loc: string) => tx.key('stock', [part, loc]),
  appseq: (tx: TxState, part: string, loc: string) => tx.key('appseq', [part, loc]),
  wait: (tx: TxState, part: string, loc: string, seq: number, requestId: string) => tx.key('wait', [part, loc, seqText(seq), requestId]),
  pn: (tx: TxState, id: string) => tx.key('pn', [id]),
  ser: (tx: TxState, part: string, sid: string) => tx.key('ser', [part, sid]),
  shp: (tx: TxState, id: string) => tx.key('shp', [id]),
  pnsrc: (tx: TxState, alertId: string) => tx.key('pnsrc', [alertId]),
  pnorig: (tx: TxState, operationId: string) => tx.key('pnorig', [operationId]),
  po: (tx: TxState, id: string) => tx.key('po', [id]),
  pol: (tx: TxState, poId: string, needId: string) => tx.key('pol', [poId, needId]),
  rcv: (tx: TxState, shipmentId: string, receiptNo: number) => tx.key('rcv', [shipmentId, String(receiptNo).padStart(6, '0')]),
  dsc: (tx: TxState, id: string) => tx.key('dsc', [id])
};

/** Splits a composite key (U+0000 type U+0000 attr U+0000 ...) into its type and attributes. */
export function splitKey(key: string): { type: string; attrs: string[] } {
  const parts = key.split('\u0000');
  return { type: parts[1] ?? '', attrs: parts.slice(2, -1) };
}

export const openQty = (q: Quantities) => q.unallocated + q.reserved + q.inTransit + q.disputed;
export const sumQuantities = (q: Quantities) => QUANTITY_STATES.reduce((s, k) => s + q[k], 0);

/**
 * deriveRequestStatus (§2.10, CR-04): the status of an approved request follows from its quantities only.
 * No function sets the status of an approved request itself.
 */
export function deriveRequestStatus(q: Quantities, approved: number): RequestStatus {
  const open = openQty(q);
  if (open === 0) {
    if (q.received === approved) return 'Closed – Fulfilled';
    if (q.cancelled === approved) return 'Cancelled';
    if (q.settled > 0) return 'Closed – Settled';
    if (q.cancelled > 0 && q.received > 0) return 'Closed – Partially Fulfilled';
    throw new WqError('INVARIANT_VIOLATION', 'closed request without received, cancelled or settled quantity');
  }
  if (q.received > 0) return 'Partially Received';
  if (q.inTransit + q.disputed > 0) return 'In Delivery';
  if (q.reserved > 0 && q.unallocated > 0) return 'Partially Reserved';
  if (q.reserved === open) return 'Reserved';
  return 'Awaiting Procurement';
}

/** Close the unordered remainder, preserving each decision and its attribution. */
export function closeNeed(n: NeedRecord, entry: Omit<NeedClosure, 'qty'>): void {
  if (n.unordered <= 0) throw new WqError('INVARIANT_VIOLATION', 'cannot close an empty unordered need');
  if (!n.closureHistory && n.closed > 0) {
    n.legacyClosure = { qty: n.closed, ...(n.closeReason ? { lastReason: n.closeReason } : {}) };
  }
  n.closureHistory = [...(n.closureHistory ?? []), { ...entry, qty: n.unordered }];
  n.closed += n.unordered;
  n.unordered = 0;
  n.closeReason = entry.reason;
}

/** deriveNeedStatus (FDP-03) for a need after Management's decision. */
export function deriveNeedStatus(n: NeedRecord): string {
  const open = n.unordered + n.onOrder;
  if (open === 0) {
    if (n.closed === 0) return 'Closed – Fulfilled';
    if (n.delivered === 0) return n.closeReason === 'Covered' ? 'Closed – Covered' : 'Closed – Purchase Rejected';
    return 'Closed – Partially Fulfilled';
  }
  if (n.onOrder === 0) return 'Approved';
  return n.unordered > 0 ? 'Partially Ordered' : 'Ordered';
}

const fail = (why: string): never => { throw new WqError('INVARIANT_VIOLATION', why); };
const nonNegativeInt = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

/** Checks every changed object of Phase 01 against its invariants, on the values about to be written. */
export async function assertPhase01Invariants(tx: TxState, changes: LedgerChange[]): Promise<void> {
  for (const c of changes) {
    if (c.action !== 'PUT') continue;
    const { type, attrs } = splitKey(c.key);
    if (type === 'req') {
      const r = c.value as RequestRecord;
      if (!r.qty) {
        if (!['Submitted', 'Rejected', 'Cancelled'].includes(r.status)) fail(`request ${r.requestId} has status ${r.status} without quantities`);
        continue;
      }
      const approved = r.approvedQty ?? 0;
      if (approved < 1 || approved > r.requestedQty) fail(`INV-1: request ${r.requestId} approved ${approved} of ${r.requestedQty}`);
      for (const k of QUANTITY_STATES) if (!nonNegativeInt(r.qty[k])) fail(`INV-2: request ${r.requestId} ${k} = ${r.qty[k]}`);
      if (sumQuantities(r.qty) !== approved) fail(`INV-2: request ${r.requestId} states sum to ${sumQuantities(r.qty)}, approved ${approved}`);
      if (r.status !== deriveRequestStatus(r.qty, approved)) fail(`CT-X13: request ${r.requestId} stored ${r.status}, derived ${deriveRequestStatus(r.qty, approved)}`);
      if (r.pendingAction && (!r.cancelRequest || r.cancelRequest.qty < 1)) fail(`request ${r.requestId} has a pending action without its quantity`);
      // INV-10 (FIFO): a request waits for stock exactly while part of it is unallocated
      const waiting = await tx.get(keys.wait(tx, r.partId, r.warehouseId, r.approvalSeq ?? -1, r.requestId));
      if ((r.qty.unallocated > 0) !== (waiting !== null)) fail(`INV-10: request ${r.requestId} unallocated ${r.qty.unallocated} but wait key ${waiting ? 'present' : 'absent'}`);
    } else if (type === 'stock') {
      const s = c.value as StockRecord;
      for (const k of ['onHand', 'reserved', 'quarantined', 'shortfall', 'onOrder'] as const) if (!nonNegativeInt(s[k])) fail(`INV-5: stock ${attrs.join('/')} ${k} = ${s[k]}`);
      if (s.reserved > s.onHand) fail(`INV-5: stock ${attrs.join('/')} reserved ${s.reserved} > onHand ${s.onHand}`);
    } else if (type === 'quota') {
      const q = c.value as QuotaRecord;
      if (!nonNegativeInt(q.approved) || !nonNegativeInt(q.released) || q.released > q.approved) fail(`quota ${attrs.join('/')} approved ${q.approved} released ${q.released}`);
    } else if (type === 'pn') {
      const n = c.value as NeedRecord;
      for (const k of ['qty', 'unordered', 'onOrder', 'delivered', 'closed'] as const) if (!nonNegativeInt(n[k])) fail(`PN-INV-1: need ${n.needId} ${k} = ${n[k]}`);
      if (n.qty < 1 || n.unordered + n.onOrder + n.delivered + n.closed !== n.qty) fail(`PN-INV-1: need ${n.needId} buckets do not sum to ${n.qty}`);
      if (n.closureHistory) {
        const legacyQty = n.legacyClosure?.qty ?? 0;
        const history = n.closureHistory;
        if (!nonNegativeInt(legacyQty) || (n.legacyClosure && legacyQty === 0) || history.length === 0 ||
            history.some(h => !nonNegativeInt(h.qty) || h.qty === 0 || !['Covered', 'PurchaseRejected'].includes(h.reason)) ||
            new Set(history.map(h => h.operationId)).size !== history.length ||
            history.reduce((total, h) => total + h.qty, legacyQty) !== n.closed ||
            history[history.length - 1].reason !== n.closeReason) {
          fail(`PN-INV-1: need ${n.needId} invalid closure history`);
        }
      }
      if (!['Raised', 'Rejected'].includes(n.status) && n.status !== deriveNeedStatus(n)) fail(`need ${n.needId} stored ${n.status}, derived ${deriveNeedStatus(n)}`);
    } else if (type === 'shp') {
      const h = c.value as ShipmentRecord;
      for (const k of ['shipped', 'accepted', 'rejected', 'shortDeclared', 'awaiting'] as const) if (!nonNegativeInt(h[k])) fail(`INV-8: shipment ${h.shipmentId} ${k} = ${h[k]}`);
      if (h.shipped < 1 || h.accepted + h.rejected + h.shortDeclared + h.awaiting !== h.shipped) fail(`INV-8: shipment ${h.shipmentId} quantities do not add up to shipped ${h.shipped}`);
    } else if (type === 'ser') {
      const r = c.value as SerialRecord;
      // INV-9a: one custody at a time (one key per serial); its kind matches its status. A serial expected in a
      // shipment but not found stays on that shipment as Held, and as Lost once the discrepancy is closed (FDP-06).
      const onShipment = ['In Transit', 'Held', 'Lost'].includes(r.status);
      if ((r.custodyType === 'shipment') !== onShipment && !(r.custodyType === 'location' && r.status === 'Lost')) fail(`INV-9a: serial ${attrs.join('/')} custody ${r.custodyType} with status ${r.status}`);
    } else if (type === 'po') {
      const p = c.value as PurchaseOrderRecord;
      for (const k of PO_BUCKETS) if (!nonNegativeInt(p[k] ?? (k === 'withdrawn' ? 0 : undefined))) fail(`PO-INV-1: order ${p.poId} ${k} = ${p[k]}`);
      if ((p.withdrawn ?? 0) !== (p.withdrawals ?? []).reduce((a, w) => a + w.qty, 0)) fail(`PO-INV-1: order ${p.poId} withdrawn ${p.withdrawn} does not match its decisions`);
      if (p.ordered < 1 || PO_BUCKETS.reduce((a, k) => a + (p[k] ?? 0), 0) !== p.ordered) fail(`PO-INV-1: order ${p.poId} buckets do not sum to ${p.ordered}`);
      if (p.status !== derivePOStatus(p)) fail(`order ${p.poId} stored ${p.status}, derived ${derivePOStatus(p)}`);
    } else if (type === 'pol') {
      const l = c.value as PoLinkRecord;
      if (![l.qty, l.delivered, l.returned].every(nonNegativeInt) || l.qty < 1 || l.delivered + l.returned > l.qty) fail(`link ${l.poId}/${l.needId} qty ${l.qty} delivered ${l.delivered} returned ${l.returned}`);
    } else if (type === 'dsc') {
      const d = c.value as DiscrepancyRecord;
      if (!nonNegativeInt(d.resolvedQty) || d.qty < 1 || d.resolvedQty > d.qty) fail(`discrepancy ${d.discrepancyId} resolved ${d.resolvedQty} of ${d.qty}`);
      const status = d.resolvedQty === 0 ? 'Open' : d.resolvedQty === d.qty ? 'Resolved' : 'Partially Resolved';
      if (d.status !== status) fail(`discrepancy ${d.discrepancyId} stored ${d.status}, derived ${status}`);
    } else if (type === 'appseq') {
      if (!Number.isSafeInteger((c.value as { next: number }).next) || (c.value as { next: number }).next < 1) fail(`appseq ${attrs.join('/')}`);
    }
  }
}

registerInvariant(assertPhase01Invariants);
