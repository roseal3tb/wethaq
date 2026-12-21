// F-03 through the API (DBC-33 and the CC-15 actor check, FDP-08) on the local supply ledger (the real WethaqSupply
// code in-process; LEDGER_MODE=local, never Fabric evidence) and PGlite: the A–Z with one Management account, the
// role-reassignment case that was committed before F-03 (characterization of 21 Dec 2026, now a regression test),
// a mixed order rejected whole, the legacy-needs query, migration 018 and the projection, blockcheck and rebuild.
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { readRoleIdentities } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { blockcheck } from '../src/cli/blockcheck.js';
import { readCheckpoint, startProjector } from '../src/gp2/projector.js';
import { rebuild } from '../src/gp2/rebuild.js';
import { readFileSync } from 'node:fs';
import { verifyTypedProjection } from '../src/gp2/projection.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger; let projector: ReturnType<typeof startProjector>;
const tok: Record<string, string> = {};
const portalOf: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `f03-key-${++n}-${Date.now()}`;
const NOTE = 'Checked against the purchase file today';

const post = (who: string, path: string, body: unknown, k = key()) => request(app).post(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', k).send(body as object);
const put = (who: string, path: string, body: unknown, k = key()) => request(app).put(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', k).send(body as object);
const get = (who: string, path: string) => request(app).get(`/api/v1${path}`).set(as(who));
async function projected(who: string, operationId: string) {
  for (let i = 0; i < 300; i++) {
    const r = await get(who, `/${portalOf[who]}/operations/${operationId}`);
    if (r.body.projectionStatus === 'applied') return r.body;
    await new Promise(res => setTimeout(res, 20));
  }
  throw new Error(`operation ${operationId} was not projected`);
}
/** Posts, expects the status, waits for the projection of a committed operation, returns the body. */
async function ok(who: string, path: string, body: unknown, status = 200) {
  const r = await post(who, path, body);
  expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBe(status);
  if (r.body.operationId && r.body.state === 'committed') await projected(who, r.body.operationId);
  return r.body;
}

async function account(userId: string, name: string, email: string, role: string, portal: string, scope: { supplierId?: string; locationId?: string; carrierId?: string } = {}) {
  const mgt = (await db.query<{ password_hash: string; org_id: string; role_id: string }>("SELECT password_hash, org_id, role_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0];
  await db.transaction(async q => {
    await q.query('INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, supplier_id, location_id, carrier_id) VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, $9)',
      [userId, name, email, mgt.password_hash, mgt.role_id, mgt.org_id, scope.supplierId ?? null, scope.locationId ?? null, scope.carrierId ?? null]);
    await q.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
    await q.query('UPDATE users SET portal = $2 WHERE user_id = $1', [userId, portal]);
    await q.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [userId, role]);
  });
}


const login = async (who: string, email: string, portal: string) => {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
  expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
  tok[who] = res.body.token; portalOf[who] = portal;
};
const need = async (id: string) => (await get('mgt', `/ops/purchase-needs/${id}`)).body;
const needOf = async (requestId: string) => ((await get('mgt', '/ops/purchase-needs')).body.items as { requestId: string; needId: string }[]).find(x => x.requestId === requestId)!.needId;
const REASON = 'Planned maintenance of two vehicles this week';
async function shortRequest(quantity: number, partId = 'SP-001') {
  const s = await ok('unit', '/unit/requests', { partId, quantity, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }, 201);
  const first = await post('mgt', `/ops/requests/${s.result.requestId}/approval`, { approvedQty: quantity });
  if (first.status === 422 && first.body.error?.code === 'REPEAT_WARNING_NOT_ACKNOWLEDGED')   // same unit and part within the window
    await ok('mgt', `/ops/requests/${s.result.requestId}/approval`, { approvedQty: quantity, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate test request for another vehicle' });
  else { expect(first.status, JSON.stringify(first.body)).toBe(200); await projected('mgt', first.body.operationId); }
  return s.result.requestId as string;
}

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'f03-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  await db.query(`INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Gulf Aero Parts (demo)', 'wq-supplier-SUP-1')`);
  await db.query(`INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-1', 'Riyadh Freight (demo)', 'wq-delivery-CAR-1')`);
  await account('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', 'Management', 'ops');
  await account('USR-PROC-1', 'Procurement Officer', 'procurement@wethaq.demo', 'Procurement', 'ops');
  await account('USR-SUP-1', 'Supplier One', 'supplier1@wethaq.demo', 'Supplier', 'supplier', { supplierId: 'SUP-1' });
  await account('USR-RCV-DS', 'Unit Receiver DS', 'receiver.ds@wethaq.demo', 'Receiver', 'unit', { locationId: 'LOC-DS' });
  await account('USR-CAR-1', 'Carrier One', 'carrier1@wethaq.demo', 'Delivery', 'delivery', { carrierId: 'CAR-1' });
  for (const [who, email, portal] of [['admin', 'admin@wethaq.demo', 'ops'], ['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'],
    ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit'], ['rcv', 'receiver.ds@wethaq.demo', 'unit'],
    ['sup1', 'supplier1@wethaq.demo', 'supplier'], ['car1', 'carrier1@wethaq.demo', 'delivery']]) await login(who, email, portal);
  expect((await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' })).status).toBe(200);
  expect((await put('mgt', '/ops/policies/LOC-DS/SP-001', { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' })).status).toBe(200);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

describe('F-03 13. A–Z with one Management account and a separate Procurement actor', () => {
  it('unit request -> the same manager approves it and its system need -> Procurement orders -> supplier -> warehouse -> carrier -> unit: Closed – Fulfilled', async () => {
    const requestId = await shortRequest(5);                                              // no stock at LOC-CW: 5 short
    const needId = await needOf(requestId);
    expect(await need(needId)).toMatchObject({ source: 'shortfall', status: 'Raised', raisedBy: 'System', triggeredBy: expect.any(String), sourceOperationId: expect.any(String) });
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });   // the same manager (DBC-33)
    expect((await post('mgt', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 5 }], expectedDate: '2027-01-20' })).status).toBe(403);   // role
    const poId = (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 5 }], expectedDate: '2027-01-20' }, 201)).result.poId;
    await ok('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true });
    const inbound = (await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 5 }, 201)).result.shipmentId;
    await ok('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 5 }, 201);
    expect((await get('mgt', `/ops/requests/${requestId}`)).body.quantities).toMatchObject({ reserved: 5, unallocated: 0 });
    const shipmentId = (await ok('wh', '/ops/shipments', { requestId, qty: 5 }, 201)).result.shipmentId;
    await ok('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-1' });
    await ok('car1', `/delivery/assignments/${shipmentId}/response`, { accept: true });
    for (const event of ['PickedUp', 'InTransit', 'Delivered']) await ok('car1', `/delivery/assignments/${shipmentId}/transport`, { event });
    await ok('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 5, final: true }, 201);
    expect((await get('mgt', `/ops/requests/${requestId}`)).body.status).toBe('Closed – Fulfilled');
    const row = (await db.query<{ raised_by: string; triggered_by: string; decided_by: string; source_operation_id: string }>('SELECT raised_by, triggered_by, decided_by, source_operation_id FROM purchase_needs WHERE need_id = $1', [needId])).rows[0];
    const mgtId = (await db.query<{ user_id: string }>("SELECT user_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0].user_id;
    expect(row).toMatchObject({ raised_by: 'system', triggered_by: mgtId, decided_by: mgtId });
    const approval = (await db.query<{ operation_id: string }>(`SELECT operation_id FROM operations WHERE kind = 'ApproveRequest' AND ref_id = $1 AND state = 'committed'`, [requestId])).rows[0];
    expect(row.source_operation_id).toBe(approval.operation_id);
    // F-03 review: the approval's own origin record names this exact need (kept in ledger_state, so rebuild compares it)
    const origin = (await db.query<{ value: { needId: string; requestId: string; fn: string } }>(`SELECT value FROM ledger_state WHERE object_type = 'pnorig' AND attributes = ARRAY[$1]`, [approval.operation_id])).rows[0];
    expect(origin.value).toMatchObject({ needId, requestId, fn: 'ApproveRequest' });
  });
});

describe('F-03 3. role reassignment (characterization of 21 Dec 2026, now a regression test)', () => {
  it('USR-MGT-2 decides a need as Management, is moved to Procurement, and tries to order it: 403 SOD_VIOLATION recorded on the ledger; another Procurement actor orders it', async () => {
    const requestId = await shortRequest(2);
    const needId = await needOf(requestId);
    await ok('mgt2', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });
    const users = (await get('admin', '/ops/admin/users')).body.items as { id: string; version: number }[];
    const changed = await request(app).patch('/api/v1/ops/admin/users/USR-MGT-2').set(as('admin')).set('Idempotency-Key', key()).send({ roles: ['Procurement'], version: users.find(u => u.id === 'USR-MGT-2')!.version });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    await login('mgt2p', 'management2@wethaq.demo', 'ops');
    const r = await post('mgt2p', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 2 }], expectedDate: '2027-01-20' });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'SOD_VIOLATION', rule: 'SOD_VIOLATION', state: 'rejected', recordedOnLedger: true, details: { needId } });
    const opId = r.body.error.operationId as string;
    let rej2: { value: { fn: string; rule: string; actorId: string } } | undefined;
    for (let i = 0; i < 200 && !rej2; i++) {
      rej2 = (await db.query<{ value: { fn: string; rule: string; actorId: string } }>(`SELECT value FROM ledger_state WHERE object_type = 'rej' AND attributes = ARRAY[$1]`, [opId])).rows[0];
      if (!rej2) await new Promise(res => setTimeout(res, 20));
    }
    expect(rej2!.value).toMatchObject({ fn: 'IssuePurchaseOrder', rule: 'SOD_VIOLATION', actorId: 'USR-MGT-2' });
    expect((await need(needId)).status).toBe('Approved');                                    // nothing changed
    await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 2 }], expectedDate: '2027-01-20' }, 201);
  });

  it('4. a mixed order (one need decided by the issuer, one by another manager) is rejected whole: both needs and stock unchanged', async () => {
    const a = await needOf(await shortRequest(1)); const b = await needOf(await shortRequest(1));
    await ok('mgt', `/ops/purchase-needs/${a}/decision`, { approve: true, reason: NOTE });
    // USR-MGT-2 is Procurement now: decide b with a third manager account whose role later moves, as above
    await account('USR-MGT-3', 'Third Manager', 'management3@wethaq.demo', 'Management', 'ops');
    await login('mgt3', 'management3@wethaq.demo', 'ops');
    await ok('mgt3', `/ops/purchase-needs/${b}/decision`, { approve: true, reason: NOTE });
    await db.query(`DELETE FROM user_roles WHERE user_id = 'USR-MGT-3'`); await db.query(`INSERT INTO user_roles (user_id, role) VALUES ('USR-MGT-3', 'Procurement')`);
    await db.query(`UPDATE users SET session_version = session_version + 1 WHERE user_id = 'USR-MGT-3'`);
    await login('mgt3p', 'management3@wethaq.demo', 'ops');
    const before = [await need(a), await need(b)].map(x => ({ status: x.status, q: x.quantities }));
    const stockBefore = (await db.query('SELECT on_order FROM inventory_position WHERE part_id = $1 AND location_id = $2', ['SP-001', 'LOC-CW'])).rows[0];
    const r = await post('mgt3p', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: a, qty: 1 }, { needId: b, qty: 1 }], expectedDate: '2027-01-20' });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.error).toMatchObject({ rule: 'SOD_VIOLATION', recordedOnLedger: true, details: { needId: b } });   // b was decided by the issuer
    expect([await need(a), await need(b)].map(x => ({ status: x.status, q: x.quantities }))).toEqual(before);
    expect((await db.query('SELECT on_order FROM inventory_position WHERE part_id = $1 AND location_id = $2', ['SP-001', 'LOC-CW'])).rows[0]).toEqual(stockBefore);
    await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: a, qty: 1 }, { needId: b, qty: 1 }], expectedDate: '2027-01-20' }, 201);
  });
});

