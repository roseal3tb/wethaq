/**
 * FIFO allocation (Chaincode Design V1.2 §5, FDP-12), shared by CC-03, CC-10 and later CC-12, CC-22 and CC-24.
 * Order = the committed approval sequence in wait~part~loc~seq~requestId, so Fabric's key order is the approval
 * order. Every read and write goes through TxState, so a request changed earlier in the same transaction is seen
 * with its new quantities (a cancelled request is never given stock again). The range read is what lets Fabric
 * detect a concurrent approval that adds a waiter (phantom read), which makes this transaction invalid.
 */
import { WqError } from './errors';
import { deriveRequestStatus, keys, emptyStock, type RequestRecord, type StockRecord } from './model';
import type { TxState } from './txstate';

export const DEFAULT_MAX_ALLOCATIONS_PER_TX = 25;

export async function maxAllocationsPerTx(tx: TxState): Promise<number> {
  const cfg = await tx.get<{ value: number }>(keys.cfg(tx, 'max_allocations_per_tx'));
  return cfg && Number.isSafeInteger(cfg.value) && cfg.value > 0 ? cfg.value : DEFAULT_MAX_ALLOCATIONS_PER_TX;
}

export interface Allocation { requestId: string; qty: number }
export interface AllocationResult { allocations: Allocation[]; allocationPending: boolean }

/** Gives available stock (onHand - reserved) of one part and location to its waiting requests, oldest approval first. */
export async function allocateFifo(tx: TxState, partId: string, loc: string): Promise<AllocationResult> {
  const stockKey = keys.stock(tx, partId, loc);
  const stock = (await tx.get<StockRecord>(stockKey)) ?? emptyStock();
  let available = stock.onHand - stock.reserved;
  const limit = await maxAllocationsPerTx(tx);
  const allocations: Allocation[] = [];
  const waiting = await tx.range<Record<string, never>>('wait', [partId, loc]);
  let i = 0;
  for (; i < waiting.length; i++) {
    if (available <= 0 || allocations.length >= limit) break;
    const requestId = waiting[i].key.split('\u0000').slice(-2, -1)[0];
    const reqKey = keys.req(tx, requestId);
    const req = await tx.get<RequestRecord>(reqKey);
    if (!req?.qty || req.approvedQty === undefined) throw new WqError('INVARIANT_VIOLATION', `wait key without an approved request ${requestId}`);
    if (req.qty.unallocated === 0) continue;
    const give = Math.min(req.qty.unallocated, available);
    req.qty.unallocated -= give; req.qty.reserved += give;
    stock.reserved += give; stock.shortfall -= give; available -= give;
    if (req.qty.unallocated === 0) tx.delete(waiting[i].key);
    req.status = deriveRequestStatus(req.qty, req.approvedQty);
    tx.put(reqKey, req);
    allocations.push({ requestId, qty: give });
  }
  if (allocations.length) tx.put(stockKey, stock);
  return { allocations, allocationPending: available > 0 && i < waiting.length };
}
