// Phase 05 portal helpers: when W-07 may convert a forecast alert (CR-16) and what the convert form checks.
import { describe, expect, it } from 'vitest';
import { basisText, convertBlocked, convertProblems, manualEstimateProblems } from '../src/gp2/forecasting';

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

describe('FR-AI-08 manual estimate form and basis text', () => {
  const ok = { partId: 'SP-013', monthlyQty: '3', lower: '1', upper: '6', basis: 'Fleet engineer: about three a month' };
  it('accepts a complete estimate inside its range', () => { expect(manualEstimateProblems(ok)).toEqual([]); });
  it('names each problem', () => {
    expect(manualEstimateProblems({ ...ok, partId: '' })).toEqual(['Choose a part.']);
    expect(manualEstimateProblems({ ...ok, lower: '4' })[0]).toMatch(/range must contain/);
    expect(manualEstimateProblems({ ...ok, monthlyQty: '' })[0]).toMatch(/as numbers from 0/);
    expect(manualEstimateProblems({ ...ok, upper: '-1' })[0]).toMatch(/as numbers from 0/);
    expect(manualEstimateProblems({ ...ok, basis: 'guess' })[0]).toMatch(/at least 15 characters/);
  });
  it('calls a manual estimate by its name, not a group estimate', () => {
    expect(basisText({ regime: 'cold_start', method: 'manual_estimate', historyMonths: 0 })).toBe('Documented manual estimate (cold start)');
    expect(basisText({ regime: 'cold_start', method: 'group_mean', historyMonths: 0 })).toBe('Group estimate (cold start) · group_mean');
    expect(basisText({ regime: null, method: null, historyMonths: null })).toBe('—');
  });
});
