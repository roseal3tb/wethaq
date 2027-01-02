/**
 * Unit portal, Phase 01 (UI/UX V1): U-01 New Request, U-02 My Requests, U-03 Request Detail, U-04 Cancel /
 * Request cancellation. Shared pieces used by the Operations portal too: QuantityBar, Timeline, VerifyPanel.
 */
import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { PortalApiError } from './api';
import { ErrorBanner, NotAvailable, OperationStatusCard, useListToolbar, TableRegion } from './components';
import { hasRole, useMinChars, usePortal } from './context';
import { tooShort } from './reasonRule';
import { OPEN_STATES, statusView, type ApiErrorBody, type Portal } from './operation';
import {
  cancelOptions, checkLabel, fmtDate, ledgerName, pendingLabel, progress, requestsApi, sevenStateSegments, statusLabel, useLoad, verifyTitle,
  type LedgerHistory, type RequestDetail, type RequestView, type TimelineEntry, type VerifyResult
} from './requests';
import { useOperation } from './useOperation';
import { requestFilters } from './listFilters';
import { RequestShipments } from './FulfilmentPages';

// ---- Shared pieces ------------------------------------------------------------------------------------------------

/** The seven states of an approved request as one bar (INV-1: they add up to the approved quantity). */
export function QuantityBar({ approvedQty, quantities }: Pick<RequestView, 'approvedQty' | 'quantities'>) {
  if (approvedQty === null || !quantities) return <p className="gp2-muted">Not approved yet. Quantities appear after approval.</p>;
  const v = sevenStateSegments(approvedQty, quantities);
  return (
    <figure className="gp2-qbar" data-testid="quantity-bar" aria-label={`Approved ${approvedQty}: ${v.segments.map(s => `${s.label} ${s.qty}`).join(', ')}`}>
      <div className="gp2-qbar-track" aria-hidden="true">
        {v.segments.map(s => <span key={s.key} className={`gp2-qbar-seg gp2-tone-${s.tone}`} style={{ width: `${s.percent}%` }} />)}
      </div>
      <figcaption>
        <ul className="gp2-qbar-legend">
          {v.segments.map(s => <li key={s.key}><span className={`gp2-dot gp2-tone-${s.tone}`} aria-hidden="true" />{s.label}: <strong>{s.qty}</strong></li>)}
          <li>Approved: <strong>{approvedQty}</strong></li>
        </ul>
        {!v.consistent && <p className="gp2-inline-error" role="alert">The quantities add up to {v.total}, not {approvedQty}. Run Verify.</p>}
      </figcaption>
    </figure>
  );
}

export function Timeline({ items }: { items: TimelineEntry[] }) {
  if (items.length === 0) return <p className="gp2-empty">No steps yet.</p>;
  return (
    <ol className="gp2-timeline" data-testid="timeline">
      {items.map(t => {
        const v = statusView({ operationId: t.operationId, state: t.state, rule: t.rule, result: t.result, projectionStatus: 'applied' });
        return <li key={t.operationId} className={`gp2-tone-${v.tone}`}>
          <strong>{t.step}</strong> · {v.title}{t.rule && t.state === 'rejected' ? ` (${t.rule})` : ''}
          <span className="gp2-muted"> · {t.by} · {fmtDate(t.at)}</span>
        </li>;
      })}
    </ol>
  );
}

/** Verify (CC-R1 GetObject): reads the request's current state from the ledger the API is connected to, and compares the view and the stored texts with it. The answer says which ledger (F-02). Not the ledger history. */

