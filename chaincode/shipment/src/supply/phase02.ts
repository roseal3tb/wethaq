/**
 * Phase 02 write functions: Inventory & Fulfilment (Chaincode Design V1.2 §4 CC-11, CC-12; Implementation Plan
 * P2-02, P2-03). Same prelude as Phase 01 (operation.ts): input is thrown, a business rule is a recorded rejection
 * that writes only op~ and rej~, and every check is made before an operational key is staged.
 */
import { sha256 } from './canonical';
import { WqError } from './errors';
import { allocateFifo } from './fifo';
import { decidedForManagement, deriveRequestStatus, emptyStock, keys, openQty, withActor, type RequestRecord, type SerialRecord, type ShipmentRecord, type StockRecord } from './model';
import type { WriteSpec } from './operation';

const ORG1 = 'Org1MSP' as const;
const MAX_QTY = 1_000_000;
const OUT_OF_SCOPE = { reject: 'NOT_FOUND_OR_OUT_OF_SCOPE' } as const;

// ---------------------------------------------------------------------------------------------------------------
// CC-11 DispatchShipment

export interface DispatchInput { operationId: string; actorId: string; shipmentId: string; requestId: string; qty: number; sids?: string[]; serialListHash?: string; carrierId?: string }

/** The hash of a sid list as the API computes it (sorted, newline-separated), so the list itself can stay off-chain. */
/**
 * What can leave now: the reserved quantity less the part of a pending cancellation that DecideCancellation would
 * take from reserved. It takes from unallocated first (CC-10), so only the excess over unallocated is held back.
 */
export const dispatchableQty = (q: { reserved: number; unallocated: number }, pendingCancel: number) =>
  Math.max(0, q.reserved - Math.max(0, pendingCancel - q.unallocated));

export const sidListHash = (sids: string[]) => sha256([...sids].sort().join('\n'));

