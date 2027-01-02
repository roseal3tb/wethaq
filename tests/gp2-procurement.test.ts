// Phase 03 form checks (P3-11): what the issue and receipt forms say before sending. The chaincode decides.
import { describe, expect, it } from 'vitest';
import { PO_BUCKETS, dateOfferProblems, orderProblems, receiptProblems, supplierOfferStatus, withdrawalState } from '../src/gp2/procurement';

describe('orderProblems (CR-01 coverage on the Issue order form)', () => {
  const base = { qty: 6, unordered: 6, orderableNow: 6, supplierId: 'SUP-1', expectedDate: '2027-01-20', today: '2026-12-15' };
  it('accepts an order within what is uncovered', () => expect(orderProblems(base)).toEqual([]));
  it('refuses more than unordered, then more than uncovered', () => {
    expect(orderProblems({ ...base, qty: 7 })).toEqual(['Only 6 of this need is not ordered yet.']);
    expect(orderProblems({ ...base, orderableNow: 2, qty: 3 })).toEqual(['Only 2 is still uncovered now; the ledger would refuse more.']);
  });
  it('needs a supplier, a whole quantity and a date that is not past', () => {
    expect(orderProblems({ ...base, supplierId: '', qty: 0, expectedDate: '2026-12-01' })).toEqual(['Choose a supplier.', 'Enter a whole quantity of at least 1.', 'The expected date is in the past.']);
  });
});

describe('receiptProblems (FDP-06 receipt core on the Receive form)', () => {
  const base = { awaiting: 6, accepted: 5, damaged: 1, shortage: 0, final: false, note: 'One unit has a cracked housing', minChars: 15 };
  it('describes a fully accounted shipment without a misleading zero-unit validation error', () => expect(receiptProblems({ ...base, awaiting: 0 })).toEqual(['This shipment is fully accounted for. No receipt is needed.']));
  it('accepts 5 + 1 damaged with a note', () => expect(receiptProblems(base)).toEqual([]));
  it('refuses more than awaited and an empty count', () => {
    expect(receiptProblems({ ...base, accepted: 6 })).toEqual(['Only 6 units are still awaited in this shipment.']);
    expect(receiptProblems({ ...base, accepted: 0, damaged: 0, note: '' })).toEqual(['Count at least one unit.']);
  });
  it('a final count makes the rest short, which needs a note', () => {
    expect(receiptProblems({ ...base, accepted: 4, damaged: 0, final: true, note: '' })).toEqual(['Describe the damage or shortage (at least 15 characters).']);
    expect(receiptProblems({ ...base, accepted: 6, damaged: 0, final: true, note: '' })).toEqual([]);
  });
  it('lists the seven order buckets in the order of an order\'s life', () => expect(PO_BUCKETS.map(b => b.key)).toEqual(['unshipped', 'inTransit', 'disputed', 'accepted', 'shortClosed', 'declined', 'withdrawn']));
});

describe('dateOfferProblems (FR-PR-05: the supplier offers, Procurement decides)', () => {
  const base = { proposedDate: '2027-03-15', expectedDate: '2027-02-01', today: '2026-12-27', reason: 'The factory closes in February', minChars: 15 };
  it('accepts another date with a reason', () => expect(dateOfferProblems(base)).toEqual([]));
  it('refuses the order\'s own date, a past date, no date and no reason', () => {
    expect(dateOfferProblems({ ...base, proposedDate: '2027-02-01' })).toEqual(['This is already the order\'s date: accept the order instead.']);
    expect(dateOfferProblems({ ...base, proposedDate: '2026-12-01' })).toEqual(['The offered date is in the past.']);
    expect(dateOfferProblems({ ...base, proposedDate: '', reason: '' })).toEqual(['Enter the date you can deliver.', 'Give a reason (at least 15 characters).']);
  });
});

describe('the supplier reads where the offered date stands (FR-PR-05)', () => {
  const offer = { proposalId: 'OP-1', date: '2027-04-10', reason: 'r', at: '2027-01-01T00:00:00Z' };
  const closed = (outcome: 'Approved' | 'Rejected' | 'Withdrawn') => ({ ...offer, previousDate: '2027-03-01', outcome, decision: 'Needed in March.', decidedAt: '2027-01-02T00:00:00Z' });
  const at = (status: string, dateHistory: ReturnType<typeof closed>[], dateProposal: typeof offer | null = null) => supplierOfferStatus({ status, expectedDate: '2027-03-01', dateProposal, dateHistory });
  it('says who must act next in every state', () => {
    expect(at('Issued', [])).toBeNull();
    expect(at('Issued', [], offer)).toMatchObject({ tone: 'waiting', title: 'Waiting for Procurement', text: expect.stringContaining('Nothing is needed from you now') });
    expect(at('Accepted', [closed('Approved')])).toMatchObject({ tone: 'success', text: expect.stringContaining('no other confirmation is needed') });
    expect(at('Issued', [closed('Rejected')])).toMatchObject({ tone: 'warning', text: '2027-04-10 was refused: Needed in March. The order waits for your answer: accept 2027-03-01, offer another date or decline.' });
    expect(at('Accepted', [closed('Rejected')])).toBeNull();
    expect(at('Declined', [closed('Withdrawn')])).toMatchObject({ tone: 'neutral', title: 'Your offer was withdrawn' });
    expect(at('Withdrawn', [closed('Withdrawn')])).toMatchObject({ title: 'The order was withdrawn' });       // Procurement closed it, not the supplier
    expect(at('Issued', [closed('Rejected')], offer)).toMatchObject({ title: 'Waiting for Procurement' });   // a new offer after a refusal
  });
});

describe('withdrawalState (CC-28, WA-13)', () => {
  const q = { unshipped: 4, inTransit: 0, disputed: 0, accepted: 0, shortClosed: 0, declined: 0, withdrawn: 0 };
  it('an unanswered order any time, an accepted one only after its date, and never without something to take back', () => {
    expect(withdrawalState({ supplierAccepted: false, expectedDate: '2027-02-01', quantities: q }, '2027-01-02')).toBe('allowed');
    expect(withdrawalState({ supplierAccepted: true, expectedDate: '2027-02-01', quantities: q }, '2027-02-01')).toBe('after-date');
    expect(withdrawalState({ supplierAccepted: true, expectedDate: '2027-02-01', quantities: q }, '2027-02-02')).toBe('allowed');
    expect(withdrawalState({ supplierAccepted: false, expectedDate: '2027-02-01', quantities: { ...q, unshipped: 0 } }, '2027-01-02')).toBe('none');
  });
});
