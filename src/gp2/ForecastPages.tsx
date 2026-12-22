/**
 * Phase 05 screens (UI/UX V1): P-04 Forecasts (ForecastStatus per part, run a forecast), P-05 Forecast run (state,
 * parameters, sha256 checked again from the stored values) and W-07 Forecast alerts (IP against the expected demand
 * in the lead time, convert once to a purchase need). A forecast never approves or orders anything (BR-14).
 */
import { counterText } from './reasonRule';
import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PortalApiError } from './api';
import { ErrorBanner, NotAvailable, OperationStatusCard, TableRegion } from './components';
import { hasRole, useMinChars, usePortal } from './context';
import { OPEN_STATES, type ApiErrorBody } from './operation';
import { fmtDate, useLoad } from './requests';
import { REGIME_TEXT, STATUS_TEXT, convertBlocked, convertProblems, forecastApi, type ForecastAlert, type ForecastStatus } from './forecasting';
import { useOperation, type OperationRun } from './useOperation';

const Loading = () => <p className="gp2-muted" role="status">Loading…</p>;
const TONE: Record<ForecastStatus, string> = { valid: 'success', stale: 'warning', none: 'neutral' };
const resetOn = (run: OperationRun) => (a: string) => { if (a === 'edit-new' || a === 'try-again-new' || a === 'submit-new') run.startNew(); };

/** ForecastStatus (CR-17): valid, stale or none; none is never shown as a zero. */
export function ForecastStatusBadge({ status }: { status: ForecastStatus }) {
  return <span className="gp2-badge" title={STATUS_TEXT[status]}><span className={`gp2-dot gp2-tone-${TONE[status]}`} aria-hidden="true" />{status === 'none' ? 'No forecast' : status === 'stale' ? 'Stale' : 'Valid'}</span>;
}

/** Reloads every few seconds while cond holds (a run is computed outside the ledger, so no operation event follows it). */
function usePoll(cond: boolean, reload: () => unknown, ms = 4000) {
  useEffect(() => { if (!cond) return; const t = setInterval(() => void reload(), ms); return () => clearInterval(t); }, [cond, reload, ms]);
}

// ---- P-04 Forecasts ---------------------------------------------------------------------------------------------------

