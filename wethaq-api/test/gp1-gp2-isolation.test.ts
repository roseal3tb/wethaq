// GP1/GP2 access isolation (FINDINGS F-01): GP2-only demo accounts never act in GP1, on a fresh installation and
// on a database seeded with the earlier demo SQL, including tokens issued before the remediation. PGlite and the
// local development ledger; DEMO_ROLE_SWITCH off. The GP1 sign-in limit is 10 a minute per app, so each scenario
// signs in to GP1 through its own app instance.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { migrate, type Db } from '../src/db.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { GP2_DEMO_ACCOUNTS, isolateGp2DemoAccounts, ROLLBACK_ACTOR, rollbackSql } from '../src/services/gp2DemoIsolation.js';

type App = Express & { sync: { stop(): Promise<void> } };
const PASS = 'test-pass';
const GF_DEMO = readFileSync(new URL('../../evaluation/gf/gf-demo.sql', import.meta.url), 'utf8');
const GP2_REF = readFileSync(new URL('../../evaluation/demo/gp2-demo-reference.sql', import.meta.url), 'utf8');
/** The files as they were before the fix: the accounts copied management's GP1 role. */
const legacy = (sql: string) => { const out = sql.split("m.password_hash, 'ROLE-GP2', m.org_id").join('m.password_hash, m.role_id, m.org_id'); expect(out).not.toBe(sql); return out; };
const PORTAL_OF: Record<string, string> = {
  'USR-UNITA': 'unit', 'USR-AUD-1': 'ops', 'USR-MGT-2': 'ops', 'USR-PROC-1': 'ops', 'USR-SUP-1': 'supplier', 'USR-SUP-2': 'supplier',
  'USR-RCV-DS': 'unit', 'USR-RCV-DC': 'unit', 'USR-CAR-1': 'delivery', 'USR-CAR-2': 'delivery'
};
const GP1_ACCOUNTS = ['USR-001', 'USR-002', 'USR-003', 'USR-004', 'USR-005', 'USR-006', 'USR-007', 'USR-008', 'USR-009', 'USR-010'];

interface Env { db: Db; pg: PGlite; apps: App[] }
async function environment(sqlFiles: string[]): Promise<Env> {
  const pg = new PGlite();
  const wrap = (q: { query: PGlite['query'] }) => ({ query: (text: string, params?: unknown[]) => q.query(text, params) }) as unknown as Pick<Db, 'query'>;
  const db: Db = { ...wrap(pg), transaction: fn => pg.transaction(tx => fn(wrap(tx))), close: () => pg.close() };
  await migrate(db);
  await seed(db, localLedger(db), { password: PASS });
  for (const sql of sqlFiles) await pg.exec(sql);
  return { db, pg, apps: [] };
}
function newApp(env: Env): App {
  const app = createApp({ db: env.db, ledger: localLedger(env.db), config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: null, identities: new Map(), portals: PORTALS, ssePollMs: 20, loginLimit: 1000 } }) as App;
  env.apps.push(app); return app;
}
const gp1Login = (app: App, email: string) => request(app).post('/api/auth/login').send({ email, password: PASS });
const gp2Login = (app: App, email: string, portal: string) => request(app).post('/api/v1/auth/login').send({ email, password: PASS, portal });
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const accountRows = async (db: Db, ids: string[]) => (await db.query<{ user_id: string; role: string; role_id: string; portal: string | null; session_version: number }>(
  'SELECT u.user_id, r.name AS role, u.role_id, u.portal, u.session_version FROM users u JOIN roles r ON r.role_id = u.role_id WHERE u.user_id = ANY($1) ORDER BY u.user_id', [ids])).rows;
const gp2Roles = async (db: Db, ids: string[]) => (await db.query<{ user_id: string; roles: string }>(
  "SELECT user_id, string_agg(role, '+' ORDER BY role) AS roles FROM user_roles WHERE user_id = ANY($1) GROUP BY user_id ORDER BY user_id", [ids])).rows;
