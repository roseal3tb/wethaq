/**
 * GP2 portals (P0-19 foundations): /portal (choose a portal), /portal/:portal/login (sign in with the roles of that
 * portal), /portal/:portal (Overview + Operation Center), /portal/ops/reconciliation (Management, Auditor, Admin),
 * /portal/ops/admin/users (Admin, FR-SC-03) and /portal/ops/audit (Auditor; Management sees ledger records, FR-AU-01).
 * The GP1 dashboard routes are unchanged. English UI, as GP1.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, LogOut, Radio } from 'lucide-react';
import { PortalApiError, portalApi, portalSession, subscribeEvents, type PortalEvent, type PortalUser } from './api';
import { ErrorBanner, NotAvailable, OperationCenter, OperationStatusCard } from './components';
import { ForecastAlertPage, ForecastAlerts, ForecastRunPage, Forecasts } from './ForecastPages';
import { AssignmentDetail, DeliveryAssignments, UnitDiscrepancies, UnitShipmentDetail, UnitShipments } from './DeliveryPages';
import { OPEN_STATES, PORTALS, PORTAL_NAME, newIdempotencyKey, type OperationView, type Portal } from './operation';
import { useOperation } from './useOperation';
import { Ctx, hasRole, usePortal, type PortalCtx } from './context';
import { MyRequests, NewRequest, UnitRequestDetail } from './RequestPages';
import { ApprovalsQueue, CancellationDecisions, Inventory, OpsRequestDetail, Policies, ReviewDecide, Settings } from './OpsPages';
import { Dispatch, FulfilmentQueue, ShipmentDetailPage, Shipments } from './FulfilmentPages';
import { DiscrepancyDetailPage, Discrepancies, InboundDetailPage, InboundShipments, NeedDetailPage, PurchaseNeeds, PurchaseOrderDetail, PurchaseOrders, SupplierShipments } from './ProcurementPages';
import { AdminUsers, AuditPage } from './AdminPages';
import './gp2.css';

const isPortal = (p: string | undefined): p is Portal => !!p && (PORTALS as string[]).includes(p);

export default function PortalApp() {
  return (
    <div className="gp2-root">
      <Routes>
        <Route index element={<PortalChooser />} />
        <Route path=":portal/login" element={<PortalLogin />} />
        <Route path=":portal/*" element={<PortalSession />} />
      </Routes>
    </div>
  );
}

function PortalChooser() {
  return (
    <main className="gp2-center">
      <h1>Wethaq portals</h1>
      <p className="gp2-muted">Each portal signs in separately and shows only the work of its roles.</p>
      <ul className="gp2-portals">
        {PORTALS.map(p => <li key={p}><Link to={`/portal/${p}/login`} className="gp2-btn gp2-btn-primary">{PORTAL_NAME[p]} portal <ArrowRight size={16} aria-hidden="true" /></Link></li>)}
      </ul>
    </main>
  );
}

function PortalLogin() {
  const { portal } = useParams();
  const navigate = useNavigate();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState<{ status: number; body?: PortalApiError['body'] } | null>(null); const [busy, setBusy] = useState(false);
  if (!isPortal(portal)) return <Navigate to="/portal" replace />;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await portalApi.login(portal, email, password); navigate(`/portal/${portal}`, { replace: true }); }
    catch (err) { setError(err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 }); }
    finally { setBusy(false); }
  };
  return (
    <main className="gp2-center">
      <form className="gp2-panel gp2-login" onSubmit={submit} aria-labelledby="login-title">
        <h1 id="login-title">{PORTAL_NAME[portal]} portal</h1>
        <p className="gp2-muted">Sign in with an account that has a role in this portal.</p>
        <label htmlFor="gp2-email">Email</label>
        <input id="gp2-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
        <label htmlFor="gp2-password">Password</label>
        <input id="gp2-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
        {error && <ErrorBanner status={error.status} body={error.body} />}
        <button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <Link to="/portal" className="gp2-link">Choose another portal</Link>
      </form>
    </main>
  );
}

/** Loads the signed-in user and opens one event stream for the portal, shared by every page and form. */
function PortalSession() {
  const { portal } = useParams();
  const navigate = useNavigate();
  const [user, setUser] = useState<PortalUser | null>(null); const [failed, setFailed] = useState(false); const [connected, setConnected] = useState(false);
  const listeners = useRef(new Set<(e: PortalEvent) => void>());
  const events = useMemo(() => ({ subscribe(fn: (e: PortalEvent) => void) { listeners.current.add(fn); return () => { listeners.current.delete(fn); }; } }), []);
  useEffect(() => {
    if (!isPortal(portal) || !portalSession.get(portal)) { setFailed(true); return; }
    portalApi.me(portal).then(setUser).catch(() => setFailed(true));
  }, [portal]);
  useEffect(() => {
    if (!isPortal(portal) || !user) return;
    return subscribeEvents(portal, e => listeners.current.forEach(fn => fn(e)), setConnected);
  }, [portal, user]);
  const signOut = useCallback(async () => { if (isPortal(portal)) await portalApi.logout(portal); navigate(`/portal/${portal}/login`, { replace: true }); }, [portal, navigate]);
  if (!isPortal(portal)) return <Navigate to="/portal" replace />;
  if (failed) return <Navigate to={`/portal/${portal}/login`} replace />;
  if (!user) return <main className="gp2-center"><p className="gp2-muted" role="status">Loading…</p></main>;
  return (
    <Ctx.Provider value={{ portal, user, events, connected, signOut }}>
      <PortalShell>
        <Routes>
          <Route index element={<PortalOverview />} />
          <Route path="reconciliation" element={portal === 'ops' ? <Reconciliation /> : <NotAvailable />} />
          {portal === 'unit' && <>
            <Route path="requests" element={<MyRequests />} />
            <Route path="requests/new" element={hasRole(user, 'Requester') ? <NewRequest /> : <NotAvailable />} />
            <Route path="requests/:id" element={<UnitRequestDetail />} />
            <Route path="shipments" element={<UnitShipments />} />
            <Route path="shipments/:id" element={<UnitShipmentDetail />} />
            <Route path="discrepancies" element={<UnitDiscrepancies />} />
          </>}
          {portal === 'ops' && <>
            <Route path="approvals" element={hasRole(user, 'Management') ? <ApprovalsQueue /> : <NotAvailable />} />
            <Route path="approvals/:id" element={hasRole(user, 'Management') ? <ReviewDecide /> : <NotAvailable />} />
            <Route path="cancellations" element={hasRole(user, 'Management') ? <CancellationDecisions /> : <NotAvailable />} />
            <Route path="requests/:id" element={hasRole(user, 'Management', 'Warehouse', 'Procurement', 'Auditor') ? <OpsRequestDetail /> : <NotAvailable />} />
            <Route path="policies" element={hasRole(user, 'Management', 'Auditor') ? <Policies /> : <NotAvailable />} />
            <Route path="settings" element={hasRole(user, 'Management', 'Auditor') ? <Settings /> : <NotAvailable />} />
            <Route path="inventory" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <Inventory /> : <NotAvailable />} />
            <Route path="fulfilment" element={hasRole(user, 'Warehouse', 'Management') ? <FulfilmentQueue /> : <NotAvailable />} />
            <Route path="dispatch/:requestId" element={hasRole(user, 'Warehouse') ? <Dispatch /> : <NotAvailable />} />
            <Route path="shipments" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <Shipments /> : <NotAvailable />} />
            <Route path="shipments/:id" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <ShipmentDetailPage /> : <NotAvailable />} />
            <Route path="purchase-needs" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <PurchaseNeeds /> : <NotAvailable />} />
            <Route path="purchase-needs/:id" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <NeedDetailPage /> : <NotAvailable />} />
            <Route path="purchase-orders" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <PurchaseOrders /> : <NotAvailable />} />
            <Route path="purchase-orders/:id" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <PurchaseOrderDetail /> : <NotAvailable />} />
            <Route path="inbound" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <InboundShipments /> : <NotAvailable />} />
            <Route path="inbound/:id" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <InboundDetailPage /> : <NotAvailable />} />
            <Route path="discrepancies" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <Discrepancies /> : <NotAvailable />} />
            <Route path="discrepancies/:id" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <DiscrepancyDetailPage /> : <NotAvailable />} />
            <Route path="forecasts" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <Forecasts /> : <NotAvailable />} />
            <Route path="forecasts/runs/:id" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <ForecastRunPage /> : <NotAvailable />} />
            <Route path="alerts" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <ForecastAlerts /> : <NotAvailable />} />
            <Route path="admin/users" element={hasRole(user, 'Admin') ? <AdminUsers /> : <NotAvailable />} />
            <Route path="audit" element={hasRole(user, 'Auditor', 'Management') ? <AuditPage /> : <NotAvailable />} />
            <Route path="alerts/:id" element={hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') ? <ForecastAlertPage /> : <NotAvailable />} />
          </>}
          {portal === 'supplier' && <>
            <Route path="purchase-orders" element={<PurchaseOrders supplier />} />
            <Route path="purchase-orders/:id" element={<PurchaseOrderDetail supplier />} />
            <Route path="shipments" element={<SupplierShipments />} />
          </>}
          {portal === 'delivery' && <>
            <Route path="assignments" element={<DeliveryAssignments />} />
            <Route path="assignments/:id" element={<AssignmentDetail />} />
          </>}
          <Route path="*" element={<NotAvailable />} />
        </Routes>
      </PortalShell>
    </Ctx.Provider>
  );
}

