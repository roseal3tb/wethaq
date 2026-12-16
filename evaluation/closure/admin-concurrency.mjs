// Closure patch evidence (FR-SC-03, FR-AU-01) on real PostgreSQL through the running API, not PGlite.
// Run against a scratch copy of the sandbox database, never the evaluation database: case C deactivates the seeded
// administrator. Usage:
//   API=http://127.0.0.1:4100/api PASS=<demo password> PSQL="docker exec p00a-pg psql -U wethaq -d closure_conc -Atc" node evaluation/closure/admin-concurrency.mjs
// A. 20 concurrent changes of one account with the same version: exactly one applies, 19 are 409 STALE_VERSION,
//    one history row per applied change, the account holds exactly one role.
// B. 20 concurrent creations with the same email: one 201, 19 x 409, one account, one history row.
// C. two administrators deactivate each other at the same moment: one change applies, the other is refused
//    (409 LAST_ADMIN, or 401 because the first change ended its session); one active administrator remains.
// D. escalation: non-Admin 403 on every admin route; an Admin on their own account 403; self-change by SQL refused;
//    permission_changes cannot be updated or deleted; old tokens 401 after a role change.
import { execFileSync } from 'node:child_process';

const API = process.env.API ?? 'http://127.0.0.1:4100/api';
const PASS = process.env.PASS ?? 'demo';
const PSQL = (process.env.PSQL ?? 'docker exec p00a-pg psql -U wethaq -d closure_conc -Atc').split(' ');
const sql = q => { try { return execFileSync(PSQL[0], [...PSQL.slice(1), q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (e) { return `ERROR ${String(e.stderr || e.message).trim()}`; } };
let pass = 0; let fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` -- ${detail}` : ''}`); };
async function http(method, path, token, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json; try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
  return { status: r.status, body: json };
}
const login = async (email, password, portal = 'ops') => (await http('POST', '/v1/auth/login', null, { email, password, portal }));
async function activate(created, password = 'Closure-pass-1') {
  const email = created.user.email;
  const first = await http('POST', '/auth/login', null, { email, password: created.temporaryPassword });
  const ch = await http('POST', '/auth/password', first.body.token, { currentPassword: created.temporaryPassword, newPassword: password });
  if (ch.status !== 200) throw new Error(`password change ${email}: ${ch.status}`);
  return password;
}
const tag = Date.now().toString(36);

console.log(`# admin-concurrency ${new Date().toISOString()} API=${API}`);
const admin = (await login('admin@wethaq.demo', PASS)).body.token;
if (!admin) throw new Error('admin sign-in failed');
const versionOf = id => Number(sql(`SELECT session_version FROM users WHERE user_id = '${id}'`));
const historyOf = id => Number(sql(`SELECT count(*) FROM permission_changes WHERE target_id = '${id}'`));

// ---- A --------------------------------------------------------------------------------------------------------
{
  const c = await http('POST', '/v1/ops/admin/users', admin, { name: 'Conc A', email: `conc-a-${tag}@wethaq.demo`, roles: ['Warehouse'] });
  check('A setup: account created', c.status === 201, String(c.status));
  const id = c.body.user.id; const v = versionOf(id);
  const choices = [['Procurement'], ['Management'], ['Auditor'], ['Warehouse']];
  const t0 = Date.now();
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => http('PATCH', `/v1/ops/admin/users/${id}`, admin, { roles: choices[i % 4], version: v })));
  const ms = Date.now() - t0;
  const ok = rs.filter(r => r.status === 200).length; const stale = rs.filter(r => r.status === 409 && r.body?.error?.code === 'STALE_VERSION').length;
  check('A one of 20 same-version changes applies, 19 are STALE_VERSION', ok === 1 && stale === 19, `200=${ok} 409=${stale} other=${rs.filter(r => ![200, 409].includes(r.status)).map(r => r.status)} in ${ms} ms`);
  check('A history rows = create + 1 update', historyOf(id) === 2, String(historyOf(id)));
  const roles = sql(`SELECT string_agg(role, '+') FROM user_roles WHERE user_id = '${id}'`);
  const applied = rs.find(r => r.status === 200).body.user.roles.join('+');
  check('A the account holds exactly the applied role', roles === applied, `${roles} vs ${applied}`);
}

// ---- B --------------------------------------------------------------------------------------------------------
{
  const email = `conc-b-${tag}@wethaq.demo`;
  const rs = await Promise.all(Array.from({ length: 20 }, () => http('POST', '/v1/ops/admin/users', admin, { name: 'Conc B', email, roles: ['Auditor'] })));
  const created = rs.filter(r => r.status === 201).length; const dup = rs.filter(r => r.status === 409).length;
  check('B one of 20 same-email creations succeeds, 19 are 409', created === 1 && dup === 19, `201=${created} 409=${dup} other=${rs.filter(r => ![201, 409].includes(r.status)).map(r => `${r.status}:${r.body?.error?.code}`)}`);
  check('B one account and one history row', sql(`SELECT count(*) FROM users WHERE email = '${email}'`) === '1' && sql(`SELECT count(*) FROM permission_changes c JOIN users u ON u.user_id = c.target_id WHERE u.email = '${email}'`) === '1');
}

