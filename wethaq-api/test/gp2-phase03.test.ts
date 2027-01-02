// Phase 03 API (P3-02..P3-10): needs, purchase orders, the supplier portal, inbound receipt and discrepancies on the
// local supply ledger (the real WethaqSupply code in-process, never Fabric evidence) and PGlite, with the projector
// running. The E2E-P3 path through the API, the supplier scope (another supplier gets 404), the role checks, a
// decline that makes the need orderable again, serials with a SerialMismatch, the typed projection and the per-block check.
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
import { contentCheck } from '../src/gp2/contentCheck.js';
import { verifyTypedProjection } from '../src/gp2/projection.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { textCommitmentHash } from '../src/gp2/textCommitment.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger; let projector: ReturnType<typeof startProjector>;
const tok: Record<string, string> = {};
const portalOf: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `p03-key-${++n}-${Date.now()}`;
const NOTE = 'Checked against the purchase file today';
async function commitmentFor(refId: string, field: string, text: string, operationId: string) {
  const row = (await db.query<{ text_hash: string; commitment_nonce: string | null }>('SELECT text_hash, commitment_nonce FROM gp2_content WHERE ref_id = $1 AND field = $2 AND text = $3 AND operation_id = $4', [refId, field, text, operationId])).rows[0];
  expect(row.commitment_nonce).toMatch(/^[0-9a-f]{64}$/);
  expect(row.text_hash).toBe(textCommitmentHash(text, row.commitment_nonce));
  expect(row.text_hash).not.toBe(textCommitmentHash(text));
  return row.text_hash;
}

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
const need = async (id: string) => (await get('proc', `/ops/purchase-needs/${id}`)).body;
const po = async (id: string) => (await get('proc', `/ops/purchase-orders/${id}`)).body;
const inventory = async (partId: string) => (await get('wh', '/ops/inventory')).body.items.find((x: { partId: string }) => x.partId === partId);

