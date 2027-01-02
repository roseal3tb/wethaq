/**
 * Two quick steps on one shipment (Fabric): the second can be endorsed while one peer is still a block behind. The same
 * proposal is then sent again. Nothing was submitted, so no second transaction can appear.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endorseOnceLevel } from '../src/ledger/fabric.js';
import { logger } from '../src/logger.js';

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

describe('what the log says about it', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const op = { txId: 'tx-1', fn: 'confirmReceipt' };
  const spies = () => ({ warn: vi.spyOn(logger, 'warn').mockImplementation(() => {}), error: vi.spyOn(logger, 'error').mockImplementation(() => {}) });

  it('says nothing when the peers agree at once', async () => {
    const log = spies();
    await endorseOnceLevel(proposal(['endorsed']), [0], op);
    expect(log.warn).not.toHaveBeenCalled(); expect(log.error).not.toHaveBeenCalled();
  });
  it('a peer that catches up is a warning with the transaction id and the count; the one answer is the one to submit', async () => {
    const log = spies();
    await expect(endorseOnceLevel(proposal([new Error(MISMATCH), new Error(MISMATCH), 'endorsed']), [0, 0, 0], op)).resolves.toBe('endorsed');
    expect(log.warn.mock.calls).toEqual([['fabric_endorsement_level', { ...op, tries: 3, mismatches: 2, ms: expect.any(Number) }]]);
    expect(log.error).not.toHaveBeenCalled();
  });
  it('a difference that stays is an error each time, counted in a row until the peers agree again, and returns nothing to submit', async () => {
    const log = spies();
    const stuck = () => proposal([new Error(`${MISMATCH}: payload of a private field`)]);
    const submitted: string[] = [];
    for (let i = 0; i < 2; i++) await endorseOnceLevel(stuck(), [0, 0], op).then(t => submitted.push(t), () => {});
    await endorseOnceLevel(proposal(['endorsed']), [0], op);
    await endorseOnceLevel(stuck(), [0], op).then(t => submitted.push(t), () => {});
    expect(submitted).toEqual([]);
    expect(log.error.mock.calls.map(([event, f]) => [event, f!.inARow, f!.tries, f!.submitted])).toEqual([['fabric_endorsement_divergence', 1, 3, false], ['fabric_endorsement_divergence', 2, 3, false], ['fabric_endorsement_divergence', 1, 2, false]]);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('private field');                       // the peers' own text stays out of the log
  });
  it('the waits are bounded: five tries and 1.5 seconds of waiting', async () => {
    spies(); vi.useFakeTimers();
    try {
      const p = proposal([new Error(MISMATCH)]); const started = Date.now();
      const end = endorseOnceLevel(p, undefined, op).then(() => 'endorsed', () => 'refused');
      await vi.runAllTimersAsync();
      expect(await end).toBe('refused'); expect(p.state.calls).toBe(5); expect(Date.now() - started).toBe(1500);
    } finally { vi.useRealTimers(); }
  });
});
