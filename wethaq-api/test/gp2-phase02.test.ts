// Phase 02 API (P2-02..P2-05, P2-08): dispatch and ContinueAllocation through the ops portal on the local supply
// ledger (the real WethaqSupply code in-process, never Fabric evidence) and PGlite, with the projector running.
// Partial dispatches, serials, the role checks, the automatic ContinueAllocation, GP1 shipments as Legacy, and the
// typed projection equal to ledger_state.
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { readRoleIdentities } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { blockcheck, checkState } from '../src/cli/blockcheck.js';
import { readCheckpoint } from '../src/gp2/projector.js';
import { enqueueContinueAllocation } from '../src/gp2/phase02Routes.js';
import { startProjector } from '../src/gp2/projector.js';
import { verifyTypedProjection } from '../src/gp2/projection.js';
import { resumeOnce } from '../src/gp2/resumer.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger; let projector: ReturnType<typeof startProjector>;
const tok: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `p02-key-${++n}-${Date.now()}`;
const REASON = 'Planned maintenance of two vehicles this week';
const settings = { commitWaitMs: 1000, processId: 'p02-test' };

const post = (who: string, path: string, body: unknown, k = key()) => request(app).post(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', k).send(body as object);
const put = (who: string, path: string, body: unknown, k = key()) => request(app).put(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', k).send(body as object);
const get = (who: string, path: string) => request(app).get(`/api/v1${path}`).set(as(who));
async function projected(portal: string, who: string, operationId: string) {
  for (let i = 0; i < 300; i++) {
    const r = await get(who, `/${portal}/operations/${operationId}`);
    if (r.body.projectionStatus === 'applied') return r.body;
    await new Promise(res => setTimeout(res, 20));
  }
  throw new Error(`operation ${operationId} was not projected`);
}
async function submit(qty: number, partId: string) {
  const r = await post('unit', '/unit/requests', { partId, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await projected('unit', 'unit', r.body.operationId);
  return r.body.result.requestId as string;
}
async function approve(id: string, qty: number) {
  const r = await post('mgt', `/ops/requests/${id}/approval`, { approvedQty: qty, acknowledgeRepeatWarning: true, repeatWarningReason: 'Separate jobs for the same part this month' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await projected('ops', 'mgt', r.body.operationId);
  return r.body;
}
async function dispatch(body: Record<string, unknown>) {
  const r = await post('wh', '/ops/shipments', body);
  if (r.status === 201) await projected('ops', 'wh', r.body.operationId);
  return r;
}
const inventory = async (partId: string) => (await get('wh', '/ops/inventory')).body.items.find((x: { partId: string }) => x.partId === partId);

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit']]) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
    expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
    tok[who] = res.body.token;
  }
  expect((await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' })).status).toBe(200);
  for (const part of ['SP-001', 'SP-002', 'SP-003']) {
    const p = await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 50, validFrom: '2026-01-01' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
  }
  await db.query("UPDATE parts SET serialized = true WHERE part_id = 'SP-002'");
  for (const [partId, onHand, serials] of [['SP-001', 30, undefined], ['SP-002', 3, ['SN-A', 'SN-B', 'SN-C']]] as const) {
    const o = await post('wh', '/ops/inventory/opening-stock', { partId, locationId: 'LOC-CW', onHand, serials, source: 'Physical count 15 Dec 2026 (synthetic)' });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    await projected('ops', 'wh', o.body.operationId);
  }
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

describe('P2-02 dispatch (CC-11) through the API', () => {
  it('dispatches a reserved request in two parts; the second over the rest is 422; the request ends In Delivery', async () => {
    const id = await submit(25, 'SP-001');
    await approve(id, 25);
    const queue = await get('wh', '/ops/fulfilment-queue');
    expect(queue.body.items.find((x: { requestId: string }) => x.requestId === id)).toMatchObject({ dispatchable: 25, serialized: false });
    const first = await dispatch({ requestId: id, qty: 10 });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.headers['idempotency-key'] ?? 'x').toBeTruthy();
    expect((await get('mgt', `/ops/requests/${id}`)).body).toMatchObject({ quantities: { reserved: 15, inTransit: 10 } });
    const over = await dispatch({ requestId: id, qty: 16 });
    expect(over.status).toBe(422); expect(over.body.error.code).toBe('QTY_EXCEEDS_RESERVED');
    const second = await dispatch({ requestId: id, qty: 15 });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const r = (await get('mgt', `/ops/requests/${id}`)).body;
    expect(r).toMatchObject({ status: 'In Delivery', quantities: { reserved: 0, inTransit: 25 } });
    expect(r.shipments.map((s: { shipped: number }) => s.shipped).sort()).toEqual([10, 15]);
    expect(r.timeline.filter((t: { step: string; state: string }) => t.step === 'Dispatched' && t.state === 'committed').length).toBe(2);
    expect(r.timeline.some((t: { step: string; rule?: string }) => t.step === 'Dispatched' && t.rule === 'QtyExceedsReserved')).toBe(true);
    expect(await inventory('SP-001')).toMatchObject({ onHand: 5, reserved: 0, available: 5, inTransit: 25 });
    // the unit sees its own shipments too
    expect((await get('unit', `/unit/requests/${id}`)).body.shipments.length).toBe(2);
    // nothing left to dispatch: 409 INVALID_STATE
    const none = await dispatch({ requestId: id, qty: 1 });
    expect([409, 422]).toContain(none.status);
  });

  it('needs one known serial per unit for a serialized part, moves them to the shipment, and refuses a serial no longer in stock', async () => {
    const id = await submit(2, 'SP-002');
    await approve(id, 2);
    expect((await dispatch({ requestId: id, qty: 2 })).body.error.code).toBe('SERIAL_COUNT_MISMATCH');
    expect((await dispatch({ requestId: id, qty: 2, serials: ['SN-A', 'SN-A'] })).body.error.code).toBe('DUPLICATE_SERIAL');
    const unknown = await dispatch({ requestId: id, qty: 2, serials: ['SN-A', 'SN-Z'] });
    expect(unknown.status).toBe(422); expect(unknown.body.error.code).toBe('UNKNOWN_SERIAL');
    const ok = await dispatch({ requestId: id, qty: 2, serials: ['SN-B', 'SN-A'] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const shp = (await get('wh', `/ops/shipments/${ok.body.result.shipmentId ?? ok.body.refId}`)).body;
    expect(shp).toMatchObject({ shipped: 2, awaiting: 2, from: 'LOC-CW', to: 'LOC-DS', serialized: true });
    expect(shp.serials).toEqual([
      { serialNo: 'SN-A', event: 'Listed', from: 'LOC-CW', to: 'LOC-DS' },
      { serialNo: 'SN-B', event: 'Listed', from: 'LOC-CW', to: 'LOC-DS' }]);
    expect((await db.query("SELECT count(*)::int AS n FROM serials WHERE part_id = 'SP-002' AND status = 'In Transit' AND custody_type = 'shipment'")).rows[0].n).toBe(2);
    const id2 = await submit(1, 'SP-002');
    await approve(id2, 1);
    const moved = await dispatch({ requestId: id2, qty: 1, serials: ['SN-A'] });
    expect(moved.status).toBe(422); expect(moved.body.error.code).toBe('SERIAL_NOT_IN_STOCK');
    // serial numbers stay off-chain (BR-11)
    const chain = JSON.stringify((await db.query('SELECT value FROM ledger_state')).rows) + JSON.stringify((await db.query('SELECT ledger_args FROM operations')).rows);
    expect(chain).not.toContain('SN-A');
  });

  it('lets only Warehouse dispatch (Management 403, a unit 403), and validates the body before sending', async () => {
    const q = (await get('wh', '/ops/fulfilment-queue')).body.items.find((x: { dispatchable: number }) => x.dispatchable > 0);
    expect((await post('mgt', '/ops/shipments', { requestId: q.requestId, qty: 1 })).status).toBe(403);
    expect((await post('unit', '/ops/shipments', { requestId: q.requestId, qty: 1 })).status).toBe(403);
    expect((await post('wh', '/ops/shipments', { requestId: q.requestId, qty: 0 })).status).toBe(400);
    expect((await post('wh', '/ops/shipments', { requestId: q.requestId, qty: 1, carrierId: 'NO-SUCH' })).status).toBe(400);
    expect((await post('wh', '/ops/shipments', { requestId: 'RQ-2026-999999', qty: 1 })).status).toBe(404);
    expect((await get('unit', '/ops/shipments')).status).toBe(403);
  });
});

describe('P2-03 ContinueAllocation (CC-12)', () => {
  it('refuses a manual continue with nothing to allocate (409 NOTHING_TO_ALLOCATE)', async () => {
    const r = await post('wh', '/ops/allocations/continue', { partId: 'SP-001', locationId: 'LOC-CW' });
    expect(r.status, JSON.stringify(r.body)).toBe(409); expect(r.body.error.code).toBe('NOTHING_TO_ALLOCATE');
    expect((await post('mgt', '/ops/allocations/continue', { partId: 'SP-001', locationId: 'LOC-CW' })).status).toBe(403);
  });

  it('after an AllocationPending (27 waiters, 25 per transaction) the gateway queues one ContinueAllocation per stock state and the Resumer sends it', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 27; i++) { const id = await submit(1, 'SP-003'); await approve(id, 1); ids.push(id); }
    const o = await post('wh', '/ops/inventory/opening-stock', { partId: 'SP-003', locationId: 'LOC-CW', onHand: 30, source: 'Physical count 15 Dec 2026 (synthetic)' });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    await projected('ops', 'wh', o.body.operationId);
    expect(await inventory('SP-003')).toMatchObject({ onHand: 30, reserved: 25, available: 5, waitingRequests: 2, allocationPending: true });
    const created = await enqueueContinueAllocation(db, identities);
    expect(created.length).toBe(1);
    expect(await enqueueContinueAllocation(db, identities)).toEqual([]);          // same stock state: no second one
    await resumeOnce({ db, ledger: supply, settings }, { portals: ['ops'], reconcileAlertMs: 60_000 });
    let done: { state: string; kind: string; projection_status: string } | undefined;
    for (let i = 0; i < 300 && done?.projection_status !== 'applied'; i++) {
      done = (await db.query<{ state: string; kind: string; projection_status: string }>('SELECT state, kind, projection_status FROM operations WHERE operation_id = $1', [created[0]])).rows[0];
      await new Promise(res => setTimeout(res, 20));
    }
    expect(done).toMatchObject({ state: 'committed', kind: 'ContinueAllocation', projection_status: 'applied' });
    expect(await inventory('SP-003')).toMatchObject({ reserved: 27, available: 3, waitingRequests: 0, allocationPending: false });
    // FIFO in approval order: the last two approved are the ones served by the continue
    for (const id of ids) expect((await get('mgt', `/ops/requests/${id}`)).body.status).toBe('Reserved');
    expect(await enqueueContinueAllocation(db, identities)).toEqual([]);
  }, 60_000);
});

describe('P2-03 automatic ContinueAllocation after a failure', () => {
  it('queues the same stock state again when the earlier automatic operation failed, and stops after the retry limit', async () => {
    // A synthetic AllocationPending row (PGlite only; removed again so the projection check below stays exact).
    await db.query(`INSERT INTO gp2_stock (part_id, location_id, on_hand, reserved, quarantined, shortfall, on_order, ledger_block, ledger_tx_index) VALUES ('SP-009', 'LOC-CW', 3, 0, 0, 1, 0, 9999, 0)`);
    await db.query(`INSERT INTO fifo_waits (part_id, location_id, approval_seq, request_id, ledger_block, ledger_tx_index) VALUES ('SP-009', 'LOC-CW', 1, 'RQ-FAKE', 9999, 0)`);
    try {
      const first = await enqueueContinueAllocation(db, identities);
      expect(first.length).toBe(1);
      expect(await enqueueContinueAllocation(db, identities)).toEqual([]);              // still open: nothing new
      const keys: string[] = [];
      for (let i = 1; i <= 6; i++) {
        await db.query("UPDATE operations SET state = 'failed', rule = 'CONCURRENT_UPDATE', resolved_at = now() WHERE kind = 'ContinueAllocation' AND ref_id = 'SP-009/LOC-CW' AND resolved_at IS NULL");
        const again = await enqueueContinueAllocation(db, identities);
        if (i <= 5) expect(again.length, `retry ${i}`).toBe(1); else expect(again).toEqual([]);
        if (again[0]) keys.push((await db.query<{ k: string }>('SELECT idempotency_key AS k FROM operations WHERE operation_id = $1', [again[0]])).rows[0].k);
      }
      expect(keys.map(k => k.split(':').at(-1))).toEqual(['retry-1', 'retry-2', 'retry-3', 'retry-4', 'retry-5']);
    } finally {
      await db.query("DELETE FROM fifo_waits WHERE request_id = 'RQ-FAKE'");
      await db.query("DELETE FROM gp2_stock WHERE part_id = 'SP-009' AND location_id = 'LOC-CW'");
      // operations are kept by design (append-only); the synthetic ones all end failed here
      await db.query("UPDATE operations SET state = 'failed', rule = 'CONCURRENT_UPDATE', resolved_at = now() WHERE ref_id = 'SP-009/LOC-CW' AND resolved_at IS NULL");
    }
  });
});

describe('P2-05 projection and P2-08 legacy shipments', () => {
  it('lists GP2 shipments and GP1 shipments as Legacy (read-only); ?legacy=false leaves GP1 out', async () => {
    const all = (await get('wh', '/ops/shipments')).body.items as { legacy: boolean; shipmentId: string }[];
    expect(all.some(s => s.legacy)).toBe(true);
    expect(all.filter(s => !s.legacy).length).toBe(3);
    const gp2 = (await get('wh', '/ops/shipments?legacy=false')).body.items as { legacy: boolean }[];
    expect(gp2.every(s => !s.legacy)).toBe(true);
    const gp1 = all.find(s => s.legacy)!;
    expect((await get('wh', `/ops/shipments/${gp1.shipmentId}`)).status).toBe(404);   // GP1 detail stays in GP1
  });

  it('keeps every typed table equal to ledger_state, Σ reserved = stock.reserved ≤ onHand, and shipments sum to shipped', async () => {
    expect(await verifyTypedProjection(db)).toEqual([]);
    const bad = (await db.query(`SELECT s.part_id FROM gp2_stock s LEFT JOIN (SELECT part_id, sum(reserved_qty)::int AS r FROM supply_requests WHERE ledger_kind = 'supply' GROUP BY part_id) q
      ON q.part_id = s.part_id WHERE s.reserved <> COALESCE(q.r, 0) OR s.reserved > s.on_hand OR s.on_hand < 0`)).rows;
    expect(bad).toEqual([]);
    const ship = (await db.query<{ r: string; s: number }>("SELECT request_id AS r, sum(shipped_qty)::int AS s FROM gp2_shipments GROUP BY request_id")).rows;
    for (const x of ship) expect((await get('mgt', `/ops/requests/${x.r}`)).body.quantities.inTransit).toBe(x.s);
  });

  it('per-block check (G2 item 2): no negative value and Σreserved ≤ onHand in every block; it catches a broken state', async () => {
    const cp = (await readCheckpoint(db))!;
    const r = await blockcheck(supply, cp.complete ? cp.block : cp.block - 1, ['SP-003']);
    expect(r.violations).toEqual([]);
    expect(r.blocks).toBeGreaterThan(50);
    expect(r.maxReserved['SP-003']).toBe(27);
    const out: { problem: string }[] = [];
    checkState(new Map([['\u0000stock\u0000P\u0000W\u0000', { onHand: 1, reserved: 2, quarantined: 0, shortfall: 0, onOrder: -1 }]]), 7, out as never);
    expect(out.map(o => o.problem)).toEqual(['onOrder = -1', 'reserved 2 > onHand 1', 'stock.reserved 2 ≠ Σ request reserved 0', 'stock.onOrder -1 ≠ Σ open order quantity 0']);
  });
});
