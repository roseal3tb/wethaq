/**
 * Phase 03 screens (UI/UX V1): operations portal M-04 / W-06 Purchase needs (raise, decide), P-01..P-03 need detail
 * with the CoveragePanel, purchase rejection and Issue order, purchase orders (quantities and history apart, FDP-01),
 * W-05 / W-09 Inbound shipments and Receive, M-05 Discrepancies (inbound resolution); supplier portal S-01..S-04
 * (orders, respond, offer another delivery date, ship with serials, own shipments); P-03 decides an offered date (FR-PR-05). Every write is an operation recorded on the ledger.
 */
import { atLeastNote, counterText, ofAtLeast, tooShort } from './reasonRule';
import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ErrorBanner, NotAvailable, OperationStatusCard, useListToolbar, TableRegion } from './components';
import { openClosed, needClosed, orderClosed, shipmentClosed, discrepancyClosed } from './listFilters';
import { hasRole, useMinChars, usePortal } from './context';
import { OPEN_STATES } from './operation';
import { fmtDate, parseSerials, useLoad } from './requests';
import { PO_BUCKETS, dateOfferProblems, orderProblems, procurementApi, receiptProblems, supplierOfferStatus, withdrawalState, type PoDetail, type PoView } from './procurement';
import { SerialEntry } from './FulfilmentPages';
import { useOperation, type OperationRun } from './useOperation';

const resetOn = (run: OperationRun) => (a: string) => { if (a === 'edit-new' || a === 'try-again-new' || a === 'submit-new') run.startNew(); };
const isOpen = (run: OperationRun) => !!run.operation && OPEN_STATES.includes(run.operation.state);
const busy = (run: OperationRun) => run.sending || isOpen(run);
const Loading = () => <p className="gp2-muted" role="status">Loading…</p>;
const today = () => new Date().toISOString().slice(0, 10);
/** Stays true once cond was true on this page, so an action panel keeps its outcome card after the ledger change it made. */
function useSticky(key: string, cond: boolean) {
  const seen = useRef(new Set<string>());
  if (cond) seen.current.add(key);
  return seen.current.has(key);
}

/** An action panel with no form left stays only for the outcome of what was sent from it. */
const shows = (run: OperationRun) => run.sending || !!run.operation || !!run.error;

function Outcome({ run, title }: { run: OperationRun; title: string }) {
  return (
    <>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title={title} operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </>
  );
}

function ReasonField({ id, label, value, onChange, optional }: { id: string; label: string; value: string; onChange(v: string): void; optional?: boolean }) {
  const minChars = useMinChars();
  return (
    <>
      <label htmlFor={id}>{label}{optional ? ' (optional)' : ''}</label>
      <textarea id={id} rows={2} value={value} onChange={e => onChange(e.target.value)} aria-describedby={`${id}-n`} />
      <span id={`${id}-n`} className="gp2-hint gp2-muted">{counterText(value.trim().length, minChars, optional)}</span>
    </>
  );
}

// ---- M-04 / W-06 Purchase needs -------------------------------------------------------------------------------------

/**
 * F-06: a shortfall need whose part has nothing uncovered now. The need stays open (Approved or Partially Ordered) until
 * Procurement closes it as covered (CC-16), which the ledger checks again; nothing is closed automatically.
 */
function NoUncoveredNote({ needId, procurement, detail = false }: { needId: string; procurement: boolean; detail?: boolean }) {
  return <div className="gp2-hint gp2-tone-warning" data-testid="no-uncovered">
    {procurement
      ? (detail ? 'Nothing is uncovered now: you can close the unordered quantity as covered below.' : <>Nothing uncovered now · <Link to={`/portal/ops/purchase-needs/${needId}`}>close as covered</Link></>)
      : 'Nothing uncovered now · still open until Procurement closes it as covered'}
  </div>;
}

export function PurchaseNeeds() {
  const { user, events } = usePortal();
  const list = useLoad(() => procurementApi.needs(), events);
  const controls = useListToolbar(list.data, { search: n => [n.needId,n.partId,n.partName,n.source,n.requestId,n.status], orderBy: n => n.lastLedgerPosition, filters: openClosed(needClosed) });
  return (
    <>
      <div className="gp2-title"><h1>Purchase needs</h1><p className="gp2-muted">Quantities to buy: from a shortfall at approval, or raised by the warehouse. Each need&apos;s quantity is always unordered + on order + delivered + closed.</p></div>
      {hasRole(user, 'Warehouse') && <RaiseNeed />}
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}<p className="gp2-muted">Sort by latest ledger update.</p>
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No purchase needs.</p> : (
          <TableRegion label="Purchase needs table"><table className="gp2-table" data-testid="needs-table"><caption className="gp2-sr">Purchase needs</caption>
            <thead><tr><th scope="col">Need</th><th scope="col">Part</th><th scope="col">Source</th><th scope="col">Qty</th><th scope="col">Unordered</th><th scope="col">On order</th><th scope="col">Delivered</th><th scope="col">Closed</th><th scope="col">Status</th></tr></thead>
            <tbody>{controls.rows.map(n => <tr key={n.needId}><td><Link to={`/portal/ops/purchase-needs/${n.needId}`}>{n.needId}</Link></td><td>{n.partId}</td>
              <td>{n.source}{n.requestId ? <> · <Link to={`/portal/ops/requests/${n.requestId}`}>{n.requestId}</Link></> : ''}</td>
              <td>{n.qty}</td><td>{n.unordered}</td><td>{n.onOrder}</td><td>{n.delivered}</td><td>{n.closed}</td><td>{n.status}{n.closableAsCovered && <NoUncoveredNote needId={n.needId} procurement={hasRole(user, 'Procurement')} />}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

function RaiseNeed() {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [partId, setPart] = useState(''); const [qty, setQty] = useState(''); const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const problems = [!/^[A-Za-z0-9_-]{1,64}$/.test(partId) && 'Enter the part number.', !(Number(qty) >= 1 && Number.isInteger(Number(qty))) && 'Enter a whole quantity of at least 1.',
    tooShort(reason, minChars) && `Give a reason ${ofAtLeast(minChars)}.`].filter(Boolean) as string[];
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const needId = run.operation?.state === 'committed' ? run.operation.result?.needId as string | undefined : undefined;
  return (
    <section className="gp2-panel" aria-labelledby="raise-title"><h2 id="raise-title">Raise a purchase need</h2>
      <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit('/ops/purchase-needs', { partId, qty: Number(qty), reason: reason.trim() }); }}>
        <label htmlFor="rn-part">Part</label><input id="rn-part" value={partId} onChange={ev => { setPart(ev.target.value.trim()); changed(); }} />
        <label htmlFor="rn-qty">Quantity</label><input id="rn-qty" type="number" min={1} step={1} value={qty} onChange={ev => { setQty(ev.target.value); changed(); }} />
        <ReasonField id="rn-reason" label="Reason" value={reason} onChange={v => { setReason(v); changed(); }} />
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run)}>Raise need</button></div>
      </form>
      <Outcome run={run} title="Raise purchase need" />
      {needId && <p className="gp2-actions"><Link className="gp2-btn gp2-btn-secondary" to={`/portal/ops/purchase-needs/${needId}`}>Open {needId}</Link></p>}
    </section>
  );
}

