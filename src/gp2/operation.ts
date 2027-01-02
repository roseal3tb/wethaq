/**
 * GP2 operation rules for the dashboard (P0-19; UI/UX V1 §4.1 and §4.5 with FDP-09). Pure functions, so the
 * key policy and the texts are tested without a browser (tests/gp2-operation.test.ts).
 */
export type Portal = 'ops' | 'unit' | 'supplier' | 'delivery';
export const PORTALS: Portal[] = ['ops', 'unit', 'supplier', 'delivery'];
export const PORTAL_NAME: Record<Portal, string> = { ops: 'Operations', unit: 'Unit', supplier: 'Supplier', delivery: 'Delivery' };

export type OperationState = 'pending' | 'in_flight' | 'committed' | 'rejected' | 'failed' | 'unknown' | 'needs_reconciliation' | 'voided';
export const OPEN_STATES: OperationState[] = ['pending', 'in_flight', 'unknown', 'needs_reconciliation'];
export interface PendingHold { holdId: string; kind: 'stock' | 'quota'; partId: string; locationId: string; month: string | null; qty: number }
export interface OperationView {
  operationId: string; state: OperationState; ledgerStatus?: string; projectionStatus?: string;
  rule?: string | null; result?: Record<string, unknown>; kind?: string; ref?: { type: string; id: string }; createdAt?: string; pendingHolds?: PendingHold[];
  /** OFF operations (no Fabric, FDP-09): ledgerStatus not_applicable. */
}
export interface ApiErrorBody { code: string; message?: string; operationId?: string; rule?: string; recordedOnLedger?: boolean; retryable?: boolean; state?: OperationState; details?: Record<string, unknown> }

export type Tone = 'waiting' | 'success' | 'danger' | 'neutral' | 'warning';
export interface StatusView { tone: Tone; title: string; detail: string; recordedOnLedger: boolean; final: boolean; action: 'none' | 'open' | 'edit-new' | 'try-again-new' | 'submit-new' | 'check' }

/** What the user sees for an operation (UI/UX §4.1, FDP-09 corrects the failed row: a new key, never the same). */
export function statusView(op: OperationView | null, sending = false, opts: { canCheck?: boolean } = {}): StatusView {
  if (sending || !op) return { tone: 'waiting', title: 'Submitting…', detail: 'Sending the request.', recordedOnLedger: false, final: false, action: 'none' };
  if (op.ledgerStatus === 'not_applicable') return { tone: 'success', title: 'Saved', detail: 'Saved in the system database. This action is not recorded on the ledger.', recordedOnLedger: false, final: true, action: 'open' };
  switch (op.state) {
    case 'pending': case 'in_flight':
      return { tone: 'waiting', title: 'Waiting for ledger confirmation', detail: 'You can leave this page; the result will appear in the Operation Center.', recordedOnLedger: false, final: false, action: 'none' };
    case 'committed':
      return op.projectionStatus === 'applied'
        ? { tone: 'success', title: 'Confirmed on ledger', detail: 'The change is committed and the view is up to date.', recordedOnLedger: true, final: true, action: 'open' }
        : { tone: 'success', title: 'Confirmed on ledger — updating view', detail: 'Committed on the ledger. The page data is being updated; older values are not shown as the result.', recordedOnLedger: true, final: true, action: 'none' };
    case 'rejected':
      return { tone: 'danger', title: 'Rejected', detail: ruleText(op.rule ?? '', op.result), recordedOnLedger: true, final: true, action: 'edit-new' };
    case 'failed':
      return { tone: 'danger', title: 'Not completed', detail: failedText(op.rule ?? ''), recordedOnLedger: false, final: true, action: 'try-again-new' };
    case 'unknown': case 'needs_reconciliation':
      return { tone: 'warning', title: 'Outcome not yet known — under reconciliation', detail: op.rule === 'ACTOR_ACCESS_REVOKED' ? 'The originating account no longer has access. No new attempt will be sent. Management must reconcile any previous attempts.' : 'Do not submit it again. Any pending quantity indicators are informational until the ledger answers.', recordedOnLedger: false, final: false, action: opts.canCheck ? 'check' : 'none' };
    case 'voided':
      return { tone: 'neutral', title: 'Cancelled by reconciliation. Nothing changed.', detail: 'The operation was voided on the ledger before it could run.', recordedOnLedger: true, final: true, action: 'submit-new' };
  }
}

function failedText(rule: string) {
  if (rule === 'LEDGER_UNAVAILABLE') return 'Ledger unavailable. Nothing was sent.';
  if (rule === 'CONCURRENT_UPDATE') return 'Another update happened at the same time. Try again.';
  return 'Not sent. Nothing changed.';
}

