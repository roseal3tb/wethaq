/** One WethaqSupply object of every projected type, with every optional field set, as the chaincode writes them. */
import type { Db } from '../src/db.js';
import type { BlockTx, Write } from '../src/gp2/ledger.js';
import { insertReferenceData } from '../src/seed.js';
import { sha256 } from '../../chaincode/shipment/src/supply/canonical.js';

const key = (type: string, ...attrs: string[]) => `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`;
export const put = (type: string, attrs: string[], value: unknown): Write => ({ key: key(type, ...attrs), value: JSON.stringify(value) });
export const block = (n: number, ...writes: Write[]): BlockTx[] => [{ txIndex: 0, txId: `tx-block-${n}`.padEnd(64, '0'), code: 'VALID', writes }];

const H = (c: string) => c.repeat(64);
export const REASON = 'Replacement for the weekly inspection';
export const requestValue = (id: string, extra: Record<string, unknown> = {}) => ({
  requestId: id, requestGroupId: 'GRP-1', unitId: 'LOC-DS', partId: 'SP-001', warehouseId: 'LOC-CW', requestedQty: 12, priority: 'Urgent', reasonCode: 'OPERATIONAL_NEED', reasonHash: sha256(REASON),
  status: 'Submitted', submittedBy: 'USR-REQ', submittedAt: '2026-12-01T09:00:00+03:00', ...extra
});
export const APPROVED = {
  status: 'Partially Received', decidedBy: 'USR-MGT', decisionHash: H('b'), approvedQty: 10, approvedAt: '2026-12-02T09:00:00+03:00', quotaMonth: '2026-12', approvalSeq: 7, reductionReasonHash: H('c'),
  repeatWarning: { required: true, acknowledged: true, reasonHash: H('d') }, qty: { unallocated: 4, reserved: 1, inTransit: 1, disputed: 1, received: 1, settled: 1, cancelled: 1 },
  pendingAction: 'CancellationRequested', cancelRequest: { qty: 2, actorId: 'USR-REQ', reasonHash: H('e'), requestedAt: '2026-12-03T09:00:00+03:00' }
};
export const everyObject = (): Write[] => [
  put('policy', ['LOC-DS', 'SP-001'], { unitId: 'LOC-DS', partId: 'SP-001', authorized: true, monthlyQuota: 40, validFrom: '2026-01-01', validTo: '2027-12-31', setBy: 'USR-MGT' }),
  put('quota', ['LOC-DS', 'SP-001', '2026-12'], { approved: 10, released: 1 }),
  put('req', ['RQ-1'], requestValue('RQ-1', APPROVED)),
  put('wait', ['SP-001', 'LOC-CW', '000000000007', 'RQ-1'], {}),
  put('stock', ['SP-001', 'LOC-CW'], { onHand: 9, reserved: 1, quarantined: 1, shortfall: 4, onOrder: 5, opening: { qty: 20, txId: H('1') } }),
  put('pn', ['PN-1'], { needId: 'PN-1', partId: 'SP-001', loc: 'LOC-CW', qty: 9, unordered: 1, onOrder: 5, delivered: 2, closed: 1, closeReason: 'Covered', source: 'shortfall', requestId: 'RQ-1', status: 'Partially Ordered',
    raisedBy: 'SYSTEM:ledger', decidedBy: 'USR-MGT', triggeredBy: 'USR-MGT', sourceOperationId: '01HZZZZZZZZZZZZZZZZZZZZZZZ' }),
  put('po', ['PO-1'], { poId: 'PO-1', supplierId: 'SUP-1', partId: 'SP-001', loc: 'LOC-CW', ordered: 9, unshipped: 1, inTransit: 1, disputed: 1, accepted: 3, shortClosed: 1, declined: 1, withdrawn: 1,
    withdrawals: [{ qty: 1, supplierAccepted: true, expectedDate: '2026-12-04', reasonHash: H('a'), operationId: 'OP-W-1', by: 'USR-PROC', at: '2026-12-05T09:00:00+03:00' }],
    history: { shippedTotal: 6, rejectedTotal: 1, shortDeclaredTotal: 1, foundTotal: 1, replacedTotal: 1, closedShortTotal: 1 }, supplierAccepted: true, links: ['PN-1'], expectedDate: '2027-01-15',
    status: 'Partially Shipped', issuedBy: 'USR-PROC', issuedAt: '2026-12-04T09:00:00+03:00',
    dateProposal: { proposalId: 'OP-DATE-2', date: '2027-02-01', reasonHash: H('5'), by: 'USR-SUP', at: '2026-12-04T10:00:00+03:00' },
    dateHistory: [{ date: '2027-01-15', reasonHash: H('6'), by: 'USR-SUP', at: '2026-12-04T09:30:00+03:00', previousDate: '2027-01-10', outcome: 'Approved', decisionHash: H('7'), decidedBy: 'USR-PROC', decidedAt: '2026-12-04T09:45:00+03:00' }] }),
  put('pol', ['PO-1', 'PN-1'], { poId: 'PO-1', needId: 'PN-1', qty: 8, delivered: 2, returned: 1 }),
  put('ser', ['SP-001', H('9')], { custodyType: 'shipment', custodyRef: 'SH-1', status: 'In Transit' }),
  put('shp', ['SH-1'], { shipmentId: 'SH-1', direction: 'outbound', requestId: 'RQ-1', partId: 'SP-001', from: 'LOC-CW', to: 'LOC-DS', shipped: 4, accepted: 1, rejected: 1, shortDeclared: 1, awaiting: 1,
    status: 'Partially Received', carrierId: 'CAR-1', serialized: true, serialListHash: H('2'), deliveryConfirmedByCarrier: true, dispatchedBy: 'USR-WH', dispatchedAt: '2026-12-05T09:00:00+03:00',
    carrierAccepted: true, carrierActor: 'USR-CAR', carrierReleases: [{ carrierId: 'CAR-3', carrierActor: 'USR-CAR-3', reasonHash: H('0'), by: 'USR-WH', at: '2026-12-05T10:30:00+03:00' }], carrierDeclines: [{ carrierId: 'CAR-2', reasonHash: H('3'), at: '2026-12-05T10:00:00+03:00' }],
    transport: [{ event: 'Picked Up', by: 'USR-CAR', at: '2026-12-05T11:00:00+03:00', effect: true }] }),
  put('rcv', ['SH-1', '000001'], { shipmentId: 'SH-1', receiptNo: 1, accepted: 1, damaged: 1, shortage: 1, mismatch: 0, total: 3, final: false, receivedBy: 'USR-RCV', receivedAt: '2026-12-06T09:00:00+03:00', discrepancyIds: ['DSC-1'] }),
  put('dsc', ['DSC-1'], { discrepancyId: 'DSC-1', direction: 'outbound', type: 'Damaged', qty: 2, resolvedQty: 1, shipmentId: 'SH-1', requestId: 'RQ-1', partId: 'SP-001', loc: 'LOC-DS', expectedSids: [H('9')], presentedSids: [H('8')],
    status: 'Partially Resolved', resolutions: [{ resolution: 'Reissue', qty: 1, decisionHash: H('4'), by: 'USR-MGT', at: '2026-12-07T09:00:00+03:00' }], raisedBy: 'USR-RCV', raisedAt: '2026-12-06T09:00:00+03:00' })
];

/** Reference data, two accounts, and the reason text the API would have stored for RQ-1. */
export async function referenceData(db: Db, users = ['USR-REQ', 'USR-MGT']) {
  await db.transaction(async q => insertReferenceData(q, { catalogue: true }));
  for (const id of users) await db.query(`INSERT INTO users (user_id, name, email, password_hash, role_id, org_id) VALUES ($1, $1, $1 || '@test', '!', 'ROLE-GP2', 'ORG-UNITS')`, [id]);
}