const SUPERVISORS = ['Management', 'Auditor', 'Admin'];
function PortalShell({ children }: { children: React.ReactNode }) {
  const { portal, user, connected, signOut } = usePortal();
  return (
    <div className="gp2-shell">
      <header className="gp2-header">
        <Link to={`/portal/${portal}`} className="gp2-brand">Wethaq · {PORTAL_NAME[portal]}</Link>
        <nav aria-label="Portal">
          <Link to={`/portal/${portal}`}>Overview</Link>
          {portal === 'unit' && <Link to="/portal/unit/requests">My requests</Link>}
          {portal === 'unit' && hasRole(user, 'Requester') && <Link to="/portal/unit/requests/new">New request</Link>}
          {portal === 'unit' && <><Link to="/portal/unit/shipments">Shipments</Link><Link to="/portal/unit/discrepancies">Discrepancies</Link></>}
          {portal === 'delivery' && <Link to="/portal/delivery/assignments">Assignments</Link>}
          {portal === 'ops' && hasRole(user, 'Management') && <><Link to="/portal/ops/approvals">Approvals</Link><Link to="/portal/ops/cancellations">Cancellations</Link></>}
          {portal === 'ops' && hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') && <Link to="/portal/ops/inventory">Inventory</Link>}
          {portal === 'ops' && hasRole(user, 'Warehouse', 'Management') && <Link to="/portal/ops/fulfilment">Fulfilment</Link>}
          {portal === 'ops' && hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') && <Link to="/portal/ops/shipments">Shipments</Link>}
          {portal === 'ops' && hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') && <><Link to="/portal/ops/purchase-needs">Needs</Link><Link to="/portal/ops/purchase-orders">Orders</Link><Link to="/portal/ops/inbound">Inbound</Link><Link to="/portal/ops/discrepancies">Discrepancies</Link></>}
          {portal === 'ops' && hasRole(user, 'Warehouse', 'Management', 'Procurement', 'Auditor') && <><Link to="/portal/ops/forecasts">Forecasts</Link><Link to="/portal/ops/alerts">Alerts</Link></>}
          {portal === 'supplier' && <><Link to="/portal/supplier/purchase-orders">Orders</Link><Link to="/portal/supplier/shipments">My shipments</Link></>}
          {portal === 'ops' && hasRole(user, 'Management', 'Auditor') && <><Link to="/portal/ops/policies">Policies</Link><Link to="/portal/ops/settings">Settings</Link></>}
          {portal === 'ops' && hasRole(user, 'Admin') && <Link to="/portal/ops/admin/users">Users</Link>}
          {portal === 'ops' && hasRole(user, 'Auditor', 'Management') && <Link to="/portal/ops/audit">Audit</Link>}
          {portal === 'ops' && user.roles.some(r => SUPERVISORS.includes(r)) && <Link to="/portal/ops/reconciliation">Reconciliation</Link>}
        </nav>
        <div className="gp2-user">
          <span className={`gp2-live ${connected ? 'on' : 'off'}`}><Radio size={14} aria-hidden="true" />{connected ? 'Live' : 'Reconnecting'}</span>
          <span><strong>{user.name}</strong> · {user.roles.join(' + ')}{user.scope.unit ? ` · ${user.scope.unit}` : ''}{user.scope.supplier ? ` · ${user.scope.supplier}` : ''}{user.scope.carrier ? ` · ${user.scope.carrier}` : ''}</span>
          <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void signOut()}><LogOut size={15} aria-hidden="true" /> Sign out</button>
        </div>
      </header>
      <main className="gp2-main">{children}</main>
    </div>
  );
}


/** The open operations of this user, refreshed when a notice for one of them (or a new one) arrives. */
function useOpenOperations() {
  const { portal, events } = usePortal();
  const [items, setItems] = useState<OperationView[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => portalApi.operations(portal, 'open').then(i => { setItems(i); setError(null); }).catch(() => setError('Could not load your operations.')).finally(() => setLoading(false)), [portal]);
  useEffect(() => { void load(); return events.subscribe(e => { if (e.kind === 'operation' || e.kind === 'projection') void load(); }); }, [load, events]);
  return { items, loading, error };
}

function PortalOverview() {
  const { portal, user } = usePortal();
  const open = useOpenOperations();
  return (
    <>
      <div className="gp2-title"><h1>Overview</h1><p className="gp2-muted">{PORTAL_NAME[portal]} portal · signed in as {user.roles.join(' + ')}</p></div>
      <OperationCenter {...open} />
    </>
  );
}

/** Management: operations without a known outcome; Check asks the ledger, Void records CC-04 with a reason. */
function Reconciliation() {
  const { user, events } = usePortal();
  const [items, setItems] = useState<Awaited<ReturnType<typeof portalApi.reconciliation>>>([]);
  const [loadError, setLoadError] = useState<{ status: number; body?: PortalApiError['body'] } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [checkNote, setCheckNote] = useState<string | null>(null);
  const load = useCallback(() => portalApi.reconciliation().then(i => { setItems(i); setLoadError(null); }).catch(err => setLoadError(err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 })), []);
  useEffect(() => { void load(); return events.subscribe(() => void load()); }, [load, events]);
  const manage = user.roles.includes('Management');
  const check = async (id: string) => {
    setCheckNote(null);
    try {
      const r = await portalApi.check(id, newIdempotencyKey());
      setCheckNote(r.leaseHeldBy ? `Still being followed by ${r.leaseHeldBy}. Try again later.` : `Checked: ${r.before} → ${r.state}${r.rule ? ` (${r.rule})` : ''}.`);
      void load();
    } catch (err) { setCheckNote(err instanceof PortalApiError ? `Check failed: ${err.body?.code ?? err.status}` : 'Check failed: network'); }
  };
  return (
    <>
      <div className="gp2-title"><h1>Reconciliation</h1><p className="gp2-muted">Operations whose outcome is not yet known. Nothing here is closed because of its age.</p></div>
      {loadError && <ErrorBanner status={loadError.status} body={loadError.body} />}
      <section className="gp2-panel" aria-labelledby="recon-title">
        <h2 id="recon-title">Open operations</h2>
        {checkNote && <p role="status" className="gp2-note">{checkNote}</p>}
        {items.length === 0 ? <p className="gp2-empty">No operations need reconciliation.</p> : (
          <table className="gp2-table">
            <caption className="gp2-sr">Operations in unknown or needs_reconciliation</caption>
            <thead><tr><th scope="col">Operation</th><th scope="col">Portal</th><th scope="col">Kind</th><th scope="col">State</th><th scope="col">Attempts</th><th scope="col">Started</th>{manage && <th scope="col">Actions</th>}</tr></thead>
            <tbody>
              {items.map(i => <tr key={i.operationId}>
                <td><code>{i.operationId}</code></td><td>{i.portal}</td><td>{i.kind}</td><td>{i.state === 'needs_reconciliation' ? 'Needs reconciliation' : 'Unknown'}</td><td>{i.attempts}</td>
                <td>{i.createdAt ? new Date(i.createdAt).toLocaleString() : ''}</td>
                {manage && <td className="gp2-actions"><button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void check(i.operationId)}>Check</button><button type="button" className="gp2-btn gp2-btn-danger" onClick={() => setSelected(i.operationId)}>Void…</button></td>}
              </tr>)}
            </tbody>
          </table>
        )}
      </section>
      {manage && selected && <VoidForm key={selected} target={selected} onDone={() => { void load(); }} onClose={() => setSelected(null)} events={events} />}
    </>
  );
}