// ---- D (before C, while USR-004 is active) ----------------------------------------------------------------------
{
  const w = await http('POST', '/v1/ops/admin/users', admin, { name: 'Conc D', email: `conc-d-${tag}@wethaq.demo`, roles: ['Management'] });
  const pw = await activate(w.body);
  const mgt = (await login(w.body.user.email, pw)).body.token;
  const routes = [['GET', '/v1/ops/admin/users'], ['GET', '/v1/ops/admin/scopes'], ['POST', '/v1/ops/admin/users', { name: 'x', email: `x-${tag}@wethaq.demo`, roles: ['Admin'] }],
    ['PATCH', `/v1/ops/admin/users/${w.body.user.id}`, { roles: ['Admin'], version: versionOf(w.body.user.id) }], ['POST', '/v1/ops/admin/users/USR-004/reset-password', {}],
    ['GET', '/v1/ops/audit/permission-changes'], ['GET', '/v1/ops/audit/log']];
  const st = []; for (const [m, p, b] of routes) st.push((await http(m, p, mgt, b)).status);
  check('D Management gets 403 on every admin route and on the Auditor-only routes', st.every(s => s === 403), st.join(','));
  const self = await http('PATCH', '/v1/ops/admin/users/USR-004', admin, { roles: ['Admin'], version: versionOf('USR-004') });
  check('D an Admin on their own account is 403 SELF_CHANGE_FORBIDDEN', self.status === 403 && self.body.error.code === 'SELF_CHANGE_FORBIDDEN');
  const dbSelf = sql("BEGIN; SELECT set_config('wq.actor_id', 'USR-004', true); INSERT INTO user_roles (user_id, role) VALUES ('USR-004', 'Auditor'); COMMIT;");
  check('D self-change by SQL is refused by the database', dbSelf.includes('ROLE_SELF_CHANGE'), dbSelf.slice(0, 120));
  const combo = sql("BEGIN; INSERT INTO user_roles (user_id, role) VALUES ('USR-010', 'Warehouse'); COMMIT;");
  check('D a forbidden combination by SQL is refused at commit', combo.includes('ROLE_COMBINATION_NOT_ALLOWED'), combo.slice(0, 120));
  const upd = sql('UPDATE permission_changes SET actor_id = actor_id'); const del = sql('DELETE FROM permission_changes');
  check('D permission_changes is append-only', upd.includes('append-only') && del.includes('append-only'));
  const before = await http('GET', '/v1/ops/requests', mgt);
  const ch = await http('PATCH', `/v1/ops/admin/users/${w.body.user.id}`, admin, { roles: ['Procurement'], version: versionOf(w.body.user.id) });
  const after = await http('GET', '/v1/ops/requests', mgt);
  check('D after a role change the old token is 401 TOKEN_REVOKED', before.status === 200 && ch.status === 200 && after.status === 401 && after.body.error.code === 'TOKEN_REVOKED', `${before.status} ${ch.status} ${after.status}`);
  const leak = sql("SELECT count(*) FROM permission_changes WHERE before::text ~ '\\$2[aby]\\$' OR after::text ~ '\\$2[aby]\\$' OR after::text ILIKE '%password_hash%'");
  check('D no password hash in the history', leak === '0', leak);
}

// ---- C --------------------------------------------------------------------------------------------------------
{
  const others = Number(sql("SELECT count(*) FROM users u JOIN user_roles r ON r.user_id = u.user_id AND r.role = 'Admin' WHERE u.active AND u.user_id <> 'USR-004'"));
  check('C setup: USR-004 is the only active administrator', others === 0, String(others));
  const a2 = await http('POST', '/v1/ops/admin/users', admin, { name: 'Conc Admin Two', email: `conc-admin2-${tag}@wethaq.demo`, roles: ['Admin'] });
  const pw = await activate(a2.body);
  const t2 = (await login(a2.body.user.email, pw)).body.token;
  const t1 = (await login('admin@wethaq.demo', PASS)).body.token;
  const [x, y] = await Promise.all([
    http('PATCH', `/v1/ops/admin/users/${a2.body.user.id}`, t1, { active: false, version: versionOf(a2.body.user.id) }),
    http('PATCH', '/v1/ops/admin/users/USR-004', t2, { active: false, version: versionOf('USR-004') })
  ]);
  const s = [x, y].map(r => `${r.status}${r.body?.error?.code ? `:${r.body.error.code}` : ''}`);
  const applied = [x, y].filter(r => r.status === 200).length;
  const refused = [x, y].filter(r => (r.status === 409 && r.body.error.code === 'LAST_ADMIN') || r.status === 401).length;
  check('C mutual deactivation: one applied, one refused', applied === 1 && refused === 1, s.join(' '));
  const left = Number(sql("SELECT count(*) FROM users u JOIN user_roles r ON r.user_id = u.user_id AND r.role = 'Admin' WHERE u.active"));
  check('C exactly one active administrator remains', left === 1, String(left));
}

console.log(`# ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
