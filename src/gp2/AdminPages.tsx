/**
 * Closure patch screens. A-01 Users (Admin, FR-SC-03) and AU Audit (Auditor, FR-AU-01; UI/UX V1 §5.4).
 * The Admin manages accounts, roles and scope only: no operational action, no change to their own account. The
 * server and the database enforce every rule (compatibility matrix, scope, self-change, last administrator); the
 * form only shows the choices the matrix allows.
 */
import React, { useMemo, useState } from 'react';
import { ErrorBanner, TableRegion } from './components';
import { usePortal } from './context';
import { PortalApiError } from './api';
import { PORTAL_LABEL, adminApi, roleChoices, type Access, type Account, type Scope, type Scopes, type Ref } from './admin';
import type { ApiErrorBody } from './operation';
import { fmtDate, useLoad } from './requests';

const scopeText = (s: Scope | undefined, scopes: Scopes | null) => {
  const name = (list: Ref[] | undefined, id?: string) => id ? `${list?.find(x => x.id === id)?.name ?? id}` : '';
  return s?.unitId ? name(scopes?.units, s.unitId) : s?.supplierId ? name(scopes?.suppliers, s.supplierId) : s?.carrierId ? name(scopes?.carriers, s.carrierId) : '—';
};
type Err = { status: number; body?: ApiErrorBody } | null;
const toErr = (err: unknown): Err => err instanceof PortalApiError ? { status: err.status, body: err.body } : { status: 0 };
const Loading = () => <p className="gp2-muted" role="status">Loading…</p>;

// ---- A-01 Users (Admin) -------------------------------------------------------------------------------------------

export function AdminUsers() {
  const { user, events } = usePortal();
  const users = useLoad(adminApi.users, events);
  const scopes = useLoad(adminApi.scopes, events);
  const [editing, setEditing] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);
  const reload = () => { void users.reload(); };
  return (
    <>
      <div className="gp2-title"><h1>Users and roles</h1>
        <p className="gp2-muted">Accounts, portal roles and scope. Each change is recorded with its previous and new values and ends the account's sessions. You cannot change your own account here.</p></div>
      {secret && <section className="gp2-panel gp2-tone-warning" aria-labelledby="secret-title" role="status">
        <h2 id="secret-title">Temporary password for {secret.email}</h2>
        <p>Give it to the user directly. It is shown once, works for 24 hours, and must be changed at first sign-in.</p>
        <p><code data-testid="temporary-password">{secret.password}</code></p>
        <button type="button" className="gp2-btn gp2-btn-secondary" onClick={() => setSecret(null)}>I have given it to the user</button>
      </section>}
      {scopes.data && <CreateAccount scopes={scopes.data} onCreated={(a, p) => { setSecret({ email: a.email, password: p }); reload(); }} />}
      <section className="gp2-panel" aria-labelledby="users-title">
        <h2 id="users-title">Accounts</h2>
        {users.error && <ErrorBanner status={users.error.status} body={users.error.body} />}
        {!users.data ? <Loading /> : <TableRegion label="User accounts table"><table className="gp2-table">
          <caption className="gp2-sr">Accounts with their portal, roles, scope and status</caption>
          <thead><tr><th scope="col">Account</th><th scope="col">Portal</th><th scope="col">Roles</th><th scope="col">Scope</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
          <tbody>{users.data.map(a => <React.Fragment key={a.id}>
            <tr>
              <th scope="row">{a.name}<br /><span className="gp2-muted">{a.email} · <code>{a.id}</code></span></th>
              <td>{a.portal ? PORTAL_LABEL[a.portal] : '—'}</td>
              <td>{a.roles.length ? a.roles.join(' + ') : <span className="gp2-muted">No GP2 role</span>}</td>
              <td>{scopeText(a.scope, scopes.data)}</td>
              <td>{a.active ? (a.mustChangePassword ? 'Active · temporary password' : 'Active') : 'Deactivated'}</td>
              <td className="gp2-actions">{a.id === user.id ? <span className="gp2-muted">Your account</span> :
                <button type="button" className="gp2-btn gp2-btn-secondary" aria-expanded={editing === a.id} aria-controls={`edit-${a.id}`}
                  aria-label={`${editing === a.id ? 'Close' : 'Edit'} ${a.name}`} onClick={() => setEditing(editing === a.id ? null : a.id)}>
                  {editing === a.id ? 'Close' : 'Edit'}</button>}</td>
            </tr>
            {editing === a.id && scopes.data && <tr id={`edit-${a.id}`}><td colSpan={6}>
              <EditAccount account={a} scopes={scopes.data} onSaved={() => { reload(); }} onReset={p => setSecret({ email: a.email, password: p })} />
            </td></tr>}
          </React.Fragment>)}</tbody>
        </table></TableRegion>}
      </section>
    </>
  );
}

