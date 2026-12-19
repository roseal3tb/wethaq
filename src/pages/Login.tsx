import { ThemeControl } from '../theme/ThemeProvider';
import { RoleSelector } from '../components/RoleSelector';
import { LoginFlow } from '../components/LoginFlow';
import { useState, type FormEvent } from 'react'; import { Link, useLocation, useNavigate } from 'react-router-dom'; import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail, ShieldCheck, ChevronDown } from 'lucide-react'; import { useStore } from '../context/Store'; import type { Role } from '../types'; import { roles } from '../utils/core'; import { Button, Field, InfoBanner } from '../components/UI';
function LoginLogo({ variant, label }: { variant: 'logo' | 'icon'; label?: string }) {
  return <span className="login-logo" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <img className="login-logo-ink" src={`/brand/wethaq-${variant}-dark.png`} alt="" />
    <img className="login-logo-paper" src={`/brand/wethaq-${variant}-light.png`} alt="" />
  </span>;
}
export default function Login() {
  const { login, live } = useStore(); const nav = useNavigate();
  const { state } = useLocation();
  const target = state?.returnTo;
  const returnTo = typeof target === 'string' && /^\/(overview|forecasts|inventory|shipments|users|requests)(?:\?|$)/.test(target) ? target : '/';
   const [email, setEmail] = useState('planner@wethaq.demo'); const [password, setPassword] = useState('demo'); const [role, setRole] = useState<Role>('Planner'); const [show, setShow] = useState(false); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('Enter a valid email address'); return; }
    if (!password) { setError('A password is required'); return; }
    setBusy(true);
    try {
      const failure = await login(email.trim(), password, role);
      if (failure) setError(failure);
      else nav(returnTo, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in');
    } finally { setBusy(false); }
  };
  return <div className="login" role="main"><div className="login-theme"><ThemeControl /></div><div className="login-brand"><div className="login-brand-top"><LoginLogo variant="logo" label="Wethaq" /><span className="brand-version">LOGISTICS INTELLIGENCE / 2026</span></div><div className="login-graphic" aria-hidden="true"><span className="graphic-circle circle-1" /><span className="graphic-circle circle-2" /><span className="graphic-circle circle-3" /><svg viewBox="0 0 610 430"><defs><linearGradient id="lg" x1="0" x2="1"><stop stopColor="#637545" stopOpacity=".8" /><stop offset="1" stopColor="#637545" stopOpacity=".1" /></linearGradient></defs><path d="M-20 335 C125 300 160 400 280 255 S480 130 640 55" fill="none" stroke="url(#lg)" strokeWidth="1.5" strokeDasharray="5 8" /><path d="M30 100C160 160 245 65 340 145 S490 270 620 220" fill="none" stroke="#FFFFFF" strokeOpacity=".1" strokeWidth="1.3" /><path d="M175 345L288 250L412 292L510 176" fill="none" stroke="#637545" strokeOpacity=".45" strokeWidth="1" />{[[175, 345], [288, 250], [412, 292], [510, 176]].map(([x, y], i) => <g key={i}><circle cx={x} cy={y} r="20" fill="#637545" fillOpacity=".07" /><circle cx={x} cy={y} r="6" fill="#637545" /><circle cx={x} cy={y} r="2" fill="#FFFFFF" /></g>)}</svg></div><div className="login-message"><span className="olive-eyebrow"><span /> NEXT-GENERATION SUPPLY INTELLIGENCE</span><h1>Clarity in every<br /><em>decision</em><br />Confidence in<br />every movement</h1><p>One intelligent workspace to anticipate demand, optimize supply, and follow every recorded shipment with confidence</p><div className="login-brand-footer"><span><ShieldCheck size={16} /> Secure by design</span><span className="footer-sep">·</span><span>Academic demonstration</span></div></div><LoginFlow /></div><div className="login-right"><div className="login-form-wrap"><div className="login-topline"><span className="mini-mark"><LoginLogo variant="icon" /></span><span>WETHAQ / COMMAND PORTAL</span></div><div className="login-heading"><span className="eyebrow">WELCOME BACK</span><h2>Sign in to your<br />workspace</h2><p>Access your logistics intelligence dashboard</p></div><form onSubmit={submit}><Field label="Email address"><div className="input-icon"><Mail size={18} /><input autoComplete="username" type="email" inputMode="email" aria-invalid={!!error && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)} value={email} onChange={e => { setEmail(e.target.value); setError(''); }} placeholder="name@wethaq.demo" required /></div></Field><Field label="Password"><div className="input-icon"><LockKeyhole size={18} /><input autoComplete="current-password" type={show ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); setError(''); }} required placeholder="Enter demo password" /><button className="input-action" type="button" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(v => !v)}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></Field><Field label="Sign in as (demo role)"><RoleSelector form value={role} onChange={setRole} /></Field>{error && <div className="form-error" role="alert">{error}</div>}<Button type="submit" size="lg" loading={busy} className="login-submit">Sign in to Wethaq <ArrowRight size={18} /></Button></form><Link to="/portal" className="gp1-portals-entry"><span><strong>GP2 portals</strong><small>Unit, Operations, Supplier and Delivery sign-in</small></span><ArrowRight size={17} aria-hidden="true" /></Link><InfoBanner>{live ? 'Live Mode: sign-in and shipment records use the connected Wethaq API and its ledger; RAF forecasts are offline benchmark results.' : 'Demo Mode: inventory and transactions are illustrative. The RAF historical forecast analysis is a separate offline benchmark; no live ledger is connected.'}</InfoBanner><div className="login-foot">© 2026 Wethaq <span>·</span> King Saud University</div></div></div></div>;
}
