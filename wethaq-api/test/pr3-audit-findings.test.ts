// PR 3 (audit findings F-06, F-08, F-11) on the local supply ledger (the real WethaqSupply code in-process, never Fabric
// evidence) and PGlite, with the projector running.
// F-06: the need list shows when a shortfall need has nothing uncovered (display only; CC-16 still decides).
// F-08: where the repeat warning is calculated and enforced, with fixed timestamps at the window's edges.
// F-11: only settings the system reads are listed, only two are editable, and every portal gets min_reason_chars.
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { readRoleIdentities } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { closableAsCovered, repeatWarning } from '../src/gp2/phase01Routes.js';
import { startProjector } from '../src/gp2/projector.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger; let projector: ReturnType<typeof startProjector>;
const tok: Record<string, string> = {}; const portalOf: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `pr3-key-${++n}-${Date.now()}`;
const REASON = 'Planned maintenance of two vehicles this week';
const post = (who: string, path: string, body: unknown) => request(app).post(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', key()).send(body as object);
const put = (who: string, path: string, body: unknown) => request(app).put(`/api/v1${path}`).set(as(who)).set('Idempotency-Key', key()).send(body as object);
const get = (who: string, path: string) => request(app).get(`/api/v1${path}`).set(as(who));

async function projected(who: string, operationId: string) {
  for (let i = 0; i < 200; i++) {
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
async function submit(qty: number, partId: string) {
  const b = await ok('unit', '/unit/requests', { partId, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: REASON }, 201);
  return b.result.requestId as string;
}
async function account(userId: string, name: string, email: string, role: string, portal: string, scope: { supplierId?: string; carrierId?: string } = {}) {
  const mgt = (await db.query<{ password_hash: string; org_id: string; role_id: string }>("SELECT password_hash, org_id, role_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0];
  await db.transaction(async q => {
    await q.query('INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, supplier_id, carrier_id) VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8)',
      [userId, name, email, mgt.password_hash, mgt.role_id, mgt.org_id, scope.supplierId ?? null, scope.carrierId ?? null]);
    await q.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
    await q.query('UPDATE users SET portal = $2 WHERE user_id = $1', [userId, portal]);
    await q.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [userId, role]);
  });
}
const needs = async (who = 'proc') => (await get(who, '/ops/purchase-needs')).body.items as { needId: string; source: string; requestId: string | null; status: string; unordered: number; uncovered: number | null; closableAsCovered: boolean }[];
const setting = async (k: string) => (await db.query<{ value: unknown }>('SELECT value FROM app_settings WHERE key = $1', [k])).rows[0]?.value;

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'pr3-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  await db.query(`INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Gulf Aero Parts (demo)', 'wq-supplier-SUP-1')`);
  await db.query(`INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-1', 'Riyadh Freight (demo)', 'wq-delivery-CAR-1')`);
  await account('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', 'Management', 'ops');
  await account('USR-PROC-1', 'Procurement Officer', 'procurement@wethaq.demo', 'Procurement', 'ops');
  await account('USR-AUD-1', 'Auditor One', 'auditor1@wethaq.demo', 'Auditor', 'ops');
  await account('USR-SUP-1', 'Supplier One', 'supplier1@wethaq.demo', 'Supplier', 'supplier', { supplierId: 'SUP-1' });
  await account('USR-CAR-1', 'Carrier One', 'carrier1@wethaq.demo', 'Delivery', 'delivery', { carrierId: 'CAR-1' });
  for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['mgt2', 'management2@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'],
    ['proc', 'procurement@wethaq.demo', 'ops'], ['aud', 'auditor1@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit'], ['sup', 'supplier1@wethaq.demo', 'supplier'],
    ['car', 'carrier1@wethaq.demo', 'delivery']]) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
    expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
    tok[who] = res.body.token; portalOf[who] = portal;
  }
  expect((await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' })).status).toBe(200);
  for (const part of ['SP-001', 'SP-002', 'SP-003', 'SP-008']) expect((await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 50, validFrom: '2026-01-01' })).status).toBe(200);
  await ok('wh', '/ops/inventory/opening-stock', { partId: 'SP-001', locationId: 'LOC-CW', onHand: 3, source: 'Physical count 14 Dec 2026 (synthetic)' }, 201);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

