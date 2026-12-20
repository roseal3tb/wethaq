// Closure patch: GP2 account administration (FR-SC-03) and the Auditor's permission-change history (FR-AU-01).
// FDP-08 SEC-1 (no self-change, API and database), SEC-2 (compatibility matrix), SEC-6 (a change ends the sessions),
// SEC-7 (role checked on every route); privilege escalation, stale versions, the last administrator, atomic records.
// PGlite and the GP1 local ledger: no Fabric call is involved (accounts are off-chain, API Design §3.2).
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

let db: Db; let app: Express & { sync: { stop(): Promise<void> } };
const tok: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
const get = (who: string, path: string) => request(app).get(`/api/v1${path}`).set(as(who));
const post = (who: string, path: string, body: unknown) => request(app).post(`/api/v1${path}`).set(as(who)).send(body as object);
const patch = (who: string, path: string, body: unknown) => request(app).patch(`/api/v1${path}`).set(as(who)).send(body as object);
const login = (email: string, password: string, portal: string) => request(app).post('/api/v1/auth/login').send({ email, password, portal });
const version = async (id: string) => (await db.query<{ v: number }>('SELECT session_version AS v FROM users WHERE user_id = $1', [id])).rows[0].v;
const changes = async (id: string) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM permission_changes WHERE target_id = $1', [id])).rows[0].n;

/** Creates an account through the Admin API and gives it a chosen password (GP1 change-password route). */
async function account(email: string, roles: string[], scope: Record<string, string> = {}, password = 'chosen-pass-1') {
  const r = await post('admin', '/ops/admin/users', { name: email.split('@')[0], email, roles, ...scope });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const first = await request(app).post('/api/auth/login').send({ email, password: r.body.temporaryPassword });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  const changed = await request(app).post('/api/auth/password').set({ Authorization: `Bearer ${first.body.token}` }).send({ currentPassword: r.body.temporaryPassword, newPassword: password });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  return r.body.user as { id: string; version: number };
}

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: null, identities: new Map(), portals: PORTALS, ssePollMs: 20, loginLimit: 1000 } }) as typeof app;
  for (const [who, email, portal] of [['admin', 'admin@wethaq.demo', 'ops'], ['mgt', 'management@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit']]) {
    const res = await login(email, 'test-pass', portal);
    expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
    tok[who] = res.body.token;
  }
}, 60_000);
afterAll(async () => { await app?.sync.stop(); await db?.close(); });