describe('F-03 legacy needs, migration 018, projection and rebuild', () => {
  it('migration 018: a legacy row (person in raised_by, no attribution) is valid; a system row without attribution is refused', async () => {
    await db.transaction(async q => {
      await q.query(`INSERT INTO purchase_needs (need_id, part_id, location_id, qty, unordered_qty, on_order_qty, delivered_qty, closed_qty, source, request_id, status, raised_by, ledger_block, ledger_tx_index)
        VALUES ('PN-LEGACY-T', 'SP-001', 'LOC-CW', 2, 2, 0, 0, 0, 'shortfall', 'R-OLD', 'Raised', 'USR-MGT', 0, 0)`);
      const sql = readFileSync(new URL('../../docs/gp2/handover/F03_LEGACY_NEEDS.sql', import.meta.url), 'utf8');
      const found = (await q.query<{ need_id: string; status: string; raised_by: string }>(sql)).rows;
      expect(found).toEqual(expect.arrayContaining([expect.objectContaining({ need_id: 'PN-LEGACY-T', status: 'Raised', raised_by: 'USR-MGT' })]));
      expect(found.every(r => r.raised_by !== 'system')).toBe(true);
      await q.query('DELETE FROM purchase_needs WHERE need_id = $1', ['PN-LEGACY-T']);
    });
    await expect(db.query(`INSERT INTO purchase_needs (need_id, part_id, location_id, qty, unordered_qty, on_order_qty, delivered_qty, closed_qty, source, request_id, status, raised_by, ledger_block, ledger_tx_index)
      VALUES ('PN-SYS-T', 'SP-001', 'LOC-CW', 2, 2, 0, 0, 0, 'shortfall', 'R-OLD', 'Raised', 'system', 0, 0)`)).rejects.toThrow(/purchase_needs_system_attribution/);
  });

  it('typed projection equals the ledger (attribution columns included), blockcheck finds no violation, and a rebuild from block 1 finds no difference', async () => {
    expect(await verifyTypedProjection(db)).toEqual([]);
    const cp = (await readCheckpoint(db))!;
    expect((await blockcheck(supply, cp.complete ? cp.block : cp.block - 1)).violations).toEqual([]);
    projector.stop();
    expect((await rebuild(db, supply)).differences).toEqual([]);
    // a hand edit of the attribution is reported
    const id = (await db.query<{ need_id: string }>(`SELECT need_id FROM purchase_needs WHERE raised_by = 'system' LIMIT 1`)).rows[0].need_id;
    const before = (await db.query<{ triggered_by: string }>('SELECT triggered_by FROM purchase_needs WHERE need_id = $1', [id])).rows[0].triggered_by;
    await db.query(`UPDATE purchase_needs SET triggered_by = 'USR-X' WHERE need_id = $1`, [id]);
    expect((await verifyTypedProjection(db)).map(d => `${d.type}:${d.key}`)).toContain(`pn:${id}`);
    await db.query(`UPDATE purchase_needs SET triggered_by = $2 WHERE need_id = $1`, [id, before]);
    expect(await verifyTypedProjection(db)).toEqual([]);
  });
});