const count = async (db: Db, sql: string) => (await db.query<{ n: number }>(sql)).rows[0].n;
const submittedGp1Request = async (db: Db) => (await db.query<{ request_id: string }>("SELECT request_id FROM supply_requests WHERE status = 'Submitted' ORDER BY request_id LIMIT 1")).rows[0].request_id;
const DEMO_IDS = GP2_DEMO_ACCOUNTS.map(a => a.id);
const close = async (env?: Env) => { for (const a of env?.apps ?? []) await a.sync.stop(); await env?.db.close(); };

describe('fresh installation with the corrected demo SQL', () => {
  let env: Env;
  beforeAll(async () => { env = await environment([GF_DEMO, GP2_REF]); }, 60_000);
  afterAll(async () => { await close(env); });

  it('gives every GP2-only demo account the GP1 role "GP2 Portal" and keeps its GP2 roles and portal', async () => {
    const rows = await accountRows(env.db, DEMO_IDS);
    expect(rows).toHaveLength(10);
    for (const r of rows) expect([r.user_id, r.role, r.portal]).toEqual([r.user_id, 'GP2 Portal', PORTAL_OF[r.user_id]]);
    expect(Object.fromEntries((await gp2Roles(env.db, DEMO_IDS)).map(r => [r.user_id, r.roles]))).toEqual({
      'USR-AUD-1': 'Auditor', 'USR-CAR-1': 'Delivery', 'USR-CAR-2': 'Delivery', 'USR-MGT-2': 'Management', 'USR-PROC-1': 'Procurement',
      'USR-RCV-DC': 'Receiver', 'USR-RCV-DS': 'Receiver', 'USR-SUP-1': 'Supplier', 'USR-SUP-2': 'Supplier', 'USR-UNITA': 'Receiver+Requester' });
    expect((await isolateGp2DemoAccounts(env.db, { apply: false })).changed).toBe(0);
  });

  it('refuses every GP2-only account at the GP1 sign-in, and records the refusal', async () => {
    const app = newApp(env);
    for (const a of GP2_DEMO_ACCOUNTS) {
      const r = await gp1Login(app, a.email);
      expect([a.email, r.status, r.body.code, r.body.token]).toEqual([a.email, 403, 'GP2_ACCOUNT', undefined]);
    }
    expect(await count(env.db, "SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.login' AND outcome = 'denied' AND detail->>'reason' = 'gp2 account'")).toBe(10);
  });

  it('keeps every GP2-only account working in its own portal', async () => {
    const app = newApp(env);
    for (const a of GP2_DEMO_ACCOUNTS) {
      const r = await gp2Login(app, a.email, PORTAL_OF[a.id]);
      expect([a.email, r.status]).toEqual([a.email, 200]);
      const profile = await request(app).get(`/api/v1/${PORTAL_OF[a.id]}/operations?mine=true`).set(bearer(r.body.token));
      expect([a.email, profile.status]).toEqual([a.email, 200]);
    }
  });

  it('keeps the legitimate GP1 accounts: management still decides GP1 requests and keeps its GP2 role', async () => {
    const app = newApp(env);
    const m = await gp1Login(app, 'management@wethaq.demo');
    expect([m.status, m.body.user.role]).toEqual([200, 'Approver']);
    const id = await submittedGp1Request(env.db);
    const d = await request(app).post(`/api/requests/${id}/decision`).set(bearer(m.body.token)).send({ decision: 'reject', note: 'Isolation test: legitimate GP1 decision' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    for (const email of ['planner@wethaq.demo', 'dispatcher@wethaq.demo', 'receiver@wethaq.demo', 'admin@wethaq.demo', 'unit@wethaq.demo']) {
      const r = await gp1Login(app, email);
      expect([email, r.status]).toEqual([email, 200]);
      expect([email, (await request(app).get('/api/state').set(bearer(r.body.token))).status]).toEqual([email, 200]);
    }
    expect((await gp2Login(app, 'management@wethaq.demo', 'ops')).status).toBe(200);
    expect((await gp2Login(app, 'unit@wethaq.demo', 'unit')).status).toBe(200);
  });

  it('does not accept a token of one system in the other', async () => {
    const app = newApp(env);
    const gp2Carrier = (await gp2Login(app, 'carrier1@wethaq.demo', 'delivery')).body.token;
    const gp2Mgmt = (await gp2Login(app, 'management@wethaq.demo', 'ops')).body.token;
    const gp1Mgmt = (await gp1Login(app, 'management@wethaq.demo')).body.token;
    const id = await submittedGp1Request(env.db);
    for (const [who, t] of [['carrier1 GP2 token', gp2Carrier], ['management GP2 token', gp2Mgmt]] as const) {
      const s = await request(app).get('/api/state').set(bearer(t));
      expect([who, s.status, s.body.code]).toEqual([who, 401, 'GP2_TOKEN']);
      const d = await request(app).post(`/api/requests/${id}/decision`).set(bearer(t)).send({ decision: 'reject', note: 'Cross-system token must be refused' });
      expect([who, d.status]).toEqual([who, 401]);
    }
    const g = await request(app).get('/api/v1/ops/requests').set(bearer(gp1Mgmt));
    expect([g.status, g.body.error.code]).toEqual([401, 'UNAUTHENTICATED']);
    expect(await submittedGp1Request(env.db)).toBe(id);
  });
});

describe('existing database seeded with the earlier demo SQL', () => {
  let env: Env; let app: App;
  const before: { gp1Carrier?: string; gp2Carrier?: string; gp1Mgmt?: string } = {};
  beforeAll(async () => { env = await environment([legacy(GF_DEMO), legacy(GP2_REF)]); app = newApp(env); }, 60_000);
  afterAll(async () => { await close(env); });

  it('reproduces F-01 before the remediation: a carrier holds the GP1 Approver role', async () => {
    expect(new Set((await accountRows(env.db, DEMO_IDS)).map(r => r.role))).toEqual(new Set(['Approver']));
    const r = await gp1Login(app, 'carrier1@wethaq.demo');
    expect([r.status, r.body.user.role]).toEqual([200, 'Approver']);
    before.gp1Carrier = r.body.token;
    before.gp2Carrier = (await gp2Login(app, 'carrier1@wethaq.demo', 'delivery')).body.token;
    before.gp1Mgmt = (await gp1Login(app, 'management@wethaq.demo')).body.token;
    expect((await request(app).get('/api/state').set(bearer(before.gp1Carrier!))).status).toBe(200);
  });

  it('a dry run reports the ten accounts and writes nothing', async () => {
    const snapshot = JSON.stringify(await accountRows(env.db, [...DEMO_IDS, ...GP1_ACCOUNTS]));
    const pc = await count(env.db, 'SELECT count(*)::int AS n FROM permission_changes');
    const r = await isolateGp2DemoAccounts(env.db, { apply: false });
    expect([r.mode, r.changed]).toEqual(['dry-run', 10]);
    expect(r.plans.every(p => p.decision === 'change')).toBe(true);
    expect(JSON.stringify(await accountRows(env.db, [...DEMO_IDS, ...GP1_ACCOUNTS]))).toBe(snapshot);
    expect(await count(env.db, 'SELECT count(*)::int AS n FROM permission_changes')).toBe(pc);
  });

  it('apply isolates exactly the ten accounts, ends their sessions and leaves every GP1 account as it was', async () => {
    const gp1Before = JSON.stringify(await accountRows(env.db, GP1_ACCOUNTS));
    const rolesBefore = JSON.stringify(await gp2Roles(env.db, [...DEMO_IDS, ...GP1_ACCOUNTS]));
    const versions = Object.fromEntries((await accountRows(env.db, DEMO_IDS)).map(r => [r.user_id, r.session_version]));
    const r = await isolateGp2DemoAccounts(env.db, { apply: true });
    expect([r.mode, r.changed, r.verification.every(v => v.ok)]).toEqual(['apply', 10, true]);
    for (const a of await accountRows(env.db, DEMO_IDS)) expect([a.user_id, a.role, a.session_version]).toEqual([a.user_id, 'GP2 Portal', versions[a.user_id] + 1]);
    expect(JSON.stringify(await accountRows(env.db, GP1_ACCOUNTS))).toBe(gp1Before);
    expect(JSON.stringify(await gp2Roles(env.db, [...DEMO_IDS, ...GP1_ACCOUNTS]))).toBe(rolesBefore);
    expect(await count(env.db, "SELECT count(*)::int AS n FROM permission_changes WHERE actor_id = 'system:gp2-demo-isolation'")).toBe(10);
    expect(await count(env.db, "SELECT count(*)::int AS n FROM audit_log WHERE action = 'gp2.demo.isolate'")).toBe(10);
  });

  it('ends the sessions issued before the remediation; the legitimate GP1 session continues', async () => {
    const id = await submittedGp1Request(env.db);
    expect((await request(app).get('/api/state').set(bearer(before.gp1Carrier!))).status).toBe(401);
    expect((await request(app).post(`/api/requests/${id}/decision`).set(bearer(before.gp1Carrier!)).send({ decision: 'reject', note: 'Old carrier session must be ended' })).status).toBe(401);
    const g = await request(app).get('/api/v1/delivery/assignments').set(bearer(before.gp2Carrier!));
    expect([g.status, g.body.error.code]).toEqual([401, 'TOKEN_REVOKED']);
    expect((await request(app).get('/api/state').set(bearer(before.gp1Mgmt!))).status).toBe(200);
    expect(await submittedGp1Request(env.db)).toBe(id);
  });

  it('after the remediation the carrier cannot sign in to GP1 and still works in its portal', async () => {
    const r = await gp1Login(app, 'carrier1@wethaq.demo');
    expect([r.status, r.body.code]).toEqual([403, 'GP2_ACCOUNT']);
    const p = await gp2Login(app, 'carrier1@wethaq.demo', 'delivery');
    expect(p.status).toBe(200);
    expect((await request(app).get('/api/v1/delivery/assignments').set(bearer(p.body.token))).status).toBe(200);
  });

  it('running it again changes nothing', async () => {
    const snapshot = JSON.stringify(await accountRows(env.db, [...DEMO_IDS, ...GP1_ACCOUNTS]));
    const pc = await count(env.db, 'SELECT count(*)::int AS n FROM permission_changes');
    const al = await count(env.db, "SELECT count(*)::int AS n FROM audit_log WHERE action = 'gp2.demo.isolate'");
    const r = await isolateGp2DemoAccounts(env.db, { apply: true });
    expect([r.changed, r.plans.every(p => p.decision === 'already-isolated'), r.verification.every(v => v.ok)]).toEqual([0, true, true]);
    expect(JSON.stringify(await accountRows(env.db, [...DEMO_IDS, ...GP1_ACCOUNTS]))).toBe(snapshot);
    expect(await count(env.db, 'SELECT count(*)::int AS n FROM permission_changes')).toBe(pc);
    expect(await count(env.db, "SELECT count(*)::int AS n FROM audit_log WHERE action = 'gp2.demo.isolate'")).toBe(al);
  });
});

describe('remediation guards and rollback', () => {
  let env: Env;
  beforeAll(async () => { env = await environment([legacy(GF_DEMO), legacy(GP2_REF)]); }, 60_000);
  afterAll(async () => { await close(env); });

  it('changes no account whose email differs or that is a real GP1 account, and the rollback SQL restores the rest', async () => {
    await env.db.query("UPDATE users SET email = 'someone.else@wethaq.demo' WHERE user_id = 'USR-SUP-2'");
    await env.db.query("INSERT INTO user_roles (user_id, role, granted_by) VALUES ('USR-MGT-2', 'Management', 'gp1-legacy') ON CONFLICT (user_id, role) DO UPDATE SET granted_by = 'gp1-legacy'");
    const original = JSON.stringify([await accountRows(env.db, DEMO_IDS), await gp2Roles(env.db, DEMO_IDS)].map(x => x.map(r => ({ ...r, session_version: undefined }))));
    const r = await isolateGp2DemoAccounts(env.db, { apply: true });
    const by = Object.fromEntries(r.plans.map(p => [p.id, p.decision]));
    expect([by['USR-SUP-2'], by['USR-MGT-2'], r.changed]).toEqual(['email-mismatch', 'gp1-legacy-account', 8]);
    const untouched = await accountRows(env.db, ['USR-SUP-2', 'USR-MGT-2']);
    expect(untouched.map(u => u.role)).toEqual(['Approver', 'Approver']);
    await env.pg.exec(rollbackSql(r));
    const restored = JSON.stringify([await accountRows(env.db, DEMO_IDS), await gp2Roles(env.db, DEMO_IDS)].map(x => x.map(r => ({ ...r, session_version: undefined }))));
    expect(restored).toBe(original);
  });
});

/** Every column a rollback could touch, for all ten accounts plus the history counts. */
async function fullSnapshot(db: Db) {
  const users = (await db.query('SELECT user_id, email, role_id, portal, session_version, active, location_id, supplier_id, carrier_id, must_change_password FROM users WHERE user_id = ANY($1) ORDER BY user_id', [DEMO_IDS])).rows;
  const roles = (await db.query('SELECT user_id, role, granted_by FROM user_roles WHERE user_id = ANY($1) ORDER BY user_id, role', [DEMO_IDS])).rows;
  return JSON.stringify({ users, roles, pc: await count(db, 'SELECT count(*)::int AS n FROM permission_changes') });
}

describe('rollback safety', () => {
  const remediated = async () => {
    const env = await environment([legacy(GF_DEMO), legacy(GP2_REF)]);
    const report = await isolateGp2DemoAccounts(env.db, { apply: true });
    expect(report.changed).toBe(10);
    return { env, report };
  };

  it('restores the previous state, only raises session_version, and ends tokens from before and after the remediation', async () => {
    const env = await environment([legacy(GF_DEMO), legacy(GP2_REF)]);
    try {
      const app = newApp(env);
      const original = await accountRows(env.db, DEMO_IDS);
      const originalRoles = JSON.stringify(await gp2Roles(env.db, DEMO_IDS));
      const gp1Before = (await gp1Login(app, 'carrier1@wethaq.demo')).body.token;
      const report = await isolateGp2DemoAccounts(env.db, { apply: true });
      const gp2After = (await gp2Login(app, 'carrier1@wethaq.demo', 'delivery')).body.token;
      expect((await request(app).get('/api/v1/delivery/assignments').set(bearer(gp2After))).status).toBe(200);
      const afterRemediation = Object.fromEntries((await accountRows(env.db, DEMO_IDS)).map(r => [r.user_id, r.session_version]));
      await env.pg.exec(rollbackSql(report));
      const restored = await accountRows(env.db, DEMO_IDS);
      expect(restored.map(r => [r.user_id, r.role_id, r.portal])).toEqual(original.map(r => [r.user_id, r.role_id, r.portal]));
      expect(JSON.stringify(await gp2Roles(env.db, DEMO_IDS))).toBe(originalRoles);
      for (const r of restored) expect(r.session_version, r.user_id).toBeGreaterThan(afterRemediation[r.user_id]);
      expect(await count(env.db, `SELECT count(*)::int AS n FROM permission_changes WHERE actor_id = '${ROLLBACK_ACTOR}'`)).toBe(10);
      expect((await request(app).get('/api/state').set(bearer(gp1Before))).status).toBe(401);
      expect((await request(app).get('/api/v1/delivery/assignments').set(bearer(gp2After))).body.error.code).toBe('TOKEN_REVOKED');
    } finally { await close(env); }
  }, 60_000);

  const between: [string, string][] = [
    ['an Admin role change', "DELETE FROM user_roles WHERE user_id = 'USR-MGT-2'; INSERT INTO user_roles (user_id, role) VALUES ('USR-MGT-2', 'Auditor')"],
    ['a password reset (session_version + 1)', "UPDATE users SET must_change_password = TRUE, session_version = session_version + 1 WHERE user_id = 'USR-SUP-1'"],
    ['a deactivation', "UPDATE users SET active = FALSE WHERE user_id = 'USR-RCV-DC'"],
    ['a new email', "UPDATE users SET email = 'carrier1.new@wethaq.demo' WHERE user_id = 'USR-CAR-1'"],
    ['a GP1 role set by someone else', "UPDATE users SET role_id = 'ROLE-RECEIVER' WHERE user_id = 'USR-RCV-DS'"],
    ['a scope change', "UPDATE users SET location_id = 'LOC-DC' WHERE user_id = 'USR-UNITA'"]
  ];
  for (const [what, sql] of between) {
    it(`aborts without restoring anything when an account had ${what} after the remediation`, async () => {
      const { env, report } = await remediated();
      try {
        const script = rollbackSql(report);
        await env.pg.exec(sql);
        const before = await fullSnapshot(env.db);
        await expect(env.pg.exec(script)).rejects.toThrow(/ROLLBACK_ABORTED/);
        await env.pg.exec('ROLLBACK');   // psql with ON_ERROR_STOP ends the session; here the test closes the open transaction
        expect(await fullSnapshot(env.db)).toBe(before);
        expect(await count(env.db, `SELECT count(*)::int AS n FROM permission_changes WHERE actor_id = '${ROLLBACK_ACTOR}'`)).toBe(0);
      } finally { await close(env); }
    }, 60_000);
  }

  it('a rollback script cannot run twice, and running the remediation again after it isolates the accounts again', async () => {
    const { env, report } = await remediated();
    try {
      const script = rollbackSql(report);
      await env.pg.exec(script);
      const once = await fullSnapshot(env.db);
      await expect(env.pg.exec(script)).rejects.toThrow(/ROLLBACK_ABORTED/);
      await env.pg.exec('ROLLBACK');
      expect(await fullSnapshot(env.db)).toBe(once);
      expect((await isolateGp2DemoAccounts(env.db, { apply: true })).changed).toBe(10);
    } finally { await close(env); }
  }, 60_000);
});

describe('GP2-only accounts: temporary password and password change workflow', () => {
  let env: Env; let app: App;
  beforeAll(async () => { env = await environment([GF_DEMO, GP2_REF]); app = newApp(env); }, 60_000);
  afterAll(async () => { await close(env); });

  it('Admin reset -> temporary-password token reaches no GP1 data or decision -> password changed in GP1 -> portal sign-in', async () => {
    const admin = (await gp2Login(app, 'admin@wethaq.demo', 'ops')).body.token;
    const oldPortal = (await gp2Login(app, 'carrier1@wethaq.demo', 'delivery')).body.token;
    const reset = await request(app).post('/api/v1/ops/admin/users/USR-CAR-1/reset-password').set(bearer(admin)).set('Idempotency-Key', 'reset-car-1');
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    const temp = reset.body.temporaryPassword as string;
    expect((await request(app).get('/api/v1/delivery/assignments').set(bearer(oldPortal))).body.error.code).toBe('TOKEN_REVOKED');
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'carrier1@wethaq.demo', password: temp, portal: 'delivery' })).body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const t = await request(app).post('/api/auth/login').send({ email: 'carrier1@wethaq.demo', password: temp });
    expect([t.status, t.body.user.mustChangePassword]).toEqual([200, true]);
    const tempToken = t.body.token as string;
    const id = await submittedGp1Request(env.db);
    for (const [method, path] of [['get', '/api/state'], ['get', '/api/requests'], ['get', '/api/shipments'], ['get', '/api/inventory'], ['get', '/api/events'], ['get', '/api/shipments/SH-0000'], ['get', `/api/requests/${'REQ-2026-0001'}/verify`]] as const) {
      const r = await request(app)[method](path).set(bearer(tempToken));
      expect([path, r.status, r.body.code]).toEqual([path, 403, 'PASSWORD_CHANGE_REQUIRED']);
    }
    const d = await request(app).post(`/api/requests/${id}/decision`).set(bearer(tempToken)).send({ decision: 'reject', note: 'Temporary token must not decide' });
    expect([d.status, d.body.code]).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
    const me = await request(app).get('/api/auth/me').set(bearer(tempToken));
    expect(me.status).toBe(200);
    expect(Object.keys(me.body).sort()).toEqual(['demoRoleSwitch', 'ledger', 'user']);

    const changed = await request(app).post('/api/auth/password').set(bearer(tempToken)).send({ currentPassword: temp, newPassword: 'carrier-new-1' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const after = changed.body.token as string;
    expect((await request(app).get('/api/state').set(bearer(after))).body.code).toBe('GP2_ACCOUNT');
    expect((await request(app).post(`/api/requests/${id}/decision`).set(bearer(after)).send({ decision: 'reject', note: 'GP2 account must not decide' })).status).toBe(403);
    expect((await request(app).get('/api/state').set(bearer(tempToken))).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: 'carrier1@wethaq.demo', password: 'carrier-new-1' })).body.code).toBe('GP2_ACCOUNT');
    const p = await request(app).post('/api/v1/auth/login').send({ email: 'carrier1@wethaq.demo', password: 'carrier-new-1', portal: 'delivery' });
    expect(p.status).toBe(200);
    expect((await request(app).get('/api/v1/delivery/assignments').set(bearer(p.body.token))).status).toBe(200);
    expect(await submittedGp1Request(env.db)).toBe(id);
  });

  it('an expired temporary password opens neither GP1 nor a portal, and ends a temporary session already open', async () => {
    const admin = (await gp2Login(app, 'admin@wethaq.demo', 'ops')).body.token;
    const reset = await request(app).post('/api/v1/ops/admin/users/USR-SUP-2/reset-password').set(bearer(admin)).set('Idempotency-Key', 'reset-sup-2');
    expect(reset.status).toBe(200);
    const temp = reset.body.temporaryPassword as string;
    const open = (await request(app).post('/api/auth/login').send({ email: 'supplier2@wethaq.demo', password: temp })).body.token as string;
    expect(open).toBeTruthy();
    await env.db.query("UPDATE users SET password_expires_at = now() - interval '1 minute' WHERE user_id = 'USR-SUP-2'");
    const gp1 = await request(app).post('/api/auth/login').send({ email: 'supplier2@wethaq.demo', password: temp });
    expect([gp1.status, gp1.body.token]).toEqual([401, undefined]);
    expect(gp1.body.error).toMatch(/temporary password has expired/);
    expect((await request(app).get('/api/auth/me').set(bearer(open))).status).toBe(401);
    expect((await request(app).post('/api/auth/password').set(bearer(open)).send({ currentPassword: temp, newPassword: 'supplier-new-1' })).status).toBe(401);
    const portal = await request(app).post('/api/v1/auth/login').send({ email: 'supplier2@wethaq.demo', password: temp, portal: 'supplier' });
    expect(portal.body.token).toBeUndefined();
    expect(portal.status).toBeGreaterThanOrEqual(401);
  });
});
