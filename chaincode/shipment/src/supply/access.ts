/**
 * canRead (Chaincode Design V1.2 CC-R1..R5, CR-08): every read function checks the caller against the visibility
 * matrix (Baseline V1.3 §5.2). A missing object and an object outside the caller's scope give the same answer,
 * NOT_FOUND_OR_OUT_OF_SCOPE, so a read cannot reveal that another unit's or supplier's object exists.
 * Object types other than operations are added with the functions that write them (Phases 01-04).
 * This protects calls through the chaincode only: a peer operator reads the ledger directly (CR-15).
 */
import { sameScope, type Scope } from './identity';
import type { OperationRecord } from './operation';

/** Org1 roles that may read any operation's outcome (CC-R2). */
const OPERATION_READERS = ['management', 'auditor', 'reconciler'];

export function canReadOperation(caller: Scope, op: OperationRecord): boolean {
  if (caller.msp === 'Org1MSP' && OPERATION_READERS.includes(caller.role)) return true;
  return sameScope(caller, op.scope);
}