/** Role set and scope fields; shows only the scope the chosen portal needs. */
function AccessFields({ idPrefix, scopes, choice, setChoice, scope, setScope }: {
  idPrefix: string; scopes: Scopes; choice: number; setChoice(i: number): void; scope: Scope; setScope(s: Scope): void
}) {
  const choices = useMemo(() => roleChoices(scopes.roles), [scopes]);
  const c = choices[choice];
  const scopeField = c?.portal === 'unit' ? { key: 'unitId' as const, label: 'Unit', list: scopes.units }
    : c?.portal === 'supplier' ? { key: 'supplierId' as const, label: 'Supplier', list: scopes.suppliers }
      : c?.portal === 'delivery' ? { key: 'carrierId' as const, label: 'Carrier', list: scopes.carriers } : null;
  return <>
    <label htmlFor={`${idPrefix}-roles`}>Roles</label>
    <select id={`${idPrefix}-roles`} value={choice} onChange={e => { setChoice(Number(e.target.value)); setScope({}); }} aria-describedby={`${idPrefix}-roles-hint`}>
      {choices.map((x, i) => <option key={x.label} value={i}>{x.label} ({PORTAL_LABEL[x.portal]} portal)</option>)}
    </select>
    <p id={`${idPrefix}-roles-hint`} className="gp2-hint gp2-muted" style={{ gridColumn: '1/-1' }}>Only Requester and Receiver of the same unit may be combined. Admin and Auditor hold no other role.</p>
    {scopeField && <>
      <label htmlFor={`${idPrefix}-scope`}>{scopeField.label}</label>
      <select id={`${idPrefix}-scope`} required value={scope[scopeField.key] ?? ''} onChange={e => setScope({ [scopeField.key]: e.target.value })}>
        <option value="">Choose…</option>
        {scopeField.list.map(r => <option key={r.id} value={r.id}>{r.name} ({r.id})</option>)}
      </select>
    </>}
  </>;
}

function CreateAccount({ scopes, onCreated }: { scopes: Scopes; onCreated(a: Account, temporaryPassword: string): void }) {
  const [name, setName] = useState(''); const [email, setEmail] = useState('');
  const [choice, setChoice] = useState(0); const [scope, setScope] = useState<Scope>({});
  const [busy, setBusy] = useState(false); const [error, setError] = useState<Err>(null);
  const choices = useMemo(() => roleChoices(scopes.roles), [scopes]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await adminApi.create({ name, email, roles: choices[choice].roles, ...scope });
      setName(''); setEmail(''); setScope({}); onCreated(r.user, r.temporaryPassword);
    } catch (err) { setError(toErr(err)); } finally { setBusy(false); }
  };
  return (
    <section className="gp2-panel" aria-labelledby="new-user-title">
      <h2 id="new-user-title">New account</h2>
      <form className="gp2-form gp2-form-grid" onSubmit={submit}>
        <label htmlFor="nu-name">Name</label><input id="nu-name" required maxLength={120} value={name} onChange={e => setName(e.target.value)} autoComplete="off" />
        <label htmlFor="nu-email">Email</label><input id="nu-email" type="email" required maxLength={200} value={email} onChange={e => setEmail(e.target.value)} autoComplete="off" />
        <AccessFields idPrefix="nu" scopes={scopes} choice={choice} setChoice={setChoice} scope={scope} setScope={setScope} />
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button></div>
      </form>
      {error && <ErrorBanner status={error.status} body={error.body} />}
    </section>
  );
}

