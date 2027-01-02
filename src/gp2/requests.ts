/**
 * Phase 01 (Request & Approval) client: the API shapes of /unit/requests and /ops/requests, and the pure rules the
 * screens use (seven-state bar, what can be cancelled, the review checklist). Pure parts are tested in
 * tests/gp2-requests.test.ts without a browser.
 */
import { atLeastNote, tooShort, type MinChars } from './reasonRule';
import { useCallback, useEffect, useState } from 'react';
import { PortalApiError, call, listItems } from './api';
import type { ApiErrorBody, OperationView, Portal } from './operation';
import type { PortalEvents } from './context';

export interface Quantities { unallocated: number; reserved: number; inTransit: number; disputed: number; received: number; settled: number; cancelled: number }
export interface RequestView {
  requestId: string; requestGroupId?: string; partId: string; partName: string; unitId: string; unitName: string; warehouseId: string;
  requestedQty: number; approvedQty: number | null; priority: 'Routine' | 'Urgent'; reasonCode: string; reasonLabel?: string | null; reason: string | null; status: string;
  pendingAction?: string; pendingCancelQty?: number; quantities: Quantities | null;
  requestedBy: { id: string; name: string }; requestedAt: string; decidedBy: { id: string; name: string } | null; approvedAt: string | null;
  approvalSeq: number | null; quotaMonth: string | null; repeatWarning: { required: boolean; acknowledged: boolean } | null;
  ledger: { block: number; txIndex: number };
}
export interface TimelineEntry { operationId: string; step: string; kind: string; state: OperationView['state']; rule?: string; by: string; at: string; result?: Record<string, unknown> }
export interface ShipmentSummary { shipmentId: string; shipped: number; accepted: number; rejected: number; shortDeclared: number; awaiting: number; status: string; carrierId: string | null; serialized: boolean; dispatchedAt: string }
export interface RequestDetail extends RequestView { timeline: TimelineEntry[]; purchaseOrders?: { poId: string; status: string; expectedDate: string | null }[]; shipments?: ShipmentSummary[] }
export interface QueueItem extends RequestView { serialized: boolean; dispatchable: number }
export interface ShipmentRow { shipmentId: string; legacy: boolean; requestId: string | null; partId: string; partName: string; from: string; to: string; shipped: number; awaiting: number | null; accepted: number; status: string; carrierId: string | null; serialized: boolean; dispatchedAt: string; dispatchedBy: string | null }
export interface ShipmentDetail {
  shipmentId: string; direction: string; requestId: string | null; partId: string; from: string; to: string | null; shipped: number; awaiting: number; accepted: number; rejected: number; shortDeclared: number;
  status: string; carrierId: string | null; serialized: boolean; serialListHash: string | null; dispatchedAt: string; ledger: { block: number; txIndex: number };
  carrierAccepted?: boolean; carrierDeclines?: number; deliveryConfirmedByCarrier?: boolean; transport?: { event: string; at: string; effect: boolean; note: boolean }[];
  carrierReleases?: { carrierId: string; reason: string | null; by: string; at: string; notes: number }[];
  serials: { serialNo: string | null; event: string; from: string | null; to: string | null }[]; request: RequestView | null;
}
export interface CatalogItem { partId: string; name: string; criticality: string; serialized: boolean; monthlyQuota: number; usedThisMonth: number; remainingThisMonth: number; validFrom: string; validTo: string | null }
export interface ReasonCode { code: string; label: string; labelAr?: string; active?: boolean }
export interface RepeatWarning { required: boolean; days: number; prior: { requestId: string; requestedAt: string; status: string; requestedQty: number }[] }
export interface RuleResult { rule: string; ok: boolean; detail?: Record<string, number>; informational?: boolean }
export interface Review {
  request: RequestView; quota: { month: string; monthlyQuota: number; used: number; remaining: number };
  stock: { warehouseId: string; onHand: number; reserved: number; available: number; waitingRequests: number };
  repeatWarning: RepeatWarning; history: RequestView[]; rules: RuleResult[];
}
export interface Policy { unitId: string; unitName: string; partId: string; partName: string; authorized: boolean; monthlyQuota: number; validFrom: string; validTo: string | null }
/** editable: the server accepts a change (F-11); every other setting is shown read-only. */
export interface Setting { key: string; value: unknown; editable: boolean; updatedAt: string }
export interface StockRow {
  partId: string; name: string; locationId: string; serialized: boolean; onHand: number; reserved: number; available: number; quarantined: number; shortfall: number; onOrder: number;
  inTransit: number; ip: number; waitingRequests: number; allocationPending: boolean; openingBalance: { qty: number; synthetic: boolean } | null;
}
/** ledgerKind: which ledger answered this read (F-02); 'local' is the development ledger, never Fabric evidence. */
export interface VerifyResult {
  requestId: string; verified: boolean; ledgerKind?: 'local' | 'fabric'; ledger: { block: number; txIndex: number };
  /** false: the ledger has no such request. demoHistory: synthetic history that was never on a ledger. catchingUp: blocks are being applied, try again. */
  onLedger?: boolean; demoHistory?: boolean; catchingUp?: boolean;
  checks: { field: string; ledger: unknown; projection: unknown; ok: boolean }[]; reason: { status: string };
}

