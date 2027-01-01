/**
 * Operations portal, Phase 02 (UI/UX V1): W-02 Fulfilment queue with Dispatch and Continue allocation, W-03 Dispatch
 * (quantity and SerialEntry), W-04 Shipments (GP2 outbound, GP1 shipments as Legacy, read-only) and the shipment
 * detail. Dispatch is four steps: W-02 -> W-03 -> quantity and serials -> Dispatch.
 */
import { CarrierPanel } from './DeliveryPages';
import React, { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ErrorBanner, NotAvailable, OperationStatusCard, useListToolbar, TableRegion } from './components';
import { openClosed, shipmentClosed } from './listFilters';
import { hasRole, usePortal } from './context';
import { OPEN_STATES } from './operation';
import { dispatchProblems, fmtDate, parseSerials, requestsApi, statusLabel, useLoad, type ShipmentSummary, type StockRow } from './requests';
import { deliveryApi } from './delivery';
import { useOperation, type OperationRun } from './useOperation';

const resetOn = (run: OperationRun) => (a: string) => { if (a === 'edit-new' || a === 'try-again-new' || a === 'submit-new') run.startNew(); };
const isOpen = (run: OperationRun) => !!run.operation && OPEN_STATES.includes(run.operation.state);
const Loading = () => <p className="gp2-muted" role="status">Loading…</p>;

// ---- W-02 Fulfilment queue ------------------------------------------------------------------------------------------

