/**
 * CC-24 ResolveDiscrepancy for the outbound direction (Phase 04; Chaincode Design V1.2 CC-24, FDP-06 §6, FDP-07):
 * a discrepancy raised by a unit's receipt (CC-23) on a request.
 *   Found:   disputed -> received; the unit's stock gets the units (out of quarantine for Damaged); serial Received.
 *   Reissue: disputed -> unallocated; the request waits again with its original approval seq; the warehouse's
 *            shortfall grows; FIFO in the same transaction; what is still unallocated of q becomes a new purchase
 *            need (source shortfall, needId fixed by the API), as CC-06 does (FDP-07).
 *   Settle:  disputed -> settled; the quota is not released.
 * Missing serials become Lost (they stay on the shipment); quarantined (damaged) ones leave with a disposition and
 * become WrittenOff at the unit. Checks common to both directions are made by the caller (phase03.ts).
 */
import { WqError } from './errors';
import { allocateFifo } from './fifo';
import { deriveRequestStatus, dispatchedFor, emptyStock, keys, withActor, type DiscrepancyRecord, type NeedOriginRecord, type NeedRecord, type RequestRecord, type SerialRecord, type StockRecord, SYSTEM_ACTOR } from './model';
import type { Decision } from './operation';
import type { TxState } from './txstate';

export interface OutboundResolution { resolution: string; qty: number; sids?: string[]; needId?: string; actorId: string; operationId: string; txId: string }

export async function resolveOutbound(tx: TxState, d: DiscrepancyRecord, i: OutboundResolution): Promise<Decision | { done: Record<string, unknown> }> {
  if (!['Found', 'Reissue', 'Settle'].includes(i.resolution)) return { reject: 'ResolutionNotAllowed', detail: { direction: d.direction } };
  const rk = keys.req(tx, d.requestId!);
  const req = (await tx.get<RequestRecord>(rk))!;
  if (!req.qty || req.approvedQty === undefined || req.qty.disputed < i.qty) throw new WqError('INVARIANT_VIOLATION', `request ${d.requestId} disputed ${req.qty?.disputed} < ${i.qty}`);
  if (dispatchedFor(req, i.actorId)) return { reject: 'SOD_VIOLATION' };           // WA-10: who dispatched any part of this request
  req.managedBy = withActor(req.managedBy, i.actorId);
  const quarantined = d.type === 'Damaged';
  const uk = keys.stock(tx, d.partId, d.loc);                                   // the unit's stock (d.loc = the unit)
  const unitStock = (await tx.get<StockRecord>(uk)) ?? emptyStock();
  if (quarantined && unitStock.quarantined < i.qty) throw new WqError('INVARIANT_VIOLATION', `unit stock ${d.partId}/${d.loc} quarantined ${unitStock.quarantined} < ${i.qty}`);
  if (i.resolution === 'Reissue' && !i.needId) throw new WqError('INVALID_INPUT', 'needId is required for Reissue (a new purchase need may be raised)');
  if (i.needId && await tx.get(keys.pn(tx, i.needId))) throw new WqError('INVALID_INPUT', `purchase need ${i.needId} already exists`);

  req.qty.disputed -= i.qty;
  if (quarantined) unitStock.quarantined -= i.qty;
  let serial: SerialRecord;
  let fifo = { allocations: [] as { requestId: string; qty: number }[], allocationPending: false };
  let needId: string | undefined;
  if (i.resolution === 'Found') {
    req.qty.received += i.qty;
    unitStock.onHand += i.qty;
    serial = { custodyType: 'location', custodyRef: d.loc, status: 'Received' };
  } else if (i.resolution === 'Settle') {
    req.qty.settled += i.qty;                                                    // the quota is not released (CT-24-2)
    serial = quarantined ? { custodyType: 'location', custodyRef: d.loc, status: 'WrittenOff' } : { custodyType: 'shipment', custodyRef: d.shipmentId, status: 'Lost' };
  } else {
    const before = req.qty.unallocated;
    req.qty.unallocated += i.qty;
    const wk = keys.wait(tx, req.partId, req.warehouseId, req.approvalSeq!, req.requestId);   // original place in FIFO (CT-24-1)
    tx.put(wk, {});
    const sk = keys.stock(tx, req.partId, req.warehouseId);
    const wh = (await tx.get<StockRecord>(sk)) ?? emptyStock();
    wh.shortfall += i.qty;
    tx.put(sk, wh);
    req.status = deriveRequestStatus(req.qty, req.approvedQty);
    tx.put(rk, req);
    fifo = await allocateFifo(tx, req.partId, req.warehouseId);
    const after = (await tx.get<RequestRecord>(rk))!;
    Object.assign(req, after);
    const left = Math.min(i.qty, Math.max(0, req.qty.unallocated - before));
    if (left > 0) {                                                              // FDP-07: no stock -> a purchase need (CT-24-7)
      needId = i.needId!;
      tx.put(keys.pn(tx, needId), {
        needId, partId: req.partId, loc: req.warehouseId, qty: left, unordered: left, onOrder: 0, delivered: 0, closed: 0,
        source: 'shortfall', requestId: req.requestId, status: 'Raised',
        raisedBy: SYSTEM_ACTOR, triggeredBy: i.actorId, sourceOperationId: i.operationId                     // DBC-33
      } satisfies NeedRecord);
      tx.put(keys.pnorig(tx, i.operationId), { needId, requestId: req.requestId, fn: 'ResolveDiscrepancy', txId: i.txId } satisfies NeedOriginRecord);
      req.shortfallNeedIds = [...(req.shortfallNeedIds ?? []), needId];
    }
    serial = quarantined ? { custodyType: 'location', custodyRef: d.loc, status: 'WrittenOff' } : { custodyType: 'shipment', custodyRef: d.shipmentId, status: 'Lost' };
  }
  req.status = deriveRequestStatus(req.qty, req.approvedQty);
  tx.put(rk, req);
  tx.put(uk, unitStock);
  for (const sid of i.sids ?? []) tx.put(keys.ser(tx, d.partId, sid), serial);
  return { done: { requestId: req.requestId, requestStatus: req.status, quantities: req.qty, needId, ...fifo, pending: fifo.allocationPending } };
}
