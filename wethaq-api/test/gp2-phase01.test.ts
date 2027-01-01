// Phase 01 API (P1-05, P1-10..P1-12): the request loop through the portals on the local supply ledger (the real
// WethaqSupply code in-process, never Fabric evidence) and PGlite, with the projector running.
// API-AC-02..06, 09, 10, 25, 26; SoD and scope checks (403 / 404); the typed projection equals ledger_state.
import { textCommitmentHash } from '../src/gp2/textCommitment.js';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { readRoleIdentities } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { startProjector } from '../src/gp2/projector.js';
import { verifyTypedProjection } from '../src/gp2/projection.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger; let projector: ReturnType<typeof startProjector>;
const tok: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `p01-key-${++n}-${Date.now()}`;
const REASON = 'Planned maintenance of two vehicles this week';

const post = (who: string, path: string, body: unknown, k = key()) => request(app).post(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', k).send(body as object);
const put = (who: string, path: string, body: unknown, k = key()) => request(app).put(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', k).send(body as object);
const get = (who: string, path: string) => request(app).get(`/api/v1${path}`).set(as(who));
/** Waits until the projector has applied the operation (projectionStatus applied). */
async function projected(portal: string, who: string, operationId: string) {
  for (let i = 0; i < 200; i++) {
    const r = await get(who, `/${portal}/operations/${operationId}`);
    if (r.body.projectionStatus === 'applied') return r.body;
    await new Promise(res => setTimeout(res, 20));
  }
  throw new Error(`operation ${operationId} was not projected`);
}
async function submit(qty: number, partId = 'SP-001', who = 'unit') {
  const r = await post(who, '/unit/requests', { partId, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON });
  expect(r.status).toBe(201);
  await projected('unit', who, r.body.operationId);
  return r.body.result.requestId as string;
}

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'p01-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  // A second Management account (FDP-08: one account, one portal) for the SoD checks.
  const mgt = (await db.query<{ user_id: string; password_hash: string; org_id: string; role_id: string }>("SELECT user_id, password_hash, org_id, role_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0];
  await db.query(`INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active) VALUES ('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', $1, $2, $3, true)`, [mgt.password_hash, mgt.role_id, mgt.org_id]);
  await db.query(`INSERT INTO user_roles (user_id, role) VALUES ('USR-MGT-2', 'Management') ON CONFLICT DO NOTHING`);
  for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit'], ['admin', 'admin@wethaq.demo', 'ops']]) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
    expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
    tok[who] = res.body.token;
  }
  // Ledger setup through the portals: warehouse, policies for LOC-DS and an opening balance.
  const cfg = await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' });
  expect(cfg.status, JSON.stringify(cfg.body)).toBe(200);
  for (const part of ['SP-001', 'SP-002']) {
    const p = await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 50, validFrom: '2026-01-01' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
  }
  const o = await post('wh', '/ops/inventory/opening-stock', { partId: 'SP-001', locationId: 'LOC-CW', onHand: 10, source: 'Physical count 14 Dec 2026 (synthetic)' });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  await projected('ops', 'wh', o.body.operationId);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

describe('P1-05 submit (API-AC-02..04)', () => {
  it('shows the unit its catalog and reason codes', async () => {
    const cat = await get('unit', '/unit/catalog');
    expect(cat.status).toBe(200);
    expect(cat.body.items.map((i: { partId: string }) => i.partId)).toEqual(['SP-001', 'SP-002']);
    expect(cat.body.items[0]).toMatchObject({ monthlyQuota: 50, remainingThisMonth: 50 });
    const rc = await get('unit', '/unit/reason-codes');
    expect(rc.body.minReasonChars).toBe(15);
    expect(rc.body.items.length).toBeGreaterThanOrEqual(4);
  });

  it('submits a request: 201, Submitted on the ledger and in the projection, reason text off-chain with its hash on-chain', async () => {
    const id = await submit(4);
    const r = await get('unit', `/unit/requests/${id}`);
    expect(r.body).toMatchObject({ requestId: id, status: 'Submitted', requestedQty: 4, reason: REASON, unitId: 'LOC-DS', warehouseId: 'LOC-CW', quantities: null });
    expect(r.body.timeline[0]).toMatchObject({ step: 'Submitted', state: 'committed' });
    const codes = (await get('unit', '/unit/reason-codes')).body.items;
    expect(r.body.reasonLabel).toBe(codes.find((c: { code: string }) => c.code === r.body.reasonCode).label);
    const row = (await db.query<{ value: { reasonHash: string; reason?: string } }>(`SELECT value FROM ledger_state WHERE object_type = 'req' AND attributes[1] = $1`, [id])).rows[0];
    expect(row.value.reason).toBeUndefined();
    expect(row.value.reasonHash).toMatch(/^[0-9a-f]{64}$/);
    const saved = (await db.query<{ text_hash: string; commitment_nonce: string | null }>("SELECT text_hash, commitment_nonce FROM gp2_content WHERE ref_id = $1 AND field = 'reason'", [id])).rows[0];
    expect(saved.commitment_nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(row.value.reasonHash).toBe(textCommitmentHash(REASON, saved.commitment_nonce));
    expect(row.value.reasonHash).not.toBe(textCommitmentHash(REASON));
    expect(JSON.stringify(row.value)).not.toContain(saved.commitment_nonce);
    expect(JSON.stringify(r.body)).not.toContain(saved.commitment_nonce);
  });

  it('replays the same key with the same body and refuses it with another body (API-AC-03)', async () => {
    const k = key();
    const body = { partId: 'SP-001', quantity: 1, priority: 'Urgent', reasonCode: 'OPERATIONAL_NEED', reason: REASON };
    const a = await post('unit', '/unit/requests', body, k);
    const b = await post('unit', '/unit/requests', body, k);
    expect(a.status).toBe(201); expect(b.status).toBe(201);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body.operationId).toBe(a.body.operationId);
    const c = await post('unit', '/unit/requests', { ...body, quantity: 2 }, k);
    expect(c.status).toBe(409); expect(c.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('refuses a short reason (422, nothing sent), a missing key (400) and an unauthorized part (422 recorded on the ledger)', async () => {
    const short = await post('unit', '/unit/requests', { partId: 'SP-001', quantity: 1, priority: 'Routine', reasonCode: 'OPERATIONAL_NEED', reason: 'too short' });
    expect(short.status).toBe(422); expect(short.body.error.code).toBe('REASON_TOO_SHORT');
    expect((await request(app).post('/api/v1/unit/requests').set(as('unit')).send({})).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const na = await post('unit', '/unit/requests', { partId: 'SP-003', quantity: 1, priority: 'Routine', reasonCode: 'OPERATIONAL_NEED', reason: REASON });
    expect(na.status).toBe(422);
    expect(na.body.error).toMatchObject({ code: 'ITEM_NOT_AUTHORIZED', recordedOnLedger: true, state: 'rejected' });
  });

  it('keeps Management out of the unit portal and a unit out of ops (403)', async () => {
    expect((await get('mgt', '/unit/requests')).body.error.code).toBe('WRONG_PORTAL');
    expect((await get('unit', '/ops/requests')).body.error.code).toBe('WRONG_PORTAL');
    expect((await get('wh', '/ops/requests/RQ-X/review')).body.error.code).toBe('FORBIDDEN_ROLE');
    expect((await post('admin', '/ops/requests/RQ-X/approval', { approvedQty: 1 })).body.error.code).toBe('FORBIDDEN_ROLE');
  });
});

describe('P1-10 review and decisions (API-AC-05, 06, 09, 10, 25)', () => {
  it('reviews with quota, stock, history, the repeat warning and each rule; approval reserves and leaves a shortfall with a need', async () => {
    const id = await submit(12);
    const rv = await get('mgt', `/ops/requests/${id}/review`);
    expect(rv.status).toBe(200);
    expect(rv.body.quota).toMatchObject({ monthlyQuota: 50 });
    expect(rv.body.stock).toMatchObject({ warehouseId: 'LOC-CW', onHand: 10 });
    expect(rv.body.repeatWarning.required).toBe(true);           // earlier requests of SP-001 in this file
    expect(rv.body.rules.find((r: { rule: string }) => r.rule.startsWith('BR-06')).ok).toBe(true);
    // API-AC-25: a required warning without acknowledgement is 422 and nothing is sent
    const before = (await db.query('SELECT count(*)::int AS n FROM operations')).rows[0].n;
    const noAck = await post('mgt', `/ops/requests/${id}/approval`, { approvedQty: 12 });
    expect(noAck.status).toBe(422); expect(noAck.body.error.code).toBe('REPEAT_WARNING_NOT_ACKNOWLEDGED');
    expect((await db.query('SELECT count(*)::int AS n FROM operations')).rows[0].n).toBe(before);
    const ok = await post('mgt', `/ops/requests/${id}/approval`, { approvedQty: 12, acknowledgeRepeatWarning: true, repeatWarningReason: 'Second batch for the same maintenance job' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.result).toMatchObject({ reserved: 10, unallocated: 2 });
    await projected('ops', 'mgt', ok.body.operationId);
    const r = await get('mgt', `/ops/requests/${id}`);
    expect(r.body).toMatchObject({ status: 'Partially Reserved', approvedQty: 12, quantities: { reserved: 10, unallocated: 2 }, repeatWarning: { required: true, acknowledged: true } });
    const needs = await get('wh', '/ops/purchase-needs');
    expect(needs.body.items.find((x: { requestId: string }) => x.requestId === id)).toMatchObject({ qty: 2, unordered: 2, source: 'shortfall', status: 'Raised' });
    const inv = await get('wh', '/ops/inventory');
    expect(inv.body.items.find((x: { partId: string }) => x.partId === 'SP-001')).toMatchObject({ onHand: 10, reserved: 10, available: 0, shortfall: 2, openingBalance: { qty: 10, synthetic: true } });
    const queue = await get('wh', '/ops/fulfilment-queue');
    expect(queue.body.items.some((x: { requestId: string }) => x.requestId === id)).toBe(true);
  });

  it('rejects over quota with the remaining quantity (API-AC-10), 422 recorded, quantities unchanged', async () => {
    const id = await submit(45, 'SP-002');
    const a = await post('mgt', `/ops/requests/${id}/approval`, { approvedQty: 45 });
    expect(a.status).toBe(200);
    const id2 = await submit(10, 'SP-002');
    const b = await post('mgt', `/ops/requests/${id2}/approval`, { approvedQty: 10, acknowledgeRepeatWarning: true, repeatWarningReason: 'Additional need for the same week' });
    expect(b.status).toBe(422);
    expect(b.body.error).toMatchObject({ code: 'QUOTA_EXCEEDED', recordedOnLedger: true, details: { remaining: 5 } });
    expect((await get('mgt', `/ops/requests/${id2}`)).body.status).toBe('Submitted');
  });

  it('requires a reason for a reduced approval, and refuses a quantity above the request (400)', async () => {
    const id = await submit(3, 'SP-002');
    expect((await post('mgt', `/ops/requests/${id}/approval`, { approvedQty: 4, acknowledgeRepeatWarning: true, repeatWarningReason: REASON })).status).toBe(400);
    const r = await post('mgt', `/ops/requests/${id}/approval`, { approvedQty: 2, acknowledgeRepeatWarning: true, repeatWarningReason: REASON });
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('REASON_TOO_SHORT');
  });

  it('rejects with a reason; a decided request cannot be approved (409 INVALID_STATE)', async () => {
    const id = await submit(1);
    const rej = await post('mgt', `/ops/requests/${id}/rejection`, { reason: 'Not needed after the inspection result' });
    expect(rej.status).toBe(200);
    await projected('ops', 'mgt', rej.body.operationId);
    expect((await get('unit', `/unit/requests/${id}`)).body.status).toBe('Rejected');
    const again = await post('mgt', `/ops/requests/${id}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: REASON });
    expect(again.status).toBe(409); expect(again.body.error.code).toBe('INVALID_STATE');
  });
});

describe('P1-10 cancellation (API-AC-26) and scope', () => {
  it('cancels before approval; after approval it asks, Management decides, the quota is released and the waiter gets the stock', async () => {
    const pre = await submit(1);
    const c1 = await post('unit', `/unit/requests/${pre}/cancel`, { reason: 'Ordered by mistake, not required' });
    expect(c1.status).toBe(200);
    await projected('unit', 'unit', c1.body.operationId);
    expect((await get('unit', `/unit/requests/${pre}`)).body.status).toBe('Cancelled');

    // the earlier 12 (reserved 10, waiting 2) is the oldest waiter of SP-001; a new 5 waits behind it
    const holder = (await get('mgt', '/ops/requests?status=Partially%20Reserved')).body.items[0].requestId as string;
    const ask = await post('unit', `/unit/requests/${holder}/cancellation-requests`, { quantity: 10, reason: 'Maintenance job reduced to two units' });
    expect(ask.status, JSON.stringify(ask.body)).toBe(201);
    await projected('unit', 'unit', ask.body.operationId);
    expect((await get('mgt', `/ops/requests/${holder}`)).body).toMatchObject({ pendingAction: 'CancellationRequested', pendingCancelQty: 10 });
    const twice = await post('unit', `/unit/requests/${holder}/cancellation-requests`, { quantity: 1, reason: 'Maintenance job reduced again' });
    expect(twice.status).toBe(409); expect(twice.body.error.code).toBe('PENDING_CANCELLATION');
    const waiter = await submit(5);
    const ap = await post('mgt2', `/ops/requests/${waiter}/approval`, { approvedQty: 5, acknowledgeRepeatWarning: true, repeatWarningReason: 'Different vehicle, same part' });
    expect(ap.body.result).toMatchObject({ reserved: 0, unallocated: 5 });
    const d = await post('mgt', `/ops/requests/${holder}/cancellation-decision`, { approve: true, reason: 'Agreed, the job was reduced' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    // 10 cancelled: 2 from unallocated, 8 from reserved; the freed 8 go to the oldest waiter, which is the new 5
    expect(d.body.result.allocations).toEqual([{ requestId: waiter, qty: 5 }]);
    await projected('ops', 'mgt', d.body.operationId);
    expect((await get('mgt', `/ops/requests/${holder}`)).body).toMatchObject({ status: 'Reserved', quantities: { reserved: 2, cancelled: 10, unallocated: 0 } });
    expect((await get('mgt', `/ops/requests/${waiter}`)).body.status).toBe('Reserved');
    const usage = (await db.query<{ approved_qty: number; released_qty: number }>("SELECT approved_qty, released_qty FROM quota_usage WHERE unit_location_id = 'LOC-DS' AND part_id = 'SP-001'")).rows[0];
    expect(usage.released_qty).toBe(10);
  });

  it('gives a unit 404 for a request it does not own, and verifies its own request against the ledger', async () => {
    expect((await get('unit', '/unit/requests/RQ-2026-999999')).status).toBe(404);
    const id = await submit(1, 'SP-002');
    const v = await get('unit', `/unit/requests/${id}/verify`);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body).toMatchObject({ verified: true, reason: { status: 'Verified' } });
    // a changed reason text is an Integrity Mismatch, recorded once (RST-2 frame); the text is not changed back
    await db.query(`UPDATE gp2_content SET text = 'edited later' WHERE ref_type = 'req' AND ref_id = $1 AND field = 'reason'`, [id]);
    const v2 = await get('mgt', `/ops/requests/${id}/verify`);
    expect(v2.status, JSON.stringify(v2.body)).toBe(200);
    const { commitment_nonce: nonce } = (await db.query<{ commitment_nonce: string }>("SELECT commitment_nonce FROM gp2_content WHERE ref_type = 'req' AND ref_id = $1 AND field = 'reason'", [id])).rows[0];
    expect(v2.body).toMatchObject({ verified: false, reason: { status: 'Integrity Mismatch', textHash: textCommitmentHash('edited later', nonce) } });
    expect(v2.body.reason.textHash).not.toBe(textCommitmentHash('edited later'));
    expect((await db.query(`SELECT kind FROM integrity_findings WHERE ref_id = $1`, [id])).rows).toEqual([{ kind: 'Integrity Mismatch' }]);
  });

  it('Verify finds a changed person, date, priority, quantity or shown reason, and records each once (WA-20)', async () => {
    const id = await submit(2, 'SP-002');
    const findings = async () => (await db.query<{ field: string; kind: string }>('SELECT field, kind FROM integrity_findings WHERE ref_id = $1 ORDER BY finding_id', [id])).rows;
    const verify = async () => (await get('mgt', `/ops/requests/${id}/verify`)).body;
    const clean = await verify();
    expect(clean).toMatchObject({ verified: true, onLedger: true, catchingUp: false });
    expect(clean.checks.map((c: { field: string }) => c.field)).toEqual(expect.arrayContaining(['status', 'approvedQty', 'reserved', 'inTransit', 'pendingAction', 'requestedBy', 'decidedBy', 'priority', 'requestedAt']));
    for (const [column, value, field] of [['requested_by', "'USR-MGT-2'", 'requestedBy'], ['decided_by', "'USR-MGT-2'", 'decidedBy'], ['priority', "'Urgent'", 'priority'], ['requested_qty', '40', 'requestedQty'],
      ['requested_at', "now() - interval '9 days'", 'requestedAt'], ['reason', "'A different reason on the screen'", 'reason']]) {
      const old = (await db.query<{ v: unknown }>(`SELECT ${column} AS v FROM supply_requests WHERE request_id = $1`, [id])).rows[0].v;
      await db.query(`UPDATE supply_requests SET ${column} = ${value} WHERE request_id = $1`, [id]);
      const v = await verify(); await verify();
      expect(v.verified, column).toBe(false);
      if (field === 'reason') expect(v.reason.status).toBe('Integrity Mismatch');
      else expect(v.checks.filter((c: { ok: boolean }) => !c.ok).map((c: { field: string }) => c.field), column).toEqual([field]);
      expect((await findings()).at(-1)).toEqual({ field, kind: 'Integrity Mismatch' });
      await db.query(`UPDATE supply_requests SET ${column} = $2 WHERE request_id = $1`, [id, old]);
    }
    expect(await findings()).toHaveLength(6);
    expect(await verify()).toMatchObject({ verified: true });
  });

  it('Verify says that an invented request is not on the ledger, and only labels the synthetic history (WA-20)', async () => {
    const id = await submit(1, 'SP-002');
    const copy = (to: string, block: string) => db.query(`INSERT INTO supply_requests (request_id, part_id, requested_qty, location_id, priority, reason, status, requested_by, ledger_kind, warehouse_id, reason_code, reason_hash, ledger_block, ledger_tx_index)
      SELECT $2, part_id, requested_qty, location_id, priority, reason, status, requested_by, ledger_kind, warehouse_id, reason_code, reason_hash, ${block}, ledger_tx_index FROM supply_requests WHERE request_id = $1`, [id, to]);
    try {
      await copy('RQ-2026-990001', 'ledger_block'); await copy('RQ-HX-SP002-202601', '0');
      const v = await get('mgt', '/ops/requests/RQ-2026-990001/verify');
      expect(v.status, JSON.stringify(v.body)).toBe(200);
      expect(v.body).toMatchObject({ verified: false, onLedger: false, demoHistory: false, catchingUp: false, checks: [], reason: { status: 'Not On Ledger' } });
      expect((await get('unit', '/unit/requests/RQ-2026-990001/verify')).body).toMatchObject({ verified: false, onLedger: false });
      expect((await get('mgt', '/ops/requests/RQ-HX-SP002-202601/verify')).body).toMatchObject({ verified: false, onLedger: false, demoHistory: true });
      expect((await db.query("SELECT ref_id, field, kind, onchain_hash FROM integrity_findings WHERE kind = 'Not On Ledger'")).rows).toEqual([{ ref_id: 'RQ-2026-990001', field: 'request', kind: 'Not On Ledger', onchain_hash: null }]);
      const list = await get('mgt', '/ops/audit/integrity-findings?refId=RQ-2026-990001');
      expect(list.body.items[0]).toMatchObject({ kind: 'Not On Ledger', onchainHash: null });
      expect((await verifyTypedProjection(db)).map(d => d.key)).toEqual(['RQ-2026-990001']);
    } finally { await db.query("DELETE FROM supply_requests WHERE request_id IN ('RQ-2026-990001', 'RQ-HX-SP002-202601')"); }
  });

  it('Verify does not call it a difference while the projection is behind the ledger (WA-20)', async () => {
    const id = await submit(1, 'SP-002');
    projector.stop();
    try {
      const c = await post('unit', `/unit/requests/${id}/cancel`, { reason: 'No longer needed for this month' });
      expect(c.status, JSON.stringify(c.body)).toBeLessThan(300);
      expect((await get('mgt', `/ops/requests/${id}/verify`)).body).toMatchObject({ verified: false, onLedger: true, catchingUp: true });
      expect((await db.query('SELECT 1 FROM integrity_findings WHERE ref_id = $1', [id])).rows).toEqual([]);
    } finally { projector = startProjector(db, supply, { retryMs: 50, useLock: false }); }
    for (let i = 0; i < 100 && !(await get('mgt', `/ops/requests/${id}/verify`)).body.verified; i++) await new Promise(r => setTimeout(r, 20));
    expect((await get('mgt', `/ops/requests/${id}/verify`)).body).toMatchObject({ verified: true, catchingUp: false });
  });
});

describe('P1-11 projection and settings', () => {
  it('keeps every typed table equal to ledger_state (G1 item 4 frame) and Σ reserved = stock.reserved ≤ onHand', async () => {
    expect(await verifyTypedProjection(db)).toEqual([]);
    const s = (await db.query<{ reserved: number; on_hand: number; shortfall: number }>("SELECT reserved, on_hand, shortfall FROM gp2_stock WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'")).rows[0];
    const sum = (await db.query<{ r: number; u: number }>("SELECT COALESCE(sum(reserved_qty), 0)::int AS r, COALESCE(sum(unallocated_qty), 0)::int AS u FROM supply_requests WHERE ledger_kind = 'supply' AND part_id = 'SP-001'")).rows[0];
    expect(sum.r).toBe(s.reserved); expect(sum.u).toBe(s.shortfall); expect(s.reserved).toBeLessThanOrEqual(s.on_hand);
  });

  it('lets Management change a setting with an audit row, and refuses an unknown one', async () => {
    const r = await request(app).put('/api/v1/ops/settings/repeat_warning_days').set(as('mgt')).send({ value: 20 });
    expect(r.status).toBe(200);
    expect((await get('mgt', '/ops/settings')).body.items.find((i: { key: string }) => i.key === 'repeat_warning_days').value).toBe(20);
    expect((await request(app).put('/api/v1/ops/settings/quota_timezone').set(as('mgt')).send({ value: 1 })).status).toBe(404);
    expect((await request(app).put('/api/v1/ops/settings/repeat_warning_days').set(as('wh')).send({ value: 5 })).status).toBe(403);
    expect((await db.query("SELECT 1 FROM audit_log WHERE action = 'gp2.settings.update'")).rows.length).toBe(1);
    await request(app).put('/api/v1/ops/settings/repeat_warning_days').set(as('mgt')).send({ value: 30 });
  });

  it('serial numbers never reach the ledger: only sids (CT-X14 frame)', async () => {
    await db.query("UPDATE parts SET serialized = true WHERE part_id = 'SP-002'");
    const bad = await post('wh', '/ops/inventory/opening-stock', { partId: 'SP-002', locationId: 'LOC-CW', onHand: 2, serials: ['SN-1'], source: 'Physical count (synthetic)' });
    expect(bad.status).toBe(422);
    const ok = await post('wh', '/ops/inventory/opening-stock', { partId: 'SP-002', locationId: 'LOC-CW', onHand: 2, serials: ['SN-0001', 'SN-0002'], source: 'Physical count (synthetic)' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    await projected('ops', 'wh', ok.body.operationId);
    const chain = JSON.stringify((await db.query('SELECT value FROM ledger_state')).rows) + JSON.stringify((await db.query('SELECT ledger_args FROM operations')).rows);
    expect(chain).not.toContain('SN-0001');
    expect((await db.query("SELECT count(*)::int AS n FROM serials WHERE part_id = 'SP-002' AND status = 'In Stock'")).rows[0].n).toBe(2);
    expect((await db.query("SELECT serial_no FROM serial_numbers ORDER BY serial_no")).rows.map(r => r.serial_no)).toEqual(['SN-0001', 'SN-0002']);
    await db.query("UPDATE parts SET serialized = false WHERE part_id = 'SP-002'");
  });
});

describe('Parity: profiles, catalog and capped request lists', () => {
  it('returns only authorized profile data and inventory fields', async () => {
    const u = await get('unit','/unit/profile');
    expect(u.status).toBe(200); expect(u.body).toMatchObject({unitId:'LOC-DS',name:'Deployment Site',locationName:'Deployment Site'});
    expect((await get('mgt','/unit/profile')).status).toBe(403);
    const profile = await get('wh','/ops/profile');
    expect(profile.body).toEqual({name:'Operations',warehouseId:'LOC-CW'});
    expect((await get('admin','/ops/profile')).body).toEqual({name:'Operations'});
    expect((await get('unit','/ops/profile')).status).toBe(403);
    const catalog = await get('wh','/ops/catalog');
    expect(catalog.status).toBe(200); expect(catalog.body).toMatchObject({warehouseId:'LOC-CW',truncated:false});
    expect(catalog.body.items.find((x: any)=>x.partId==='SP-001')).toMatchObject({partId:'SP-001',serialized:false,unit:'units'});
    expect((await get('admin','/ops/catalog')).status).toBe(403);
    expect((await get('unit','/ops/catalog')).status).toBe(403);
  });
  it('unit list reports false below cap and true when 200 are returned', async () => {
    const before = await get('unit','/unit/requests');
    expect(before.body.truncated).toBe(false);
    expect((await get('admin','/ops/requests')).status).toBe(403);
    expect((await get('mgt','/ops/requests')).body.truncated).toBe(false);
    // Test-only cloned projection rows to check the existing cap; not a business transaction or ledger evidence.
    await db.query(`INSERT INTO supply_requests (request_id,part_id,requested_qty,location_id,priority,status,requested_by,ledger_kind,warehouse_id,reason_code,reason_hash,ledger_block,ledger_tx_index)
      SELECT 'CAP-TEST-'||g, r.part_id, 1, r.location_id, 'Routine', 'Submitted', r.requested_by, 'supply', r.warehouse_id,r.reason_code,r.reason_hash,r.ledger_block,r.ledger_tx_index
      FROM (SELECT * FROM supply_requests WHERE location_id='LOC-DS' AND ledger_kind='supply' LIMIT 1) r CROSS JOIN generate_series(1,500) g`);
    try {
      const limited = await get('unit','/unit/requests');
      expect(limited.body.items).toHaveLength(200); expect(limited.body.truncated).toBe(true);
      const ops = await get('mgt','/ops/requests');
      expect(ops.body.items).toHaveLength(500); expect(ops.body.truncated).toBe(true);
    } finally { await db.query("DELETE FROM supply_requests WHERE request_id LIKE 'CAP-TEST-%'"); }
  });
});