// ---- P-01..P-03 Need detail: CoveragePanel, decision, purchase rejection, issue order -------------------------------

export function NeedDetailPage() {
  const { id = '' } = useParams();
  const { user, events } = usePortal();
  const n = useLoad(() => procurementApi.need(id), events, [id]);
  const st = n.data?.status ?? '';
  const showDecide = useSticky(`decide:${id}`, st === 'Raised' && hasRole(user, 'Management'));
  const showOrder = useSticky(`order:${id}`, ['Approved', 'Partially Ordered'].includes(st) && (n.data?.quantities.unordered ?? 0) > 0 && hasRole(user, 'Procurement'));
  if (n.error) return <ErrorBanner status={n.error.status} body={n.error.body} onRefresh={() => void n.reload()} />;
  if (!n.data) return <Loading />;
  const d = n.data; const c = d.coverage;
  return (
    <>
      <div className="gp2-title"><h1>Need {d.needId}</h1><p className="gp2-muted">{d.partId} · {d.partName} at {d.locationId} · {d.source}{d.requestId ? <> from <Link to={`/portal/ops/requests/${d.requestId}`}>{d.requestId}</Link></> : ''} · <strong>{d.status}</strong></p></div>
      <section className="gp2-panel" aria-labelledby="cov-title" data-testid="coverage-panel"><h2 id="cov-title">Coverage now</h2>
        <dl className="gp2-facts"><dt>Shortfall</dt><dd>{c.shortfall}</dd><dt>On order (all open orders)</dt><dd>{c.onOrder}</dd><dt>Uncovered</dt><dd><strong>{c.uncovered}</strong></dd>
          <dt>On hand / available</dt><dd>{c.onHand} / {c.available}</dd><dt>Inventory position</dt><dd>{c.ip}</dd><dt>Requests waiting</dt><dd>{c.waitingRequests}</dd>
          <dt>Can be ordered now</dt><dd><strong>{c.orderableNow}</strong></dd></dl>
        <p className="gp2-muted">The ledger checks the coverage again when the order is sent.</p>
        {d.closableAsCovered && <NoUncoveredNote needId={d.needId} procurement={hasRole(user, 'Procurement')} detail />}
      </section>
      <section className="gp2-panel" aria-labelledby="nq-title"><h2 id="nq-title">This need</h2>
        <dl className="gp2-facts"><dt>Quantity</dt><dd>{d.qty}</dd><dt>Unordered</dt><dd>{d.quantities.unordered}</dd><dt>On order</dt><dd>{d.quantities.onOrder}</dd>
          <dt>Delivered</dt><dd>{d.quantities.delivered}</dd><dt>Closed</dt><dd>{d.quantities.closed}</dd>
          <dt>Raised by</dt><dd>{d.raisedBy ?? '—'}{d.triggeredBy ? `, from the decision of ${d.triggeredBy}` : ''}</dd><dt>Decided by</dt><dd>{d.decidedBy ?? '—'}</dd>{d.reason && <><dt>Reason</dt><dd>{d.reason}</dd></>}</dl>
        {d.quantities.closed > 0 && <>
          <h3>Closure history</h3>
          {d.legacyClosure && <p className="gp2-note">{d.legacyClosure.qty} units closed before detailed history was available.{d.legacyClosure.lastReason ? ` Last recorded reason: ${d.legacyClosure.lastReason}.` : ''} Individual decisions are not attributed here.</p>}
          {d.closureHistory && d.closureHistory.length > 0 ? <TableRegion label="Closure history"><table className="gp2-table"><caption>Recorded closure decisions</caption>
            <thead><tr><th scope="col">Quantity</th><th scope="col">Reason</th><th scope="col">Actor ID</th><th scope="col">Date</th><th scope="col">Note</th><th scope="col">Operation</th></tr></thead>
            <tbody>{d.closureHistory.map(h => <tr key={h.operationId}><td>{h.qty}</td><td>{h.reason === 'Covered' ? 'Covered' : 'Purchase rejected'}</td><td>{h.actorId}</td><td>{new Date(h.at).toLocaleString()}</td><td>{h.note ?? 'Verified note unavailable'}</td><td>{h.operationId}</td></tr>)}</tbody>
          </table></TableRegion> : !d.legacyClosure && <p className="gp2-note">Detailed closure history is not available.{d.closeReason ? ` Last recorded reason: ${d.closeReason}.` : ''}</p>}
        </>}
        {d.orders.length > 0 && <TableRegion label="Orders for this need"><table className="gp2-table"><caption>Orders for this need</caption><thead><tr><th scope="col">Order</th><th scope="col">Supplier</th><th scope="col">Linked</th><th scope="col">Delivered</th><th scope="col">Returned</th><th scope="col">Order status</th></tr></thead>
          <tbody>{d.orders.map(o => <tr key={o.poId}><td><Link to={`/portal/ops/purchase-orders/${o.poId}`}>{o.poId}</Link></td><td>{o.supplierId}</td><td>{o.qty}</td><td>{o.delivered}</td><td>{o.returned}</td><td>{o.status}</td></tr>)}</tbody></table></TableRegion>}
      </section>
      {showDecide && <DecideNeed id={d.needId} />}
      {showOrder && <>
        <IssueOrder need={d} />
        <PurchaseRejection id={d.needId} covered={d.source === 'shortfall' && c.uncovered === 0} />
      </>}
    </>
  );
}

function DecideNeed({ id }: { id: string }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const send = (approve: boolean) => { setTried(true); if (!tooShort(reason, minChars)) void run.submit(`/ops/purchase-needs/${id}/decision`, { approve, reason: reason.trim() }); };
  return (
    <section className="gp2-panel" aria-labelledby="dn-title"><h2 id="dn-title">Decide this need</h2>
      <p className="gp2-muted">The account that raised a need cannot decide it. A shortfall need raised by the system can be decided by the manager whose decision raised it (DBC-33).</p>
      <div className="gp2-form gp2-form-grid">
        <ReasonField id="dn-reason" label="Decision note" value={reason} onChange={v => { setReason(v); if (run.operation || run.error) run.inputsChanged(); }} />
        {tried && tooShort(reason, minChars) && <ul className="gp2-problems" role="alert"><li>Write a note {ofAtLeast(minChars)}.</li></ul>}
        <div className="gp2-actions">
          <button type="button" className="gp2-btn gp2-btn-primary" disabled={busy(run)} onClick={() => send(true)}>Approve need</button>
          <button type="button" className="gp2-btn gp2-btn-secondary" disabled={busy(run)} onClick={() => send(false)}>Reject need</button>
        </div>
      </div>
      <Outcome run={run} title="Purchase need decision" />
    </section>
  );
}