describe('FR-SC-03 Admin manages GP2 accounts, roles and scope', () => {
  it('lists accounts with roles and scope, never a password hash', async () => {
    const r = await get('admin', '/ops/admin/users');
    expect(r.status).toBe(200);
    const admin = r.body.items.find((u: { email: string }) => u.email === 'admin@wethaq.demo');
    expect(admin).toMatchObject({ portal: 'ops', roles: ['Admin'], active: true, gp1Role: 'Admin' });
    expect(JSON.stringify(r.body)).not.toMatch(/password_hash|passwordHash|\$2[aby]\$/);
    const s = await get('admin', '/ops/admin/scopes');
    expect(s.status).toBe(200);
    expect(s.body.units.map((u: { id: string }) => u.id)).toEqual(expect.arrayContaining(['LOC-DC', 'LOC-DS']));
  });

  it('creates an account with a one-time temporary password, a GP2-only GP1 role and one record of the change', async () => {
    const r = await post('admin', '/ops/admin/users', { name: 'Proc Two', email: 'Proc2@Wethaq.demo', roles: ['Procurement'] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.user).toMatchObject({ email: 'proc2@wethaq.demo', portal: 'ops', roles: ['Procurement'], mustChangePassword: true, gp1Role: null });
    expect(r.body.temporaryPassword).toMatch(/^[A-Za-z0-9_-]{12}$/);
    const id = r.body.user.id;
    expect(await changes(id)).toBe(1);
    const log = (await db.query<{ detail: unknown }>("SELECT detail FROM audit_log WHERE action = 'gp2.admin.user.create' AND target = $1", [id])).rows;
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain(r.body.temporaryPassword);
    // The portal refuses the temporary password until it is changed.
    expect((await login('proc2@wethaq.demo', r.body.temporaryPassword, 'ops')).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('a GP2-only account changes its temporary password through GP1, then cannot sign in to GP1; it signs in to its portal', async () => {
    await account('wh9@wethaq.demo', ['Warehouse']);
    // F-01 isolation: once the temporary password is changed, the GP1 sign-in refuses the account (no token at all).
    const gp1 = await request(app).post('/api/auth/login').send({ email: 'wh9@wethaq.demo', password: 'chosen-pass-1' });
    expect(gp1.status).toBe(403);
    expect(gp1.body.code).toBe('GP2_ACCOUNT');
    expect(gp1.body.token).toBeUndefined();
    const p = await login('wh9@wethaq.demo', 'chosen-pass-1', 'ops');
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.user.roles).toEqual(['Warehouse']);
  });

  it('SEC-2: refuses combinations outside the matrix and roles without their scope', async () => {
    const tries: [unknown, number, string][] = [
      [{ roles: ['Management', 'Warehouse'] }, 422, 'ROLE_COMBINATION_NOT_ALLOWED'],
      [{ roles: ['Admin', 'Auditor'] }, 422, 'ROLE_COMBINATION_NOT_ALLOWED'],
      [{ roles: ['Requester', 'Supplier'], unitId: 'LOC-DS' }, 422, 'ROLE_PORTAL_MISMATCH'],
      [{ roles: ['Requester'] }, 422, 'ROLE_SCOPE_MISSING'],
      [{ roles: ['Receiver'], unitId: 'LOC-CW' }, 422, 'ROLE_SCOPE_MISSING'],
      [{ roles: ['Supplier'], supplierId: 'NOPE' }, 422, 'ROLE_SCOPE_MISSING'],
      [{ roles: ['Planner'] }, 400, 'VALIDATION_FAILED'],
      [{ roles: [] }, 400, 'VALIDATION_FAILED'],
      [{ roles: ['Requester', 'Requester'], unitId: 'LOC-DS' }, 400, 'VALIDATION_FAILED']
    ];
    let i = 0;
    for (const [b, status, code] of tries) {
      const r = await post('admin', '/ops/admin/users', { name: 'X', email: `bad${++i}@wethaq.demo`, ...(b as object) });
      expect([r.status, r.body.error?.code], JSON.stringify(b)).toEqual([status, code]);
    }
    expect((await db.query("SELECT 1 FROM users WHERE email LIKE 'bad%@wethaq.demo'")).rows).toHaveLength(0);
    const ok = await post('admin', '/ops/admin/users', { name: 'Unit Both', email: 'both@wethaq.demo', roles: ['Receiver', 'Requester'], unitId: 'LOC-DC' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.user).toMatchObject({ portal: 'unit', roles: ['Receiver', 'Requester'], scope: { unitId: 'LOC-DC' } });
    const dup = await post('admin', '/ops/admin/users', { name: 'Dup', email: 'BOTH@wethaq.demo', roles: ['Auditor'] });
    expect([dup.status, dup.body.error.code]).toEqual([409, 'ALREADY_EXISTS']);
  });

  it('SEC-2 in the database: a combination written by SQL is refused at commit', async () => {
    await expect(db.transaction(async q => { await q.query("INSERT INTO user_roles (user_id, role) VALUES ('USR-010', 'Warehouse')"); })).rejects.toThrow(/ROLE_COMBINATION_NOT_ALLOWED/);
  });
});

describe('SEC-1 and privilege escalation', () => {
  it('an Admin cannot change their own roles, scope or status (API)', async () => {
    const v = await version('USR-004');
    for (const b of [{ roles: ['Admin', 'Management'], version: v }, { roles: ['Management'], version: v }, { active: false, version: v }]) {
      const r = await patch('admin', '/ops/admin/users/USR-004', b);
      expect([r.status, r.body.error.code]).toEqual([403, 'SELF_CHANGE_FORBIDDEN']);
    }
    const reset = await post('admin', '/ops/admin/users/USR-004/reset-password', {});
    expect(reset.status).toBe(403);
    expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'gp2.admin.user.denied' AND target = 'USR-004'")).rows[0].n).toBe(4);
  });

  it('an account cannot change its own roles, scope or status in the database either', async () => {
    const self = (sql: string) => db.transaction(async q => { await q.query("SELECT set_config('wq.actor_id', 'USR-004', true)"); await q.query(sql); });
    await expect(self("INSERT INTO user_roles (user_id, role) VALUES ('USR-004', 'Auditor')")).rejects.toThrow(/ROLE_SELF_CHANGE/);
    await expect(self("UPDATE users SET active = false WHERE user_id = 'USR-004'")).rejects.toThrow(/ROLE_SELF_CHANGE/);
    await expect(self("UPDATE users SET portal = 'unit', location_id = 'LOC-DS' WHERE user_id = 'USR-004'")).rejects.toThrow(/ROLE_SELF_CHANGE/);
  });

  it('only Admin reaches the admin routes; extra fields in the body change nothing', async () => {
    for (const who of ['mgt', 'unit']) {
      const r = await post(who, '/ops/admin/users', { name: 'Evil', email: `evil-${who}@wethaq.demo`, roles: ['Admin'] });
      expect(r.status).toBe(403);
      expect((await get(who, '/ops/admin/users')).status).toBe(403);
    }
    const target = await account('extra@wethaq.demo', ['Auditor']);
    const v = await version(target.id);
    const r = await patch('admin', `/ops/admin/users/${target.id}`, { roles: ['Auditor'], version: v, session_version: 0, role_id: 'ROLE-ADMIN', password_hash: 'x', portal: 'unit', gp1Role: 'Admin' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const row = (await db.query<{ role_id: string; portal: string; password_hash: string }>('SELECT role_id, portal, password_hash FROM users WHERE user_id = $1', [target.id])).rows[0];
    expect(row).toMatchObject({ role_id: 'ROLE-GP2', portal: 'ops' });
    expect(row.password_hash).toMatch(/^\$2[aby]\$/);
    // The Auditor's token cannot reach the admin routes either.
    const aud = await login('extra@wethaq.demo', 'chosen-pass-1', 'ops');
    tok.extraAud = aud.body.token;
    expect((await get('extraAud', '/ops/admin/users')).status).toBe(403);
  });
});

describe('SEC-6: a change ends the sessions of the account', () => {
  it('roles, scope and status changes make the old token 401 TOKEN_REVOKED', async () => {
    const u = await account('rcv7@wethaq.demo', ['Receiver'], { unitId: 'LOC-DS' });
    const signIn = async () => { const r = await login('rcv7@wethaq.demo', 'chosen-pass-1', 'unit'); expect(r.status, JSON.stringify(r.body)).toBe(200); tok.rcv7 = r.body.token; return r.body.user; };
    await signIn();
    expect((await get('rcv7', '/unit/shipments')).status).toBe(200);
    // scope change
    let r = await patch('admin', `/ops/admin/users/${u.id}`, { roles: ['Receiver'], unitId: 'LOC-DC', version: await version(u.id) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await get('rcv7', '/unit/shipments')).body.error.code).toBe('TOKEN_REVOKED');
    expect((await signIn()).scope).toEqual({ unit: 'LOC-DC' });
    // role change
    r = await patch('admin', `/ops/admin/users/${u.id}`, { roles: ['Receiver', 'Requester'], unitId: 'LOC-DC', version: await version(u.id) });
    expect(r.status).toBe(200);
    expect((await get('rcv7', '/unit/shipments')).body.error.code).toBe('TOKEN_REVOKED');
    expect((await signIn()).roles).toEqual(['Receiver', 'Requester']);
    // deactivation
    r = await patch('admin', `/ops/admin/users/${u.id}`, { active: false, version: await version(u.id) });
    expect(r.status).toBe(200);
    expect((await get('rcv7', '/unit/shipments')).status).toBe(401);
    expect((await login('rcv7@wethaq.demo', 'chosen-pass-1', 'unit')).status).toBe(401);
    // reactivation and a reset password: the user must choose a new password again
    r = await patch('admin', `/ops/admin/users/${u.id}`, { active: true, version: await version(u.id) });
    expect(r.status).toBe(200);
    await signIn();
    const reset = await post('admin', `/ops/admin/users/${u.id}/reset-password`, {});
    expect(reset.status).toBe(200);
    expect((await get('rcv7', '/unit/shipments')).body.error.code).toBe('TOKEN_REVOKED');
    expect((await login('rcv7@wethaq.demo', 'chosen-pass-1', 'unit')).status).toBe(401);
    expect(await changes(u.id)).toBe(6);   // create + 4 updates + reset
  });

  it('a stale version is 409 and changes nothing', async () => {
    const u = await account('stale@wethaq.demo', ['Warehouse']);
    const v = await version(u.id);
    const [a, b] = await Promise.all([
      patch('admin', `/ops/admin/users/${u.id}`, { roles: ['Procurement'], version: v }),
      patch('admin', `/ops/admin/users/${u.id}`, { roles: ['Management'], version: v })
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : b).body.error.code).toBe('STALE_VERSION');
    expect(await changes(u.id)).toBe(2);
  });
});

describe('the last administrator', () => {
  it('two administrators removing each other at once: one change is applied, the other is 409 LAST_ADMIN', async () => {
    const a2 = await account('admin2@wethaq.demo', ['Admin']);
    tok.admin2 = (await login('admin2@wethaq.demo', 'chosen-pass-1', 'ops')).body.token;
    tok.admin = (await login('admin@wethaq.demo', 'test-pass', 'ops')).body.token;
    const [x, y] = await Promise.all([
      patch('admin', `/ops/admin/users/${a2.id}`, { active: false, version: await version(a2.id) }),
      patch('admin2', '/ops/admin/users/USR-004', { active: false, version: await version('USR-004') })
    ]);
    const statuses = [x.status, y.status].sort();
    // The second request either fails its check (409 LAST_ADMIN) or its token, ended by the first change (401).
    expect(statuses[0]).toBe(200);
    expect([401, 409]).toContain(statuses[1]);
    const admins = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM users u JOIN user_roles r ON r.user_id = u.user_id AND r.role = 'Admin' WHERE u.active")).rows[0].n;
    expect(admins).toBe(1);
  });
});

describe('FR-AU-01: the Auditor reads permission changes, the audit log and ledger records', () => {
  it('shows who changed what, before and after, with no password', async () => {
    await account('aud9@wethaq.demo', ['Auditor']);
    tok.aud = (await login('aud9@wethaq.demo', 'chosen-pass-1', 'ops')).body.token;
    const r = await get('aud', '/ops/audit/permission-changes');
    expect(r.status).toBe(200);
    const scope = r.body.items.find((c: { action: string; before: { scope?: { unitId?: string } } | null; after: { scope?: { unitId?: string } } }) => c.action === 'update' && c.before?.scope?.unitId === 'LOC-DS' && c.after.scope?.unitId === 'LOC-DC');
    expect(scope).toBeTruthy();
    expect(scope.actorId).toMatch(/^USR-/);
    expect(JSON.stringify(r.body)).not.toMatch(/password_hash|temporaryPassword|\$2[aby]\$/);
    const one = await get('aud', `/ops/audit/permission-changes?userId=${scope.targetId}`);
    expect(one.body.items.every((c: { targetId: string }) => c.targetId === scope.targetId)).toBe(true);
    const log = await get('aud', '/ops/audit/log?action=gp2.admin.user');
    expect(log.status).toBe(200);
    expect(log.body.items.some((e: { outcome: string }) => e.outcome === 'denied')).toBe(true);
    expect((await get('aud', '/ops/audit/ledger-records?outcome=rejected')).status).toBe(200);
    expect((await get('aud', '/ops/audit/log?action=DROP;')).status).toBe(400);
  });

  it('the Admin and other roles cannot read the audit routes, and the history cannot be edited', async () => {
    expect((await get('admin', '/ops/audit/permission-changes')).status).toBe(403);
    expect((await get('mgt', '/ops/audit/log')).status).toBe(403);
    expect((await get('mgt', '/ops/audit/ledger-records')).status).toBe(200);
    await expect(db.query('UPDATE permission_changes SET actor_id = actor_id')).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM permission_changes')).rejects.toThrow(/append-only/);
  });

  it('AU-03: the Auditor and Management read integrity findings; the Admin cannot; the filter is checked', async () => {
    const h = (c: string) => c.repeat(64);
    await db.query(`INSERT INTO integrity_findings (ref_type, ref_id, field, kind, onchain_hash, offchain_hash, detected_by, status) VALUES
      ('req', 'RQ-AU03-1', 'reason', 'Integrity Mismatch', $1, $2, 'verify', 'Open'), ('req', 'RQ-AU03-2', 'reason', 'Missing Content', $1, NULL, 'restore', 'Acknowledged')`, [h('a'), h('b')]);
    const open = await get('aud', '/ops/audit/integrity-findings');
    expect(open.status).toBe(200);
    const ids = open.body.items.map((f: { refId: string }) => f.refId);
    expect(ids).toContain('RQ-AU03-1'); expect(ids).not.toContain('RQ-AU03-2');
    const one = open.body.items.find((f: { refId: string }) => f.refId === 'RQ-AU03-1');
    expect(one).toMatchObject({ kind: 'Integrity Mismatch', onchainHash: h('a'), offchainHash: h('b'), detectedBy: 'verify', status: 'Open' });
    const all = await get('mgt', '/ops/audit/integrity-findings?status=all&refId=RQ-AU03-2');
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(1);
    expect(all.body.items[0]).toMatchObject({ kind: 'Missing Content', offchainHash: null, status: 'Acknowledged' });
    expect((await get('admin', '/ops/audit/integrity-findings')).status).toBe(403);
    expect((await get('aud', '/ops/audit/integrity-findings?status=Closed')).status).toBe(400);
  });

  it('a change and its record are one transaction: a refused change leaves no record', async () => {
    const before = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM permission_changes')).rows[0].n;
    const r = await patch('admin', '/ops/admin/users/USR-010', { roles: ['Management', 'Procurement'], version: await version('USR-010') });
    expect(r.status).toBe(422);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM permission_changes')).rows[0].n).toBe(before);
  });
});