function VoidForm({ target, onDone, onClose, events }: { target: string; onDone: () => void; onClose: () => void; events: PortalCtx['events'] }) {
  const run = useOperation('ops', events);
  const [reason, setReason] = useState('');
  const final = run.operation && !OPEN_STATES.includes(run.operation.state);
  useEffect(() => { if (final) onDone(); }, [final, onDone]);
  const submit = (e: React.FormEvent) => { e.preventDefault(); void run.submit(`/ops/reconciliation/operations/${encodeURIComponent(target)}/void`, { reason }); };
  return (
    <section className="gp2-panel" aria-labelledby="void-title">
      <h2 id="void-title">Void operation <code>{target}</code></h2>
      <p className="gp2-muted">Records VoidOperation on the ledger, signed by the reconciler identity. Use it only when the operation must never run.</p>
      <form onSubmit={submit} className="gp2-form">
        <label htmlFor="void-reason">Reason (10–500 characters)</label>
        <textarea id="void-reason" value={reason} minLength={10} maxLength={500} required rows={3}
          onChange={e => { setReason(e.target.value); if (run.operation || run.error) run.inputsChanged(); }} />
        <div className="gp2-actions">
          <button type="submit" className="gp2-btn gp2-btn-danger" disabled={run.sending || (!!run.operation && OPEN_STATES.includes(run.operation.state)) || run.operation?.state === 'committed'}>
            {run.sending ? 'Submitting…' : 'Void operation'}
          </button>
          <button type="button" className="gp2-btn gp2-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </form>
      {run.error && !run.operation && <ErrorBanner status={run.error.status} body={run.error.body} onRefresh={onDone} />}
      {(run.sending || run.operation) && <OperationStatusCard title="Void" operation={run.operation} sending={run.sending}
        onAction={a => { if (a === 'edit-new' || a === 'try-again-new' || a === 'submit-new') run.startNew(); }} />}
    </section>
  );
}
