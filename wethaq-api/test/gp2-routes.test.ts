// GP2 portal routes (P0-14, P0-18): portal login, WRONG_PORTAL, FORBIDDEN_ROLE, TOKEN_REVOKED (SEC-6), the
// Management void and check of a stuck operation, own-operations queries (API-AC-31) and SSE with Last-Event-ID
// (API-AC-32). Local supply ledger (the real WethaqSupply code in-process), PGlite.
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { readRoleIdentities } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { SimulatedCrash, runOperation, type OperationRequest } from '../src/gp2/operations.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger;
const H = (c: string) => c.repeat(64);
const login = (email: string, portal: string) => request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
const tok: Record<string, string> = {};
const bearer = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `test-key-${++n}-${Date.now()}`;

/** A Management operation left without an outcome (as after a crash before endorsement), then marked unknown. */
async function stuckOperation(target: string, crashAt: 'afterPrepared' | 'afterSubmit' = 'afterPrepared', holds?: OperationRequest['holds']) {
  const mgt = (await db.query<{ user_id: string }>("SELECT user_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0].user_id;
  const k = key();
  await runOperation({ db, ledger: supply, faults: { [crashAt]: () => { throw new SimulatedCrash(crashAt); } } }, {
    userId: mgt, portal: 'ops', idempotencyKey: k, kind: 'VoidOperation', refType: 'operation', refId: target, identity: 'wq-reconciler',
    http: { method: 'POST', route: '/test', params: {}, body: { target } }, holds,
    ledgerArgs: { targetOperationId: target, targetOpType: 'SubmitRequest', targetScope: { msp: 'Org2MSP', role: 'requester', unit: 'LOC-DS' }, targetPayloadHash: H('b'), reasonHash: H('c') }
  }).catch(e => { if (!(e instanceof SimulatedCrash)) throw e; });
  const id = (await db.query<{ operation_id: string }>('SELECT operation_id FROM operations WHERE idempotency_key = $1', [k])).rows[0].operation_id;
  await db.query("UPDATE operations SET state = 'unknown', lease_owner = NULL, lease_until = NULL WHERE operation_id = $1", [id]);
  return id;
}

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'routes-test' }, ssePollMs: 20, loginLimit: 1000 } }) as typeof app;
  for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit'], ['admin', 'admin@wethaq.demo', 'ops']]) {
    const res = await login(email, portal);
    expect(res.status).toBe(200);
    tok[who] = res.body.token;
  }
});
afterAll(async () => { await supply?.close(); await app?.sync.stop(); await db?.close(); });