export function VerifyPanel({ portal, requestId }: { portal: Portal; requestId: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<{ status: number; body?: ApiErrorBody } | null>(null);
  const run = async () => {
    setBusy(true); setError(null);
    try { setResult(await requestsApi.verify(portal, requestId)); }
    catch (err) { setError(err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 }); }
    finally { setBusy(false); }
  };
  const different = result?.checks.filter(c => !c.ok) ?? [];
  return (
    <section className="gp2-panel" aria-labelledby="verify-title">
      <h2 id="verify-title">Verify on ledger</h2>
      <p className="gp2-muted" data-testid="verify-source">Reads the request's current state from the ledger this system is connected to and compares every stored field and the reason text with it: quantities, status, people, dates and priority. It does not read the ledger's history of the request.</p>
      <p className="gp2-muted" data-testid="verify-not-checked">Not checked here: the other texts of the request (decision, cancellation, settlement), its shipments, serial numbers, purchase needs and discrepancies. An operator compares those with the whole ledger, with the command gp2:content.</p>
      <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void run()} disabled={busy}><ShieldCheck size={15} aria-hidden="true" /> {busy ? 'Verifying…' : 'Verify'}</button>
      {error && <ErrorBanner status={error.status} body={error.body} />}
      {result && <div className={`gp2-card gp2-tone-${result.verified ? 'success' : result.demoHistory || result.catchingUp ? 'warning' : 'danger'}`} role="status" data-testid="verify-result">
        <p className="gp2-card-title">{verifyTitle(result)}</p>
        <p className="gp2-muted" data-testid="verify-ledger">{ledgerName(result.ledgerKind)}</p>
        {result.checks.length > 0 && <>
          <ul className="gp2-checks">
            {different.map(c => <li key={c.field}>✗ {checkLabel(c.field)}: ledger {String(c.ledger ?? '—')}, view {String(c.projection ?? '—')}</li>)}
            <li>{result.reason.status === 'Verified' ? '✓' : '✗'} Reason text: {result.reason.status}</li>
          </ul>
          <details data-testid="verify-fields"><summary>{result.checks.length - different.length} of {result.checks.length} stored fields equal the ledger</summary>
            <ul className="gp2-checks">{result.checks.filter(c => c.ok).map(c => <li key={c.field}>✓ {checkLabel(c.field)}</li>)}</ul>
          </details>
        </>}
      </div>}
    </section>
  );
}

