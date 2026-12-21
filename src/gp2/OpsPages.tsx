/**
 * Operations portal, Phase 01 (UI/UX V1): M-01 Approvals queue, M-02 Review & Decide (RuleChecklist,
 * RepeatWarningPanel), M-03 Cancellation decisions, M-06 Policies & quotas, M-07 Settings & reason codes,
 * W-01 Inventory (opening stock), and the request detail for Operations roles. W-02..W-04: FulfilmentPages.tsx.
 */
import { MIN_REASON_EVENT, tooShort } from './reasonRule';
import React, { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { PortalApiError } from './api';
import { ErrorBanner, NotAvailable, OperationStatusCard, useListToolbar, TableRegion } from './components';
import { hasRole, useMinChars, usePortal } from './context';
import { OPEN_STATES, type ApiErrorBody } from './operation';
import { RequestDetailView, RequestFacts, RequestsTable } from './RequestPages';
import { SettlePanel } from './DeliveryPages';
import {
  approvalProblems, fmtDate, requestsApi, statusLabel, useLoad,
  type Policy, type RepeatWarning, type RequestView, type Review, type RuleResult, type StockRow
} from './requests';
import { useOperation, type OperationRun } from './useOperation';

const resetOn = (run: OperationRun) => (a: string) => { if (a === 'edit-new' || a === 'try-again-new' || a === 'submit-new') run.startNew(); };
const isOpen = (run: OperationRun) => !!run.operation && OPEN_STATES.includes(run.operation.state);
const Loading = () => <p className="gp2-muted" role="status">Loading…</p>;

// ---- M-01 Approvals queue -----------------------------------------------------------------------------------------------

export function ApprovalsQueue() {
  const { events } = usePortal();
  const list = useLoad(() => requestsApi.opsList({ status: 'Submitted' }), events);
  const controls = useListToolbar(list.data, { search: r => [r.requestId,r.unitId,r.partId,r.partName,r.priority], orderBy: r => r.requestedAt, initialOrder: 'Oldest' });
  return (
    <>
      <div className="gp2-title"><h1>Approvals</h1><p className="gp2-muted">Submitted requests. Open one to review and decide.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No requests are waiting for a decision.</p> : (
          <TableRegion label="Approvals table"><table className="gp2-table" data-testid="approvals-table">
            <caption className="gp2-sr">Requests waiting for approval</caption>
            <thead><tr><th scope="col">Request</th><th scope="col">Unit</th><th scope="col">Part</th><th scope="col">Quantity</th><th scope="col">Priority</th><th scope="col">Requested</th><th scope="col">Action</th></tr></thead>
            <tbody>{controls.rows.map(r => <tr key={r.requestId}>
              <td>{r.requestId}</td><td>{r.unitId}</td><td>{r.partId} · {r.partName}</td><td>{r.requestedQty}</td>
              <td>{r.priority === 'Urgent' ? <span className="gp2-badge gp2-tone-warning">Urgent</span> : 'Routine'}</td><td>{fmtDate(r.requestedAt)}</td>
              <td><Link to={`/portal/ops/approvals/${r.requestId}`} className="gp2-btn gp2-btn-secondary">Review</Link></td>
            </tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

// ---- M-02 Review & Decide -----------------------------------------------------------------------------------------------

export function RuleChecklist({ rules }: { rules: RuleResult[] }) {
  return (
    <ul className="gp2-rules" data-testid="rule-checklist">
      {rules.map(r => {
        const Icon = r.ok ? CheckCircle2 : r.informational ? Info : XCircle;
        const tone = r.ok ? 'success' : r.informational ? 'warning' : 'danger';
        return <li key={r.rule} className={`gp2-tone-${tone}`}><Icon size={16} aria-hidden="true" /><span>{r.rule}</span>
          <span className="gp2-sr">{r.ok ? 'passes' : r.informational ? 'information' : 'fails'}</span>
          {r.detail && <span className="gp2-rule-detail">{Object.entries(r.detail).map(([k, v]) => `${k}: ${v}`).join(' · ')}</span>}
        </li>;
      })}
    </ul>
  );
}

export function RepeatWarningPanel({ warning, acknowledged, onAcknowledge, reason, onReason }: { warning: RepeatWarning; acknowledged: boolean; onAcknowledge(v: boolean): void; reason: string; onReason(v: string): void }) {
  if (!warning.required) return null;
  return (
    <section className="gp2-card gp2-tone-warning" aria-labelledby="rw-title" data-testid="repeat-warning">
      <div className="gp2-card-head"><AlertTriangle size={18} aria-hidden="true" /><strong id="rw-title">Repeat request warning (FR-RQ-05)</strong></div>
      <p>This unit requested the same part in the last {warning.days} days:</p>
      <ul>{warning.prior.map(p => <li key={p.requestId}>{p.requestId} · {p.requestedQty} · {p.status} · {fmtDate(p.requestedAt)}</li>)}</ul>
      <label className="gp2-check"><input type="checkbox" checked={acknowledged} onChange={e => onAcknowledge(e.target.checked)} /> I have read the warning and still approve</label>
      <label htmlFor="rw-reason">Reason for approving despite the warning</label>
      <textarea id="rw-reason" rows={2} value={reason} onChange={e => onReason(e.target.value)} />
    </section>
  );
}

export function ReviewDecide() {
  const { id } = useParams();
  const { user, events } = usePortal();
  const review = useLoad(() => requestsApi.review(id!), events, [id]);
  // Once a decision is sent the panel stays, so its status card is still shown after the request leaves Submitted.
  const [started, setStarted] = useState(false);
  if (review.error?.status === 404) return <NotAvailable />;
  if (review.error) return <ErrorBanner status={review.error.status} body={review.error.body} onRefresh={() => void review.reload()} />;
  if (!review.data) return <Loading />;
  const v = review.data; const r = v.request;
  return (
    <>
      <div className="gp2-title"><h1>Review {r.requestId}</h1><p className="gp2-muted">{statusLabel(r)} · the ledger checks every rule again when you decide.</p></div>
      <div className="gp2-grid">
        <section className="gp2-panel" aria-labelledby="rv-req"><h2 id="rv-req">1 · Request and reason</h2><RequestFacts r={r} /></section>
        <section className="gp2-panel" aria-labelledby="rv-quota"><h2 id="rv-quota">2 · Eligibility and quota</h2>
          <p data-testid="review-quota">Quota {v.quota.month}: <strong>{v.quota.remaining}</strong> left of {v.quota.monthlyQuota} (used {v.quota.used}).</p>
          <h2 id="rv-stock">5 · Stock at {v.stock.warehouseId}</h2>
          <p data-testid="review-stock">On hand {v.stock.onHand} · reserved {v.stock.reserved} · <strong>available {v.stock.available}</strong> · waiting requests {v.stock.waitingRequests}</p>
          {v.stock.available < r.requestedQty && <p className="gp2-hint gp2-tone-warning">Not enough stock to reserve all of it now. The rest waits in FIFO order and a purchase need is raised.</p>}
        </section>
      </div>
      <section className="gp2-panel" aria-labelledby="rv-hist"><h2 id="rv-hist">3 · Unit history for this part</h2>
        <RequestsTable items={v.history} base="/portal/ops/requests" caption="Earlier requests of this unit for this part" />
      </section>
      <section className="gp2-panel" aria-labelledby="rv-rules"><h2 id="rv-rules">4 · Rules</h2><RuleChecklist rules={v.rules} /></section>
      {(r.status === 'Submitted' || started) && hasRole(user, 'Management') ? <DecisionPanel review={v} onStarted={() => setStarted(true)} /> : <p className="gp2-note">This request is no longer waiting for a decision.</p>}
    </>
  );
}

function DecisionPanel({ review, onStarted }: { review: Review; onStarted(): void }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const r = review.request;
  const approve = useOperation('ops', events);
  const reject = useOperation('ops', events);
  const [approvedQty, setApprovedQty] = useState(String(r.requestedQty)); const [reductionReason, setReductionReason] = useState('');
  const [ack, setAck] = useState(false); const [warningReason, setWarningReason] = useState(''); const [rejectReason, setRejectReason] = useState('');
  const [shown, setShown] = useState(false);
  const n = Number(approvedQty);
  const problems = approvalProblems({ requestedQty: r.requestedQty, approvedQty: n, reductionReason, warningRequired: review.repeatWarning.required, acknowledged: ack, warningReason, minChars });
  const busy = approve.sending || reject.sending || isOpen(approve) || isOpen(reject) || approve.operation?.state === 'committed' || reject.operation?.state === 'committed';
  const changed = () => { if (approve.operation || approve.error) approve.inputsChanged(); };
  const doApprove = (e: React.FormEvent) => {
    e.preventDefault(); setShown(true);
    if (problems.length) return;
    onStarted();
    void approve.submit(`/ops/requests/${encodeURIComponent(r.requestId)}/approval`, {
      approvedQty: n, ...(n < r.requestedQty ? { reductionReason } : {}),
      acknowledgeRepeatWarning: review.repeatWarning.required ? ack : false, ...(review.repeatWarning.required ? { repeatWarningReason: warningReason } : {})
    });
  };
  const doReject = (e: React.FormEvent) => { e.preventDefault(); onStarted(); void reject.submit(`/ops/requests/${encodeURIComponent(r.requestId)}/rejection`, { reason: rejectReason }); };
  return (
    <section className="gp2-panel" aria-labelledby="rv-decide">
      <h2 id="rv-decide">6 · Decide</h2>
      <RepeatWarningPanel warning={review.repeatWarning} acknowledged={ack} onAcknowledge={v => { setAck(v); changed(); }} reason={warningReason} onReason={v => { setWarningReason(v); changed(); }} />
      <div className="gp2-grid">
        <form className="gp2-form" onSubmit={doApprove} aria-label="Approve">
          <label htmlFor="ap-qty">Approved quantity (requested {r.requestedQty})</label>
          <input id="ap-qty" type="number" min={1} max={r.requestedQty} step={1} value={approvedQty} onChange={e => { setApprovedQty(e.target.value); changed(); }} />
          {n < r.requestedQty && <>
            <label htmlFor="ap-red">Reason for the reduction</label>
            <textarea id="ap-red" rows={2} value={reductionReason} onChange={e => { setReductionReason(e.target.value); changed(); }} />
          </>}
          {shown && problems.length > 0 && <ul className="gp2-inline-error" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
          <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy}>{approve.sending ? 'Submitting…' : 'Approve'}</button></div>
        </form>
        <form className="gp2-form" onSubmit={doReject} aria-label="Reject">
          <label htmlFor="rj-reason">Reason for rejection</label>
          <textarea id="rj-reason" rows={3} required minLength={minChars ?? 1} value={rejectReason} onChange={e => { setRejectReason(e.target.value); if (reject.operation || reject.error) reject.inputsChanged(); }} />
          <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-danger" disabled={busy || tooShort(rejectReason, minChars)}>{reject.sending ? 'Submitting…' : 'Reject'}</button></div>
        </form>
      </div>
      {approve.error && !approve.operation && <ErrorBanner status={approve.error.status} body={approve.error.body} />}
      {reject.error && !reject.operation && <ErrorBanner status={reject.error.status} body={reject.error.body} />}
      {(approve.sending || approve.operation) && <OperationStatusCard title="Approve" operation={approve.operation} sending={approve.sending} onAction={resetOn(approve)} />}
      {(reject.sending || reject.operation) && <OperationStatusCard title="Reject" operation={reject.operation} sending={reject.sending} onAction={resetOn(reject)} />}
      {r.status !== 'Submitted' && <p className="gp2-actions"><Link to={`/portal/ops/requests/${r.requestId}`} className="gp2-btn gp2-btn-secondary">Open {r.requestId}</Link><Link to="/portal/ops/approvals" className="gp2-btn gp2-btn-secondary">Back to approvals</Link></p>}
    </section>
  );
}

// ---- M-03 Cancellation decisions ------------------------------------------------------------------------------------------

export function CancellationDecisions() {
  const { events } = usePortal();
  const list = useLoad(() => requestsApi.opsList({ pendingAction: 'true' }), events);
  // An item stays on screen after its decision is sent, so its status card is not lost when it leaves the list.
  const [kept, setKept] = useState<Record<string, RequestView>>({});
  const items = list.data ? [...list.data, ...Object.values(kept).filter(k => !list.data!.some(r => r.requestId === k.requestId))] : null;
  const controls = useListToolbar(items && Object.assign(items, { truncated: list.data?.truncated }), { search: r => [r.requestId,r.partId,r.partName,r.unitId], orderBy: r => r.requestedAt });
  // Keep the operation cards visible even if the filtered list changes after a decision.
  const visible = [...controls.rows, ...Object.values(kept).filter(k => !controls.rows.some(r => r.requestId === k.requestId))];
  return (
    <>
      <div className="gp2-title"><h1>Cancellation decisions</h1><p className="gp2-muted">Requests whose unit asked to cancel part of an approved quantity.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}</section>
      {!items ? <Loading /> : visible.length === 0 ? <section className="gp2-panel"><p className="gp2-empty">No cancellation requests.</p></section>
        : visible.map(r => <CancellationDecision key={r.requestId} r={r} onStarted={() => setKept(k => ({ ...k, [r.requestId]: r }))} />)}
    </>
  );
}

function CancellationDecision({ r, onStarted }: { r: RequestView; onStarted(): void }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [reason, setReason] = useState('');
  const decide = (approve: boolean) => { onStarted(); void run.submit(`/ops/requests/${encodeURIComponent(r.requestId)}/cancellation-decision`, { approve, reason }); };
  const disabled = run.sending || isOpen(run) || run.operation?.state === 'committed' || tooShort(reason, minChars);
  return (
    <section className="gp2-panel" aria-labelledby={`cx-${r.requestId}`} data-testid="cancellation-item">
      <h2 id={`cx-${r.requestId}`}><Link to={`/portal/ops/requests/${r.requestId}`}>{r.requestId}</Link> · {r.unitId} · {r.partId}</h2>
      <p>Asks to cancel <strong>{r.pendingCancelQty}</strong> of {r.approvedQty} approved (waiting {r.quantities?.unallocated ?? 0}, reserved {r.quantities?.reserved ?? 0}).</p>
      <label htmlFor={`cx-r-${r.requestId}`}>Reason for the decision</label>
      <textarea id={`cx-r-${r.requestId}`} rows={2} value={reason} onChange={e => { setReason(e.target.value); if (run.operation || run.error) run.inputsChanged(); }} />
      <div className="gp2-actions">
        <button type="button" className="gp2-btn gp2-btn-primary" disabled={disabled} onClick={() => decide(true)}>Approve cancellation</button>
        <button type="button" className="gp2-btn gp2-btn-danger" disabled={disabled} onClick={() => decide(false)}>Refuse cancellation</button>
      </div>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title="Cancellation decision" operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </section>
  );
}

export function OpsRequestDetail() {
  const { id } = useParams();
  const { user, events } = usePortal();
  const d = useLoad(() => requestsApi.opsDetail(id!), events, [id]);
  const settled = useRef(new Set<string>());
  if ((d.data?.quantities?.unallocated ?? 0) > 0 && hasRole(user, 'Management')) settled.current.add(id!);   // keeps the outcome card after the change (M-08)
  const showSettle = settled.current.has(id!);
  if (d.error?.status === 404) return <NotAvailable />;
  if (d.error) return <ErrorBanner status={d.error.status} body={d.error.body} onRefresh={() => void d.reload()} />;
  if (!d.data) return <Loading />;
  return <RequestDetailView portal="ops" r={d.data}>
    {d.data.status === 'Submitted' && hasRole(user, 'Management') && <p className="gp2-actions"><Link to={`/portal/ops/approvals/${d.data.requestId}`} className="gp2-btn gp2-btn-primary">Review and decide</Link></p>}
    {showSettle && <SettlePanel requestId={d.data.requestId} unallocated={d.data.quantities?.unallocated ?? 0} />}
  </RequestDetailView>;
}

// ---- M-06 Policies & quotas ---------------------------------------------------------------------------------------------

export function Policies() {
  const { user, events } = usePortal();
  const list = useLoad(requestsApi.policies, events);
  const [editing, setEditing] = useState<Partial<Policy> | null>(null);
  const manage = hasRole(user, 'Management');
  return (
    <>
      <div className="gp2-title gp2-title-row">
        <div><h1>Policies and quotas</h1><p className="gp2-muted">Which unit may request which part, and how many a month. A change is recorded on the ledger (SetPolicy).</p></div>
        {manage && <button type="button" className="gp2-btn gp2-btn-primary" onClick={() => setEditing({ authorized: true, monthlyQuota: 10, validFrom: new Date().toISOString().slice(0, 10) })}>New policy</button>}
      </div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      {editing && <PolicyForm key={`${editing.unitId}/${editing.partId}`} initial={editing} onClose={() => setEditing(null)} />}
      <section className="gp2-panel">
        {!list.data ? <Loading /> : list.data.length === 0 ? <p className="gp2-empty">No policies yet.</p> : (
          <TableRegion label="Policies by unit and part table"><table className="gp2-table" data-testid="policies-table">
            <caption className="gp2-sr">Policies by unit and part</caption>
            <thead><tr><th scope="col">Unit</th><th scope="col">Part</th><th scope="col">Authorized</th><th scope="col">Monthly quota</th><th scope="col">Valid</th>{manage && <th scope="col">Action</th>}</tr></thead>
            <tbody>{list.data.map(p => <tr key={`${p.unitId}/${p.partId}`}>
              <td>{p.unitId} · {p.unitName}</td><td>{p.partId} · {p.partName}</td><td>{p.authorized ? 'Yes' : 'No'}</td><td>{p.monthlyQuota}</td><td>{p.validFrom} → {p.validTo ?? 'open'}</td>
              {manage && <td><button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => setEditing(p)}>Edit</button></td>}
            </tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

function PolicyForm({ initial, onClose }: { initial: Partial<Policy>; onClose(): void }) {
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const isNew = !initial.unitId;
  const [f, setF] = useState({ unitId: initial.unitId ?? '', partId: initial.partId ?? '', authorized: initial.authorized ?? true, monthlyQuota: String(initial.monthlyQuota ?? 0), validFrom: initial.validFrom ?? '', validTo: initial.validTo ?? '' });
  const set = (k: keyof typeof f, v: string | boolean) => { setF(x => ({ ...x, [k]: v })); if (run.operation || run.error) run.inputsChanged(); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run.submit(`/ops/policies/${encodeURIComponent(f.unitId)}/${encodeURIComponent(f.partId)}`, { authorized: f.authorized, monthlyQuota: Number(f.monthlyQuota), validFrom: f.validFrom, validTo: f.validTo || null }, 'PUT');
  };
  return (
    <section className="gp2-panel" aria-labelledby="pol-title">
      <h2 id="pol-title">{isNew ? 'New policy' : `Edit ${initial.unitId} · ${initial.partId}`}</h2>
      <form className="gp2-form gp2-form-grid" onSubmit={submit}>
        <label htmlFor="pol-unit">Unit</label><input id="pol-unit" required readOnly={!isNew} value={f.unitId} onChange={e => set('unitId', e.target.value)} placeholder="LOC-DS" />
        <label htmlFor="pol-part">Part</label><input id="pol-part" required readOnly={!isNew} value={f.partId} onChange={e => set('partId', e.target.value)} placeholder="SP-001" />
        <label className="gp2-check"><input type="checkbox" checked={f.authorized} onChange={e => set('authorized', e.target.checked)} /> Authorized</label><span />
        <label htmlFor="pol-quota">Monthly quota</label><input id="pol-quota" type="number" min={0} step={1} required value={f.monthlyQuota} onChange={e => set('monthlyQuota', e.target.value)} />
        <label htmlFor="pol-from">Valid from</label><input id="pol-from" type="date" required value={f.validFrom} onChange={e => set('validFrom', e.target.value)} />
        <label htmlFor="pol-to">Valid to (optional)</label><input id="pol-to" type="date" value={f.validTo} onChange={e => set('validTo', e.target.value)} />
        <div className="gp2-actions">
          <button type="submit" className="gp2-btn gp2-btn-primary" disabled={run.sending || isOpen(run) || run.operation?.state === 'committed'}>{run.sending ? 'Submitting…' : 'Save policy'}</button>
          <button type="button" className="gp2-btn gp2-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </form>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title="Set policy" operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </section>
  );
}

// ---- M-07 Settings & reason codes -----------------------------------------------------------------------------------------

const SETTING_LABEL: Record<string, string> = {
  repeat_warning_days: 'Repeat warning window (days)', min_reason_chars: 'Minimum reason length (characters)', quota_timezone: 'Quota month time zone',
  forecast_max_age_days: 'Forecast results usable for (days)', default_lead_days: 'Default supplier lead time (days)',
  warm_up_months: 'Forecast warm-up period (months)', warm_up_gamma: 'Forecast warm-up weight (gamma)'
};

export function Settings() {
  const { user, events } = usePortal();
  const settings = useLoad(requestsApi.settings, events);
  const codes = useLoad(requestsApi.opsReasonCodes, events);
  const manage = hasRole(user, 'Management');
  return (
    <>
      <div className="gp2-title"><h1>Settings and reason codes</h1><p className="gp2-muted">System settings are saved in the database and audited; they are not ledger records. The warehouse is a ledger setting.</p></div>
      {settings.error && <ErrorBanner status={settings.error.status} body={settings.error.body} />}
      <section className="gp2-panel" aria-labelledby="set-title"><h2 id="set-title">System settings</h2>
        {!settings.data ? <Loading /> : <TableRegion label="System settings table"><table className="gp2-table"><caption className="gp2-sr">System settings</caption>
          <thead><tr><th scope="col">Setting</th><th scope="col">Value</th><th scope="col">Updated</th></tr></thead>
          <tbody>{settings.data.map(s => <tr key={s.key}><th scope="row">{SETTING_LABEL[s.key] ?? s.key}</th>
            <td>{manage && s.editable && typeof s.value === 'number' ? <SettingEditor k={s.key} value={s.value} onSaved={() => void settings.reload()} /> : <>{String(s.value)}{manage && !s.editable && <span className="gp2-hint gp2-muted"> · read-only</span>}</>}</td><td>{fmtDate(s.updatedAt)}</td></tr>)}</tbody>
        </table></TableRegion>}
      </section>
      {manage && <WarehouseSetting />}
      <section className="gp2-panel" aria-labelledby="rc-title"><h2 id="rc-title">Reason codes</h2>
        {codes.error && <ErrorBanner status={codes.error.status} body={codes.error.body} />}
        {!codes.data ? <Loading /> : <ReasonCodes items={codes.data} manage={manage} reload={() => void codes.reload()} />}
      </section>
    </>
  );
}

function useDirect() {
  const [error, setError] = useState<{ status: number; body?: ApiErrorBody } | null>(null); const [busy, setBusy] = useState(false); const [saved, setSaved] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null); setSaved(false);
    try { await fn(); setSaved(true); } catch (err) { setError(err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 }); } finally { setBusy(false); }
  };
  return { error, busy, saved, run };
}

function SettingEditor({ k, value, onSaved }: { k: string; value: number; onSaved(): void }) {
  const [v, setV] = useState(String(value)); const d = useDirect();
  return <form className="gp2-inline-form" onSubmit={e => { e.preventDefault(); void d.run(() => requestsApi.putSetting(k, Number(v)).then(r => { if (k === 'min_reason_chars') window.dispatchEvent(new CustomEvent(MIN_REASON_EVENT, { detail: r.value })); onSaved(); })); }}>
    <label className="gp2-sr" htmlFor={`set-${k}`}>{SETTING_LABEL[k] ?? k}</label>
    <input id={`set-${k}`} type="number" step={1} value={v} onChange={e => setV(e.target.value)} />
    <button type="submit" className="gp2-btn gp2-btn-secondary" disabled={d.busy || v === String(value)}>Save</button>
    {d.saved && <span className="gp2-tone-success gp2-hint" role="status">Saved</span>}
    {d.error && <ErrorBanner status={d.error.status} body={d.error.body} />}
  </form>;
}

function WarehouseSetting() {
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [v, setV] = useState('LOC-CW');
  return (
    <section className="gp2-panel" aria-labelledby="wh-title"><h2 id="wh-title">Central warehouse (ledger setting)</h2>
      <p className="gp2-muted">Requests are served from this warehouse. Recorded on the ledger (SetConfig warehouse_id).</p>
      <form className="gp2-inline-form" onSubmit={e => { e.preventDefault(); void run.submit('/ops/ledger-config/warehouse_id', { value: v }, 'PUT'); }}>
        <label htmlFor="wh-id">Warehouse location</label>
        <input id="wh-id" value={v} onChange={e => { setV(e.target.value); if (run.operation || run.error) run.inputsChanged(); }} />
        <button type="submit" className="gp2-btn gp2-btn-secondary" disabled={run.sending || isOpen(run)}>Set warehouse</button>
      </form>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title="Set warehouse" operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </section>
  );
}

function ReasonCodes({ items, manage, reload }: { items: { code: string; label: string; labelAr?: string; active?: boolean }[]; manage: boolean; reload(): void }) {
  const d = useDirect();
  const [code, setCode] = useState(''); const [label, setLabel] = useState('');
  return (
    <>
      <TableRegion label="Reason codes table"><table className="gp2-table" data-testid="reason-codes"><caption className="gp2-sr">Reason codes</caption>
        <thead><tr><th scope="col">Code</th><th scope="col">Label</th><th scope="col">Active</th>{manage && <th scope="col">Action</th>}</tr></thead>
        <tbody>{items.map(c => <tr key={c.code}><td><code>{c.code}</code></td><td>{c.label}</td><td>{c.active ? 'Yes' : 'No'}</td>
          {manage && <td><button type="button" className="gp2-btn gp2-btn-secondary" disabled={d.busy} onClick={() => void d.run(() => requestsApi.patchReasonCode(c.code, { active: !c.active }).then(reload))}>{c.active ? 'Deactivate' : 'Activate'}</button></td>}</tr>)}</tbody>
      </table></TableRegion>
      {manage && <form className="gp2-inline-form" onSubmit={e => { e.preventDefault(); void d.run(() => requestsApi.addReasonCode({ code, label }).then(() => { setCode(''); setLabel(''); reload(); })); }}>
        <label htmlFor="rc-code">New code</label><input id="rc-code" required pattern="[A-Z][A-Z0-9_]{2,39}" value={code} onChange={e => setCode(e.target.value.toUpperCase())} />
        <label htmlFor="rc-label">Label</label><input id="rc-label" required value={label} onChange={e => setLabel(e.target.value)} />
        <button type="submit" className="gp2-btn gp2-btn-secondary" disabled={d.busy}>Add</button>
      </form>}
      {d.error && <ErrorBanner status={d.error.status} body={d.error.body} />}
    </>
  );
}

// ---- W-01 Inventory and opening stock --------------------------------------------------------------

export function Inventory() {
  const { user, events } = usePortal();
  const list = useLoad(requestsApi.inventory, events);
  return (
    <>
      <div className="gp2-title"><h1>Inventory</h1><p className="gp2-muted">Stock as recorded on the ledger. Available = on hand − reserved. Inventory position = on hand + on order − reserved − shortfall.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      {/* The stock table is wider than the page: the panel scrolls, so it takes keyboard focus (WCAG 2.1.1). */}
      <section className="gp2-panel" tabIndex={0} role="region" aria-label="Stock table">
        {!list.data ? <Loading /> : list.data.length === 0 ? <p className="gp2-empty">No stock recorded yet. Register the opening stock first.</p> : <StockTable items={list.data} />}
      </section>
      {hasRole(user, 'Warehouse') && <OpeningStockForm />}
    </>
  );
}

function StockTable({ items }: { items: StockRow[] }) {
  return (
    <TableRegion label="Stock by part and location table"><table className="gp2-table" data-testid="inventory-table"><caption className="gp2-sr">Stock by part and location</caption>
      <thead><tr><th scope="col">Part</th><th scope="col">Location</th><th scope="col">On hand</th><th scope="col">Reserved</th><th scope="col">Available</th><th scope="col">In transit</th><th scope="col">Waiting requests</th><th scope="col">Shortfall</th><th scope="col">On order</th><th scope="col">Inventory position</th><th scope="col">Quarantined</th><th scope="col">Opening</th></tr></thead>
      <tbody>{items.map(s => <tr key={`${s.partId}/${s.locationId}`}>
        <td>{s.partId} · {s.name}{s.serialized && <span className="gp2-badge">Serialized</span>}</td><td>{s.locationId}</td><td>{s.onHand}</td><td>{s.reserved}</td><td><strong>{s.available}</strong></td>
        <td>{s.inTransit}</td><td>{s.waitingRequests}{s.allocationPending && <span className="gp2-badge">Allocation pending</span>}</td>
        <td>{s.shortfall}</td><td>{s.onOrder}</td><td>{s.ip}</td><td>{s.quarantined}</td><td>{s.openingBalance ? `${s.openingBalance.qty} (opening balance)` : '—'}</td>
      </tr>)}</tbody>
    </table></TableRegion>
  );
}

function OpeningStockForm() {
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [f, setF] = useState({ partId: '', locationId: 'LOC-CW', onHand: '0', source: '', serials: '' });
  const set = (k: keyof typeof f, v: string) => { setF(x => ({ ...x, [k]: v })); if (run.operation || run.error) run.inputsChanged(); };
  const serials = useMemo(() => f.serials.split(/[\s,]+/).filter(Boolean), [f.serials]);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run.submit('/ops/inventory/opening-stock', { partId: f.partId, locationId: f.locationId, onHand: Number(f.onHand), source: f.source, ...(serials.length ? { serials } : {}) });
  };
  return (
    <section className="gp2-panel" aria-labelledby="os-title"><h2 id="os-title">Register opening stock</h2>
      <p className="gp2-muted">Once per part and location (CC-03). For a serialized part, list exactly one serial number per unit.</p>
      <form className="gp2-form gp2-form-grid" onSubmit={submit}>
        <label htmlFor="os-part">Part</label><input id="os-part" required value={f.partId} onChange={e => set('partId', e.target.value)} placeholder="SP-001" />
        <label htmlFor="os-loc">Location</label><input id="os-loc" required value={f.locationId} onChange={e => set('locationId', e.target.value)} />
        <label htmlFor="os-qty">On hand</label><input id="os-qty" type="number" min={0} step={1} required value={f.onHand} onChange={e => set('onHand', e.target.value)} />
        <label htmlFor="os-src">Source (count sheet, document)</label><input id="os-src" required minLength={5} value={f.source} onChange={e => set('source', e.target.value)} />
        <label htmlFor="os-ser">Serial numbers (serialized parts)</label><textarea id="os-ser" rows={2} value={f.serials} onChange={e => set('serials', e.target.value)} aria-describedby="os-ser-count" />
        <span id="os-ser-count" className="gp2-hint gp2-muted">{serials.length} serial numbers</span>
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={run.sending || isOpen(run) || run.operation?.state === 'committed'}>{run.sending ? 'Submitting…' : 'Register'}</button></div>
      </form>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title="Opening stock" operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </section>
  );
}
