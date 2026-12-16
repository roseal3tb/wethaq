/**
 * Closure patch: GP2 account administration (FR-SC-03) and the Auditor's read routes (FR-AU-01).
 * UI/UX V1 A-01 and AU-01, AU-04; API Design V1.1 §3.2 (/ops/admin/users*, /ops/audit/*); FDP-08 §3 and §6.
 *
 * Operations portal
 *   Admin:   GET /ops/admin/users; GET /ops/admin/scopes; POST /ops/admin/users 201 (temporary password, shown once);
 *            PATCH /ops/admin/users/{id} {roles, unitId|supplierId|carrierId, active, version};
 *            POST /ops/admin/users/{id}/reset-password
 *   Auditor: GET /ops/audit/permission-changes; GET /ops/audit/log; GET /ops/audit/ledger-records and
 *   GET /ops/audit/integrity-findings (both also Management; read only, AU-03)
 *
 * No chaincode function and no Fabric identity: accounts and roles are off-chain (API Design §3.2). Each change runs
 * in one transaction that holds an advisory lock for account administration, so two administrators never interleave
 * (the last-administrator check and the version check see a settled state). The same transaction writes
 * permission_changes and audit_log, so a change is never applied without its record. The database keeps its own
 * guards (009, 017): the compatibility matrix, the scope each role needs, no self-change, and a new session_version
 * on every role, scope, portal or status change, which ends the account's sessions.
 */
import { randomBytes } from 'node:crypto';
import type { Router } from 'express';
import { hashPassword } from '../auth.js';
import type { Queryable } from '../db.js';
import { audit } from '../services/audit.js';
import type { Phase01Context, Req, Role } from './phase01Routes.js';

