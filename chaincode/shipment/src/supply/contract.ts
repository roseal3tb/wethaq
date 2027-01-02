/**
 * WethaqSupply (GP2): the supply-loop contract, deployed in the same chaincode package as GP1's WethaqShipment
 * (Implementation Plan P0-10). GP1 functions keep their names; GP2 functions are called as WethaqSupply:<name>.
 * The logic lives in functions.ts and reads.ts (no Fabric imports); this class only exposes it to Fabric.
 * Phase 00B: the prelude (operation.ts), CC-04 VoidOperation and CC-R2 GetOperation. Phase 01: CC-01..03,
 * CC-05..10 (phase01.ts) and CC-R1 GetObject. Phase 02: CC-11, CC-12 (phase02.ts). CC-13..25 and CC-R3..R5 come in Phases 02-04.
 * Every write takes one JSON envelope {operationId, actorId, ...function fields}.
 */
import { Context, Contract, Info, Returns, Transaction } from 'fabric-contract-api';
import { VOID_OPERATION } from './functions';
import { PHASE01_FUNCTIONS as P1 } from './phase01';
import { PHASE02_FUNCTIONS as P2 } from './phase02';
import { PHASE03_FUNCTIONS as P3 } from './phase03';
import { PHASE04_FUNCTIONS as P4 } from './phase04';
import { runWrite } from './operation';
import { getObject, getOperation } from './reads';
import { getHistory, queryRecords } from './history';

export { VOID_OPERATION, type VoidInput } from './functions';

@Info({ title: 'WethaqSupply', description: 'Wethaq GP2 supply loop: requests, stock, procurement, delivery and receipt' })
export class SupplyContract extends Contract {
  constructor() { super('WethaqSupply'); }

