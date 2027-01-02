// Closed-loop exceptions that no earlier test followed to the end (review of 2 Jan 2027): a purchase that Management rejects
// while the shortage stays, a request cancelled after its supply was ordered, and a repeated receipt.
// Local supply ledger (the real WethaqSupply code in-process) and PGlite: never Fabric evidence; step S20 runs them on Fabric.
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
import { contentCheck } from '../src/gp2/contentCheck.js';
import { verifyTypedProjection } from '../src/gp2/projection.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
identities.set('wq-delivery-CAR-2', { ...identities.get('wq-delivery-CAR-1')!, name: 'wq-delivery-CAR-2', scopeValue: 'CAR-2' });   // a second carrier, in this test only
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger; let projector: ReturnType<typeof startProjector>;
const tok: Record<string, string> = {};
const portalOf: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `loop-key-${++n}-${Date.now()}`;
const NOTE = 'Checked against the purchase file today';

const post = (who: string, path: string, body: unknown, k = key()) => request(app).post(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', k).send(body as object);
const stock = async () => ((await get('wh', '/ops/inventory')).body.items as Record<string, number | string>[]).find(x => x.partId === 'SP-001' && x.locationId === 'LOC-CW')!;
const request_ = async (id: string) => (await get('mgt', `/ops/requests/${id}`)).body;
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
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'loop-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  await db.query(`INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Gulf Aero Parts (demo)', 'wq-supplier-SUP-1')`);
  await db.query(`INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-1', 'Riyadh Freight (demo)', 'wq-delivery-CAR-1')`);
  await account('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', 'Management', 'ops');
  await account('USR-PROC-1', 'Procurement Officer', 'procurement@wethaq.demo', 'Procurement', 'ops');
  await account('USR-SUP-1', 'Supplier One', 'supplier1@wethaq.demo', 'Supplier', 'supplier', { supplierId: 'SUP-1' });
  await account('USR-RCV-DS', 'Unit Receiver DS', 'receiver.ds@wethaq.demo', 'Receiver', 'unit', { locationId: 'LOC-DS' });
  await db.query(`INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-2', 'Najd Parts (demo)', 'wq-supplier-SUP-2')`);
  await db.query(`INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-2', 'Najd Freight (demo)', 'wq-delivery-CAR-2')`);
  await account('USR-SUP-2', 'Supplier Two', 'supplier2@wethaq.demo', 'Supplier', 'supplier', { supplierId: 'SUP-2' });
  await account('USR-CAR-2', 'Carrier Two', 'carrier2@wethaq.demo', 'Delivery', 'delivery', { carrierId: 'CAR-2' });
  await account('USR-CAR-1', 'Carrier One', 'carrier1@wethaq.demo', 'Delivery', 'delivery', { carrierId: 'CAR-1' });
  for (const [who, email, portal] of [['admin', 'admin@wethaq.demo', 'ops'], ['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'],
    ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit'], ['rcv', 'receiver.ds@wethaq.demo', 'unit'],
    ['sup1', 'supplier1@wethaq.demo', 'supplier'], ['car1', 'carrier1@wethaq.demo', 'delivery'],
    ['sup2', 'supplier2@wethaq.demo', 'supplier'], ['car2', 'carrier2@wethaq.demo', 'delivery']]) await login(who, email, portal);
  expect((await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' })).status).toBe(200);
  for (const part of ['SP-001']) expect((await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' })).status).toBe(200);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

/** Order an approved need, accept it and ship it all; returns the order and the inbound shipment. */
async function supplyNeed(needId: string, qty: number) {
  const poId = (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty }], expectedDate: '2027-01-20' }, 201)).result.poId as string;
  await ok('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true });
  return { poId, inbound: (await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty }, 201)).result.shipmentId as string };
}
const needsOf = async (requestId: string) => ((await get('mgt', '/ops/purchase-needs')).body.items as { requestId: string; needId: string; status: string }[]).filter(x => x.requestId === requestId);