describe('P0-14 portal sign-in and checks', () => {
  it('signs in to a portal with the roles and scope of that portal', async () => {
    const res = await login('unit@wethaq.demo', 'unit');
    expect(res.body.user).toMatchObject({ portal: 'unit', roles: ['Requester'], scope: { unit: 'LOC-DS' } });
    expect((await request(app).get('/api/v1/auth/me').set({ Authorization: `Bearer ${res.body.token}` })).body.user).toMatchObject({ portal: 'unit', roles: ['Requester'] });
  });
  it('refuses a portal where the account has no role (403 FORBIDDEN_ROLE) and bad input (400)', async () => {
    expect((await login('unit@wethaq.demo', 'ops')).body.error.code).toBe('FORBIDDEN_ROLE');
    expect((await login('receiver@wethaq.demo', 'unit')).status).toBe(403);   // GP1 Receiver without a location has no GP2 role
    expect((await login('unit@wethaq.demo', 'gp1')).body.error.code).toBe('VALIDATION_FAILED');
    const bad = await request(app).post('/api/v1/auth/login').send({ email: 'unit@wethaq.demo', password: 'wrong', portal: 'unit' });
    expect(bad.status).toBe(401); expect(bad.body.error.code).toBe('UNAUTHENTICATED');
  });
  it('a token works only in its own portal (403 WRONG_PORTAL); no token or a GP1 token is 401', async () => {
    const wrong = await request(app).get('/api/v1/ops/operations?mine=true').set(bearer('unit'));
    expect(wrong.status).toBe(403); expect(wrong.body.error.code).toBe('WRONG_PORTAL');
    expect((await request(app).get('/api/v1/unit/operations')).body.error.code).toBe('UNAUTHENTICATED');
    const gp1 = (await request(app).post('/api/auth/login').send({ email: 'unit@wethaq.demo', password: 'test-pass' })).body.token;
    expect((await request(app).get('/api/v1/unit/operations').set({ Authorization: `Bearer ${gp1}` })).status).toBe(401);
    expect((await request(app).get('/api/v1/unit/health')).body).toMatchObject({ ok: true, portal: 'unit', ledger: 'local' });
  });
  it('checks the role of the route (403 FORBIDDEN_ROLE)', async () => {
    const res = await request(app).get('/api/v1/ops/reconciliation/operations').set(bearer('wh'));
    expect(res.status).toBe(403); expect(res.body.error.code).toBe('FORBIDDEN_ROLE');
    expect((await request(app).get('/api/v1/ops/reconciliation/operations').set(bearer('admin'))).status).toBe(200);
  });
  it('SEC-6: a role change ends the old token (401 TOKEN_REVOKED); so does sign-out', async () => {
    const res = await login('planner@wethaq.demo', 'ops');
    const t = { Authorization: `Bearer ${res.body.token}` };
    expect((await request(app).get('/api/v1/ops/operations').set(t)).status).toBe(200);
    const uid = (await db.query<{ user_id: string }>("SELECT user_id FROM users WHERE email = 'planner@wethaq.demo'")).rows[0].user_id;
    // Only Requester + Receiver may be combined (FDP-08): the change replaces Warehouse with Procurement.
    await db.transaction(async q => { await q.query("DELETE FROM user_roles WHERE user_id = $1", [uid]); await q.query("INSERT INTO user_roles (user_id, role) VALUES ($1, 'Procurement')", [uid]); });
    const after = await request(app).get('/api/v1/ops/operations').set(t);
    expect(after.status).toBe(401); expect(after.body.error.code).toBe('TOKEN_REVOKED');
    const again = (await login('planner@wethaq.demo', 'ops')).body;
    expect(again.user.roles).toEqual(['Procurement']);
    const t2 = { Authorization: `Bearer ${again.token}` };
    expect((await request(app).post('/api/v1/auth/logout').set(t2)).status).toBe(200);
    expect((await request(app).get('/api/v1/ops/operations').set(t2)).body.error.code).toBe('TOKEN_REVOKED');
  });
  it('limits sign-in attempts (429 RATE_LIMITED)', async () => {
    const limited = createApp({ db, ledger: localLedger(db), config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
      gp2: { ledger: null, identities, portals: PORTALS, loginLimit: 2 } }) as typeof app;
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await request(limited).post('/api/v1/auth/login').send({ email: 'unit@wethaq.demo', password: 'x', portal: 'unit' })).status);
    expect(codes).toEqual([401, 401, 429]);
    await limited.sync.stop();
  });
  it('an unknown route answers in the GP2 error body', async () => {
    const res = await request(app).get('/api/v1/ops/nothing').set(bearer('mgt'));
    expect(res.status).toBe(404); expect(res.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});

describe('Management void and check (API Design §6, CC-04)', () => {
  it('voids a stuck operation, replays the key, refuses another payload, then the check closes the original as voided', async () => {
    const stuck = await stuckOperation('T-ROUTE-1');
    const url = `/api/v1/ops/reconciliation/operations/${stuck}/void`;
    expect((await request(app).post(url).set(bearer('mgt')).send({ reason: 'Fabric lookup failed for 20 minutes' })).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const k = key();
    expect((await request(app).post(url).set(bearer('mgt')).set('Idempotency-Key', k).send({ reason: 'short' })).body.error.code).toBe('REASON_TOO_SHORT');
    expect((await request(app).post(url).set(bearer('wh')).set('Idempotency-Key', k).send({ reason: 'Fabric lookup failed for 20 minutes' })).body.error.code).toBe('FORBIDDEN_ROLE');
    const list = await request(app).get('/api/v1/ops/reconciliation/operations').set(bearer('mgt'));
    expect(list.body.items.map((i: { operationId: string }) => i.operationId)).toContain(stuck);

    const v = await request(app).post(url).set(bearer('mgt')).set('Idempotency-Key', k).send({ reason: 'Fabric lookup failed for 20 minutes' });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ state: 'committed', kind: 'VoidOperation', ref: { type: 'operation', id: stuck }, result: { targetOperationId: stuck, outcome: 'Voided' } });
    const replay = await request(app).post(url).set(bearer('mgt')).set('Idempotency-Key', k).send({ reason: 'Fabric lookup failed for 20 minutes' });
    expect(replay.status).toBe(200); expect(replay.headers['idempotent-replayed']).toBe('true'); expect(replay.body.operationId).toBe(v.body.operationId);
    const reused = await request(app).post(url).set(bearer('mgt')).set('Idempotency-Key', k).send({ reason: 'Another reason, also long enough' });
    expect(reused.status).toBe(409); expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // While another process holds the operation's lease, the check leaves it to that process and says so.
    await db.query("UPDATE operations SET lease_owner = 'other-process', lease_until = now() + interval '1 hour' WHERE operation_id = $1", [stuck]);
    const busy = await request(app).post(`/api/v1/ops/reconciliation/operations/${stuck}/check`).set(bearer('mgt')).set('Idempotency-Key', key());
    expect(busy.body).toMatchObject({ before: 'unknown', state: 'unknown', leaseHeldBy: 'other-process' });
    await db.query('UPDATE operations SET lease_owner = NULL, lease_until = NULL WHERE operation_id = $1', [stuck]);
    const check = await request(app).post(`/api/v1/ops/reconciliation/operations/${stuck}/check`).set(bearer('mgt')).set('Idempotency-Key', key());
    expect(check.body).toMatchObject({ before: 'unknown', state: 'voided', rule: 'OPERATION_VOIDED' });
    const again = await request(app).post(url).set(bearer('mgt')).set('Idempotency-Key', key()).send({ reason: 'Fabric lookup failed for 20 minutes' });
    expect(again.status).toBe(409); expect(again.body.error.code).toBe('INVALID_STATE');
    expect((await db.query("SELECT 1 FROM audit_log WHERE action = 'gp2.reconciliation.void' AND target = $1", [stuck])).rows).toHaveLength(1);
  });

  it('a void the ledger rejects (the original had committed) is recorded and answered 409 with recordedOnLedger', async () => {
    const stuck = await stuckOperation('T-ROUTE-2', 'afterSubmit');   // its attempt reached the ledger before the crash
    await new Promise(r => setTimeout(r, 50));
    const res = await request(app).post(`/api/v1/ops/reconciliation/operations/${stuck}/void`).set(bearer('mgt')).set('Idempotency-Key', key()).send({ reason: 'Fabric lookup failed for 20 minutes' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INVALID_STATE', rule: 'OperationAlreadyResolved', recordedOnLedger: true, state: 'rejected' });
    const check = await request(app).post(`/api/v1/ops/reconciliation/operations/${stuck}/check`).set(bearer('mgt')).set('Idempotency-Key', key());
    expect(check.body).toMatchObject({ before: 'unknown', state: 'committed' });
  });

  it('answers 202 with Location when the commit status is late, then the operation reads committed', async () => {
    const stuck = await stuckOperation('T-ROUTE-3');
    supply.setAutoCut(false);
    const slow = createApp({ db, ledger: localLedger(db), config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
      gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 30, processId: 'routes-test' } } }) as typeof app;
    const res = await request(slow).post(`/api/v1/ops/reconciliation/operations/${stuck}/void`).set(bearer('mgt')).set('Idempotency-Key', key()).send({ reason: 'Fabric lookup failed for 20 minutes' });
    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/v1/ops/operations/${res.body.operationId}`); expect(res.headers['retry-after']).toBe('2');
    await supply.cut(); supply.setAutoCut(true);
    await slow.sync.stop();
    // The Resumer would follow it up; the check does the same for this one operation.
    await request(app).post(`/api/v1/ops/reconciliation/operations/${res.body.operationId}/check`).set(bearer('mgt')).set('Idempotency-Key', key());
    const op = await request(app).get(res.headers.location).set(bearer('mgt'));
    expect(op.status).toBe(200); expect(op.body).toMatchObject({ state: 'committed', ledgerStatus: 'committed' });
  });
});

describe('P0-18 operations and events', () => {
  it('API-AC-31: mine=true lists only the caller\'s own operations; another user\'s operation is 404', async () => {
    const mine = await request(app).get('/api/v1/ops/operations?mine=true').set(bearer('mgt'));
    expect(mine.status).toBe(200); expect(mine.body.items.length).toBeGreaterThan(0);
    const id = mine.body.items[0].operationId;
    expect((await request(app).get(`/api/v1/ops/operations?mine=true`).set(bearer('wh'))).body.items).toEqual([]);
    expect((await request(app).get(`/api/v1/ops/operations/${id}`).set(bearer('wh'))).status).toBe(404);
    expect((await request(app).get(`/api/v1/ops/operations/${id}`).set(bearer('mgt'))).status).toBe(200);
    expect((await request(app).get('/api/v1/ops/operations?state=bogus').set(bearer('mgt'))).body.error.code).toBe('INVALID_FILTER');
    const open = await request(app).get('/api/v1/ops/operations?mine=true&state=open').set(bearer('mgt'));
    expect(open.body.items.every((i: { state: string }) => ['pending', 'in_flight', 'unknown', 'needs_reconciliation'].includes(i.state))).toBe(true);
  });

  it('KB-4: displays pending quantities only within the authorized operation scope; known outcome removes them', async () => {
    const id = await stuckOperation('T-PENDING-HOLDS', 'afterPrepared', [
      { kind: 'stock', partId: 'SP-001', locationId: 'LOC-CW', qty: 3 },
      { kind: 'quota', partId: 'SP-001', locationId: 'LOC-DS', qty: 2 }
    ]);
    const pending = [
      { kind: 'stock', partId: 'SP-001', locationId: 'LOC-CW', qty: 3, month: null },
      { kind: 'quota', partId: 'SP-001', locationId: 'LOC-DS', qty: 2, month: expect.stringMatching(/^\d{4}-\d{2}$/) }
    ];
    const detail = await request(app).get(`/api/v1/ops/operations/${id}`).set(bearer('mgt'));
    expect(detail.body).toMatchObject({ state: 'unknown', pendingHolds: pending });
    const mine = await request(app).get('/api/v1/ops/operations?mine=true&state=open').set(bearer('mgt'));
    expect(mine.body.items.find((i: { operationId: string }) => i.operationId === id)).toMatchObject({ pendingHolds: pending });
    const reconciliation = await request(app).get('/api/v1/ops/reconciliation/operations').set(bearer('admin'));
    expect(reconciliation.body.items.find((i: { operationId: string }) => i.operationId === id)).toMatchObject({ pendingHolds: pending });
    expect((await request(app).get(`/api/v1/ops/operations/${id}`).set(bearer('wh'))).status).toBe(404);
    expect((await request(app).get('/api/v1/ops/reconciliation/operations').set(bearer('wh'))).status).toBe(403);
    const checked = await request(app).post(`/api/v1/ops/reconciliation/operations/${id}/check`).set(bearer('mgt')).set('Idempotency-Key', key()).send({});
    expect(checked.body.state).toBe('committed');
    const final = await request(app).get(`/api/v1/ops/operations/${id}`).set(bearer('mgt'));
    expect(final.body).toMatchObject({ state: 'committed', pendingHolds: [] });
    expect((await db.query("SELECT state FROM holds WHERE operation_id = $1 ORDER BY hold_id", [id])).rows).toEqual([{ state: 'replaced' }, { state: 'replaced' }]);
  });

  it('WA-47: the Idempotency-Key finds the one operation it created, for its own user only', async () => {
    const stuck = await stuckOperation('T-ROUTE-KEY'); const k = key();
    const sent = await request(app).post(`/api/v1/ops/reconciliation/operations/${stuck}/void`).set(bearer('mgt')).set('Idempotency-Key', k).send({ reason: 'The reply of this one is lost on the way' });
    expect(sent.status).toBe(200);
    const find = (who: string, value: string) => request(app).get('/api/v1/ops/operations').query({ mine: 'true', idempotencyKey: value }).set(bearer(who));
    const found = await find('mgt', k);
    expect(found.status).toBe(200);
    expect(found.body.items).toHaveLength(1);
    expect(found.body.items[0]).toMatchObject({ operationId: sent.body.operationId, state: 'committed' });
    expect((await find('mgt', key())).body.items).toEqual([]);           // a key the server never saw
    expect((await find('wh', k)).body.items).toEqual([]);                // another user's key says nothing about it
    const bad = await find('mgt', 'a b');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'INVALID_FILTER']);
  });

  it('API-AC-32: SSE resumes from Last-Event-ID; another user does not receive the events (API-AC-20)', async () => {
    const server = app.listen(0); const port = (server.address() as AddressInfo).port;
    const read = async (who: string, lastId: string, until: (t: string) => boolean) => {
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 1500);
      let text = '';
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/v1/ops/events`, { headers: { ...bearer(who), 'Last-Event-ID': lastId }, signal: ctrl.signal });
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        const reader = res.body!.getReader(); const dec = new TextDecoder();
        while (!until(text)) { const { value, done } = await reader.read(); if (done) break; text += dec.decode(value); }
        ctrl.abort();
      } catch { /* aborted */ } finally { clearTimeout(timer); }
      return text;
    };
    const mgtEvents = await read('mgt', '0', t => /"state":"committed"/.test(t));
    expect(mgtEvents).toMatch(/id: \d+\nevent: operation\ndata: \{"operationId":"[0-9A-Z]{26}"/);
    expect(mgtEvents).not.toContain('ledger_args');
    const ids = [...mgtEvents.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
    const resumed = await read('mgt', String(ids[0]), t => /^id: /m.test(t));
    expect(Number(/^id: (\d+)$/m.exec(resumed)![1])).toBeGreaterThan(ids[0]);
    const other = await read('wh', '0', () => false);
    expect(other).not.toMatch(/^id: /m);
    server.close();
  });
});