export const DISPATCH_SHIPMENT: WriteSpec<DispatchInput> = {
  fn: 'DispatchShipment', event: 'ShipmentDispatched',
  grants: [{ msp: ORG1, roles: ['warehouse'] }],
  schema: {
    shipmentId: { type: 'id' }, requestId: { type: 'id' }, qty: { type: 'int', min: 1, max: MAX_QTY },
    sids: { type: 'list', of: { type: 'hash' }, maxItems: 5000, unique: true, optional: true },
    serialListHash: { type: 'hash', optional: true }, carrierId: { type: 'id', optional: true }
  },
  ref: i => i.shipmentId,
  async execute(tx, i, op) {
    // §2.11 checks (1)-(3) are input: the list has no duplicates (schema), matches the quantity and its hash.
    if (i.sids && i.sids.length !== i.qty) throw new WqError('INVALID_INPUT', `sids must list exactly qty (${i.qty}) serials`);
    if (i.sids && i.serialListHash !== sidListHash(i.sids)) throw new WqError('INVALID_INPUT', 'serialListHash does not match sids');
    if (!i.sids && i.serialListHash) throw new WqError('INVALID_INPUT', 'serialListHash without sids');

    const reqKey = keys.req(tx, i.requestId);
    const req = await tx.get<RequestRecord>(reqKey);
    if (!req) return OUT_OF_SCOPE;
    if (!req.qty || req.approvedQty === undefined || openQty(req.qty) === 0) return { reject: 'InvalidState', detail: { status: req.status } };
    const shpKey = keys.shp(tx, i.shipmentId);
    if (await tx.get(shpKey)) return { reject: 'ShipmentExists' };
    // Baseline 5.1 (WA-01): an account that decided on this request for Management does not carry it out after a role change.
    if (decidedForManagement(req, i.actorId)) return { reject: 'SOD_VIOLATION' };
    // FR-RQ-06, CC-09: the quantity a unit asked to cancel cannot leave while Management decides.
    const pendingCancel = req.pendingAction === 'CancellationRequested' ? req.cancelRequest?.qty ?? 0 : 0;
    const dispatchable = dispatchableQty(req.qty, pendingCancel);
    if (i.qty > dispatchable) return { reject: 'QtyExceedsReserved', detail: { dispatchable, reserved: req.qty.reserved, pendingCancelQty: pendingCancel } };
    const loc = req.warehouseId;
    const stockKey = keys.stock(tx, req.partId, loc);
    const stock = (await tx.get<StockRecord>(stockKey)) ?? emptyStock();
    // BR-11: a serialized stock leaves only with its serials (the stock was opened with serials, CC-03).
    if (stock.serialized && !i.sids) return { reject: 'SerialsRequired', detail: { partId: req.partId } };
    // §2.11 check (4), INV-9b: every serial is In Stock at this warehouse (a business rule: recorded).
    const serials: { key: string; rec: SerialRecord }[] = [];
    for (const sid of i.sids ?? []) {
      const key = keys.ser(tx, req.partId, sid);
      const rec = await tx.get<SerialRecord>(key);
      if (!rec || rec.custodyType !== 'location' || rec.custodyRef !== loc || rec.status !== 'In Stock') return { reject: 'SerialNotInStock', detail: { sid } };
      serials.push({ key, rec });
    }
    if (stock.reserved < i.qty || stock.onHand < i.qty) throw new WqError('INVARIANT_VIOLATION', `stock ${req.partId}/${loc} cannot cover reserved ${i.qty}`);

    // writes
    stock.onHand -= i.qty; stock.reserved -= i.qty;
    tx.put(stockKey, stock);
    req.qty.reserved -= i.qty; req.qty.inTransit += i.qty;
    req.status = deriveRequestStatus(req.qty, req.approvedQty);
    req.dispatchedBy = withActor(req.dispatchedBy, i.actorId);
    tx.put(reqKey, req);
    const shipment: ShipmentRecord = {
      shipmentId: i.shipmentId, direction: 'outbound', requestId: req.requestId, partId: req.partId, from: loc, to: req.unitId,
      shipped: i.qty, accepted: 0, rejected: 0, shortDeclared: 0, awaiting: i.qty,
      status: i.carrierId ? 'Assigned' : 'Created', carrierId: i.carrierId, serialized: !!i.sids, serialListHash: i.serialListHash,
      deliveryConfirmedByCarrier: false, dispatchedBy: i.actorId, dispatchedAt: new Date(op.txTimeMs).toISOString()
    };
    tx.put(shpKey, shipment);
    for (const s of serials) tx.put(s.key, { custodyType: 'shipment', custodyRef: i.shipmentId, status: 'In Transit' } satisfies SerialRecord);
    return { result: { shipmentId: i.shipmentId, requestId: req.requestId, qty: i.qty, status: shipment.status, requestStatus: req.status, reserved: req.qty.reserved, inTransit: req.qty.inTransit } };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// CC-12 ContinueAllocation

export interface ContinueAllocationInput { operationId: string; actorId: string; partId: string; locationId: string }

export const CONTINUE_ALLOCATION: WriteSpec<ContinueAllocationInput> = {
  fn: 'ContinueAllocation', event: 'AllocationContinued',
  grants: [{ msp: ORG1, roles: ['warehouse'] }],
  schema: { partId: { type: 'id' }, locationId: { type: 'id' } },
  ref: i => `${i.partId}/${i.locationId}`,
  async execute(tx, i) {
    const stock = await tx.get<StockRecord>(keys.stock(tx, i.partId, i.locationId));
    const available = stock ? stock.onHand - stock.reserved : 0;
    if (available <= 0) return { reject: 'NothingToAllocate', detail: { available: Math.max(0, available) } };
    const fifo = await allocateFifo(tx, i.partId, i.locationId);
    if (fifo.allocations.length === 0) return { reject: 'NothingToAllocate', detail: { available, waiting: 0 } };
    return { result: { partId: i.partId, locationId: i.locationId, ...fifo, pending: fifo.allocationPending } };
  }
};

export const PHASE02_FUNCTIONS = { DispatchShipment: DISPATCH_SHIPMENT, ContinueAllocation: CONTINUE_ALLOCATION };