describe('a rejected purchase while the shortage stays', () => {
  it('the request keeps waiting, nothing is ordered or raised again by itself, and a person can still close the loop with a new need', async () => {
    const requestId = await shortRequest(4);
    const first = await needOf(requestId);
    await ok('mgt', `/ops/purchase-needs/${first}/decision`, { approve: false, reason: 'Budget of this month is used, ask again later' });
    expect((await need(first)).status).toBe('Rejected');
    expect((await request_(requestId)).quantities).toMatchObject({ unallocated: 4, reserved: 0 });       // the shortage is still visible
    expect(await stock()).toMatchObject({ shortfall: 4, onOrder: 0 });
    expect(await needsOf(requestId)).toHaveLength(1);                                                    // no automatic second need
    const order = await post('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: first, qty: 4 }], expectedDate: '2027-01-20' });
    expect(order.status).toBeGreaterThanOrEqual(400);                                                    // the decision stands
    expect(await stock()).toMatchObject({ shortfall: 4, onOrder: 0 });

    const second = (await ok('wh', '/ops/purchase-needs', { partId: 'SP-001', qty: 4, reason: 'The unit still waits for the four parts of its request' }, 201)).result.needId;
    await ok('mgt', `/ops/purchase-needs/${second}/decision`, { approve: true, reason: NOTE });
    const { inbound } = await supplyNeed(second, 4);
    expect(await stock()).toMatchObject({ shortfall: 4, onOrder: 4, onHand: 0 });                        // ordered is not in stock
    const k = key();
    const once = await post('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 4 }, k);
    expect(once.status).toBe(201); await projected('wh', once.body.operationId);
    const again = await post('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 4 }, k);  // the same click twice
    expect(again.body.operationId).toBe(once.body.operationId);
    const extra = await post('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 4 });     // a second receipt of the same goods
    expect(extra.status).toBeGreaterThanOrEqual(400);
    expect(await stock()).toMatchObject({ onHand: 4, reserved: 4, shortfall: 0, onOrder: 0 });
    expect((await request_(requestId)).quantities).toMatchObject({ unallocated: 0, reserved: 4 });        // FIFO served the waiting request
    expect((await need(first)).status).toBe('Rejected');
    expect((await need(second)).status).toBe('Closed – Fulfilled');
  });
});

describe('a request cancelled after its supply was ordered', () => {
  it('the order stays open, the goods become available stock, and the next request uses them without another purchase', async () => {
    const before = await stock() as { onHand: number; reserved: number };
    const requestId = await shortRequest(3);
    const needId = await needOf(requestId);
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });
    const { poId, inbound } = await supplyNeed(needId, 3);
    await ok('unit', `/unit/requests/${requestId}/cancellation-requests`, { quantity: 3, reason: 'The vehicles were sent to another workshop' }, 201);
    await ok('mgt', `/ops/requests/${requestId}/cancellation-decision`, { approve: true, reason: 'Confirmed with the unit by telephone' });
    expect(await request_(requestId)).toMatchObject({ status: 'Cancelled', quantities: { unallocated: 0, cancelled: 3 } });
    expect(await stock()).toMatchObject({ shortfall: 0, onOrder: 3, onHand: before.onHand });
    await ok('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 3 }, 201);
    expect(await stock()).toMatchObject({ onHand: before.onHand + 3, reserved: before.reserved, available: before.onHand + 3 - before.reserved, onOrder: 0 });
    expect((await get('mgt', `/ops/purchase-orders/${poId}`)).body.status).toBe('Closed');
    const next = await shortRequest(2);
    expect((await request_(next)).quantities).toMatchObject({ reserved: 2, unallocated: 0 });
    expect(await needsOf(next)).toHaveLength(0);
  });
});

const late = '2026-12-20';                                                       // a delivery date that has passed
const issueFor = async (needId: string, qty: number, supplierId = 'SUP-1', expectedDate = '2099-01-20') =>
  (await ok('proc', '/ops/purchase-orders', { supplierId, partId: 'SP-001', needs: [{ needId, qty }], expectedDate }, 201)).result.poId as string;
const poOf = async (id: string) => (await get('proc', `/ops/purchase-orders/${id}`)).body;
const withdraw = (who: string, id: string, qty: number, k = key()) => post(who, `/ops/purchase-orders/${id}/withdrawal`, { qty, reason: 'No answer after three calls and two messages' }, k);

describe('an order the supplier never answers (WA-13)', () => {
  it('is withdrawn once, its quantity is ordered from another supplier, and the request is served', async () => {
    const free = Number((await stock()).available);
    const requestId = await shortRequest(free + 5);
    const needId = await needOf(requestId);
    await ok('mgt2', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });
    const poId = await issueFor(needId, 5);
    expect((await stock()).onOrder).toBe(5);
    for (const who of ['mgt', 'wh', 'sup1', 'unit']) expect([403, 404]).toContain((await withdraw(who, poId, 5)).status);
    expect((await post('proc', `/ops/purchase-orders/${poId}/withdrawal`, { qty: 5, reason: 'short' })).status).toBe(422);
    const stale = await withdraw('proc', poId, 4);
    expect(stale.status, JSON.stringify(stale.body)).toBe(409); expect(stale.body.error).toMatchObject({ rule: 'QuantityChanged', recordedOnLedger: true });
    const k = key(); const once = await withdraw('proc', poId, 5, k);
    expect(once.status, JSON.stringify(once.body)).toBe(200); await projected('proc', once.body.operationId);
    expect((await withdraw('proc', poId, 5, k)).body.operationId).toBe(once.body.operationId);                 // the same click twice
    expect(await poOf(poId)).toMatchObject({ status: 'Withdrawn', open: 0, quantities: { withdrawn: 5, unshipped: 0 }, withdrawals: [{ qty: 5, supplierAccepted: false, reason: 'No answer after three calls and two messages', by: 'Procurement Officer' }] });
    const seen = (await get('sup1', `/supplier/purchase-orders/${poId}`)).body;
    expect(seen.withdrawals).toEqual([{ qty: 5, supplierAccepted: false, expectedDate: '2099-01-20', at: expect.any(String) }]);          // neither who nor why
    expect((await post('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true })).body.error?.rule).toBe('InvalidState');          // the late answer
    expect(await need(needId)).toMatchObject({ status: 'Approved', quantities: { unordered: 5, onOrder: 0 } });
    expect((await stock()).onOrder).toBe(0);

    const second = await issueFor(needId, 5, 'SUP-2');
    expect((await post('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 5 }], expectedDate: '2099-01-20' })).status).toBeGreaterThanOrEqual(400);   // never ordered twice
    await ok('sup2', `/supplier/purchase-orders/${second}/response`, { accept: true });
    const inbound = (await ok('sup2', `/supplier/purchase-orders/${second}/shipments`, { qty: 5 }, 201)).result.shipmentId;
    await ok('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 5 }, 201);
    expect((await request_(requestId)).quantities).toMatchObject({ unallocated: 0, reserved: free + 5 });
  });

  it('an accepted order waits for its date; then only what never shipped is taken back', async () => {
    const needId = (await ok('wh', '/ops/purchase-needs', { partId: 'SP-001', qty: 6, reason: 'Stock for the planned maintenance week' }, 201)).result.needId;
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });
    const early = await issueFor(needId, 2); await ok('sup1', `/supplier/purchase-orders/${early}/response`, { accept: true });
    const no = await withdraw('proc', early, 2);
    expect(no.status).toBe(422); expect(no.body.error?.rule).toBe('DeliveryDateNotPassed');
    const poId = await issueFor(needId, 4, 'SUP-1', late); await ok('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true });
    const inbound = (await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 1 }, 201)).result.shipmentId;
    expect((await withdraw('proc', poId, 4)).body.error?.rule).toBe('QuantityChanged');
    const done = await withdraw('proc', poId, 3); expect(done.status).toBe(200); await projected('proc', done.body.operationId);
    expect(await poOf(poId)).toMatchObject({ status: 'Shipped', quantities: { inTransit: 1, withdrawn: 3, unshipped: 0 } });
    await ok('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 1 }, 201);
    expect((await poOf(poId)).status).toBe('Closed');
    expect(await need(needId)).toMatchObject({ quantities: { unordered: 3, onOrder: 2, delivered: 1 } });
  });
});

describe('a carrier that accepts and never comes (WA-14)', () => {
  it('is released, another carrier delivers, and the first one sees and records nothing more', async () => {
    const requestId = await shortRequest(1);
    const shipmentId = (await ok('wh', '/ops/shipments', { requestId, qty: 1, carrierId: 'CAR-1' }, 201)).result.shipmentId as string;
    const release = (who: string, carrierId = 'CAR-1') => post(who, `/ops/shipments/${shipmentId}/carrier-release`, { carrierId, reason: 'The truck did not come for two days' });
    expect((await release('wh')).body.error?.rule).toBe('InvalidState');                                              // not accepted: just assign another
    await ok('car1', `/delivery/assignments/${shipmentId}/response`, { accept: true });
    await ok('car1', `/delivery/assignments/${shipmentId}/transport`, { event: 'Issue', note: 'The truck is in the workshop today' });
    expect((await post('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-2' })).body.error?.rule).toBe('InvalidState');   // the dead end of WA-14
    for (const who of ['mgt', 'proc', 'car1', 'unit']) expect([403, 404]).toContain((await release(who)).status);
    expect((await release('wh', 'CAR-2')).status).toBe(409);
    const before = await request_(requestId);
    const done = await release('wh'); expect(done.status, JSON.stringify(done.body)).toBe(200); await projected('wh', done.body.operationId);
    expect((await request_(requestId)).quantities).toEqual(before.quantities);
    const ops = (await get('wh', `/ops/shipments/${shipmentId}`)).body;
    expect(ops).toMatchObject({ status: 'Created', carrierId: null, carrierAccepted: false, transport: [], carrierReleases: [{ carrierId: 'CAR-1', reason: 'The truck did not come for two days', notes: 1 }] });
    expect((await post('car1', `/delivery/assignments/${shipmentId}/transport`, { event: 'PickedUp' })).status).toBe(404);
    expect((await get('car1', '/delivery/assignments')).body.items.map((x: { shipmentId: string }) => x.shipmentId)).not.toContain(shipmentId);
    await ok('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-2' });
    await ok('car2', `/delivery/assignments/${shipmentId}/response`, { accept: true });
    expect(JSON.stringify((await get('car2', `/delivery/assignments/${shipmentId}`)).body)).not.toMatch(/CAR-1|Issue|workshop/);
    for (const event of ['PickedUp', 'InTransit', 'Delivered']) await ok('car2', `/delivery/assignments/${shipmentId}/transport`, { event });
    expect((await release('wh', 'CAR-2')).body.error?.rule).toBe('InvalidState');                                     // collected: no way back here
    await ok('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 1 }, 201);
    expect((await request_(requestId)).status).toBe('Closed – Fulfilled');
  });

  it('the database equals the ledger, and a full replay finds no difference', async () => {
    const report = await rebuild(db, supply);
    expect(report.keys).toBeGreaterThan(0);
    expect(report).toMatchObject({ differences: [], typedDifferences: [] });
    expect((await contentCheck(db, supply, { serialPepper: null })).differences).toEqual([]);   // WA-68: withdrawals and releases too
  });
});
