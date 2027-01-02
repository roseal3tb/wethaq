/**
 * Phase 04 screens (UI/UX V1): W-04 carrier assignment on the shipment page, M-08 Settle on the request page, unit
 * portal U-05 shipments to the unit, U-06 shipment and U-07 receipt (the In Transit shortcut, §2.12), the unit's
 * discrepancies, and the delivery portal D-01 assignments and D-02 respond / transport. A carrier never sees the
 * request, serial numbers or reasons. Every write is an operation recorded on the ledger.
 */
import { atLeastNote, counterText, ofAtLeast, tooShort } from './reasonRule';
import React, { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ErrorBanner, NotAvailable, OperationStatusCard, useListToolbar, TableRegion } from './components';
import { openClosed, shipmentClosed, discrepancyClosed, assignmentClosed } from './listFilters';
import { hasRole, useMinChars, usePortal } from './context';
import { OPEN_STATES } from './operation';
import { fmtDate, useLoad } from './requests';
import { ReceiveForm } from './ProcurementPages';
import { TRANSPORT_LABEL, canAssign, canRelease, deliveryApi, settleProblems, type Assignment, type TransportEvent } from './delivery';
import { useOperation, type OperationRun } from './useOperation';

const Loading = () => <p className="gp2-muted" role="status">Loading…</p>;
const resetOn = (run: OperationRun) => (a: string) => { if (a === 'edit-new' || a === 'try-again-new' || a === 'submit-new') run.startNew(); };
const busy = (run: OperationRun) => run.sending || (!!run.operation && OPEN_STATES.includes(run.operation.state));
function useSticky(key: string, cond: boolean) {
  const seen = useRef(new Set<string>());
  if (cond) seen.current.add(key);
  return seen.current.has(key);
}
function Outcome({ run, title }: { run: OperationRun; title: string }) {
  return (
    <>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title={title} operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </>
  );
}
function Reason({ id, label, value, onChange, optional }: { id: string; label: string; value: string; onChange(v: string): void; optional?: boolean }) {
  const minChars = useMinChars();
  return (
    <>
      <label htmlFor={id}>{label}{optional ? ' (optional)' : ''}</label>
      <textarea id={id} rows={2} value={value} onChange={e => onChange(e.target.value)} aria-describedby={`${id}-n`} />
      <span id={`${id}-n`} className="gp2-hint gp2-muted">{counterText(value.trim().length, minChars, optional)}</span>
    </>
  );
}
function TransportList({ events }: { events: TransportEvent[] }) {
  if (!events.length) return <p className="gp2-empty">No transport events yet.</p>;
  return (
    <ol className="gp2-timeline" aria-label="Transport events">
      {events.map((t, i) => <li key={i}><strong>{TRANSPORT_LABEL[t.event] ?? t.event}</strong> · {fmtDate(t.at)}{t.effect ? '' : ' · note only'}</li>)}
    </ol>
  );
}

// ---- W-04 Assign carrier (on the operations shipment page) -------------------------------------------------------

export function CarrierPanel({ s }: { s: { shipmentId: string; direction: string; status: string; carrierId: string | null; carrierAccepted?: boolean; carrierDeclines?: number; deliveryConfirmedByCarrier?: boolean; transport?: TransportEvent[]; carrierReleases?: { carrierId: string; reason: string | null; by: string; at: string; notes: number }[] } }) {
  const { user } = usePortal();
  const showRelease = useSticky(`release:${s.shipmentId}`, hasRole(user, 'Warehouse') && canRelease(s));
  const show = useSticky(`assign:${s.shipmentId}`, hasRole(user, 'Warehouse') && canAssign(s));
  if (s.direction === 'inbound') return null;
  return (
    <section className="gp2-panel" aria-labelledby="cr-title"><h2 id="cr-title">Carrier</h2>
      <dl className="gp2-facts"><dt>Carrier</dt><dd>{s.carrierId ?? 'Not assigned'}</dd><dt>Accepted</dt><dd>{s.carrierId ? (s.carrierAccepted ? 'Yes' : 'Not yet') : '—'}</dd>
        <dt>Declines so far</dt><dd>{s.carrierDeclines ?? 0}</dd><dt>Delivery confirmed by carrier</dt><dd>{s.deliveryConfirmedByCarrier ? 'Yes' : 'No'}</dd></dl>
      <TransportList events={s.transport ?? []} />
      {!!s.carrierReleases?.length && <TableRegion label="Released carriers"><table className="gp2-table" data-testid="carrier-releases"><caption className="gp2-sr">Carriers released because they did not collect</caption>
        <thead><tr><th scope="col">Released carrier</th><th scope="col">Reason</th><th scope="col">Notes it wrote</th><th scope="col">Released at</th></tr></thead>
        <tbody>{s.carrierReleases.map(r => <tr key={r.at}><td>{r.carrierId}</td><td>{r.reason ?? 'Text not available'}<span className="gp2-muted"> · {r.by}</span></td><td>{r.notes}</td><td>{fmtDate(r.at)}</td></tr>)}</tbody></table></TableRegion>}
      {showRelease && <ReleaseCarrier s={s} />}
      {show && <AssignCarrier shipmentId={s.shipmentId} current={s.carrierId} />}
    </section>
  );
}

