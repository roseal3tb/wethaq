/**
 * Depot management's approval rules for supply requests.
 *
 * The supervisor's question was: "how does management decide whether to approve a request?" These are the
 * explicit business rules. They are checked by the API (wethaq-api/src/services/requests.ts) before an approval is
 * sent to the ledger, and shown to the Approver as a checklist on the Supply Requests page. A request that fails
 * any rule can only be rejected.
 *
 * The limits are plain constants so they are easy to find and change.
 */

/** The most one request may ask for, by part criticality. */
export const MAX_QTY_PER_REQUEST = { Critical: 20, Standard: 50 } as const;
/** A unit may not request the same part again within this many days (unless the earlier request was rejected). */
export const REQUEST_INTERVAL_DAYS = 7;
/** The written reason must be at least this long. */
export const MIN_REASON_LENGTH = 15;

export interface PolicyRequest { id: string; partId: string; quantity: number; location: string; reason: string; requestedAt: string; status: string; }
export interface PolicyRule { key: 'quantityLimit' | 'requestInterval' | 'validReason'; label: string; passed: boolean; detail: string; }

/**
 * Checks one request against the rules.
 * - criticality: the requested part's criticality
 * - others: the unit's other requests (any status); only those for the same part and location count
 * - qty: the quantity management wants to approve (defaults to the requested quantity)
 */
export function checkRequestPolicy(request: PolicyRequest, criticality: 'Critical' | 'Standard', others: PolicyRequest[], qty = request.quantity): { passed: boolean; rules: PolicyRule[] } {
  const limit = MAX_QTY_PER_REQUEST[criticality];
  const quantityOk = Number.isInteger(qty) && qty > 0 && qty <= limit;

  // The latest earlier request for the same part from the same unit that was not rejected.
  const requestedAt = new Date(request.requestedAt).getTime();
  const earlier = others
    .filter(o => o.id !== request.id && o.partId === request.partId && o.location === request.location && o.status !== 'Rejected')
    .filter(o => new Date(o.requestedAt).getTime() < requestedAt)
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];
  const daysSince = earlier ? (requestedAt - new Date(earlier.requestedAt).getTime()) / 86_400_000 : Infinity;
  const intervalOk = daysSince >= REQUEST_INTERVAL_DAYS;

  const reasonOk = request.reason.trim().length >= MIN_REASON_LENGTH;

  const rules: PolicyRule[] = [
    { key: 'quantityLimit', label: 'Within the quantity allowed per request', passed: quantityOk, detail: `${criticality} parts: at most ${limit} per request; this approval is for ${qty}` },
    { key: 'requestInterval', label: `No request for the same part in the last ${REQUEST_INTERVAL_DAYS} days`, passed: intervalOk, detail: earlier ? `Previous request ${earlier.id} was ${Math.floor(daysSince)} day(s) earlier (${earlier.status})` : 'No earlier request for this part from this unit' },
    { key: 'validReason', label: 'A valid written reason', passed: reasonOk, detail: reasonOk ? 'Reason given' : `The reason must be at least ${MIN_REASON_LENGTH} characters` }
  ];
  return { passed: rules.every(r => r.passed), rules };
}