const q = (o: Record<string, string | undefined>) => {
  const s = Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
  return s ? `?${s}` : '';
};
const get = <T,>(portal: Portal, path: string) => call<T>(portal, path).then(r => r.body);
export interface PartCatalogRow { partId: string; name: string; serialized: boolean; criticality: string; demandClass: string; unit: string; onHand: number | null; reserved: number | null }
export const requestsApi = {
  opsCatalog: () => get<{ warehouseId: string | null; items: PartCatalogRow[]; truncated: boolean }>('ops', '/ops/catalog'),
  catalog: () => get<{ unitId: string; quotaMonth: string; items: CatalogItem[] }>('unit', '/unit/catalog'),
  reasonCodes: () => get<{ minReasonChars: number; items: ReasonCode[] }>('unit', '/unit/reason-codes'),
  mine: () => get<{ items: RequestView[]; truncated?: boolean }>('unit', '/unit/requests').then(listItems),
  unitDetail: (id: string) => get<RequestDetail>('unit', `/unit/requests/${encodeURIComponent(id)}`),
  verify: (portal: Portal, id: string) => get<VerifyResult>(portal, `/${portal}/requests/${encodeURIComponent(id)}/verify`),
  /** F-02: the request's history read from the ledger (Management and Auditor). */
  history: (id: string, q: { limit?: number; versionsCursor?: string | null; operationsCursor?: string | null } = {}) => {
    const p = new URLSearchParams();
    if (q.limit) p.set('limit', String(q.limit));
    if (q.versionsCursor) p.set('versionsCursor', q.versionsCursor);
    if (q.operationsCursor) p.set('operationsCursor', q.operationsCursor);
    const qs = p.toString();
    return get<LedgerHistory>('ops', `/ops/audit/objects/req/${encodeURIComponent(id)}/history${qs ? `?${qs}` : ''}`);
  },
  opsList: (f: { status?: string; unitId?: string; partId?: string; pendingAction?: string } = {}) => get<{ items: RequestView[]; truncated?: boolean }>('ops', `/ops/requests${q(f)}`).then(listItems),
  opsDetail: (id: string) => get<RequestDetail>('ops', `/ops/requests/${encodeURIComponent(id)}`),
  review: (id: string) => get<Review>('ops', `/ops/requests/${encodeURIComponent(id)}/review`),
  policies: () => get<{ items: Policy[] }>('ops', '/ops/policies').then(r => r.items),
  settings: () => get<{ items: Setting[] }>('ops', '/ops/settings').then(r => r.items),
  putSetting: (key: string, value: number) => call<{ key: string; value: number }>('ops', `/ops/settings/${encodeURIComponent(key)}`, { method: 'PUT', body: { value } }).then(r => r.body),
  opsReasonCodes: () => get<{ items: ReasonCode[] }>('ops', '/ops/reason-codes').then(r => r.items),
  addReasonCode: (b: { code: string; label: string; labelAr?: string }) => call<ReasonCode>('ops', '/ops/reason-codes', { method: 'POST', body: b }).then(r => r.body),
  patchReasonCode: (code: string, b: { active?: boolean; label?: string }) => call<ReasonCode>('ops', `/ops/reason-codes/${encodeURIComponent(code)}`, { method: 'PATCH', body: b }).then(r => r.body),
  inventory: () => get<{ items: StockRow[] }>('ops', '/ops/inventory').then(r => r.items),
  fulfilment: () => get<{ items: QueueItem[]; truncated?: boolean }>('ops', '/ops/fulfilment-queue').then(listItems),
  shipments: () => get<{ items: ShipmentRow[]; truncated?: boolean }>('ops', '/ops/shipments').then(listItems),
  shipment: (id: string) => get<ShipmentDetail>('ops', `/ops/shipments/${encodeURIComponent(id)}`)
};

