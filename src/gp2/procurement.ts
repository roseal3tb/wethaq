/**
 * Phase 03 data for the portals: purchase needs, purchase orders, inbound shipments, discrepancies and the supplier's
 * own orders (API Design V1.1 §3.2, §3.3), plus the checks the forms show before sending. The chaincode decides.
 */
import { atLeastNote, tooShort, type MinChars } from './reasonRule';
import { call, listItems } from './api';
import type { Portal } from './operation';

/** uncovered: the part's uncovered quantity for a shortfall need (null for others); closableAsCovered: CC-16 Covered would be accepted now (F-06). */
export interface NeedRow { lastLedgerPosition: string; uncovered: number | null; closableAsCovered: boolean; needId: string; partId: string; partName: string; locationId: string; qty: number; unordered: number; onOrder: number; delivered: number; closed: number; source: string; requestId: string | null; status: string }
export interface Coverage { shortfall: number; onOrder: number; uncovered: number; onHand: number; available: number; ip: number; waitingRequests: number; orderableNow: number }
export interface NeedDetail {
  needId: string; partId: string; partName: string; locationId: string; source: string; requestId: string | null; reason: string | null; status: string; qty: number;
  quantities: { unordered: number; onOrder: number; delivered: number; closed: number }; closeReason: string | null;
  closureHistory?: { qty: number; reason: 'Covered' | 'PurchaseRejected'; operationId: string; actorId: string; at: string; decisionHash: string; note: string | null }[];
  legacyClosure?: { qty: number; lastReason?: string | null } | null;
  raisedBy: string | null; decidedBy: string | null; triggeredBy?: string | null; sourceOperationId?: string | null; closableAsCovered: boolean;
  coverage: Coverage; orders: { poId: string; supplierId: string; status: string; qty: number; delivered: number; returned: number }[];
}
export interface PoQuantities { unshipped: number; inTransit: number; disputed: number; accepted: number; shortClosed: number; declined: number; withdrawn: number }
export interface PoHistory { shipped: number; rejected: number; shortDeclared: number; found: number; replaced: number; closedShort: number }
/** Where the latest offered delivery date stands (FR-PR-05). */
export type DateOfferState = 'Waiting' | 'Approved' | 'Rejected' | 'Withdrawn';
export interface PoView {
  poId: string; supplierId: string; supplierName: string; partId: string; partName: string; serialized: boolean; locationId: string; ordered: number; status: string;
  supplierAccepted: boolean; expectedDate: string; proposedDate: string | null; dateOffer: DateOfferState | null; quantities: PoQuantities; open: number; history: PoHistory; issuedBy?: string | null; issuedAt: string;
}
export interface InboundShipment { shipmentId: string; poId: string; partId: string; partName: string; supplierId: string; to: string; shipped: number; accepted: number; rejected: number; shortDeclared: number; awaiting: number; status: string; serialized: boolean; shippedAt: string }
export interface SerialTrace { serialNo: string | null; events: string[]; status: string | null }
export interface DiscrepancyRow { discrepancyId: string; direction: string; type: string; qty: number; resolved: number; open: number; shipmentId: string; poId: string | null; requestId?: string | null; supplierId: string | null; partId: string; partName: string; serialized: boolean; locationId: string; status: string; lastResolution: string | null; raisedAt: string }
/** FR-PR-05: a delivery date the supplier offered. Names are shown inside operations only. A null text is not the one on the ledger, or is missing. */
export interface DateOffer { proposalId: string; date: string; reason: string | null; at: string; by?: string }
export interface ClosedDateOffer extends DateOffer { previousDate: string; outcome: Exclude<DateOfferState, 'Waiting'>; decision: string | null; decidedAt: string; decidedBy?: string }
/** CC-28: what Procurement took back. Who and why are shown inside operations only. */
export interface PoWithdrawalView { qty: number; supplierAccepted: boolean; expectedDate: string; at: string; reason?: string | null; by?: string }
export interface PoDetail extends PoView {
  dateProposal: DateOffer | null; dateHistory: ClosedDateOffer[]; withdrawals: PoWithdrawalView[];
  links?: { needId: string; qty: number; delivered: number; returned: number; open: number; needStatus: string; source: string; requestId: string | null }[];
  shipments: InboundShipment[]; discrepancies: DiscrepancyRow[];
}
export interface InboundDetail extends InboundShipment {
  serials: SerialTrace[]; nextReceiptNo: number;
  receipts: { receiptNo: number; accepted: number; damaged: number; shortage: number; mismatch: number; final: boolean; discrepancyIds: string[]; receivedBy: string | null; receivedAt: string }[];
}
export interface DiscrepancyDetail extends DiscrepancyRow {
  reason: string | null; expectedSerials: { serialNo: string | null; resolved: boolean }[]; presentedSerials: { serialNo: string | null }[];
  resolutions: { resolution: string; qty: number; serials: (string | null)[]; by: string; at: string }[]; allowedResolutions: string[];
}

