/** WethaqSupply read functions (CC-R1..R5), without Fabric decorators. Phase 00B: CC-R2 GetOperation. Phase 01: CC-R1 GetObject. */
import { canReadObject, canReadOperation, READABLE_TYPES, redactFor } from './access';
import { stableStringify } from './canonical';
import type { SupplyCtx } from './ctx';
import { WqError } from './errors';
import { callerScope } from './identity';
import { opKey, type OperationRecord } from './operation';
import { TxState } from './txstate';

const OPERATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** CC-R2. The recorded outcome of one operation, for its own scope or for Management, Auditor and Reconciler. */
export async function getOperation(ctx: SupplyCtx, operationId: string): Promise<string> {
  if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId)) throw new WqError('INVALID_INPUT', 'operationId must be an identifier');
  const caller = callerScope(ctx);
  const tx = new TxState(ctx.stub);
  const op = await tx.get<OperationRecord>(opKey(tx, operationId));
  if (!op || !canReadOperation(caller, op)) throw new WqError('NOT_FOUND_OR_OUT_OF_SCOPE');
  return stableStringify({ operationId, ...op });
}

/**
 * CC-R1. One object by type and key attributes (a JSON array of identifiers), e.g. GetObject("req", '["REQ-1"]').
 * A missing object and one the caller may not read give the same NOT_FOUND_OR_OUT_OF_SCOPE.
 */
export async function getObject(ctx: SupplyCtx, objectType: string, attributes: string): Promise<string> {
  if (!READABLE_TYPES.includes(objectType)) throw new WqError('INVALID_INPUT', `objectType must be one of ${READABLE_TYPES.join(', ')}`);
  let attrs: unknown;
  try { attrs = JSON.parse(attributes); } catch { throw new WqError('INVALID_INPUT', 'attributes must be a JSON array'); }
  if (!Array.isArray(attrs) || attrs.length < 1 || attrs.length > 4 || !attrs.every(a => typeof a === 'string' && OPERATION_ID.test(a))) throw new WqError('INVALID_INPUT', 'attributes must be 1-4 identifiers');
  const caller = callerScope(ctx);
  const tx = new TxState(ctx.stub);
  const value = await tx.get<Record<string, unknown>>(tx.key(objectType, attrs as string[]));
  if (!value) throw new WqError('NOT_FOUND_OR_OUT_OF_SCOPE');
  let allowed = canReadObject(caller, objectType, attrs as string[], value);
  if (!allowed && objectType === 'rcv' && caller.msp === 'Org2MSP' && caller.unit) {          // a unit reads the receipts of shipments sent to it
    const shp = await tx.get<Record<string, unknown>>(tx.key('shp', [String(value.shipmentId)]));
    allowed = !!shp && shp.direction === 'outbound' && shp.to === caller.unit;
  }
  if (!allowed) throw new WqError('NOT_FOUND_OR_OUT_OF_SCOPE');
  return stableStringify({ objectType, attributes: attrs, value: redactFor(caller, objectType, value) });
}

export const READ_FUNCTIONS: Record<string, (ctx: SupplyCtx, ...args: string[]) => Promise<string>> = { GetOperation: getOperation, GetObject: getObject };