function IssueOrder({ need }: { need: { needId: string; partId: string; quantities: { unordered: number }; coverage: { orderableNow: number } } }) {
  const { events } = usePortal();
  const suppliers = useLoad(procurementApi.suppliers, events);
  const run = useOperation('ops', events);
  const [supplierId, setSupplier] = useState(''); const [qty, setQty] = useState(''); const [date, setDate] = useState(''); const [tried, setTried] = useState(false);
  const n = qty === '' ? need.coverage.orderableNow : Number(qty);
  const problems = orderProblems({ qty: n, unordered: need.quantities.unordered, orderableNow: need.coverage.orderableNow, supplierId, expectedDate: date, today: today() });
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const poId = run.operation?.state === 'committed' ? run.operation.result?.poId as string | undefined : undefined;
  return (
    <section className="gp2-panel" aria-labelledby="io-title"><h2 id="io-title">Issue purchase order</h2>
      <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit('/ops/purchase-orders', { supplierId, partId: need.partId, needs: [{ needId: need.needId, qty: n }], expectedDate: date }); }}>
        <label htmlFor="io-sup">Supplier</label>
        <select id="io-sup" value={supplierId} onChange={ev => { setSupplier(ev.target.value); changed(); }}>
          <option value="">Choose…</option>{(suppliers.data ?? []).filter(s => s.active).map(s => <option key={s.supplierId} value={s.supplierId}>{s.supplierId} · {s.name}</option>)}
        </select>
        <label htmlFor="io-qty">Quantity</label><input id="io-qty" type="number" min={1} step={1} value={qty === '' ? String(need.coverage.orderableNow) : qty} onChange={ev => { setQty(ev.target.value); changed(); }} />
        <label htmlFor="io-date">Expected delivery</label><input id="io-date" type="date" value={date} onChange={ev => { setDate(ev.target.value); changed(); }} />
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run) || run.operation?.state === 'committed'}>Issue order</button></div>
      </form>
      <Outcome run={run} title="Issue purchase order" />
      {poId && <p className="gp2-actions"><Link className="gp2-btn gp2-btn-secondary" to={`/portal/ops/purchase-orders/${poId}`}>Open {poId}</Link></p>}
    </section>
  );
}

function PurchaseRejection({ id, covered }: { id: string; covered: boolean }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [note, setNote] = useState(''); const [tried, setTried] = useState(false);
  const send = (reason: 'Rejected' | 'Covered') => { setTried(true); if (!tooShort(note, minChars)) void run.submit(`/ops/purchase-needs/${id}/purchase-rejection`, { reason, note: note.trim() }); };
  return (
    <section className="gp2-panel" aria-labelledby="pr-title"><h2 id="pr-title">Close without ordering</h2>
      <p className="gp2-muted">Closes the unordered quantity. Covered is for a shortfall need when nothing is uncovered any more.</p>
      <div className="gp2-form gp2-form-grid">
        <ReasonField id="pr-note" label="Note" value={note} onChange={v => { setNote(v); if (run.operation || run.error) run.inputsChanged(); }} />
        {tried && tooShort(note, minChars) && <ul className="gp2-problems" role="alert"><li>Write a note {ofAtLeast(minChars)}.</li></ul>}
        <div className="gp2-actions">
          {covered && <button type="button" className="gp2-btn gp2-btn-secondary" disabled={busy(run)} onClick={() => send('Covered')}>Close as covered</button>}
          <button type="button" className="gp2-btn gp2-btn-secondary" disabled={busy(run)} onClick={() => send('Rejected')}>Reject purchase</button>
        </div>
      </div>
      <Outcome run={run} title="Close purchase need" />
    </section>
  );
}

// ---- Purchase orders --------------------------------------------------------------------------------------------------

