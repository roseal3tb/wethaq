/**
 * WethaqSupply (GP2): the supply-loop contract, deployed in the same chaincode package as GP1's WethaqShipment
 * (Implementation Plan P0-10). GP1 functions keep their names; GP2 functions are called as WethaqSupply:<name>.
 * Phase 00B holds the foundations: the prelude (operation.ts), CC-04 VoidOperation and CC-R2 GetOperation.
 * The other write functions (CC-01..03, CC-05..25) and reads (CC-R1, R3..R5) come in Phases 01-04.
 */
import { Context, Contract, Info, Returns, Transaction } from 'fabric-contract-api';
import { canReadOperation } from './access';
import { sha256, stableStringify } from './canonical';
import { WqError } from './errors';
import { callerScope, type Scope } from './identity';
import { opKey, runWrite, type OperationRecord, type WriteSpec } from './operation';
import { TxState } from './txstate';

const MSPS = ['Org1MSP', 'Org2MSP', 'Org3MSP', 'Org4MSP'] as const;
const ROLES = ['management', 'warehouse', 'procurement', 'reconciler', 'auditor', 'requester', 'receiver', 'supplier', 'delivery'] as const;
const OPERATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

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

@Info({ title: 'WethaqSupply', description: 'Wethaq GP2 supply loop: requests, stock, procurement, delivery and receipt' })
export class SupplyContract extends Contract {
  constructor() { super('WethaqSupply'); }

  /** CC-04. envelope = {operationId, actorId, targetOperationId, targetOpType, targetScope, targetPayloadHash, reasonHash}. */
  @Transaction()
  @Returns('string')
  public async VoidOperation(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx, VOID_OPERATION, envelope); }

  /** CC-R2. The recorded outcome of one operation, for its own scope or for Management, Auditor and Reconciler. */
  @Transaction(false)
  @Returns('string')
  public async GetOperation(ctx: Context, operationId: string): Promise<string> {
    if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId)) throw new WqError('INVALID_INPUT', 'operationId must be an identifier');
    const caller = callerScope(ctx);
    const tx = new TxState(ctx.stub);
    const op = await tx.get<OperationRecord>(opKey(tx, operationId));
    if (!op || !canReadOperation(caller, op)) throw new WqError('NOT_FOUND_OR_OUT_OF_SCOPE');
    return stableStringify({ operationId, ...op });
  }
}
