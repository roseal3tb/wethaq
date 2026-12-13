/**
 * Depot management's approval rules for supply requests.
 *
 * Blocking rules must pass before management can approve.
 * Warning rules alert management without preventing approval.
 */

export const MAX_QTY_PER_REQUEST = { Critical: 20, Standard: 50 } as const;
export const REQUEST_INTERVAL_DAYS = 30;
export const MIN_REASON_LENGTH = 15;

/** The approved reasons for a request (proposed; to be confirmed by the supervisor). */
export const REASON_CODES = {
  DAMAGED: 'Replacing a damaged part',
  SCHEDULED_MAINTENANCE: 'Scheduled maintenance',
  PERIODIC_INSPECTION: 'Periodic inspection',
  OPERATIONAL_NEED: 'Operational need'
} as const;
export type ReasonCode = keyof typeof REASON_CODES;

/**
 * The code is stored at the start of the reason text ("DAMAGED: details"), so the fingerprint (SHA-256)
 * kept on the ledger covers the code and the details together, without changing the chaincode.
 */
export const formatReason = (code: ReasonCode, details: string) => `${code}: ${details.trim()}`;

export function parseReason(text: string): { code: ReasonCode | null; details: string } {
  const match = /^([A-Z_]+):\s*([\s\S]*)$/.exec(text.trim());
  if (!match || !(match[1] in REASON_CODES)) return { code: null, details: text.trim() };
  return { code: match[1] as ReasonCode, details: match[2].trim() };
}

export interface PolicyRequest {
  id: string;
  partId: string;
  quantity: number;
  location: string;
  reason: string;
  requestedAt: string;
  status: string;
}

export interface PolicyRule {
  key: 'quantityLimit' | 'requestInterval' | 'validReason' | 'itemEligible';
  label: string;
  passed: boolean;
  detail: string;
  severity: 'blocking' | 'warning';
}

/**
 * maxQuantity: the most this unit may request of this part, from the unit_authorizations table.
 * null means the part is not authorized for this unit at all.
 */
export function checkRequestPolicy(
  request: PolicyRequest,
  criticality: 'Critical' | 'Standard',
  others: PolicyRequest[],
  qty = request.quantity,
  maxQuantity: number | null
): { passed: boolean; rules: PolicyRule[] } {

  const limit = MAX_QTY_PER_REQUEST[criticality];
  const quantityOk = Number.isInteger(qty) && qty > 0 && qty <= limit;

  const requestedAt = new Date(request.requestedAt).getTime();

  const earlier = others
    .filter(o =>
      o.id !== request.id &&
      o.partId === request.partId &&
      o.location === request.location &&
      o.status !== 'Rejected'
    )
    .filter(o => new Date(o.requestedAt).getTime() < requestedAt)
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];

  const daysSince = earlier
    ? (requestedAt - new Date(earlier.requestedAt).getTime()) / 86_400_000
    : Infinity;

  const intervalOk = daysSince >= REQUEST_INTERVAL_DAYS;

  const reason = parseReason(request.reason);
  const reasonOk = reason.code !== null && reason.details.length >= MIN_REASON_LENGTH;

  // The part must be authorized for this unit, and the quantity within the unit's allowance.
  const itemOk = maxQuantity !== null && qty <= maxQuantity;

  const rules: PolicyRule[] = [
    {
      key: 'quantityLimit',
      label: 'Within the quantity allowed per request',
      passed: quantityOk,
      severity: 'blocking',
      detail: `${criticality} parts: at most ${limit} per request; this approval is for ${qty}`
    },
    {
      key: 'requestInterval',
      label: `No request for the same part in the last ${REQUEST_INTERVAL_DAYS} days`,
      passed: intervalOk,
      severity: 'warning',
      detail: earlier
        ? `Previous request ${earlier.id} was ${Math.floor(daysSince)} day(s) earlier (${earlier.status})`
        : 'No earlier request for this part from this unit'
    },
    {
      key: 'validReason',
      label: 'An approved reason, with details',
      passed: reasonOk,
      severity: 'blocking',
      detail: reason.code === null
        ? 'The reason is not one of the approved reasons'
        : reasonOk
          ? REASON_CODES[reason.code]
          : `The details must be at least ${MIN_REASON_LENGTH} characters`
    },
    {
      key: 'itemEligible',
      label: 'Part authorized for this unit',
      passed: itemOk,
      severity: 'blocking',
      detail: maxQuantity === null
        ? 'This unit is not authorized to request this part'
        : `This unit may request at most ${maxQuantity}; this approval is for ${qty}`
    }
  ];

  return {
    passed: rules
      .filter(r => r.severity === 'blocking')
      .every(r => r.passed),
    rules
  };
}
