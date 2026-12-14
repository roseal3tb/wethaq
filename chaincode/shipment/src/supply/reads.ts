/** WethaqSupply read functions (CC-R1..R5), without Fabric decorators. Phase 00B: CC-R2 GetOperation. */
import { canReadOperation } from './access';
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

export const READ_FUNCTIONS: Record<string, (ctx: SupplyCtx, ...args: string[]) => Promise<string>> = { GetOperation: getOperation };
