/**
 * GP2 portals (P0-19 foundations): /portal (choose a portal), /portal/:portal/login (sign in with the roles of that
 * portal), /portal/:portal (Overview + Operation Center), /portal/ops/reconciliation (Management, Auditor, Admin),
 * /portal/ops/admin/users (Admin, FR-SC-03) and /portal/ops/audit (Auditor; Management sees ledger records, FR-AU-01).
 * The GP1 dashboard routes are unchanged. English UI, as GP1.
 */
import { startRulesRefresh, type MinChars } from './reasonRule';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { type LucideIcon, ArrowRight, Bell, Boxes, CalendarClock, ChartLine, ChevronRight, CircleX, ClipboardCheck, ClipboardList, FilePlus2, LayoutGrid, ListTodo, LogOut, PackageCheck, PackageOpen, Radio, Scale, ScrollText, Settings2, ShieldCheck, ShoppingCart, TriangleAlert, Truck, Users } from 'lucide-react';
import { PortalApiError, portalApi, portalSession, subscribeEvents, type PortalEvent, type PortalUser } from './api';
import { ErrorBanner, NotAvailable, OperationCenter, OperationStatusCard, PendingHolds, TableRegion } from './components';
import { ForecastAlertPage, ForecastAlerts, ForecastRunPage, Forecasts } from './ForecastPages';
import { AssignmentDetail, DeliveryAssignments, UnitDiscrepancies, UnitShipmentDetail, UnitShipments } from './DeliveryPages';
import { OPEN_STATES, PORTALS, PORTAL_NAME, newIdempotencyKey, type OperationView, type Portal } from './operation';
import { useOperation } from './useOperation';
import { requestsApi, useLoad } from './requests';
import { deliveryApi } from './delivery';
import { procurementApi } from './procurement';
import { forecastApi } from './forecasting';
import { Ctx, hasRole, usePortal, type PortalCtx } from './context';
import { OrbitingCargo } from '../components/OrbitingCargo';
import { MyRequests, NewRequest, UnitRequestDetail } from './RequestPages';
import { ApprovalsQueue, CancellationDecisions, Inventory, OpsRequestDetail, Policies, ReviewDecide, Settings } from './OpsPages';
import { Dispatch, FulfilmentQueue, ShipmentDetailPage, Shipments } from './FulfilmentPages';
import { DiscrepancyDetailPage, Discrepancies, InboundDetailPage, InboundShipments, NeedDetailPage, PurchaseNeeds, PurchaseOrderDetail, PurchaseOrders, SupplierShipments } from './ProcurementPages';
import { AdminUsers, AuditPage } from './AdminPages';
import { PartyCard, NoticeBell, OperationDetailPage, SuppliersDirectory, CarriersDirectory, PartsCatalog } from './ParityPages';
import { clearNotices, loadNotices, saveNotices, receiveNotice, markNoticesRead, type NoticeState } from './notices';
import './gp2.css';

const isPortal = (p: string | undefined): p is Portal => !!p && (PORTALS as string[]).includes(p);

export default function PortalApp() {
  return (
    <div className="gp2-root">
      <Routes>
        <Route index element={<PortalChooser />} />
        <Route path=":portal/login" element={<PortalLogin />} />
        <Route path=":portal/*" element={<PortalSessionRoute />} />
      </Routes>
    </div>
  );
}

const PORTAL_ROLES: Record<Portal, { text: string; icon: LucideIcon }> = {
  ops: { text: 'Management, warehouse, procurement, audit and admin', icon: LayoutGrid },
  unit: { text: 'Requesting units: requests and receipts', icon: ClipboardList },
  supplier: { text: 'Suppliers: purchase orders and shipments', icon: ShoppingCart },
  delivery: { text: 'Carriers: pick-up, transit and delivery', icon: Truck }
};

