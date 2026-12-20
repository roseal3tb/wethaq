/**
 * GP1/GP2 access isolation for the GP2 demonstration accounts (FINDINGS F-01).
 *
 * Earlier versions of evaluation/gf/gf-demo.sql and evaluation/demo/gp2-demo-reference.sql copied
 * management@wethaq.demo's GP1 role (Approver) to the GP2-only demo accounts, so those accounts could sign in to
 * the GP1 dashboard and approve or reject GP1 supply requests. Both files now insert the GP1 role 'GP2 Portal'
 * (ROLE-GP2, migration 017), but they use ON CONFLICT DO NOTHING, so an existing database keeps the old role.
 *
 * This corrects only the accounts those two files create, identified by user id AND email, and only when the
 * account has no GP1-legacy GP2 role (user_roles.granted_by = 'gp1-legacy', which marks a real GP1 account that
 * also uses GP2). It sets role_id to ROLE-GP2 (users_legacy_role_sync maps 'GP2 Portal' to nothing, so the GP2
 * roles stay), raises session_version (every GP1 and GP2 token of the account stops working), and writes one
 * permission_changes row and one audit_log row per account. Everything runs in one transaction; a dry run
 * reports the same plan and rolls back. Running it again changes nothing.
 */
import type { Db, Queryable } from '../db.js';

export const GP2_DEMO_ACCOUNTS: ReadonlyArray<{ id: string; email: string; source: string }> = [
  { id: 'USR-UNITA', email: 'unita@wethaq.demo', source: 'evaluation/gf/gf-demo.sql' },
  { id: 'USR-AUD-1', email: 'auditor1@wethaq.demo', source: 'evaluation/gf/gf-demo.sql' },
  { id: 'USR-MGT-2', email: 'management2@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' },
  { id: 'USR-PROC-1', email: 'procurement@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' },
  { id: 'USR-SUP-1', email: 'supplier1@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' },
  { id: 'USR-SUP-2', email: 'supplier2@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' },
  { id: 'USR-RCV-DS', email: 'receiver.ds@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' },
  { id: 'USR-RCV-DC', email: 'receiver.dc@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' },
  { id: 'USR-CAR-1', email: 'carrier1@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' },
  { id: 'USR-CAR-2', email: 'carrier2@wethaq.demo', source: 'evaluation/demo/gp2-demo-reference.sql' }
];
export const ACTOR = 'system:gp2-demo-isolation';
const TARGET_ROLE_ID = 'ROLE-GP2';

export interface AccountState {
  email: string; roleId: string; gp2Roles: string[]; portal: string | null; sessionVersion: number; active: boolean;
  locationId: string | null; supplierId: string | null; carrierId: string | null;
}
export type Decision = 'change' | 'already-isolated' | 'absent' | 'email-mismatch' | 'gp1-legacy-account';
export interface AccountPlan {
  id: string; email: string; decision: Decision;
  before?: AccountState & { gp1Role: string | null };
  /** The state the remediation left; a rollback restores the account only if it still finds exactly this. */
  after?: AccountState & { gp1Role: string };
}
export interface IsolationReport { mode: 'dry-run' | 'apply'; changed: number; plans: AccountPlan[]; verification: { id: string; ok: boolean; detail: string }[] }

class DryRun extends Error {}

async function state(q: Queryable, id: string): Promise<AccountState> {
  const u = (await q.query<{ email: string; role_id: string; portal: string | null; session_version: number; active: boolean; location_id: string | null; supplier_id: string | null; carrier_id: string | null }>(
    'SELECT email, role_id, portal, session_version, active, location_id, supplier_id, carrier_id FROM users WHERE user_id = $1', [id])).rows[0];
  const roles = (await q.query<{ role: string }>('SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role', [id])).rows.map(r => r.role);
  return { email: u.email, roleId: u.role_id, gp2Roles: roles, portal: u.portal, sessionVersion: u.session_version, active: u.active,
    locationId: u.location_id, supplierId: u.supplier_id, carrierId: u.carrier_id };
}