it('Parity SSE: never sends another user or portal event; reconciliation only reaches Ops supervisors', async () => {
  const uid = async (email: string) => (await db.query<{user_id:string}>('SELECT user_id FROM users WHERE email=$1',[email])).rows[0].user_id;
  const users = { mgt:await uid('management@wethaq.demo'), wh:await uid('dispatcher@wethaq.demo'), unit:await uid('unit@wethaq.demo') };
  const last = (await db.query<{seq:string}>('SELECT COALESCE(max(seq),0) AS seq FROM gp2_events')).rows[0].seq;
  const add = async (portal:string,userId:string,kind:string) => Number((await db.query<{seq:string}>("INSERT INTO gp2_events(portal,user_id,kind,payload) VALUES ($1,$2,$3,'{\"state\":\"committed\"}') RETURNING seq",[portal,userId,kind])).rows[0].seq);
  const wh=await add('ops',users.wh,'operation');
  const other=await add('ops',users.mgt,'operation');
  const unit=await add('unit',users.unit,'operation');
  const recWh=await add('ops',users.wh,'reconciliation');
  const recUnit=await add('unit',users.unit,'reconciliation');
  const server=app.listen(0); const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const read=async(who:string,portal:string)=>{
    const ctrl=new AbortController(); const timer=setTimeout(()=>ctrl.abort(),500); let text='';
    try {
      const r=await fetch(`${base}/${portal}/events`,{headers:{...bearer(who),'Last-Event-ID':last},signal:ctrl.signal});
      expect(r.status).toBe(200); const reader=r.body!.getReader(); const dec=new TextDecoder();
      for (;;) {const {value,done}=await reader.read();if(done)break;text+=dec.decode(value);}
    } catch(e) { if ((e as Error).name!=='AbortError') throw e; } finally {clearTimeout(timer); ctrl.abort();}
    return [...text.matchAll(/^id: (\d+)$/gm)].map(m=>Number(m[1]));
  };
  try {
    expect(await read('wh','ops')).toEqual([wh]);
    expect(await read('unit','unit')).toEqual([unit]);
    expect(await read('mgt','ops')).toEqual([other,recWh,recUnit]);
    expect((await request(app).get('/api/v1/unit/events').set(bearer('wh'))).status).toBe(403);
  } finally {server.close();}
});
