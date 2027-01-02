/**
 * Two quick steps on one shipment (Fabric): the second can be endorsed while one peer is still a block behind. The same
 * proposal is then sent again. Nothing was submitted, so no second transaction can appear.
 */
import { describe, expect, it } from 'vitest';
import { endorseOnceLevel } from '../src/ledger/fabric.js';

const MISMATCH = 'The transaction was not endorsed: ProposalResponsePayloads do not match';
const proposal = (answers: (string | Error)[]) => {
  const state = { calls: 0 };
  return { state, endorse: async () => { const a = answers[Math.min(state.calls++, answers.length - 1)]; if (a instanceof Error) throw a; return a; } };
};

describe('endorseOnceLevel', () => {
  it('asks again with the same proposal until the peers agree', async () => {
    const p = proposal([new Error(MISMATCH), new Error(MISMATCH), 'endorsed']);
    await expect(endorseOnceLevel(p, [0, 0, 0])).resolves.toBe('endorsed');
    expect(p.state.calls).toBe(3);
  });
  it('gives up with the same error when the difference stays', async () => {
    const p = proposal([new Error(MISMATCH)]);
    await expect(endorseOnceLevel(p, [0, 0])).rejects.toThrow('do not match');
    expect(p.state.calls).toBe(3);
  });
  it('never repeats another refusal', async () => {
    const p = proposal([new Error('Shipment SHP-1 is not in transit'), 'endorsed']);
    await expect(endorseOnceLevel(p, [0, 0])).rejects.toThrow('not in transit');
    expect(p.state.calls).toBe(1);
  });
});