  /** CC-04. envelope = {operationId, actorId, targetOperationId, targetOpType, targetScope, targetPayloadHash, reasonHash}. */
  @Transaction()
  @Returns('string')
  public async VoidOperation(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, VOID_OPERATION, envelope); }

  /** CC-01. {unitId, partId, authorized, monthlyQuota, validFrom, validTo?}. Org1 Management. */
  @Transaction() @Returns('string')
  public async SetPolicy(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.SetPolicy, envelope); }

  /** CC-02. {key: max_clock_skew_s | max_allocations_per_tx | warehouse_id, value}. Org1 Management. */
  @Transaction() @Returns('string')
  public async SetConfig(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.SetConfig, envelope); }

  /** CC-03. {partId, locationId, onHand, sids?, sourceHash}. Org1 Warehouse; once per part and location. */
  @Transaction() @Returns('string')
  public async RegisterOpeningStock(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.RegisterOpeningStock, envelope); }

  /** CC-05. {requestId, requestGroupId?, unitId, partId, requestedQty, priority, reasonCode, reasonHash}. Org2 Requester of the unit. */
  @Transaction() @Returns('string')
  public async SubmitRequest(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.SubmitRequest, envelope); }

  /** CC-06. {requestId, approvedQty, reductionReasonHash?, approvedAt, quotaMonth, repeatWarning*, shortfallNeedId?}. Org1 Management. */
  @Transaction() @Returns('string')
  public async ApproveRequest(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.ApproveRequest, envelope); }

  /** CC-07. {requestId, decisionHash}. Org1 Management. */
  @Transaction() @Returns('string')
  public async RejectRequest(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.RejectRequest, envelope); }

  /** CC-08. {requestId, reasonHash}. Org2 Requester of the unit, before approval. */
  @Transaction() @Returns('string')
  public async CancelRequest(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.CancelRequest, envelope); }

  /** CC-09. {requestId, qty, reasonHash}. Org2 Requester of the unit, after approval. */
  @Transaction() @Returns('string')
  public async RequestCancellation(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.RequestCancellation, envelope); }

  /** CC-10. {requestId, approve, decisionHash}. Org1 Management. */
  @Transaction() @Returns('string')
  public async DecideCancellation(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P1.DecideCancellation, envelope); }

  /** CC-11. {shipmentId, requestId, qty, sids?, serialListHash?, carrierId?}. Org1 Warehouse; partial dispatches allowed. */
  @Transaction() @Returns('string')
  public async DispatchShipment(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P2.DispatchShipment, envelope); }

  /** CC-12. {partId, locationId}. Org1 Warehouse (or the gateway after AllocationPending). */
  @Transaction() @Returns('string')
  public async ContinueAllocation(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P2.ContinueAllocation, envelope); }

  /** CC-13. {needId, partId, qty, source: manual|forecast, alertId?, forecastRunId?, forecastHash?, reasonHash}. Org1 Warehouse. */
  @Transaction() @Returns('string')
  public async RaisePurchaseNeed(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.RaisePurchaseNeed, envelope); }

  /** CC-14. {needId, approve, decisionHash}. Org1 Management, not the account that raised it. */
  @Transaction() @Returns('string')
  public async DecidePurchaseNeed(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.DecidePurchaseNeed, envelope); }

  /** CC-15. {poId, supplierId, partId, needs[{needId, qty}], expectedDate}. Org1 Procurement (the purchase approval). */
  @Transaction() @Returns('string')
  public async IssuePurchaseOrder(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.IssuePurchaseOrder, envelope); }

  /** CC-16. {needId, reason: Covered|Rejected, decisionHash}. Org1 Procurement: closes the unordered rest of a need. */
  @Transaction() @Returns('string')
  public async RejectPurchase(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.RejectPurchase, envelope); }

  /** CC-17. {poId, accept, expectedDate?, declineReasonHash?}. Org3 Supplier of the order. expectedDate, if sent, must be the order's date. */
  @Transaction() @Returns('string')
  public async RespondToPurchaseOrder(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.RespondToPurchaseOrder, envelope); }

  /** CC-26. {poId, proposedDate, reasonHash}. Org3 Supplier of the order, before it answers. The order's date does not change. */
  @Transaction() @Returns('string')
  public async ProposeDeliveryDate(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.ProposeDeliveryDate, envelope); }

  /** CC-27. {poId, proposedDate, approve, decisionHash}. Org1 Procurement. Approval sets the date and accepts the order. */
  @Transaction() @Returns('string')
  public async DecideDeliveryDate(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.DecideDeliveryDate, envelope); }

  /** CC-18. {poId, shipmentId, qty, sids?, serialListHash?}. Org3 Supplier of the order. */
  @Transaction() @Returns('string')
  public async ShipPurchaseOrder(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.ShipPurchaseOrder, envelope); }

  /** CC-22. {shipmentId, receiptNo, acceptedQty, damagedQty, shortageQty, mismatchQty, final, *Sids?, damagedDiscrepancyId?, shortDiscrepancyId?}. Org1 Warehouse. */
  @Transaction() @Returns('string')
  public async ReceiveSupply(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.ReceiveSupply, envelope); }

  /** CC-19. {shipmentId, carrierId}. Org1 Warehouse. From Created, or Assigned before the carrier accepted. */
  @Transaction() @Returns('string')
  public async AssignCarrier(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P4.AssignCarrier, envelope); }

  /** CC-20. {shipmentId, accept, reasonHash?}. Org4 Delivery of the assigned carrier. A decline returns the shipment to Created. */
  @Transaction() @Returns('string')
  public async RespondToAssignment(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P4.RespondToAssignment, envelope); }

  /** CC-21. {shipmentId, event: PickedUp|InTransit|Delivered|Issue, noteHash?}. Org4 Delivery. Delivered changes no quantity. */
  @Transaction() @Returns('string')
  public async RecordTransport(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P4.RecordTransport, envelope); }

  /** CC-23. {shipmentId, receiptNo, acceptedQty, damagedQty, shortageQty, mismatchQty, final, sids lists, discrepancy ids}. Org2 Receiver of the unit. */
  @Transaction() @Returns('string')
  public async ConfirmReceipt(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P4.ConfirmReceipt, envelope); }

  /** CC-25. {requestId, qty, reasonHash}. Org1 Management. qty <= unallocated; the quota is not released. */
  @Transaction() @Returns('string')
  public async SettleQuantity(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P4.SettleQuantity, envelope); }

  /** CC-24. {discrepancyId, resolution, qty, sids?, needId?, decisionHash, dispositionHash?}. Org1 Management. Inbound (Phase 03) and outbound (Phase 04). */
  @Transaction() @Returns('string')
  public async ResolveDiscrepancy(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.ResolveDiscrepancy, envelope); }

  /** CC-28. {poId, qty, reasonHash}. Org1 Procurement. Takes back what is not shipped: before the answer, or after the date of an accepted order. */
  @Transaction() @Returns('string')
  public async WithdrawPurchaseOrder(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P3.WithdrawPurchaseOrder, envelope); }

  /** CC-29. {shipmentId, carrierId, reasonHash}. Org1 Warehouse. The carrier accepted and did not collect: back to Created. */
  @Transaction() @Returns('string')
  public async ReleaseCarrier(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, P4.ReleaseCarrier, envelope); }

  /** CC-R1. One object by type (req, stock, policy, quota, pn, shp, po, pol, rcv, dsc) and its key attributes as a JSON array, if the caller may read it. */
  @Transaction(false) @Returns('string')
  public async GetObject(ctx: Context, objectType: string, attributes: string): Promise<string> { return getObject(ctx as never, objectType, attributes); }

  /** CC-R2. The recorded outcome of one operation, for its own scope or for Management, Auditor and Reconciler. */
  @Transaction(false)
  @Returns('string')
  public async GetOperation(ctx: Context, operationId: string): Promise<string> { return getOperation(ctx as never, operationId); }

  /** CC-R4 (F-02). Raw key history of one readable object, from the peer's history database: versions oldest first, pageSize 1-100, bookmark "" then as returned. */
  @Transaction(false) @Returns('string')
  public async GetHistory(ctx: Context, objectType: string, attributes: string, pageSize: string, bookmark: string): Promise<string> { return getHistory(ctx as never, objectType, attributes, pageSize, bookmark); }

  /** CC-R5 (F-02). Business operations about one ref: outcome "committed" (rec~) or "rejected" (rej~), filtered by the caller's scope. */
  @Transaction(false) @Returns('string')
  public async QueryRecords(ctx: Context, ref: string, outcome: string, pageSize: string, bookmark: string): Promise<string> { return queryRecords(ctx as never, ref, outcome, pageSize, bookmark); }
}
