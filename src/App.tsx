import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ThemeProvider, ThemeControl, useTheme } from './theme/ThemeProvider';
import { RoleSelector } from './components/RoleSelector';
import { GuidedDemo } from './components/GuidedDemo';
import { BrowserRouter, Routes, Route, Navigate, Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Bell, Boxes, LayoutGrid, ChartNoAxesCombined, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Command, LayoutDashboard, LogOut, Search, Shield, ShieldCheck, Truck, Users, CheckCircle2, X, ArrowRight, LockKeyhole, AlertCircle, KeyRound } from 'lucide-react';
import { PasswordDialog } from './components/PasswordDialog';
import { Provider, useStore } from './context/Store';
import { PARTS } from './data/mock';
import { roles, identities, allowed, homePage } from './utils/core';
import { Button, InfoBanner, Modal, Status } from './components/UI';
import { LoadGate } from './components/LoadGate';
const PortalApp = React.lazy(() => import('./gp2/PortalApp'));
import Login from './pages/Login'; import Overview from './pages/Overview'; import Forecasts from './pages/Forecasts'; import Inventory from './pages/Inventory'; import Shipments from './pages/Shipments'; import UsersPage from './pages/Users'; import Requests from './pages/Requests';
const nav = [{ path: '/requests', label: 'Supply Requests', icon: ClipboardList, permission: 'requests' }, { path: '/overview', label: 'Overview', icon: LayoutDashboard, permission: 'overview' }, { path: '/forecasts', label: 'Demand Forecasting', icon: ChartNoAxesCombined, permission: 'forecasts' }, { path: '/inventory', label: 'Inventory & Alerts', icon: Boxes, permission: 'inventory' }, { path: '/shipments', label: 'Shipments & Ledger', icon: Truck, permission: 'shipments' }, { path: '/users', label: 'Users & Roles', icon: Users, permission: 'users' }];
function Guard({ children, permission }: { children: React.ReactNode; permission: string }) {
  const { authenticated, role } = useStore();
  const { pathname, search } = useLocation();
  if (!authenticated) return <Navigate to="/login" state={{ returnTo: pathname + search }} replace />;
  // A GP2-only account never gets the GP1 dashboard (it has no GP1 role, and homePage() would loop back here).
  if (!roles.includes(role)) return <PortalAccountGate />;
  // A role without an Overview (the requesting unit) starts on its own page instead.
  if (permission === 'overview' && !allowed(role, 'overview')) return <Navigate to={homePage(role)} replace />;
  return <Shell>{allowed(role, permission) ? children : <Restricted />}</Shell>;
}
/**
 * Live mode: a GP2-only account reaches the GP1 sign-in only with a temporary password (the API refuses it
 * otherwise). It sees no dashboard and loads no GP1 data: it chooses its own password here, then this GP1
 * session is signed out (its token revoked) and the user continues to the portals with the new password.
 */
