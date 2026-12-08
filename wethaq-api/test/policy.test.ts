import { describe, expect, it } from 'vitest';
import { checkRequestPolicy, type PolicyRequest } from '../../src/domain/requestPolicy.js';

const req = (over: Partial<PolicyRequest> = {}): PolicyRequest => ({
  id: 'REQ-1', partId: 'SP-001', quantity: 10, location: 'LOC-1',
  reason: 'Replacing damaged parts in the vehicle', requestedAt: '2026-12-01T00:00:00Z', status: 'Submitted', ...over
});

describe('approval policy', () => {
  it('blocks a quantity over the limit', () => {
    const result = checkRequestPolicy(req({ quantity: 30 }), 'Critical', []);
    expect(result.passed).toBe(false);
  });

  it('blocks a short reason', () => {
    const result = checkRequestPolicy(req({ reason: 'short' }), 'Standard', []);
    expect(result.passed).toBe(false);
});

  it('allows a repeated request as a warning', () => {
    const earlier = req({ id: 'REQ-0', requestedAt: '2026-11-21T00:00:00Z' });
    const result = checkRequestPolicy(req(), 'Standard', [earlier]);
    expect(result.passed).toBe(true);
    expect(result.rules.find(r => r.key === 'requestInterval')?.passed).toBe(false);
  });
});