function EditAccount({ account, scopes, onSaved, onReset }: { account: Account; scopes: Scopes; onSaved(): void; onReset(p: string): void }) {
  const choices = useMemo(() => roleChoices(scopes.roles), [scopes]);
  const current = choices.findIndex(c => c.roles.join('+') === [...account.roles].sort().join('+'));
  const [choice, setChoice] = useState(Math.max(0, current)); const [scope, setScope] = useState<Scope>(account.scope ?? {});
  const [busy, setBusy] = useState(false); const [error, setError] = useState<Err>(null); const [done, setDone] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, note: string) => {
    setBusy(true); setError(null); setDone(null);
    try { await fn(); setDone(note); onSaved(); } catch (err) { setError(toErr(err)); } finally { setBusy(false); }
  };
  const id = `ea-${account.id}`;
  return (
    <div className="gp2-form" aria-label={`Edit ${account.name}`}>
      <form className="gp2-form-grid" onSubmit={e => { e.preventDefault(); void run(() => adminApi.update(account.id, { roles: choices[choice].roles, ...scope, version: account.version }), 'Roles and scope saved. The user must sign in again.'); }}>
        <AccessFields idPrefix={id} scopes={scopes} choice={choice} setChoice={setChoice} scope={scope} setScope={setScope} />
        <div className="gp2-actions"><button type="submit" className="gp2-btn gp2-btn-primary" disabled={busy}>Save roles and scope</button></div>
      </form>
      <div className="gp2-actions">
        <button type="button" className={`gp2-btn ${account.active ? 'gp2-btn-danger' : 'gp2-btn-secondary'}`} disabled={busy}
          onClick={() => void run(() => adminApi.update(account.id, { active: !account.active, version: account.version }), account.active ? 'Account deactivated. Its sessions have ended.' : 'Account reactivated.')}>
          {account.active ? 'Deactivate account' : 'Reactivate account'}</button>
        <button type="button" className="gp2-btn gp2-btn-secondary" disabled={busy}
          onClick={() => void run(async () => { const r = await adminApi.reset(account.id); onReset(r.temporaryPassword); }, 'A temporary password was issued. Every session of this account has ended.')}>Issue temporary password</button>
      </div>
      {done && <p role="status" className="gp2-note">{done}</p>}
      {error && <ErrorBanner status={error.status} body={error.body} onRefresh={onSaved} />}
    </div>
  );
}

// ---- AU Audit (Auditor) -------------------------------------------------------------------------------------------

const accessText = (a: Access | null | undefined) => a ? [a.portal ? PORTAL_LABEL[a.portal] : null, (a.roles ?? []).join(' + ') || 'no role', a.scope ? scopeText(a.scope, null) : null, a.active === false ? 'deactivated' : null].filter(x => x && x !== '—').join(' · ') : '—';

export function AuditPage() {
  const { user, events } = usePortal();
  const auditor = user.roles.includes('Auditor');
  const [tab, setTab] = useState<'changes' | 'log' | 'records' | 'findings'>(auditor ? 'changes' : 'records');
  const tabs = auditor ? [['changes', 'Permission changes'], ['log', 'Audit log'], ['records', 'Operation records'], ['findings', 'Integrity findings']] as const : [['records', 'Operation records'], ['findings', 'Integrity findings']] as const;
  return (
    <>
      <div className="gp2-title"><h1>Audit</h1><p className="gp2-muted">Read only. Who changed accounts and roles, the application log, the recorded outcome of every ledger operation, and integrity findings.</p></div>
      <div className="gp2-filters" role="group" aria-label="Audit view">
        <div role="group" aria-label="Views">{tabs.map(([k, label]) =>
          <button key={k} type="button" className={`gp2-btn ${tab === k ? 'gp2-btn-primary' : 'gp2-btn-secondary'}`} aria-pressed={tab === k} onClick={() => setTab(k)}>{label}</button>)}</div>
      </div>
      {tab === 'changes' && <PermissionChanges events={events} />}
      {tab === 'log' && <AuditLog events={events} />}
      {tab === 'records' && <OperationRecords events={events} />}
      {tab === 'findings' && <IntegrityFindings events={events} />}
    </>
  );
}

