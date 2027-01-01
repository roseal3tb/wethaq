/** GP2 shared UI pieces (P0-19, UI/UX V1 §4.1 and §4.5): OperationStatusCard, ErrorBanner, OperationCenter. */
import React from 'react';
import { filterList, truncationNote, type ListOptions, type ListOrder } from './listFilters';
import type { ListRows } from './api';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, CircleSlash, Clock3, ShieldCheck, XCircle } from 'lucide-react';
import { errorText, signInErrorText, statusView, type ApiErrorBody, type OperationView, type PendingHold, type Tone } from './operation';

const ICON: Record<Tone, React.ElementType> = { waiting: Clock3, success: CheckCircle2, danger: XCircle, neutral: CircleSlash, warning: AlertTriangle };
const shortId = (id: string) => `${id.slice(0, 6)}…${id.slice(-4)}`;
const time = (iso?: string) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';

export function RecordedBadge() {
  return <span className="gp2-badge"><ShieldCheck size={13} aria-hidden="true" /> Recorded on ledger</span>;
}

/** Pending quantities are shown per operation, never combined with available/reserved stock or quota. */
export function PendingHolds({ holds }: { holds?: PendingHold[] }) {
  if (!holds?.length) return null;
  return <div className="gp2-note" data-testid="pending-holds">
    <strong>Pending quantities — informational only</strong>
    <div>{holds.map(h => <div key={h.holdId}>{h.kind === 'stock' ? 'Stock' : 'Quota'}: {h.qty} units · {h.partId} · {h.locationId}{h.month ? ` · ${h.month}` : ''}</div>)}</div>
    <small>Not a reservation or quota deduction. The ledger determines the outcome.</small>
  </div>;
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
      {operation && <PendingHolds holds={operation.pendingHolds} />}
      {v.action !== 'none' && v.action !== 'open' && onAction && <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => onAction(v.action as never)}>{label[v.action]}</button>}
    </section>
  );
}

export function ErrorBanner({ status, body, onRefresh, signIn }: { status: number; body?: ApiErrorBody; onRefresh?: () => void; signIn?: boolean }) {
  const e = signIn ? signInErrorText(status, body) : status === 0 ? { title: body?.message ?? 'The server could not be reached.', detail: '', recordedOnLedger: false, refresh: false } : errorText(status, body);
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
              {!!op.pendingHolds?.length && <div style={{ flexBasis: '100%' }}><PendingHolds holds={op.pendingHolds} /></div>}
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

/** Shared controls work only on the rows already returned by the scoped API. */
export function ListToolbar({ search, setSearch, filters, filter, setFilter, orders, order, setOrder, count, truncated }: {
  search: string; setSearch(value: string): void; filters?: string[]; filter: string; setFilter(value: string): void;
  orders: ListOrder[]; order: ListOrder; setOrder(value: ListOrder): void; count: number; truncated: boolean;
}) {
  const searchId = React.useId(), sortId = React.useId();
  return <div className="gp2-list-toolbar">
    <div className="gp2-filters">
      <label htmlFor={searchId}>Search <input id={searchId} type="search" placeholder="Search records" value={search} onChange={e => setSearch(e.target.value)} /></label>
      {filters?.length ? <div role="group" aria-label="Filter">{filters.map(f => <button key={f} type="button" aria-pressed={filter === f} className={`gp2-btn ${filter === f ? 'gp2-btn-primary' : 'gp2-btn-secondary'}`} onClick={() => setFilter(f)}>{f}</button>)}</div> : null}
      <label htmlFor={sortId}>Sort <select id={sortId} value={order} onChange={e => setOrder(e.target.value as ListOrder)}>{orders.map(o => <option key={o}>{o}</option>)}</select></label>
    </div>
    {truncated && <p role="status" className="gp2-note">{truncationNote(count)}</p>}
  </div>;
}
export function useListToolbar<T>(items: ListRows<T> | null, options: ListOptions<T>) {
  const [search, setSearch] = React.useState('');
  const [filter, setFilter] = React.useState(options.initialFilter ?? 'Open');
  const [order, setOrder] = React.useState<ListOrder>(options.initialOrder ?? 'Newest');
  const rows = filterList(items ?? [], options, search, filter, order);
  return { rows, toolbar: <ListToolbar search={search} setSearch={setSearch} filters={options.filters && Object.keys(options.filters)} filter={filter} setFilter={setFilter} orders={options.orders ?? ['Newest','Oldest']} order={order} setOrder={setOrder} count={items?.length ?? 0} truncated={items?.truncated === true} /> };
}
export function TableRegion({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="gp2-table-scroll" role="region" tabIndex={0} aria-label={label}>{children}</div>;
}
