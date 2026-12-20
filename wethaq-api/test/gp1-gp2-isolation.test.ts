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
import { GP2_DEMO_ACCOUNTS, isolateGp2DemoAccounts, rollbackSql } from '../src/services/gp2DemoIsolation.js';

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