/** CC-29 (WA-14): a carrier that accepted and did not collect. */
function ReleaseCarrier({ s }: { s: { shipmentId: string; status: string; carrierId: string | null; carrierAccepted?: boolean } }) {
  const { events } = usePortal();
  const minChars = useMinChars();
  const run = useOperation('ops', events);
  const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const open = canRelease(s);
  if (!open && !run.sending && !run.operation && !run.error) return null;
  return (
    <form className="gp2-form gp2-form-grid" noValidate aria-label="Release carrier" onSubmit={ev => { ev.preventDefault(); setTried(true); if (!tooShort(reason, minChars)) void run.submit(`/ops/shipments/${s.shipmentId}/carrier-release`, { carrierId: s.carrierId, reason: reason.trim() }); }}>
      {open && <>
        <p className="gp2-muted">{s.carrierId} accepted and has not recorded a pick-up. If it will not come, release it: the shipment stays at the warehouse and you can assign a carrier again. Check first that the goods are still here.</p>
        <Reason id="rl-reason" label="Reason to release the carrier" value={reason} onChange={v => { setReason(v); if (run.operation || run.error) run.inputsChanged(); }} />
        {tried && tooShort(reason, minChars) && <ul className="gp2-problems" role="alert"><li>Write a reason {ofAtLeast(minChars)}.</li></ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-secondary" disabled={busy(run)}>Release {s.carrierId}</button></div>
      </>}
      <Outcome run={run} title="Carrier release" />
    </form>
  );
}

function AssignCarrier({ shipmentId, current }: { shipmentId: string; current: string | null }) {
  const { events } = usePortal();
  const carriers = useLoad(deliveryApi.carriers, events);
  const run = useOperation('ops', events);
  const [carrierId, setCarrierId] = useState(''); const [tried, setTried] = useState(false);
  const problems = carrierId ? [] : ['Choose a carrier.'];
  return (
    <form className="gp2-form gp2-form-grid" noValidate aria-label="Assign carrier" onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit(`/ops/shipments/${shipmentId}/carrier`, { carrierId }); }}>
      <label htmlFor="cr-sel">{current ? 'Assign another carrier (before it accepts)' : 'Assign a carrier'}</label>
      <select id="cr-sel" value={carrierId} onChange={e => { setCarrierId(e.target.value); if (run.operation || run.error) run.inputsChanged(); }}>
        <option value="">Choose…</option>
        {(carriers.data ?? []).filter(k => k.active && k.carrierId !== current).map(k => <option key={k.carrierId} value={k.carrierId}>{k.carrierId} · {k.name}</option>)}
      </select>
      {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
      <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run)}>Assign carrier</button></div>
      <Outcome run={run} title="Carrier assignment" />
    </form>
  );
}

// ---- M-08 Settle (on the operations request page) ----------------------------------------------------------------

export function SettlePanel({ requestId, unallocated }: { requestId: string; unallocated: number }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [qty, setQty] = useState(''); const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const n = qty === '' ? unallocated : Number(qty);
  const problems = settleProblems({ qty: n, unallocated, reason, minChars });
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  return (
    <section className="gp2-panel" aria-labelledby="st-title"><h2 id="st-title">Settle</h2>
      <p className="gp2-muted">Close part of what is still waiting for stock. The unit will not get these units and the monthly quota is not returned.</p>
      <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit(`/ops/requests/${requestId}/settlements`, { qty: n, reason: reason.trim() }); }}>
        <label htmlFor="st-qty">Quantity</label><input id="st-qty" type="number" min={1} max={unallocated} step={1} value={qty === '' ? String(unallocated) : qty} onChange={e => { setQty(e.target.value); changed(); }} />
        <Reason id="st-reason" label="Reason" value={reason} onChange={v => { setReason(v); changed(); }} />
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run)}>Settle</button></div>
      </form>
      <Outcome run={run} title="Settlement" />
    </section>
  );
}

