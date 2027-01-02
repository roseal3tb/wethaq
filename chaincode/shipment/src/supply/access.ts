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
const ORG1_READERS = ['management', 'auditor', 'reconciler'];

/**
 * Visibility (Baseline V1.3 §5.2): Management and Auditor read every object, Warehouse and Procurement their rows; a unit's Requester and Receiver read
 * their own unit's requests, policies, quota and stock at their own location. Purchase needs are Operations only.
 */
export function canReadObject(caller: Scope, type: string, attrs: string[], value: Record<string, unknown>): boolean {
  if (caller.msp === 'Org1MSP') {
    // WA-08: Warehouse reads a request once Management approved a quantity; Procurement reads a request only when a purchase
    // need came from it, and of shipments and discrepancies only the supplier's side (rcv: through its shipment, reads.ts).
    if (caller.role === 'warehouse') return type !== 'req' || value.approvedQty !== undefined;
    if (caller.role === 'procurement') {
      if (type === 'req') return Array.isArray(value.shortfallNeedIds) && value.shortfallNeedIds.length > 0;
      if (type === 'shp' || type === 'dsc') return value.direction === 'inbound';
      return type !== 'rcv';
    }
    return ORG1_READERS.includes(caller.role);
  }
  // A supplier reads its own purchase orders and the inbound shipments it sent; nothing of other suppliers (SEC-4).
  if (caller.msp === 'Org3MSP') {
    if (!caller.supplier) return false;
    if (type === 'po') return value.supplierId === caller.supplier;
    if (type === 'shp') return value.direction === 'inbound' && value.from === caller.supplier;
    return false;
  }
  // A carrier reads only the outbound shipments assigned to it (Phase 04, D-01/D-02), without serials (redactFor).
  if (caller.msp === 'Org4MSP') return type === 'shp' && !!caller.carrier && value.direction === 'outbound' && value.carrierId === caller.carrier;
  if (caller.msp !== 'Org2MSP' || !caller.unit) return false;
  if (type === 'req') return value.unitId === caller.unit;
  if (type === 'policy' || type === 'quota') return attrs[0] === caller.unit;
  if (type === 'stock') return attrs[1] === caller.unit;
  if (type === 'shp') return value.direction === 'outbound' && value.to === caller.unit;   // a unit sees the shipments sent to it
  if (type === 'dsc') return value.direction === 'outbound' && value.loc === caller.unit;   // the discrepancies its receipts raised
  return false;                                                                            // rcv: checked against its shipment in reads.ts
}

/** What a caller may see of a readable object: Procurement sees no serials; a carrier sees no serial list, no other carrier's decline reasons and no receipt notes (Baseline §5.2). */
export function redactFor(caller: Scope, type: string, value: Record<string, unknown>): Record<string, unknown> {
  if (caller.msp === 'Org1MSP' && caller.role === 'procurement' && (type === 'shp' || type === 'dsc')) {
    const { serialListHash: _l, expectedSids: _e, presentedSids: _p, resolutions, ...rest } = value;
    return Array.isArray(resolutions) ? { ...rest, resolutions: (resolutions as Record<string, unknown>[]).map(({ sids: _s, ...x }) => x) } : rest;
  }
  if (caller.msp !== 'Org4MSP' || type !== 'shp') return value;
  const { serialListHash: _s, carrierDeclines: _d, carrierReleases: _r, ...rest } = value;
  return rest;
}