async function plan(q: Queryable): Promise<AccountPlan[]> {
  const out: AccountPlan[] = [];
  for (const a of GP2_DEMO_ACCOUNTS) {
    const u = (await q.query<{ email: string; role_id: string; role: string | null }>(
      `SELECT u.email, u.role_id, r.name AS role FROM users u LEFT JOIN roles r ON r.role_id = u.role_id WHERE u.user_id = $1 FOR UPDATE OF u`, [a.id])).rows[0];
    if (!u) { out.push({ id: a.id, email: a.email, decision: 'absent' }); continue; }
    const roles = (await q.query<{ role: string; granted_by: string | null }>('SELECT role, granted_by FROM user_roles WHERE user_id = $1 ORDER BY role', [a.id])).rows;
    const before = { ...(await state(q, a.id)), gp1Role: u.role };
    let decision: Decision;
    if (u.email.toLowerCase() !== a.email) decision = 'email-mismatch';
    else if (roles.some(r => r.granted_by === 'gp1-legacy')) decision = 'gp1-legacy-account';
    else if (u.role_id === TARGET_ROLE_ID) decision = 'already-isolated';
    else decision = 'change';
    out.push({ id: a.id, email: a.email, decision, before });
  }
  return out;
}

/** The account must have the GP2 role, its GP2 roles unchanged, and no GP1 permission. */
async function verify(q: Queryable, plans: AccountPlan[]) {
  const result: IsolationReport['verification'] = [];
  for (const p of plans.filter(x => x.decision === 'change' || x.decision === 'already-isolated')) {
    const u = (await q.query<{ role: string; session_version: number }>('SELECT r.name AS role, u.session_version FROM users u JOIN roles r ON r.role_id = u.role_id WHERE u.user_id = $1', [p.id])).rows[0];
    const roles = (await q.query<{ role: string }>('SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role', [p.id])).rows.map(r => r.role);
    const rolesKept = JSON.stringify(roles) === JSON.stringify(p.before!.gp2Roles);
    const versionOk = p.decision === 'change' ? u.session_version === p.before!.sessionVersion + 1 : u.session_version === p.before!.sessionVersion;
    const ok = u.role === 'GP2 Portal' && rolesKept && versionOk;
    result.push({ id: p.id, ok, detail: `gp1Role=${u.role} gp2Roles=${roles.join('+')} sessionVersion=${p.before!.sessionVersion}->${u.session_version}` });
  }
  return result;
}

export async function isolateGp2DemoAccounts(db: Db, { apply }: { apply: boolean }): Promise<IsolationReport> {
  let report: IsolationReport | undefined;
  try {
    await db.transaction(async q => {
      const ref = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM roles WHERE role_id = $1 AND name = 'GP2 Portal'", [TARGET_ROLE_ID])).rows[0].n;
      if (ref !== 1) throw new Error(`role ${TARGET_ROLE_ID} ('GP2 Portal', migration 017) is missing: run npm run migrate first`);
      const plans = await plan(q);
      for (const p of plans.filter(x => x.decision === 'change')) {
        await q.query('UPDATE users SET role_id = $2, session_version = session_version + 1 WHERE user_id = $1', [p.id, TARGET_ROLE_ID]);
        p.after = { ...(await state(q, p.id)), gp1Role: 'GP2 Portal' };
        const v = p.after.sessionVersion;
        await q.query(`INSERT INTO permission_changes (actor_id, target_id, action, before, after) VALUES ($1, $2, 'update', $3, $4)`,
          [ACTOR, p.id, JSON.stringify({ gp1Role: p.before!.gp1Role }), JSON.stringify({ gp1Role: null, reason: 'GP1/GP2 access isolation (F-01)' })]);
        await q.query(`INSERT INTO audit_log (user_id, action, target, outcome, detail) VALUES (NULL, 'gp2.demo.isolate', $1, 'ok', $2)`,
          [p.id, JSON.stringify({ actor: ACTOR, before: p.before!.roleId, after: TARGET_ROLE_ID, sessionVersion: v })]);
      }
      const verification = await verify(q, plans);
      report = { mode: apply ? 'apply' : 'dry-run', changed: plans.filter(x => x.decision === 'change').length, plans, verification };
      if (verification.some(v => !v.ok)) throw new Error(`verification failed, nothing was changed: ${JSON.stringify(verification.filter(v => !v.ok))}`);
      if (!apply) throw new DryRun();
    });
  } catch (err) { if (!(err instanceof DryRun)) throw err; }
  return report!;
}

/**
 * SQL that puts back the GP1 roles this run removed (it re-opens F-01; the team's decision only). One transaction
 * and one PL/pgSQL block, so it is all or nothing:
 *  1. Every account is locked and compared with the exact state this run left (email, GP1 role, portal, GP2 roles,
 *     session_version, active, scope). If any account differs (an Admin change, a password change, a new role, a
 *     deactivation, another run), it raises ROLLBACK_ABORTED and nothing is restored, not even the other accounts.
 *  2. Each account gets its previous GP1 role. Setting role_id fires users_legacy_role_sync (009), which replaces the
 *     GP2 roles with a 'gp1-legacy' one and may move the portal, so the block restores both.
 *  3. session_version only goes up (+1 here; the portal step may add more): no token ended by the remediation and no
 *     token issued after it works again. One permission_changes row per account records the rollback.
 *  4. The result is checked again; a mismatch raises ROLLBACK_VERIFY_FAILED and undoes everything.
 * Run with: psql -v ON_ERROR_STOP=1 -f <file>
 */