const RULE_TEXT: Record<string, string> = {
  OperationAlreadyResolved: 'The target operation already has an outcome on the ledger.',
  NOT_FOUND_OR_OUT_OF_SCOPE: 'Not found or not available to you.',
  SOD_VIOLATION: 'Separation of duties: this account already did a conflicting step on this item, also under an earlier role (BR-06, FDP-08).',
  INVALID_ATTRIBUTION: 'The ledger record of who raised or approved this need is missing or does not match. Nothing changed.',
  RequestExists: 'A request with this number already exists.',
  ItemNotAuthorized: 'This part is not authorized for the unit (BR-01).',
  PolicyExpired: 'The policy for this part is not in force today (BR-01).',
  WarehouseNotConfigured: 'No central warehouse is set yet. Ask Management to set it in Settings.',
  InvalidState: 'The request is no longer in a state that allows this.',
  QuotaExceeded: 'The quantity is more than the quota left this month (BR-02).',
  StockAlreadyInitialized: 'Opening stock is already registered for this part and location.',
  SerialExists: 'A serial number is already registered.',
  PendingCancellation: 'A cancellation request is already waiting for a decision.',
  QtyExceedsCancellable: 'The quantity is more than can still be cancelled (waiting + reserved).',
  QtyExceedsReserved: 'The quantity is more than can be dispatched now (reserved, less any quantity asked to cancel).',
  SerialNotInStock: 'A serial number is not in stock at the warehouse (already shipped or elsewhere) (BR-11).',
  SerialsRequired: 'This part is serialized: list one serial number per unit (BR-11).',
  ShipmentExists: 'A shipment with this number already exists.',
  NothingToAllocate: 'There is no free stock or no waiting request to allocate.',
  NeedExists: 'A purchase need with this number already exists.',
  ForecastHashMissing: 'A forecast need must carry its forecast run and hash.',
  AlertAlreadyConverted: 'This alert has already been turned into a purchase need.',
  PurchaseOrderExists: 'A purchase order with this number already exists.',
  NeedNotApproved: 'The need is not approved, or nothing of it is left to order.',
  PartMismatch: 'Every need on one order must be for the order\'s part and warehouse.',
  QtyExceedsUnordered: 'The quantity is more than is still unordered on the need.',
  NeedNoLongerRequired: 'The shortfall is already covered by stock or open orders: nothing is left to order (CR-01).',
  CoveredNotAllowed: 'Only a need from a shortfall can be closed as covered.',
  NotCovered: 'Part of the shortfall is still uncovered, so the need cannot be closed as covered.',
  DateNotApproved: 'The order has another delivery date. Offer your date to Procurement instead (FR-PR-05).',
  DateProposalPending: 'An offered date is already waiting for Procurement.',
  SameDate: 'The offered date is the order\'s own date: accept the order instead.',
  NoSuchDateProposal: 'This date is no longer offered. Refresh and review.',
  DeliveryDateNotPassed: 'The supplier accepted this order: it can be withdrawn only after its delivery date has passed.',
  QuantityChanged: 'The quantity still to be shipped has changed. Refresh and review.',
  CarrierChanged: 'Another carrier has this shipment now. Refresh and review.',
  QtyExceedsOrdered: 'The quantity is more than is left to ship on this order.',
  DuplicateSerial: 'A serial number is already registered on the ledger.',
  ExcessQty: 'The counts are more than the shipment still awaits.',
  ReceiptExists: 'This receipt number is already recorded for the shipment.',
  DiscrepancyExists: 'A discrepancy with this number already exists.',
  SerialNotInShipment: 'A serial number is not in this shipment, or was already counted.',
  ResolutionNotAllowed: 'This resolution is not allowed for this discrepancy.',
  QtyExceedsDispute: 'The quantity is more than is still open on the discrepancy.',
  ResolutionSerialMismatch: 'A serial number is not one of the open serials of this discrepancy.',
  InvalidTransition: 'Transport steps go in order: picked up, in transit, delivered.',
  QtyExceedsUnallocated: 'The quantity is more than is still waiting for stock on this request.'
};
export function ruleText(rule: string, details?: Record<string, unknown>) {
  const base = RULE_TEXT[rule] ?? `Rule ${rule}.`;
  const remaining = details && typeof details.remaining === 'number' ? ` Remaining: ${details.remaining}.` : '';
  return `${base}${remaining} Recorded on ledger.`;
}

/** The text of an error answer (UI/UX §4.5). The 404 text is the same for missing and out of scope (UI-AC-05). */
export function errorText(status: number, body: ApiErrorBody | undefined): { title: string; detail: string; recordedOnLedger: boolean; refresh: boolean } {
  const code = body?.code ?? '';
  const recorded = !!body?.recordedOnLedger;
  if (recorded && body?.rule) return { title: 'Rejected', detail: ruleText(body.rule, body.details), recordedOnLedger: true, refresh: status === 409 };
  if (status === 404) return { title: 'Not found or not available to you.', detail: '', recordedOnLedger: false, refresh: false };
  if (code === 'FORBIDDEN_ROLE') return { title: 'Your role cannot perform this action.', detail: '', recordedOnLedger: false, refresh: false };
  if (code === 'WRONG_PORTAL') return { title: 'This page belongs to another portal.', detail: 'Sign in to that portal to continue.', recordedOnLedger: false, refresh: false };
  if (code === 'PASSWORD_CHANGE_REQUIRED') return { title: 'Choose your own password first.', detail: 'Your account has a temporary password. Sign in once on the Wethaq sign-in page with it, choose a new password, then sign in here with the new one.', recordedOnLedger: false, refresh: false };
  if (code === 'CONCURRENT_UPDATE') return { title: 'Another update happened at the same time. Try again.', detail: '', recordedOnLedger: false, refresh: false };
  if (status === 409) return { title: 'This item changed since you opened it. Refresh and review.', detail: body?.message ?? '', recordedOnLedger: false, refresh: true };
  if (status === 401) return { title: 'Your session has ended. Sign in again.', detail: '', recordedOnLedger: false, refresh: false };
  if (status === 503) return { title: 'Ledger unavailable. Nothing was sent.', detail: '', recordedOnLedger: false, refresh: false };
  if (status === 400 || status === 422) return { title: body?.message ?? 'Check the form and try again.', detail: '', recordedOnLedger: false, refresh: false };
  if (status === 429) return { title: 'Too many attempts. Wait a minute and try again.', detail: '', recordedOnLedger: false, refresh: false };
  // The page cannot know whether a failed server saved anything, so it never says that nothing changed.
  return { title: 'Something went wrong on the server.', detail: 'If you were saving something, check whether it was saved before you try again.', recordedOnLedger: false, refresh: false };
}