export function FulfilmentQueue() {
  const { user, events } = usePortal();
  const list = useLoad(requestsApi.fulfilment, events);
  const stock = useLoad(requestsApi.inventory, events);
  const pending = (stock.data ?? []).filter(s => s.allocationPending);
  const warehouse = hasRole(user, 'Warehouse');
  const controls = useListToolbar(list.data, { search: r => [r.requestId,r.unitId,r.partId,r.partName,r.status], orderBy: r => r.requestedAt, orders: ['FIFO','Newest','Oldest'], initialOrder: 'FIFO' });
  return (
    <>
      <div className="gp2-title"><h1>Fulfilment queue</h1><p className="gp2-muted">Approved requests with reserved stock or waiting for stock, in FIFO order per part.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      {pending.length > 0 && <section className="gp2-panel" aria-labelledby="ap-title"><h2 id="ap-title">Stock free while requests wait</h2>
        <p className="gp2-muted">The system continues these allocations by itself in a few seconds. You can also continue now.</p>
        <ul className="gp2-list">{pending.map(s => <li key={`${s.partId}/${s.locationId}`}>{s.partId} at {s.locationId}: {s.available} available, {s.waitingRequests} waiting{warehouse && <> <ContinueAllocation s={s} /></>}</li>)}</ul>
      </section>}
      <section className="gp2-panel">{controls.toolbar}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">Nothing to fulfil.</p> : (
          <TableRegion label="Fulfilment queue table"><table className="gp2-table" data-testid="fulfilment-table"><caption className="gp2-sr">Fulfilment queue</caption>
            <thead><tr><th scope="col">FIFO</th><th scope="col">Request</th><th scope="col">Unit</th><th scope="col">Part</th><th scope="col">Reserved</th><th scope="col">Can dispatch</th><th scope="col">Waiting for stock</th><th scope="col">In transit</th><th scope="col">Status</th>{warehouse && <th scope="col"><span className="gp2-sr">Action</span></th>}</tr></thead>
            <tbody>{controls.rows.map(r => <tr key={r.requestId}><td>{r.approvalSeq}</td><td><Link to={`/portal/ops/requests/${r.requestId}`}>{r.requestId}</Link></td><td>{r.unitId}</td>
              <td>{r.partId}{r.serialized && <span className="gp2-badge">Serialized</span>}</td>
              <td>{r.quantities?.reserved ?? 0}</td><td><strong>{r.dispatchable}</strong></td><td>{r.quantities?.unallocated ?? 0}</td><td>{r.quantities?.inTransit ?? 0}</td><td>{statusLabel(r)}</td>
              {warehouse && <td>{r.dispatchable > 0 ? <Link className="gp2-btn gp2-btn-primary" to={`/portal/ops/dispatch/${r.requestId}`} aria-label={`Dispatch ${r.requestId}`}>Dispatch</Link> : null}</td>}
            </tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

function ContinueAllocation({ s }: { s: StockRow }) {
  const { events } = usePortal();
  const run = useOperation('ops', events);
  return (
    <>
      <button type="button" className="gp2-btn gp2-btn-secondary" disabled={run.sending || isOpen(run)} onClick={() => void run.submit('/ops/allocations/continue', { partId: s.partId, locationId: s.locationId })}>
        Continue allocation
      </button>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
      {(run.sending || run.operation) && <OperationStatusCard title={`Continue allocation ${s.partId}`} operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
    </>
  );
}

// ---- W-03 Dispatch ----------------------------------------------------------------------------------------------------

export function Dispatch() {
  const { requestId } = useParams();
  const { events } = usePortal();
  const queue = useLoad(requestsApi.fulfilment, events);
  const carriers = useLoad(deliveryApi.carriers, events);
  const [carrierId, setCarrierId] = useState('');
  const item = queue.data?.find(r => r.requestId === requestId);
  const run = useOperation('ops', events);
  const [qty, setQty] = useState('');
  const [serialsText, setSerialsText] = useState('');
  const [tried, setTried] = useState(false);
  if (queue.error) return <ErrorBanner status={queue.error.status} body={queue.error.body} onRefresh={() => void queue.reload()} />;
  if (!queue.data) return <Loading />;
  if (!item && !run.operation) return <NotAvailable />;
  const n = qty === '' ? item?.dispatchable ?? 0 : Number(qty);
  const problems = item ? dispatchProblems({ qty: n, dispatchable: item.dispatchable, serialized: item.serialized, serialsText }) : [];
  const changed = () => { if (run.operation || run.error) run.inputsChanged(); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); setTried(true);
    if (!item || problems.length) return;
    void run.submit('/ops/shipments', { requestId, qty: n, ...(carrierId ? { carrierId } : {}), ...(item.serialized ? { serials: parseSerials(serialsText, n).serials } : {}) });
  };
  const shipmentId = run.operation?.state === 'committed' ? (run.operation.result?.shipmentId as string | undefined) ?? run.operation.ref?.id : undefined;
  return (
    <>
      <div className="gp2-title"><h1>Dispatch {requestId}</h1><p className="gp2-muted">Moves reserved stock out of the warehouse to the unit. Recorded on the ledger.</p></div>
      {item && <section className="gp2-panel" aria-labelledby="d-facts"><h2 id="d-facts">Request</h2>
        <dl className="gp2-facts"><dt>Part</dt><dd>{item.partId} · {item.partName}{item.serialized && <span className="gp2-badge">Serialized</span>}</dd><dt>To</dt><dd>{item.unitId} · {item.unitName}</dd>
          <dt>Reserved</dt><dd>{item.quantities?.reserved ?? 0}</dd><dt>Can dispatch now</dt><dd><strong>{item.dispatchable}</strong>{item.pendingCancelQty ? ` (${item.pendingCancelQty} asked to cancel)` : ''}</dd>
          <dt>Already in transit</dt><dd>{item.quantities?.inTransit ?? 0}</dd></dl>
      </section>}
      <section className="gp2-panel" aria-labelledby="d-form"><h2 id="d-form">Quantity{item?.serialized ? ' and serial numbers' : ''}</h2>
        <form className="gp2-form gp2-form-grid" onSubmit={submit} noValidate>
          <label htmlFor="d-qty">Quantity to dispatch</label>
          <input id="d-qty" type="number" min={1} max={item?.dispatchable} step={1} value={qty === '' ? String(item?.dispatchable ?? '') : qty} onChange={e => { setQty(e.target.value); changed(); }} />
          <label htmlFor="d-carrier">Carrier (optional)</label>
          <select id="d-carrier" value={carrierId} onChange={e => { setCarrierId(e.target.value); changed(); }}>
            <option value="">Assign later</option>
            {(carriers.data ?? []).filter(c => c.active).map(c => <option key={c.carrierId} value={c.carrierId}>{c.carrierId} · {c.name}</option>)}
          </select>
          {carriers.error && <p className="gp2-muted">Carrier list unavailable. You can assign a carrier from the shipment after dispatch.</p>}
          {item?.serialized && <SerialEntry id="d-ser" qty={n} value={serialsText} onChange={v => { setSerialsText(v); changed(); }} />}
          {tried && problems.length > 0 && <ul className="gp2-problems" role="alert">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
          <div className="gp2-actions">
            <button type="submit" className="gp2-btn gp2-btn-primary" disabled={run.sending || isOpen(run) || run.operation?.state === 'committed'}>{run.sending ? 'Dispatching…' : 'Dispatch'}</button>
            <Link to="/portal/ops/fulfilment" className="gp2-btn gp2-btn-secondary">Back to the queue</Link>
          </div>
        </form>
        {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} />}
        {(run.sending || run.operation) && <OperationStatusCard title="Dispatch" operation={run.operation} sending={run.sending} onAction={resetOn(run)} />}
        {shipmentId && <p className="gp2-actions"><Link className="gp2-btn gp2-btn-secondary" to={`/portal/ops/shipments/${shipmentId}`}>Open {shipmentId}</Link></p>}
      </section>
    </>
  );
}

/** One serial number per unit, typed or scanned one per line; shows the count and what is wrong as the user types. */
export function SerialEntry({ id, qty, value, onChange }: { id: string; qty: number; value: string; onChange(v: string): void }) {
  const { serials, problems } = parseSerials(value, qty);
  return (
    <>
      <label htmlFor={id}>Serial numbers (one per unit)</label>
      <textarea id={id} rows={Math.min(8, Math.max(3, qty))} value={value} onChange={e => onChange(e.target.value)} aria-describedby={`${id}-count`} spellCheck={false} autoComplete="off" />
      <span id={`${id}-count`} className="gp2-hint gp2-muted" aria-live="polite">{serials.length} of {qty} entered{problems.length === 0 && serials.length > 0 ? ' · ready' : ''}</span>
    </>
  );
}

// ---- W-04 Shipments -----------------------------------------------------------------------------------------------------

export function Shipments() {
  const { events } = usePortal();
  const list = useLoad(requestsApi.shipments, events);
  const [params] = useSearchParams();
  const carrierId = params.get('carrierId');
  const controls = useListToolbar(list.data, { search: s => [s.shipmentId,s.requestId,s.partId,s.partName,s.status,s.from,s.to,s.carrierId], orderBy: s => s.dispatchedAt, filters: openClosed(shipmentClosed), include: s => !carrierId || s.carrierId === carrierId, initialFilter: carrierId ? 'All' : 'Open' });
  return (
    <>
      <div className="gp2-title"><h1>Shipments</h1><p className="gp2-muted">Outbound shipments recorded on the ledger. Legacy rows are GP1 shipments, shown read-only.</p></div>
      {list.error && <ErrorBanner status={list.error.status} body={list.error.body} onRefresh={() => void list.reload()} />}
      <section className="gp2-panel">{controls.toolbar}{carrierId && <p className="gp2-note">Carrier: {carrierId} · <Link to="/portal/ops/shipments">Clear carrier filter</Link></p>}
        {!list.data ? <Loading /> : controls.rows.length === 0 ? <p className="gp2-empty">No shipments yet.</p> : (
          <TableRegion label="Shipments table"><table className="gp2-table" data-testid="shipments-table"><caption className="gp2-sr">Shipments</caption>
            <thead><tr><th scope="col">Shipment</th><th scope="col">Request</th><th scope="col">Part</th><th scope="col">From</th><th scope="col">To</th><th scope="col">Shipped</th><th scope="col">Awaiting receipt</th><th scope="col">Status</th><th scope="col">Dispatched</th></tr></thead>
            <tbody>{controls.rows.map(s => <tr key={`${s.legacy ? 'gp1' : 'gp2'}-${s.shipmentId}`}>
              <td>{s.legacy ? <>{s.shipmentId} <span className="gp2-badge">Legacy</span></> : <Link to={`/portal/ops/shipments/${s.shipmentId}`}>{s.shipmentId}</Link>}</td>
              <td>{s.requestId ? <Link to={`/portal/ops/requests/${s.requestId}`}>{s.requestId}</Link> : '—'}</td>
              <td>{s.partId}{s.serialized && <span className="gp2-badge">Serialized</span>}</td><td>{s.from}</td><td>{s.to}</td><td>{s.shipped}</td><td>{s.awaiting ?? '—'}</td><td>{s.status}</td><td>{fmtDate(s.dispatchedAt)}</td>
            </tr>)}</tbody>
          </table></TableRegion>
        )}
      </section>
    </>
  );
}

export function ShipmentDetailPage() {
  const { id } = useParams();
  const { events } = usePortal();
  const d = useLoad(() => requestsApi.shipment(id!), events, [id]);
  if (d.error?.status === 404) return <NotAvailable />;
  if (d.error) return <ErrorBanner status={d.error.status} body={d.error.body} onRefresh={() => void d.reload()} />;
  if (!d.data) return <Loading />;
  const s = d.data;
  return (
    <>
      <div className="gp2-title"><h1>{s.shipmentId}</h1><p className="gp2-muted">{s.status} · ledger block {s.ledger.block}</p></div>
      <section className="gp2-panel" aria-labelledby="s-facts"><h2 id="s-facts">Shipment</h2>
        <dl className="gp2-facts"><dt>Request</dt><dd>{s.requestId ? <Link to={`/portal/ops/requests/${s.requestId}`}>{s.requestId}</Link> : '—'}</dd><dt>Part</dt><dd>{s.partId}</dd>
          <dt>From</dt><dd>{s.from}</dd><dt>To</dt><dd>{s.to ?? '—'}</dd><dt>Shipped</dt><dd>{s.shipped}</dd><dt>Awaiting receipt</dt><dd>{s.awaiting}</dd>
          <dt>Accepted</dt><dd>{s.accepted}</dd><dt>Carrier</dt><dd>{s.carrierId ?? 'Not assigned'}</dd><dt>Dispatched</dt><dd>{fmtDate(s.dispatchedAt)}</dd></dl>
      </section>
      <CarrierPanel s={s} />
      {s.serialized && <section className="gp2-panel" aria-labelledby="s-ser"><h2 id="s-ser">Serial numbers</h2>
        <TableRegion label="Shipment serial numbers"><table className="gp2-table"><caption className="gp2-sr">Serial numbers in this shipment</caption>
          <thead><tr><th scope="col">Serial number</th><th scope="col">Movement</th><th scope="col">From</th><th scope="col">To</th></tr></thead>
          <tbody>{s.serials.map((x, i) => <tr key={i}><td>{x.serialNo ?? '(not known here)'}</td><td>{x.event}</td><td>{x.from ?? '—'}</td><td>{x.to ?? '—'}</td></tr>)}</tbody>
        </table></TableRegion>
      </section>}
    </>
  );
}

/** U-03 and the Operations request detail: the request's outbound shipments. */
export function RequestShipments({ items, portal }: { items: ShipmentSummary[] | undefined; portal: 'unit' | 'ops' }) {
  if (!items || items.length === 0) return <p className="gp2-empty">No shipments yet.</p>;
  return (
    <TableRegion label="Shipments of this request"><table className="gp2-table" data-testid="request-shipments"><caption className="gp2-sr">Shipments of this request</caption>
      <thead><tr><th scope="col">Shipment</th><th scope="col">Shipped</th><th scope="col">Awaiting receipt</th><th scope="col">Accepted</th><th scope="col">Status</th><th scope="col">Dispatched</th></tr></thead>
      <tbody>{items.map(s => <tr key={s.shipmentId}>
        <td>{portal === 'ops' ? <Link to={`/portal/ops/shipments/${s.shipmentId}`}>{s.shipmentId}</Link> : s.shipmentId}{s.serialized && <span className="gp2-badge">Serialized</span>}</td>
        <td>{s.shipped}</td><td>{s.awaiting}</td><td>{s.accepted}</td><td>{s.status}</td><td>{fmtDate(s.dispatchedAt)}</td>
      </tr>)}</tbody>
    </table></TableRegion>
  );
}
