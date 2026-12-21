// F-02 through the API: GET /ops/audit/objects/req/{id}/history on the local supply ledger (the real WethaqSupply code
// in-process; LEDGER_MODE=local). The answer comes from the chaincode's read functions only, so it must say it is the
// local development ledger and never Hyperledger Fabric. Fabric itself is tested separately (docs/gp2/handover/F02_FABRIC_HISTORY.md).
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
let n = 0; const key = () => `f02-key-${++n}-${Date.now()}`;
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
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'f02-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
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


const H = (id: string, q = '') => get('aud', `/ops/audit/objects/req/${id}/history${q}`);
let requestId = ''; let needId = ''; let shipmentId = ''; let ledgerRejection = ''; let poId = '';
let beforeAnyRejection: Awaited<ReturnType<typeof H>>;

describe('F-02 history of a request read from the ledger', () => {
  beforeAll(async () => {
    await account('USR-AUD-1', 'Auditor One', 'auditor@wethaq.demo', 'Auditor', 'ops').catch(() => undefined);
    await login('aud', 'auditor@wethaq.demo', 'ops');
    requestId = await shortRequest(3);
    needId = await needOf(requestId);
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: NOTE });
    // Read the history before creating the first rejection: the native rej~ range has no rows/metadata.
    beforeAnyRejection = await H(requestId, '?limit=100');
    // a business rejection recorded on the ledger (CC-16 NotCovered: nothing is covered yet) ...
    const covered = await post('proc', `/ops/purchase-needs/${needId}/purchase-rejection`, { reason: 'Covered', note: 'Stock arrived from another source this week' });
    expect(covered.body.error, JSON.stringify(covered.body)).toMatchObject({ recordedOnLedger: true });
    ledgerRejection = covered.body.error.operationId;
    await projected('proc', ledgerRejection).catch(() => undefined);
    // ... and one refused by the API before submission (too short a note): never a ledger record
    const short = await post('proc', `/ops/purchase-needs/${needId}/purchase-rejection`, { reason: 'Rejected', note: 'short' });
    expect(short.status).toBe(422);
    poId = (await ok('proc', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: 'SP-001', needs: [{ needId, qty: 3 }], expectedDate: '2027-01-20' }, 201)).result.poId;
    await ok('sup1', `/supplier/purchase-orders/${poId}/response`, { accept: true });
    const inbound = (await ok('sup1', `/supplier/purchase-orders/${poId}/shipments`, { qty: 3 }, 201)).result.shipmentId;
    await ok('wh', `/ops/inbound-shipments/${inbound}/receipts`, { acceptedQty: 3 }, 201);
    shipmentId = (await ok('wh', '/ops/shipments', { requestId, qty: 3 }, 201)).result.shipmentId;
    await ok('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-1' });
    await ok('car1', `/delivery/assignments/${shipmentId}/response`, { accept: true });
    for (const event of ['PickedUp', 'InTransit', 'Delivered']) await ok('car1', `/delivery/assignments/${shipmentId}/transport`, { event });
    await ok('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 3, final: true }, 201);
  }, 120_000);

  it('reads a complete request history before any business rejection exists on the local ledger', () => {
    expect(beforeAnyRejection.status, JSON.stringify(beforeAnyRejection.body)).toBe(200);
    expect(beforeAnyRejection.body).toMatchObject({
      requestId, source: 'local', complete: true, operations: { nextCursor: null }
    });
    expect(beforeAnyRejection.body.operations.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ fn: 'SubmitRequest', outcome: 'Committed' }),
      expect.objectContaining({ fn: 'ApproveRequest', outcome: 'Committed' })
    ]));
    expect(beforeAnyRejection.body.operations.items.every((o: { outcome: string }) => o.outcome === 'Committed')).toBe(true);
  });

  it('says it is the local development ledger, never Fabric, and lists the linked shipment and need from the ledger', async () => {
    const r = await H(requestId);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ requestId, source: 'local', complete: true, linked: { shipments: [shipmentId], needs: [needId] } });
    expect(r.body.notes[0]).toMatch(/local development ledger.*not Hyperledger Fabric/);
    expect(JSON.stringify(r.body.notes)).toMatch(/refused before submission/);
  });

  it('keyVersions: raw key history of req, shp and pn, oldest first, each with its transaction and function', async () => {
    const r = (await H(requestId, '?limit=100')).body;
    const objects = new Set(r.keyVersions.items.map((v: { object: string }) => v.object));
    expect([...objects].sort()).toEqual([`pn~${needId}`, `req~${requestId}`, `shp~${shipmentId}`].sort());
    const req = r.keyVersions.items.filter((v: { object: string }) => v.object === `req~${requestId}`);
    expect(req[0]).toMatchObject({ fn: 'SubmitRequest', isDelete: false, withheld: false, value: { requestId, status: 'Submitted' } });
    expect(req.at(-1).value.status).toBe('Closed – Fulfilled');
    expect(req.map((v: { fn: string }) => v.fn)).toEqual(expect.arrayContaining(['ApproveRequest', 'DispatchShipment', 'ConfirmReceipt']));
    const keys = r.keyVersions.items.map((v: { timestamp: string; txId: string; object: string }) => [v.timestamp, v.txId, v.object].join('|'));
    expect(keys).toEqual([...keys].sort());
    expect(r.keyVersions.items.every((v: Record<string, unknown>) => !('operationId' in v) && !('outcome' in v))).toBe(true);   // not operations
  });

  it('operations: committed operations and the ledger-recorded business rejection; the API-level refusal is not listed', async () => {
    const r = (await H(requestId, '?limit=100')).body;
    const ops = r.operations.items as { object: string; fn: string; outcome: string; rule: string | null; operationId: string }[];
    expect(ops.find(o => o.operationId === ledgerRejection)).toMatchObject({ object: `pn~${needId}`, fn: 'RejectPurchase', outcome: 'Rejected', rule: 'NotCovered' });
    expect(ops.filter(o => o.outcome === 'Rejected')).toHaveLength(1);                         // the 422 for the short note is not here
    expect(ops.filter(o => o.outcome === 'Committed').map(o => o.fn)).toEqual(expect.arrayContaining(['SubmitRequest', 'ApproveRequest', 'DecidePurchaseNeed', 'DispatchShipment', 'AssignCarrier', 'ConfirmReceipt']));
    const api = (await db.query<{ state: string }>(`SELECT state FROM operations WHERE kind = 'RejectPurchase' AND ref_id = $1 ORDER BY created_at`, [needId])).rows;
    expect(api.length).toBeGreaterThanOrEqual(1);                                               // PostgreSQL knows of more attempts than the ledger records
  });

  it('comes from the ledger, not PostgreSQL: changing the projected request row changes nothing in the history', async () => {
    const before = (await H(requestId, '?limit=100')).body;
    await db.query(`UPDATE supply_requests SET status = 'Rejected' WHERE request_id = $1`, [requestId]);
    const after = (await H(requestId, '?limit=100')).body;
    expect({ ...after, readAt: 0 }).toEqual({ ...before, readAt: 0 });
    await db.query(`UPDATE supply_requests SET status = 'Closed – Fulfilled' WHERE request_id = $1`, [requestId]);
  });

  it('pages of 1 walk both lists in order, each item once; bad limits and changed cursors are refused', async () => {
    const full = (await H(requestId, '?limit=100')).body;
    for (const [list, param] of [['keyVersions', 'versionsCursor'], ['operations', 'operationsCursor']] as const) {
      const seen: unknown[] = []; let cursor = '';
      for (let i = 0; i < 200; i++) {
        const p = (await H(requestId, `?limit=1${cursor ? `&${param}=${cursor}` : ''}`)).body;
        seen.push(...p[list].items);
        if (!p[list].nextCursor) break; cursor = p[list].nextCursor;
      }
      expect(seen, list).toEqual(full[list].items);
    }
    for (const q of ['?limit=0', '?limit=101', '?limit=x']) expect((await H(requestId, q)).status, q).toBe(400);
    for (const bad of ['%%%', 'bm90LWpzb24', Buffer.from('["a","b"]').toString('base64url'), Buffer.from(JSON.stringify([1, 2, 3, 4])).toString('base64url'), 'A'.repeat(700)]) {
      const r = await H(requestId, `?versionsCursor=${encodeURIComponent(bad)}`);
      expect(r.status, bad).toBe(400); expect(r.body.error.code).toBe('INVALID_CURSOR');
    }
    // a well-formed cursor only moves the position: past the end it gives nothing, never other data
    const end = Buffer.from(JSON.stringify(['9999', 'f', 'z', ''])).toString('base64url');
    expect((await H(requestId, `?versionsCursor=${end}`)).body.keyVersions.items).toEqual([]);
  });

  it('authorization: Management and Auditor only; others 403; an unknown request 404', async () => {
    expect((await get('mgt', `/ops/audit/objects/req/${requestId}/history`)).status).toBe(200);
    for (const who of ['wh', 'proc']) expect((await get(who, `/ops/audit/objects/req/${requestId}/history`)).status, who).toBe(403);
    expect((await request(app).get(`/api/v1/ops/audit/objects/req/${requestId}/history`).set(as('unit'))).status).toBe(403);
    expect((await H('REQ-NOPE-1')).status).toBe(404);
    expect((await H('bad id')).status).toBe(404);
  });
});