function EntryBrand() {
  return (
    <section className="gp2-entry-brand" aria-label="Wethaq">
      <div className="login-graphic gp2-entry-graphic" aria-hidden="true">
        <span className="graphic-circle circle-1" /><span className="graphic-circle circle-2" /><span className="graphic-circle circle-3" />
        <svg viewBox="0 0 610 430">
          <defs><linearGradient id="gp2-lg" x1="0" x2="1"><stop stopColor="#637545" stopOpacity=".8" /><stop offset="1" stopColor="#637545" stopOpacity=".1" /></linearGradient></defs>
          <path className="gp2-flow-line" d="M-20 335 C125 300 160 400 280 255 S480 130 640 55" fill="none" stroke="url(#gp2-lg)" strokeWidth="1.5" strokeDasharray="5 8" />
          <path d="M30 100C160 160 245 65 340 145 S490 270 620 220" fill="none" stroke="#FFFFFF" strokeOpacity=".1" strokeWidth="1.3" />
          <path d="M175 345L288 250L412 292L510 176" fill="none" stroke="#637545" strokeOpacity=".45" strokeWidth="1" />
          {[[175, 345], [288, 250], [412, 292], [510, 176]].map(([x, y], i) => <g key={i} className="gp2-flow-node" style={{ animationDelay: `${i * 0.6}s` }}><circle cx={x} cy={y} r="20" fill="#637545" fillOpacity=".07" /><circle cx={x} cy={y} r="6" fill="#637545" /><circle cx={x} cy={y} r="2" fill="#FFFFFF" /></g>)}
        </svg>
      </div>
      <div className="login-flow gp2-entry-orbit" aria-hidden="true"><OrbitingCargo location="login" /></div>
      <img src="/brand/wethaq-logo-light.png" alt="Wethaq" />
      <div>
        <div className="gp2-entry-eyebrow">REQUEST TO RECEIPT / GP2</div>
        <h1>Every stock movement, <em>on the ledger</em></h1>
        <p>Four portals, one shared record: each organization signs in to its own portal and sees only its own work.</p>
      </div>
      <p className="gp2-entry-eyebrow">ACADEMIC PROTOTYPE · SYNTHETIC DATA · KING SAUD UNIVERSITY</p>
    </section>
  );
}

function PortalChooser() {
  const passwordChanged = (useLocation().state as { passwordChanged?: boolean } | null)?.passwordChanged === true;
  return (
    <div className="gp2-entry">
      <EntryBrand />
      <main className="gp2-entry-body">
        <div>
          <h2>Wethaq portals</h2>
          <p className="gp2-muted">Each portal signs in separately and shows only the work of its roles.</p>
          {passwordChanged && <p className="gp2-muted" role="status">Password changed. Choose your portal and sign in with your new password.</p>}
          <ul className="gp2-portal-cards">
            {PORTALS.map(p => { const R = PORTAL_ROLES[p]; return (
              <li key={p}><Link to={`/portal/${p}/login`} className="gp2-portal-card"><span className="gp2-portal-icon"><R.icon size={20} aria-hidden="true" /></span><span><strong>{PORTAL_NAME[p]} portal</strong><small>{R.text}</small></span><ArrowRight size={18} aria-hidden="true" /></Link></li>
            ); })}
          </ul>
        </div>
      </main>
    </div>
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
    <div className="gp2-entry">
      <EntryBrand />
      <main className="gp2-entry-body">
        <form className="gp2-panel gp2-login" onSubmit={submit} aria-labelledby="login-title">
          <h1 id="login-title">{PORTAL_NAME[portal]} portal</h1>
          <p className="gp2-muted">Sign in with an account that has a role in this portal.</p>
          <label htmlFor="gp2-email">Email</label>
          <input id="gp2-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
          <label htmlFor="gp2-password">Password</label>
          <input id="gp2-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
          {error && <ErrorBanner status={error.status} body={error.body} signIn />}
          {error?.body?.code === 'PASSWORD_CHANGE_REQUIRED' && <Link to="/login" className="gp2-link">Choose a new password on the Wethaq sign-in page</Link>}
          <button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <Link to="/portal" className="gp2-link">Choose another portal</Link>
        </form>
      </main>
    </div>
  );
}