function PortalAccountGate() {
  const { user, logout } = useStore(); const navigate = useNavigate();
  const pending = !!user?.mustChangePassword; const leaving = useRef(false);
  useEffect(() => {
    if (user && !pending && !leaving.current) { leaving.current = true; navigate('/portal', { replace: true, state: { passwordChanged: true } }); }
  }, [user, pending]); // eslint-disable-line react-hooks/exhaustive-deps
  // Signed out once the page has left (signing out first would send the user to the GP1 sign-in instead).
  useEffect(() => () => { if (leaving.current) logout(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="state-page" role="main"><img src="/brand/wethaq-icon-light.png" width="66" height="66" alt="Wethaq" /><span className="eyebrow">WETHAQ / PORTAL ACCOUNT</span><h1>Choose a new password</h1><p>{user ? 'This account uses the Wethaq portals. Choose your own password, then sign in to your portal.' : 'Loading…'}</p>
    {pending && <PasswordDialog open required onClose={() => undefined} onSignOut={() => { logout(); navigate('/login'); }} />}</div>;
}
function Restricted() { return <div className="state-page"><span className="state-icon"><LockKeyhole size={30} /></span><h1>Access restricted</h1><p>This page isn't available for your current demonstration role. Switch roles from the header or return to Overview</p><Link to="/overview" className="btn btn-primary">Back to Overview <ArrowRight size={16} /></Link></div>; }
function ScrollToTop() {
  const { pathname } = useLocation();
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return null;
}
function MenuMark() {
  return <span className="menu-mark" aria-hidden="true"><i /><i /><i /></span>;
}
function Shell({ children }: { children: React.ReactNode; }) {
  const { role, setRole, data, logout, toast, dismiss, ack, resetDemo, live, roleSwitch, apiDown, user } = useStore(); const [passwordOpen, setPasswordOpen] = useState(false); const { resolved, preference, setPreference } = useTheme(); const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('wethaq.sidebarCollapsed') === '1'; } catch { return false; } }); const [mobile, setMobile] = useState(false); const [search, setSearch] = useState(''); const [searchOpen, setSearchOpen] = useState(false); const [searchExpanded, setSearchExpanded] = useState(false); const searchInput = useRef<HTMLInputElement>(null); const searchBox = useRef<HTMLDivElement>(null); const searchTrigger = useRef<HTMLButtonElement>(null); const alertsBox = useRef<HTMLDivElement>(null); const mobileTrigger = useRef<HTMLButtonElement>(null); const mobileClose = useRef<HTMLButtonElement>(null); const mainArea = useRef<HTMLDivElement>(null); const sidebar = useRef<HTMLElement>(null); const [alertsOpen, setAlertsOpen] = useState(false); const [about, setAbout] = useState(false); const [confirmReset, setConfirmReset] = useState(false); const location = useLocation(); const navigate = useNavigate(); const activeAlerts = data.alerts.filter(a => !a.acknowledged).length;
  useEffect(() => { try { localStorage.setItem('wethaq.sidebarCollapsed', collapsed ? '1' : '0'); } catch { /* storage not available */ } }, [collapsed]);
  useEffect(() => { const handle = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchExpanded(true); setSearchOpen(true); setTimeout(() => searchInput.current?.focus(), 0); } }; window.addEventListener('keydown', handle); return () => window.removeEventListener('keydown', handle); }, []);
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
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (content) content.inert = true;
    mobileClose.current?.focus();
    const desktop = window.matchMedia('(min-width: 761px)');
    const closeMenu = () => setMobile(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    desktop.addEventListener('change', closeMenu);
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      if (content) content.inert = false;
      desktop.removeEventListener('change', closeMenu);
      window.removeEventListener('keydown', onKey);
      const trigger = mobileTrigger.current;
      requestAnimationFrame(() => {
        if (trigger?.getAttribute('aria-expanded') === 'false') {
          trigger.focus({ preventScroll: true });
        }
      });
    };
  }, [mobile]);

  useEffect(() => {
    if (!searchOpen && !alertsOpen) return;
    function dismissOnOutside(event: PointerEvent) {
      const target = event.target as Node;
      if (!searchBox.current?.contains(target)) {
        setSearchOpen(false);
        setSearchExpanded(false);
      }
      if (!alertsBox.current?.contains(target)) setAlertsOpen(false);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (searchExpanded) searchTrigger.current?.focus();
      if (alertsOpen) alertsBox.current?.querySelector('button')?.focus();
      setSearchOpen(false);
      setSearchExpanded(false);
      setAlertsOpen(false);
    }
    document.addEventListener('pointerdown', dismissOnOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [searchOpen, searchExpanded, alertsOpen]);

  function openSearchResult(url: string) {
    navigate(url);
    setSearch('');
    setSearchOpen(false);
    setSearchExpanded(false);
  }

  const term = search.trim().toLowerCase();
  const candidates = term.length > 1 ? [
    ...PARTS.filter(p => (p.id + ' ' + p.name).toLowerCase().includes(term)).slice(0, 5)
      .map(p => ({ id: p.id, title: p.name, sub: 'Synthetic inventory part', url: `/inventory?search=${p.id}` })),
    ...data.shipments.filter(s => (s.id + ' ' + s.partId + ' ' + (PARTS.find(p => p.id === s.partId)?.name ?? '')).toLowerCase().includes(term)).slice(0, 5)
      .map(s => ({ id: s.id, title: s.id, sub: `Shipment · ${s.partId}`, url: `/shipments?search=${s.id}` })),
    ...data.transactions.filter(t => (t.id + ' ' + t.shipmentId + ' ' + t.partId).toLowerCase().includes(term)).slice(0, 5)
      .map(t => ({ id: t.id, title: t.id, sub: `${t.status} · simulated transaction`, url: `/shipments?tab=ledger&search=${t.id}` })),
  ] : [];
  const rafSearch = /^raf\d+/i.test(term);
  const current = nav.find(x => location.pathname.startsWith(x.path)); useEffect(() => { setMobile(false); setAlertsOpen(false); setSearchOpen(false); setSearchExpanded(false); }, [location.pathname]);
  useEffect(() => { if (!toast) return; const t = setTimeout(dismiss, 4100); return () => clearTimeout(t); }, [toast, dismiss]);
  return <div className={`app-shell ${collapsed ? 'collapsed' : ''} ${mobile ? 'mobile-open' : ''}`}>
    <a href="#main-content" className="skip-content">Skip to content</a>
    <aside ref={sidebar} className="sidebar" id="workspace-navigation" aria-label="Workspace navigation" role={mobile ? 'dialog' : undefined} aria-modal={mobile || undefined}><div className="sidebar-brand"><button ref={mobileClose} className="mobile-nav-close" type="button" aria-label="Close menu" onClick={() => setMobile(false)}><MenuMark /></button><Link to="/overview" className="brand-expanded" aria-label="Wethaq home"><img src="/brand/wethaq-logo-light.png" alt="Wethaq" /></Link><Link to="/overview" className="brand-collapsed" aria-label="Wethaq home"><img src="/brand/wethaq-icon-light.png" alt="Wethaq" /></Link><button className="side-collapse" onClick={() => setCollapsed(x => !x)} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-label="Toggle sidebar">{collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}</button></div>
      <div className="nav-section-label">WORKSPACE</div><nav className="side-nav" aria-label="Primary navigation">{nav.filter(n => allowed(role, n.permission)).map(n => <NavLink key={n.path} to={n.path} onClick={() => setMobile(false)} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} title={n.label}><n.icon size={19} strokeWidth={1.85} /><span>{n.label}</span></NavLink>)}<NavLink to="/portal" onClick={() => setMobile(false)} className="nav-item gp1-portals-link" title="GP2 portals"><LayoutGrid size={19} strokeWidth={1.85} /><span>GP2 portals</span></NavLink></nav><div className="sidebar-bottom"><div className="side-proto"><span className="side-proto-icon"><ShieldCheck size={18} /></span><span><strong>Academic prototype</strong><small>Synthetic demonstration data</small></span></div><div className="sidebar-year">WETHAQ © 2026</div></div></aside>
    <div className="mobile-overlay" aria-hidden="true" onClick={() => setMobile(false)} />
    <div className="main-area" ref={mainArea}><header className="topbar"><div className="header-location"><button ref={mobileTrigger} className="icon-btn mobile-menu" aria-label="Open menu" aria-controls="workspace-navigation" aria-expanded={mobile} onClick={() => setMobile(true)}><MenuMark /></button><div><div className="breadcrumbs">Workspace <ChevronRight size={13} /> {current?.label || 'Overview'}</div><div className="header-page">{current?.label || 'Wethaq'}</div></div></div><div className="header-actions"><GuidedDemo /><div ref={searchBox} className={`global-search ${searchExpanded ? 'expanded' : ''}`}><button ref={searchTrigger} type="button" className="global-search-trigger" aria-label="Open global search" onClick={() => { setSearchExpanded(true); setSearchOpen(true); setTimeout(() => searchInput.current?.focus(), 0); }}><Search size={17} /></button><input ref={searchInput} placeholder="Search records" aria-label="Global search" value={search} onChange={e => { setSearch(e.target.value); setSearchOpen(true); }} onFocus={() => setSearchOpen(true)} onKeyDown={e => { if (e.key === 'Enter' && candidates[0]) openSearchResult(candidates[0].url); }} /><kbd>⌘ K</kbd>{searchOpen && search.length > 1 && <div className="search-popover"><div className="popover-label">SEARCH RESULTS</div>{candidates.length ? candidates.map(c => <button key={c.id} onClick={() => openSearchResult(c.url)}><Search size={15} /><span><strong>{c.title}</strong><small>{c.id} · {c.sub}</small></span><ArrowRight size={14} /></button>) : <div className="popover-empty">{rafSearch ? 'RAF benchmark IDs are not present in this synthetic SP demo. See the offline RAF evaluation.' : 'No matching records'}</div>}</div>}</div><ThemeControl compact /><div className="bell-wrap" ref={alertsBox}><button aria-expanded={alertsOpen} className="icon-btn header-icon" aria-label={`${activeAlerts} active alerts`} title="Notifications" onClick={() => setAlertsOpen(v => !v)}><Bell size={19} />{activeAlerts > 0 && <span className="bell-count">{activeAlerts}</span>}</button>{alertsOpen && <div className="alert-popover"><div className="popover-header"><strong>Notifications</strong><span>{activeAlerts} active</span></div>{data.alerts.filter(a => !a.acknowledged).slice(0, 5).map(a => <div key={a.id} className="popover-alert"><AlertCircle size={17} /><div><strong>{a.title}</strong><p>{a.detail}</p><button onClick={() => { navigate(`/inventory?tab=alerts&search=${encodeURIComponent(a.title)}`); setAlertsOpen(false); }}>View alert</button></div><button aria-label={`Acknowledge ${a.title}`} onClick={() => ack(a.id)} className="mini-close"><CheckCircle2 size={16} /></button></div>)}{!activeAlerts && <div className="popover-empty">All alerts acknowledged</div>}<button className="popover-footer" onClick={() => { navigate('/inventory?tab=alerts'); setAlertsOpen(false); }}>Open all alerts <ArrowRight size={15} /></button></div>}</div><div className="vertical-divider" /><RoleSelector value={role} onChange={setRole} />{live && <button className="icon-btn header-icon" aria-label="Change password" title="Change password" onClick={() => setPasswordOpen(true)}><KeyRound size={18} /></button>}<button className="icon-btn header-icon" aria-label="Sign out" title="Sign out" onClick={() => { logout(); navigate('/login'); }}><LogOut size={18} /></button></div></header>
      <main className="page-content" id="main-content" tabIndex={-1}>{children}</main><footer className="footer"><div className="footer-inner"><div className="footer-identity"><span className="footer-brand-mark"><img src="/brand/wethaq-icon-light.png" alt="" /></span><span className="footer-title"><strong>Wethaq</strong><small>King Saud University · © 2026</small></span></div><div className="footer-meta"><span className="footer-environment"><span className="synthetic-dot" /> Synthetic academic prototype</span><button className="footer-about" onClick={() => setAbout(true)}>About this prototype <ArrowRight size={14} aria-hidden="true" /></button><span className="footer-version">v1.0</span></div></div></footer></div>
    {toast && <div className="toast" role="status"><span className="toast-icon"><CheckCircle2 size={19} /></span><div><strong>Wethaq</strong><span>{toast}</span></div><button onClick={dismiss} aria-label="Dismiss notification"><X size={16} /></button></div>}
    {live && <PasswordDialog open={passwordOpen || !!user?.mustChangePassword} required={!!user?.mustChangePassword} onClose={() => setPasswordOpen(false)} onSignOut={() => { setPasswordOpen(false); logout(); navigate('/login'); }} />}
    <Modal open={about} onClose={() => setAbout(false)} title="About this prototype" description="Scope and provenance of this academic demonstration"><div className="about-modal"><div className="about-logo-surface"><img src={resolved === 'dark' ? '/brand/wethaq-logo-light.png' : '/brand/wethaq-logo-dark.png'} alt="Wethaq" /></div><p><strong>Wethaq</strong> is a King Saud University graduation project prototype exploring demand forecasting, inventory planning, and permissioned-blockchain transaction workflows</p><ul><li>All interactive SP-part histories, inventories, identities and shipments in this standalone demo are synthetic or simulated</li><li>Forecasts and replenishment recommendations support human decisions only. No purchases are initiated</li><li>A simulated committed event only models a permitted workflow transition: this archive is not connected to Hyperledger Fabric and does not prove physical cargo delivery</li><li>Lead times, stockouts, inventory policy results, and performance estimates use assumptions and simulation, not field observations</li><li>A separate offline forecasting evaluation uses the public historical RAF spare-parts dataset (5,000 series). Its RAF IDs and trained Poisson Gradient Boosting model are not connected to these illustrative SP-part scenarios</li></ul><p className="fine-print">Academic prototype · GP481 · Fall 2026</p><div className="about-actions">{preference !== 'system' && <Button variant="secondary" size="sm" onClick={() => setPreference('system')}>Use system appearance</Button>}<Button variant="secondary" size="sm" onClick={() => { setAbout(false); setConfirmReset(true); }}>Reset demonstration data</Button></div></div></Modal>
    <Modal open={confirmReset} onClose={() => setConfirmReset(false)} title="Reset demonstration" description="Restore original synthetic records without changing your theme or role" footer={<><Button variant="secondary" onClick={() => setConfirmReset(false)}>Keep changes</Button><Button variant="danger" onClick={() => { resetDemo(); setConfirmReset(false); }}>Reset data</Button></>}>
      <p>{live ? 'Live mode reloads data from the Wethaq API. Ledger transactions are permanent and are never deleted' : 'This clears requests, receipts, alerts and user changes made during this session — original synthetic examples will be restored'}</p>
    </Modal>
  </div>;
}
class Boundary extends React.Component<{ children: React.ReactNode; }, { failed: boolean; }> { state = { failed: false }; static getDerivedStateFromError() { return { failed: true }; } render() { return this.state.failed ? <div className="state-page"><span className="state-icon"><AlertCircle size={30} /></span><h2>Something didn't load correctly</h2><p>This demonstration view encountered an error. You can reload safely without losing your session changes</p><Button onClick={() => location.reload()}>Reload application</Button></div> : this.props.children; } }
function AppRoutes() { const { authenticated, role } = useStore(); return <Routes><Route path="/portal/*" element={<React.Suspense fallback={null}><PortalApp /></React.Suspense>} /><Route path="/login" element={authenticated ? <Navigate to={homePage(role)} replace /> : <Login />} /><Route path="/overview" element={<Guard permission="overview"><LoadGate page="overview"><Overview /></LoadGate></Guard>} /><Route path="/forecasts" element={<Guard permission="forecasts"><LoadGate page="forecasts"><Forecasts /></LoadGate></Guard>} /><Route path="/inventory" element={<Guard permission="inventory"><LoadGate page="inventory"><Inventory /></LoadGate></Guard>} /><Route path="/shipments" element={<Guard permission="shipments"><LoadGate page="shipments"><Shipments /></LoadGate></Guard>} /><Route path="/users" element={<Guard permission="users"><LoadGate page="users"><UsersPage /></LoadGate></Guard>} /><Route path="/requests" element={<Guard permission="requests"><Requests /></Guard>} /><Route path="/" element={<Navigate to={authenticated ? homePage(role) : '/login'} replace />} /><Route path="*" element={<div className="state-page branded-notfound" role="main"><img src="/brand/wethaq-icon-light.png" width="66" height="66" alt="Wethaq" /><span className="eyebrow">WETHAQ / 404</span><h1>Page not found</h1><p>This address does not match a Wethaq workspace page.</p><Link to={authenticated ? "/overview" : "/login"} className="btn btn-primary">Return to Wethaq <ArrowRight size={16} /></Link></div>} /></Routes>; }
export default function App() { return <ThemeProvider><Provider><BrowserRouter><ScrollToTop /><Boundary><AppRoutes /></Boundary></BrowserRouter></Provider></ThemeProvider>; }