/** The sign-in form (WA-48): a wrong password is not an ended session, and the server says which case it is. */
export function signInErrorText(status: number, body: ApiErrorBody | undefined): ReturnType<typeof errorText> {
  const only = (title: string) => ({ title, detail: '', recordedOnLedger: false, refresh: false });
  if (status === 401) return only(body?.message ?? 'Incorrect email or password');
  if (status === 429) return only(body?.message ?? 'Too many sign-in attempts. Wait a minute and try again.');
  if (status === 0) return only('The server could not be reached. Check your connection and try again.');
  return errorText(status, body);
}

/** True when an answer does not say what happened to a write: the reply was lost, or the server or a proxy failed on the way. */
export const outcomeUnknown = (status: number, body: ApiErrorBody | undefined) => status === 0 || (status >= 500 && !body?.operationId && body?.code !== 'LEDGER_UNAVAILABLE');

/**
 * WA-47: the reply of a write was lost, and the server may have recorded it. Ask by the form's Idempotency-Key before
 * saying anything final. Sending the same form again keeps the key, so it can never record a second operation.
 */
export async function afterLostReply(lookup: () => Promise<OperationView | null>): Promise<{ operation: OperationView } | { error: { status: number; body: ApiErrorBody } }> {
  try {
    const operation = await lookup();
    if (operation) return { operation };
    return { error: { status: 0, body: { code: 'NOT_RECEIVED', message: 'The connection failed and the server has no record of this form. Nothing was recorded. You can send it again.' } } };
  } catch {
    return { error: { status: 0, body: { code: 'OUTCOME_UNKNOWN', message: 'We could not confirm the result. It may have been recorded, so check the list before you change anything or start a new form. Sending this same form again is safe: it is never recorded twice.' } } };
  }
}

/**
 * Idempotency-Key policy (FDP-09): one key per form until a final outcome. Same key for a double click, a
 * network retry and while the outcome is open; a new key after any input change and for every new attempt
 * after rejected, failed or voided. A committed form closes.
 */
export type KeyEvent = 'input-changed' | 'network-retry' | 'double-submit' | 'outcome';
export function nextKey(current: string, event: KeyEvent, state: OperationState | null, newKey: () => string): string {
  if (event === 'input-changed') return newKey();
  if (event === 'outcome' && state && ['rejected', 'failed', 'voided'].includes(state)) return newKey();
  return current;
}
/**
 * A key belongs to one request: the API refuses it for any other path or body (IDEMPOTENCY_KEY_REUSED). A panel that
 * stays open for the next step (V-02: Picked up, In transit, Delivered) sends a different request, so that request
 * gets a new key. The same request keeps its key, so a double submit still cannot act twice.
 */
export interface SentRequest { key: string; request: string }
export function keyForRequest(current: string, last: SentRequest | null, request: string, newKey: () => string): string {
  return last && last.key === current && last.request !== request ? newKey() : current;
}
export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return `ui-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG relative luminance contrast of two #RRGGBB colours (used to test the GP2 tokens). */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** GP2 status colours, text on its tinted background, per theme (src/gp2/gp2.css uses the same values). */
export const TONES: Record<'light' | 'dark', Record<Tone, { fg: string; bg: string }>> = {
  light: {
    waiting: { fg: '#34382F', bg: '#D6C5A5' }, success: { fg: '#4C563A', bg: '#F2F2E5' }, danger: { fg: '#8E1B1B', bg: '#FBE9E9' },
    neutral: { fg: '#45493E', bg: '#F1F1E5' }, warning: { fg: '#6B4500', bg: '#FCF1DC' }
  },
  dark: {
    waiting: { fg: '#D6C5A5', bg: '#34382F' }, success: { fg: '#CBD0B6', bg: '#2D3325' }, danger: { fg: '#F3B1B1', bg: '#341515' },
    neutral: { fg: '#D0D2C2', bg: '#2E3229' }, warning: { fg: '#F2CC85', bg: '#33260C' }
  }
};
