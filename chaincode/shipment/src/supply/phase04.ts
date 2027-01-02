/**
 * Phase 04 write functions: Delivery & Receipt (Chaincode Design V1.2 §4 CC-19..21, CC-23, CC-25, with §2.12, FDP-06
 * and FDP-08; CC-24 outbound is in outbound.ts). Same prelude as the other phases: input is thrown, a business rule
 * is a recorded rejection, and every check is made before an operational key is staged.
 *
 * Carrier: Assigned (not accepted) -> accept -> Picked Up -> In Transit -> Delivered. A decline returns the shipment
 * to Created without a carrier, and so does CC-29 for a carrier that accepted and never collected. Delivered changes no quantity (FR-DL-05). A unit may receive from In Transit (the
 * shortcut, deliveryConfirmedByCarrier stays false); a later Delivered from the carrier is a note without effect.
 */
import { WqError } from './errors';
import {
  deriveRequestStatus, dispatchedFor, emptyStock, keys, withActor,
  type DiscrepancyRecord, type ReceiptRecord, type RequestRecord, type SerialRecord, type ShipmentRecord, type StockRecord
} from './model';
import type { OpContext, WriteSpec } from './operation';
import { receiptCore, type ReceiveSupplyInput } from './phase03';
import type { TxState } from './txstate';

const ORG1 = 'Org1MSP' as const;
const ORG2 = 'Org2MSP' as const;
const ORG4 = 'Org4MSP' as const;
const MAX_QTY = 1_000_000;
const OUT_OF_SCOPE = { reject: 'NOT_FOUND_OR_OUT_OF_SCOPE' } as const;
const at = (op: OpContext) => new Date(op.txTimeMs).toISOString();
const sidList = (maxItems = 5000) => ({ type: 'list', of: { type: 'hash' }, maxItems, unique: true, optional: true }) as const;

async function outbound(tx: TxState, id: string) {
  const k = keys.shp(tx, id);
  const s = await tx.get<ShipmentRecord>(k);
  return s && s.direction === 'outbound' ? { k, s } : null;
}

// ---------------------------------------------------------------------------------------------------------------
// CC-19 AssignCarrier

export interface AssignCarrierInput { operationId: string; actorId: string; shipmentId: string; carrierId: string }