export function PurchaseOrders({ supplier = false }: { supplier?: boolean }) {
  const { events } = usePortal();
  const list = useLoad(supplier ? procurementApi.supplierOrders : procurementApi.orders, events, [supplier]);
  const base = supplier ? '/portal/supplier/purchase-orders' : '/portal/ops/purchase-orders';
  const [params] = useSearchParams();
  const supplierId = supplier ? null : params.get('supplierId');
  const controls = useListToolbar(list.data, { search: o => [o.poId,o.partId,o.partName,o.supplierId,o.status], orderBy: o => o.issuedAt, filters: openClosed(orderClosed), include: o => !supplierId || o.supplierId === supplierId, initialFilter: supplierId ? 'All' : 'Open' });
  return (
    <>
      <div className="gp2-title"><h1>Purchase orders</h1><p className="gp2-muted">{supplier ? 'Orders issued to your company.' : 'Orders issued to suppliers. Open = not shipped + in transit + disputed.'}</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}{supplierId && <p className="gp2-note">Supplier: {supplierId} · <Link to="/portal/ops/purchase-orders">Clear supplier filter</Link></p>}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No purchase orders.</p> : (
          <TableRegion label="Purchase orders table"><table className="gp2-table" data-testid="orders-table"><caption className="gp2-sr">Purchase orders</caption>
            <thead><tr><th scope="col">Order</th>{!supplier && <th scope="col">Supplier</th>}<th scope="col">Part</th><th scope="col">Ordered</th><th scope="col">Open</th><th scope="col">Accepted</th><th scope="col">Expected</th><th scope="col">Status</th></tr></thead>
            <tbody>{controls.rows.map(o => <tr key={o.poId}><td><Link to={`${base}/${o.poId}`}>{o.poId}</Link></td>{!supplier && <td>{o.supplierId}</td>}<td>{o.partId}{o.serialized && <span className="gp2-badge">Serialized</span>}</td>
              <td>{o.ordered}</td><td>{o.open}</td><td>{o.quantities.accepted}</td><td>{o.expectedDate}{o.proposedDate ? <span className="gp2-badge">{supplier ? `Your date ${o.proposedDate}: waiting for Procurement` : `Offered: ${o.proposedDate}`}</span>
                : supplier && o.dateOffer === 'Rejected' && o.status === 'Issued' && <span className="gp2-badge">Your date was refused: answer the order</span>}</td><td>{o.status}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

function OrderFacts({ o }: { o: PoView }) {
  return (
    <>
      <section className="gp2-panel" aria-labelledby="oq-title"><h2 id="oq-title">Quantities</h2>
        <p className="gp2-muted">These always add up to the {o.ordered} ordered.</p>
        <dl className="gp2-facts" data-testid="po-quantities">{PO_BUCKETS.map(b => <React.Fragment key={b.key}><dt>{b.label}</dt><dd>{o.quantities[b.key]}</dd></React.Fragment>)}</dl>
      </section>
      <section className="gp2-panel" aria-labelledby="oh-title"><h2 id="oh-title">History</h2>
        <p className="gp2-muted">Totals over the order&apos;s life; a replacement makes shipped larger than ordered.</p>
        <dl className="gp2-facts" data-testid="po-history"><dt>Shipped</dt><dd>{o.history.shipped}</dd><dt>Rejected (damaged)</dt><dd>{o.history.rejected}</dd><dt>Declared short</dt><dd>{o.history.shortDeclared}</dd>
          <dt>Found later</dt><dd>{o.history.found}</dd><dt>Replaced</dt><dd>{o.history.replaced}</dd><dt>Closed short</dt><dd>{o.history.closedShort}</dd></dl>
      </section>
    </>
  );
}

export function PurchaseOrderDetail({ supplier = false }: { supplier?: boolean }) {
  const { id = '' } = useParams();
  const { user, events } = usePortal();
  const o = useLoad(() => (supplier ? procurementApi.supplierOrder(id) : procurementApi.order(id)), events, [id, supplier]);
  const showRespond = useSticky(`respond:${id}`, supplier && o.data?.status === 'Issued');
  const showOffer = useSticky(`offer:${id}`, supplier && o.data?.status === 'Issued' && !o.data.dateProposal);
  const showDecide = useSticky(`decide:${id}`, !supplier && !!o.data?.dateProposal && hasRole(user, 'Procurement'));
  const showWithdraw = useSticky(`withdraw:${id}`, !supplier && (o.data?.quantities.unshipped ?? 0) > 0 && hasRole(user, 'Procurement'));
  // Procurement's decision is not an event of the supplier's portal, so this page asks again while the supplier waits for it.
  const { reload } = o; const waiting = supplier && !!o.data?.dateProposal;
  useEffect(() => { if (!waiting) return; const t = setInterval(() => { if (!document.hidden) void reload(); }, 15_000); return () => clearInterval(t); }, [waiting, reload]);
  const showShip = useSticky(`ship:${id}`, supplier && !!o.data?.supplierAccepted && (o.data?.quantities.unshipped ?? 0) > 0);
  if (o.error) return o.error.status === 404 ? <NotAvailable /> : <ErrorBanner status={o.error.status} body={o.error.body} onRefresh={() => void o.reload()} />;
  if (!o.data) return <Loading />;
  const d: PoDetail = o.data; const offered = supplier ? supplierOfferStatus(d) : null;
  return (
    <>
      <div className="gp2-title"><h1>Order {d.poId}</h1><p className="gp2-muted">{d.partId} · {d.partName} · {d.ordered} ordered · supplier {d.supplierId} · expected {d.expectedDate} · <strong>{d.status}</strong></p></div>
      {offered && <div className={`gp2-card gp2-tone-${offered.tone}`} role="status" data-testid="date-offer"><p className="gp2-card-title">{offered.title}</p><p className="gp2-card-detail">{offered.text}</p></div>}
      {!supplier && d.dateProposal && <p className="gp2-note" data-testid="date-offer">The supplier offers delivery on <strong>{d.dateProposal.date}</strong> instead of {d.expectedDate}. The order keeps its date until Procurement decides.</p>}
      {showDecide && <DecideDate po={d} />}
      {showRespond && <RespondOrder po={d} />}
      {showOffer && <OfferDate po={d} />}
      {showShip && <ShipOrder po={d} />}
      <OrderFacts o={d} />
      {showWithdraw && <WithdrawOrder po={d} />}
      {d.withdrawals.length > 0 && <section className="gp2-panel" aria-labelledby="wd-title"><h2 id="wd-title">Withdrawn by Procurement</h2>
        <TableRegion label="Withdrawn quantities"><table className="gp2-table" data-testid="withdrawals"><thead><tr><th scope="col">Quantity</th><th scope="col">Order&apos;s date</th><th scope="col">The supplier had</th>{!supplier && <th scope="col">Reason</th>}<th scope="col">Withdrawn at</th></tr></thead>
          <tbody>{d.withdrawals.map(w => <tr key={w.at}><td>{w.qty}</td><td>{w.expectedDate}</td><td>{w.supplierAccepted ? 'accepted the order' : 'not answered'}</td>{!supplier && <td>{w.reason ?? 'Text not available'}<span className="gp2-muted"> · {w.by}</span></td>}<td>{fmtDate(w.at)}</td></tr>)}</tbody></table></TableRegion>
      </section>}
      {d.dateHistory.length > 0 && <section className="gp2-panel" aria-labelledby="dh-title"><h2 id="dh-title">Delivery date offers</h2>
        <TableRegion label="Delivery date offers"><table className="gp2-table" data-testid="date-history"><thead><tr><th scope="col">Offer</th><th scope="col">Order&apos;s date</th><th scope="col">Offered</th><th scope="col">Supplier&apos;s reason</th><th scope="col">Outcome</th><th scope="col">Procurement&apos;s note</th><th scope="col">Closed at</th></tr></thead>
          <tbody>{d.dateHistory.map(x => <tr key={x.proposalId}><td><code title={x.proposalId}>{x.proposalId.slice(-8)}</code></td><td>{x.previousDate}</td><td>{x.date}</td><td>{x.reason ?? 'Text not available'}{x.by && <span className="gp2-muted"> · {x.by}</span>}</td><td>{x.outcome}</td>
            <td>{x.outcome === 'Withdrawn' ? '—' : x.decision ?? 'Text not available'}{x.outcome !== 'Withdrawn' && x.decidedBy && <span className="gp2-muted"> · {x.decidedBy}</span>}</td><td>{fmtDate(x.decidedAt)}</td></tr>)}</tbody></table></TableRegion>
      </section>}
      {d.links && <section className="gp2-panel" aria-labelledby="ol-title"><h2 id="ol-title">Needs covered</h2>
        <TableRegion label="Linked purchase needs"><table className="gp2-table"><thead><tr><th scope="col">Need</th><th scope="col">Linked</th><th scope="col">Delivered</th><th scope="col">Returned</th><th scope="col">Open</th><th scope="col">Need status</th></tr></thead>
          <tbody>{d.links.map(l => <tr key={l.needId}><td><Link to={`/portal/ops/purchase-needs/${l.needId}`}>{l.needId}</Link></td><td>{l.qty}</td><td>{l.delivered}</td><td>{l.returned}</td><td>{l.open}</td><td>{l.needStatus}</td></tr>)}</tbody></table></TableRegion>
      </section>}
      <section className="gp2-panel" aria-labelledby="os-title"><h2 id="os-title">Shipments</h2>
        {d.shipments.length === 0 ? <p className="gp2-empty">Nothing shipped yet.</p> :
          <TableRegion label="Purchase order shipments"><table className="gp2-table"><thead><tr><th scope="col">Shipment</th><th scope="col">Shipped</th><th scope="col">Accepted</th><th scope="col">Rejected</th><th scope="col">Short</th><th scope="col">Awaiting</th><th scope="col">Status</th></tr></thead>
            <tbody>{d.shipments.map(s => <tr key={s.shipmentId}><td>{supplier ? s.shipmentId : <Link to={`/portal/ops/inbound/${s.shipmentId}`}>{s.shipmentId}</Link>}</td><td>{s.shipped}</td><td>{s.accepted}</td><td>{s.rejected}</td><td>{s.shortDeclared}</td><td>{s.awaiting}</td><td>{s.status}</td></tr>)}</tbody></table></TableRegion>}
      </section>
      {d.discrepancies.length > 0 && <section className="gp2-panel" aria-labelledby="od-title"><h2 id="od-title">Discrepancies</h2>
        <TableRegion label="Purchase order discrepancies"><table className="gp2-table"><thead><tr><th scope="col">Discrepancy</th><th scope="col">Type</th><th scope="col">Qty</th><th scope="col">Open</th><th scope="col">Status</th></tr></thead>
          <tbody>{d.discrepancies.map(x => <tr key={x.discrepancyId}><td>{supplier ? x.discrepancyId : <Link to={`/portal/ops/discrepancies/${x.discrepancyId}`}>{x.discrepancyId}</Link>}</td><td>{x.type}</td><td>{x.qty}</td><td>{x.open}</td><td>{x.status}</td></tr>)}</tbody></table></TableRegion>
      </section>}
    </>
  );
}

/** FR-PR-05: only Procurement changes the date of an order. */
function DecideDate({ po }: { po: PoDetail }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [note, setNote] = useState(''); const [tried, setTried] = useState(false);
  const offer = po.dateProposal;
  const send = (approve: boolean) => { setTried(true); if (offer && !tooShort(note, minChars)) void run.submit(`/ops/purchase-orders/${po.poId}/date-decision`, { proposalId: offer.proposalId, proposedDate: offer.date, approve, reason: note.trim() }); };
  return (
    <section className="gp2-panel" aria-labelledby="dd-title"><h2 id="dd-title">Decide the delivery date</h2>
      {offer && <>
        <dl className="gp2-facts"><dt>Order&apos;s date</dt><dd>{po.expectedDate}</dd><dt>Offered</dt><dd><strong>{offer.date}</strong></dd><dt>Supplier&apos;s reason</dt><dd>{offer.reason ?? 'Text not available'}</dd><dt>Offered by</dt><dd>{offer.by} · {fmtDate(offer.at)}</dd><dt>Offer</dt><dd><code title={offer.proposalId}>{offer.proposalId.slice(-8)}</code></dd></dl>
        <p className="gp2-muted">Approving sets the offered date, and the order is then accepted. Refusing keeps {po.expectedDate}: the supplier accepts it, offers again or declines.</p>
        <div className="gp2-form gp2-form-grid">
          <ReasonField id="dd-note" label="Note" value={note} onChange={v => { setNote(v); if (run.operation || run.error) run.inputsChanged(); }} />
          {tried && tooShort(note, minChars) && <ul className="gp2-problems" role="alert"><li>Write a note {ofAtLeast(minChars)}.</li></ul>}
          <div className="gp2-actions">
            <button type="button" className="gp2-btn gp2-btn-primary" disabled={busy(run)} onClick={() => send(true)}>Approve {offer.date}</button>
            <button type="button" className="gp2-btn gp2-btn-secondary" disabled={busy(run)} onClick={() => send(false)}>Refuse, keep {po.expectedDate}</button>
          </div>
        </div>
      </>}
      <Outcome run={run} title="Delivery date decision" />
    </section>
  );
}

/** CC-28 (WA-13): the way out of an order the supplier never answers, or accepted and did not ship by its date. */
function WithdrawOrder({ po }: { po: PoDetail }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const state = withdrawalState(po, new Date().toISOString().slice(0, 10)); const left = po.quantities.unshipped;
  if (state === 'none' && !shows(run)) return null;
  return (
    <section className="gp2-panel" aria-labelledby="wo-title"><h2 id="wo-title">Withdraw what is not shipped</h2>
      {state === 'after-date' && <p className="gp2-muted">The supplier accepted this order for {po.expectedDate}. If part of it is still not shipped after that date, you can withdraw it here.</p>}
      {state === 'allowed' && <>
        <p className="gp2-muted">{po.supplierAccepted ? `The delivery date ${po.expectedDate} has passed.` : `The supplier has not accepted this order, issued ${fmtDate(po.issuedAt)}.`} Withdrawing takes back {left} not shipped and returns {left === 1 ? 'it' : 'them'} to the purchase needs, which can then be ordered again. Units already shipped stay on this order.</p>
        <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!tooShort(reason, minChars)) void run.submit(`/ops/purchase-orders/${po.poId}/withdrawal`, { qty: left, reason: reason.trim() }); }}>
          <ReasonField id="wo-reason" label="Reason" value={reason} onChange={v => { setReason(v); if (run.operation || run.error) run.inputsChanged(); }} />
          {tried && tooShort(reason, minChars) && <ul className="gp2-problems" role="alert"><li>Write a reason {ofAtLeast(minChars)}.</li></ul>}
          <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-secondary" disabled={busy(run)}>Withdraw {left} not shipped</button></div>
        </form>
      </>}
      <Outcome run={run} title="Order withdrawal" />
    </section>
  );
}

function OfferDate({ po }: { po: PoDetail }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('supplier', events);
  const [date, setDate] = useState(''); const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  const problems = dateOfferProblems({ proposedDate: date, expectedDate: po.expectedDate, today: today(), reason, minChars });
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const open = po.status === 'Issued' && !po.dateProposal;
  if (!open && !shows(run)) return null;
  return (
    <section className="gp2-panel" aria-labelledby="of-title"><h2 id="of-title">Offer another delivery date</h2>
      {open && <>
        <p className="gp2-muted">Procurement decides. If they approve, the order is accepted with your date; if they refuse, it stays open with {po.expectedDate}.</p>
        <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit(`/supplier/purchase-orders/${po.poId}/date-proposal`, { proposedDate: date, reason: reason.trim() }); }}>
          <label htmlFor="of-date">Date you can deliver</label><input id="of-date" type="date" value={date} onChange={ev => { setDate(ev.target.value); changed(); }} />
          <ReasonField id="of-reason" label="Reason" value={reason} onChange={v => { setReason(v); changed(); }} />
          {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
          <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-secondary" disabled={busy(run)}>Send to Procurement</button></div>
        </form>
      </>}
      <Outcome run={run} title="Delivery date offer" />
    </section>
  );
}