export const ROLLBACK_ACTOR = 'system:gp2-demo-isolation-rollback';
export function rollbackSql(report: IsolationReport): string {
  const changed = report.plans.filter(p => p.decision === 'change' && p.before && p.after);
  if (!changed.length) return '-- nothing to roll back';
  const q = (v: string | null) => (v === null ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
  const rolesOf = (id: string) => `(SELECT coalesce(string_agg(role, '+' ORDER BY role), '') FROM user_roles WHERE user_id = ${q(id)})`;
  const check = changed.map(p => {
    const a = p.after!;
    return `  SELECT * INTO u FROM users WHERE user_id = ${q(p.id)} FOR UPDATE;
  IF NOT FOUND OR u.email IS DISTINCT FROM ${q(a.email)} OR u.role_id IS DISTINCT FROM ${q(a.roleId)} OR u.portal IS DISTINCT FROM ${q(a.portal)}
     OR u.session_version IS DISTINCT FROM ${a.sessionVersion} OR u.active IS DISTINCT FROM ${a.active}
     OR u.location_id IS DISTINCT FROM ${q(a.locationId)} OR u.supplier_id IS DISTINCT FROM ${q(a.supplierId)} OR u.carrier_id IS DISTINCT FROM ${q(a.carrierId)}
     OR ${rolesOf(p.id)} IS DISTINCT FROM ${q(a.gp2Roles.join('+'))} THEN
    RAISE EXCEPTION 'ROLLBACK_ABORTED: account % changed after the remediation; nothing was restored', ${q(p.id)};
  END IF;`;
  });
  const restore = changed.map(p => {
    const b = p.before!;
    return [
      `  UPDATE users SET role_id = ${q(b.roleId)} WHERE user_id = ${q(p.id)};`,
      `  DELETE FROM user_roles WHERE user_id = ${q(p.id)};`,
      `  UPDATE users SET portal = ${q(b.portal)} WHERE user_id = ${q(p.id)} AND portal IS DISTINCT FROM ${q(b.portal)};`,
      ...b.gp2Roles.map(r => `  INSERT INTO user_roles (user_id, role) VALUES (${q(p.id)}, ${q(r)});`),
      `  UPDATE users SET session_version = session_version + 1 WHERE user_id = ${q(p.id)};`,
      `  INSERT INTO permission_changes (actor_id, target_id, action, before, after) VALUES (${q(ROLLBACK_ACTOR)}, ${q(p.id)}, 'update', '{"gp1Role":null}', ${q(JSON.stringify({ gp1Role: b.gp1Role, reason: 'rollback of the GP1/GP2 access isolation (re-opens F-01)' }))});`
    ].join('\n');
  });
  const verify = changed.map(p => {
    const b = p.before!;
    return `  SELECT * INTO u FROM users WHERE user_id = ${q(p.id)};
  IF u.role_id IS DISTINCT FROM ${q(b.roleId)} OR u.portal IS DISTINCT FROM ${q(b.portal)} OR u.session_version <= ${p.after!.sessionVersion}
     OR ${rolesOf(p.id)} IS DISTINCT FROM ${q(b.gp2Roles.join('+'))} THEN
    RAISE EXCEPTION 'ROLLBACK_VERIFY_FAILED: account % is not in its previous state; nothing was restored', ${q(p.id)};
  END IF;`;
  });
  return [
    "-- Rollback of the GP1/GP2 access isolation. Re-opens finding F-01 for these accounts: run only with the team's decision,",
    '-- after a coordinated PostgreSQL + Fabric backup, with: psql -v ON_ERROR_STOP=1 -f <this file>',
    `-- Generated for ${changed.length} account(s): ${changed.map(p => p.id).join(', ')}`,
    'BEGIN;',
    'DO $wq_rollback$',
    'DECLARE u users%ROWTYPE;',
    'BEGIN',
    '  -- 1. every account must still be exactly as the remediation left it', ...check,
    '  -- 2. restore', ...restore,
    '  -- 3. verify', ...verify,
    'END',
    '$wq_rollback$;',
    'COMMIT;'].join('\n');
}
