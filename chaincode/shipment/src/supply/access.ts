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

/** Object types GetObject (CC-R1) serves (Phases 01-02). */
export const READABLE_TYPES = ['req', 'stock', 'policy', 'quota', 'pn', 'shp', 'po', 'pol', 'rcv', 'dsc'];
const ORG1_READERS = ['management', 'warehouse', 'procurement', 'auditor', 'reconciler'];

/**
 * Visibility (Baseline V1.3 §5.2): Operations roles read every Phase 01 object; a unit's Requester and Receiver read
 * their own unit's requests, policies, quota and stock at their own location. Purchase needs are Operations only.
 */
export function canReadObject(caller: Scope, type: string, attrs: string[], value: Record<string, unknown>): boolean {
  if (caller.msp === 'Org1MSP') return ORG1_READERS.includes(caller.role);
  // A supplier reads its own purchase orders and the inbound shipments it sent; nothing of other suppliers (SEC-4).
  if (caller.msp === 'Org3MSP') {
    if (!caller.supplier) return false;
    if (type === 'po') return value.supplierId === caller.supplier;
    if (type === 'shp') return value.direction === 'inbound' && value.from === caller.supplier;
    return false;
  }
  if (caller.msp !== 'Org2MSP' || !caller.unit) return false;
  if (type === 'req') return value.unitId === caller.unit;
  if (type === 'policy' || type === 'quota') return attrs[0] === caller.unit;
  if (type === 'stock') return attrs[1] === caller.unit;
  if (type === 'shp') return value.direction === 'outbound' && value.to === caller.unit;   // a unit sees the shipments sent to it
  return false;
}
