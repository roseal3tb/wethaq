// F-11: every portal form takes the minimum reason length from the server (min_reason_chars), and says so honestly
// when it is not known. These are the shared rule and the form checks that use it.
import { describe, expect, it } from 'vitest';
import { settleProblems } from '../src/gp2/delivery';
import { convertProblems } from '../src/gp2/forecasting';
import { receiptProblems } from '../src/gp2/procurement';
import { approvalProblems } from '../src/gp2/requests';
import { atLeastNote, counterText, minFromError, ofAtLeast, tooShort } from '../src/gp2/reasonRule';

describe('the shared rule', () => {
  it('uses the server minimum when known, and only refuses empty text when not', () => {
    expect(tooShort('x'.repeat(19), 20)).toBe(true);
    expect(tooShort('x'.repeat(20), 20)).toBe(false);
    expect(tooShort('  ', null)).toBe(true);
    expect(tooShort('a', null)).toBe(false);
    expect(ofAtLeast(20)).toBe('of at least 20 characters');
    expect(ofAtLeast(null)).toBe('of the length the server requires');
    expect(atLeastNote(null)).toBe('(the server checks the length)');
    expect(counterText(16, 20)).toBe('16 characters, at least 20');
    expect(counterText(16, null)).toBe('16 characters, minimum checked by the server');
    expect(counterText(4, 20, true)).toBe('4 characters');
  });

  it('reads the current minimum only from a REASON_TOO_SHORT answer', () => {
    expect(minFromError({ code: 'REASON_TOO_SHORT', min: 20 })).toBe(20);
    expect(minFromError({ code: 'REASON_TOO_SHORT' })).toBeNull();
    expect(minFromError({ code: 'VALIDATION_FAILED', min: 20 })).toBeNull();
    expect(minFromError({ code: 'REASON_TOO_SHORT', min: '20' })).toBeNull();
    expect(minFromError(undefined)).toBeNull();
  });
});

describe('form checks follow the minimum', () => {
  const sixteen = 'Sixteen chars ok';
  it('delivery settlement, forecast conversion, receipt note and approval', () => {
    expect(settleProblems({ qty: 1, unallocated: 2, reason: sixteen, minChars: 15 })).toEqual([]);
    expect(settleProblems({ qty: 1, unallocated: 2, reason: sixteen, minChars: 20 })).toEqual(['Write a reason of at least 20 characters.']);
    expect(convertProblems({ qty: 1, reason: sixteen, minChars: 20 })).toEqual(['Give a reason of at least 20 characters.']);
    expect(convertProblems({ qty: 1, reason: '', minChars: null })).toEqual(['Give a reason of the length the server requires.']);
    const base = { awaiting: 4, accepted: 3, damaged: 1, shortage: 0, final: true };
    expect(receiptProblems({ ...base, note: sixteen, minChars: 20 })).toContain('Describe the damage or shortage (at least 20 characters).');
    expect(receiptProblems({ ...base, note: sixteen, minChars: null })).not.toContain('Describe the damage or shortage (the server checks the length).');
    const approval = { requestedQty: 5, approvedQty: 3, reductionReason: sixteen, warningRequired: true, acknowledged: true, warningReason: sixteen };
    expect(approvalProblems({ ...approval, minChars: 15 })).toEqual([]);
    expect(approvalProblems({ ...approval, minChars: 20 })).toEqual([
      'Give the reason for the reduction (at least 20 characters).', 'Give the reason for approving despite the warning (at least 20 characters).']);
  });
});
