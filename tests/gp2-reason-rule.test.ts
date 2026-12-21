// F-11: every portal form takes the minimum reason length from the server (min_reason_chars), and says so honestly
// when it is not known. These are the shared rule and the form checks that use it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settleProblems } from '../src/gp2/delivery';
import { convertProblems } from '../src/gp2/forecasting';
import { receiptProblems } from '../src/gp2/procurement';
import { approvalProblems } from '../src/gp2/requests';
import { ledgerName } from '../src/gp2/RequestPages';
import { MIN_REASON_EVENT, RULES_REFRESH_MS, atLeastNote, counterText, minFromError, ofAtLeast, startRulesRefresh, tooShort } from '../src/gp2/reasonRule';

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

  it('reads the current minimum from REASON_TOO_SHORT and REPEAT_WARNING_NOT_ACKNOWLEDGED answers only', () => {
    expect(minFromError({ code: 'REASON_TOO_SHORT', min: 20 })).toBe(20);
    expect(minFromError({ code: 'REPEAT_WARNING_NOT_ACKNOWLEDGED', min: 15 })).toBe(15);
    expect(minFromError({ code: 'REPEAT_WARNING_NOT_ACKNOWLEDGED' })).toBeNull();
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

describe('an open session follows the server minimum both ways, without a new sign-in (F-11)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  /** A fake page: visibility and the two event targets the refresh listens to. */
  function page() {
    const doc = new EventTarget() as EventTarget & { visibilityState: string };
    doc.visibilityState = 'visible';
    return { doc, win: new EventTarget() };
  }
  const flush = () => Promise.resolve().then(() => Promise.resolve());

  it('15 -> 20 -> 15: a timed ask, page focus and a refused answer all update the form value', async () => {
    let server = 15; const seen: number[] = []; let asks = 0;
    const { doc, win } = page();
    const stop = startRulesRefresh(async () => { asks++; return server; }, v => seen.push(v),
      { intervalMs: 1000, setInterval, clearInterval, doc: doc as never, win: win as never });
    server = 20;                                                                   // raised by Management
    win.dispatchEvent(new CustomEvent(MIN_REASON_EVENT, { detail: 20 }));          // a refused send carried it
    expect(seen).toEqual([20]);
    server = 15;                                                                   // lowered again: no refused answer will come
    await vi.advanceTimersByTimeAsync(1000); await flush();
    expect(seen.at(-1)).toBe(15);                                                  // the timed ask brings it down
    server = 20; doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange')); await flush();
    expect(seen.at(-1)).toBe(15);                                                  // a hidden page does not ask
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange')); await flush();
    expect(seen.at(-1)).toBe(20);                                                  // coming back into view asks
    stop();
    const before = asks; server = 15;
    await vi.advanceTimersByTimeAsync(5000); win.dispatchEvent(new CustomEvent(MIN_REASON_EVENT, { detail: 15 })); await flush();
    expect(asks).toBe(before); expect(seen.at(-1)).toBe(20);                       // stopped on sign-out
  });

  it('keeps the last known value when the server cannot be asked or does not say, and asks by default every 30 s', async () => {
    const seen: number[] = []; let answer: () => Promise<number | null> = async () => 18;
    const { doc, win } = page();
    const stop = startRulesRefresh(() => answer(), v => seen.push(v), { setInterval, clearInterval, doc: doc as never, win: win as never });
    await vi.advanceTimersByTimeAsync(RULES_REFRESH_MS - 1); expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(1); await flush(); expect(seen).toEqual([18]);
    answer = async () => { throw new Error('offline'); };
    await vi.advanceTimersByTimeAsync(RULES_REFRESH_MS); await flush(); expect(seen).toEqual([18]);
    answer = async () => null;
    await vi.advanceTimersByTimeAsync(RULES_REFRESH_MS); await flush(); expect(seen).toEqual([18]);
    stop();
  });

  it('a form refuses by the current value: 16 characters fail at 20 and pass again at 15', () => {
    expect(tooShort('Sixteen chars ok', 20)).toBe(true);
    expect(tooShort('Sixteen chars ok', 15)).toBe(false);
  });
});

describe('Verify names the ledger that answered (F-02)', () => {
  it('never calls a local read Fabric', () => {
    expect(ledgerName('fabric')).toBe('Read from: Hyperledger Fabric.');
    expect(ledgerName('local')).toBe('Read from: the local development ledger (not Hyperledger Fabric).');
    expect(ledgerName(undefined)).toBe('Read from: the ledger (the server did not say which).');
  });
});
