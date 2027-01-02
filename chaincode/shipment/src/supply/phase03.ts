/**
 * Phase 03 write functions: Procurement & Supplier (Chaincode Design V1.2 §4 CC-13..18, CC-22, CC-24 inbound, CC-26, CC-27, as
 * changed by FDP-01, 02, 03 and 06; Implementation Plan P3-02..P3-09). Same prelude as Phase 01 (operation.ts): input
 * is thrown, a business rule is a recorded rejection that writes only op~ and rej~, and every check is made before
 * an operational key is staged.
 *
 * Purchase order buckets (FDP-01): ordered = unshipped + inTransit + disputed + accepted + shortClosed + declined + withdrawn.
 * Need buckets (FDP-03): qty = unordered + onOrder + delivered + closed. stock.onOrder = Σ open buckets of the open
 * orders of that part. Links pol~poId~needId carry each order's share of each need (FDP-02).
 */
import { WqError } from './errors';
import { allocateFifo } from './fifo';
import {
  closeNeed, deriveNeedStatus, derivePOStatus, emptyStock, keys, poOpen, SHORTFALL_SOURCES, SYSTEM_ACTOR, withActor,
  type DateDecision, type DiscrepancyRecord, type NeedOriginRecord, type NeedRecord, type RequestRecord, type PoLinkRecord, type PurchaseOrderRecord, type ReceiptRecord,
  type SerialRecord, type ShipmentRecord, type StockRecord
} from './model';
import { isEmployeeActorId, opKey, type OperationRecord, type OpContext, type WriteSpec } from './operation';
import { sha256 } from './canonical';
import { isIdentifier } from './schema';
import { sidListHash } from './phase02';
import { resolveOutbound } from './outbound';
import type { TxState } from './txstate';

const ORG1 = 'Org1MSP' as const;
const ORG3 = 'Org3MSP' as const;
const MAX_QTY = 1_000_000;
const OUT_OF_SCOPE = { reject: 'NOT_FOUND_OR_OUT_OF_SCOPE' } as const;
const at = (op: OpContext) => new Date(op.txTimeMs).toISOString();
const sidList = (maxItems = 5000) => ({ type: 'list', of: { type: 'hash' }, maxItems, unique: true, optional: true }) as const;

/** uncovered = max(0, shortfall − onOrder) for the part at the warehouse (CR-01, FDP-03). */
export const uncovered = (s: StockRecord) => Math.max(0, s.shortfall - s.onOrder);

async function warehouse(tx: TxState): Promise<string | null> {
  return (await tx.get<{ value: string }>(keys.cfg(tx, 'warehouse_id')))?.value ?? null;
}

/** Fills the order's links in issue order with q delivered units (FDP-02 §5). */
async function deliverToLinks(tx: TxState, po: PurchaseOrderRecord, q: number) {
  let rest = q;
  for (const needId of po.links) {
    if (rest === 0) break;
    const lk = keys.pol(tx, po.poId, needId);
    const link = (await tx.get<PoLinkRecord>(lk))!;
    const give = Math.min(rest, link.qty - link.delivered - link.returned);
    if (give <= 0) continue;
    const nk = keys.pn(tx, needId);
    const need = (await tx.get<NeedRecord>(nk))!;
    link.delivered += give; need.onOrder -= give; need.delivered += give; rest -= give;
    need.status = deriveNeedStatus(need);
    tx.put(lk, link); tx.put(nk, need);
  }
  if (rest > 0) throw new WqError('INVARIANT_VIOLATION', `order ${po.poId}: ${rest} delivered units have no open link`);
}

/** Gives q units back to the order's links, last link first, as unordered quantity of their needs (FDP-02 §3, §4). */
async function returnToLinks(tx: TxState, po: PurchaseOrderRecord, q: number) {
  let rest = q;
  for (const needId of [...po.links].reverse()) {
    if (rest === 0) break;
    const lk = keys.pol(tx, po.poId, needId);
    const link = (await tx.get<PoLinkRecord>(lk))!;
    const give = Math.min(rest, link.qty - link.delivered - link.returned);
    if (give <= 0) continue;
    const nk = keys.pn(tx, needId);
    const need = (await tx.get<NeedRecord>(nk))!;
    link.returned += give; need.onOrder -= give; need.unordered += give; rest -= give;
    need.status = deriveNeedStatus(need);
    tx.put(lk, link); tx.put(nk, need);
  }
  if (rest > 0) throw new WqError('INVARIANT_VIOLATION', `order ${po.poId}: ${rest} returned units have no open link`);
}

/**
 * DBC-33 eligibility, from the ledger only: the need is a shortfall need the chaincode attributed to the system, it
 * names who raised it and the operation that did, and that operation is on op~ as a committed ApproveRequest or
 * ResolveDiscrepancy by that same actor. Nothing the caller sends, and no timestamp, takes part.
 */
async function systemAttributionValid(tx: TxState, need: NeedRecord): Promise<boolean> {
  if (need.source !== 'shortfall' || !isEmployeeActorId(need.triggeredBy) || !isIdentifier(need.sourceOperationId) || !isIdentifier(need.requestId)) return false;
  // 1. the source operation: committed, of a kind that raises shortfall needs, by the actor the need names
  const src = await tx.get<OperationRecord>(opKey(tx, need.sourceOperationId));
  if (!src || src.outcome !== 'Committed' || !(SHORTFALL_SOURCES as readonly string[]).includes(src.opType) || src.actorId !== need.triggeredBy) return false;
  // 2. that operation's own record names exactly this need and request, in that operation's transaction
  const origin = await tx.get<NeedOriginRecord>(keys.pnorig(tx, need.sourceOperationId));
  if (!origin || origin.needId !== need.needId || origin.requestId !== need.requestId || origin.fn !== src.opType || origin.txId !== src.txId) return false;
  // 3. the transaction was about this request: ApproveRequest on it, or a ResolveDiscrepancy of one of its outbound discrepancies
  const txRec = await tx.get<{ ref: string; fn: string }>(tx.key('tx', [src.txId]));
  if (!txRec || txRec.fn !== src.opType || sha256(txRec.ref) !== src.refHash) return false;
  if (src.opType === 'ApproveRequest' ? txRec.ref !== need.requestId
    : (await tx.get<DiscrepancyRecord>(keys.dsc(tx, txRec.ref)))?.requestId !== need.requestId) return false;
  // 4. the request lists the need among its shortfall needs
  return ((await tx.get<RequestRecord>(keys.req(tx, need.requestId)))?.shortfallNeedIds ?? []).includes(need.needId);
}