export function Forecasts() {
  const { user, events } = usePortal();
  const data = useLoad(() => forecastApi.forecasts(), events);
  const runs = useLoad(() => forecastApi.runs(), events);
  const active = runs.data?.find(r => r.state === 'queued' || r.state === 'running');
  usePoll(!!active, () => { void runs.reload(); void data.reload(); });
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<{ status: number; body?: ApiErrorBody } | null>(null);
  const start = async () => {
    setStarting(true); setStartError(null);
    try { await forecastApi.startRun(); await runs.reload(); }
    catch (err) { setStartError(err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 }); }
    finally { setStarting(false); }
  };
  const run = data.data?.run;
  return (
    <>
      <div className="gp2-title"><h1>Forecasts</h1><p className="gp2-muted">Monthly demand forecast per part from approved requests. A forecast only informs: it raises alerts that the warehouse may turn into a purchase need, which Management decides.</p></div>
      <section className="gp2-panel" aria-labelledby="run-title"><h2 id="run-title">Latest forecast</h2>
        {data.error && <ErrorBanner status={data.error.status} body={data.error.body} onRefresh={() => void data.reload()} />}
        {!data.data ? <Loading /> : !run ? <p className="gp2-empty" data-testid="forecast-run-none">No forecast has been computed yet.</p> : (
          <dl className="gp2-facts" data-testid="forecast-run">
            <dt>Run</dt><dd><Link to={`/portal/ops/forecasts/runs/${run.runId}`}>{run.runId}</Link> <ForecastStatusBadge status={run.status} /></dd>
            <dt>Finished</dt><dd>{fmtDate(run.finishedAt)} (valid for {run.maxAgeDays} days)</dd>
            <dt>Demand up to</dt><dd>{run.dataCutoff}</dd>
            <dt>SHA-256</dt><dd><code>{run.sha256}</code></dd>
          </dl>
        )}
        {hasRole(user, 'Warehouse', 'Procurement') && (
          <div className="gp2-actions">
            <button type="button" className="gp2-btn gp2-btn-primary" disabled={starting || !!active} onClick={() => void start()}>{active ? `Run ${active.runId} is ${active.state}…` : 'Run forecast now'}</button>
          </div>
        )}
        {startError && <ErrorBanner status={startError.status} body={startError.body} />}
      </section>
      <section className="gp2-panel" aria-labelledby="parts-title"><h2 id="parts-title">By part</h2>
        <p className="gp2-muted">Ranges are heuristic estimates of uncertainty, not validated 90% prediction intervals.</p>
        {!data.data ? <Loading /> : data.data.items.length === 0 ? <p className="gp2-empty">No part may be requested yet, so there is nothing to forecast.</p> : (
          <TableRegion label="Forecast per part table"><table className="gp2-table" data-testid="forecasts-table"><caption className="gp2-sr">Forecast per part</caption>
            <thead><tr><th scope="col">Part</th><th scope="col">Status</th><th scope="col">Basis</th><th scope="col">Next month</th><th scope="col">Estimated range</th><th scope="col">Lead time</th></tr></thead>
            <tbody>{data.data.items.map(p => {
              const v = p.values[0];
              return <tr key={p.partId}><td>{p.partId} · {p.name}</td><td><ForecastStatusBadge status={p.forecastStatus} /></td>
                <td>{p.regime ? `${REGIME_TEXT[p.regime] ?? p.regime} · ${p.method}${p.historyMonths ? ` · ${p.historyMonths} months` : ''}` : '—'}</td>
                <td>{v ? `${v.value} (${v.month})` : '—'}</td><td>{v ? `${v.lower} – ${v.upper}` : '—'}</td><td>{p.leadDays} days</td></tr>;
            })}</tbody>
          </table></TableRegion>
        )}
      </section>
      <section className="gp2-panel" aria-labelledby="runs-title"><h2 id="runs-title">Runs</h2>
        {runs.error && <ErrorBanner status={runs.error.status} body={runs.error.body} onRefresh={() => void runs.reload()} />}
        {!runs.data ? <Loading /> : runs.data.length === 0 ? <p className="gp2-empty">No runs.</p> : (
          <TableRegion label="Forecast runs table"><table className="gp2-table" data-testid="runs-table"><caption className="gp2-sr">Forecast runs</caption>
            <thead><tr><th scope="col">Run</th><th scope="col">Trigger</th><th scope="col">State</th><th scope="col">Requested</th><th scope="col">Demand up to</th></tr></thead>
            <tbody>{runs.data.map(r => <tr key={r.runId}><td><Link to={`/portal/ops/forecasts/runs/${r.runId}`}>{r.runId}</Link></td>
              <td>{r.trigger}{r.triggeredBy ? ` · ${r.triggeredBy}` : ''}</td><td>{r.state}</td><td>{fmtDate(r.requestedAt)}</td><td>{r.dataCutoff ?? '—'}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

// ---- P-05 Forecast run ------------------------------------------------------------------------------------------------

export function ForecastRunPage() {
  const { id = '' } = useParams();
  const { events } = usePortal();
  const r = useLoad(() => forecastApi.run(id), events, [id]);
  usePoll(!!r.data && (r.data.state === 'queued' || r.data.state === 'running'), r.reload);
  if (r.error?.status === 404) return <NotAvailable />;
  const d = r.data;
  return (
    <>
      <div className="gp2-title"><h1>Forecast run {id}</h1><p className="gp2-muted">What was computed, from which data and with which parameters. The SHA-256 is recomputed from the stored values on every view.</p></div>
      {r.error && <ErrorBanner status={r.error.status} body={r.error.body} onRefresh={() => void r.reload()} />}
      {!d ? <Loading /> : (
        <section className="gp2-panel">
          <dl className="gp2-facts gp2-facts-wide" data-testid="run-facts">
            <dt>State</dt><dd>{d.state}{d.error ? ` · ${d.error}` : ''}</dd>
            <dt>Trigger</dt><dd>{d.trigger}{d.triggeredBy ? ` by ${d.triggeredBy}` : ''}</dd>
            <dt>Requested</dt><dd>{fmtDate(d.requestedAt)}</dd>
            <dt>Finished</dt><dd>{fmtDate(d.finishedAt) || '—'}</dd>
            <dt>Demand up to</dt><dd>{d.dataCutoff ?? '—'}</dd>
            <dt>Model</dt><dd>{d.codeVersion ?? '—'}{d.params ? ` · ${Object.entries(d.params).map(([k, v]) => `${k} ${v}`).join(', ')}` : ''}</dd>
            <dt>Parts</dt><dd>{d.parts}{Object.keys(d.regimes).length ? ` (${Object.entries(d.regimes).map(([k, v]) => `${REGIME_TEXT[k] ?? k}: ${v}`).join(', ')})` : ''}</dd>
            <dt>Alerts from this run</dt><dd>{d.alerts}</dd>
            <dt>SHA-256</dt><dd><code>{d.sha256 ?? '—'}</code></dd>
            <dt>Check</dt><dd data-testid="run-verification">{!d.verification ? '—' : d.verification.matches
              ? <span className="gp2-badge"><span className="gp2-dot gp2-tone-success" aria-hidden="true" />Stored values match the SHA-256</span>
              : <span className="gp2-badge"><span className="gp2-dot gp2-tone-danger" aria-hidden="true" />Stored values do not match: {d.verification.recomputedSha256}</span>}</dd>
            <dt>Alerts evaluated</dt><dd>{fmtDate(d.alertsEvaluatedAt) || 'Not yet'}</dd>
          </dl>
          <p className="gp2-actions"><Link className="gp2-btn gp2-btn-secondary" to="/portal/ops/forecasts">Back to forecasts</Link></p>
        </section>
      )}
    </>
  );
}

// ---- W-07 Forecast alerts --------------------------------------------------------------------------------------------

export function ForecastAlerts() {
  const { events } = usePortal();
  const [status, setStatus] = useState<'Open' | 'Closed'>('Open');
  const list = useLoad(() => forecastApi.alerts(status), events, [status]);
  return (
    <>
      <div className="gp2-title"><h1>Forecast alerts</h1><p className="gp2-muted">Raised when the inventory position (on hand + on order − reserved − shortfall) is below the expected demand during the lead time. One open alert per part; a new evaluation updates or closes it.</p></div>
      <div className="gp2-filters" role="group" aria-label="Alert status">
        {(['Open', 'Closed'] as const).map(s => <button key={s} type="button" className={`gp2-btn ${s === status ? 'gp2-btn-primary' : 'gp2-btn-secondary'}`} aria-pressed={s === status} onClick={() => setStatus(s)}>{s}</button>)}
      </div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">
        {!list.data ? <Loading /> : list.data.length === 0 ? <p className="gp2-empty">No {status.toLowerCase()} forecast alerts.</p> : (
          <TableRegion label="Forecast alerts table"><table className="gp2-table" data-testid="alerts-table"><caption className="gp2-sr">{status} forecast alerts</caption>
            <thead><tr><th scope="col">Alert</th><th scope="col">Part</th><th scope="col">IP</th><th scope="col">Expected in lead time</th><th scope="col">Recommended</th><th scope="col">Forecast</th><th scope="col">Converted</th></tr></thead>
            <tbody>{list.data.map(a => <tr key={a.alertId}><td><Link to={`/portal/ops/alerts/${a.alertId}`}>{a.alertId}</Link> <span className="gp2-badge">{a.severity}</span></td>
              <td>{a.partId} · {a.partName}</td><td>{a.forecast?.ip}</td><td>{a.forecast ? `${a.forecast.expectedDemand.toFixed(1)} in ${a.forecast.leadDays} days` : ''}</td>
              <td>{a.forecast?.recommendedQty ?? '—'}</td><td>{a.forecast && <ForecastStatusBadge status={a.forecast.basisStatus} />}</td>
              <td>{a.conversion?.needId ? <Link to={`/portal/ops/purchase-needs/${a.conversion.needId}`}>{a.conversion.needId}</Link> : a.conversion ? 'In progress' : '—'}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

export function ForecastAlertPage() {
  const { id = '' } = useParams();
  const { user, events } = usePortal();
  const a = useLoad(() => forecastApi.alert(id), events, [id]);
  if (a.error?.status === 404) return <NotAvailable />;
  const d = a.data;
  return (
    <>
      <div className="gp2-title"><h1>Alert {id}</h1><p className="gp2-muted">A forecast shortage. Converting it raises one purchase need (once per alert); Management decides the need as any other.</p></div>
      {a.error && <ErrorBanner status={a.error.status} body={a.error.body} onRefresh={() => void a.reload()} />}
      {!d ? <Loading /> : (
        <>
          <section className="gp2-panel">
            <dl className="gp2-facts gp2-facts-wide" data-testid="alert-facts">
              <dt>Part</dt><dd>{d.partId} · {d.partName} at {d.locationId}</dd>
              <dt>Status</dt><dd>{d.status}{d.closedAt ? ` · ${fmtDate(d.closedAt)}` : ''}</dd>
              <dt>Inventory position</dt><dd>{d.forecast?.ip}</dd>
              <dt>Expected demand</dt><dd>{d.forecast ? `${d.forecast.expectedDemand.toFixed(1)} during the ${d.forecast.leadDays}-day lead time` : ''}</dd>
              <dt>Recommended order</dt><dd>{d.forecast?.recommendedQty ?? '—'}</dd>
              <dt>Forecast</dt><dd>{d.forecast && <><Link to={`/portal/ops/forecasts/runs/${d.forecast.runId}`}>{d.forecast.runId}</Link> <ForecastStatusBadge status={d.forecast.basisStatus} /></>}</dd>
              <dt>Last evaluated</dt><dd>{fmtDate(d.evaluatedAt)}</dd>
              <dt>Purchase need</dt><dd data-testid="alert-conversion">{d.conversion?.needId ? <Link to={`/portal/ops/purchase-needs/${d.conversion.needId}`}>{d.conversion.needId} ({d.conversion.needStatus})</Link> : d.conversion ? 'Conversion in progress' : 'Not converted'}</dd>
            </dl>
            <p className="gp2-note">{d.detail}</p>
          </section>
          {hasRole(user, 'Warehouse') && <ConvertAlert alert={d} onDone={() => void a.reload()} />}
        </>
      )}
    </>
  );
}

function ConvertAlert({ alert, onDone }: { alert: ForecastAlert; onDone(): void }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [qty, setQty] = useState(String(alert.forecast?.recommendedQty ?? ''));
  const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const blocked = convertBlocked(alert);
  const problems = convertProblems({ qty: Number(qty), reason, minChars });
  const open = !!run.operation && OPEN_STATES.includes(run.operation.state);
  const committed = run.operation?.state === 'committed' && run.operation.projectionStatus === 'applied';
  useEffect(() => { if (committed) onDone(); }, [committed, onDone]);
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const done = !!run.operation && !OPEN_STATES.includes(run.operation.state);
  return (
    <section className="gp2-panel" aria-labelledby="convert-title"><h2 id="convert-title">Convert to a purchase need</h2>
      {blocked && !done && <p className="gp2-hint" data-testid="convert-blocked">{blocked}</p>}
      <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length && !blocked) void run.submit(`/ops/alerts/${alert.alertId}/purchase-need`, { qty: Number(qty), reason: reason.trim() }); }}>
        <label htmlFor="ca-qty">Quantity</label>
        <input id="ca-qty" type="number" min={1} step={1} value={qty} disabled={!!blocked} aria-describedby="ca-qty-hint" onChange={ev => { setQty(ev.target.value); changed(); }} />
        <span id="ca-qty-hint" className="gp2-hint gp2-muted">Recommended: {alert.forecast?.recommendedQty ?? '—'}</span>
        <label htmlFor="ca-reason">Reason</label>
        <textarea id="ca-reason" rows={2} value={reason} disabled={!!blocked} aria-describedby="ca-reason-n" onChange={ev => { setReason(ev.target.value); changed(); }} />
        <span id="ca-reason-n" className="gp2-hint gp2-muted">{counterText(reason.trim().length, minChars)}</span>
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={!!blocked || run.sending || open}>Convert to purchase need</button></div>
      </form>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title="Convert alert to purchase need" operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </section>
  );
}
