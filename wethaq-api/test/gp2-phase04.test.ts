// Phase 04 API (P4-05..P4-07): carrier assignment, the delivery portal, unit receipt, outbound discrepancies and
// settlement on the local supply ledger (the real WethaqSupply code in-process, never Fabric evidence) and PGlite.
import { readdirSync, readFileSync } from 'node:fs';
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
import { contentCheck, TEXTS } from '../src/gp2/contentCheck.js';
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
let n = 0; const key = () => `p04-key-${++n}-${Date.now()}`;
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

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'p04-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  await db.query(`INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-1', 'Riyadh Freight (demo)', 'wq-delivery-CAR-1'), ('CAR-2', 'Eastern Haulage (demo)', 'wq-delivery-CAR-2')`);
  await account('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', 'Management', 'ops');
  await account('USR-RCV-DS', 'Unit Receiver DS', 'receiver.ds@wethaq.demo', 'Receiver', 'unit', { locationId: 'LOC-DS' });
  await account('USR-RCV-DC', 'Unit Receiver DC', 'receiver.dc@wethaq.demo', 'Receiver', 'unit', { locationId: 'LOC-DC' });
  await account('USR-CAR-1', 'Carrier One', 'carrier1@wethaq.demo', 'Delivery', 'delivery', { carrierId: 'CAR-1' });
  await account('USR-CAR-2', 'Carrier Two', 'carrier2@wethaq.demo', 'Delivery', 'delivery', { carrierId: 'CAR-2' });
  for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'],
    ['proc', 'management@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit'], ['rcv', 'receiver.ds@wethaq.demo', 'unit'], ['rcvDC', 'receiver.dc@wethaq.demo', 'unit'],
    ['car1', 'carrier1@wethaq.demo', 'delivery'], ['car2', 'carrier2@wethaq.demo', 'delivery']]) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
    expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
    tok[who] = res.body.token; portalOf[who] = portal;
  }
  expect((await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' })).status).toBe(200);
  for (const part of ['SP-001', 'SP-002']) expect((await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' })).status).toBe(200);
  await db.query("UPDATE parts SET serialized = true WHERE part_id = 'SP-002'");
  await ok('wh', '/ops/inventory/opening-stock', { partId: 'SP-001', locationId: 'LOC-CW', onHand: 10, source: 'Physical count 15 Dec 2026 (synthetic)' }, 201);
  await ok('wh', '/ops/inventory/opening-stock', { partId: 'SP-002', locationId: 'LOC-CW', onHand: 3, serials: ['S4-A', 'S4-B', 'S4-C'], source: 'Physical count 15 Dec 2026 (synthetic)' }, 201);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

const REASON = 'Planned maintenance of two vehicles this week';
async function approvedRequest(partId: string, quantity: number) {
  const s = await ok('unit', '/unit/requests', { partId, quantity, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }, 201);
  await ok('mgt', `/ops/requests/${s.result.requestId}/approval`, { approvedQty: quantity });
  return s.result.requestId as string;
}
const request_ = async (id: string) => (await get('mgt', `/ops/requests/${id}`)).body;

describe('E2E-P4 through the API: dispatch -> assign -> accept -> transport -> partial receipt -> rest -> Found / Reissue / Settle', () => {
  let requestId = ''; let shipmentId = ''; let damagedId = ''; let shortId = '';

  it('dispatches 10 and assigns CAR-2; CAR-2 declines with a reason; the warehouse re-assigns CAR-1 who accepts (CT-19, CT-20)', async () => {
    requestId = await approvedRequest('SP-001', 10);
    shipmentId = (await ok('wh', '/ops/shipments', { requestId, qty: 10 }, 201)).result.shipmentId;
    expect((await post('mgt', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-2' })).status).toBe(403);
    expect((await post('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-9' })).status).toBe(400);
    await ok('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-1' });
    expect((await get('car2', `/delivery/assignments/${shipmentId}`)).status).toBe(404);                  // another carrier: not found
    const shortReason = await post('car1', `/delivery/assignments/${shipmentId}/response`, { accept: false });
    expect(shortReason.status).toBe(422);
    await ok('car1', `/delivery/assignments/${shipmentId}/response`, { accept: false, reason: 'No refrigerated truck free this week' });
    expect((await get('wh', `/ops/shipments/${shipmentId}`)).body).toMatchObject({ status: 'Created', carrierId: null });
    expect((await get('car1', '/delivery/assignments')).body.items.map((x: { shipmentId: string }) => x.shipmentId)).not.toContain(shipmentId);
    expect((await get('wh','/ops/carriers')).body.items.find((k:any)=>k.carrierId==='CAR-1')).toMatchObject({openAssignments:0,lastActivity:expect.any(String)});
    await ok('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-1' });
    await ok('car1', `/delivery/assignments/${shipmentId}/response`, { accept: true });
    const again = await post('wh', `/ops/shipments/${shipmentId}/carrier`, { carrierId: 'CAR-2' });
    expect(again.status).toBe(409); expect(again.body.error.code).toBe('INVALID_STATE');
    const directory = (await get('wh','/ops/carriers')).body.items;
    expect(directory.find((k:any)=>k.carrierId==='CAR-1')).toMatchObject({openAssignments:1,lastActivity:expect.any(String)});
    expect(directory.find((k:any)=>k.carrierId==='CAR-2')).toMatchObject({openAssignments:0,lastActivity:null});
  });

  it('the carrier sees where and how many, never the request, serials or reasons (Baseline §5.2)', async () => {
    const a = (await get('car1', `/delivery/assignments/${shipmentId}`)).body;
    expect(a).toMatchObject({ shipmentId, qty: 10, to: 'LOC-DS', status: 'Assigned', accepted: true, next: 'PickedUp' });
    expect(Object.keys(a)).not.toEqual(expect.arrayContaining(['requestId']));
    expect(JSON.stringify(a)).not.toMatch(/serial|reason|requestId/i);
    expect((await get('car1', `/unit/shipments/${shipmentId}`)).status).toBe(403);
  });

  it('a unit cannot receive before the carrier is on the way; out of order transport is 409 (CT-21-1, CT-23-2)', async () => {
    const early = await post('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 1 });
    expect(early.status).toBe(409); expect(early.body.error.code).toBe('INVALID_STATE');
    const skip = await post('car1', `/delivery/assignments/${shipmentId}/transport`, { event: 'Delivered' });
    expect(skip.status).toBe(409); expect(skip.body.error.code).toBe('INVALID_TRANSITION');
    expect((await post('car1', `/delivery/assignments/${shipmentId}/transport`, { event: 'Issue' })).status).toBe(422);   // an issue needs a note
    for (const event of ['PickedUp', 'InTransit']) await ok('car1', `/delivery/assignments/${shipmentId}/transport`, { event });
    await ok('car1', `/delivery/assignments/${shipmentId}/transport`, { event: 'Issue', note: 'Road closed near Al Kharj, rerouted' });
    await ok('car1', `/delivery/assignments/${shipmentId}/transport`, { event: 'Delivered' });
    const s = (await get('rcv', `/unit/shipments/${shipmentId}`)).body;
    expect(s).toMatchObject({ status: 'Delivered', deliveryConfirmedByCarrier: true, awaiting: 10, receivable: true, nextReceiptNo: 1 });
    expect((await get('wh','/ops/carriers')).body.items.find((k:any)=>k.carrierId==='CAR-1')).toMatchObject({openAssignments:0,lastActivity:expect.any(String)});
    expect(s.transport.map((t: { event: string }) => t.event)).toEqual(['PickedUp', 'InTransit', 'Issue', 'Delivered']);
    expect(await request_(requestId)).toMatchObject({ status: 'In Delivery' });                           // Delivered changes no quantity
  });

  it('only the receiving unit confirms: another unit 404, the warehouse 403, the requester role 403 (CT-23-1, SEC-5)', async () => {
    expect((await post('rcvDC', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 1 })).status).toBe(404);
    expect((await post('wh', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 1 })).status).toBe(403);
    expect((await post('unit', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 1 })).status).toBe(403);
    expect((await post('car1', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 1 })).status).toBe(403);
  });

  it('receives 4, then the rest with 1 damaged and 1 short; unit stock and the request follow', async () => {
    const r1 = await ok('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 4 }, 201);
    expect(r1.result).toMatchObject({ accepted: 4, shipmentStatus: 'Partially Received', awaiting: 6 });
    const more = await post('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 7 });
    expect(more.status).toBe(422); expect(more.body.error.code).toBe('EXCESS_QTY');
    expect((await post('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 4, damagedQty: 1, final: true })).status).toBe(422);   // a note is required
    const r2 = await ok('rcv', `/unit/shipments/${shipmentId}/receipts`, { acceptedQty: 4, damagedQty: 1, final: true, note: 'One box crushed, one missing from the pallet' }, 201);
    expect(r2.result).toMatchObject({ accepted: 4, damaged: 1, shortage: 1, shipmentStatus: 'Received' });
    [damagedId, shortId] = r2.result.discrepancyIds;
    expect(await request_(requestId)).toMatchObject({ quantities: { received: 8, disputed: 2, inTransit: 0 } });
    const items = (await get('rcv', '/unit/discrepancies')).body.items;
    expect(items.map((d: { discrepancyId: string }) => d.discrepancyId).sort()).toEqual([damagedId, shortId].sort());
    expect(items[0].poId).toBeUndefined();
    expect((await get('rcvDC', '/unit/discrepancies')).body.items).toEqual([]);
    const s = (await get('rcv', `/unit/shipments/${shipmentId}`)).body;
    expect(s.receipts.map((x: { receiptNo: number }) => x.receiptNo)).toEqual([1, 2]);
    for (const [who, url] of [['unit', `/unit/requests/${requestId}`], ['mgt', `/ops/requests/${requestId}`]]) {
      const timeline = (await get(who, url)).body.timeline;
      const receipts = timeline.filter((t: { kind: string; state: string }) => t.kind === 'ConfirmReceipt' && t.state === 'committed');
      expect(receipts.map((t: { operationId: string }) => t.operationId)).toEqual(expect.arrayContaining([r1.operationId, r2.operationId]));
      expect(receipts).toHaveLength(2);
      expect(receipts[0].step).toBe('Receipt recorded');
    }
    expect((await get('rcvDC', `/unit/requests/${requestId}`)).status).toBe(404);
    // a late Delivered would be a note now; the carrier's view shows the shipment received
    expect((await get('car1', `/delivery/assignments/${shipmentId}`)).body).toMatchObject({ received: true, next: null });
  });

  it('outbound resolutions: the raiser may not resolve; Found returns the damaged unit; Reissue with no stock raises a need (FDP-07)', async () => {
    const d = (await get('mgt', `/ops/discrepancies/${damagedId}`)).body;
    expect(d).toMatchObject({ direction: 'outbound', type: 'Damaged', requestId, allowedResolutions: ['Found', 'Reissue', 'Settle'] });
    const replace = await post('mgt', `/ops/discrepancies/${damagedId}/resolution`, { resolution: 'Replace', qty: 1, decision: 'Supplier will replace the unit', disposition: 'Returned to the supplier crate' });
    expect(replace.status).toBe(422); expect(replace.body.error.code).toBe('RESOLUTION_NOT_ALLOWED');
    await ok('mgt', `/ops/discrepancies/${damagedId}/resolution`, { resolution: 'Found', qty: 1, decision: 'Inspected again, the unit works' });
    expect(await request_(requestId)).toMatchObject({ quantities: { received: 9, disputed: 1 } });
    const re = await ok('mgt', `/ops/discrepancies/${shortId}/resolution`, { resolution: 'Reissue', qty: 1, decision: 'Send another unit to the unit' });
    expect(re.result.needId).toMatch(/^PN-/);
    expect(await request_(requestId)).toMatchObject({ quantities: { disputed: 0, unallocated: 1 } });
    expect((await get('proc', `/ops/purchase-needs/${re.result.needId}`)).body).toMatchObject({ source: 'shortfall', requestId, qty: 1, status: 'Raised' });
  });

  it('Settle closes the rest without returning the quota: over unallocated is 422, then Closed – Settled (CT-25)', async () => {
    const over = await post('mgt', `/ops/requests/${requestId}/settlements`, { qty: 2, reason: 'Unit accepts nine units for this job' });
    expect(over.status).toBe(422); expect(over.body.error.code).toBe('QTY_EXCEEDS_UNALLOCATED');
    expect((await post('wh', `/ops/requests/${requestId}/settlements`, { qty: 1, reason: 'Unit accepts nine units for this job' })).status).toBe(403);
    await ok('mgt', `/ops/requests/${requestId}/settlements`, { qty: 1, reason: 'Unit accepts nine units for this job' });
    expect(await request_(requestId)).toMatchObject({ status: 'Closed – Settled', quantities: { received: 9, settled: 1, unallocated: 0 } });
  });
});

describe('serialized outbound receipt', () => {
  it('accepted serials arrive at the unit, the missing one is Held then Lost on Settle', async () => {
    const id = await approvedRequest('SP-002', 3);
    const sh = (await ok('wh', '/ops/shipments', { requestId: id, qty: 3, serials: ['S4-A', 'S4-B', 'S4-C'], carrierId: 'CAR-1' }, 201)).result.shipmentId;
    await ok('car1', `/delivery/assignments/${sh}/response`, { accept: true });
    for (const event of ['PickedUp', 'InTransit']) await ok('car1', `/delivery/assignments/${sh}/transport`, { event });
    const r = await ok('rcv', `/unit/shipments/${sh}/receipts`, { acceptedQty: 2, acceptedSerials: ['S4-A', 'S4-B'], final: true, note: 'Serial S4-C not in the crate' }, 201);
    expect(r.result).toMatchObject({ shipmentStatus: 'Received', shortage: 1, deliveryConfirmedByCarrier: false });   // the In Transit shortcut
    const late = await ok('car1', `/delivery/assignments/${sh}/transport`, { event: 'Delivered' });
    expect(late.result).toMatchObject({ effect: false });
    const dsc = r.result.discrepancyIds[0];
    await ok('mgt', `/ops/discrepancies/${dsc}/resolution`, { resolution: 'Settle', qty: 1, serials: ['S4-C'], decision: 'Declared lost after a search' });
    const s = (await get('rcv', `/unit/shipments/${sh}`)).body;
    expect(s.serials).toEqual(expect.arrayContaining([expect.objectContaining({ serialNo: 'S4-A', status: 'Received' }), expect.objectContaining({ serialNo: 'S4-C', status: 'Lost', events: ['Listed', 'Held', 'Lost'] })]));
    const c = (await get('car1', `/delivery/assignments/${sh}`)).body;
    expect(JSON.stringify(c)).not.toMatch(/S4-/);
  });
});

describe('projection and per-block check', () => {
  it('typed projection equals ledger_state (carrier fields and outbound receipts too) and no block breaks an invariant', async () => {
    expect(await verifyTypedProjection(db)).toEqual([]);
    const cp = (await readCheckpoint(db))!;
    const r = await blockcheck(supply, cp.complete ? cp.block : cp.block - 1);
    expect(r.violations).toEqual([]);
  });

  it('WA-68: texts, readable serials and movements match the ledger; what has no commitment is counted as not checked, never as a match', async () => {
    const r = await contentCheck(db, supply, { serialPepper: 'test-pepper' });
    expect(r.differences).toEqual([]);
    const of = (o: string) => r.coverage.find(c => c.object === o)!;
    for (const o of ['operation', 'text', 'serial number', 'serial movement']) expect(of(o).checked, o).toBeGreaterThan(0);
    expect(of('text').notChecked).toEqual([{ count: expect.any(Number), why: expect.stringContaining('no hash of this text is sent') }]);   // the two receipt notes of this file
    const blind = await contentCheck(db, supply, { serialPepper: null });
    expect(blind.coverage.find(c => c.object === 'serial number')).toMatchObject({ checked: 0, notChecked: [{ why: expect.stringContaining('SERIAL_PEPPER') }] });
  });

  it('WA-68: every kind of text the API stores has a rule', async () => {
    const kinds = new Set<string>();
    for (const f of readdirSync(new URL('../src/gp2/', import.meta.url)).filter(x => x.endsWith('.ts'))) {
      for (const line of readFileSync(new URL(`../src/gp2/${f}`, import.meta.url), 'utf8').split('\n')) {
        const ref = /content\('([a-z]+)'/.exec(line)?.[1];
        if (ref) for (const m of line.matchAll(/field: (?:b\.accept \? '([a-z_]+)' : )?'([a-z_]+)'/g)) for (const x of [m[1], m[2]]) if (x) kinds.add(`${ref}.${x}`);
      }
    }
    expect([...kinds].sort()).toEqual(Object.keys(TEXTS).sort());
  });

  it('WA-68: an edit that also rewrites the stored hash is found, for each kind of content', async () => {
    const found = async () => (await contentCheck(db, supply, { serialPepper: 'test-pepper' })).differences.map(d => ({ object: d.object, detail: d.detail }));
    /** Saves the table, edits it, looks, and puts it back. */
    const edited = async (table: string, sql: string, expected: { object: string; detail: string }[]) => {
      await db.query(`CREATE TEMP TABLE kept AS SELECT * FROM ${table}`);
      try { expect((await db.query(`${sql} RETURNING 1`)).rows, sql).toHaveLength(1); expect(await found(), sql).toEqual(expected); }
      finally {
        const cols = (await db.query<{ c: string }>('SELECT column_name AS c FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position', [table])).rows.map(x => x.c);
        const pk = (await db.query<{ c: string }>(`SELECT a.attname AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indisprimary AND i.indrelid = $1::regclass`, [table])).rows.map(x => x.c);
        await db.query(`INSERT INTO ${table} SELECT * FROM kept ON CONFLICT (${pk.join(', ')}) DO UPDATE SET ${cols.filter(c => !pk.includes(c)).map(c => `${c} = EXCLUDED.${c}`).join(', ')}`);
        await db.query('DROP TABLE kept');
      }
    };
    const one = (table: string, id: string, where: string) => `(SELECT ${id} FROM ${table} WHERE ${where} LIMIT 1)`;
    const altered = [{ object: 'text', detail: 'the text does not give the hash on the ledger' }];
    for (const kind of ["ref_type = 'dsc' AND field = 'decision'", "ref_type = 'shp' AND field = 'carrier_decline'", "ref_type = 'req' AND field = 'settlement_reason'"]) {
      const row = `ctid = ${one('gp2_content', 'ctid', kind)}`;
      await edited('gp2_content', `UPDATE gp2_content SET text = 'Another story, written later' WHERE ${row}`, altered);
      await edited('gp2_content', `UPDATE gp2_content SET text = 'Another story', commitment_nonce = NULL, text_hash = encode(sha256('Another story'::bytea), 'hex') WHERE ${row}`, altered);
    }
    await edited('gp2_content', `DELETE FROM gp2_content WHERE ctid = ${one('gp2_content', 'ctid', "ref_type = 'dsc' AND field = 'decision'")}`, [{ object: 'text', detail: 'the ledger has the hash of a text that is missing here' }]);
    await edited('serial_numbers', `UPDATE serial_numbers SET serial_no = 'S4-ZZ' WHERE serial_no = 'S4-A'`, [{ object: 'serial number', detail: 'the readable number does not give the serial id on the ledger' }]);
    await edited('serial_movements', `UPDATE serial_movements SET event = 'Found' WHERE event = 'Lost'`,
      [{ object: 'serial movement', detail: 'a movement the ledger does not explain' }, { object: 'serial movement', detail: 'a movement on the ledger that is missing here' }]);
    await edited('serial_movements', `DELETE FROM serial_movements WHERE event = 'Lost'`, [{ object: 'serial movement', detail: 'a movement on the ledger that is missing here' }]);
    await edited('serial_movements', `UPDATE serial_movements SET to_ref = 'LOC-X' WHERE event = 'Lost'`, [{ object: 'serial movement', detail: 'differs in to' }]);
    await db.query('ALTER TABLE operations DISABLE TRIGGER USER');   // the arguments are frozen by a trigger; the owner of the database can switch it off
    await edited('operations', `UPDATE operations SET ledger_args = jsonb_set(ledger_args, '{qty}', '99'), ledger_payload_hash = repeat('a', 64) WHERE operation_id = ${one('operations', 'operation_id', "kind = 'DispatchShipment'")}`,
      [{ object: 'operation', detail: 'the stored arguments do not give the hash on the ledger' }]);
    await db.query('ALTER TABLE operations ENABLE TRIGGER USER');
    expect(await found()).toEqual([]);
  });

  it('GF E-03: a hand edit of a field fixed at creation (requested qty, need part, shipment destination, supplier) is reported', async () => {
    const edits = [
      { type: 'req', table: 'supply_requests', id: 'request_id', col: 'requested_qty', to: 'requested_qty + 1', where: `ledger_kind = 'supply'` },
      { type: 'pn', table: 'purchase_needs', id: 'need_id', col: 'part_id', to: `'P-X'`, where: 'TRUE' },
      { type: 'shp', table: 'gp2_shipments', id: 'shipment_id', col: 'to_ref', to: `'LOC-X'`, where: 'TRUE' },
      { type: 'po', table: 'purchase_orders', id: 'po_id', col: 'supplier_id', to: `'SUP-X'`, where: 'TRUE' }
    ];
    const done: { e: typeof edits[number]; key: string; old: unknown }[] = [];
    for (const e of edits) {
      const row = (await db.query(`SELECT ${e.id} AS key, ${e.col} AS old FROM ${e.table} WHERE ${e.where} ORDER BY ${e.id} LIMIT 1`)).rows[0];
      if (!row) continue;
      await db.query(`UPDATE ${e.table} SET ${e.col} = ${e.to} WHERE ${e.id} = $1`, [row.key]);
      done.push({ e, key: String(row.key), old: row.old });
    }
    expect(done.length).toBeGreaterThanOrEqual(3);
    try {
      const keys = (await verifyTypedProjection(db)).map(d => `${d.type}:${d.key}`);
      expect(keys).toEqual(expect.arrayContaining(done.map(d => `${d.e.type}:${d.key}`)));
    } finally {
      for (const d of done) await db.query(`UPDATE ${d.e.table} SET ${d.e.col} = $2 WHERE ${d.e.id} = $1`, [d.key, d.old]);
    }
    expect(await verifyTypedProjection(db)).toEqual([]);
  });
});

describe('Parity: carrier directory, profiles and scoped lists', () => {
  it('returns current carrier only; directory counters are scoped by carrier and role', async () => {
    const one=await get('car1','/delivery/profile?carrierId=CAR-2');
    expect(one.status).toBe(200); expect(one.body).toMatchObject({carrierId:'CAR-1',active:true});
    expect((await get('car2','/delivery/profile')).body.carrierId).toBe('CAR-2');
    expect((await get('unit','/delivery/profile')).status).toBe(403);
    const rows=await get('wh','/ops/carriers');
    expect(rows.status).toBe(200); expect(rows.body.items.find((x:any)=>x.carrierId==='CAR-1')).toMatchObject({openAssignments:expect.any(Number),lastActivity:expect.any(String)});
    expect((await get('car1','/ops/carriers')).status).toBe(403);
    expect((await get('rcvDC','/unit/profile')).body.unitId).toBe('LOC-DC');
    const unit=await get('rcv','/unit/shipments');
    expect(unit.body.truncated).toBe(false);
    expect((await get('car1','/unit/shipments')).status).toBe(403);
    expect((await get('rcv','/unit/discrepancies')).body.truncated).toBe(false);
    expect((await get('car1','/unit/discrepancies')).status).toBe(403);
    expect((await get('car1','/delivery/assignments')).body.truncated).toBe(false);
    expect((await get('rcv','/delivery/assignments')).status).toBe(403);
    const shipments=unit.body.items;
    expect(shipments.length).toBeGreaterThan(0);
    expect((await get('rcvDC',`/unit/requests/${shipments[0].requestId}`)).status).toBe(404);
  });
  it('retains the existing shipment, assignment and discrepancy caps', async () => {
    const cases = [
      {table:'gp2_shipments', id:'shipment_id', where:"direction='outbound' AND to_ref='LOC-DS' AND carrier_id='CAR-1'", routes:[['wh','/ops/shipments'],['rcv','/unit/shipments'],['car1','/delivery/assignments']]},
      {table:'discrepancies', id:'discrepancy_id', where:"direction='outbound' AND location_id='LOC-DS'", routes:[['wh','/ops/discrepancies'],['rcv','/unit/discrepancies']]}
    ];
    for (const c of cases) {
      for (const [who,path] of c.routes) expect((await get(who,path)).body.truncated).toBe(false);
      await db.query(`INSERT INTO ${c.table} SELECT (jsonb_populate_record(NULL::${c.table}, to_jsonb(r) || jsonb_build_object('${c.id}','CAP-P4-'||g))).*
        FROM (SELECT * FROM ${c.table} WHERE ${c.where} LIMIT 1) r CROSS JOIN generate_series(1,501) g`);
      try {
        for (const [who,path] of c.routes) {
          const result=await get(who,path);
          expect(result.body.items.filter((x:any)=>!x.legacy)).toHaveLength(500); expect(result.body.truncated).toBe(true);
        }
      } finally { await db.query(`DELETE FROM ${c.table} WHERE ${c.id} LIKE 'CAP-P4-%'`); }
    }
  });
});