// ---- U-05..U-07 Unit shipments and receipt ----------------------------------------------------------------------

export function UnitShipments() {
  const { events } = usePortal();
  const list = useLoad(deliveryApi.unitShipments, events);
  const controls = useListToolbar(list.data, { search: s => [s.shipmentId,s.requestId,s.partId,s.partName,s.carrierName,s.carrierId,s.status], orderBy: s => s.dispatchedAt, filters: openClosed(shipmentClosed) });
  return (
    <>
      <div className="gp2-title"><h1>Shipments to my unit</h1><p className="gp2-muted">Outbound shipments for your unit&apos;s requests. Those still awaited come first.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No shipments to your unit yet.</p> : (
          <TableRegion label="Unit shipments table"><table className="gp2-table" data-testid="unit-shipments"><caption className="gp2-sr">Shipments to my unit</caption>
            <thead><tr><th scope="col">Shipment</th><th scope="col">Request</th><th scope="col">Part</th><th scope="col">Shipped</th><th scope="col">Awaiting</th><th scope="col">Carrier</th><th scope="col">Status</th><th scope="col">Dispatched</th></tr></thead>
            <tbody>{controls.rows.map(s => <tr key={s.shipmentId}><td><Link to={`/portal/unit/shipments/${s.shipmentId}`}>{s.shipmentId}</Link>{s.serialized && <span className="gp2-badge">Serialized</span>}</td>
              <td><Link to={`/portal/unit/requests/${s.requestId}`}>{s.requestId}</Link></td><td>{s.partId} · {s.partName}</td><td>{s.shipped}</td><td>{s.awaiting}</td>
              <td>{s.carrierName ?? s.carrierId ?? '—'}</td><td>{s.status}</td><td>{fmtDate(s.dispatchedAt)}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

export function UnitShipmentDetail() {
  const { id = '' } = useParams();
  const { user, events } = usePortal();
  const s = useLoad(() => deliveryApi.unitShipment(id), events, [id]);
  const showReceive = useSticky(`receive:${id}`, !!s.data?.receivable && s.data.awaiting > 0 && hasRole(user, 'Receiver'));
  if (s.error) return s.error.status === 404 ? <NotAvailable /> : <ErrorBanner status={s.error.status} body={s.error.body} onRefresh={() => void s.reload()} />;
  if (!s.data) return <Loading />;
  const d = s.data;
  return (
    <>
      <div className="gp2-title"><h1>Shipment {d.shipmentId}</h1><p className="gp2-muted">{d.partId} · {d.partName} for <Link to={`/portal/unit/requests/${d.requestId}`}>{d.requestId}</Link> · <strong>{d.status}</strong></p></div>
      <section className="gp2-panel" aria-labelledby="us-facts"><h2 id="us-facts">Counts</h2>
        <dl className="gp2-facts"><dt>Shipped</dt><dd>{d.shipped}</dd><dt>Accepted</dt><dd>{d.accepted}</dd><dt>Damaged</dt><dd>{d.rejected}</dd><dt>Declared short</dt><dd>{d.shortDeclared}</dd>
          <dt>Still awaited</dt><dd><strong>{d.awaiting}</strong></dd><dt>Carrier</dt><dd>{d.carrierName ?? d.carrierId ?? 'Not assigned'}</dd>
          <dt>Delivery confirmed by carrier</dt><dd>{d.deliveryConfirmedByCarrier ? 'Yes' : 'No'}</dd></dl>
        <TransportList events={d.transport} />
      </section>
      {!d.receivable && d.awaiting > 0 && <p className="gp2-panel gp2-muted" role="status">You can record the receipt once the carrier is on the way (In Transit).</p>}
      {showReceive && <ReceiveForm key={d.shipmentId} d={d} portal="unit" path={`/unit/shipments/${d.shipmentId}/receipts`}
        intro="Accepted units go to your unit's stock. Damaged units are held in quarantine. Short or wrong units open a discrepancy for Operations. You can receive before the carrier marks it delivered." />}
      {d.receipts.length > 0 && <section className="gp2-panel" aria-labelledby="us-rc"><h2 id="us-rc">Receipts</h2>
        <TableRegion label="Unit shipment receipts"><table className="gp2-table"><thead><tr><th scope="col">No.</th><th scope="col">Accepted</th><th scope="col">Damaged</th><th scope="col">Short</th><th scope="col">Mismatch</th><th scope="col">Discrepancies</th><th scope="col">By</th><th scope="col">At</th></tr></thead>
          <tbody>{d.receipts.map(r => <tr key={r.receiptNo}><td>{r.receiptNo}{r.final ? ' (final)' : ''}</td><td>{r.accepted}</td><td>{r.damaged}</td><td>{r.shortage}</td><td>{r.mismatch}</td>
            <td>{r.discrepancyIds.join(', ') || '—'}</td><td>{r.receivedBy}</td><td>{fmtDate(r.receivedAt)}</td></tr>)}</tbody></table></TableRegion>
      </section>}
      {d.serialized && <section className="gp2-panel" aria-labelledby="us-sn"><h2 id="us-sn">Serial numbers</h2>
        <TableRegion label="Unit shipment serial history"><table className="gp2-table"><thead><tr><th scope="col">Serial</th><th scope="col">Now</th><th scope="col">History</th></tr></thead>
          <tbody>{d.serials.map(x => <tr key={x.serialNo ?? '?'}><td>{x.serialNo ?? 'Unknown'}</td><td>{x.status}</td><td>{x.events.join(' → ')}</td></tr>)}</tbody></table></TableRegion>
      </section>}
    </>
  );
}

export function UnitDiscrepancies() {
  const { events } = usePortal();
  const list = useLoad(deliveryApi.unitDiscrepancies, events);
  const controls = useListToolbar(list.data, { search: x => [x.discrepancyId,x.type,x.shipmentId,x.requestId,x.status], orderBy: x => x.raisedAt, filters: openClosed(discrepancyClosed) });
  return (
    <>
      <div className="gp2-title"><h1>Discrepancies</h1><p className="gp2-muted">Damaged or missing units from your receipts. Operations decides: found, sent again, or settled.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No discrepancies.</p> : (
          <TableRegion label="Unit discrepancies table"><table className="gp2-table" data-testid="unit-discrepancies"><caption className="gp2-sr">Discrepancies of my unit</caption>
            <thead><tr><th scope="col">Discrepancy</th><th scope="col">Type</th><th scope="col">Shipment</th><th scope="col">Request</th><th scope="col">Qty</th><th scope="col">Open</th><th scope="col">Status</th><th scope="col">Last decision</th><th scope="col">Raised</th></tr></thead>
            <tbody>{controls.rows.map(x => <tr key={x.discrepancyId}><td>{x.discrepancyId}</td><td>{x.type}</td><td><Link to={`/portal/unit/shipments/${x.shipmentId}`}>{x.shipmentId}</Link></td>
              <td>{x.requestId ? <Link to={`/portal/unit/requests/${x.requestId}`}>{x.requestId}</Link> : '—'}</td><td>{x.qty}</td><td>{x.open}</td><td>{x.status}</td><td>{x.lastResolution ?? '—'}</td><td>{fmtDate(x.raisedAt)}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

// ---- D-01 / D-02 Delivery portal --------------------------------------------------------------------------------

export function DeliveryAssignments() {
  const { events } = usePortal();
  const list = useLoad(deliveryApi.assignments, events);
  const controls = useListToolbar(list.data, { search: a => [a.shipmentId,a.partId,a.partName,a.from,a.to,a.toName,a.status], orderBy: a => a.dispatchedAt, filters: openClosed(assignmentClosed) });
  return (
    <>
      <div className="gp2-title"><h1>My assignments</h1><p className="gp2-muted">Shipments assigned to your company. Open ones first.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No assignments.</p> : (
          <TableRegion label="Assignments table"><table className="gp2-table" data-testid="assignments"><caption className="gp2-sr">My assignments</caption>
            <thead><tr><th scope="col">Shipment</th><th scope="col">Part</th><th scope="col">From</th><th scope="col">To</th><th scope="col">Qty</th><th scope="col">Status</th><th scope="col">Next step</th></tr></thead>
            <tbody>{controls.rows.map(a => <tr key={a.shipmentId}><td><Link to={`/portal/delivery/assignments/${a.shipmentId}`}>{a.shipmentId}</Link></td><td>{a.partId} · {a.partName}</td>
              <td>{a.from}</td><td>{a.toName ?? a.to}</td><td>{a.qty}</td><td>{a.status}{a.accepted ? '' : ' (awaiting your answer)'}</td><td>{a.next ? (a.next === 'Respond' ? 'Accept or decline' : TRANSPORT_LABEL[a.next]) : '—'}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

export function AssignmentDetail() {
  const { id = '' } = useParams();
  const { events } = usePortal();
  const a = useLoad(() => deliveryApi.assignment(id), events, [id]);
  const showRespond = useSticky(`respond:${id}`, a.data?.next === 'Respond');
  const showTransport = useSticky(`transport:${id}`, !!a.data && a.data.accepted && !a.data.received && a.data.status !== 'Delivered');
  if (a.error) return a.error.status === 404 ? <NotAvailable /> : <ErrorBanner status={a.error.status} body={a.error.body} onRefresh={() => void a.reload()} />;
  if (!a.data) return <Loading />;
  const d = a.data;
  return (
    <>
      <div className="gp2-title"><h1>Shipment {d.shipmentId}</h1><p className="gp2-muted">{d.qty} × {d.partId} · {d.partName} · from {d.from} to {d.toName ?? d.to} · <strong>{d.status}</strong></p></div>
      <section className="gp2-panel" aria-labelledby="as-ev"><h2 id="as-ev">Transport</h2>
        {d.received && <p className="gp2-muted" role="status">The unit has recorded its receipt{d.deliveryConfirmed ? '' : '; a Delivered now is kept as a note only'}.</p>}
        <TransportList events={d.events} />
      </section>
      {showRespond && <RespondAssignment a={d} />}
      {showTransport && <RecordTransport a={d} />}
    </>
  );
}

function RespondAssignment({ a }: { a: Assignment }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('delivery', events);
  const [accept, setAccept] = useState<boolean | null>(null); const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const problems = [accept === null && 'Choose accept or decline.', accept === false && tooShort(reason, minChars) && `Give a reason ${ofAtLeast(minChars)}.`].filter(Boolean) as string[];
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  return (
    <section className="gp2-panel" aria-labelledby="rp-title"><h2 id="rp-title">Accept or decline</h2>
      <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit(`/delivery/assignments/${a.shipmentId}/response`, { accept, ...(accept ? {} : { reason: reason.trim() }) }); }}>
        <fieldset><legend>Answer</legend>
          <label className="gp2-check"><input type="radio" name="rp" checked={accept === true} onChange={() => { setAccept(true); changed(); }} /> Accept</label>
          <label className="gp2-check"><input type="radio" name="rp" checked={accept === false} onChange={() => { setAccept(false); changed(); }} /> Decline (the warehouse will assign another carrier)</label>
        </fieldset>
        {accept === false && <Reason id="rp-reason" label="Reason for declining" value={reason} onChange={v => { setReason(v); changed(); }} />}
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run)}>Send answer</button></div>
      </form>
      <Outcome run={run} title="Answer" />
    </section>
  );
}

function RecordTransport({ a }: { a: Assignment }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('delivery', events);
  const [issue, setIssue] = useState(false); const [note, setNote] = useState(''); const [tried, setTried] = useState(false);
  const step = a.next && a.next !== 'Respond' ? a.next : null;
  const problems = issue && tooShort(note, minChars) ? [`Describe the issue ${atLeastNote(minChars)}.`] : [];
  const send = (event: string) => { setTried(true); if (event === 'Issue' && problems.length) return; void run.submit(`/delivery/assignments/${a.shipmentId}/transport`, { event, ...(event === 'Issue' ? { note: note.trim() } : {}) }); };
  return (
    <section className="gp2-panel" aria-labelledby="tr-title"><h2 id="tr-title">Record transport</h2>
      <p className="gp2-muted">Steps go in order. Marking delivered does not change any quantity: the unit records what it received.</p>
      <div className="gp2-actions">
        {step && <button type="button" className="gp2-btn gp2-btn-primary" disabled={busy(run)} onClick={() => send(step)}>Mark {TRANSPORT_LABEL[step].toLowerCase()}</button>}
        <button type="button" className="gp2-btn gp2-btn-secondary" aria-expanded={issue} onClick={() => setIssue(x => !x)}>Report an issue</button>
      </div>
      {issue && <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); send('Issue'); }}>
        <Reason id="tr-note" label="What happened" value={note} onChange={v => { setNote(v); if (run.operation || run.error) run.inputsChanged(); }} />
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run)}>Record issue</button></div>
      </form>}
      <Outcome run={run} title="Transport" />
    </section>
  );
}