export const ASSIGN_CARRIER: WriteSpec<AssignCarrierInput> = {
  fn: 'AssignCarrier', event: 'CarrierAssigned',
  grants: [{ msp: ORG1, roles: ['warehouse'] }],
  schema: { shipmentId: { type: 'id' }, carrierId: { type: 'id' } },
  ref: i => i.shipmentId,
  async execute(tx, i) {
    const o = await outbound(tx, i.shipmentId);
    if (!o) return OUT_OF_SCOPE;
    // Created, or Assigned to a carrier that has not answered yet (re-assignment before acceptance)
    if (!(o.s.status === 'Created' || (o.s.status === 'Assigned' && !o.s.carrierAccepted))) return { reject: 'InvalidState', detail: { status: o.s.status } };   // CT-19-1
    o.s.status = 'Assigned'; o.s.carrierId = i.carrierId; o.s.carrierAccepted = false; delete o.s.carrierActor;
    tx.put(o.k, o.s);
    return { result: { shipmentId: o.s.shipmentId, status: o.s.status, carrierId: i.carrierId } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-20 RespondToAssignment

export interface RespondAssignmentInput { operationId: string; actorId: string; shipmentId: string; accept: boolean; reasonHash?: string }

export const RESPOND_TO_ASSIGNMENT: WriteSpec<RespondAssignmentInput> = {
  fn: 'RespondToAssignment', event: 'AssignmentResponded',
  grants: [{ msp: ORG4, roles: ['delivery'] }],
  schema: { shipmentId: { type: 'id' }, accept: { type: 'bool' }, reasonHash: { type: 'hash', optional: true } },
  ref: i => i.shipmentId,
  async execute(tx, i, op) {
    if (!i.accept && !i.reasonHash) throw new WqError('INVALID_INPUT', 'a declined assignment needs reasonHash');
    const o = await outbound(tx, i.shipmentId);
    if (!o || o.s.carrierId !== op.scope.carrier) return OUT_OF_SCOPE;                                       // CT-20-1
    if (o.s.status !== 'Assigned' || o.s.carrierAccepted) return { reject: 'InvalidState', detail: { status: o.s.status } };
    if (i.accept) { o.s.carrierAccepted = true; o.s.carrierActor = i.actorId; }
    else {
      o.s.carrierDeclines = [...(o.s.carrierDeclines ?? []), { carrierId: o.s.carrierId!, reasonHash: i.reasonHash!, at: at(op) }];
      o.s.status = 'Created'; delete o.s.carrierId; delete o.s.carrierAccepted; delete o.s.carrierActor;
    }
    tx.put(o.k, o.s);
    return { result: { shipmentId: o.s.shipmentId, status: o.s.status, accepted: i.accept } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-29 ReleaseCarrier (Warehouse, WA-14): a carrier that accepted and never collected. The goods are still at the
// warehouse (status Assigned), so the shipment goes back to Created and CC-19 may assign any carrier; the released one can
// no longer record anything on it. After pick-up the carrier has custody and nothing here takes the shipment back.

export interface ReleaseCarrierInput { operationId: string; actorId: string; shipmentId: string; carrierId: string; reasonHash: string }

export const RELEASE_CARRIER: WriteSpec<ReleaseCarrierInput> = {
  fn: 'ReleaseCarrier', event: 'CarrierReleased',
  grants: [{ msp: ORG1, roles: ['warehouse'] }],
  schema: { shipmentId: { type: 'id' }, carrierId: { type: 'id' }, reasonHash: { type: 'hash' } },
  ref: i => i.shipmentId,
  async execute(tx, i, op) {
    const o = await outbound(tx, i.shipmentId);
    if (!o) return OUT_OF_SCOPE;
    // Before acceptance CC-19 already replaces the carrier.
    if (o.s.status !== 'Assigned' || !o.s.carrierAccepted) return { reject: 'InvalidState', detail: { status: o.s.status, carrierAccepted: !!o.s.carrierAccepted } };
    if (o.s.carrierId !== i.carrierId) return { reject: 'CarrierChanged', detail: { carrierId: o.s.carrierId } };
    if (o.s.carrierActor === i.actorId) return { reject: 'SOD_VIOLATION' };                                   // it accepted for the carrier before a role change
    o.s.carrierReleases = [...(o.s.carrierReleases ?? []), {
      carrierId: i.carrierId, ...(o.s.carrierActor ? { carrierActor: o.s.carrierActor } : {}), reasonHash: i.reasonHash, by: i.actorId, at: at(op),
      ...(o.s.transport?.length ? { transport: o.s.transport } : {})                                           // its notes stay with it, not with the next carrier
    }];
    o.s.status = 'Created'; delete o.s.carrierId; delete o.s.carrierAccepted; delete o.s.carrierActor; delete o.s.transport;
    tx.put(o.k, o.s);
    return { result: { shipmentId: o.s.shipmentId, status: o.s.status, released: i.carrierId } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-21 RecordTransport

export interface RecordTransportInput { operationId: string; actorId: string; shipmentId: string; event: 'PickedUp' | 'InTransit' | 'Delivered' | 'Issue'; noteHash?: string }
const NEXT: Record<string, { from: string; to: ShipmentRecord['status'] }> = {
  PickedUp: { from: 'Assigned', to: 'Picked Up' }, InTransit: { from: 'Picked Up', to: 'In Transit' }, Delivered: { from: 'In Transit', to: 'Delivered' }
};

export const RECORD_TRANSPORT: WriteSpec<RecordTransportInput> = {
  fn: 'RecordTransport', event: 'TransportRecorded',
  grants: [{ msp: ORG4, roles: ['delivery'] }],
  schema: { shipmentId: { type: 'id' }, event: { type: 'enum', values: ['PickedUp', 'InTransit', 'Delivered', 'Issue'] }, noteHash: { type: 'hash', optional: true } },
  ref: i => i.shipmentId,
  async execute(tx, i, op) {
    if (i.event === 'Issue' && !i.noteHash) throw new WqError('INVALID_INPUT', 'an Issue needs noteHash');
    const o = await outbound(tx, i.shipmentId);
    if (!o || o.s.carrierId !== op.scope.carrier) return OUT_OF_SCOPE;
    if (!o.s.carrierAccepted) return { reject: 'InvalidState', detail: { status: o.s.status, carrierAccepted: false } };
    let effect = false;
    if (i.event === 'Issue') effect = false;                                                                  // a note only
    else if (i.event === 'Delivered' && ['Partially Received', 'Received'].includes(o.s.status) && !o.s.deliveryConfirmedByCarrier) effect = false;   // §2.12: after the shortcut, a note
    else {
      const t = NEXT[i.event];
      if (o.s.status !== t.from) return { reject: 'InvalidTransition', detail: { status: o.s.status, event: i.event } };   // CT-21-1
      o.s.status = t.to; effect = true;
      if (i.event === 'Delivered') o.s.deliveryConfirmedByCarrier = true;                                    // no quantity changes (CT-21-2)
    }
    o.s.transport = [...(o.s.transport ?? []), { event: i.event, by: i.actorId, at: at(op), ...(i.noteHash ? { noteHash: i.noteHash } : {}), effect }];
    tx.put(o.k, o.s);
    return { result: { shipmentId: o.s.shipmentId, status: o.s.status, event: i.event, effect } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-23 ConfirmReceipt (outbound, at the unit) with the receipt core of FDP-06

export type ConfirmReceiptInput = Omit<ReceiveSupplyInput, never>;

export const CONFIRM_RECEIPT: WriteSpec<ConfirmReceiptInput> = {
  fn: 'ConfirmReceipt', event: 'ReceiptConfirmed',
  grants: [{ msp: ORG2, roles: ['receiver'] }],
  schema: {
    shipmentId: { type: 'id' }, receiptNo: { type: 'int', min: 1, max: 999_999 },
    acceptedQty: { type: 'int', min: 0, max: MAX_QTY }, damagedQty: { type: 'int', min: 0, max: MAX_QTY }, shortageQty: { type: 'int', min: 0, max: MAX_QTY },
    mismatchQty: { type: 'int', min: 0, max: MAX_QTY }, final: { type: 'bool' },
    acceptedSids: sidList(), damagedSids: sidList(), missingSids: sidList(), presentedUnknownSids: sidList(),
    damagedDiscrepancyId: { type: 'id', optional: true }, shortDiscrepancyId: { type: 'id', optional: true }
  },
  ref: i => i.shipmentId,
  async execute(tx, i, op) {
    const o = await outbound(tx, i.shipmentId);
    if (!o || o.s.to !== op.scope.unit) return OUT_OF_SCOPE;                                                    // CT-23-1
    const shp = o.s;
    // §2.12: Delivered, Partially Received, or In Transit (shortcut); never Created, Assigned or Picked Up
    if (!['In Transit', 'Delivered', 'Partially Received'].includes(shp.status)) return { reject: 'InvalidState', detail: { status: shp.status } };
    if (i.actorId === shp.dispatchedBy || (shp.carrierActor && i.actorId === shp.carrierActor)) return { reject: 'SOD_VIOLATION' };   // SEC-5, FDP-08
    const rk = keys.rcv(tx, i.shipmentId, i.receiptNo);
    if (await tx.get(rk)) return { reject: 'ReceiptExists' };
    const core = receiptCore(shp, i);
    if ('reject' in core) return core;                                                                         // CT-23-4 ExcessQty
    if (core.damaged > 0 && !i.damagedDiscrepancyId) throw new WqError('INVALID_INPUT', 'damagedDiscrepancyId is required for damaged units');
    if (core.shortage + core.mismatch > 0 && !i.shortDiscrepancyId) throw new WqError('INVALID_INPUT', 'shortDiscrepancyId is required for short or mismatched units');
    if (i.damagedDiscrepancyId && i.damagedDiscrepancyId === i.shortDiscrepancyId) throw new WqError('INVALID_INPUT', 'the two discrepancy ids must differ');
    for (const id of [core.damaged > 0 ? i.damagedDiscrepancyId : undefined, core.shortage + core.mismatch > 0 ? i.shortDiscrepancyId : undefined]) {
      if (id && await tx.get(keys.dsc(tx, id))) return { reject: 'DiscrepancyExists', detail: { discrepancyId: id } };
    }
    for (const sid of [...(i.acceptedSids ?? []), ...(i.damagedSids ?? []), ...(i.missingSids ?? [])]) {        // CR-24, CT-23-10
      const rec = await tx.get<SerialRecord>(keys.ser(tx, shp.partId, sid));
      if (!rec || rec.custodyType !== 'shipment' || rec.custodyRef !== shp.shipmentId || rec.status !== 'In Transit') return { reject: 'SerialNotInShipment', detail: { sid } };
    }
    const qk = keys.req(tx, shp.requestId!);
    const req = (await tx.get<RequestRecord>(qk))!;
    if (!req.qty || req.approvedQty === undefined || req.qty.inTransit < core.total) throw new WqError('INVARIANT_VIOLATION', `request ${shp.requestId} in transit ${req.qty?.inTransit} < ${core.total}`);
    const uk = keys.stock(tx, shp.partId, shp.to);
    const unitStock = (await tx.get<StockRecord>(uk)) ?? emptyStock();
    // writes
    shp.accepted += core.accepted; shp.rejected += core.damaged; shp.shortDeclared += core.shortage + core.mismatch; shp.awaiting -= core.total;
    shp.status = shp.awaiting === 0 ? 'Received' : 'Partially Received';
    tx.put(o.k, shp);
    req.qty.inTransit -= core.total; req.qty.received += core.accepted; req.qty.disputed += core.damaged + core.shortage + core.mismatch;
    req.status = deriveRequestStatus(req.qty, req.approvedQty);
    tx.put(qk, req);
    unitStock.onHand += core.accepted; unitStock.quarantined += core.damaged;
    tx.put(uk, unitStock);
    for (const sid of i.acceptedSids ?? []) tx.put(keys.ser(tx, shp.partId, sid), { custodyType: 'location', custodyRef: shp.to, status: 'Received' } satisfies SerialRecord);
    for (const sid of i.damagedSids ?? []) tx.put(keys.ser(tx, shp.partId, sid), { custodyType: 'location', custodyRef: shp.to, status: 'Rejected' } satisfies SerialRecord);
    for (const sid of i.missingSids ?? []) tx.put(keys.ser(tx, shp.partId, sid), { custodyType: 'shipment', custodyRef: shp.shipmentId, status: 'Held' } satisfies SerialRecord);
    const discrepancyIds: string[] = [];
    const base = { direction: 'outbound' as const, resolvedQty: 0, shipmentId: shp.shipmentId, requestId: req.requestId, partId: shp.partId, loc: shp.to, status: 'Open' as const, resolutions: [], raisedBy: i.actorId, raisedAt: at(op) };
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
    return { result: { shipmentId: shp.shipmentId, shipmentStatus: shp.status, awaiting: shp.awaiting, deliveryConfirmedByCarrier: shp.deliveryConfirmedByCarrier,
      requestId: req.requestId, requestStatus: req.status, quantities: req.qty, ...core, discrepancyIds } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-25 SettleQuantity (Should)

export interface SettleInput { operationId: string; actorId: string; requestId: string; qty: number; reasonHash: string }

export const SETTLE_QUANTITY: WriteSpec<SettleInput> = {
  fn: 'SettleQuantity', event: 'QuantitySettled',
  grants: [{ msp: ORG1, roles: ['management'] }],
  schema: { requestId: { type: 'id' }, qty: { type: 'int', min: 1, max: MAX_QTY }, reasonHash: { type: 'hash' } },
  ref: i => i.requestId,
  async execute(tx, i) {
    const qk = keys.req(tx, i.requestId);
    const req = await tx.get<RequestRecord>(qk);
    if (!req) return OUT_OF_SCOPE;
    if (!req.qty || req.approvedQty === undefined) return { reject: 'InvalidState', detail: { status: req.status } };
    if (req.submittedBy === i.actorId || dispatchedFor(req, i.actorId)) return { reject: 'SOD_VIOLATION' };   // WA-10
    if (i.qty > req.qty.unallocated) return { reject: 'QtyExceedsUnallocated', detail: { unallocated: req.qty.unallocated } };   // CT-25-2, INV-4
    // DBC-27/28: preserve enough reserved + unallocated units for the pending cancellation.
    // Settlement may consume only unallocated units not needed to fulfil that cancellation.
    const pendingCancelQty = req.pendingAction === 'CancellationRequested' ? (req.cancelRequest?.qty ?? 0) : 0;
    const blockedUnallocated = Math.max(0, pendingCancelQty - req.qty.reserved);
    const settleable = Math.max(0, req.qty.unallocated - blockedUnallocated);
    if (i.qty > settleable) return { reject: 'PendingCancellation', detail: { settleable, pendingCancelQty } };
    req.managedBy = withActor(req.managedBy, i.actorId);
    req.qty.unallocated -= i.qty; req.qty.settled += i.qty;                                                     // the quota is not released (CT-25-3)
    if (req.qty.unallocated === 0) tx.delete(keys.wait(tx, req.partId, req.warehouseId, req.approvalSeq!, req.requestId));
    const sk = keys.stock(tx, req.partId, req.warehouseId);
    const stock = (await tx.get<StockRecord>(sk)) ?? emptyStock();
    stock.shortfall -= i.qty;
    tx.put(sk, stock);
    req.status = deriveRequestStatus(req.qty, req.approvedQty);
    tx.put(qk, req);
    return { result: { requestId: req.requestId, status: req.status, quantities: req.qty } };
  }
};

export const PHASE04_FUNCTIONS = {
  AssignCarrier: ASSIGN_CARRIER, RespondToAssignment: RESPOND_TO_ASSIGNMENT, RecordTransport: RECORD_TRANSPORT,
  ConfirmReceipt: CONFIRM_RECEIPT, SettleQuantity: SETTLE_QUANTITY, ReleaseCarrier: RELEASE_CARRIER
};
