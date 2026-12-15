// Phase 05 portal helpers: when W-07 may convert a forecast alert (CR-16) and what the convert form checks.
import { describe, expect, it } from 'vitest';
import { convertBlocked, convertProblems } from '../src/gp2/forecasting';

const forecast = { runId: 'FR-2026-000001', basisStatus: 'valid' as const, ip: 2, expectedDemand: 10, leadDays: 30, recommendedQty: 8 };

describe('convertBlocked (W-07, CR-16)', () => {
  it('allows an open, unconverted alert with a valid forecast', () => {
    expect(convertBlocked({ status: 'Open', conversion: null, forecast })).toBeNull();
  });
  it('refuses a converted, in-progress, closed or stale alert', () => {
    expect(convertBlocked({ status: 'Open', conversion: { needId: 'PN-2026-000009', needStatus: 'Raised' }, forecast })).toMatch(/Already converted to PN-2026-000009/);
    expect(convertBlocked({ status: 'Open', conversion: { needId: null, needStatus: null, operationId: 'op' }, forecast })).toMatch(/in progress/);
    expect(convertBlocked({ status: 'Closed', conversion: null, forecast })).toMatch(/closed/);
    expect(convertBlocked({ status: 'Open', conversion: null, forecast: { ...forecast, basisStatus: 'stale' } })).toMatch(/stale/);
  });
});

describe('convertProblems', () => {
  it('needs a whole quantity of at least 1 and a reason of the minimum length', () => {
    expect(convertProblems({ qty: 8, reason: 'Forecast shortage for next month', minChars: 15 })).toEqual([]);
    expect(convertProblems({ qty: 0, reason: 'Forecast shortage for next month', minChars: 15 })[0]).toMatch(/whole quantity/);
    expect(convertProblems({ qty: 2.5, reason: 'x', minChars: 15 })).toHaveLength(2);
  });
});