/** Loads the signed-in user and opens one event stream for the portal, shared by every page and form. */
function PortalSessionRoute() {
  const { portal } = useParams();
  return <PortalSession key={portal} />;
}
function PortalSession() {
  const { portal } = useParams();
  const navigate = useNavigate();
  const [user, setUser] = useState<PortalUser | null>(null); const [failed, setFailed] = useState(false); const [connected, setConnected] = useState(false);
  const listeners = useRef(new Set<(e: PortalEvent) => void>());
  const events = useMemo(() => ({ subscribe(fn: (e: PortalEvent) => void) { listeners.current.add(fn); return () => { listeners.current.delete(fn); }; } }), []);
  const [notices, setNotices] = useState<NoticeState | null>(null);
  const [minReasonChars, setMinReasonChars] = useState<MinChars>(null);
  const noticesRef = useRef<NoticeState | null>(null);
  const active = useRef(true);
  useEffect(() => {
    if (!isPortal(portal) || !portalSession.get(portal)) { if (isPortal(portal)) clearNotices(sessionStorage, portal); setFailed(true); return; }
    let cancelled = false;
    active.current = true;
    portalApi.me(portal).then(({ user: u, minReasonChars: min }) => {
      if (cancelled) return;
      setMinReasonChars(min);
      const state = loadNotices(sessionStorage, u);
      noticesRef.current = state; setNotices(state); setUser(u);
    }).catch(() => { if (!cancelled) { clearNotices(sessionStorage, portal); setFailed(true); } });
    return () => { cancelled = true; active.current = false; };
  }, [portal]);
  useEffect(() => {
    if (!isPortal(portal) || !user) return;
    return subscribeEvents(portal, e => {
      if (!active.current || !noticesRef.current) return;
      const next = receiveNotice(noticesRef.current, user, e);
      noticesRef.current = next; saveNotices(sessionStorage, user, next); setNotices(next);
      listeners.current.forEach(fn => fn(e));
    }, setConnected, noticesRef.current?.lastId ?? null);
  }, [portal, user]);
  // F-11: keep the minimum reason length current in an open session, raised or lowered, without a new sign-in.
  useEffect(() => {
    if (!isPortal(portal) || !user) return;
    return startRulesRefresh(() => portalApi.me(portal).then(r => r.minReasonChars), v => { if (active.current) setMinReasonChars(v); },
      { setInterval: window.setInterval.bind(window), clearInterval: window.clearInterval.bind(window), doc: document, win: window });
  }, [portal, user]);
  const markRead = () => {
    if (!user || !noticesRef.current) return;
    const next = markNoticesRead(noticesRef.current);
    noticesRef.current = next; saveNotices(sessionStorage, user, next); setNotices(next);
  };
  const signOut = useCallback(async () => {
    active.current = false;
    if (isPortal(portal)) {
      clearNotices(sessionStorage, portal); noticesRef.current = null; setNotices(null); setUser(null);
      try { await portalApi.logout(portal); } finally { navigate(`/portal/${portal}/login`, { replace: true }); }
    }
  }, [portal, navigate]);
  if (!isPortal(portal)) return <Navigate to="/portal" replace />;
  if (failed) return <Navigate to={`/portal/${portal}/login`} replace />;
  if (!user || !notices) return <main className="gp2-center"><p className="gp2-muted" role="status">Loading…</p></main>;
  return (
    <Ctx.Provider value={{ portal, user, events, connected, signOut, minReasonChars }}>
      <PortalShell notices={notices} markRead={markRead}>
        <Routes>
          <Route index element={<PortalOverview />} />
          <Route path="operations/:id" element={<OperationDetailPage />} />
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
            <Route path="suppliers" element={hasRole(user, ...ANY_OPS) ? <SuppliersDirectory /> : <NotAvailable />} />
            <Route path="carriers" element={hasRole(user, 'Warehouse', 'Management', 'Auditor') ? <CarriersDirectory /> : <NotAvailable />} />
            <Route path="catalog" element={hasRole(user, ...ANY_OPS) ? <PartsCatalog /> : <NotAvailable />} />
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
type NavEntry = { to: string; label: string; icon: LucideIcon; show: boolean; end?: boolean };
const ANY_OPS = ['Warehouse', 'Management', 'Procurement', 'Auditor'];

/** The sidebar groups of each portal: the same links and names as before, in the GP1 workspace layout. */
function portalNav(portal: Portal, user: PortalUser): { label: string; items: NavEntry[] }[] {
  const base = `/portal/${portal}`;
  const o = portal === 'ops';
  const groups: { label: string; items: NavEntry[] }[] = [
    { label: 'Workspace', items: [{ to: base, label: 'Overview', icon: LayoutGrid, show: true, end: true }] }
  ];
  if (portal === 'unit') groups.push({ label: 'Requests', items: [
    { to: `${base}/requests`, label: 'My requests', icon: ClipboardList, show: true, end: true },
    { to: `${base}/requests/new`, label: 'New request', icon: FilePlus2, show: hasRole(user, 'Requester') },
    { to: `${base}/shipments`, label: 'Shipments', icon: Truck, show: true },
    { to: `${base}/discrepancies`, label: 'Discrepancies', icon: TriangleAlert, show: true }] });
  if (portal === 'supplier') groups.push({ label: 'Supply', items: [
    { to: `${base}/purchase-orders`, label: 'Orders', icon: ClipboardList, show: true },
    { to: `${base}/shipments`, label: 'My shipments', icon: Truck, show: true }] });
  if (portal === 'delivery') groups.push({ label: 'Transport', items: [
    { to: `${base}/assignments`, label: 'Assignments', icon: Truck, show: true }] });
  if (o) {
    groups.push({ label: 'Requests', items: [
      { to: `${base}/approvals`, label: 'Approvals', icon: ClipboardCheck, show: hasRole(user, 'Management') },
      { to: `${base}/cancellations`, label: 'Cancellations', icon: CircleX, show: hasRole(user, 'Management') }] });
    groups.push({ label: 'Warehouse', items: [
      { to: `${base}/inventory`, label: 'Inventory', icon: Boxes, show: hasRole(user, ...ANY_OPS) },
      { to: `${base}/catalog`, label: 'Parts catalog', icon: ClipboardList, show: hasRole(user, ...ANY_OPS) },
      { to: `${base}/fulfilment`, label: 'Fulfilment', icon: PackageCheck, show: hasRole(user, 'Warehouse', 'Management') },
      { to: `${base}/shipments`, label: 'Shipments', icon: Truck, show: hasRole(user, ...ANY_OPS) }] });
    groups.push({ label: 'Directory', items: [
      { to: `${base}/suppliers`, label: 'Suppliers', icon: Users, show: hasRole(user, ...ANY_OPS) },
      { to: `${base}/carriers`, label: 'Carriers', icon: Truck, show: hasRole(user, 'Warehouse', 'Management', 'Auditor') }] });
    groups.push({ label: 'Procurement', items: [
      { to: `${base}/purchase-needs`, label: 'Needs', icon: ListTodo, show: hasRole(user, ...ANY_OPS) },
      { to: `${base}/purchase-orders`, label: 'Orders', icon: ShoppingCart, show: hasRole(user, ...ANY_OPS) },
      { to: `${base}/inbound`, label: 'Inbound', icon: PackageOpen, show: hasRole(user, ...ANY_OPS) },
      { to: `${base}/discrepancies`, label: 'Discrepancies', icon: TriangleAlert, show: hasRole(user, ...ANY_OPS) }] });
    groups.push({ label: 'Planning', items: [
      { to: `${base}/forecasts`, label: 'Forecasts', icon: ChartLine, show: hasRole(user, ...ANY_OPS) },
      { to: `${base}/alerts`, label: 'Alerts', icon: Bell, show: hasRole(user, ...ANY_OPS) }] });
    groups.push({ label: 'Governance', items: [
      { to: `${base}/policies`, label: 'Policies', icon: ShieldCheck, show: hasRole(user, 'Management', 'Auditor') },
      { to: `${base}/settings`, label: 'Settings', icon: Settings2, show: hasRole(user, 'Management', 'Auditor') },
      { to: `${base}/admin/users`, label: 'Users', icon: Users, show: hasRole(user, 'Admin') },
      { to: `${base}/audit`, label: 'Audit', icon: ScrollText, show: hasRole(user, 'Auditor', 'Management') },
      { to: `${base}/reconciliation`, label: 'Reconciliation', icon: Scale, show: user.roles.some(r => SUPERVISORS.includes(r)) }] });
  }
  return groups.map(g => ({ ...g, items: g.items.filter(i => i.show) })).filter(g => g.items.length);
}

function PortalShell({ children, notices, markRead }: { children: React.ReactNode; notices: NoticeState; markRead(): void }) {
  const { portal, user, connected, signOut } = usePortal();
  const location = useLocation();
  const [mobile, setMobile] = useState(false);
  useEffect(() => { setMobile(false); }, [location.pathname]);
  const sidebar = useRef<HTMLElement>(null); const mainArea = useRef<HTMLDivElement>(null);
  const mobileTrigger = useRef<HTMLButtonElement>(null); const mobileClose = useRef<HTMLButtonElement>(null);
  // Narrow-screen drawer, as in the GP1 workspace: closed links are inert; the open drawer is modal (focus starts on
  // Close, Escape closes it, the content behind it is inert) and focus returns to the menu button.
  useLayoutEffect(() => {
    const panel = sidebar.current;
    if (!panel) return;
    const narrow = window.matchMedia('(max-width: 760px)');
    const sync = () => { panel.inert = narrow.matches && !mobile; };
    sync();
    narrow.addEventListener('change', sync);
    return () => narrow.removeEventListener('change', sync);
  }, [mobile]);
  useLayoutEffect(() => {
    if (!mobile) return;
    const content = mainArea.current;
    const trigger = mobileTrigger.current;
    if (content) content.inert = true;
    mobileClose.current?.focus();
    const desktop = window.matchMedia('(min-width: 761px)');
    const closeMenu = () => setMobile(false);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeMenu(); };
    desktop.addEventListener('change', closeMenu);
    window.addEventListener('keydown', onKey);
    return () => {
      if (content) content.inert = false;
      desktop.removeEventListener('change', closeMenu);
      window.removeEventListener('keydown', onKey);
      requestAnimationFrame(() => { if (trigger?.getAttribute('aria-expanded') === 'false') trigger.focus({ preventScroll: true }); });
    };
  }, [mobile]);
  const groups = portalNav(portal, user);
  const all = groups.flatMap(g => g.items);
  const base = `/portal/${portal}`;
  const current = [...all].sort((a, b) => b.to.length - a.to.length).find(i => location.pathname === i.to || (i.to !== base && location.pathname.startsWith(`${i.to}/`)));
  const standalone = location.pathname.slice(base.length).split('/').filter(Boolean)[0];
  const pageLabel = current?.label ?? ({ operations: 'Operation details', requests: 'Request details', dispatch: 'Dispatch' } as Record<string, string>)[standalone] ?? 'Page';
  // A detail page under an exact-match link (My requests -> requests/:id) keeps that link current, as the breadcrumb does.
  const scope = user.scope.unit ?? user.scope.supplier ?? user.scope.carrier;
  const eyebrow = `"${PORTAL_NAME[portal].toUpperCase()} PORTAL / GP2"`;
  return (
    <div className={`app-shell gp2-shell ${mobile ? 'mobile-open' : ''}`}>
      <a href="#gp2-main" className="skip-content">Skip to content</a>
      <aside ref={sidebar} className="sidebar" id="gp2-navigation" aria-label="Portal navigation" role={mobile ? 'dialog' : undefined} aria-modal={mobile || undefined}>
        <div className="sidebar-brand">
          <button ref={mobileClose} className="mobile-nav-close" type="button" aria-label="Close menu" onClick={() => setMobile(false)}><span className="menu-mark" aria-hidden="true"><i /><i /><i /></span></button>
          <Link to={`/portal/${portal}`} className="brand-expanded" aria-label={`Wethaq ${PORTAL_NAME[portal]} home`}><img src="/brand/wethaq-logo-light.png" alt="Wethaq" /></Link>
          <Link to={`/portal/${portal}`} className="brand-collapsed" aria-label={`Wethaq ${PORTAL_NAME[portal]} home`}><img src="/brand/wethaq-icon-light.png" alt="Wethaq" /></Link>
        </div>
        <nav className="side-nav gp2-side-nav" aria-label="Portal">
          {groups.map(g => (
            <div key={g.label} className="gp2-nav-group">
              <div className="nav-section-label">{g.label.toUpperCase()}</div>
              {g.items.map(i => <NavLink key={i.to} to={i.to} end={i.end && !(current === i && i.to !== `/portal/${portal}`)} title={i.label} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}><i.icon size={19} strokeWidth={1.85} aria-hidden={true} /><span>{i.label}</span></NavLink>)}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom gp2-sidebar-bottom"><div className="sidebar-year">WETHAQ © 2026 · ACADEMIC PROTOTYPE</div></div>
      </aside>
      <div className="mobile-overlay" aria-hidden="true" onClick={() => setMobile(false)} />
      <div className="main-area" ref={mainArea}>
        <header className="topbar gp2-topbar">
          <div className="header-location">
            <button ref={mobileTrigger} className="icon-btn mobile-menu" type="button" aria-label="Open menu" aria-controls="gp2-navigation" aria-expanded={mobile} onClick={() => setMobile(true)}><span className="menu-mark" aria-hidden="true"><i /><i /><i /></span></button>
            <div><div className="breadcrumbs">{PORTAL_NAME[portal]} portal <ChevronRight size={13} aria-hidden="true" /> {pageLabel}</div><div className="header-page">{pageLabel}</div></div>
          </div>
          <div className="gp2-user">
            <span className={`gp2-live ${connected ? 'on' : 'off'}`}><Radio size={14} aria-hidden="true" />{connected ? 'Live' : 'Reconnecting'}</span>
            <NoticeBell state={notices} markRead={markRead} />
            <span className="gp2-user-chip"><span className="gp2-avatar" aria-hidden="true">{user.name.trim().charAt(0).toUpperCase()}</span><span><small>{user.roles.join(' + ')}{scope ? ` · ${scope}` : ''}</small><strong>{user.name}</strong></span></span>
            <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void signOut()}><LogOut size={15} aria-hidden="true" /> Sign out</button>
          </div>
        </header>
        <main className="page-content gp2-main" id="gp2-main" tabIndex={-1} style={{ '--gp2-eyebrow': eyebrow } as React.CSSProperties}>{children}</main>
      </div>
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

type Kpi = { label: string; note: string; icon: LucideIcon; to: string; count: () => Promise<number> };
const awaiting = (xs: { awaiting: number | null }[]) => xs.filter(x => (x.awaiting ?? 0) > 0).length;
const openOnes = (xs: { open: number }[]) => xs.filter(x => x.open > 0).length;

/** The counts on a portal's Overview, each read from the same list its page shows (only the roles that may open it). */
function portalKpis(portal: Portal, user: PortalUser): Kpi[] {
  const b = `/portal/${portal}`;
  const k: (Kpi & { show: boolean })[] = portal === 'unit' ? [
    { label: 'My requests', note: 'All requests of your unit', icon: ClipboardList, to: `${b}/requests`, count: () => requestsApi.mine().then(x => x.length), show: true },
    { label: 'Awaiting receipt', note: 'Shipments with units still to count', icon: Truck, to: `${b}/shipments`, count: () => deliveryApi.unitShipments().then(awaiting), show: true },
    { label: 'Open discrepancies', note: 'Short, damaged or wrong units', icon: TriangleAlert, to: `${b}/discrepancies`, count: () => deliveryApi.unitDiscrepancies().then(openOnes), show: true }
  ] : portal === 'supplier' ? [
    { label: 'Orders to answer', note: 'Issued, waiting for accept or decline', icon: ClipboardList, to: `${b}/purchase-orders`, count: () => procurementApi.supplierOrders().then(x => x.filter(o => o.status === 'Issued' && !o.proposedDate).length), show: true },
    { label: 'Open orders', note: 'Units still to deliver', icon: ShoppingCart, to: `${b}/purchase-orders`, count: () => procurementApi.supplierOrders().then(openOnes), show: true },
    { label: 'Shipments awaiting receipt', note: 'Sent, not yet fully counted', icon: Truck, to: `${b}/shipments`, count: () => procurementApi.supplierShipments().then(awaiting), show: true }
  ] : portal === 'delivery' ? [
    { label: 'To accept', note: 'Assigned to you, not accepted yet', icon: ClipboardCheck, to: `${b}/assignments`, count: () => deliveryApi.assignments().then(x => x.filter(a => !a.accepted).length), show: true },
    { label: 'Active assignments', note: 'Accepted, not yet received', icon: Truck, to: `${b}/assignments`, count: () => deliveryApi.assignments().then(x => x.filter(a => a.accepted && !a.received).length), show: true }
  ] : [
    { label: 'Waiting for approval', note: 'Submitted requests', icon: ClipboardCheck, to: `${b}/approvals`, count: () => requestsApi.opsList({ status: 'Submitted' }).then(r => r.length), show: hasRole(user, 'Management') },
    { label: 'Cancellation requests', note: 'Waiting for a decision', icon: CircleX, to: `${b}/cancellations`, count: () => requestsApi.opsList({ pendingAction: 'true' }).then(r => r.length), show: hasRole(user, 'Management') },
    { label: 'Ready to fulfil', note: 'Approved requests in the queue', icon: PackageCheck, to: `${b}/fulfilment`, count: () => requestsApi.fulfilment().then(x => x.length), show: hasRole(user, 'Warehouse', 'Management') },
    { label: 'Awaiting receipt', note: 'Shipments still to be counted', icon: Truck, to: `${b}/shipments`, count: () => requestsApi.shipments().then(awaiting), show: hasRole(user, ...ANY_OPS) },
    { label: 'Delivery dates to decide', note: 'Offered by a supplier', icon: CalendarClock, to: `${b}/purchase-orders`, count: () => procurementApi.orders().then(x => x.filter(o => o.proposedDate).length), show: hasRole(user, 'Procurement') },
    { label: 'Open purchase orders', note: 'Units still to arrive', icon: ShoppingCart, to: `${b}/purchase-orders`, count: () => procurementApi.orders().then(openOnes), show: hasRole(user, ...ANY_OPS) },
    { label: 'Open discrepancies', note: 'Inbound and outbound', icon: TriangleAlert, to: `${b}/discrepancies`, count: () => procurementApi.discrepancies().then(openOnes), show: hasRole(user, ...ANY_OPS) },
    { label: 'Open forecast alerts', note: 'Shortage expected within lead time', icon: Bell, to: `${b}/alerts`, count: () => forecastApi.alerts('Open').then(x => x.length), show: hasRole(user, ...ANY_OPS) }
  ];
  return k.filter(x => x.show);
}

function KpiTile({ kpi }: { kpi: Kpi }) {
  const { events } = usePortal();
  const n = useLoad(kpi.count, events);
  return (
    <Link to={kpi.to} className="gp2-kpi">
      <span className="gp2-kpi-icon"><kpi.icon size={18} aria-hidden="true" /></span>
      <span className="gp2-kpi-label">{kpi.label}</span>
      <span className="gp2-kpi-value">{n.error ? '—' : n.data ?? '…'}</span>
      <span className="gp2-kpi-note">{kpi.note}</span>
    </Link>
  );
}

function PortalOverview() {
  const { portal, user } = usePortal();
  const open = useOpenOperations();
  const kpis = portalKpis(portal, user);
  return (
    <>
      <div className="gp2-title"><h1>Overview</h1><p className="gp2-muted">{PORTAL_NAME[portal]} portal · signed in as {user.roles.join(' + ')}</p></div>
      <PartyCard />
      {kpis.length > 0 && <section className="gp2-kpis" aria-label="Summary">{kpis.map(k => <KpiTile key={k.label} kpi={k} />)}</section>}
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
          <TableRegion label="Operations requiring reconciliation"><table className="gp2-table">
            <caption className="gp2-sr">Operations in unknown or needs_reconciliation</caption>
            <thead><tr><th scope="col">Operation</th><th scope="col">Portal</th><th scope="col">Kind</th><th scope="col">State</th><th scope="col">Attempts</th><th scope="col">Pending quantities</th><th scope="col">Started</th>{manage && <th scope="col">Actions</th>}</tr></thead>
            <tbody>
              {items.map(i => <tr key={i.operationId}>
                <td><code>{i.operationId}</code></td><td>{i.portal}</td><td>{i.kind}</td><td>{i.state === 'needs_reconciliation' ? 'Needs reconciliation' : 'Unknown'}</td><td>{i.attempts}</td><td>{i.pendingHolds?.length ? <PendingHolds holds={i.pendingHolds} /> : '—'}</td>
                <td>{i.createdAt ? new Date(i.createdAt).toLocaleString() : ''}</td>
                {manage && <td className="gp2-actions"><button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => void check(i.operationId)}>Check</button><button type="button" className="gp2-btn gp2-btn-danger" onClick={() => setSelected(i.operationId)}>Void…</button></td>}
              </tr>)}
            </tbody>
          </table></TableRegion>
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