function RespondOrder({ po }: { po: PoDetail }) {
  const poId = po.poId;
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('supplier', events);
  const [reason, setReason] = useState(''); const [tried, setTried] = useState(false);
  if (po.status !== 'Issued' && !shows(run)) return null;
  return (
    <section className="gp2-panel" aria-labelledby="ro-title"><h2 id="ro-title">Respond to this order</h2>
      {po.status === 'Issued' && <>
        <p className="gp2-muted">Accepting confirms delivery on {po.expectedDate}.{po.dateProposal ? ' Accepting or declining now withdraws the date you offered.' : ''}</p>
        <div className="gp2-form gp2-form-grid">
          <ReasonField id="ro-reason" label="Reason, needed to decline" value={reason} onChange={v => { setReason(v); if (run.operation || run.error) run.inputsChanged(); }} />
          {tried && tooShort(reason, minChars) && <ul className="gp2-problems" role="alert"><li>A decline needs a reason {ofAtLeast(minChars)}.</li></ul>}
          <div className="gp2-actions">
            <button type="button" className="gp2-btn gp2-btn-primary" disabled={busy(run)} onClick={() => void run.submit(`/supplier/purchase-orders/${poId}/response`, { accept: true, expectedDate: po.expectedDate })}>Accept order for {po.expectedDate}</button>
            <button type="button" className="gp2-btn gp2-btn-secondary" disabled={busy(run)} onClick={() => { setTried(true); if (!tooShort(reason, minChars)) void run.submit(`/supplier/purchase-orders/${poId}/response`, { accept: false, reason: reason.trim() }); }}>Decline whole order</button>
          </div>
        </div>
      </>}
      <Outcome run={run} title="Order response" />
    </section>
  );
}

