import { describe, expect, it } from 'vitest';
import { approvalProblems, checkLabel, dispatchProblems, parseSerials, cancelOptions, progress, sevenStateSegments, statusLabel, verifyTitle, type Quantities } from '../src/gp2/requests';
import { ruleText } from '../src/gp2/operation';

const q = (o: Partial<Quantities> = {}): Quantities => ({ unallocated: 0, reserved: 0, inTransit: 0, disputed: 0, received: 0, settled: 0, cancelled: 0, ...o });

describe('QuantityBar (seven states, INV-1)', () => {
  it('shows only the non-zero states, in life order, and checks they add up to approved', () => {
    const v = sevenStateSegments(10, q({ unallocated: 4, reserved: 6 }));
    expect(v.consistent).toBe(true);
    expect(v.segments.map(s => [s.key, s.qty, s.percent])).toEqual([['unallocated', 4, 40], ['reserved', 6, 60]]);
  });
  it('flags quantities that do not add up', () => {
    expect(sevenStateSegments(10, q({ reserved: 9 })).consistent).toBe(false);
  });
});

describe('U-02 received and outstanding', () => {
  it('is empty before approval', () => expect(progress({ approvedQty: null, quantities: null })).toEqual({ approved: null, received: 0, outstanding: null }));
  it('counts received+settled as received and the open states as outstanding', () => {
    expect(progress({ approvedQty: 10, quantities: q({ unallocated: 2, reserved: 1, inTransit: 3, received: 1, settled: 1, cancelled: 2 }) })).toEqual({ approved: 10, received: 2, outstanding: 6 });
  });
});

describe('U-04 cancel options', () => {
  it('cancels directly while Submitted', () => expect(cancelOptions({ status: 'Submitted', quantities: null }).mode).toBe('direct'));
  it('asks Management after approval, up to unallocated + reserved', () => {
    expect(cancelOptions({ status: 'Partially Reserved', quantities: q({ unallocated: 3, reserved: 2, inTransit: 5 }) })).toEqual({ mode: 'request', max: 5 });
  });
  it('offers nothing while a cancellation waits, or when nothing is cancellable', () => {
    expect(cancelOptions({ status: 'Reserved', pendingAction: 'CancellationRequested', quantities: q({ reserved: 2 }) }).mode).toBe('none');
    expect(cancelOptions({ status: 'In Delivery', quantities: q({ inTransit: 5 }) }).mode).toBe('none');
    expect(cancelOptions({ status: 'Rejected', quantities: null }).mode).toBe('none');
  });
});

describe('M-02 approval form', () => {
  const base = { requestedQty: 10, approvedQty: 10, reductionReason: '', warningRequired: false, acknowledged: false, warningReason: '', minChars: 15 };
  it('accepts a full approval without reasons', () => expect(approvalProblems(base)).toEqual([]));
  it('needs a reduction reason when approving less, and never more than requested', () => {
    expect(approvalProblems({ ...base, approvedQty: 6 })).toHaveLength(1);
    expect(approvalProblems({ ...base, approvedQty: 6, reductionReason: 'Stock is limited this month' })).toEqual([]);
    expect(approvalProblems({ ...base, approvedQty: 11 })).toHaveLength(1);
    expect(approvalProblems({ ...base, approvedQty: 0 })).toHaveLength(1);
  });
  it('needs acknowledgement and a reason for a repeat warning (FR-RQ-05)', () => {
    expect(approvalProblems({ ...base, warningRequired: true })).toHaveLength(2);
    expect(approvalProblems({ ...base, warningRequired: true, acknowledged: true, warningReason: 'Second vehicle broke down' })).toEqual([]);
  });
});

describe('texts', () => {
  it('joins status and pending action', () => expect(statusLabel({ status: 'Reserved', pendingAction: 'CancellationRequested' })).toBe('Reserved · Cancellation requested'));
  it('explains a quota rejection with what is left', () => expect(ruleText('QuotaExceeded', { remaining: 3 })).toBe('The quantity is more than the quota left this month (BR-02). Remaining: 3. Recorded on ledger.'));
});

describe('W-03 dispatch form and SerialEntry', () => {
  it('reads serials one per line, or separated by commas and spaces', () => {
    expect(parseSerials('SN-1\nSN-2, SN-3  SN-4', 4)).toEqual({ serials: ['SN-1', 'SN-2', 'SN-3', 'SN-4'], problems: [] });
  });
  it('reports a wrong count, a repeat and an invalid serial', () => {
    expect(parseSerials('SN-1', 2).problems).toEqual(['Enter exactly 2 serial numbers (1 entered).']);
    expect(parseSerials('SN-1 SN-1', 2).problems).toEqual(['Repeated: SN-1.']);
    expect(parseSerials('SN-1 bad#1', 2).problems).toEqual(['Not a valid serial number: bad#1.']);
  });
  it('allows 1..dispatchable, and needs serials only for a serialized part', () => {
    const base = { qty: 3, dispatchable: 5, serialized: false, serialsText: '' };
    expect(dispatchProblems(base)).toEqual([]);
    expect(dispatchProblems({ ...base, qty: 6 })).toEqual(['At most 5 can be dispatched now (reserved and not asked to cancel).']);
    expect(dispatchProblems({ ...base, qty: 0 })).toHaveLength(1);
    expect(dispatchProblems({ ...base, serialized: true })).toEqual(['Enter exactly 3 serial numbers (0 entered).']);
    expect(dispatchProblems({ ...base, serialized: true, serialsText: 'A-1 A-2 A-3' })).toEqual([]);
  });
});

describe('Verify texts (WA-20)', () => {
  it('claims a recorded difference only when it is one', () => {
    expect(verifyTitle({ verified: true })).toMatch(/^Verified: every stored field/);
    expect(verifyTitle({ verified: false, onLedger: true })).toMatch(/^Differences found/);
    expect(verifyTitle({ verified: false, onLedger: false })).toMatch(/no such request/);
    expect(verifyTitle({ verified: false, onLedger: false, demoHistory: true })).toMatch(/never on a ledger/);
    expect(verifyTitle({ verified: false, onLedger: true, catchingUp: true })).toMatch(/not final/);
  });
  it('names the fields in words', () => expect(['status', 'approvedQty', 'inTransit', 'requestedBy'].map(checkLabel)).toEqual(['Status', 'Approved qty', 'In transit', 'Requested by']));
});
