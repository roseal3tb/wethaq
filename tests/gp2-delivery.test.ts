// Phase 04 portal helpers: when W-04 may (re)assign a carrier (CC-19) and what M-08 may settle (CC-25).
import { describe, expect, it } from 'vitest';
import { canAssign, canRelease, settleProblems } from '../src/gp2/delivery';

describe('canAssign (W-04, CC-19)', () => {
  it('allows Created, and Assigned before the carrier accepted', () => {
    expect(canAssign({ status: 'Created' })).toBe(true);
    expect(canAssign({ status: 'Assigned', carrierAccepted: false })).toBe(true);
  });
  it('refuses after acceptance, once on the way, and for inbound shipments', () => {
    expect(canAssign({ status: 'Assigned', carrierAccepted: true })).toBe(false);
    for (const status of ['Picked Up', 'In Transit', 'Delivered', 'Partially Received', 'Received']) expect(canAssign({ status })).toBe(false);
    expect(canAssign({ status: 'Created', direction: 'inbound' })).toBe(false);
  });
});

describe('canRelease (CC-29, WA-14)', () => {
  it('only a carrier that accepted and has not collected', () => {
    expect(canRelease({ status: 'Assigned', carrierAccepted: true })).toBe(true);
    expect(canRelease({ status: 'Assigned', carrierAccepted: false })).toBe(false);
    for (const status of ['Created', 'Picked Up', 'In Transit', 'Delivered', 'Received']) expect(canRelease({ status, carrierAccepted: true })).toBe(false);
  });
});

describe('settleProblems (M-08, CC-25)', () => {
  const reason = 'Unit accepts nine units for this job';
  it('accepts up to what still waits for stock with a reason', () => {
    expect(settleProblems({ qty: 2, unallocated: 2, reason, minChars: 15 })).toEqual([]);
  });
  it('refuses more than unallocated, a non-whole quantity and a short reason', () => {
    expect(settleProblems({ qty: 3, unallocated: 2, reason, minChars: 15 })).toEqual(['Only 2 is still waiting for stock on this request.']);
    expect(settleProblems({ qty: 1.5, unallocated: 2, reason, minChars: 15 })[0]).toMatch(/whole quantity/);
    expect(settleProblems({ qty: 1, unallocated: 2, reason: 'short', minChars: 15 })[0]).toMatch(/at least 15/);
  });
});