function ShipOrder({ po }: { po: PoView }) {
  const { events } = usePortal();
  const run = useOperation('supplier', events);
  const [qty, setQty] = useState(''); const [serialsText, setSerials] = useState(''); const [tried, setTried] = useState(false);
  const n = qty === '' ? po.quantities.unshipped : Number(qty);
  const serial = parseSerials(serialsText, n);
  const problems = [!(Number.isInteger(n) && n >= 1) && 'Enter a whole quantity of at least 1.', n > po.quantities.unshipped && `Only ${po.quantities.unshipped} is not shipped yet.`,
    ...(po.serialized ? serial.problems : [])].filter(Boolean) as string[];
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  return (
    <section className="gp2-panel" aria-labelledby="so-title"><h2 id="so-title">Ship</h2>
      <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit(`/supplier/purchase-orders/${po.poId}/shipments`, { qty: n, ...(po.serialized ? { serials: serial.serials } : {}) }); }}>
        <label htmlFor="so-qty">Quantity</label><input id="so-qty" type="number" min={1} max={po.quantities.unshipped} step={1} value={qty === '' ? String(po.quantities.unshipped) : qty} onChange={ev => { setQty(ev.target.value); changed(); }} />
        {po.serialized && <SerialEntry id="so-ser" qty={n} value={serialsText} onChange={v => { setSerials(v); changed(); }} />}
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run)}>Ship</button></div>
      </form>
      <Outcome run={run} title="Shipment" />
    </section>
  );
}

export function SupplierShipments() {
  const { events } = usePortal();
  const list = useLoad(procurementApi.supplierShipments, events);
  const controls = useListToolbar(list.data, { search: s => [s.shipmentId,s.poId,s.partId,s.partName,s.supplierId,s.status], orderBy: s => s.shippedAt, filters: openClosed(shipmentClosed) });
  return (
    <>
      <div className="gp2-title"><h1>My shipments</h1><p className="gp2-muted">Shipments you sent, and what the warehouse has counted.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}{!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No shipments yet.</p> : <InboundTable rows={controls.rows} link={false} />}</section>
    </>
  );
}

// ---- W-05 / W-09 Inbound shipments and receipt -------------------------------------------------------------------------

function InboundTable({ rows, link }: { rows: Awaited<ReturnType<typeof procurementApi.inbound>>; link: boolean }) {
  return (
    <TableRegion label="Inbound shipments table"><table className="gp2-table" data-testid="inbound-table"><caption className="gp2-sr">Inbound shipments</caption>
      <thead><tr><th scope="col">Shipment</th><th scope="col">Order</th><th scope="col">Part</th><th scope="col">Supplier</th><th scope="col">Shipped</th><th scope="col">Accepted</th><th scope="col">Awaiting</th><th scope="col">Status</th><th scope="col">Shipped at</th></tr></thead>
      <tbody>{rows.map(s => <tr key={s.shipmentId}><td>{link ? <Link to={`/portal/ops/inbound/${s.shipmentId}`}>{s.shipmentId}</Link> : s.shipmentId}</td><td>{s.poId}</td>
        <td>{s.partId}{s.serialized && <span className="gp2-badge">Serialized</span>}</td><td>{s.supplierId}</td><td>{s.shipped}</td><td>{s.accepted}</td><td>{s.awaiting}</td><td>{s.status}</td><td>{fmtDate(s.shippedAt)}</td></tr>)}</tbody>
    </table></TableRegion>
  );
}

export function InboundShipments() {
  const { events } = usePortal();
  const list = useLoad(procurementApi.inbound, events);
  const controls = useListToolbar(list.data, { search: s => [s.shipmentId,s.poId,s.partId,s.partName,s.supplierId,s.status], orderBy: s => s.shippedAt, filters: openClosed(shipmentClosed) });
  return (
    <>
      <div className="gp2-title"><h1>Inbound shipments</h1><p className="gp2-muted">Supplier shipments to the warehouse. Receive them when they arrive.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}{!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No inbound shipments.</p> : <InboundTable rows={controls.rows} link />}</section>
    </>
  );
}

export function InboundDetailPage() {
  const { id = '' } = useParams();
  const { user, events } = usePortal();
  const s = useLoad(() => procurementApi.inboundOne(id), events, [id]);
  const showReceive = useSticky(`receive:${id}`, (s.data?.awaiting ?? 0) > 0 && hasRole(user, 'Warehouse'));
  if (s.error) return s.error.status === 404 ? <NotAvailable /> : <ErrorBanner status={s.error.status} body={s.error.body} onRefresh={() => void s.reload()} />;
  if (!s.data) return <Loading />;
  const d = s.data;
  return (
    <>
      <div className="gp2-title"><h1>Inbound {d.shipmentId}</h1><p className="gp2-muted">{d.partId} · {d.partName} from {d.supplierId} for <Link to={`/portal/ops/purchase-orders/${d.poId}`}>{d.poId}</Link> · <strong>{d.status}</strong></p></div>
      <section className="gp2-panel" aria-labelledby="ib-facts"><h2 id="ib-facts">Counts</h2>
        <dl className="gp2-facts"><dt>Shipped</dt><dd>{d.shipped}</dd><dt>Accepted</dt><dd>{d.accepted}</dd><dt>Rejected (damaged)</dt><dd>{d.rejected}</dd><dt>Declared short</dt><dd>{d.shortDeclared}</dd><dt>Still awaited</dt><dd><strong>{d.awaiting}</strong></dd></dl>
      </section>
      {showReceive && <ReceiveForm key={d.shipmentId} d={d} />}
      {d.receipts.length > 0 && <section className="gp2-panel" aria-labelledby="ib-rc"><h2 id="ib-rc">Receipts</h2>
        <TableRegion label="Inbound receipts"><table className="gp2-table"><thead><tr><th scope="col">No.</th><th scope="col">Accepted</th><th scope="col">Damaged</th><th scope="col">Short</th><th scope="col">Mismatch</th><th scope="col">Discrepancies</th><th scope="col">By</th><th scope="col">At</th></tr></thead>
          <tbody>{d.receipts.map(r => <tr key={r.receiptNo}><td>{r.receiptNo}{r.final ? ' (final)' : ''}</td><td>{r.accepted}</td><td>{r.damaged}</td><td>{r.shortage}</td><td>{r.mismatch}</td>
            <td>{r.discrepancyIds.map(x => <Link key={x} to={`/portal/ops/discrepancies/${x}`}>{x} </Link>)}</td><td>{r.receivedBy}</td><td>{fmtDate(r.receivedAt)}</td></tr>)}</tbody></table></TableRegion>
      </section>}
      {d.serialized && d.serials.length > 0 && <section className="gp2-panel" aria-labelledby="ib-sn"><h2 id="ib-sn">Serial numbers</h2>
        <TableRegion label="Inbound serial history"><table className="gp2-table"><thead><tr><th scope="col">Serial</th><th scope="col">Now</th><th scope="col">History</th></tr></thead>
          <tbody>{d.serials.map(x => <tr key={x.serialNo ?? '?'}><td>{x.serialNo ?? 'Unknown'}</td><td>{x.status}</td><td>{x.events.join(' → ')}</td></tr>)}</tbody></table></TableRegion>
      </section>}
    </>
  );
}

