import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPortalApp } from '../src/gp2/portalApp.js';
import { PORTALS } from '../src/gp2/routes.js';
import { readRoleIdentities } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import type { Db } from '../src/db.js';
import type { Portal } from '../src/gp2/operations.js';
import { testDb } from './helpers.js';

// API boundary regression with four distinct Express apps and one in-process local supply ledger.
// This is not a four-container or Fabric-key isolation test.
const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let supply: LocalSupplyLedger;
const apps = {} as Record<Portal, Express>;
const tokens = {} as Record<Portal, string>;
const emails: Record<Portal, string> = { ops: 'management@wethaq.demo', unit: 'unit@wethaq.demo', supplier: 'supplier1@wethaq.demo', delivery: 'carrier1@wethaq.demo' };
const secret = 'portal-isolation-test-secret';
beforeAll(async () => {
  db = await testDb();
  await seed(db, localLedger(db), { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  await db.query("INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Supplier', 'wq-supplier-SUP-1')");
  await db.query("INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-1', 'Carrier', 'wq-delivery-CAR-1')");
  const mgt = (await db.query<{ password_hash: string; org_id: string; role_id: string }>("SELECT password_hash, org_id, role_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0];
  for (const [portal, id, role, supplier, carrier] of [
    ['supplier', 'USR-ISO-SUP', 'Supplier', 'SUP-1', null],
    ['delivery', 'USR-ISO-CAR', 'Delivery', null, 'CAR-1']
  ] as const) {
    await db.transaction(async q => {
      await q.query('INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, supplier_id, carrier_id) VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8)', [id, id, emails[portal], mgt.password_hash, mgt.role_id, mgt.org_id, supplier, carrier]);
      await q.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
      await q.query('UPDATE users SET portal = $2 WHERE user_id = $1', [id, portal]);
      await q.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [id, role]);
    });
  }
  for (const p of PORTALS) {
    apps[p] = createPortalApp(db, { jwtSecret: secret, jwtTtl: '1h' }, { ledger: supply, identities, portals: [p], loginLimit: 1000 });
    const r = await request(apps[p]).post('/api/v1/auth/login').send({ email: emails[p], password: 'test-pass', portal: p });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    tokens[p] = r.body.token;
  }
}, 60_000);
afterAll(async () => { await supply?.close(); await db?.close(); });
describe('KB-5 portal HTTP isolation', () => {
  for (const server of PORTALS) for (const caller of PORTALS) {
    it(`${server} accepts only ${caller === server ? 'its own' : 'not ' + caller} routes and tokens`, async () => {
      const same = server === caller;
      const api = request(apps[server]);
      expect((await api.get(`/api/v1/${caller}/health`)).status).toBe(same ? 200 : 404);
      const login = await api.post('/api/v1/auth/login').send({ email: emails[caller], password: 'test-pass', portal: caller });
      expect(login.status).toBe(same ? 200 : 403);
      const auth = { Authorization: `Bearer ${tokens[caller]}` };
      expect((await api.get('/api/v1/auth/me').set(auth)).status).toBe(same ? 200 : 403);
      expect((await api.get(`/api/v1/${caller}/operations`).set(auth)).status).toBe(same ? 200 : 404);
      if (!same) expect((await api.post('/api/v1/auth/logout').set(auth)).status).toBe(403);
    });
  }
  for (const p of PORTALS) it(`${p} does not expose legacy GP1`, async () => {
    const api = request(apps[p]);
    expect((await api.get('/api/health/live')).status).toBe(200);
    expect((await api.post('/api/auth/login').send({ email: emails[p], password: 'test-pass' })).status).toBe(404);
    expect((await api.get('/api/state')).status).toBe(404);
  });
});