const get = <T,>(portal: Portal, path: string) => call<T>(portal, path).then(r => r.body);
const e = encodeURIComponent;
export const procurementApi = {
  needs: (status?: string) => get<{ items: NeedRow[]; truncated?: boolean }>('ops', `/ops/purchase-needs${status ? `?status=${e(status)}` : ''}`).then(listItems),
  need: (id: string) => get<NeedDetail>('ops', `/ops/purchase-needs/${e(id)}`),
  suppliers: () => get<{ items: { supplierId: string; name: string; active: boolean; openOrders: number; lastActivity: string | null }[]; truncated?: boolean }>('ops', '/ops/suppliers').then(listItems),
  orders: () => get<{ items: PoView[]; truncated?: boolean }>('ops', '/ops/purchase-orders').then(listItems),
  order: (id: string) => get<PoDetail>('ops', `/ops/purchase-orders/${e(id)}`),
  inbound: () => get<{ items: InboundShipment[]; truncated?: boolean }>('ops', '/ops/inbound-shipments').then(listItems),
  inboundOne: (id: string) => get<InboundDetail>('ops', `/ops/inbound-shipments/${e(id)}`),
  discrepancies: () => get<{ items: DiscrepancyRow[]; truncated?: boolean }>('ops', '/ops/discrepancies').then(listItems),
  discrepancy: (id: string) => get<DiscrepancyDetail>('ops', `/ops/discrepancies/${e(id)}`),
  supplierOrders: () => get<{ items: PoView[]; truncated?: boolean }>('supplier', '/supplier/purchase-orders').then(listItems),
  supplierOrder: (id: string) => get<PoDetail>('supplier', `/supplier/purchase-orders/${e(id)}`),
  supplierShipments: () => get<{ items: InboundShipment[]; truncated?: boolean }>('supplier', '/supplier/shipments').then(listItems)
};

/** FDP-01 buckets in the order of an order's life, for the bar and the table. */
export const PO_BUCKETS: { key: keyof PoQuantities; label: string; tone: string }[] = [
  { key: 'unshipped', label: 'Not shipped', tone: 'warning' },
  { key: 'inTransit', label: 'In transit', tone: 'waiting' },
  { key: 'disputed', label: 'Disputed', tone: 'danger' },
  { key: 'accepted', label: 'Accepted', tone: 'success' },
  { key: 'shortClosed', label: 'Closed short', tone: 'neutral' },
  { key: 'declined', label: 'Declined', tone: 'neutral' },
  { key: 'withdrawn', label: 'Withdrawn', tone: 'neutral' }
];