async function account(userId: string, name: string, email: string, role: string, portal: string, supplierId?: string) {
  const mgt = (await db.query<{ password_hash: string; org_id: string; role_id: string }>("SELECT password_hash, org_id, role_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0];
  await db.transaction(async q => {
    await q.query('INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, supplier_id) VALUES ($1, $2, $3, $4, $5, $6, true, $7)',
      [userId, name, email, mgt.password_hash, mgt.role_id, mgt.org_id, supplierId ?? null]);
    await q.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
    await q.query('UPDATE users SET portal = $2 WHERE user_id = $1', [userId, portal]);
    await q.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [userId, role]);
  });
}

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'p03-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  await db.query(`INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Gulf Aero Parts (demo)', 'wq-supplier-SUP-1'), ('SUP-2', 'Najd Defence Supply (demo)', 'wq-supplier-SUP-2')`);
  await account('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', 'Management', 'ops');
  await account('USR-PROC-1', 'Procurement Officer', 'procurement@wethaq.demo', 'Procurement', 'ops');
  await account('USR-SUP-1', 'Supplier One', 'supplier1@wethaq.demo', 'Supplier', 'supplier', 'SUP-1');
  await account('USR-SUP-2', 'Supplier Two', 'supplier2@wethaq.demo', 'Supplier', 'supplier', 'SUP-2');
  for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'],
    ['proc', 'procurement@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit'], ['sup1', 'supplier1@wethaq.demo', 'supplier'], ['sup2', 'supplier2@wethaq.demo', 'supplier']]) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
    expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
    tok[who] = res.body.token; portalOf[who] = portal;
  }
  expect((await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' })).status).toBe(200);
  for (const part of ['SP-001', 'SP-002']) expect((await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' })).status).toBe(200);
  await db.query("UPDATE parts SET serialized = true WHERE part_id = 'SP-002'");
  await ok('wh', '/ops/inventory/opening-stock', { partId: 'SP-001', locationId: 'LOC-CW', onHand: 4, source: 'Physical count 15 Dec 2026 (synthetic)' }, 201);
  await ok('wh', '/ops/inventory/opening-stock', { partId: 'SP-002', locationId: 'LOC-CW', onHand: 1, serials: ['S2-OPEN'], source: 'Physical count 15 Dec 2026 (synthetic)' }, 201);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

describe('E2E-P3 through the API: shortfall -> need -> order -> supplier -> receipt -> FIFO -> Replace -> Closed', () => {
  let requestId = ''; let needId = ''; let poId = ''; let firstShipment = ''; let damagedId = '';

  it('approval leaves a shortfall of 6 with a system need; the same manager approves it (DBC-33, F-03)', async () => {
    const s = await ok('unit', '/unit/requests', { partId: 'SP-001', quantity: 10, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Planned maintenance of two vehicles this week' }, 201);
    requestId = s.result.requestId;
    await ok('mgt', `/ops/requests/${requestId}/approval`, { approvedQty: 10 });
    const needs = (await get('proc', '/ops/purchase-needs')).body.items;
    needId = needs.find((x: { requestId: string }) => x.requestId === requestId).needId;
    expect(await need(needId)).toMatchObject({ qty: 6, status: 'Raised', source: 'shortfall', coverage: { shortfall: 6, onOrder: 0, uncovered: 6 } });
    expect(await need(needId)).toMatchObject({ raisedBy: 'System', triggeredBy: expect.any(String) });
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });   // was SOD_VIOLATION before DBC-33
    expect(await need(needId)).toMatchObject({ status: 'Approved', coverage: { orderableNow: 6 } });
  });

  it('only Procurement issues the order (Management 403); more than uncovered is NeedNoLongerRequired; 6 to SUP-1 is Issued', async () => {
    const body = { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 6 }], expectedDate: '2027-01-20' };
    expect((await post('mgt', '/ops/purchase-orders', body)).status).toBe(403);
    const over = await post('proc', '/ops/purchase-orders', { ...body, needs: [{ needId, qty: 7 }] });
    expect(over.status).toBe(422); expect(over.body.error.code).toBe('QTY_EXCEEDS_UNORDERED');
    const issued = await ok('proc', '/ops/purchase-orders', body, 201);
    poId = issued.result.poId;
    expect(await po(poId)).toMatchObject({ status: 'Issued', ordered: 6, quantities: { unshipped: 6 }, links: [{ needId, qty: 6, open: 6 }] });
    expect(await need(needId)).toMatchObject({ status: 'Ordered', quantities: { unordered: 0, onOrder: 6 }, coverage: { onOrder: 6, uncovered: 0 } });
    expect(await inventory('SP-001')).toMatchObject({ onOrder: 6, shortfall: 6 });
    const directory = (await get('proc','/ops/suppliers')).body.items;
    expect(directory.find((s:any)=>s.supplierId==='SUP-1')).toMatchObject({openOrders:1,lastActivity:expect.any(String)});
    expect(directory.find((s:any)=>s.supplierId==='SUP-2')).toMatchObject({openOrders:0,lastActivity:null});
  });

  it('another supplier gets 404 for the order, its response and its shipment (CT-17-1); the supplier sees no needs or requests', async () => {
    expect((await get('sup2', `/supplier/purchase-orders/${poId}`)).status).toBe(404);
    expect((await post('sup2', `/supplier/purchase-orders/${poId}/response`, { accept: true })).status).toBe(404);
    expect((await post('sup2', `/supplier/purchase-orders/${poId}/shipments`, { qty: 1 })).status).toBe(404);
    expect((await get('sup2', '/supplier/purchase-orders')).body.items).toEqual([]);
    const own = (await get('sup1', `/supplier/purchase-orders/${poId}`)).body;
    expect(own).toMatchObject({ poId, status: 'Issued' });
    expect(own.links).toBeUndefined(); expect(own.issuedBy).toBeUndefined();
    // a supplier token cannot use the operations portal, and Warehouse cannot use the supplier portal
    expect((await get('sup1', '/ops/purchase-orders')).status).toBe(403);
    expect((await post('wh', `/supplier/purchase-orders/${poId}/response`, { accept: true })).status).toBe(403);
  });

  it('shipping before acceptance is InvalidState; SUP-1 accepts and ships 6 (inbound shipment In Transit, no carrier)', async () => {
    const early = await post('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 6 });
    expect(early.status).toBe(409);
    await ok('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true });
    const shipped = await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 6 }, 201);
    firstShipment = shipped.result.shipmentId;
    expect(await po(poId)).toMatchObject({ status: 'Shipped', quantities: { unshipped: 0, inTransit: 6 }, history: { shipped: 6 } });
    expect((await get('wh', `/ops/inbound-shipments/${firstShipment}`)).body).toMatchObject({ status: 'In Transit', awaiting: 6, supplierId: 'SUP-1', nextReceiptNo: 1 });
    expect((await get('sup1', '/supplier/shipments')).body.items.map((x: { shipmentId: string }) => x.shipmentId)).toContain(firstShipment);
  });

  it('Warehouse receives 5 + 1 damaged: FIFO gives the 5 to the request, 1 quarantined with a Damaged discrepancy; the supplier cannot receive', async () => {
    expect((await post('sup1', `/ops/inbound-shipments/${firstShipment}/receipts`, { acceptedQty: 6 })).status).toBe(403);
    const r = await ok('wh', `/ops/inbound-shipments/${firstShipment}/receipts`, { acceptedQty: 5, damagedQty: 1, note: 'One unit arrived with a cracked housing' }, 201);
    damagedId = r.result.discrepancyIds[0];
    expect(r.result).toMatchObject({ accepted: 5, damaged: 1, shipmentStatus: 'Received', poStatus: 'Shipped' });
    expect((await get('mgt', `/ops/requests/${requestId}`)).body).toMatchObject({ status: 'Partially Reserved', quantities: { reserved: 9, unallocated: 1 } });
    expect(await inventory('SP-001')).toMatchObject({ onHand: 9, reserved: 9, quarantined: 1, onOrder: 1, shortfall: 1 });
    expect(await po(poId)).toMatchObject({ quantities: { inTransit: 0, disputed: 1, accepted: 5 }, history: { rejected: 1 } });
    expect(await need(needId)).toMatchObject({ quantities: { onOrder: 1, delivered: 5 } });
    const d = (await get('mgt', `/ops/discrepancies/${damagedId}`)).body;
    expect(d).toMatchObject({ type: 'Damaged', qty: 1, open: 1, status: 'Open', reason: 'One unit arrived with a cracked housing', allowedResolutions: ['Found', 'Replace', 'CloseShort'] });
    const again = await post('wh', `/ops/inbound-shipments/${firstShipment}/receipts`, { acceptedQty: 1, receiptNo: 1 });
    expect(again.status).toBe(409);
  });

  it('Replace needs a disposition, then the supplier ships 1 more and the receipt closes everything: PO Closed, need Closed – Fulfilled, request reserved 10', async () => {
    const noDisp = await post('mgt', `/ops/discrepancies/${damagedId}/resolution`, { resolution: 'Replace', qty: 1, decision: 'Supplier replaces the cracked unit' });
    expect(noDisp.status).toBe(422);
    const wrong = await post('mgt', `/ops/discrepancies/${damagedId}/resolution`, { resolution: 'Settle', qty: 1, decision: 'Supplier replaces the cracked unit', disposition: 'Returned to the supplier with the replacement' });
    expect(wrong.status).toBe(422); expect(wrong.body.error.code).toBe('RESOLUTION_NOT_ALLOWED');
    await ok('mgt', `/ops/discrepancies/${damagedId}/resolution`, { resolution: 'Replace', qty: 1, decision: 'Supplier replaces the cracked unit', disposition: 'Returned to the supplier with the replacement' });
    expect(await po(poId)).toMatchObject({ status: 'Partially Shipped', quantities: { unshipped: 1, disputed: 0 }, history: { replaced: 1 } });
    expect(await inventory('SP-001')).toMatchObject({ quarantined: 0, onOrder: 1 });
    const s2 = await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 1 }, 201);
    await ok('wh', `/ops/inbound-shipments/${s2.result.shipmentId}/receipts`, { acceptedQty: 1 }, 201);
    expect(await po(poId)).toMatchObject({ status: 'Closed', open: 0, quantities: { accepted: 6 }, history: { shipped: 7, rejected: 1, replaced: 1 } });
    expect((await get('proc','/ops/suppliers')).body.items.find((s:any)=>s.supplierId==='SUP-1')).toMatchObject({openOrders:0,lastActivity:expect.any(String)});
    expect(await need(needId)).toMatchObject({ status: 'Closed – Fulfilled', quantities: { delivered: 6, onOrder: 0 } });
    expect((await get('mgt', `/ops/requests/${requestId}`)).body).toMatchObject({ status: 'Reserved', quantities: { reserved: 10, unallocated: 0 } });
    expect(await inventory('SP-001')).toMatchObject({ onHand: 10, reserved: 10, onOrder: 0, shortfall: 0 });
    expect((await get('mgt', `/ops/discrepancies/${damagedId}`)).body).toMatchObject({ status: 'Resolved', lastResolution: 'Replace' });
  });
});

describe('decline, manual needs and serials', () => {
  it('a manual need (Warehouse) declined by the supplier is orderable again and goes to another supplier (CT-PN-1)', async () => {
    const raised = await ok('wh', '/ops/purchase-needs', { partId: 'SP-001', qty: 3, reason: 'Safety stock for the next exercise' }, 201);
    const id = raised.result.needId;
    expect((await post('proc', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: NOTE })).status).toBe(403);
    await ok('mgt', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: NOTE });
    const first = (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-2', partId: 'SP-001', needs: [{ needId: id, qty: 3 }], expectedDate: '2027-02-01' }, 201)).result.poId;
    expect((await post('sup2', `/supplier/purchase-orders/${first}/response`, { accept: false })).status).toBe(422);   // a decline needs a reason
    await ok('sup2', `/supplier/purchase-orders/${first}/response`, { accept: false, reason: 'No production slot before March' });
    expect(await po(first)).toMatchObject({ status: 'Declined', quantities: { declined: 3 }, links: [{ needId: id, returned: 3 }] });
    expect(await need(id)).toMatchObject({ status: 'Approved', quantities: { unordered: 3, onOrder: 0 } });
    expect((await inventory('SP-001')).onOrder).toBe(0);
    // a manual need cannot be closed as Covered (CT-PN-8)
    const covered = await post('proc', `/ops/purchase-needs/${id}/purchase-rejection`, { reason: 'Covered', note: NOTE });
    expect(covered.status).toBe(422); expect(covered.body.error.code).toBe('COVERED_NOT_ALLOWED');
    await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: id, qty: 3 }], expectedDate: '2027-02-10' }, 201);
    expect(await need(id)).toMatchObject({ status: 'Ordered', quantities: { onOrder: 3 } });
    // nothing left to order: a purchase rejection is InvalidState
    expect((await post('proc', `/ops/purchase-needs/${id}/purchase-rejection`, { reason: 'Rejected', note: NOTE })).status).toBe(409);
  });

  it('serialized: ship 2 with serials, receive 1 + final -> one SerialMismatch with the missing serial; Found by serial puts it in stock', async () => {
    const id = (await ok('wh', '/ops/purchase-needs', { partId: 'SP-002', qty: 2, reason: 'Replacement units for the radar sets' }, 201)).result.needId;
    await ok('mgt', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: NOTE });
    const poId = (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-002', needs: [{ needId: id, qty: 2 }], expectedDate: '2027-02-01' }, 201)).result.poId;
    await ok('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true });
    expect((await post('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 2 })).status).toBe(400);
    const dup = await post('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 2, serials: ['S2-OPEN', 'S2-NEW-1'] });
    expect(dup.status).toBe(422); expect(dup.body.error.code).toBe('DUPLICATE_SERIAL');
    const shp = (await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 2, serials: ['S2-A', 'S2-B'] }, 201)).result.shipmentId;
    const notOurs = await post('wh', `/ops/inbound-shipments/${shp}/receipts`, { acceptedQty: 1, acceptedSerials: ['S2-OPEN'] });
    expect(notOurs.status).toBe(422); expect(notOurs.body.error.code).toBe('SERIAL_NOT_IN_SHIPMENT');
    const r = await ok('wh', `/ops/inbound-shipments/${shp}/receipts`, { acceptedQty: 1, acceptedSerials: ['S2-A'], final: true, note: 'Second unit not in the crate' }, 201);
    expect(r.result).toMatchObject({ accepted: 1, shortage: 1, shipmentStatus: 'Received' });
    const dsc = r.result.discrepancyIds[0];
    const d = (await get('mgt', `/ops/discrepancies/${dsc}`)).body;
    expect(d).toMatchObject({ type: 'SerialMismatch', qty: 1, expectedSerials: [{ serialNo: 'S2-B', resolved: false }] });
    const ship = (await get('wh', `/ops/inbound-shipments/${shp}`)).body;
    expect(ship.serials).toEqual(expect.arrayContaining([expect.objectContaining({ serialNo: 'S2-A', status: 'In Stock' }), expect.objectContaining({ serialNo: 'S2-B', status: 'Held' })]));
    const wrongSerial = await post('mgt', `/ops/discrepancies/${dsc}/resolution`, { resolution: 'Found', qty: 1, serials: ['S2-A'], decision: 'Found in the second crate later' });
    expect(wrongSerial.status).toBe(422); expect(wrongSerial.body.error.code).toBe('RESOLUTION_SERIAL_MISMATCH');
    await ok('mgt', `/ops/discrepancies/${dsc}/resolution`, { resolution: 'Found', qty: 1, serials: ['S2-B'], decision: 'Found in the second crate later' });
    expect(await po(poId)).toMatchObject({ status: 'Closed', quantities: { accepted: 2 }, history: { found: 1 } });
    expect(await inventory('SP-002')).toMatchObject({ onHand: 3, onOrder: 0 });
    const after = (await get('wh', `/ops/inbound-shipments/${shp}`)).body.serials.find((x: { serialNo: string }) => x.serialNo === 'S2-B');
    expect(after).toMatchObject({ status: 'In Stock', events: ['Listed', 'Held', 'Found'] });
  });
});

describe('KB-3 closure history API', () => {
  it('exposes each committed closure, with the matching off-chain note, after a supplier decline', async () => {
    const id = (await ok('wh', '/ops/purchase-needs', { partId: 'SP-001', qty: 5, reason: 'Extra units for the closure history test' }, 201)).result.needId;
    await ok('mgt', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: NOTE });
    const order = (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-2', partId: 'SP-001', needs: [{ needId: id, qty: 2 }], expectedDate: '2027-02-01' }, 201)).result.poId;
    const firstNote = 'First remaining quantity is no longer required';
    const secondNote = 'Supplier decline returned units no longer needed';
    const first = await ok('proc', `/ops/purchase-needs/${id}/purchase-rejection`, { reason: 'Rejected', note: firstNote });
    await ok('sup2', `/supplier/purchase-orders/${order}/response`, { accept: false, reason: 'No available production capacity' });
    const second = await ok('proc', `/ops/purchase-needs/${id}/purchase-rejection`, { reason: 'Rejected', note: secondNote });
    expect(await need(id)).toMatchObject({ quantities: { closed: 5, unordered: 0, onOrder: 0 }, legacyClosure: null,
      closureHistory: [
        { qty: 3, reason: 'PurchaseRejected', operationId: first.operationId, decisionHash: await commitmentFor(id, 'purchase_rejection', firstNote, first.operationId), note: firstNote },
        { qty: 2, reason: 'PurchaseRejected', operationId: second.operationId, decisionHash: await commitmentFor(id, 'purchase_rejection', secondNote, second.operationId), note: secondNote }
      ] });
  });
});

describe('projection and per-block check', () => {
  it('typed projection equals ledger_state (po, pol, rcv, dsc too) and no block breaks PO-INV-1, PN-INV-1 or onOrder', async () => {
    expect(await verifyTypedProjection(db)).toEqual([]);
    const cp = (await readCheckpoint(db))!;
    const r = await blockcheck(supply, cp.complete ? cp.block : cp.block - 1);
    expect(r.violations).toEqual([]);
    expect(r.blocks).toBeGreaterThan(20);
    expect((await contentCheck(db, supply, { serialPepper: 'test-pepper' })).differences).toEqual([]);   // WA-68
  });
});

describe('Parity: supplier directory, scoped profile, linked purchase orders', () => {
  it('exposes the own supplier profile, and an authorized Operations directory', async () => {
    const one = await get('sup1','/supplier/profile?supplierId=SUP-2');
    expect(one.status).toBe(200); expect(one.body).toMatchObject({supplierId:'SUP-1',active:true});
    expect((await get('sup2','/supplier/profile')).body.supplierId).toBe('SUP-2');
    expect((await get('wh','/supplier/profile')).status).toBe(403);
    const directory = await get('proc','/ops/suppliers');
    expect(directory.status).toBe(200);
    expect(directory.body.items.find((s: any)=>s.supplierId==='SUP-1')).toMatchObject({active:true,openOrders:expect.any(Number),lastActivity:expect.any(String)});
    expect((await get('sup1','/ops/suppliers')).status).toBe(403);
    for (const path of ['/ops/purchase-needs','/ops/purchase-orders','/ops/inbound-shipments','/ops/discrepancies']) {
      expect((await get('wh',path)).body.truncated).toBe(false);
      expect((await get('sup1',path)).status).toBe(403);
    }
    for (const path of ['/supplier/purchase-orders','/supplier/shipments']) {
      expect((await get('sup1',path)).body.truncated).toBe(false);
      expect((await get('wh',path)).status).toBe(403);
    }
  });
  it('retains the existing 500-row caps for purchase needs, orders and inbound shipments', async () => {
    // Clone projection rows in this isolated test DB only; these are not transactions or ledger evidence.
    const cases = [
      {table:'purchase_needs', id:'need_id', where:"TRUE", extra:" || jsonb_build_object('source_alert_id',NULL)", routes:[['wh','/ops/purchase-needs']]},
      {table:'purchase_orders', id:'po_id', where:"supplier_id='SUP-1'", extra:"", routes:[['proc','/ops/purchase-orders'],['sup1','/supplier/purchase-orders']]},
      {table:'gp2_shipments', id:'shipment_id', where:"direction='inbound' AND from_ref='SUP-1'", extra:"", routes:[['wh','/ops/inbound-shipments'],['sup1','/supplier/shipments']]}
    ];
    for (const c of cases) {
      for (const [who,path] of c.routes) expect((await get(who,path)).body.truncated).toBe(false);
      await db.query(`INSERT INTO ${c.table} SELECT (jsonb_populate_record(NULL::${c.table}, to_jsonb(r) || jsonb_build_object('${c.id}','CAP-P3-'||g)${c.extra})).*
          FROM (SELECT * FROM ${c.table} WHERE ${c.where} LIMIT 1) r CROSS JOIN generate_series(1,501) g`);
      try {
        for (const [who,path] of c.routes) {
          const result=await get(who,path);
          expect(result.body.items).toHaveLength(500); expect(result.body.truncated).toBe(true);
        }
      } finally { await db.query(`DELETE FROM ${c.table} WHERE ${c.id} LIKE 'CAP-P3-%'`); }
    }
  });
  it('WA-16, FR-PR-05: the supplier offers a date, Procurement decides, and every step is on the ledger and in the projection', async () => {
    const need3 = await ok('wh', '/ops/purchase-needs', { partId: 'SP-001', qty: 9, reason: 'Synthetic need for the delivery date test' }, 201);
    const id = need3.result.needId as string;
    await ok('mgt', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: NOTE });
    const order = async (q: number) => (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId: id, qty: q }], expectedDate: '2027-02-01' }, 201)).result.poId as string;
    const mine = async (p: string) => (await get('sup1', `/supplier/purchase-orders/${p}`)).body;
    const one = await order(2);
    const alone = await post('sup1', `/supplier/purchase-orders/${one}/response`, { accept: true, expectedDate: '2027-03-15' });   // what WA-16 found
    expect(alone.status).toBe(422); expect(alone.body.error).toMatchObject({ code: 'DATE_NOT_APPROVED', recordedOnLedger: true });
    expect(await po(one)).toMatchObject({ status: 'Issued', expectedDate: '2027-02-01', proposedDate: null, dateOffer: null, dateProposal: null, dateHistory: [] });

    const offer = { proposedDate: '2027-03-15', reason: 'The factory closes for maintenance in February' };
    expect((await post('sup1', `/supplier/purchase-orders/${one}/date-proposal`, { proposedDate: '2027-02-30', reason: offer.reason })).status).toBe(400);
    expect((await post('sup1', `/supplier/purchase-orders/${one}/date-proposal`, { proposedDate: '2027-03-15' })).status).toBe(422);
    expect((await post('sup2', `/supplier/purchase-orders/${one}/date-proposal`, offer)).status).toBe(404);
    expect((await post('proc', `/supplier/purchase-orders/${one}/date-proposal`, offer)).status).toBe(403);
    const submittedOffer = await ok('sup1', `/supplier/purchase-orders/${one}/date-proposal`, offer);
    expect(await po(one)).toMatchObject({ status: 'Issued', expectedDate: '2027-02-01', proposedDate: '2027-03-15', dateProposal: { date: '2027-03-15', reason: offer.reason, by: 'Supplier One' } });
    expect((await get('proc', '/ops/purchase-orders')).body.items.find((o: { poId: string }) => o.poId === one)).toMatchObject({ proposedDate: '2027-03-15', dateOffer: 'Waiting' });
    expect((await get('sup1', '/supplier/purchase-orders')).body.items.find((o: { poId: string }) => o.poId === one)).toMatchObject({ proposedDate: '2027-03-15', dateOffer: 'Waiting' });
    const offerId = async (p: string) => (await po(p)).dateProposal.proposalId as string;
    const first = await offerId(one);

    const yes = { proposalId: first, proposedDate: '2027-03-15', approve: true, reason: 'The stock on hand covers the unit until March' };
    for (const who of ['mgt', 'wh', 'sup1']) expect((await post(who, `/ops/purchase-orders/${one}/date-decision`, yes)).status, who).toBe(403);
    expect((await post('proc', `/ops/purchase-orders/${one}/date-decision`, { ...yes, proposalId: undefined })).status).toBe(400);
    const unseen = await post('proc', `/ops/purchase-orders/${one}/date-decision`, { ...yes, proposedDate: '2027-03-16' });
    expect(unseen.status).toBe(422); expect(unseen.body.error.code).toBe('NO_SUCH_DATE_PROPOSAL');
    const approvedOffer = await ok('proc', `/ops/purchase-orders/${one}/date-decision`, yes);
    expect(await po(one)).toMatchObject({ status: 'Accepted', expectedDate: '2027-03-15', proposedDate: null, dateProposal: null,
      dateOffer: 'Approved', dateHistory: [{ proposalId: first, date: '2027-03-15', previousDate: '2027-02-01', outcome: 'Approved', reason: offer.reason, decision: yes.reason, by: 'Supplier One', decidedBy: 'Procurement Officer' }] });
    const seen = await mine(one);
    expect(seen.dateHistory[0]).toMatchObject({ outcome: 'Approved', decision: yes.reason });
    expect(JSON.stringify(seen.dateHistory)).not.toContain('Procurement Officer');                          // staff names stay inside operations
    await ok('sup1', `/supplier/purchase-orders/${one}/shipments`, { qty: 2 }, 201);

    const two = await order(1);
    await ok('sup1', `/supplier/purchase-orders/${two}/date-proposal`, offer);
    const refusal = { proposalId: await offerId(two), proposedDate: '2027-03-15', approve: false, reason: 'The unit needs the part in February' };
    await ok('proc', `/ops/purchase-orders/${two}/date-decision`, refusal);
    expect(await mine(two)).toMatchObject({ status: 'Issued', expectedDate: '2027-02-01', dateOffer: 'Rejected', dateHistory: [{ outcome: 'Rejected', decision: 'The unit needs the part in February' }] });
    // the same date again is a new offer: the decision page that still shows the first one cannot approve it
    await ok('sup1', `/supplier/purchase-orders/${two}/date-proposal`, { ...offer, reason: 'The carrier confirmed only the March flight' });
    const stale = await post('proc', `/ops/purchase-orders/${two}/date-decision`, { ...refusal, approve: true });
    expect(stale.status).toBe(422); expect(stale.body.error).toMatchObject({ code: 'NO_SUCH_DATE_PROPOSAL', recordedOnLedger: true });
    expect(await mine(two)).toMatchObject({ status: 'Issued', expectedDate: '2027-02-01', dateOffer: 'Waiting' });
    await ok('sup1', `/supplier/purchase-orders/${two}/response`, { accept: true, expectedDate: '2027-02-01' });
    expect(await mine(two)).toMatchObject({ status: 'Accepted', expectedDate: '2027-02-01', dateOffer: 'Withdrawn' });

    // the ledger object holds the hashes of both texts, the projection equals it, and an edited text is not shown as the recorded one
    const value = (await db.query<{ value: { dateHistory: { reasonHash: string; decisionHash: string }[] } }>("SELECT value FROM ledger_state WHERE object_type = 'po' AND attributes = ARRAY[$1]::text[]", [one])).rows[0].value;
    expect(value.dateHistory[0]).toMatchObject({ reasonHash: await commitmentFor(one, 'date_reason', offer.reason, submittedOffer.operationId), decisionHash: await commitmentFor(one, 'date_decision', yes.reason, approvedOffer.operationId) });
    expect(await verifyTypedProjection(db)).toEqual([]);
    await db.query("UPDATE purchase_orders SET date_history = jsonb_set(date_history, '{0,outcome}', '\"Rejected\"') WHERE po_id = $1", [one]);
    expect((await verifyTypedProjection(db)).length).toBeGreaterThan(0);
    await db.query("UPDATE purchase_orders SET date_history = jsonb_set(date_history, '{0,outcome}', '\"Approved\"') WHERE po_id = $1", [one]);
    expect(await verifyTypedProjection(db)).toEqual([]);
  });
  it('links zero, one and two orders and only dates explicitly supplied by the accepting supplier', async () => {
    await db.query("UPDATE parts SET serialized=false WHERE part_id='SP-003'");
    expect((await put('mgt','/ops/policies/LOC-DS/SP-003',{authorized:true,monthlyQuota:100,validFrom:'2026-01-01'})).status).toBe(200);
    await ok('wh','/ops/inventory/opening-stock',{partId:'SP-003',locationId:'LOC-CW',onHand:1,source:'Synthetic parity test opening count'},201);
    const s=await ok('unit','/unit/requests',{partId:'SP-003',quantity:4,priority:'Routine',reasonCode:'SCHEDULED_MAINTENANCE',reason:'Synthetic linked orders test case'},201);
    const rid=s.result.requestId;
    await ok('mgt',`/ops/requests/${rid}/approval`,{approvedQty:4});
    const linked = async () => (await get('unit',`/unit/requests/${rid}`)).body.purchaseOrders;
    expect(await linked()).toEqual([]);
    const nid=(await get('proc','/ops/purchase-needs')).body.items.find((n:any)=>n.requestId===rid).needId;
    await ok('mgt2',`/ops/purchase-needs/${nid}/decision`,{approve:true,reason:NOTE});
    const date=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
    const issue=()=>ok('proc','/ops/purchase-orders',{supplierId:'SUP-1',partId:'SP-003',needs:[{needId:nid,qty:1}],expectedDate:date},201);
    const one=(await issue()).result.poId;
    expect(await linked()).toEqual([{poId:one,status:'Issued',expectedDate:null}]);
    await ok('sup1',`/supplier/purchase-orders/${one}/response`,{accept:true});
    expect(await linked()).toEqual([{poId:one,status:'Accepted',expectedDate:null}]);
    const two=(await issue()).result.poId;
    await ok('sup1',`/supplier/purchase-orders/${two}/response`,{accept:true,expectedDate:date});
    expect(await linked()).toEqual([{poId:one,status:'Accepted',expectedDate:null},{poId:two,status:'Accepted',expectedDate:date}]);
    const three=(await issue()).result.poId; const later=new Date(Date.now()+45*86400000).toISOString().slice(0,10);
    await ok('sup1',`/supplier/purchase-orders/${three}/date-proposal`,{proposedDate:later,reason:'Synthetic later delivery offer'});
    expect((await linked()).at(-1)).toEqual({poId:three,status:'Issued',expectedDate:null});
    await ok('proc',`/ops/purchase-orders/${three}/date-decision`,{proposalId:(await po(three)).dateProposal.proposalId,proposedDate:later,approve:true,reason:'Synthetic approval of the date'});
    expect((await linked()).at(-1)).toEqual({poId:three,status:'Accepted',expectedDate:later});
    expect((await get('unit','/unit/requests/NOT-OWNED')).status).toBe(404);
    expect((await get('sup1',`/unit/requests/${rid}`)).status).toBe(403);
  });
});
