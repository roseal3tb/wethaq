/** GP2 shared UI pieces (P0-19, UI/UX V1 §4.1 and §4.5): OperationStatusCard, ErrorBanner, OperationCenter. */
import React from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, CircleSlash, Clock3, ShieldCheck, XCircle } from 'lucide-react';
import { errorText, statusView, type ApiErrorBody, type OperationView, type Tone } from './operation';

const ICON: Record<Tone, React.ElementType> = { waiting: Clock3, success: CheckCircle2, danger: XCircle, neutral: CircleSlash, warning: AlertTriangle };
const shortId = (id: string) => `${id.slice(0, 6)}…${id.slice(-4)}`;
const time = (iso?: string) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';

export function RecordedBadge() {
  return <span className="gp2-badge"><ShieldCheck size={13} aria-hidden="true" /> Recorded on ledger</span>;
}

export function OperationStatusCard({ title, operation, sending, canCheck, onAction }: {
  title: string; operation: OperationView | null; sending?: boolean; canCheck?: boolean;
  onAction?: (action: 'open' | 'edit-new' | 'try-again-new' | 'submit-new' | 'check') => void;
}) {
  const v = statusView(operation, sending, { canCheck });
  const Icon = ICON[v.tone];
  const label = { open: 'Open', 'edit-new': 'Edit and submit again', 'try-again-new': 'Try again', 'submit-new': 'Submit as new', check: 'Check now' } as const;
  return (
    <section className={`gp2-card gp2-tone-${v.tone}`} aria-live="polite" aria-label={`${title}: ${v.title}`} data-testid="operation-status">
      <div className="gp2-card-head"><Icon size={18} aria-hidden="true" /><strong>{title}</strong></div>
      <p className="gp2-card-title">{v.title}</p>
      {v.detail && <p className="gp2-card-detail">{v.detail}</p>}
      <p className="gp2-card-meta">
        {operation ? <>Operation <code title={operation.operationId}>{shortId(operation.operationId)}</code>{operation.createdAt ? ` · started ${time(operation.createdAt)}` : ''}</> : 'Sending…'}
        {v.recordedOnLedger && <> · <RecordedBadge /></>}
      </p>
      {v.action !== 'none' && v.action !== 'open' && onAction && <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => onAction(v.action as never)}>{label[v.action]}</button>}
    </section>
  );
}

export function ErrorBanner({ status, body, onRefresh }: { status: number; body?: ApiErrorBody; onRefresh?: () => void }) {
  const e = status === 0 ? { title: body?.message ?? 'The server could not be reached.', detail: '', recordedOnLedger: false, refresh: false } : errorText(status, body);
  return (
    <div className="gp2-error" role="alert" data-testid="error-banner">
      <AlertTriangle size={18} aria-hidden="true" />
      <div>
        <strong>{e.title}</strong>
        {e.detail && <p>{e.detail}</p>}
        {e.recordedOnLedger && <RecordedBadge />}
      </div>
      {e.refresh && onRefresh && <button type="button" className="gp2-btn gp2-btn-secondary" onClick={onRefresh}>Refresh</button>}
    </div>
  );
}

/** The user's open operations (FDP-09): loaded at sign-in and page load, then kept current from the event stream. */
export function OperationCenter({ items, loading, error }: { items: OperationView[]; loading: boolean; error: string | null }) {
  return (
    <section className="gp2-panel" aria-labelledby="opcenter-title" data-testid="operation-center">
      <h2 id="opcenter-title">Operation Center</h2>
      <p className="gp2-muted">Your operations that are waiting for the ledger or under reconciliation.</p>
      {error && <p role="alert" className="gp2-inline-error">{error}</p>}
      {loading ? <p className="gp2-muted">Loading…</p> : items.length === 0 ? <p className="gp2-empty">No open operations.</p> : (
        <ul className="gp2-oplist">
          {items.map(op => {
            const v = statusView(op);
            return <li key={op.operationId} className={`gp2-tone-${v.tone}`}>
              <span className="gp2-oplist-kind">{op.kind ?? 'Operation'}{op.ref ? ` · ${op.ref.type} ${op.ref.id.length > 16 ? shortId(op.ref.id) : op.ref.id}` : ''}</span>
              <span className="gp2-oplist-state">{v.title}</span>
              <code title={op.operationId}>{shortId(op.operationId)}</code>
            </li>;
          })}
        </ul>
      )}
    </section>
  );
}

export function NotAvailable() {
  return <section className="gp2-panel"><h1>Not found or not available to you.</h1><Link to=".." relative="path" className="gp2-link">Back to Overview</Link></section>;
}