/** What the issue form can order for one need now (CR-01): a shortfall need only up to what is uncovered. */
export function orderProblems(input: { qty: number; unordered: number; orderableNow: number; supplierId: string; expectedDate: string; today: string }) {
  const p: string[] = [];
  if (!input.supplierId) p.push('Choose a supplier.');
  if (!Number.isInteger(input.qty) || input.qty < 1) p.push('Enter a whole quantity of at least 1.');
  else if (input.qty > input.unordered) p.push(`Only ${input.unordered} of this need is not ordered yet.`);
  else if (input.qty > input.orderableNow) p.push(`Only ${input.orderableNow} is still uncovered now; the ledger would refuse more.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expectedDate)) p.push('Enter the expected delivery date.');
  else if (input.expectedDate < input.today) p.push('The expected date is in the past.');
  return p;
}

/** The supplier's offer of another delivery date (FR-PR-05). */
export function dateOfferProblems(input: { proposedDate: string; expectedDate: string; today: string; reason: string; minChars: MinChars }) {
  const p: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.proposedDate)) p.push('Enter the date you can deliver.');
  else if (input.proposedDate < input.today) p.push('The offered date is in the past.');
  else if (input.proposedDate === input.expectedDate) p.push('This is already the order\'s date: accept the order instead.');
  if (tooShort(input.reason, input.minChars)) p.push(`Give a reason ${atLeastNote(input.minChars)}.`);
  return p;
}

/** CC-28: nothing to take back, allowed now, or only after the date of an accepted order has passed (UTC date, as on the ledger). */
export function withdrawalState(po: Pick<PoView, 'supplierAccepted' | 'expectedDate' | 'quantities'>, todayUtc: string): 'none' | 'allowed' | 'after-date' {
  if (po.quantities.unshipped === 0) return 'none';
  return po.supplierAccepted && todayUtc <= po.expectedDate ? 'after-date' : 'allowed';
}

/** What the supplier reads about the date they offered: where it stands, and whether anything is left for them to do. */
export function supplierOfferStatus(po: Pick<PoDetail, 'status' | 'expectedDate' | 'dateProposal' | 'dateHistory'>): { tone: 'waiting' | 'success' | 'warning' | 'neutral'; title: string; text: string } | null {
  if (po.dateProposal) return { tone: 'waiting', title: 'Waiting for Procurement',
    text: `You offered ${po.dateProposal.date} instead of ${po.expectedDate}. Nothing is needed from you now. Until Procurement decides, the order keeps ${po.expectedDate} and nothing ships.` };
  const last = po.dateHistory.at(-1);
  if (!last) return null;
  if (last.outcome === 'Approved') return { tone: 'success', title: 'Procurement approved your date',
    text: `Delivery is now on ${last.date}. The approval accepted the order: no other confirmation is needed.` };
  if (last.outcome === 'Rejected') return po.status === 'Issued'
    ? { tone: 'warning', title: 'Procurement refused your date', text: `${last.date} was refused${last.decision ? `: ${last.decision.replace(/[.\s]+$/, '')}` : ''}. The order waits for your answer: accept ${po.expectedDate}, offer another date or decline.` }
    : null;                                                                                                   // answered since: the table below keeps it
  if (po.status === 'Withdrawn') return { tone: 'neutral', title: 'The order was withdrawn', text: `Procurement withdrew the order, and your offer of ${last.date} closed with it.` };
  return { tone: 'neutral', title: 'Your offer was withdrawn', text: `Your own answer to the order closed the offer of ${last.date}.` };
}

/** Receipt counts against what the shipment still awaits (FDP-06): accepted + damaged + short ≤ awaiting, at least 1. */
export function receiptProblems(input: { awaiting: number; accepted: number; damaged: number; shortage: number; final: boolean; note: string; minChars: MinChars }) {
  if (input.awaiting <= 0) return ['This shipment is fully accounted for. No receipt is needed.'];
  const p: string[] = [];
  const nums = [input.accepted, input.damaged, input.shortage];
  if (nums.some(n => !Number.isInteger(n) || n < 0)) p.push('Quantities must be whole numbers, 0 or more.');
  const counted = input.accepted + input.damaged + (input.final ? 0 : input.shortage);
  if (counted > input.awaiting) p.push(`Only ${input.awaiting} units are still awaited in this shipment.`);
  if (counted === 0 && !(input.final && input.awaiting > 0)) p.push('Count at least one unit.');
  const short = input.final ? Math.max(0, input.awaiting - input.accepted - input.damaged) : input.shortage;
  if ((input.damaged > 0 || short > 0) && tooShort(input.note, input.minChars)) p.push(`Describe the damage or shortage ${atLeastNote(input.minChars)}.`);
  return p;
}
