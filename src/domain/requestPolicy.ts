
/**
 * Depot management's approval rules for supply requests.
 *
 * Blocking rules must pass before management can approve.
 * Warning rules alert management without preventing approval.
 */

export const MAX_QTY_PER_REQUEST = { Critical: 20, Standard: 50 } as const;
export const REQUEST_INTERVAL_DAYS = 30;
export const MIN_REASON_LENGTH = 15;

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
  key: 'quantityLimit' | 'requestInterval' | 'validReason';
  label: string;
  passed: boolean;
  detail: string;
  severity: 'blocking' | 'warning';
}

export function checkRequestPolicy(
  request: PolicyRequest,
  criticality: 'Critical' | 'Standard',
  others: PolicyRequest[],
  qty = request.quantity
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

  const reasonOk = request.reason.trim().length >= MIN_REASON_LENGTH;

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
      label: 'A valid written reason',
      passed: reasonOk,
      severity: 'blocking',
      detail: reasonOk
        ? 'Reason given'
        : `The reason must be at least ${MIN_REASON_LENGTH} characters`
    }
  ];

  return {
    passed: rules
      .filter(r => r.severity === 'blocking')
      .every(r => r.passed),
    rules
  };
}