type Portal = 'ops' | 'unit' | 'supplier' | 'delivery';
export const ROLE_OF_PORTAL: Record<Portal, Role[]> = {
  ops: ['Management', 'Warehouse', 'Procurement', 'Admin', 'Auditor'], unit: ['Requester', 'Receiver'], supplier: ['Supplier'], delivery: ['Delivery']
};
const PORTAL_OF: Record<string, Portal> = Object.fromEntries(Object.entries(ROLE_OF_PORTAL).flatMap(([p, rs]) => rs.map(r => [r, p as Portal])));
const ORG_OF: Record<Portal, string> = { ops: 'ORG-MGMT', unit: 'ORG-UNITS', supplier: 'ORG-SUPPLIERS', delivery: 'ORG-CARRIERS' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** One advisory lock for every account change (any 64-bit key no other code uses). */
const ADMIN_LOCK = 4_802_017;

interface AccountRow {
  user_id: string; name: string; email: string; portal: Portal | null; active: boolean; location_id: string | null; supplier_id: string | null; carrier_id: string | null;
  must_change_password: boolean; session_version: number; legacy_role: string; roles: Role[] | null; last_seen: string; created_at: string;
}
const ACCOUNT_SELECT = `SELECT u.user_id, u.name, u.email, u.portal, u.active, u.location_id, u.supplier_id, u.carrier_id, u.must_change_password, u.session_version,
    r.name AS legacy_role, u.last_seen, u.created_at, (SELECT array_agg(ur.role ORDER BY ur.role) FROM user_roles ur WHERE ur.user_id = u.user_id) AS roles
  FROM users u JOIN roles r ON r.role_id = u.role_id`;

/** What the Admin and the history see of an account: never the password hash. */
const access = (a: AccountRow) => ({
  portal: a.portal, roles: a.roles ?? [], active: a.active,
  scope: { unitId: a.location_id ?? undefined, supplierId: a.supplier_id ?? undefined, carrierId: a.carrier_id ?? undefined }
});
const accountDto = (a: AccountRow) => ({
  id: a.user_id, name: a.name, email: a.email, ...access(a), mustChangePassword: a.must_change_password, version: a.session_version,
  gp1Role: a.legacy_role === 'GP2 Portal' ? null : a.legacy_role, lastSeen: new Date(a.last_seen).toISOString(), createdAt: new Date(a.created_at).toISOString()
});
const temporary = () => randomBytes(9).toString('base64url');

/** A database guard (009, 017) raised at statement or commit time, as an API error. */
function dbRefusal(err: unknown): [number, string, string] | null {
  const m = String((err as { message?: string })?.message ?? '');
  for (const [prefix, status] of [['ROLE_COMBINATION_NOT_ALLOWED', 422], ['ROLE_PORTAL_MISMATCH', 422], ['ROLE_SCOPE_MISSING', 422], ['ROLE_SELF_CHANGE', 403]] as const) {
    if (m.includes(prefix)) return [status, prefix === 'ROLE_SELF_CHANGE' ? 'SELF_CHANGE_FORBIDDEN' : prefix, m.replace(/^.*?(ROLE_[A-Z_]+: )/, '$1')];
  }
  if (m.includes('users_email_key')) return [409, 'ALREADY_EXISTS', 'An account with this email exists'];
  return null;
}

export function adminRoutes(router: Router, c: Phase01Context) {
  const { db, wrap, roles, fail } = c;
  const body = (req: Req) => (req.body ?? {}) as Record<string, unknown>;

  /** Reads and checks the requested access: roles of one portal, the only combination Requester + Receiver, and the scope that portal needs. */
  async function requestedAccess(q: Queryable, b: Record<string, unknown>) {
    const rs = b.roles;
    if (!Array.isArray(rs) || rs.length === 0 || rs.length > 2 || rs.some(r => typeof r !== 'string' || !PORTAL_OF[r]) || new Set(rs).size !== rs.length) {
      fail(400, 'VALIDATION_FAILED', 'roles must list one role, or Requester and Receiver', { field: 'roles' });
    }
    const list = [...(rs as Role[])].sort();
    const portals = new Set(list.map(r => PORTAL_OF[r]));
    if (portals.size > 1) fail(422, 'ROLE_PORTAL_MISMATCH', 'All roles of an account belong to one portal (FDP-08)', { field: 'roles' });
    if (list.length === 2 && list.join('+') !== 'Receiver+Requester') fail(422, 'ROLE_COMBINATION_NOT_ALLOWED', 'Only Requester and Receiver of the same unit may be combined (FDP-08)', { field: 'roles' });
    const portal = [...portals][0];
    const scope = { location_id: null as string | null, supplier_id: null as string | null, carrier_id: null as string | null };
    const ref = (field: string) => { const v = b[field]; if (typeof v !== 'string' || !ID.test(v)) fail(422, 'ROLE_SCOPE_MISSING', `${field} is required for the ${portal} portal`, { field }); return v as string; };
    if (portal === 'unit') {
      scope.location_id = ref('unitId');
      if (!(await q.query("SELECT 1 FROM locations WHERE location_id = $1 AND kind = 'unit'", [scope.location_id])).rows.length) fail(422, 'ROLE_SCOPE_MISSING', 'Unknown unit', { field: 'unitId' });
    } else if (portal === 'supplier') {
      scope.supplier_id = ref('supplierId');
      if (!(await q.query('SELECT 1 FROM suppliers WHERE supplier_id = $1 AND active', [scope.supplier_id])).rows.length) fail(422, 'ROLE_SCOPE_MISSING', 'Unknown or inactive supplier', { field: 'supplierId' });
    } else if (portal === 'delivery') {
      scope.carrier_id = ref('carrierId');
      if (!(await q.query('SELECT 1 FROM carriers WHERE carrier_id = $1 AND active', [scope.carrier_id])).rows.length) fail(422, 'ROLE_SCOPE_MISSING', 'Unknown or inactive carrier', { field: 'carrierId' });
    }
    return { roles: list, portal, scope };
  }

  /** Runs an account change under the administration lock with the actor set for the database guards. */
  async function change<T>(req: Req, fn: (q: Queryable) => Promise<T>): Promise<T> {
    try {
      return await db.transaction(async q => {
        await q.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_LOCK]);
        await q.query("SELECT set_config('wq.actor_id', $1, true)", [req.gp2!.id]);
        return fn(q);
      });
    } catch (err) {
      if ((err as { status?: number }).status) throw err;
      const r = dbRefusal(err);
      if (r) fail(r[0], r[1], r[2]);
      throw err;
    }
  }
  async function record(q: Queryable, req: Req, targetId: string, action: 'create' | 'update' | 'reset_password', before: unknown, after: unknown) {
    await q.query('INSERT INTO permission_changes (actor_id, target_id, action, before, after, request_id) VALUES ($1, $2, $3, $4, $5, $6)',
      [req.gp2!.id, targetId, action, before === null ? null : JSON.stringify(before), JSON.stringify(after), req.requestId ?? null]);
    await q.query('INSERT INTO audit_log (request_id, user_id, action, target, outcome, detail) VALUES ($1, $2, $3, $4, $5, $6)',
      [req.requestId ?? null, req.gp2!.id, `gp2.admin.user.${action}`, targetId, 'ok', JSON.stringify({ before, after })]);
  }
  /** A refused change is in the audit log too (outside the rolled-back transaction). */
  const denied = async (req: Req, target: string | null, err: unknown) => {
    const e = err as { status?: number; code?: string };
    if (e?.status && e.status < 500) await audit(db, { action: 'gp2.admin.user.denied', outcome: 'denied', userId: req.gp2!.id, target, requestId: req.requestId, detail: { code: e.code, method: req.method } });
  };
  /** Another active administrator must remain after this change (no lock-out of account administration). */
  async function keepAnAdmin(q: Queryable, targetId: string) {
    const others = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM users u JOIN user_roles r ON r.user_id = u.user_id AND r.role = 'Admin' WHERE u.active AND u.user_id <> $1", [targetId])).rows[0].n;
    if (others === 0) fail(409, 'LAST_ADMIN', 'This is the last active administrator; give another account the Admin role first');
  }

  // ---- Admin (A-01) ------------------------------------------------------------------------------------------
  router.get('/ops/admin/users', roles('Admin'), wrap(async (_req, res) => {
    const rows = (await db.query<AccountRow>(`${ACCOUNT_SELECT} ORDER BY u.user_id`)).rows;
    res.json({ items: rows.map(accountDto) });
  }));

  router.get('/ops/admin/scopes', roles('Admin'), wrap(async (_req, res) => {
    const units = (await db.query<{ id: string; name: string }>("SELECT location_id AS id, name FROM locations WHERE kind = 'unit' ORDER BY location_id")).rows;
    const suppliers = (await db.query<{ id: string; name: string }>('SELECT supplier_id AS id, name FROM suppliers WHERE active ORDER BY supplier_id')).rows;
    const carriers = (await db.query<{ id: string; name: string }>('SELECT carrier_id AS id, name FROM carriers WHERE active ORDER BY carrier_id')).rows;
    res.json({ roles: ROLE_OF_PORTAL, combinations: [['Requester', 'Receiver']], units, suppliers, carriers });
  }));

  router.post('/ops/admin/users', roles('Admin'), wrap(async (req, res) => {
    const b = body(req);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    try {
      if (!name || name.length > 120) fail(400, 'VALIDATION_FAILED', 'A name of up to 120 characters is required', { field: 'name' });
      if (!EMAIL.test(email) || email.length > 200) fail(400, 'VALIDATION_FAILED', 'A valid email address is required', { field: 'email' });
      const temporaryPassword = temporary();
      const hash = await hashPassword(temporaryPassword);
      const created = await change(req, async q => {
        const a = await requestedAccess(q, b);
        if ((await q.query('SELECT 1 FROM users WHERE lower(email) = $1', [email])).rows.length) fail(409, 'ALREADY_EXISTS', 'An account with this email exists', { field: 'email' });
        const last = (await q.query<{ n: number | null }>(`SELECT max(split_part(user_id, '-', 2)::int) AS n FROM users WHERE user_id ~ '^USR-\\d+$'`)).rows[0].n ?? 0;
        const id = `USR-${String(last + 1).padStart(3, '0')}`;
        await q.query(`INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, must_change_password, password_expires_at, portal, location_id, supplier_id, carrier_id)
          VALUES ($1, $2, $3, $4, 'ROLE-GP2', $5, TRUE, now() + interval '24 hours', $6, $7, $8, $9)`,
        [id, name, email, hash, ORG_OF[a.portal], a.portal, a.scope.location_id, a.scope.supplier_id, a.scope.carrier_id]);
        for (const r of a.roles) await q.query('INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, $2, $3)', [id, r, req.gp2!.id]);
        const row = (await q.query<AccountRow>(`${ACCOUNT_SELECT} WHERE u.user_id = $1`, [id])).rows[0];
        await record(q, req, id, 'create', null, { name, email, ...access(row) });
        return row;
      });
      res.status(201).json({ user: accountDto(created), temporaryPassword });
    } catch (err) { await denied(req, null, err); throw err; }
  }));

  router.patch('/ops/admin/users/:id', roles('Admin'), wrap(async (req, res) => {
    const id = String(req.params.id); const b = body(req);
    try {
      if (!ID.test(id)) fail(404, 'NOT_FOUND', 'Not found');
      // SEC-1: never on one's own account; the database refuses it as well (009, 017).
      if (id === req.gp2!.id) fail(403, 'SELF_CHANGE_FORBIDDEN', 'An administrator cannot change their own roles, scope or status');
      if (typeof b.version !== 'number' || !Number.isSafeInteger(b.version)) fail(400, 'VALIDATION_FAILED', 'version (the account version you are changing) is required', { field: 'version' });
      if (b.active !== undefined && typeof b.active !== 'boolean') fail(400, 'VALIDATION_FAILED', 'active must be true or false', { field: 'active' });
      if (b.roles === undefined && b.active === undefined) fail(400, 'VALIDATION_FAILED', 'Nothing to change: give roles (with the scope) or active');
      const updated = await change(req, async q => {
        const before = (await q.query<AccountRow>(`${ACCOUNT_SELECT} WHERE u.user_id = $1 FOR UPDATE OF u`, [id])).rows[0];
        if (!before) fail(404, 'NOT_FOUND', 'Not found');
        if (before.session_version !== b.version) fail(409, 'STALE_VERSION', 'The account changed since you opened it; reload and try again', { version: before.session_version });
        const wasAdmin = (before.roles ?? []).includes('Admin') && before.active;
        if (b.roles !== undefined) {
          const a = await requestedAccess(q, b);
          if (wasAdmin && !a.roles.includes('Admin')) await keepAnAdmin(q, id);
          await q.query('UPDATE users SET portal = $2, location_id = $3, supplier_id = $4, carrier_id = $5 WHERE user_id = $1', [id, a.portal, a.scope.location_id, a.scope.supplier_id, a.scope.carrier_id]);
          await q.query('DELETE FROM user_roles WHERE user_id = $1 AND NOT (role = ANY($2::text[]))', [id, a.roles]);
          for (const r of a.roles) await q.query('INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, $2, $3) ON CONFLICT (user_id, role) DO NOTHING', [id, r, req.gp2!.id]);
        }
        if (b.active === false && wasAdmin) await keepAnAdmin(q, id);
        if (b.active !== undefined) await q.query('UPDATE users SET active = $2 WHERE user_id = $1', [id, b.active]);
        // Even an unchanged save ends the account's sessions, so the result is never ambiguous.
        await q.query('UPDATE users SET session_version = session_version + 1 WHERE user_id = $1', [id]);
        const after = (await q.query<AccountRow>(`${ACCOUNT_SELECT} WHERE u.user_id = $1`, [id])).rows[0];
        await record(q, req, id, 'update', access(before), access(after));
        return after;
      });
      res.json({ user: accountDto(updated) });
    } catch (err) { await denied(req, id, err); throw err; }
  }));

  router.post('/ops/admin/users/:id/reset-password', roles('Admin'), wrap(async (req, res) => {
    const id = String(req.params.id);
    try {
      if (!ID.test(id)) fail(404, 'NOT_FOUND', 'Not found');
      if (id === req.gp2!.id) fail(403, 'SELF_CHANGE_FORBIDDEN', 'Change your own password from your account, not here');
      const temporaryPassword = temporary();
      const hash = await hashPassword(temporaryPassword);
      const updated = await change(req, async q => {
        const before = (await q.query<AccountRow>(`${ACCOUNT_SELECT} WHERE u.user_id = $1 FOR UPDATE OF u`, [id])).rows[0];
        if (!before) fail(404, 'NOT_FOUND', 'Not found');
        await q.query(`UPDATE users SET password_hash = $2, must_change_password = TRUE, password_expires_at = now() + interval '24 hours', session_version = session_version + 1 WHERE user_id = $1`, [id, hash]);
        const after = (await q.query<AccountRow>(`${ACCOUNT_SELECT} WHERE u.user_id = $1`, [id])).rows[0];
        await record(q, req, id, 'reset_password', null, { mustChangePassword: true });
        return after;
      });
      res.json({ user: accountDto(updated), temporaryPassword });
    } catch (err) { await denied(req, id, err); throw err; }
  }));

  // ---- Auditor (AU-01, AU-04; FR-AU-01) -----------------------------------------------------------------------
  const limit = (req: Req) => { const n = Number(req.query.limit ?? 200); return Number.isSafeInteger(n) && n >= 1 && n <= 1000 ? n : 200; };
  const optId = (req: Req, key: string) => { const v = req.query[key]; if (v === undefined || v === '') return null; if (typeof v !== 'string' || !ID.test(v)) fail(400, 'INVALID_FILTER', `${key} is not valid`); return v as string; };

  router.get('/ops/audit/permission-changes', roles('Auditor'), wrap(async (req, res) => {
    const target = optId(req, 'userId');
    const rows = (await db.query<{ change_id: number; at: string; actor_id: string; actor_name: string | null; target_id: string; target_name: string | null; action: string; before: unknown; after: unknown; request_id: string | null }>(
      `SELECT c.change_id, c.at, c.actor_id, a.name AS actor_name, c.target_id, t.name AS target_name, c.action, c.before, c.after, c.request_id
         FROM permission_changes c LEFT JOIN users a ON a.user_id = c.actor_id LEFT JOIN users t ON t.user_id = c.target_id
        WHERE ($1::text IS NULL OR c.target_id = $1) ORDER BY c.change_id DESC LIMIT $2`, [target, limit(req)])).rows;
    res.json({ items: rows.map(r => ({ id: r.change_id, at: new Date(r.at).toISOString(), actorId: r.actor_id, actorName: r.actor_name, targetId: r.target_id, targetName: r.target_name, action: r.action, before: r.before, after: r.after, requestId: r.request_id })) });
  }));

  router.get('/ops/audit/log', roles('Auditor'), wrap(async (req, res) => {
    const action = req.query.action;
    if (action !== undefined && (typeof action !== 'string' || !/^[a-z0-9_.]{1,80}$/.test(action))) fail(400, 'INVALID_FILTER', 'action is not valid');
    const user = optId(req, 'userId');
    const rows = (await db.query<{ audit_id: number; at: string; user_id: string | null; action: string; target: string | null; outcome: string; detail: Record<string, unknown> }>(
      `SELECT audit_id, at, user_id, action, target, outcome, detail FROM audit_log
        WHERE ($1::text IS NULL OR action LIKE $1 || '%') AND ($2::text IS NULL OR user_id = $2) ORDER BY audit_id DESC LIMIT $3`, [action ?? null, user, limit(req)])).rows;
    res.json({ items: rows.map(r => ({ id: r.audit_id, at: new Date(r.at).toISOString(), userId: r.user_id, action: r.action, target: r.target, outcome: r.outcome, detail: r.detail })) });
  }));

  router.get('/ops/audit/ledger-records', roles('Auditor', 'Management'), wrap(async (req, res) => {
    const outcome = req.query.outcome;
    if (outcome !== undefined && !['committed', 'rejected'].includes(String(outcome))) fail(400, 'INVALID_FILTER', 'outcome must be committed or rejected');
    const kind = optId(req, 'kind'); const refId = optId(req, 'refId');
    const rows = (await db.query<{ operation_id: string; user_id: string; name: string | null; portal: string; kind: string; ref_type: string; ref_id: string; state: string; rule: string | null; created_at: string; resolved_at: string | null }>(
      `SELECT o.operation_id, o.user_id, u.name, o.portal, o.kind, o.ref_type, o.ref_id, o.state, o.rule, o.created_at, o.resolved_at FROM operations o LEFT JOIN users u ON u.user_id = o.user_id
        WHERE o.state = ANY($1::text[]) AND ($2::text IS NULL OR o.kind = $2) AND ($3::text IS NULL OR o.ref_id = $3) ORDER BY o.created_at DESC LIMIT $4`,
    [outcome ? [String(outcome)] : ['committed', 'rejected'], kind, refId, limit(req)])).rows;
    res.json({ items: rows.map(r => ({ operationId: r.operation_id, actorId: r.user_id, actorName: r.name, portal: r.portal, kind: r.kind, refType: r.ref_type, refId: r.ref_id, outcome: r.state, rule: r.rule,
      createdAt: new Date(r.created_at).toISOString(), resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null })) });
  }));

  /** AU-03: what the integrity checks found (on-chain hash differs from the stored content, or content missing). Read only. */
  router.get('/ops/audit/integrity-findings', roles('Auditor', 'Management'), wrap(async (req, res) => {
    const status = req.query.status;
    if (status !== undefined && !['Open', 'all'].includes(String(status))) fail(400, 'INVALID_FILTER', 'status must be Open or all');
    const refId = optId(req, 'refId');
    const rows = (await db.query<{ finding_id: string; ref_type: string; ref_id: string; field: string; kind: string; onchain_hash: string | null; offchain_hash: string | null; detected_at: string; detected_by: string; status: string; note: string | null }>(
      `SELECT finding_id::text, ref_type, ref_id, field, kind, onchain_hash, offchain_hash, detected_at, detected_by, status, note FROM integrity_findings
        WHERE ($1::boolean OR status = 'Open') AND ($2::text IS NULL OR ref_id = $2) ORDER BY detected_at DESC LIMIT $3`,
    [status === 'all', refId, limit(req)])).rows;
    res.json({ items: rows.map(r => ({ findingId: r.finding_id, refType: r.ref_type, refId: r.ref_id, field: r.field, kind: r.kind, onchainHash: r.onchain_hash, offchainHash: r.offchain_hash,
      detectedAt: new Date(r.detected_at).toISOString(), detectedBy: r.detected_by, status: r.status, note: r.note })) });
  }));
}

