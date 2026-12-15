/**
 * WethaqSupply write functions as WriteSpecs, without Fabric decorators, so the API's local development ledger can
 * run exactly the same code (contract.ts wraps them for Fabric). Phase 00B: CC-04 VoidOperation.
 */
import { sha256 } from './canonical';
import { WqError } from './errors';
import type { Scope } from './identity';
import { PHASE01_FUNCTIONS } from './phase01';
import { PHASE02_FUNCTIONS } from './phase02';
import { PHASE03_FUNCTIONS } from './phase03';
import { PHASE04_FUNCTIONS } from './phase04';
import { opKey, type OperationRecord, type WriteSpec } from './operation';

export const MSPS = ['Org1MSP', 'Org2MSP', 'Org3MSP', 'Org4MSP'] as const;
export const ROLES = ['management', 'warehouse', 'procurement', 'reconciler', 'auditor', 'requester', 'receiver', 'supplier', 'delivery'] as const;

export interface VoidInput {
  operationId: string; actorId: string;
  targetOperationId: string; targetOpType: string; targetScope: Scope; targetPayloadHash: string; reasonHash: string;
}

/**
 * CC-04 VoidOperation. Closes an operation whose outcome is unknown (needs_reconciliation) so that it can never run.
 * The void and the original attempt both read and write op~targetOperationId, so Fabric's MVCC check lets exactly
 * one of them commit: an original that commits first makes the void invalid (or, on retry, OperationAlreadyResolved);
 * a void that commits first makes the original invalid (or, on retry, OPERATION_VOIDED). Never voids an operation
 * that has an outcome. Called by the Org1 Reconciler identity after a Management decision; Admin cannot call it.
 */
export const VOID_OPERATION: WriteSpec<VoidInput> = {
  fn: 'VoidOperation',
  event: 'OperationVoided',
  grants: [{ msp: 'Org1MSP', roles: ['reconciler'] }],
  schema: {
    targetOperationId: { type: 'id' },
    targetOpType: { type: 'id' },
    targetScope: { type: 'object', fields: {
      msp: { type: 'enum', values: MSPS }, role: { type: 'enum', values: ROLES },
      unit: { type: 'id', optional: true }, supplier: { type: 'id', optional: true }, carrier: { type: 'id', optional: true }
    } },
    targetPayloadHash: { type: 'hash' },
    reasonHash: { type: 'hash' }
  },
  ref: input => input.targetOperationId,
  async execute(tx, input, op) {
    if (input.targetOperationId === input.operationId) throw new WqError('INVALID_INPUT', 'an operation cannot void itself');
    const target = await tx.get<OperationRecord>(opKey(tx, input.targetOperationId));
    if (target) return { reject: 'OperationAlreadyResolved', detail: { outcome: target.outcome, txId: target.txId, rule: target.rule } };
    tx.put(opKey(tx, input.targetOperationId), {
      opType: input.targetOpType, scope: input.targetScope, payloadHash: input.targetPayloadHash, outcome: 'Voided',
      txId: op.txId, txTimestamp: new Date(op.txTimeMs).toISOString(), refHash: sha256(input.targetOperationId), voidedBy: input.operationId, reasonHash: input.reasonHash
    } satisfies OperationRecord);
    return { result: { targetOperationId: input.targetOperationId, outcome: 'Voided' } };
  }
};

/** Every write function by name, as the contract and the local ledger call them. */
export const WRITE_FUNCTIONS: Record<string, WriteSpec<never>> = {
  VoidOperation: VOID_OPERATION as WriteSpec<never>,
  ...(PHASE01_FUNCTIONS as unknown as Record<string, WriteSpec<never>>),
  ...(PHASE02_FUNCTIONS as unknown as Record<string, WriteSpec<never>>),
  ...(PHASE03_FUNCTIONS as unknown as Record<string, WriteSpec<never>>),
  ...(PHASE04_FUNCTIONS as unknown as Record<string, WriteSpec<never>>)
};