/** F-02 (AU-02): the request's history as the ledger records it, for Management and Auditor. Two lists that are never mixed: object versions (raw key history) and business operations recorded on the ledger. */
export function LedgerHistoryPanel({ requestId }: { requestId: string }) {
  const [busy, setBusy] = useState(false);
  const [h, setH] = useState<LedgerHistory | null>(null);
  const [error, setError] = useState<{ status: number; body?: ApiErrorBody } | null>(null);
  const load = async (more?: 'versions' | 'operations') => {
    setBusy(true); setError(null);
    try {
      if (!more || !h) { setH(await requestsApi.history(requestId)); return; }
      const next = await requestsApi.history(requestId, more === 'versions' ? { versionsCursor: h.keyVersions.nextCursor } : { operationsCursor: h.operations.nextCursor });
      // Each read is live, not an atomic snapshot. Never mix sources or claim completeness after a partial page.
      if (next.source !== h.source || next.requestId !== h.requestId) { setH(null); setError({ status: 0 }); return; }
      const merged = { ...h, readAt: next.readAt, complete: h.complete && next.complete,
        linked: next.linked, notes: [...new Set([...h.notes, ...next.notes])] };
      setH(more === 'versions'
        ? { ...merged, keyVersions: { ...next.keyVersions, items: [...new Map([...h.keyVersions.items, ...next.keyVersions.items].map(v => [`${v.object}:${v.txId}`, v])).values()] } }
        : { ...merged, operations: { ...next.operations, items: [...new Map([...h.operations.items, ...next.operations.items].map(o => [o.operationId, o])).values()] } });
    } catch (err) { setError(err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 }); }
    finally { setBusy(false); }
  };
  // a short summary of a version: its plain fields only (a request's qty is an object of quantities, shown by Verify)
  const brief = (v: Record<string, unknown> | null) => v ? ['status', 'qty', 'approvedQty'].filter(k => k in v && ['string', 'number', 'boolean'].includes(typeof v[k])).map(k => `${k}: ${String(v[k])}`).join(' · ') || '—' : '—';
  return (
    <section className="gp2-panel" aria-labelledby="ledger-history-title">
      <h2 id="ledger-history-title">Ledger history</h2>
      <p className="gp2-muted" data-testid="ledger-history-about">Read from the ledger only: committed versions of the request, its outbound shipments and its shortfall needs, and the business operations recorded about them. Requests refused before submission are not ledger records and are not shown.</p>
      <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void load()} disabled={busy}><ShieldCheck size={15} aria-hidden="true" /> {busy ? 'Reading…' : h ? 'Read again' : 'Read ledger history'}</button>
      {error && <ErrorBanner status={error.status} body={error.body} />}
      {h && <div data-testid="ledger-history">
        <p className="gp2-muted" data-testid="ledger-history-source">{ledgerName(h.source)} Read at {fmtDate(h.readAt)}.</p>
        {!h.complete && <div className="gp2-note" role="status" data-testid="ledger-history-incomplete">
          <strong>Incomplete history — additional records may exist.</strong>
          <ul>{h.notes.filter(n => n.startsWith('The history reached') || n.startsWith('A shipment')).map(n => <li key={n}>{n}</li>)}</ul>
          Counts below cover retrieved records only. Read again to refresh.
        </div>}
        <p className="gp2-muted">Pages are separate live reads; new ledger records can appear between reads.</p>
        <p className="gp2-muted">Linked: shipments {h.linked.shipments.join(', ') || 'none'} · shortfall needs {h.linked.needs.join(', ') || 'none'}</p>
        <h3>Object versions (ledger key history)</h3>
        <TableRegion label="Object versions table"><table className="gp2-table" data-testid="ledger-versions">
          <thead><tr><th scope="col">Time</th><th scope="col">Object</th><th scope="col">Transaction</th><th scope="col">Function</th><th scope="col">Value</th></tr></thead>
          <tbody>{h.keyVersions.items.map(v => <tr key={`${v.object}:${v.txId}`}>
            <td>{fmtDate(v.timestamp)}</td><td>{v.object}</td><td><code title={v.txId}>{v.txId.slice(0, 12)}…</code></td><td>{v.fn ?? '—'}</td>
            <td>{v.withheld ? <em>Withheld for this role</em> : v.isDelete ? <em>Deleted</em> : brief(v.value)}</td>
          </tr>)}</tbody>
        </table></TableRegion>
        <p className="gp2-muted">{h.keyVersions.items.length} displayed · {h.keyVersions.total} retrieved in the latest versions read</p>
        {h.keyVersions.nextCursor && <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void load('versions')} disabled={busy}>More versions</button>}
        <h3>Operations recorded on the ledger</h3>
        <TableRegion label="Ledger operations table"><table className="gp2-table" data-testid="ledger-operations">
          <thead><tr><th scope="col">Time</th><th scope="col">Object</th><th scope="col">Function</th><th scope="col">Actor</th><th scope="col">Outcome</th><th scope="col">Transaction</th></tr></thead>
          <tbody>{h.operations.items.map(o => <tr key={o.operationId}>
            <td>{o.timestamp ? fmtDate(o.timestamp) : '—'}</td><td>{o.object}</td><td>{o.fn}</td><td>{o.actorId ?? '—'}</td>
            <td>{o.outcome === 'Rejected' ? `Rejected: ${o.rule ?? ''}` : 'Committed'}</td><td><code title={o.txId}>{o.txId.slice(0, 12)}…</code></td>
          </tr>)}</tbody>
        </table></TableRegion>
        <p className="gp2-muted">{h.operations.items.length} displayed · {h.operations.total} retrieved in the latest operations read</p>
        {h.operations.nextCursor && <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void load('operations')} disabled={busy}>More operations</button>}
      </div>}
    </section>
  );
}

export function RequestFacts({ r }: { r: RequestView }) {
  return (
    <dl className="gp2-facts">
      <div><dt>Part</dt><dd>{r.partId} · {r.partName}</dd></div>
      <div><dt>Unit</dt><dd>{r.unitId} · {r.unitName}</dd></div>
      <div><dt>Requested</dt><dd>{r.requestedQty}</dd></div>
      <div><dt>Approved</dt><dd>{r.approvedQty ?? '—'}</dd></div>
      <div><dt>Priority</dt><dd>{r.priority}</dd></div>
      <div><dt>Reason category</dt><dd>{r.reasonLabel ?? r.reasonCode}{r.reasonLabel && <small className="gp2-muted"> · {r.reasonCode}</small>}</dd></div>
      <div><dt>Requested by</dt><dd>{r.requestedBy.name} · {fmtDate(r.requestedAt)}</dd></div>
      {r.decidedBy && <div><dt>Decided by</dt><dd>{r.decidedBy.name}{r.approvedAt ? ` · ${fmtDate(r.approvedAt)}` : ''}</dd></div>}
      {r.approvalSeq !== null && <div><dt>FIFO position</dt><dd>{r.approvalSeq}</dd></div>}
      <div className="gp2-facts-wide"><dt>Reason</dt><dd>{r.reason ?? <em>Text not available</em>}</dd></div>
    </dl>
  );
}

