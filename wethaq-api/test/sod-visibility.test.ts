// Authorization review of 2 Jan 2027 (WA-01, WA-02, WA-08, WA-10): who may read which request, shipment, discrepancy and serial
// (Baseline V1.3 5.2), and one account that changes role cannot do the conflicting step (5.1, FDP-08).
// Local supply ledger (the real WethaqSupply code in-process) and PGlite: never Fabric evidence.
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
let n = 0; const key = () => `sod-key-${++n}-${Date.now()}`;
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
async function shortRequest(quantity: number, partId = 'SP-001', approver = 'mgt') {
  const s = await ok('unit', '/unit/requests', { partId, quantity, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }, 201);
  const first = await post(approver, `/ops/requests/${s.result.requestId}/approval`, { approvedQty: quantity });
  if (first.status === 422 && first.body.error?.code === 'REPEAT_WARNING_NOT_ACKNOWLEDGED')   // same unit and part within the window
    await ok(approver, `/ops/requests/${s.result.requestId}/approval`, { approvedQty: quantity, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate test request for another vehicle' });
  else { expect(first.status, JSON.stringify(first.body)).toBe(200); await projected(approver, first.body.operationId); }
  return s.result.requestId as string;
}

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'sod-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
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
  for (const part of ['SP-001', 'SP-002']) expect((await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' })).status).toBe(200);
  await db.query("UPDATE parts SET serialized = true WHERE part_id = 'SP-002'");
  await ok('wh', '/ops/inventory/opening-stock', { partId: 'SP-001', locationId: 'LOC-CW', onHand: 10, source: 'Physical count 15 Dec 2026 (synthetic)' }, 201);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

/** Admin moves the account to another Operations role; its old token stops working, so it signs in again. */
async function moveTo(who: string, userId: string, email: string, role: string) {
  const users = (await get('admin', '/ops/admin/users')).body.items as { id: string; version: number }[];
  const r = await request(app).patch(`/api/v1/ops/admin/users/${userId}`).set(as('admin')).set('Idempotency-Key', key()).send({ roles: [role], version: users.find(u => u.id === userId)!.version });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await login(who, email, 'ops');
}
const ids = async (who: string, path: string, field: string) => ((await get(who, path)).body.items as Record<string, string>[]).map(x => x[field]);

describe('WA-08: request, shipment, discrepancy and serial visibility per Operations role', () => {
  let waiting = ''; let rejected = ''; let stocked = ''; let short = ''; let outbound = ''; let outboundDsc = '';

  beforeAll(async () => {
    waiting = (await ok('unit', '/unit/requests', { partId: 'SP-001', quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }, 201)).result.requestId;
    rejected = (await ok('unit', '/unit/requests', { partId: 'SP-001', quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }, 201)).result.requestId;
    await ok('mgt', `/ops/requests/${rejected}/rejection`, { reason: 'Not needed this month, ask again later' });
    stocked = await shortRequest(4);                          // covered by stock: no purchase need
    short = await shortRequest(2, 'SP-002');                  // no stock: a purchase need
    outbound = (await ok('wh', '/ops/shipments', { requestId: stocked, qty: 4 }, 201)).result.shipmentId;
    await ok('wh', `/ops/shipments/${outbound}/carrier`, { carrierId: 'CAR-1' });
    await ok('car1', `/delivery/assignments/${outbound}/response`, { accept: true });
    for (const event of ['PickedUp', 'InTransit', 'Delivered']) await ok('car1', `/delivery/assignments/${outbound}/transport`, { event });
    await ok('rcv', `/unit/shipments/${outbound}/receipts`, { acceptedQty: 3, shortageQty: 1, final: true, note: 'One unit missing from the closed box on arrival' }, 201);
    outboundDsc = (await ids('mgt', '/ops/discrepancies?direction=outbound', 'discrepancyId'))[0];
  }, 30_000);

  it('the request list and each detail follow the matrix; out of scope is 404, whatever filter is used', async () => {
    const all = [waiting, rejected, stocked, short];
    const visible: Record<string, string[]> = { mgt: all, wh: [stocked, short], proc: [short] };
    for (const [who, seen] of Object.entries(visible)) {
      for (const filter of ['', '?unitId=LOC-DS', '?partId=SP-001&partId=SP-002', '?status=Submitted']) {
        const listed = await ids(who, `/ops/requests${filter}`, 'requestId');
        expect(listed.filter(x => !seen.includes(x)), `${who} ${filter}`).toEqual([]);
      }
      expect((await ids(who, '/ops/requests', 'requestId')).sort(), who).toEqual([...seen].sort());
      for (const id of all) expect((await get(who, `/ops/requests/${id}`)).status, `${who} ${id}`).toBe(seen.includes(id) ? 200 : 404);
    }
    for (const who of ['admin', 'unit', 'sup1', 'car1']) expect((await get(who, '/ops/requests')).status, who).toBe(403);
  });

  it('the warehouse cannot dispatch a request it may not see: 404, with nothing on the ledger', async () => {
    const before = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM operations')).rows[0].n;
    expect((await post('wh', '/ops/shipments', { requestId: waiting, qty: 1 })).status).toBe(404);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM operations')).rows[0].n).toBe(before);
  });

  it('Procurement reads no outbound shipment or discrepancy', async () => {
    expect((await get('proc', '/ops/shipments')).status).toBe(403);
    expect((await get('proc', `/ops/shipments/${outbound}`)).status).toBe(403);
    expect(outboundDsc).toBeTruthy();
    expect((await get('proc', `/ops/discrepancies/${outboundDsc}`)).status).toBe(404);
    for (const filter of ['', '?direction=outbound', '?status=open']) expect(await ids('proc', `/ops/discrepancies${filter}`, 'discrepancyId'), filter).toEqual([]);
    expect((await get('mgt', `/ops/discrepancies/${outboundDsc}`)).status).toBe(200);
  });

  it('Procurement follows its order to the inbound shipment and discrepancy, without serial numbers; the warehouse still sees them', async () => {
    const needId = await needOf(short);
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });
    const poId = (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-002', needs: [{ needId, qty: 2 }], expectedDate: '2027-01-20' }, 201)).result.poId;
    await ok('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true });
    const inbound = (await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 2, serials: ['VIS-1', 'VIS-2'] }, 201)).result.shipmentId;
    await ok('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 1, damagedQty: 1, acceptedSerials: ['VIS-1'], damagedSerials: ['VIS-2'], final: true, note: 'Casing of one unit cracked in the box' }, 201);
    const proc = await get('proc', `/ops/inbound-shipments/${inbound}`);
    expect(proc.status).toBe(200); expect(proc.body.receipts).toHaveLength(1); expect(JSON.stringify(proc.body)).not.toMatch(/VIS-/);
    expect(JSON.stringify((await get('wh', `/ops/inbound-shipments/${inbound}`)).body)).toMatch(/VIS-1/);
    const dsc = (await ids('proc', '/ops/discrepancies', 'discrepancyId'));
    expect(dsc).toHaveLength(1);
    const d = await get('proc', `/ops/discrepancies/${dsc[0]}`);
    expect(d.status).toBe(200); expect(JSON.stringify(d.body)).not.toMatch(/VIS-/);
    expect(JSON.stringify((await get('mgt', `/ops/discrepancies/${dsc[0]}`)).body)).toMatch(/VIS-2/);
    const detail = (await get('proc', `/ops/requests/${short}`)).body;
    expect(detail.shipments).toEqual([]);
  });
});

describe('WA-01, WA-02: one account after a role change', () => {
  it('a manager who approved a request is moved to Warehouse and cannot dispatch it; another warehouse account can', async () => {
    const requestId = await shortRequest(1, 'SP-001', 'mgt2');
    await moveTo('mgt2w', 'USR-MGT-2', 'management2@wethaq.demo', 'Warehouse');
    const r = await post('mgt2w', '/ops/shipments', { requestId, qty: 1 });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'SOD_VIOLATION', recordedOnLedger: true });
    expect((await get('mgt', `/ops/requests/${requestId}`)).body.quantities).toMatchObject({ reserved: 1 });
    await ok('wh', '/ops/shipments', { requestId, qty: 1 }, 201);
  });

  it('a warehouse account that raised a need is moved to Procurement and cannot order it; another Procurement account can', async () => {
    await account('USR-WH-2', 'Second Keeper', 'keeper2@wethaq.demo', 'Warehouse', 'ops');
    await login('wh2', 'keeper2@wethaq.demo', 'ops');
    const needId = (await ok('wh2', '/ops/purchase-needs', { partId: 'SP-001', qty: 3, reason: 'Stock below the level agreed for the season' }, 201)).result.needId;
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });
    await moveTo('wh2p', 'USR-WH-2', 'keeper2@wethaq.demo', 'Procurement');
    const order = { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 3 }], expectedDate: '2027-01-20' };
    const r = await post('wh2p', '/ops/purchase-orders', order);
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'SOD_VIOLATION', recordedOnLedger: true });
    expect((await need(needId)).status).toBe('Approved');
    await ok('proc', '/ops/purchase-orders', order, 201);
  });
});