/** Loads data and loads it again when the ledger view changes (a projection or operation notice). */
export function useLoad<T>(load: () => Promise<T>, events: PortalEvents, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ status: number; body?: ApiErrorBody } | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(() => load().then(d => { setData(d); setError(null); }).catch(err => setError(err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 })), deps);
  useEffect(() => { void run(); return events.subscribe(e => { if (e.kind === 'projection' || e.kind === 'operation') void run(); }); }, [run, events]);
  return { data, error, reload: run };
}

/** The seven states in the order of the request's life (CC V1.2 §2.10). */
export const SEVEN: { key: keyof Quantities; label: string; tone: string }[] = [
  { key: 'unallocated', label: 'Waiting for stock', tone: 'warning' },
  { key: 'reserved', label: 'Reserved', tone: 'waiting' },
  { key: 'inTransit', label: 'In transit', tone: 'waiting' },
  { key: 'disputed', label: 'Disputed', tone: 'danger' },
  { key: 'received', label: 'Received', tone: 'success' },
  { key: 'settled', label: 'Settled', tone: 'success' },
  { key: 'cancelled', label: 'Cancelled', tone: 'neutral' }
];

/** INV-1 as the screen shows it: the seven states always add up to the approved quantity. */
export function sevenStateSegments(approvedQty: number, qty: Quantities) {
  const total = SEVEN.reduce((s, x) => s + qty[x.key], 0);
  return {
    consistent: total === approvedQty,
    total,
    segments: SEVEN.filter(x => qty[x.key] > 0).map(x => ({ ...x, qty: qty[x.key], percent: approvedQty > 0 ? (qty[x.key] / approvedQty) * 100 : 0 }))
  };
}

/** Received and outstanding as U-02 shows them. Outstanding = what is still coming (not yet received, settled or cancelled). */
export function progress(r: Pick<RequestView, 'approvedQty' | 'quantities'>) {
  if (r.approvedQty === null || !r.quantities) return { approved: null, received: 0, outstanding: null };
  const q = r.quantities;
  return { approved: r.approvedQty, received: q.received + q.settled, outstanding: q.unallocated + q.reserved + q.inTransit + q.disputed };
}

/** What a requester may do now (U-04): cancel directly before approval; after approval ask to cancel up to unallocated + reserved. */
export function cancelOptions(r: Pick<RequestView, 'status' | 'pendingAction' | 'quantities'>) {
  if (r.status === 'Submitted') return { mode: 'direct' as const, max: 0 };
  if (r.pendingAction || !r.quantities) return { mode: 'none' as const, max: 0 };
  const max = r.quantities.unallocated + r.quantities.reserved;
  return max > 0 ? { mode: 'request' as const, max } : { mode: 'none' as const, max: 0 };
}

/** The approval form (M-02): a reduction needs a reason; a repeat warning needs acknowledgement and a reason. */
export function approvalProblems(input: { requestedQty: number; approvedQty: number; reductionReason: string; warningRequired: boolean; acknowledged: boolean; warningReason: string; minChars: MinChars }) {
  const p: string[] = [];
  if (!Number.isInteger(input.approvedQty) || input.approvedQty < 1) p.push('Approved quantity must be a whole number of at least 1.');
  else if (input.approvedQty > input.requestedQty) p.push(`Approved quantity must be at most the requested ${input.requestedQty}.`);
  else if (input.approvedQty < input.requestedQty && tooShort(input.reductionReason, input.minChars)) p.push(`Give the reason for the reduction ${atLeastNote(input.minChars)}.`);
  if (input.warningRequired && !input.acknowledged) p.push('Acknowledge the repeat warning.');
  if (input.warningRequired && tooShort(input.warningReason, input.minChars)) p.push(`Give the reason for approving despite the warning ${atLeastNote(input.minChars)}.`);
  return p;
}