function PermissionChanges({ events }: { events: ReturnType<typeof usePortal>['events'] }) {
  const list = useLoad(() => adminApi.changes(), events);
  return <section className="gp2-panel" aria-labelledby="pc-title"><h2 id="pc-title">Permission changes</h2>
    {list.error && <ErrorBanner status={list.error.status} body={list.error.body} />}
    {!list.data ? <Loading /> : list.data.length === 0 ? <p className="gp2-empty">No account changes yet.</p> : <TableRegion label="Permission changes table"><table className="gp2-table">
      <caption className="gp2-sr">Account and role changes, newest first</caption>
      <thead><tr><th scope="col">When</th><th scope="col">By</th><th scope="col">Account</th><th scope="col">Change</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
      <tbody>{list.data.map(c => <tr key={c.id}>
        <td>{fmtDate(c.at)}</td><td>{c.actorName ?? c.actorId} <code>{c.actorId}</code></td><td>{c.targetName ?? c.targetId} <code>{c.targetId}</code></td>
        <td>{c.action === 'reset_password' ? 'Temporary password issued' : c.action === 'create' ? 'Account created' : 'Access changed'}</td>
        <td>{c.action === 'reset_password' ? '—' : accessText(c.before)}</td><td>{c.action === 'reset_password' ? 'Must change password' : accessText(c.after)}</td>
      </tr>)}</tbody>
    </table></TableRegion>}
  </section>;
}

function AuditLog({ events }: { events: ReturnType<typeof usePortal>['events'] }) {
  const [action, setAction] = useState('');
  const [applied, setApplied] = useState('');
  const list = useLoad(() => adminApi.log(applied || undefined), events, [applied]);
  return <section className="gp2-panel" aria-labelledby="al-title"><h2 id="al-title">Audit log</h2>
    <form className="gp2-inline-form" onSubmit={e => { e.preventDefault(); setApplied(action.trim()); }}>
      <label htmlFor="al-action">Action starts with</label>
      <input id="al-action" value={action} onChange={e => setAction(e.target.value)} placeholder="gp2.admin" pattern="[a-z0-9_.]*" />
      <button type="submit" className="gp2-btn gp2-btn-secondary">Filter</button>
    </form>
    {list.error && <ErrorBanner status={list.error.status} body={list.error.body} />}
    {!list.data ? <Loading /> : list.data.length === 0 ? <p className="gp2-empty">No entries.</p> : <TableRegion label="Application audit log table"><table className="gp2-table">
      <caption className="gp2-sr">Application audit log, newest first</caption>
      <thead><tr><th scope="col">When</th><th scope="col">User</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Outcome</th></tr></thead>
      <tbody>{list.data.map(e => <tr key={e.id}><td>{fmtDate(e.at)}</td><td><code>{e.userId ?? '—'}</code></td><td><code>{e.action}</code></td><td>{e.target ?? '—'}</td><td>{e.outcome}</td></tr>)}</tbody>
    </table></TableRegion>}
  </section>;
}

/**
 * F-02: the outcome of each ledger operation as the Wethaq database recorded it (table operations), not a read from
 * Fabric. Fabric is read directly only by Verify (current state of one request); the ledger history (CC-R4) is not built.
 */