/** W-09 and U-07 (FDP-06): the same receipt form for an inbound shipment at the warehouse and an outbound one at a unit. */
export function ReceiveForm({ d, portal = 'ops', path, intro }: { d: { shipmentId: string; awaiting: number; serialized: boolean }; portal?: 'ops' | 'unit'; path?: string; intro?: string }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation(portal, events);
  const empty = () => ({ accepted: '', damaged: '0', shortage: '0', note: '', acc: '', dam: '', missing: '', unknown: '' });
  const [f, setF] = useState(empty);
  const submittedAwaiting = useRef<number | null>(null);
  const [final, setFinal] = useState(false); const [tried, setTried] = useState(false);
  const num = (v: string) => (v === '' ? 0 : Number(v));
  const accepted = f.accepted === '' ? d.awaiting : num(f.accepted);
  const counts = { awaiting: d.awaiting, accepted, damaged: num(f.damaged), shortage: num(f.shortage), final, note: f.note, minChars };
  const lines = (t: string) => t.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const problems = receiptProblems(counts);
  if (d.serialized) {
    if (lines(f.acc).length !== accepted) problems.push(`List ${accepted} accepted serial numbers.`);
    if (lines(f.dam).length !== counts.damaged) problems.push(`List ${counts.damaged} damaged serial numbers.`);
  }
  const set = (k: keyof typeof f) => (v: string) => { setF(x => ({ ...x, [k]: v })); if (run.operation || run.error) run.inputsChanged(); };
  const submit = (ev: React.FormEvent) => {
    ev.preventDefault(); setTried(true);
    if (problems.length || d.awaiting <= 0 || run.operation?.state === 'committed' || busy(run)) return;
    submittedAwaiting.current = d.awaiting;
    void run.submit(path ?? `/ops/inbound-shipments/${d.shipmentId}/receipts`, {
      acceptedQty: accepted, damagedQty: counts.damaged, shortageQty: final ? 0 : counts.shortage, final, ...(f.note.trim() ? { note: f.note.trim() } : {}),
      ...(d.serialized ? { acceptedSerials: lines(f.acc), damagedSerials: lines(f.dam), ...(lines(f.missing).length ? { missingSerials: lines(f.missing) } : {}), ...(lines(f.unknown).length ? { presentedUnknownSerials: lines(f.unknown) } : {}) } : {})
    });
  };
  const area = (id: string, label: string, k: 'acc' | 'dam' | 'missing' | 'unknown') => <><label htmlFor={id}>{label}</label><textarea id={id} rows={3} spellCheck={false} value={f[k]} onChange={e => set(k)(e.target.value)} /></>;
  const committed = run.operation?.state === 'committed';
  const result = run.operation?.result;
  const expectedAwaiting = typeof result?.awaiting === 'number' ? result.awaiting :
    typeof result?.total === 'number' && submittedAwaiting.current !== null ? submittedAwaiting.current - result.total : undefined;
  const canReceiveAgain = committed && run.operation?.projectionStatus === 'applied' &&
    typeof expectedAwaiting === 'number' && d.awaiting > 0 && d.awaiting <= expectedAwaiting;
  const newReceipt = () => { setF(empty()); setFinal(false); setTried(false); run.startNew(); };
  return (
    <section className="gp2-panel" aria-labelledby="rc-title"><h2 id="rc-title">Receive</h2>
      <p className="gp2-muted">{intro ?? 'Accepted units go to stock and to waiting requests first-come first-served. Damaged units go to quarantine. Short or wrong units open one discrepancy.'}</p>
      {!committed && d.awaiting > 0 && <form className="gp2-form gp2-form-grid" noValidate onSubmit={submit}>
        <label htmlFor="rc-acc">Accepted</label><input id="rc-acc" type="number" min={0} step={1} value={f.accepted === '' ? String(d.awaiting) : f.accepted} onChange={e => set('accepted')(e.target.value)} />
        <label htmlFor="rc-dam">Damaged</label><input id="rc-dam" type="number" min={0} step={1} value={f.damaged} onChange={e => set('damaged')(e.target.value)} />
        {!final && <><label htmlFor="rc-short">Short (declared missing)</label><input id="rc-short" type="number" min={0} step={1} value={f.shortage} onChange={e => set('shortage')(e.target.value)} /></>}
        <label className="gp2-check"><input type="checkbox" checked={final} onChange={e => { setFinal(e.target.checked); if (run.operation || run.error) run.inputsChanged(); }} /> Final count: whatever is not counted now is short</label>
        {d.serialized && <>
          {area('rc-sa', 'Accepted serial numbers (one per line)', 'acc')}
          {area('rc-sd', 'Damaged serial numbers', 'dam')}
          {area('rc-sm', 'Listed but missing serial numbers (empty with Final: the rest of the list)', 'missing')}
          {area('rc-su', 'Serial numbers that arrived but are not on the list', 'unknown')}
        </>}
        <ReasonField id="rc-note" label="Note on damage or shortage" value={f.note} onChange={set('note')} optional={!(counts.damaged > 0 || counts.shortage > 0 || (final && accepted + counts.damaged < d.awaiting))} />
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run) || run.operation?.state === 'committed'}>Record receipt</button></div>
      </form>}
      {d.awaiting === 0 && <p className="gp2-muted" role="status">All units in this shipment are accounted for.</p>}
      {canReceiveAgain && <button type="button" className="gp2-btn gp2-btn-secondary" onClick={newReceipt}>Record another receipt</button>}
      <Outcome run={run} title="Receipt" />
    </section>
  );
}

// ---- M-05 Discrepancies ---------------------------------------------------------------------------------------------

