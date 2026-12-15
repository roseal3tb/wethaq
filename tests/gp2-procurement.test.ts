// Phase 03 form checks (P3-11): what the issue and receipt forms say before sending. The chaincode decides.
import { describe, expect, it } from 'vitest';
import { PO_BUCKETS, orderProblems, receiptProblems } from '../src/gp2/procurement';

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
  it('accepts 5 + 1 damaged with a note', () => expect(receiptProblems(base)).toEqual([]));
  it('refuses more than awaited and an empty count', () => {
    expect(receiptProblems({ ...base, accepted: 6 })).toEqual(['Only 6 units are still awaited in this shipment.']);
    expect(receiptProblems({ ...base, accepted: 0, damaged: 0, note: '' })).toEqual(['Count at least one unit.']);
  });
  it('a final count makes the rest short, which needs a note', () => {
    expect(receiptProblems({ ...base, accepted: 4, damaged: 0, final: true, note: '' })).toEqual(['Describe the damage or shortage (at least 15 characters).']);
    expect(receiptProblems({ ...base, accepted: 6, damaged: 0, final: true, note: '' })).toEqual([]);
  });
  it('lists the six order buckets in the order of an order\'s life', () => expect(PO_BUCKETS.map(b => b.key)).toEqual(['unshipped', 'inTransit', 'disputed', 'accepted', 'shortClosed', 'declined']));
});
