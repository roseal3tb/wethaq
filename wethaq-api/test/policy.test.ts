import { describe, expect, it } from 'vitest';
import { checkRequestPolicy, type PolicyRequest } from '../../src/domain/requestPolicy.js';

const req = (over: Partial<PolicyRequest> = {}): PolicyRequest => ({
  id: 'REQ-1', partId: 'SP-001', quantity: 10, location: 'LOC-1',
  reason: 'DAMAGED: Replacing damaged parts in the vehicle', requestedAt: '2026-12-01T00:00:00Z', status: 'Submitted', ...over
});

describe('approval policy', () => {
  it('blocks a quantity that is not a whole number above zero', () => {
    expect(checkRequestPolicy(req({ quantity: 0 }), 'Critical', [], undefined, 50).passed).toBe(false);
    expect(checkRequestPolicy(req({ quantity: 2.5 }), 'Critical', [], undefined, 50).passed).toBe(false);
  });

  it('has no fixed 20/50 cap: a critical part within the unit allowance passes (P1-14)', () => {
    expect(checkRequestPolicy(req({ quantity: 30 }), 'Critical', [], undefined, 50).passed).toBe(true);
    expect(checkRequestPolicy(req({ quantity: 60 }), 'Standard', [], undefined, 100).passed).toBe(true);
  });

  it('blocks a short reason', () => {
    const result = checkRequestPolicy(req({ reason: 'DAMAGED: short' }), 'Standard', [], undefined, 50);
    expect(result.passed).toBe(false);
  });

  it('allows a repeated request as a warning', () => {
    const earlier = req({ id: 'REQ-0', requestedAt: '2026-11-21T00:00:00Z' });
    const result = checkRequestPolicy(req(), 'Standard', [earlier], undefined, 50);
    expect(result.passed).toBe(true);
    expect(result.rules.find(r => r.key === 'requestInterval')?.passed).toBe(false);
  });

  it('blocks a reason that is not on the approved list', () => {
    const noCode = checkRequestPolicy(req({ reason: 'Replacing damaged parts in the vehicle' }), 'Standard', [], undefined, 50);
    const unknown = checkRequestPolicy(req({ reason: 'BORED: Replacing damaged parts in the vehicle' }), 'Standard', [], undefined, 50);
    expect(noCode.passed).toBe(false);
    expect(unknown.passed).toBe(false);
  });

  it('blocks a part the unit is not authorized for', () => {
    const result = checkRequestPolicy(req(), 'Standard', [], undefined, null);
    expect(result.passed).toBe(false);
    expect(result.rules.find(r => r.key === 'itemEligible')?.passed).toBe(false);
  });

  it("blocks a quantity above the unit's allowance", () => {
    const result = checkRequestPolicy(req({ quantity: 15 }), 'Standard', [], undefined, 10);
    expect(result.passed).toBe(false);
  });

  it("allows a quantity within the unit's allowance", () => {
    const result = checkRequestPolicy(req({ quantity: 10 }), 'Standard', [], undefined, 10);
    expect(result.passed).toBe(true);
  });
});