describe('F-06 purchase needs with nothing uncovered', () => {
  let shortfallNeed = ''; let manualNeed = '';

  it('a shortfall need shows the part\'s uncovered quantity; it is closable as covered only when approved, open and nothing is uncovered', async () => {
    const id = await submit(5, 'SP-001');
    await ok('mgt', `/ops/requests/${id}/approval`, { approvedQty: 5 });                                    // 3 reserved, 2 short -> a Raised need
    let row = (await needs()).find(x => x.requestId === id)!;
    shortfallNeed = row.needId;
    expect(row).toMatchObject({ source: 'shortfall', status: 'Raised', unordered: 2, uncovered: 2, closableAsCovered: false });
    await ok('mgt2', `/ops/purchase-needs/${shortfallNeed}/decision`, { approve: true, reason: 'Shortfall confirmed for the open request' });
    row = (await needs()).find(x => x.needId === shortfallNeed)!;
    expect(row).toMatchObject({ status: 'Approved', uncovered: 2, closableAsCovered: false });                // positive uncovered
  });

  it('follows the coverage as it changes, never changes the status, and the detail screen agrees', async () => {
    await db.query("UPDATE gp2_stock SET shortfall = 0 WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'");   // as if the shortfall were met
    for (const who of ['proc', 'mgt', 'aud', 'wh']) {
      const row = (await needs(who)).find(x => x.needId === shortfallNeed)!;
      expect(row, who).toMatchObject({ status: 'Approved', unordered: 2, uncovered: 0, closableAsCovered: true });
    }
    expect((await get('mgt', `/ops/purchase-needs/${shortfallNeed}`)).body).toMatchObject({ status: 'Approved', coverage: { uncovered: 0 }, closableAsCovered: true });
    await db.query("UPDATE gp2_stock SET on_order = 1, shortfall = 2 WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'");
    expect((await needs()).find(x => x.needId === shortfallNeed)).toMatchObject({ uncovered: 1, closableAsCovered: false });
    await db.query("UPDATE gp2_stock SET on_order = 0, shortfall = 2 WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'");
  });

  it('the ledger still decides: Close as covered is rejected (NotCovered) when the ledger shows uncovered demand, whatever the list said', async () => {
    await db.query("UPDATE gp2_stock SET shortfall = 0 WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'");   // the projection says 0, the ledger says 2
    expect((await needs()).find(x => x.needId === shortfallNeed)!.closableAsCovered).toBe(true);
    const r = await post('proc', `/ops/purchase-needs/${shortfallNeed}/purchase-rejection`, { reason: 'Covered', note: 'Nothing uncovered according to the list' });
    expect(r.body.error).toMatchObject({ code: 'NOT_COVERED', state: 'rejected', rule: 'NotCovered', recordedOnLedger: true, details: { uncovered: 2 } });
    await db.query("UPDATE gp2_stock SET shortfall = 2 WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'");
    expect((await get('proc', `/ops/purchase-needs/${shortfallNeed}`)).body).toMatchObject({ status: 'Approved', quantities: { unordered: 2 } });
  });

  it('manual needs and closed needs are never marked, whatever the stock says', async () => {
    const raised = await ok('wh', '/ops/purchase-needs', { partId: 'SP-002', qty: 1, reason: 'Spare kept for the next inspection cycle' }, 201);
    manualNeed = raised.result.needId;
    await db.query("INSERT INTO gp2_stock (part_id, location_id, on_hand, reserved, quarantined, on_order, shortfall, opening_qty, ledger_block, ledger_tx_index) VALUES ('SP-002', 'LOC-CW', 0, 0, 0, 0, 0, 0, 0, 0) ON CONFLICT (part_id, location_id) DO UPDATE SET shortfall = 0, on_order = 0");
    await ok('mgt', `/ops/purchase-needs/${manualNeed}/decision`, { approve: true, reason: 'Spare approved for the inspection cycle' });
    expect((await needs()).find(x => x.needId === manualNeed)).toMatchObject({ source: 'manual', status: 'Approved', uncovered: null, closableAsCovered: false });
    await ok('proc', `/ops/purchase-needs/${manualNeed}/purchase-rejection`, { reason: 'Rejected', note: 'Not needed after the inspection review' });
    expect((await needs()).find(x => x.needId === manualNeed)).toMatchObject({ closableAsCovered: false });
    expect(closableAsCovered('shortfall', 'Closed – Covered', 0, 0)).toBe(false);
    expect(closableAsCovered('shortfall', 'Ordered', 0, 0)).toBe(false);
    expect(closableAsCovered('forecast', 'Approved', 2, 0)).toBe(false);
    expect(closableAsCovered('shortfall', 'Partially Ordered', 1, 0)).toBe(true);
  });

  it('roles outside operations cannot read the list', async () => {
    for (const who of ['unit', 'sup', 'car']) expect((await get(who, '/ops/purchase-needs')).status, who).toBeGreaterThanOrEqual(403);
  });
});