// ---------------------------------------------------------------------------------------------------------------
// CC-13 RaisePurchaseNeed

export interface RaiseNeedInput {
  operationId: string; actorId: string; needId: string; partId: string; qty: number; source: 'manual' | 'forecast';
  alertId?: string; forecastRunId?: string; forecastHash?: string; reasonHash: string;
}

export const RAISE_PURCHASE_NEED: WriteSpec<RaiseNeedInput> = {
  fn: 'RaisePurchaseNeed', event: 'PurchaseNeedRaised',
  grants: [{ msp: ORG1, roles: ['warehouse'] }],
  schema: {
    needId: { type: 'id' }, partId: { type: 'id' }, qty: { type: 'int', min: 1, max: MAX_QTY }, source: { type: 'enum', values: ['manual', 'forecast'] },
    alertId: { type: 'id', optional: true }, forecastRunId: { type: 'id', optional: true }, forecastHash: { type: 'hash', optional: true }, reasonHash: { type: 'hash' }
  },
  ref: i => i.needId,
  async execute(tx, i) {
    if (i.source === 'manual' && (i.alertId || i.forecastRunId || i.forecastHash)) throw new WqError('INVALID_INPUT', 'a manual need carries no forecast fields');
    const loc = await warehouse(tx);
    if (!loc) return { reject: 'WarehouseNotConfigured' };
    const nk = keys.pn(tx, i.needId);
    if (await tx.get(nk)) return { reject: 'NeedExists' };
    if (i.source === 'forecast') {
      if (!i.alertId || !i.forecastRunId || !i.forecastHash) return { reject: 'ForecastHashMissing' };          // CT-13-1
      if (await tx.get(keys.pnsrc(tx, i.alertId))) return { reject: 'AlertAlreadyConverted' };                 // CT-13-3, CR-16
      tx.put(keys.pnsrc(tx, i.alertId), { needId: i.needId });
    }
    tx.put(nk, {
      needId: i.needId, partId: i.partId, loc, qty: i.qty, unordered: i.qty, onOrder: 0, delivered: 0, closed: 0, source: i.source,
      ...(i.source === 'forecast' ? { alertId: i.alertId, forecastHash: i.forecastHash } : {}), status: 'Raised', raisedBy: i.actorId
    } satisfies NeedRecord);
    return { result: { needId: i.needId, status: 'Raised', qty: i.qty } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-14 DecidePurchaseNeed

export interface DecideNeedInput { operationId: string; actorId: string; needId: string; approve: boolean; decisionHash: string }

export const DECIDE_PURCHASE_NEED: WriteSpec<DecideNeedInput> = {
  fn: 'DecidePurchaseNeed', event: 'PurchaseNeedDecided',
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: { needId: { type: 'id' }, approve: { type: 'bool' }, decisionHash: { type: 'hash' } },
  ref: i => i.needId,
  async execute(tx, i, op) {
    const nk = keys.pn(tx, i.needId);
    const need = await tx.get<NeedRecord>(nk);
    if (!need) return OUT_OF_SCOPE;
    if (need.status !== 'Raised') return { reject: 'InvalidState', detail: { status: need.status } };
    if (need.raisedBy === SYSTEM_ACTOR) {
      // DBC-33: an automatic shortfall need. Eligible only if its attribution is the chaincode's own and checks out
      // against the committed operation that raised it; then the same Management actor may decide it.
      if (!(await systemAttributionValid(tx, need))) return { reject: 'INVALID_ATTRIBUTION', detail: { needId: need.needId } };
    } else if (need.raisedBy === i.actorId) return { reject: 'SOD_VIOLATION' };                              // CT-14-1 (SelfApproval)
    need.decidedBy = i.actorId;
    if (i.approve) need.status = deriveNeedStatus(need);
    else { closeNeed(need, { reason: 'PurchaseRejected', operationId: op.operationId, actorId: i.actorId, at: at(op), decisionHash: i.decisionHash }); need.status = 'Rejected'; }
    tx.put(nk, need);
    return { result: { needId: i.needId, status: need.status } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-15 IssuePurchaseOrder (the purchase approval, FR-PR-03)

export interface IssuePOInput {
  operationId: string; actorId: string; poId: string; supplierId: string; partId: string; needs: { needId: string; qty: number }[]; expectedDate: string;
}

export const ISSUE_PURCHASE_ORDER: WriteSpec<IssuePOInput> = {
  fn: 'IssuePurchaseOrder', event: 'PurchaseOrderIssued',
  grants: [{ msp: ORG1, roles: ['procurement'] }],
  schema: {
    poId: { type: 'id' }, supplierId: { type: 'id' }, partId: { type: 'id' }, expectedDate: { type: 'date' },
    needs: { type: 'list', maxItems: 50, of: { type: 'object', fields: { needId: { type: 'id' }, qty: { type: 'int', min: 1, max: MAX_QTY } } } }
  },
  ref: i => i.poId,
  async execute(tx, i, op) {
    if (i.needs.length === 0) throw new WqError('INVALID_INPUT', 'needs must list at least one need');
    if (new Set(i.needs.map(n => n.needId)).size !== i.needs.length) throw new WqError('INVALID_INPUT', 'a need appears twice in needs');   // CT-PN-4
    const pk = keys.po(tx, i.poId);
    if (await tx.get(pk)) return { reject: 'PurchaseOrderExists' };
    const needs: { key: string; rec: NeedRecord; qty: number }[] = [];
    for (const n of i.needs) {
      const key = keys.pn(tx, n.needId);
      const rec = await tx.get<NeedRecord>(key);
      if (!rec || !['Approved', 'Partially Ordered'].includes(rec.status)) return { reject: 'NeedNotApproved', detail: { needId: n.needId, status: rec?.status ?? null } };   // BR-09, CT-15-1
      if (rec.partId !== i.partId || (needs[0] && rec.loc !== needs[0].rec.loc)) return { reject: 'PartMismatch', detail: { needId: n.needId } };
      if (n.qty > rec.unordered) return { reject: 'QtyExceedsUnordered', detail: { needId: n.needId, unordered: rec.unordered } };   // CT-PN-3
      // FDP-08 (CC-15): who approved the need does not approve its purchase, for every need, legacy ones included.
      // Any violation rejects the whole order (the rejection writes nothing but op~ and rej~).
      if (!isEmployeeActorId(rec.decidedBy)) return { reject: 'INVALID_ATTRIBUTION', detail: { needId: n.needId } };   // missing, malformed or system
      // Baseline 5.1 (WA-02): neither does who raised it. An automatic need is raised by the system, not by an employee.
      if (rec.decidedBy === i.actorId || rec.raisedBy === i.actorId) return { reject: 'SOD_VIOLATION', detail: { needId: n.needId } };
      needs.push({ key, rec, qty: n.qty });
    }
    const loc = needs[0].rec.loc;
    const sk = keys.stock(tx, i.partId, loc);
    const stock = (await tx.get<StockRecord>(sk)) ?? emptyStock();
    // CR-01 recheck: shortfall needs are ordered only while the shortfall is not already on order.
    const fromShortfall = needs.filter(n => n.rec.source === 'shortfall').reduce((a, n) => a + n.qty, 0);
    if (fromShortfall > uncovered(stock)) return { reject: 'NeedNoLongerRequired', detail: { uncovered: uncovered(stock) } };      // CT-15-3, CT-15-4
    const ordered = i.needs.reduce((a, n) => a + n.qty, 0);
    // writes
    for (const n of needs) {
      n.rec.unordered -= n.qty; n.rec.onOrder += n.qty; n.rec.status = deriveNeedStatus(n.rec);
      tx.put(n.key, n.rec);
      tx.put(keys.pol(tx, i.poId, n.rec.needId), { poId: i.poId, needId: n.rec.needId, qty: n.qty, delivered: 0, returned: 0 } satisfies PoLinkRecord);
    }
    stock.onOrder += ordered;
    tx.put(sk, stock);
    const po: PurchaseOrderRecord = {
      poId: i.poId, supplierId: i.supplierId, partId: i.partId, loc, ordered,
      unshipped: ordered, inTransit: 0, disputed: 0, accepted: 0, shortClosed: 0, declined: 0,
      history: { shippedTotal: 0, rejectedTotal: 0, shortDeclaredTotal: 0, foundTotal: 0, replacedTotal: 0, closedShortTotal: 0 },
      supplierAccepted: false, links: needs.map(n => n.rec.needId), expectedDate: i.expectedDate, status: 'Issued', issuedBy: i.actorId, issuedAt: at(op)
    };
    po.status = derivePOStatus(po);
    tx.put(pk, po);
    return { result: { poId: i.poId, status: po.status, ordered, onOrder: stock.onOrder, needs: needs.map(n => ({ needId: n.rec.needId, status: n.rec.status, unordered: n.rec.unordered })) } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-16 RejectPurchase (closes the unordered rest of a need: Covered or Rejected, FDP-03)

export interface RejectPurchaseInput { operationId: string; actorId: string; needId: string; reason: 'Covered' | 'Rejected'; decisionHash: string }

export const REJECT_PURCHASE: WriteSpec<RejectPurchaseInput> = {
  fn: 'RejectPurchase', event: 'PurchaseRejected',
  grants: [{ msp: ORG1, roles: ['procurement'] }],
  schema: { needId: { type: 'id' }, reason: { type: 'enum', values: ['Covered', 'Rejected'] }, decisionHash: { type: 'hash' } },
  ref: i => i.needId,
  async execute(tx, i, op) {
    const nk = keys.pn(tx, i.needId);
    const need = await tx.get<NeedRecord>(nk);
    if (!need) return OUT_OF_SCOPE;
    if (!['Approved', 'Partially Ordered'].includes(need.status) || need.unordered === 0) return { reject: 'InvalidState', detail: { status: need.status } };   // CT-16-1
    if (i.reason === 'Covered') {
      if (need.source !== 'shortfall') return { reject: 'CoveredNotAllowed', detail: { source: need.source } };    // CT-PN-8
      const stock = (await tx.get<StockRecord>(keys.stock(tx, need.partId, need.loc))) ?? emptyStock();
      if (uncovered(stock) > 0) return { reject: 'NotCovered', detail: { uncovered: uncovered(stock) } };          // CT-PN-7
    }
    const closed = need.unordered;
    closeNeed(need, { reason: i.reason === 'Covered' ? 'Covered' : 'PurchaseRejected', operationId: op.operationId, actorId: i.actorId, at: at(op), decisionHash: i.decisionHash });
    need.status = deriveNeedStatus(need);
    tx.put(nk, need);
    return { result: { needId: i.needId, status: need.status, closed } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-17 RespondToPurchaseOrder (supplier)

export interface RespondPOInput { operationId: string; actorId: string; poId: string; accept: boolean; expectedDate?: string; declineReasonHash?: string }

export const RESPOND_TO_PURCHASE_ORDER: WriteSpec<RespondPOInput> = {
  fn: 'RespondToPurchaseOrder', event: 'PurchaseOrderResponded',
  grants: [{ msp: ORG3, roles: ['supplier'] }],
  schema: { poId: { type: 'id' }, accept: { type: 'bool' }, expectedDate: { type: 'date', optional: true }, declineReasonHash: { type: 'hash', optional: true } },
  ref: i => i.poId,
  async execute(tx, i, op) {
    if (!i.accept && !i.declineReasonHash) throw new WqError('INVALID_INPUT', 'a decline needs declineReasonHash');
    const pk = keys.po(tx, i.poId);
    const po = await tx.get<PurchaseOrderRecord>(pk);
    if (!po || po.supplierId !== op.scope.supplier) return OUT_OF_SCOPE;                                      // CT-17-1
    if (po.status !== 'Issued') return { reject: 'InvalidState', detail: { status: po.status } };
    // FR-PR-05: an answer never changes the date. The one sent is the date the supplier accepts, so it must be the order's.
    if (i.accept && i.expectedDate && i.expectedDate !== po.expectedDate) return { reject: 'DateNotApproved', detail: { expectedDate: po.expectedDate } };
    if (po.dateProposal) closeProposal(po, 'Withdrawn', i.actorId, at(op));
    if (i.accept) {
      po.supplierAccepted = true;
    } else {
      // FDP-02 §3: the whole order is declined before anything shipped; its needs get the quantity back to order again.
      const sk = keys.stock(tx, po.partId, po.loc);
      const stock = (await tx.get<StockRecord>(sk))!;
      stock.onOrder -= po.unshipped;
      tx.put(sk, stock);
      await returnToLinks(tx, po, po.unshipped);
      po.declined += po.unshipped; po.unshipped = 0;
    }
    po.status = derivePOStatus(po);
    tx.put(pk, po);
    return { result: { poId: i.poId, status: po.status } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-26 ProposeDeliveryDate (supplier) and CC-27 DecideDeliveryDate (Procurement), FR-PR-05: the delivery date is a
// term of the order. The supplier may offer another one; only Procurement changes it. The offer is the supplier's
// signed yes to the order on that date, so an approval accepts the order; a refusal leaves it Issued with its own date.

function closeProposal(po: PurchaseOrderRecord, outcome: DateDecision['outcome'], decidedBy: string, decidedAt: string, decisionHash?: string) {
  po.dateHistory = [...(po.dateHistory ?? []), { ...po.dateProposal!, previousDate: po.expectedDate, outcome, decidedBy, decidedAt, ...(decisionHash ? { decisionHash } : {}) }];
  delete po.dateProposal;
}

export interface ProposeDateInput { operationId: string; actorId: string; poId: string; proposedDate: string; reasonHash: string }

export const PROPOSE_DELIVERY_DATE: WriteSpec<ProposeDateInput> = {
  fn: 'ProposeDeliveryDate', event: 'DeliveryDateProposed',
  grants: [{ msp: ORG3, roles: ['supplier'] }],
  schema: { poId: { type: 'id' }, proposedDate: { type: 'date' }, reasonHash: { type: 'hash' } },
  ref: i => i.poId,
  async execute(tx, i, op) {
    const pk = keys.po(tx, i.poId);
    const po = await tx.get<PurchaseOrderRecord>(pk);
    if (!po || po.supplierId !== op.scope.supplier) return OUT_OF_SCOPE;
    if (po.status !== 'Issued') return { reject: 'InvalidState', detail: { status: po.status } };
    if (po.dateProposal) return { reject: 'DateProposalPending', detail: { proposalId: po.dateProposal.proposalId, proposedDate: po.dateProposal.date } };
    if (i.proposedDate === po.expectedDate) return { reject: 'SameDate' };
    po.dateProposal = { proposalId: op.operationId, date: i.proposedDate, reasonHash: i.reasonHash, by: i.actorId, at: at(op) };
    tx.put(pk, po);
    return { result: { poId: i.poId, status: po.status, expectedDate: po.expectedDate, proposalId: op.operationId, proposedDate: i.proposedDate } };
  }
};

export interface DecideDateInput { operationId: string; actorId: string; poId: string; proposalId: string; proposedDate: string; approve: boolean; decisionHash: string }

export const DECIDE_DELIVERY_DATE: WriteSpec<DecideDateInput> = {
  fn: 'DecideDeliveryDate', event: 'DeliveryDateDecided',
  grants: [{ msp: ORG1, roles: ['procurement'] }],
  schema: { poId: { type: 'id' }, proposalId: { type: 'id' }, proposedDate: { type: 'date' }, approve: { type: 'bool' }, decisionHash: { type: 'hash' } },
  ref: i => i.poId,
  async execute(tx, i, op) {
    const pk = keys.po(tx, i.poId);
    const po = await tx.get<PurchaseOrderRecord>(pk);
    if (!po) return OUT_OF_SCOPE;
    // The decision names the offer it was made on, and its date. An offer closed or replaced meanwhile, even by one with the
    // same date and another reason, is never decided unseen.
    const offer = po.dateProposal;
    if (!offer || offer.proposalId !== i.proposalId || offer.date !== i.proposedDate) return { reject: 'NoSuchDateProposal', detail: { proposalId: offer?.proposalId ?? null, proposedDate: offer?.date ?? null } };
    if (offer.by === i.actorId) return { reject: 'SOD_VIOLATION' };                                // an account that moved to Procurement does not approve its own offer
    closeProposal(po, i.approve ? 'Approved' : 'Rejected', i.actorId, at(op), i.decisionHash);
    if (i.approve) { po.expectedDate = offer.date; po.supplierAccepted = true; }
    po.status = derivePOStatus(po);
    tx.put(pk, po);
    return { result: { poId: i.poId, proposalId: offer.proposalId, status: po.status, expectedDate: po.expectedDate } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-18 ShipPurchaseOrder (supplier; inbound shipment delivered by the supplier, DBC-02: no carrier in GP2 inbound)

export interface ShipPOInput { operationId: string; actorId: string; poId: string; shipmentId: string; qty: number; sids?: string[]; serialListHash?: string }

export const SHIP_PURCHASE_ORDER: WriteSpec<ShipPOInput> = {
  fn: 'ShipPurchaseOrder', event: 'SupplierShipped',
  grants: [{ msp: ORG3, roles: ['supplier'] }],
  schema: { poId: { type: 'id' }, shipmentId: { type: 'id' }, qty: { type: 'int', min: 1, max: MAX_QTY }, sids: sidList(), serialListHash: { type: 'hash', optional: true } },
  ref: i => i.shipmentId,
  async execute(tx, i, op) {
    if (i.sids && i.sids.length !== i.qty) throw new WqError('INVALID_INPUT', `sids must list exactly qty (${i.qty}) serials`);
    if (i.sids && i.serialListHash !== sidListHash(i.sids)) throw new WqError('INVALID_INPUT', 'serialListHash does not match sids');
    if (!i.sids && i.serialListHash) throw new WqError('INVALID_INPUT', 'serialListHash without sids');
    const pk = keys.po(tx, i.poId);
    const po = await tx.get<PurchaseOrderRecord>(pk);
    if (!po || po.supplierId !== op.scope.supplier) return OUT_OF_SCOPE;
    if (!po.supplierAccepted || ['Closed', 'Declined', 'Withdrawn'].includes(po.status)) return { reject: 'InvalidState', detail: { status: po.status } };   // CT-PO-4
    if (i.qty > po.unshipped) return { reject: 'QtyExceedsOrdered', detail: { unshipped: po.unshipped } };      // CT-18-1
    const hk = keys.shp(tx, i.shipmentId);
    if (await tx.get(hk)) return { reject: 'ShipmentExists' };
    const stock = await tx.get<StockRecord>(keys.stock(tx, po.partId, po.loc));
    if (stock?.serialized && !i.sids) return { reject: 'SerialsRequired', detail: { partId: po.partId } };
    for (const sid of i.sids ?? []) if (await tx.get(keys.ser(tx, po.partId, sid))) return { reject: 'DuplicateSerial', detail: { sid } };   // CT-18-2, INV-9d
    // writes
    po.unshipped -= i.qty; po.inTransit += i.qty; po.history.shippedTotal += i.qty; po.movedBy = withActor(po.movedBy, i.actorId);
    po.status = derivePOStatus(po);
    tx.put(pk, po);
    tx.put(hk, {
      shipmentId: i.shipmentId, direction: 'inbound', poId: po.poId, partId: po.partId, from: po.supplierId, to: po.loc,
      shipped: i.qty, accepted: 0, rejected: 0, shortDeclared: 0, awaiting: i.qty, status: 'In Transit', serialized: !!i.sids, serialListHash: i.serialListHash,
      deliveryConfirmedByCarrier: false, dispatchedBy: i.actorId, dispatchedAt: at(op)
    } satisfies ShipmentRecord);
    for (const sid of i.sids ?? []) tx.put(keys.ser(tx, po.partId, sid), { custodyType: 'shipment', custodyRef: i.shipmentId, status: 'In Transit' } satisfies SerialRecord);
    return { result: { poId: po.poId, shipmentId: i.shipmentId, status: po.status, unshipped: po.unshipped } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-22 ReceiveSupply (inbound, Warehouse) with the receipt core of FDP-06

export interface ReceiveSupplyInput {
  operationId: string; actorId: string; shipmentId: string; receiptNo: number;
  acceptedQty: number; damagedQty: number; shortageQty: number; mismatchQty: number; final: boolean;
  acceptedSids?: string[]; damagedSids?: string[]; missingSids?: string[]; presentedUnknownSids?: string[];
  damagedDiscrepancyId?: string; shortDiscrepancyId?: string;
}

/** The receipt core shared with CC-23 (Phase 04): quantities and serial lists checked against one shipment. */
export interface ReceiptCore { accepted: number; damaged: number; shortage: number; mismatch: number; total: number }
export function receiptCore(shp: ShipmentRecord, i: Pick<ReceiveSupplyInput, 'acceptedQty' | 'damagedQty' | 'shortageQty' | 'mismatchQty' | 'final' | 'acceptedSids' | 'damagedSids' | 'missingSids' | 'presentedUnknownSids'>): ReceiptCore | { reject: string; detail?: Record<string, unknown> } {
  const known = i.acceptedQty + i.damagedQty + i.mismatchQty;
  if (known + i.shortageQty > shp.awaiting) return { reject: 'ExcessQty', detail: { awaiting: shp.awaiting } };
  // final: whatever is not accounted for is declared short (§2.12)
  const shortage = i.final ? shp.awaiting - known : i.shortageQty;
  const core = { accepted: i.acceptedQty, damaged: i.damagedQty, shortage, mismatch: i.mismatchQty, total: known + shortage };
  if (core.total < 1) throw new WqError('INVALID_INPUT', 'a receipt must account for at least one unit');
  const lists = [i.acceptedSids, i.damagedSids, i.missingSids, i.presentedUnknownSids];
  if (!shp.serialized) {
    if (core.mismatch > 0 || lists.some(l => l && l.length)) throw new WqError('INVALID_INPUT', 'serial lists and mismatch apply to serialized shipments only');
    return core;
  }
  const len = (l?: string[]) => l?.length ?? 0;
  if (len(i.acceptedSids) !== core.accepted || len(i.damagedSids) !== core.damaged || len(i.missingSids) !== core.shortage + core.mismatch || len(i.presentedUnknownSids) !== core.mismatch) {
    throw new WqError('INVALID_INPUT', 'serial lists must match accepted, damaged, shortage + mismatch and mismatch');   // CT-SN-2
  }
  const own = [...(i.acceptedSids ?? []), ...(i.damagedSids ?? []), ...(i.missingSids ?? [])];
  if (new Set([...own, ...(i.presentedUnknownSids ?? [])]).size !== own.length + len(i.presentedUnknownSids)) throw new WqError('INVALID_INPUT', 'a serial appears in two lists');
  return core;
}

export const RECEIVE_SUPPLY: WriteSpec<ReceiveSupplyInput> = {
  fn: 'ReceiveSupply', event: 'SupplyReceived',
  grants: [{ msp: ORG1, roles: ['warehouse'] }],
  schema: {
    shipmentId: { type: 'id' }, receiptNo: { type: 'int', min: 1, max: 999_999 },
    acceptedQty: { type: 'int', min: 0, max: MAX_QTY }, damagedQty: { type: 'int', min: 0, max: MAX_QTY }, shortageQty: { type: 'int', min: 0, max: MAX_QTY },
    mismatchQty: { type: 'int', min: 0, max: MAX_QTY }, final: { type: 'bool' },
    acceptedSids: sidList(), damagedSids: sidList(), missingSids: sidList(), presentedUnknownSids: sidList(),
    damagedDiscrepancyId: { type: 'id', optional: true }, shortDiscrepancyId: { type: 'id', optional: true }
  },
  ref: i => i.shipmentId,
  async execute(tx, i, op) {
    const hk = keys.shp(tx, i.shipmentId);
    const shp = await tx.get<ShipmentRecord>(hk);
    if (!shp || shp.direction !== 'inbound' || !shp.poId) return OUT_OF_SCOPE;
    // §2.12: received from Delivered, Partially Received or In Transit (no carrier confirmation), never before pickup
    if (!['In Transit', 'Delivered', 'Partially Received'].includes(shp.status)) return { reject: 'InvalidState', detail: { status: shp.status } };   // CT-22-5
    const pk = keys.po(tx, shp.poId);
    const po = (await tx.get<PurchaseOrderRecord>(pk))!;
    // Baseline 5.1 (WA-02): who issued the order or shipped it for the supplier does not receive it, whatever its role is now.
    if (i.actorId === po.issuedBy || i.actorId === shp.dispatchedBy || po.withdrawals?.some(w => w.by === i.actorId)) return { reject: 'SOD_VIOLATION' };
    const rk = keys.rcv(tx, i.shipmentId, i.receiptNo);
    if (await tx.get(rk)) return { reject: 'ReceiptExists' };
    const core = receiptCore(shp, i);
    if ('reject' in core) return core;
    if (core.damaged > 0 && !i.damagedDiscrepancyId) throw new WqError('INVALID_INPUT', 'damagedDiscrepancyId is required for damaged units');
    if (core.shortage + core.mismatch > 0 && !i.shortDiscrepancyId) throw new WqError('INVALID_INPUT', 'shortDiscrepancyId is required for short or mismatched units');
    if (i.damagedDiscrepancyId && i.damagedDiscrepancyId === i.shortDiscrepancyId) throw new WqError('INVALID_INPUT', 'the two discrepancy ids must differ');
    for (const id of [core.damaged > 0 ? i.damagedDiscrepancyId : undefined, core.shortage + core.mismatch > 0 ? i.shortDiscrepancyId : undefined]) {
      if (id && await tx.get(keys.dsc(tx, id))) return { reject: 'DiscrepancyExists', detail: { discrepancyId: id } };
    }
    // §2.11 (4): every serial named as ours is held by this shipment and still in transit
    for (const sid of [...(i.acceptedSids ?? []), ...(i.damagedSids ?? []), ...(i.missingSids ?? [])]) {
      const rec = await tx.get<SerialRecord>(keys.ser(tx, shp.partId, sid));
      if (!rec || rec.custodyType !== 'shipment' || rec.custodyRef !== shp.shipmentId || rec.status !== 'In Transit') return { reject: 'SerialNotInShipment', detail: { sid } };   // CT-22-3
    }
    const sk = keys.stock(tx, shp.partId, shp.to);
    const stock = (await tx.get<StockRecord>(sk)) ?? emptyStock();
    // writes: shipment, receipt, order, stock, links, serials, discrepancies, then FIFO
    shp.accepted += core.accepted; shp.rejected += core.damaged; shp.shortDeclared += core.shortage + core.mismatch; shp.awaiting -= core.total;
    shp.status = shp.awaiting === 0 ? 'Received' : 'Partially Received';
    tx.put(hk, shp);
    po.inTransit -= core.total; po.accepted += core.accepted; po.disputed += core.damaged + core.shortage + core.mismatch;
    po.history.rejectedTotal += core.damaged; po.history.shortDeclaredTotal += core.shortage + core.mismatch;
    stock.onHand += core.accepted; stock.quarantined += core.damaged; stock.onOrder -= core.accepted;
    tx.put(sk, stock);
    if (core.accepted > 0) await deliverToLinks(tx, po, core.accepted);
    po.status = derivePOStatus(po);
    po.movedBy = withActor(po.movedBy, i.actorId);
    tx.put(pk, po);
    for (const sid of i.acceptedSids ?? []) tx.put(keys.ser(tx, shp.partId, sid), { custodyType: 'location', custodyRef: shp.to, status: 'In Stock' } satisfies SerialRecord);
    for (const sid of i.damagedSids ?? []) tx.put(keys.ser(tx, shp.partId, sid), { custodyType: 'location', custodyRef: shp.to, status: 'Rejected' } satisfies SerialRecord);
    for (const sid of i.missingSids ?? []) tx.put(keys.ser(tx, shp.partId, sid), { custodyType: 'shipment', custodyRef: shp.shipmentId, status: 'Held' } satisfies SerialRecord);
    const discrepancyIds: string[] = [];
    const base = { direction: 'inbound' as const, resolvedQty: 0, shipmentId: shp.shipmentId, poId: po.poId, partId: shp.partId, loc: shp.to, status: 'Open' as const, resolutions: [], raisedBy: i.actorId, raisedAt: at(op) };
    if (core.damaged > 0) {
      tx.put(keys.dsc(tx, i.damagedDiscrepancyId!), { ...base, discrepancyId: i.damagedDiscrepancyId!, type: 'Damaged', qty: core.damaged, expectedSids: i.damagedSids ?? [], presentedSids: [] } satisfies DiscrepancyRecord);
      discrepancyIds.push(i.damagedDiscrepancyId!);
    }
    if (core.shortage + core.mismatch > 0) {
      tx.put(keys.dsc(tx, i.shortDiscrepancyId!), {
        ...base, discrepancyId: i.shortDiscrepancyId!, type: shp.serialized ? 'SerialMismatch' : 'Shortage', qty: core.shortage + core.mismatch,
        expectedSids: i.missingSids ?? [], presentedSids: i.presentedUnknownSids ?? []
      } satisfies DiscrepancyRecord);
      discrepancyIds.push(i.shortDiscrepancyId!);
    }
    tx.put(rk, { shipmentId: shp.shipmentId, receiptNo: i.receiptNo, ...core, final: i.final, receivedBy: i.actorId, receivedAt: at(op), discrepancyIds } satisfies ReceiptRecord);
    const fifo = core.accepted > 0 ? await allocateFifo(tx, shp.partId, shp.to) : { allocations: [], allocationPending: false };
    return { result: { shipmentId: shp.shipmentId, shipmentStatus: shp.status, poId: po.poId, poStatus: po.status, ...core, discrepancyIds, ...fifo, pending: fifo.allocationPending } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-24 ResolveDiscrepancy (inbound: Found, Replace, CloseShort; outbound in outbound.ts; partial resolution FDP-06 §6)

export interface ResolveInput {
  operationId: string; actorId: string; discrepancyId: string; resolution: 'Found' | 'Replace' | 'CloseShort' | 'Reissue' | 'Settle';
  qty: number; sids?: string[]; decisionHash: string; dispositionHash?: string; needId?: string;
}

export const RESOLVE_DISCREPANCY: WriteSpec<ResolveInput> = {
  fn: 'ResolveDiscrepancy', event: 'DiscrepancyResolved',
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: {
    discrepancyId: { type: 'id' }, resolution: { type: 'enum', values: ['Found', 'Replace', 'CloseShort', 'Reissue', 'Settle'] },
    qty: { type: 'int', min: 1, max: MAX_QTY }, sids: sidList(), decisionHash: { type: 'hash' }, dispositionHash: { type: 'hash', optional: true },
    needId: { type: 'id', optional: true }
  },
  ref: i => i.discrepancyId,
  async execute(tx, i, op) {
    const dk = keys.dsc(tx, i.discrepancyId);
    const d = await tx.get<DiscrepancyRecord>(dk);
    if (!d) return OUT_OF_SCOPE;
    if (d.status === 'Resolved') return { reject: 'InvalidState', detail: { status: d.status } };
    const allowed = d.direction === 'inbound' ? ['Found', 'Replace', 'CloseShort'] : ['Found', 'Reissue', 'Settle'];
    if (!allowed.includes(i.resolution)) return { reject: 'ResolutionNotAllowed', detail: { direction: d.direction } };
    // FDP-08: not who received. WA-10: nor who dispatched or carried the shipment, before a role change.
    const moved = await tx.get<ShipmentRecord>(keys.shp(tx, d.shipmentId));
    if ([d.raisedBy, moved?.dispatchedBy, moved?.carrierActor].includes(i.actorId)) return { reject: 'SOD_VIOLATION' };
    const left = d.qty - d.resolvedQty;
    if (i.qty > left) return { reject: 'QtyExceedsDispute', detail: { open: left } };                        // CT-PO-5, CT-SN-6
    const serialized = d.expectedSids.length > 0;
    if (serialized && (i.sids?.length ?? 0) !== i.qty) throw new WqError('INVALID_INPUT', `sids must list exactly qty (${i.qty}) serials`);
    if (!serialized && i.sids?.length) throw new WqError('INVALID_INPUT', 'this discrepancy has no serials');
    const resolved = new Set(d.resolutions.flatMap(r => r.sids ?? []));
    for (const sid of i.sids ?? []) if (!d.expectedSids.includes(sid) || resolved.has(sid)) return { reject: 'ResolutionSerialMismatch', detail: { sid } };   // CT-SN-5
    const quarantined = d.type === 'Damaged';
    if (quarantined && i.resolution !== 'Found' && !i.dispositionHash) throw new WqError('INVALID_INPUT', 'dispositionHash is required to take quarantined units out');
    const record = () => {
      d.resolvedQty += i.qty;
      d.resolutions.push({ resolution: i.resolution, qty: i.qty, ...(i.sids ? { sids: i.sids } : {}), decisionHash: i.decisionHash, ...(i.dispositionHash ? { dispositionHash: i.dispositionHash } : {}), by: i.actorId, at: at(op) });
      d.status = d.resolvedQty === d.qty ? 'Resolved' : 'Partially Resolved';
      tx.put(dk, d);
    };
    if (d.direction === 'outbound') {                                                                        // Phase 04
      const out = await resolveOutbound(tx, d, { resolution: i.resolution, qty: i.qty, sids: i.sids, needId: i.needId, actorId: i.actorId, operationId: op.operationId, txId: op.txId });
      if (!('done' in out)) return out;
      record();
      return { result: { discrepancyId: d.discrepancyId, status: d.status, open: d.qty - d.resolvedQty, ...out.done } };
    }
    if (i.needId) throw new WqError('INVALID_INPUT', 'needId applies to an outbound Reissue only');
    const pk = keys.po(tx, d.poId!);
    const po = (await tx.get<PurchaseOrderRecord>(pk))!;
    const sk = keys.stock(tx, d.partId, d.loc);
    const stock = (await tx.get<StockRecord>(sk))!;
    // writes (FDP-01 table)
    po.disputed -= i.qty;
    if (quarantined) stock.quarantined -= i.qty;
    let serialStatus: SerialRecord;
    if (i.resolution === 'Found') {
      po.accepted += i.qty; po.history.foundTotal += i.qty;
      stock.onHand += i.qty; stock.onOrder -= i.qty;
      serialStatus = { custodyType: 'location', custodyRef: d.loc, status: 'In Stock' };
    } else if (i.resolution === 'Replace') {
      po.unshipped += i.qty; po.history.replacedTotal += i.qty;                                              // onOrder unchanged
      serialStatus = quarantined ? { custodyType: 'location', custodyRef: d.loc, status: 'WrittenOff' } : { custodyType: 'shipment', custodyRef: d.shipmentId, status: 'Lost' };
    } else {
      po.shortClosed += i.qty; po.history.closedShortTotal += i.qty;
      stock.onOrder -= i.qty;
      serialStatus = quarantined ? { custodyType: 'location', custodyRef: d.loc, status: 'WrittenOff' } : { custodyType: 'shipment', custodyRef: d.shipmentId, status: 'Lost' };
    }
    tx.put(sk, stock);
    if (i.resolution === 'Found') await deliverToLinks(tx, po, i.qty);
    if (i.resolution === 'CloseShort') await returnToLinks(tx, po, i.qty);                                   // CT-PN-2
    po.status = derivePOStatus(po);
    tx.put(pk, po);
    for (const sid of i.sids ?? []) tx.put(keys.ser(tx, d.partId, sid), serialStatus);
    record();
    const fifo = i.resolution === 'Found' ? await allocateFifo(tx, d.partId, d.loc) : { allocations: [], allocationPending: false };
    return { result: { discrepancyId: d.discrepancyId, status: d.status, open: d.qty - d.resolvedQty, poId: po.poId, poStatus: po.status, ...fifo, pending: fifo.allocationPending } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-28 WithdrawPurchaseOrder (Procurement, WA-13): the way out of an order the supplier never answers, or accepted and
// did not ship by its date. It takes back everything not shipped and gives it to the order's needs to order again; units
// in transit, received or disputed stay with the order. No deadline runs by itself: a person decides, with a reason.

export interface WithdrawPOInput { operationId: string; actorId: string; poId: string; qty: number; reasonHash: string }

export const WITHDRAW_PURCHASE_ORDER: WriteSpec<WithdrawPOInput> = {
  fn: 'WithdrawPurchaseOrder', event: 'PurchaseOrderWithdrawn',
  grants: [{ msp: ORG1, roles: ['procurement'] }],
  schema: { poId: { type: 'id' }, qty: { type: 'int', min: 1, max: MAX_QTY }, reasonHash: { type: 'hash' } },
  ref: i => i.poId,
  async execute(tx, i, op) {
    const pk = keys.po(tx, i.poId);
    const po = await tx.get<PurchaseOrderRecord>(pk);
    if (!po) return OUT_OF_SCOPE;
    if (po.unshipped === 0) return { reject: 'InvalidState', detail: { status: po.status, unshipped: 0 } };
    // Who shipped or received on this order, or offered its date for the supplier, does not take it back after a role change.
    if (po.movedBy?.includes(i.actorId) || po.dateProposal?.by === i.actorId || po.dateHistory?.some(d => d.by === i.actorId)) return { reject: 'SOD_VIOLATION' };
    // An accepted order binds both sides until its delivery date has passed (UTC date of the transaction).
    if (po.supplierAccepted && at(op).slice(0, 10) <= po.expectedDate) return { reject: 'DeliveryDateNotPassed', detail: { expectedDate: po.expectedDate } };
    // The decision names the quantity that was read: if the supplier shipped meanwhile, it is taken again on what is left.
    if (i.qty !== po.unshipped) return { reject: 'QuantityChanged', detail: { unshipped: po.unshipped } };
    const sk = keys.stock(tx, po.partId, po.loc);
    const stock = (await tx.get<StockRecord>(sk))!;
    stock.onOrder -= i.qty;
    tx.put(sk, stock);
    await returnToLinks(tx, po, i.qty);
    if (po.dateProposal) closeProposal(po, 'Withdrawn', i.actorId, at(op));
    po.unshipped = 0; po.withdrawn = (po.withdrawn ?? 0) + i.qty;
    po.withdrawals = [...(po.withdrawals ?? []), { qty: i.qty, supplierAccepted: po.supplierAccepted, expectedDate: po.expectedDate, reasonHash: i.reasonHash, operationId: op.operationId, by: i.actorId, at: at(op) }];
    po.status = derivePOStatus(po);
    tx.put(pk, po);
    return { result: { poId: po.poId, status: po.status, withdrawn: i.qty, onOrder: stock.onOrder } };
  }
};

export const PHASE03_FUNCTIONS = {
  RaisePurchaseNeed: RAISE_PURCHASE_NEED, DecidePurchaseNeed: DECIDE_PURCHASE_NEED, IssuePurchaseOrder: ISSUE_PURCHASE_ORDER,
  RejectPurchase: REJECT_PURCHASE, RespondToPurchaseOrder: RESPOND_TO_PURCHASE_ORDER, ProposeDeliveryDate: PROPOSE_DELIVERY_DATE, DecideDeliveryDate: DECIDE_DELIVERY_DATE, ShipPurchaseOrder: SHIP_PURCHASE_ORDER,
  ReceiveSupply: RECEIVE_SUPPLY, ResolveDiscrepancy: RESOLVE_DISCREPANCY, WithdrawPurchaseOrder: WITHDRAW_PURCHASE_ORDER
};
