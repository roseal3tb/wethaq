/**
 * Caller identity for GP2 functions (Chaincode Design V1.2 §2.2, Architecture V1.3 §6.2, DESIGN_BASELINE D3).
 * What the certificate proves: the organization (MSP), the role (wq.role) and the scope (wq.unit, wq.supplier or
 * wq.carrier). It does not prove which employee acted: the gateway passes actorId and is trusted for that.
 */
import type { SupplyCtx } from './ctx';
import { WqError } from './errors';

export type Msp = 'Org1MSP' | 'Org2MSP' | 'Org3MSP' | 'Org4MSP';
export type Role = 'management' | 'warehouse' | 'procurement' | 'reconciler' | 'auditor' | 'requester' | 'receiver' | 'supplier' | 'delivery';

export interface Scope { msp: Msp; role: Role; unit?: string; supplier?: string; carrier?: string }

/** Which roles each organization may hold, and the scope attribute each role must carry. */
const ROLES: Record<Msp, Partial<Record<Role, 'wq.unit' | 'wq.supplier' | 'wq.carrier' | null>>> = {
  Org1MSP: { management: null, warehouse: null, procurement: null, reconciler: null, auditor: null },
  Org2MSP: { requester: 'wq.unit', receiver: 'wq.unit' },
  Org3MSP: { supplier: 'wq.supplier' },
  Org4MSP: { delivery: 'wq.carrier' }
};
const SCOPE_VALUE = /^[A-Za-z0-9-]{1,64}$/;

/** Reads and checks the caller's MSP, role and scope. An identity outside the table cannot call GP2 functions. */
export function callerScope(ctx: SupplyCtx): Scope {
  const msp = ctx.clientIdentity.getMSPID() as Msp;
  const allowed = ROLES[msp];
  if (!Object.prototype.hasOwnProperty.call(ROLES, msp)) throw new WqError('UNAUTHORIZED_IDENTITY', `organization ${msp} has no GP2 role`);
  const role = ctx.clientIdentity.getAttributeValue('wq.role') as Role | null;
  if (!role || !Object.prototype.hasOwnProperty.call(allowed, role)) throw new WqError('UNAUTHORIZED_IDENTITY', `role ${role ?? '(none)'} is not a role of ${msp}`);
  const attr = allowed[role];
  const scope: Scope = { msp, role };
  if (attr) {
    const value = ctx.clientIdentity.getAttributeValue(attr);
    if (!value || !SCOPE_VALUE.test(value)) throw new WqError('UNAUTHORIZED_IDENTITY', `role ${role} needs ${attr} in its certificate`);
    if (attr === 'wq.unit') scope.unit = value; else if (attr === 'wq.supplier') scope.supplier = value; else scope.carrier = value;
  }
  return scope;
}

export interface Grant { msp: Msp; roles: Role[] }

/** Throws UNAUTHORIZED_IDENTITY unless the scope's MSP and role are in the function's grants. */
export function authorize(scope: Scope, grants: Grant[], fn: string): void {
  if (!grants.some(g => g.msp === scope.msp && g.roles.includes(scope.role))) {
    throw new WqError('UNAUTHORIZED_IDENTITY', `${scope.msp}/${scope.role} may not call ${fn}`);
  }
}

export const sameScope = (a: Scope, b: Scope) =>
  a.msp === b.msp && a.role === b.role && a.unit === b.unit && a.supplier === b.supplier && a.carrier === b.carrier;
