import React, { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Bell, Building2 } from 'lucide-react';
import { portalApi, listItems } from './api';
import { ErrorBanner, OperationStatusCard, TableRegion, useListToolbar } from './components';
import { usePortal } from './context';
import { requestsApi, fmtDate, useLoad } from './requests';
import { procurementApi } from './procurement';
import { deliveryApi } from './delivery';
import type { NoticeState } from './notices';

export function PartyCard() {
  const { portal, user, events } = usePortal();
  const profile = useLoad(() => portalApi.profile(portal), events, [portal]);
  const p = profile.data;
  return <section className="gp2-panel gp2-party" aria-label="Signed-in organization">
    <div className="gp2-party-head"><span className="gp2-kpi-icon"><Building2 size={19} aria-hidden="true" /></span><div><h2>{p?.name ?? 'Your party'}</h2>{p && (p.unitId || p.supplierId || p.carrierId) && <p className="gp2-muted">{p.unitId ? 'Unit' : p.supplierId ? 'Supplier' : 'Carrier'} · {p.unitId ?? p.supplierId ?? p.carrierId}</p>}</div></div>
    {profile.error && <ErrorBanner status={profile.error.status} body={profile.error.body} onRefresh={() => void profile.reload()} />}
    {!p && !profile.error && <p role="status">Loading party…</p>}
    <dl className="gp2-facts gp2-party-facts"><div><dt>Signed in as</dt><dd>{user.name}</dd></div><div><dt>Roles</dt><dd>{user.roles.join(' + ')}</dd></div>
      {p?.locationName && <div><dt>Location</dt><dd>{p.locationName}</dd></div>}
      {p?.active !== undefined && <div><dt>Status</dt><dd>{p.active ? 'Active' : 'Inactive'}</dd></div>}
      {p?.warehouseId && <div><dt>Configured warehouse</dt><dd>{p.warehouseId}</dd></div>}
    </dl>
  </section>;
}
export function NoticeBell({ state, markRead }: { state: NoticeState; markRead(): void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = React.useId();
  const count = state.items.filter(n => !n.read).length;
  return <div className="gp2-notices" onKeyDown={e => { if (e.key === 'Escape' && open) { setOpen(false); button.current?.focus(); } }}>
    <button ref={button} className="gp2-btn gp2-btn-secondary gp2-notice-trigger" type="button" aria-label={`Notifications, ${count} unread`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(v => !v)}><Bell size={18} aria-hidden="true" />{count > 0 && <span aria-hidden="true" className="gp2-notice-count">{count}</span>}</button>
    <span className="gp2-sr" aria-live="polite">{count} unread notifications. {count > 0 ? state.items[0]?.message : ''}</span>
    <section id={id} className="gp2-notice-dropdown" hidden={!open} aria-label="Notifications">
      <div className="gp2-notice-heading"><h2>Notifications</h2><button type="button" className="gp2-btn gp2-btn-secondary" disabled={!count} onClick={markRead}>Mark all read</button></div>
      {state.items.length ? <ul>{state.items.map(n => <li key={n.id}><Link to={n.href} onClick={() => setOpen(false)}>{!n.read && <span className="gp2-notice-unread">Unread · </span>}{n.message}{n.at && <small>{fmtDate(n.at)}</small>}</Link></li>)}</ul> : <p className="gp2-empty">No notifications yet.</p>}
    </section>
  </div>;
}
export function OperationDetailPage() {
  const { portal, events } = usePortal(); const { id } = useParams();
  const data = useLoad(() => portalApi.operation(portal, id!), events, [portal,id]);
  return <><div className="gp2-title"><h1>Operation detail</h1><p className="gp2-muted">Your operation and its recorded outcome.</p></div><section className="gp2-panel">
    {data.error ? <ErrorBanner status={data.error.status} body={data.error.body} /> : data.data ? <><dl className="gp2-facts"><dt>Operation</dt><dd>{data.data.operationId}</dd>{data.data.kind && <><dt>Kind</dt><dd>{data.data.kind}</dd></>}</dl><OperationStatusCard title="Operation status" operation={data.data} /></> : <p role="status">Loading…</p>}
    <Link to={`/portal/${portal}`}>Back to Overview</Link>
  </section></>;
}
export function SuppliersDirectory() {
  const { events } = usePortal(); const list = useLoad(procurementApi.suppliers, events); const navigate = useNavigate();
  return <><div className="gp2-title"><h1>Suppliers</h1><p className="gp2-muted">Supplier directory and purchase order activity.</p></div>{list.error && <ErrorBanner {...list.error} />}
    <section className="gp2-panel">{!list.data ? <p role="status">Loading…</p> : !list.data.length ? <p className="gp2-empty">No suppliers.</p> :
      <TableRegion label="Suppliers table"><table className="gp2-table"><thead><tr><th scope="col">ID</th><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Open purchase orders</th><th scope="col">Last activity</th></tr></thead><tbody>{list.data.map(s => <tr key={s.supplierId} className="gp2-directory-row" onClick={e => { if (!(e.target as HTMLElement).closest('a')) navigate(`/portal/ops/purchase-orders?supplierId=${encodeURIComponent(s.supplierId)}`); }}><td><Link to={`/portal/ops/purchase-orders?supplierId=${encodeURIComponent(s.supplierId)}`}>{s.supplierId}</Link></td><td>{s.name}</td><td>{s.active ? 'Active' : 'Inactive'}</td><td>{s.openOrders}</td><td>{s.lastActivity ? fmtDate(s.lastActivity) : 'No activity yet'}</td></tr>)}</tbody></table></TableRegion>}</section></>;
}
export function CarriersDirectory() {
  const { events } = usePortal(); const list = useLoad(deliveryApi.carriers, events); const navigate = useNavigate();
  return <><div className="gp2-title"><h1>Carriers</h1><p className="gp2-muted">Carrier directory and current transport assignments.</p></div>{list.error && <ErrorBanner {...list.error} />}
    <section className="gp2-panel">{!list.data ? <p role="status">Loading…</p> : !list.data.length ? <p className="gp2-empty">No carriers.</p> :
      <TableRegion label="Carriers table"><table className="gp2-table"><thead><tr><th scope="col">ID</th><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Open assignments</th><th scope="col">Last activity</th></tr></thead><tbody>{list.data.map(s => <tr key={s.carrierId} className="gp2-directory-row" onClick={e => { if (!(e.target as HTMLElement).closest('a')) navigate(`/portal/ops/shipments?carrierId=${encodeURIComponent(s.carrierId)}`); }}><td><Link to={`/portal/ops/shipments?carrierId=${encodeURIComponent(s.carrierId)}`}>{s.carrierId}</Link></td><td>{s.name}</td><td>{s.active ? 'Active' : 'Inactive'}</td><td>{s.openAssignments}</td><td>{s.lastActivity ? fmtDate(s.lastActivity) : 'No activity yet'}</td></tr>)}</tbody></table></TableRegion>}</section></>;
}
export function PartsCatalog() {
  const { events } = usePortal(); const list = useLoad(requestsApi.opsCatalog, events);
  const controls = useListToolbar(list.data ? listItems(list.data) : null, { search: p => [p.partId,p.name,p.criticality,p.demandClass,p.unit], orderBy: p => p.partId, orders: ['A–Z','Z–A'], initialOrder: 'A–Z' });
  return <><div className="gp2-title"><h1>Parts catalog</h1><p className="gp2-muted">Operations master data · read-only{list.data?.warehouseId ? ` · warehouse ${list.data.warehouseId}` : ''}.</p></div>{list.error && <ErrorBanner {...list.error} />}
    <section className="gp2-panel">{controls.toolbar}{!list.data ? <p role="status">Loading…</p> : !controls.rows.length ? <p className="gp2-empty">No parts found.</p> :
      <TableRegion label="Parts catalog table"><table className="gp2-table"><thead><tr><th scope="col">Part ID</th><th scope="col">Name</th><th scope="col">Serialized</th><th scope="col">Criticality</th><th scope="col">Demand class</th><th scope="col">Unit of measure</th><th scope="col">On hand</th><th scope="col">Reserved</th></tr></thead><tbody>{controls.rows.map(p => <tr key={p.partId}><td>{p.partId}</td><td>{p.name}</td><td>{p.serialized ? 'Yes' : 'No'}</td><td>{p.criticality}</td><td>{p.demandClass}</td><td>{p.unit}</td><td>{p.onHand ?? '—'}</td><td>{p.reserved ?? '—'}</td></tr>)}</tbody></table></TableRegion>}</section></>;
}