export const fmtDate = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString([], { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
const PENDING: Record<string, string> = { CancellationRequested: 'Cancellation requested' };
export const pendingLabel = (a: string) => PENDING[a] ?? a;
export const statusLabel = (r: Pick<RequestView, 'status' | 'pendingAction'>) => r.pendingAction ? `${r.status} · ${pendingLabel(r.pendingAction)}` : r.status;

/** Serial numbers as typed (one per line, or separated by commas or spaces) and what is wrong with them for qty units (W-03). */
export function parseSerials(text: string, qty: number) {
  const serials = text.split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
  const problems: string[] = [];
  const seen = new Set<string>(); const dup = new Set<string>();
  for (const s of serials) { if (seen.has(s)) dup.add(s); seen.add(s); }
  const bad = serials.filter(s => !/^[A-Za-z0-9._/-]{1,64}$/.test(s));
  if (bad.length) problems.push(`Not a valid serial number: ${bad.join(', ')}.`);
  if (dup.size) problems.push(`Repeated: ${[...dup].join(', ')}.`);
  if (Number.isInteger(qty) && qty > 0 && serials.length !== qty) problems.push(`Enter exactly ${qty} serial number${qty === 1 ? '' : 's'} (${serials.length} entered).`);
  return { serials, problems };
}

/** The dispatch form (W-03): a whole quantity from 1 to what can be dispatched, and the serials of a serialized part. */
export function dispatchProblems(input: { qty: number; dispatchable: number; serialized: boolean; serialsText: string }) {
  const p: string[] = [];
  if (!Number.isInteger(input.qty) || input.qty < 1) p.push('Quantity must be a whole number of at least 1.');
  else if (input.qty > input.dispatchable) p.push(`At most ${input.dispatchable} can be dispatched now (reserved and not asked to cancel).`);
  if (input.serialized) p.push(...parseSerials(input.serialsText, input.qty).problems);
  return p;
}

/** The ledger that answered Verify, named from the server's ledgerKind only (F-02). */
export const ledgerName = (kind: VerifyResult['ledgerKind']) =>
  kind === 'fabric' ? 'Read from: Hyperledger Fabric.' : kind === 'local' ? 'Read from: the local development ledger (not Hyperledger Fabric).' : 'Read from: the ledger (the server did not say which).';

/** What Verify found, in one sentence. A difference while blocks are still being applied is not a finding yet. */
export function verifyTitle(r: Pick<VerifyResult, 'verified' | 'onLedger' | 'demoHistory' | 'catchingUp'>): string {
  if (r.verified) return 'Verified: every stored field and the reason match the ledger.';
  if (r.demoHistory) return 'Synthetic demonstration history. It was written straight into the database and was never on a ledger.';
  if (r.catchingUp) return 'The database is still applying new blocks, so the comparison is not final. Try again in a moment.';
  if (r.onLedger === false) return 'The ledger has no such request. This is recorded for the auditor.';
  return 'Differences found. They are recorded for the auditor.';
}
/** approvedQty -> Approved qty */
export const checkLabel = (field: string) => { const s = field.replace(/([A-Z])/g, ' $1').toLowerCase(); return s[0].toUpperCase() + s.slice(1); };

/** F-02: one committed version of an object's key (raw ledger key history). */
export interface LedgerKeyVersion { object: string; objectType: string; objectId: string; txId: string; timestamp: string; fn: string | null; ref: string | null; isDelete: boolean; withheld: boolean; value: Record<string, unknown> | null }
/** F-02: one business operation recorded on the ledger (committed, or a business rejection). */
export interface LedgerOperationRecord { object: string; ref: string; operationId: string; fn: string; actorId: string | null; outcome: 'Committed' | 'Rejected'; rule: string | null; txId: string; timestamp: string | null }
export interface LedgerHistory {
  requestId: string; source: 'fabric' | 'local'; readAt: string; complete: boolean;
  linked: { shipments: string[]; needs: string[] };
  keyVersions: { total: number; items: LedgerKeyVersion[]; nextCursor: string | null };
  operations: { total: number; items: LedgerOperationRecord[]; nextCursor: string | null };
  notes: string[];
}