describe('F-08 repeat warning: calculated in the API, enforced by the API, checked for consistency by the chaincode', () => {
  const AS_OF = new Date('2026-06-30T12:00:00.000Z');
  const DAY = 86_400_000;
  let subject = ''; let prior = '';
  const row = async (id: string) => (await db.query<{ request_id: string; location_id: string; part_id: string; requested_at: string }>(
    'SELECT request_id, location_id, part_id, requested_at FROM supply_requests WHERE request_id = $1', [id])).rows[0];
  const at = (id: string, t: Date) => db.query('UPDATE supply_requests SET requested_at = $2 WHERE request_id = $1', [id, t.toISOString()]);
  const warn = async () => repeatWarning(db, await row(subject), AS_OF);

  beforeAll(async () => {
    prior = await submit(1, 'SP-003'); subject = await submit(1, 'SP-003');
    await at(subject, new Date(AS_OF.getTime() - 3_600_000));                                                    // one hour before the approval time
  });

  it('counts a request inside the window, exactly at its start, and not one just before it', async () => {
    await at(prior, new Date(AS_OF.getTime() - 30 * DAY + 1));
    expect(await warn()).toMatchObject({ required: true, days: 30, prior: [{ requestId: prior }] });
    await at(prior, new Date(AS_OF.getTime() - 30 * DAY));
    expect((await warn()).required).toBe(true);                                                                  // the start is included
    await at(prior, new Date(AS_OF.getTime() - 30 * DAY - 1));
    expect((await warn()).required).toBe(false);
  });

  it('follows repeat_warning_days', async () => {
    await at(prior, new Date(AS_OF.getTime() - 30 * DAY - 1));
    await db.query("UPDATE app_settings SET value = '31' WHERE key = 'repeat_warning_days'");
    expect(await warn()).toMatchObject({ required: true, days: 31 });
    await at(prior, new Date(AS_OF.getTime() - 30 * DAY + 1));
    await db.query("UPDATE app_settings SET value = '29' WHERE key = 'repeat_warning_days'");
    expect(await warn()).toMatchObject({ required: false, days: 29 });
    await db.query("UPDATE app_settings SET value = '30' WHERE key = 'repeat_warning_days'");
  });

  it('ignores Rejected and Cancelled requests', async () => {
    await at(prior, new Date(AS_OF.getTime() - DAY));
    for (const status of ['Rejected', 'Cancelled']) {
      await db.query('UPDATE supply_requests SET status = $2 WHERE request_id = $1', [prior, status]);
      expect((await warn()).required, status).toBe(false);
    }
    await db.query("UPDATE supply_requests SET status = 'Submitted' WHERE request_id = $1", [prior]);
    expect((await warn()).required).toBe(true);
  });

  it('counts older requests and the same instant, not newer ones', async () => {
    const s = new Date((await row(subject)).requested_at).getTime();
    await at(prior, new Date(s - 60_000)); expect((await warn()).required).toBe(true);
    await at(prior, new Date(s)); expect((await warn()).required).toBe(true);
    await at(prior, new Date(s + 60_000)); expect((await warn()).required).toBe(false);
  });

  it('approval: refused before the ledger without acknowledgement and a long enough reason, accepted with both, and on the ledger', async () => {
    const older = await submit(1, 'SP-008'); const newer = await submit(1, 'SP-008');
    const opsFor = async (id: string) => Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM operations WHERE ref_id = $1 AND kind <> 'SubmitRequest'", [id])).rows[0].n);
    for (const [body, expected] of [
      [{ approvedQty: 1 }, 'REPEAT_WARNING_NOT_ACKNOWLEDGED'],
      [{ approvedQty: 1, acknowledgeRepeatWarning: true }, 'REPEAT_WARNING_NOT_ACKNOWLEDGED'],
      [{ approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'fourteen chars' }, 'REPEAT_WARNING_NOT_ACKNOWLEDGED'],
      [{ approvedQty: 1, repeatWarningReason: 'Second batch for the same maintenance job' }, 'REPEAT_WARNING_NOT_ACKNOWLEDGED']
    ] as const) {
      const r = await post('mgt', `/ops/requests/${newer}/approval`, body);
      expect([r.status, r.body.error?.code], JSON.stringify(body)).toEqual([422, expected]);
      expect(r.body.error?.min, 'the answer carries the current minimum (F-11)').toBe(15);
    }
    expect(await opsFor(newer)).toBe(0);                                                                          // nothing reached the ledger
    await ok('mgt', `/ops/requests/${newer}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Second batch for the same maintenance job' });
    const onLedger = (await db.query<{ value: { repeatWarning: { required: boolean; acknowledged: boolean; reasonHash?: string } } }>(
      "SELECT value FROM ledger_state WHERE object_type = 'req' AND attributes[1] = $1", [newer])).rows[0].value;
    expect(onLedger.repeatWarning).toMatchObject({ required: true, acknowledged: true, reasonHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The older request: the newer one is not counted for it, so it is approved without a warning.
    const review = await get('mgt', `/ops/requests/${older}/review`);
    expect(review.body.repeatWarning.required).toBe(false);
    await ok('mgt', `/ops/requests/${older}/approval`, { approvedQty: 1 });
  });
});

describe('F-11 settings integrity', () => {
  it('lists only settings the system reads; only repeat_warning_days and min_reason_chars are editable', async () => {
    for (const who of ['mgt', 'aud']) {
      const items = (await get(who, '/ops/settings')).body.items as { key: string; editable: boolean }[];
      const keys = items.map(i => i.key);
      expect(keys, who).not.toContain('mvcc_retries');
      expect(keys, who).not.toContain('hold_alert_minutes');
      expect(Object.fromEntries(items.map(i => [i.key, i.editable]))).toEqual({
        default_lead_days: false, forecast_max_age_days: false, min_reason_chars: true, quota_timezone: false, repeat_warning_days: true, warm_up_gamma: false, warm_up_months: false
      });
    }
  });

  it('refuses changes to unused and read-only settings and keeps their stored rows unchanged', async () => {
    const before = { mvcc: await setting('mvcc_retries'), hold: await setting('hold_alert_minutes'), age: await setting('forecast_max_age_days') };
    for (const k of ['mvcc_retries', 'hold_alert_minutes', 'forecast_max_age_days', 'warm_up_months', 'quota_timezone']) {
      const r = await put('mgt', `/ops/settings/${k}`, { value: 3 });
      expect([r.status, r.body.error?.code], k).toEqual([404, 'NOT_FOUND']);
    }
    expect({ mvcc: await setting('mvcc_retries'), hold: await setting('hold_alert_minutes'), age: await setting('forecast_max_age_days') }).toEqual(before);
    expect((await put('aud', '/ops/settings/min_reason_chars', { value: 20 })).status).toBe(403);               // no new permission
    expect((await put('wh', '/ops/settings/min_reason_chars', { value: 20 })).status).toBe(403);
  });

  it('gives every portal the current min_reason_chars, also to sessions opened before the change, and the server enforces it', async () => {
    const all = ['unit', 'mgt', 'proc', 'wh', 'aud', 'sup', 'car'];
    for (const who of all) expect((await get(who, '/auth/me')).body.rules, who).toEqual({ minReasonChars: 15 });
    expect((await put('mgt', '/ops/settings/min_reason_chars', { value: 20 })).status).toBe(200);
    try {
      for (const who of all) expect((await get(who, '/auth/me')).body.rules, who).toEqual({ minReasonChars: 20 });  // same tokens as before
      expect((await get('unit', '/unit/reason-codes')).body.minReasonChars).toBe(20);
      // 16 characters: enough for the old 15, refused now, with the current minimum in the answer.
      const r = await post('unit', '/unit/requests', { partId: 'SP-002', quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Sixteen chars ok' });
      expect([r.status, r.body.error?.code, r.body.error?.min]).toEqual([422, 'REASON_TOO_SHORT', 20]);
      const empty = await post('wh', '/ops/purchase-needs', { partId: 'SP-002', qty: 1 });
      expect([empty.status, empty.body.error?.code, empty.body.error?.min]).toEqual([422, 'REASON_TOO_SHORT', 20]);
      await ok('unit', '/unit/requests', { partId: 'SP-002', quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Twenty characters ok' }, 201);
    } finally {
      expect((await put('mgt', '/ops/settings/min_reason_chars', { value: 15 })).status).toBe(200);
    }
    // 20 -> 15: the same sessions get the lower value, and 16 characters are accepted again.
    for (const who of all) expect((await get(who, '/auth/me')).body.rules, who).toEqual({ minReasonChars: 15 });
    await ok('unit', '/unit/requests', { partId: 'SP-002', quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Sixteen chars ok' }, 201);
  });
});

describe('F-02 the ledger that answers is named by the server', () => {
  it('local mode: the session and Verify say local, never Fabric', async () => {
    expect((await get('unit', '/auth/me')).body.ledgerKind).toBe('local');
    const id = (await db.query<{ request_id: string }>("SELECT request_id FROM supply_requests WHERE ledger_kind = 'supply' ORDER BY request_id LIMIT 1")).rows[0].request_id;
    const v = await get('mgt', `/ops/requests/${id}/verify`);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ ledgerKind: 'local', ledger: { block: expect.any(Number) } });   // ledger position kept
  });

  it('a ledger object that reports fabric is named fabric (stand-in object over the local ledger: NOT Fabric evidence)', async () => {
    const standIn = Object.create(supply, { kind: { value: 'fabric' } }) as LocalSupplyLedger;
    const other = createApp({ db, ledger: localLedger(db), config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
      gp2: { ledger: standIn as never, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'pr3-standin' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
    try {
      expect((await request(other).get('/api/v1/auth/me').set(as('aud'))).body.ledgerKind).toBe('fabric');
      const id = (await db.query<{ request_id: string }>("SELECT request_id FROM supply_requests WHERE ledger_kind = 'supply' ORDER BY request_id LIMIT 1")).rows[0].request_id;
      expect((await request(other).get(`/api/v1/ops/requests/${id}/verify`).set(as('aud'))).body.ledgerKind).toBe('fabric');
    } finally { await other.sync.stop(); }
  });
});
