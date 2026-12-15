/**
 * WethaqSupply (GP2): the supply-loop contract, deployed in the same chaincode package as GP1's WethaqShipment
 * (Implementation Plan P0-10). GP1 functions keep their names; GP2 functions are called as WethaqSupply:<name>.
 * The logic lives in functions.ts and reads.ts (no Fabric imports); this class only exposes it to Fabric.
 * Phase 00B holds the foundations: the prelude (operation.ts), CC-04 VoidOperation and CC-R2 GetOperation.
 * The other write functions (CC-01..03, CC-05..25) and reads (CC-R1, R3..R5) come in Phases 01-04.
 */
import { Context, Contract, Info, Returns, Transaction } from 'fabric-contract-api';
import { VOID_OPERATION } from './functions';
import { runWrite } from './operation';
import { getOperation } from './reads';

export { VOID_OPERATION, type VoidInput } from './functions';

@Info({ title: 'WethaqSupply', description: 'Wethaq GP2 supply loop: requests, stock, procurement, delivery and receipt' })
export class SupplyContract extends Contract {
  constructor() { super('WethaqSupply'); }

  /** CC-04. envelope = {operationId, actorId, targetOperationId, targetOpType, targetScope, targetPayloadHash, reasonHash}. */
  @Transaction()
  @Returns('string')
  public async VoidOperation(ctx: Context, envelope: string): Promise<string> { return runWrite(ctx as never, VOID_OPERATION, envelope); }

  /** CC-R2. The recorded outcome of one operation, for its own scope or for Management, Auditor and Reconciler. */
  @Transaction(false)
  @Returns('string')
  public async GetOperation(ctx: Context, operationId: string): Promise<string> { return getOperation(ctx as never, operationId); }
}