const Status = ({ r }: { r: RequestView }) => <span className="gp2-status" data-testid="request-status">{statusLabel(r)}</span>;

// ---- U-01 New Request -----------------------------------------------------------------------------------------------

export function NewRequest() {
  const { events } = usePortal();
  const navigate = useNavigate();
  const catalog = useLoad(requestsApi.catalog, events);
  const codes = useLoad(requestsApi.reasonCodes, events);
  const run = useOperation('unit', events);
  const [partId, setPartId] = useState(''); const [quantity, setQuantity] = useState('1');
  const [priority, setPriority] = useState<'Routine' | 'Urgent'>('Routine'); const [reasonCode, setReasonCode] = useState(''); const [reason, setReason] = useState('');
  const part = catalog.data?.items.find(i => i.partId === partId);
  const sessionMin = useMinChars();
  // F-11: the session's value is kept current (refused sends, page focus); the reason-code list's copy only fills a gap.
  const min = sessionMin ?? codes.data?.minReasonChars ?? null;
  const n = Number(quantity);
  const overQuota = part && Number.isInteger(n) && n > part.remainingThisMonth;
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const open = !!run.operation && OPEN_STATES.includes(run.operation.state);
  const done = run.operation?.state === 'committed';
  const submit = (e: React.FormEvent) => { e.preventDefault(); void run.submit('/unit/requests', { partId, quantity: n, priority, reasonCode, reason }); };
  const requestId = run.operation?.ref?.id ?? (run.operation?.result?.requestId as string | undefined);
  return (
    <>
      <div className="gp2-title"><h1>New request</h1><p className="gp2-muted">Only parts authorized for your unit are listed. The smart contract checks the authorization again when you submit, and the monthly quota when the request is approved.</p></div>
      {(catalog.error || codes.error) && <ErrorBanner status={(catalog.error ?? codes.error)!.status} body={(catalog.error ?? codes.error)!.body} />}
      <section className="gp2-panel">
        <form className="gp2-form" onSubmit={submit} aria-label="New request">
          <label htmlFor="rq-part">Part</label>
          <select id="rq-part" required value={partId} onChange={e => { setPartId(e.target.value); changed(); }}>
            <option value="">Choose a part…</option>
            {catalog.data?.items.map(i => <option key={i.partId} value={i.partId}>{i.partId} · {i.name}</option>)}
          </select>
          {catalog.data && catalog.data.items.length === 0 && <p className="gp2-empty">No part is authorized for your unit now. Ask Management to set a policy.</p>}
          {part && <p className="gp2-note" data-testid="quota-left">Quota left this month ({catalog.data!.quotaMonth}): <strong>{part.remainingThisMonth}</strong> of {part.monthlyQuota}</p>}
          <label htmlFor="rq-qty">Quantity</label>
          <input id="rq-qty" type="number" min={1} step={1} required value={quantity} onChange={e => { setQuantity(e.target.value); changed(); }} aria-describedby={overQuota ? 'rq-qty-warn' : undefined} />
          {overQuota && <p id="rq-qty-warn" className="gp2-tone-warning gp2-hint">More than the quota left this month. You can still submit; Management may approve less or the ledger will reject it.</p>}
          <fieldset className="gp2-radios"><legend>Priority</legend>
            {(['Routine', 'Urgent'] as const).map(p => <label key={p}><input type="radio" name="rq-priority" value={p} checked={priority === p} onChange={() => { setPriority(p); changed(); }} /> {p}</label>)}
          </fieldset>
          <label htmlFor="rq-code">Reason code</label>
          <select id="rq-code" required value={reasonCode} onChange={e => { setReasonCode(e.target.value); changed(); }}>
            <option value="">Choose a reason…</option>
            {codes.data?.items.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
          </select>
          <label htmlFor="rq-reason">Details</label>
          <textarea id="rq-reason" rows={3} required minLength={min ?? 1} maxLength={2000} value={reason} onChange={e => { setReason(e.target.value); changed(); }} aria-describedby="rq-reason-count" />
          <p id="rq-reason-count" className={tooShort(reason, min) ? 'gp2-hint gp2-muted' : 'gp2-hint gp2-tone-success'}>{min === null ? `${reason.trim().length} characters, minimum checked by the server` : `${reason.trim().length} / at least ${min} characters`}</p>
          <div className="gp2-actions">
            <button type="submit" className="gp2-btn gp2-btn-primary" disabled={run.sending || open || done || tooShort(reason, min)}>{run.sending ? 'Submitting…' : 'Submit request'}</button>
            <Link to="/portal/unit/requests" className="gp2-btn gp2-btn-secondary">Back to my requests</Link>
          </div>
        </form>
        {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
        {(run.sending || run.operation) && <OperationStatusCard title="Submit request" operation={run.operation} sending={run.sending}
          onAction={a => { if (a === 'edit-new' || a === 'try-again-new' || a === 'submit-new') run.startNew(); }} />}
        {done && requestId && <div className="gp2-actions"><button type="button" className="gp2-btn gp2-btn-primary" onClick={() => navigate(`/portal/unit/requests/${requestId}`)}>Open {requestId}</button></div>}
      </section>
    </>
  );
}

// ---- U-02 My Requests -------------------------------------------------------------------------------------------------

export function RequestsTable({ items, base, caption, showUnit }: { items: RequestView[]; base: string; caption: string; showUnit?: boolean }) {
  if (items.length === 0) return <p className="gp2-empty">No requests.</p>;
  return (
    <TableRegion label={caption}><table className="gp2-table" data-testid="requests-table">
      <caption className="gp2-sr">{caption}</caption>
      <thead><tr><th scope="col">Request</th>{showUnit && <th scope="col">Unit</th>}<th scope="col">Part</th><th scope="col">Status</th><th scope="col">Requested</th><th scope="col">Approved</th><th scope="col">Received</th><th scope="col">Outstanding</th><th scope="col">Date</th></tr></thead>
      <tbody>
        {items.map(r => {
          const p = progress(r);
          return <tr key={r.requestId}>
            <td><Link to={`${base}/${r.requestId}`}>{r.requestId}</Link>{r.priority === 'Urgent' && <span className="gp2-badge gp2-tone-warning">Urgent</span>}</td>
            {showUnit && <td>{r.unitId}</td>}
            <td>{r.partId} · {r.partName}</td><td>{statusLabel(r)}</td><td>{r.requestedQty}</td><td>{p.approved ?? '—'}</td><td>{p.received}</td><td>{p.outstanding ?? '—'}</td><td>{fmtDate(r.requestedAt)}</td>
          </tr>;
        })}
      </tbody>
    </table></TableRegion>
  );
}

export function MyRequests() {
  const { user, events } = usePortal();
  const list = useLoad(requestsApi.mine, events);
  const controls = useListToolbar(list.data, { search: r => [r.requestId, r.partId, r.partName], orderBy: r => r.requestedAt, filters: requestFilters });
  return (
    <>
      <div className="gp2-title gp2-title-row">
        <div><h1>My requests</h1><p className="gp2-muted">Requests of {user.scope.unit}. Status and quantities come from the ledger.</p></div>
        {hasRole(user, 'Requester') && <Link to="/portal/unit/requests/new" className="gp2-btn gp2-btn-primary">New request</Link>}
      </div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">
        {controls.toolbar}
        {list.data ? <RequestsTable items={controls.rows} base="/portal/unit/requests" caption="My requests" /> : <p className="gp2-muted">Loading…</p>}
      </section>
    </>
  );
}

// ---- U-03 Request Detail + U-04 Cancel ----------------------------------------------------------------------------------

export function RequestDetailView({ portal, r, children }: { portal: Portal; r: RequestDetail; children?: React.ReactNode }) {
  return (
    <>
      <div className="gp2-title"><h1>{r.requestId}</h1><p className="gp2-muted"><Status r={r} /> · ledger block {r.ledger.block}</p></div>
      <section className="gp2-panel" aria-labelledby="qty-title"><h2 id="qty-title">Quantities</h2><QuantityBar approvedQty={r.approvedQty} quantities={r.quantities} />
        {r.pendingAction && <p className="gp2-note">{pendingLabel(r.pendingAction)}{r.pendingCancelQty ? `: ${r.pendingCancelQty}` : ''}. Waiting for Management.</p>}
      </section>
      <section className="gp2-panel" aria-labelledby="facts-title"><h2 id="facts-title">Request</h2><RequestFacts r={r} /></section>
      {children}
      <section className="gp2-panel" aria-labelledby="tl-title"><h2 id="tl-title">Timeline</h2><p className="gp2-muted" data-testid="timeline-source">Operation outcomes recorded in the Wethaq database, not read from the ledger.</p><Timeline items={r.timeline} />
        {portal === 'unit' && (r.quantities?.unallocated ?? 0) > 0 && <div className="gp2-linked-orders"><h3>Linked purchase orders</h3>{r.purchaseOrders?.length ? <ul className="gp2-list">{r.purchaseOrders.map(o => <li key={o.poId}><strong>{o.poId}</strong> · {o.status} · {o.expectedDate ? `Expected: ${o.expectedDate}` : 'No date yet'}</li>)}</ul> : <p>No purchase order yet</p>}</div>}
      </section>
      <section className="gp2-panel" aria-labelledby="ship-title"><h2 id="ship-title">Shipments</h2><RequestShipments items={r.shipments} portal={portal === 'unit' ? 'unit' : 'ops'} /></section>
      <VerifyPanel portal={portal} requestId={r.requestId} />
      {portal === 'ops' && <HistoryForRoles requestId={r.requestId} />}
    </>
  );
}

/** The history read is for Management and Auditor (the route refuses others). */
function HistoryForRoles({ requestId }: { requestId: string }) {
  const { user } = usePortal();
  return hasRole(user, 'Management', 'Auditor') ? <LedgerHistoryPanel key={requestId} requestId={requestId} /> : null;
}

export function UnitRequestDetail() {
  const { id } = useParams();
  const { user, events } = usePortal();
  const d = useLoad(() => requestsApi.unitDetail(id!), events, [id]);
  if (d.error?.status === 404) return <NotAvailable />;
  if (d.error) return <ErrorBanner status={d.error.status} body={d.error.body} onRefresh={() => void d.reload()} />;
  if (!d.data) return <p className="gp2-muted" role="status">Loading…</p>;
  return <RequestDetailView portal="unit" r={d.data}>{hasRole(user, 'Requester') && <CancelPanel r={d.data} />}</RequestDetailView>;
}

function CancelPanel({ r }: { r: RequestView }) {
  const { events } = usePortal();
  const run = useOperation('unit', events);
  const [reason, setReason] = useState(''); const [quantity, setQuantity] = useState('');
  const opt = cancelOptions(r);
  const min = useMinChars();   // F-11: the server's min_reason_chars, not a fixed 15
  if (opt.mode === 'none' && !run.operation) return null;
  const open = !!run.operation && OPEN_STATES.includes(run.operation.state);
  const n = Number(quantity);
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (opt.mode === 'direct') void run.submit(`/unit/requests/${encodeURIComponent(r.requestId)}/cancel`, { reason });
    else void run.submit(`/unit/requests/${encodeURIComponent(r.requestId)}/cancellation-requests`, { quantity: n, reason });
  };
  const title = opt.mode === 'direct' ? 'Cancel request' : 'Request cancellation';
  return (
    <section className="gp2-panel" aria-labelledby="cancel-title">
      <h2 id="cancel-title">{title}</h2>
      <p className="gp2-muted">{opt.mode === 'direct' ? 'Not decided yet: the request is cancelled at once.' : `Management decides. You can ask to cancel up to ${opt.max} (waiting for stock + reserved).`}</p>
      <form className="gp2-form" onSubmit={submit}>
        {opt.mode === 'request' && <>
          <label htmlFor="cx-qty">Quantity to cancel</label>
          <input id="cx-qty" type="number" min={1} max={opt.max} step={1} required value={quantity} onChange={e => { setQuantity(e.target.value); changed(); }} />
        </>}
        <label htmlFor="cx-reason">Reason</label>
        <textarea id="cx-reason" rows={2} required minLength={min ?? 1} value={reason} onChange={e => { setReason(e.target.value); changed(); }} />
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-danger" disabled={run.sending || open || run.operation?.state === 'committed' || tooShort(reason, min)}>{run.sending ? 'Submitting…' : title}</button></div>
      </form>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title={title} operation={run.operation} sending={run.sending} onAction={a => { if (a !== 'check' && a !== 'open') run.startNew(); }} />}
    </section>
  );
}