export function Discrepancies() {
  const { events } = usePortal();
  const list = useLoad(procurementApi.discrepancies, events);
  const controls = useListToolbar(list.data, { search: x => [x.discrepancyId,x.direction,x.type,x.partId,x.poId,x.status], orderBy: x => x.raisedAt, filters: openClosed(discrepancyClosed) });
  return (
    <>
      <div className="gp2-title"><h1>Discrepancies</h1><p className="gp2-muted">Damaged, short or mismatched units from receipts. Open ones first.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No discrepancies.</p> : (
          <TableRegion label="Discrepancies table"><table className="gp2-table" data-testid="discrepancies-table"><caption className="gp2-sr">Discrepancies</caption>
            <thead><tr><th scope="col">Discrepancy</th><th scope="col">Direction</th><th scope="col">Type</th><th scope="col">Part</th><th scope="col">Order</th><th scope="col">Qty</th><th scope="col">Open</th><th scope="col">Status</th><th scope="col">Raised</th></tr></thead>
            <tbody>{controls.rows.map(x => <tr key={x.discrepancyId}><td><Link to={`/portal/ops/discrepancies/${x.discrepancyId}`}>{x.discrepancyId}</Link></td><td>{x.direction}</td><td>{x.type}</td><td>{x.partId}</td>
              <td>{x.poId ? <Link to={`/portal/ops/purchase-orders/${x.poId}`}>{x.poId}</Link> : '—'}</td><td>{x.qty}</td><td>{x.open}</td><td>{x.status}</td><td>{fmtDate(x.raisedAt)}</td></tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

const RESOLUTION_HELP: Record<string, string> = {
  Found: 'The units are here after all: they go to stock and to waiting requests.',
  Replace: 'The supplier sends them again: they go back to not shipped on the order.',
  CloseShort: 'Not coming: the order closes these units and the needs can order them again.',
  // outbound (a unit's receipt), FDP-07
  Reissue: 'Send them again: the request waits at its original place in line; if no stock is free, a purchase need is raised.',
  Settle: 'Close them for this request: the unit will not get them and the quota is not returned.'
};
const OUTBOUND_FOUND = 'The units are at the unit after all: they count as received there.';

export function DiscrepancyDetailPage() {
  const { id = '' } = useParams();
  const { user, events } = usePortal();
  const d = useLoad(() => procurementApi.discrepancy(id), events, [id]);
  const showResolve = useSticky(`resolve:${id}`, (d.data?.open ?? 0) > 0 && hasRole(user, 'Management'));
  if (d.error) return d.error.status === 404 ? <NotAvailable /> : <ErrorBanner status={d.error.status} body={d.error.body} onRefresh={() => void d.reload()} />;
  if (!d.data) return <Loading />;
  const x = d.data;
  return (
    <>
      <div className="gp2-title"><h1>Discrepancy {x.discrepancyId}</h1><p className="gp2-muted">{x.type} · {x.direction} · {x.partId} · shipment {x.shipmentId}{x.requestId ? <> · request <Link to={`/portal/ops/requests/${x.requestId}`}>{x.requestId}</Link></> : ''}{x.poId ? <> · order <Link to={`/portal/ops/purchase-orders/${x.poId}`}>{x.poId}</Link></> : ''} · <strong>{x.status}</strong></p></div>
      <section className="gp2-panel" aria-labelledby="dd-facts"><h2 id="dd-facts">Details</h2>
        <dl className="gp2-facts"><dt>Quantity</dt><dd>{x.qty}</dd><dt>Resolved</dt><dd>{x.resolved}</dd><dt>Open</dt><dd><strong>{x.open}</strong></dd>{x.reason && <><dt>Reason</dt><dd>{x.reason}</dd></>}</dl>
        {x.expectedSerials.length > 0 && <p>Listed serials: {x.expectedSerials.map(s => `${s.serialNo ?? '?'}${s.resolved ? ' (resolved)' : ''}`).join(', ')}</p>}
        {x.presentedSerials.length > 0 && <p>Arrived but not listed: {x.presentedSerials.map(s => s.serialNo ?? '?').join(', ')}</p>}
        {x.resolutions.length > 0 && <TableRegion label="Discrepancy resolutions"><table className="gp2-table"><caption>Resolutions</caption><thead><tr><th scope="col">Resolution</th><th scope="col">Qty</th><th scope="col">Serials</th><th scope="col">By</th><th scope="col">At</th></tr></thead>
          <tbody>{x.resolutions.map((r, i) => <tr key={i}><td>{r.resolution}</td><td>{r.qty}</td><td>{r.serials.join(', ')}</td><td>{r.by}</td><td>{fmtDate(r.at)}</td></tr>)}</tbody></table></TableRegion>}
      </section>
      {showResolve && <ResolveForm d={x} />}
    </>
  );
}

function ResolveForm({ d }: { d: { discrepancyId: string; direction: string; type: string; open: number; serialized: boolean; allowedResolutions: string[]; expectedSerials: { serialNo: string | null; resolved: boolean }[] } }) {
  const minChars = useMinChars();
  const { events } = usePortal();
  const run = useOperation('ops', events);
  const [resolution, setResolution] = useState(''); const [qty, setQty] = useState(''); const [serials, setSerials] = useState<string[]>([]);
  const [decision, setDecision] = useState(''); const [disposition, setDisposition] = useState(''); const [tried, setTried] = useState(false);
  const n = d.serialized ? serials.length : qty === '' ? d.open : Number(qty);
  const needsDisposition = d.type === 'Damaged' && resolution !== '' && resolution !== 'Found';
  const problems = [!resolution && 'Choose a resolution.', !(Number.isInteger(n) && n >= 1) && (d.serialized ? 'Tick the serial numbers this resolution covers.' : 'Enter a whole quantity of at least 1.'),
    n > d.open && `Only ${d.open} is still open.`, tooShort(decision, minChars) && `Write a decision note ${ofAtLeast(minChars)}.`,
    needsDisposition && tooShort(disposition, minChars) && `Damaged units leave quarantine only with a disposition note ${atLeastNote(minChars)}.`].filter(Boolean) as string[];
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const open = d.expectedSerials.filter(s => !s.resolved && s.serialNo);
  return (
    <section className="gp2-panel" aria-labelledby="rs-title"><h2 id="rs-title">Resolve</h2>
      <form className="gp2-form gp2-form-grid" noValidate onSubmit={ev => { ev.preventDefault(); setTried(true); if (!problems.length) void run.submit(`/ops/discrepancies/${d.discrepancyId}/resolution`, {
        resolution, qty: n, ...(d.serialized ? { serials } : {}), decision: decision.trim(), ...(disposition.trim() ? { disposition: disposition.trim() } : {}) }); }}>
        <fieldset><legend>Resolution</legend>
          {d.allowedResolutions.map(r => <label key={r} className="gp2-check"><input type="radio" name="rs" value={r} checked={resolution === r} onChange={() => { setResolution(r); changed(); }} /> {r} <span className="gp2-muted">{d.direction === 'outbound' && r === 'Found' ? OUTBOUND_FOUND : RESOLUTION_HELP[r]}</span></label>)}
        </fieldset>
        {d.serialized ? <fieldset><legend>Serial numbers</legend>{open.map(s => <label key={s.serialNo} className="gp2-check"><input type="checkbox" checked={serials.includes(s.serialNo!)}
          onChange={e => { setSerials(x => e.target.checked ? [...x, s.serialNo!] : x.filter(y => y !== s.serialNo)); changed(); }} /> {s.serialNo}</label>)}</fieldset>
          : <><label htmlFor="rs-qty">Quantity</label><input id="rs-qty" type="number" min={1} max={d.open} step={1} value={qty === '' ? String(d.open) : qty} onChange={e => { setQty(e.target.value); changed(); }} /></>}
        <ReasonField id="rs-dec" label="Decision note" value={decision} onChange={v => { setDecision(v); changed(); }} />
        {needsDisposition && <ReasonField id="rs-disp" label="Disposition of the damaged units" value={disposition} onChange={v => { setDisposition(v); changed(); }} />}
        {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy(run)}>Resolve</button></div>
      </form>
      <Outcome run={run} title="Resolution" />
    </section>
  );
}