function OperationRecords({ events }: { events: ReturnType<typeof usePortal>['events'] }) {
  const [outcome, setOutcome] = useState<'' | 'committed' | 'rejected'>('');
  const list = useLoad(() => adminApi.records(outcome || undefined), events, [outcome]);
  return <section className="gp2-panel" aria-labelledby="lr-title"><h2 id="lr-title">Operation records</h2>
    <p className="gp2-muted" data-testid="records-source">Source: the Wethaq database (PostgreSQL), which records the outcome the ledger returned for each operation. This list is not read from the ledger. Verify on a request reads its current state from the ledger; the ledger's history of an object is not available in this version.</p>
    <fieldset className="gp2-radios"><legend>Outcome</legend>
      {([['', 'All'], ['committed', 'Committed'], ['rejected', 'Rejected']] as const).map(([v, l]) =>
        <label key={v} className="gp2-check"><input type="radio" name="lr-outcome" checked={outcome === v} onChange={() => setOutcome(v)} /> {l}</label>)}
    </fieldset>
    {list.error && <ErrorBanner status={list.error.status} body={list.error.body} />}
    {!list.data ? <Loading /> : list.data.length === 0 ? <p className="gp2-empty">No records.</p> : <TableRegion label="Operation records table"><table className="gp2-table">
      <caption className="gp2-sr">Recorded outcomes of ledger operations (committed and rejected), from the Wethaq database, newest first</caption>
      <thead><tr><th scope="col">When</th><th scope="col">Operation</th><th scope="col">Object</th><th scope="col">By</th><th scope="col">Outcome</th><th scope="col">Rule</th></tr></thead>
      <tbody>{list.data.map(r => <tr key={r.operationId}><td>{fmtDate(r.createdAt)}</td><td>{r.kind}</td><td>{r.refType} <code>{r.refId}</code></td>
        <td>{r.actorName ?? r.actorId}</td><td>{r.outcome === 'rejected' ? 'Rejected' : 'Committed'}</td><td>{r.rule ?? '—'}</td></tr>)}</tbody>
    </table></TableRegion>}
  </section>;
}

/** AU-03: what the integrity checks found. Read only: the stored content is never changed from here. */
function IntegrityFindings({ events }: { events: ReturnType<typeof usePortal>['events'] }) {
  const [all, setAll] = useState(false);
  const list = useLoad(() => adminApi.findings(all), events, [all]);
  const short = (h: string | null) => h ? <code title={h}>{h.slice(0, 12)}…</code> : '—';
  return <section className="gp2-panel" aria-labelledby="if-title"><h2 id="if-title">Integrity findings</h2>
    <p className="gp2-muted">A finding means a stored value or text does not match the ledger, a text is missing, or a row is not on the ledger at all. The content is kept as found.</p>
    <fieldset className="gp2-radios"><legend>Show</legend>
      <label className="gp2-check"><input type="radio" name="if-status" checked={!all} onChange={() => setAll(false)} /> Open</label>
      <label className="gp2-check"><input type="radio" name="if-status" checked={all} onChange={() => setAll(true)} /> All</label>
    </fieldset>
    {list.error && <ErrorBanner status={list.error.status} body={list.error.body} />}
    {!list.data ? <Loading /> : list.data.length === 0 ? <p className="gp2-empty">No findings.</p> : <TableRegion label="Integrity findings table"><table className="gp2-table">
      <caption className="gp2-sr">Integrity findings, newest first</caption>
      <thead><tr><th scope="col">Detected</th><th scope="col">Object</th><th scope="col">Field</th><th scope="col">Finding</th><th scope="col">Ledger hash</th><th scope="col">Stored hash</th><th scope="col">By</th><th scope="col">Status</th></tr></thead>
      <tbody>{list.data.map(f => <tr key={f.findingId}><td>{fmtDate(f.detectedAt)}</td><td>{f.refType} <code>{f.refId}</code></td><td>{f.field}</td><td>{f.kind}</td>
        <td>{short(f.onchainHash)}</td><td>{short(f.offchainHash)}</td><td>{f.detectedBy}</td><td>{f.status}</td></tr>)}</tbody>
    </table></TableRegion>}
  </section>;
}
