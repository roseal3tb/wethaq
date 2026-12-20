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

export type Decision = 'change' | 'already-isolated' | 'absent' | 'email-mismatch' | 'gp1-legacy-account';
export interface AccountPlan {
  id: string; email: string; decision: Decision;
  before?: { roleId: string; gp1Role: string | null; gp2Roles: string[]; portal: string | null; sessionVersion: number; active: boolean };
  after?: { roleId: string; gp1Role: string; sessionVersion: number };
}
export interface IsolationReport { mode: 'dry-run' | 'apply'; changed: number; plans: AccountPlan[]; verification: { id: string; ok: boolean; detail: string }[] }

class DryRun extends Error {}

async function plan(q: Queryable): Promise<AccountPlan[]> {
  const out: AccountPlan[] = [];
  for (const a of GP2_DEMO_ACCOUNTS) {
    const u = (await q.query<{ email: string; role_id: string; role: string | null; portal: string | null; session_version: number; active: boolean }>(
      `SELECT u.email, u.role_id, r.name AS role, u.portal, u.session_version, u.active FROM users u LEFT JOIN roles r ON r.role_id = u.role_id
        WHERE u.user_id = $1 FOR UPDATE OF u`, [a.id])).rows[0];
    if (!u) { out.push({ id: a.id, email: a.email, decision: 'absent' }); continue; }
    const roles = (await q.query<{ role: string; granted_by: string | null }>('SELECT role, granted_by FROM user_roles WHERE user_id = $1 ORDER BY role', [a.id])).rows;
    const before = { roleId: u.role_id, gp1Role: u.role, gp2Roles: roles.map(r => r.role), portal: u.portal, sessionVersion: u.session_version, active: u.active };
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
        const v = (await q.query<{ v: number }>('SELECT session_version AS v FROM users WHERE user_id = $1', [p.id])).rows[0].v;
        p.after = { roleId: TARGET_ROLE_ID, gp1Role: 'GP2 Portal', sessionVersion: v };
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
 * SQL that puts back the GP1 roles this run removed. Setting role_id fires users_legacy_role_sync (009), which
 * replaces the GP2 roles with a 'gp1-legacy' one and may move the portal, so the SQL restores both afterwards.
 * It does not lower session_version: tokens ended by the run stay ended.
 */
export function rollbackSql(report: IsolationReport): string {
  const changed = report.plans.filter(p => p.decision === 'change');
  if (!changed.length) return '-- nothing to roll back';
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  return ["-- Re-opens finding F-01 for these accounts. Run only with the team's decision.", 'BEGIN;',
    ...changed.flatMap(p => [
      `UPDATE users SET role_id = ${q(p.before!.roleId)} WHERE user_id = ${q(p.id)} AND role_id = 'ROLE-GP2';`,
      `DELETE FROM user_roles WHERE user_id = ${q(p.id)};`,
      `UPDATE users SET portal = ${p.before!.portal === null ? 'NULL' : q(p.before!.portal)} WHERE user_id = ${q(p.id)};`,
      ...p.before!.gp2Roles.map(r => `INSERT INTO user_roles (user_id, role) VALUES (${q(p.id)}, ${q(r)});`)]),
    'COMMIT;'].join('\n');
}
