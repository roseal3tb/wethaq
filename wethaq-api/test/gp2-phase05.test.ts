// Phase 05 API (P5-03..P5-06, P5-09): forecast runs, forecasts per part, the Alert Evaluator (AI-T1, AI-T2, AI-T4,
// AI-T5), alert -> purchase need (CR-16, AI-T6) and BR-14, on the local supply ledger (the real WethaqSupply code
// in-process, never Fabric evidence) and PGlite. The forecast service itself is Python (forecast-service/); here a
// succeeded run is written as the service writes it, and the shared fixture checks both sides hash alike.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { readRoleIdentities } from '../src/gp2/ledger.js';
import { localSupplyLedger, type LocalSupplyLedger } from '../src/gp2/localSupplyLedger.js';
import { startProjector } from '../src/gp2/projector.js';
import { contentCheck } from '../src/gp2/contentCheck.js';
import { canonicalRun, evaluateForecastAlerts } from '../src/gp2/forecasting.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { testDb } from './helpers.js';

const identities = readRoleIdentities(fileURLToPath(new URL('../../fabric/role-identities.conf', import.meta.url)));
let db: Db; let app: Express & { sync: { stop(): Promise<void> } }; let supply: LocalSupplyLedger; let projector: ReturnType<typeof startProjector>;
const tok: Record<string, string> = {};
const portalOf: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });
let n = 0; const key = () => `p05-key-${++n}-${Date.now()}`;
const REASON = 'Forecast shows a shortage during the lead time';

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
async function ok(who: string, path: string, body: unknown, status = 200) {
  const r = await post(who, path, body);
  expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBe(status);
  if (r.body.operationId && r.body.state === 'committed') await projected(who, r.body.operationId);
  return r.body;
}
async function account(userId: string, name: string, email: string, role: string) {
  const mgt = (await db.query<{ password_hash: string; org_id: string; role_id: string }>("SELECT password_hash, org_id, role_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0];
  await db.query('INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, portal) VALUES ($1, $2, $3, $4, $5, $6, true, $7)',
    [userId, name, email, mgt.password_hash, mgt.role_id, mgt.org_id, 'ops']);
  await db.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
  await db.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [userId, role]);
}

const PARAMS = { horizon: 6, warm_up_months: 6, gamma: 1.0, smoothing: 0.1, adi_cutoff: 1.32 };
type Row = { part_id: string; month: string; method: string; regime: string; value: number; lower: number; upper: number; history_months: number; alpha: number | null };
const flat = (part: string, value: number, cutoff = '2026-12'): Row[] => Array.from({ length: 6 }, (_, i) => {
  const t = Number(cutoff.slice(0, 4)) * 12 + Number(cutoff.slice(5, 7)) + i; const month = `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`;
  return { part_id: part, month, method: 'SES', regime: 'established', value, lower: Math.max(0, value - 2), upper: value + 2, history_months: 8, alpha: null };
});
const sha = (cutoff: string, rows: Row[]) => createHash('sha256').update(canonicalRun({ data_cutoff: cutoff, code_version: 'wethaq-forecast 1.3', params: PARAMS },
  rows.map(r => ({ ...r, run_id: '', value: String(r.value), lower: String(r.lower), upper: String(r.upper), alpha: r.alpha === null ? null : String(r.alpha) })))).digest('hex');

/** What forecast-service does with a claimed run (wethaq_forecast/service.py execute()). */
async function completeRun(runId: string, rows: Row[], cutoff = '2026-12') {
  await db.query("UPDATE forecast_runs SET state = 'running', started_at = now() WHERE run_id = $1", [runId]);
  for (const r of rows) await db.query(`INSERT INTO forecast_values (run_id, part_id, month, method, regime, value, lower, upper, history_months, alpha) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [runId, r.part_id, r.month, r.method, r.regime, r.value.toFixed(4), r.lower.toFixed(4), r.upper.toFixed(4), r.history_months, r.alpha === null ? null : r.alpha.toFixed(4)]);
  await db.query(`UPDATE forecast_runs SET state = 'succeeded', finished_at = now(), data_cutoff = $2, code_version = 'wethaq-forecast 1.3', params = $3, sha256 = $4 WHERE run_id = $1`,
    [runId, cutoff, JSON.stringify(PARAMS), sha(cutoff, rows)]);
}
async function newRun(rows: Row[]) {
  const r = await post('wh', '/ops/forecasts/runs', {});
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  await completeRun(r.body.runId, rows);
  return r.body.runId as string;
}
const openAlerts = async (part: string) => (await get('wh', '/ops/alerts?status=Open')).body.items.filter((a: { partId: string }) => a.partId === part);

beforeAll(async () => {
  db = await testDb();
  const ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  supply = await localSupplyLedger({ identities, db, batchMs: 5 });
  projector = startProjector(db, supply, { retryMs: 50, useLock: false });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: false },
    gp2: { ledger: supply, identities, portals: PORTALS, settings: { commitWaitMs: 1000, processId: 'p05-test' }, ssePollMs: 20, loginLimit: 1000, serialPepper: 'test-pepper' } }) as typeof app;
  await account('USR-PRC-1', 'Procurement One', 'procurement@wethaq.demo', 'Procurement');
  await account('USR-AUD-5', 'Auditor Five', 'auditor5@wethaq.demo', 'Auditor');
  for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'],
    ['aud', 'auditor5@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit']]) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: 'test-pass', portal });
    expect(res.status, `${email}: ${JSON.stringify(res.body)}`).toBe(200);
    tok[who] = res.body.token; portalOf[who] = portal;
  }
  expect((await put('mgt', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' })).status).toBe(200);
  for (const part of ['SP-001', 'SP-002']) expect((await put('mgt', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' })).status).toBe(200);
  // lead time 30 days for the two parts (GP1 inventory.lead_days; part_lead_days prefers the warehouse row)
  await db.query("UPDATE inventory SET lead_days = 30 WHERE part_id IN ('SP-001', 'SP-002')");
  await ok('wh', '/ops/inventory/opening-stock', { partId: 'SP-001', locationId: 'LOC-CW', onHand: 10, source: 'Physical count 15 Dec 2026 (synthetic)' }, 201);
}, 60_000);
afterAll(async () => { projector?.stop(); await supply?.close(); await app?.sync.stop(); await db?.close(); });

describe('Forecast runs (FR-AI-01, API-AC-16) and the shared canonical form (NFR-05)', () => {
  it('canonicalRun gives the sha256 the Python service gives for the same fixture (tests/test_model.py)', () => {
    const rows: Row[] = [
      { part_id: 'SP-002', month: '2027-01', method: 'SES+group', regime: 'warm_up', value: 4, lower: 0, upper: 9.1234, history_months: 3, alpha: 0.5 },
      { part_id: 'SP-001', month: '2027-01', method: 'SES', regime: 'established', value: 12.5, lower: 3.25, upper: 21.75, history_months: 8, alpha: null }];
    expect(sha('2026-12', rows)).toBe('38d65cb64e22a589a729ade6f7d6aee925720516330ad4e5794bbffd243160ed');
  });

  it('only Warehouse and Procurement queue a run; a second while one is active is 409 FORECAST_RUN_ACTIVE', async () => {
    expect((await post('mgt', '/ops/forecasts/runs', {})).status).toBe(403);
    expect((await post('unit', '/ops/forecasts/runs', {})).status).toBe(403);
    const first = await post('proc', '/ops/forecasts/runs', {});
    expect(first.status).toBe(202); expect(first.body).toMatchObject({ state: 'queued' }); expect(first.body.runId).toMatch(/^FR-\d{4}-\d{6}$/);
    const second = await post('wh', '/ops/forecasts/runs', {});
    expect(second.status).toBe(409); expect(second.body.error.code).toBe('FORECAST_RUN_ACTIVE');
    await db.query("UPDATE forecast_runs SET state = 'failed', finished_at = now(), error = 'test' WHERE run_id = $1", [first.body.runId]);
    const list = (await get('aud', '/ops/forecasts/runs')).body.items;
    expect(list[0]).toMatchObject({ runId: first.body.runId, state: 'failed', trigger: 'manual', triggeredBy: 'Procurement One' });
  });
});

describe('Alert Evaluator and alert -> purchase need (FDP-10, CR-16, CR-17)', () => {
  let run2 = ''; let alertId = ''; let sha2 = '';

  it('AI-T2: with no forecast there is no alert and forecastStatus is none, never a zero', async () => {
    const r = await evaluateForecastAlerts(db);
    expect(r).toMatchObject({ basis: 'none', raised: [] });
    const f = (await get('wh', '/ops/forecasts?partId=SP-001')).body;
    expect(f.run).toBeNull(); expect(f.items[0]).toMatchObject({ partId: 'SP-001', forecastStatus: 'none', values: [] });
  });

  it('a forecast covered by the inventory position raises nothing; a part without a row stays none', async () => {
    await newRun(flat('SP-001', 5));                                                 // 5 during 30 days < IP 10
    const r = await evaluateForecastAlerts(db);
    expect(r.basis).toBe('valid'); expect(r.raised).toEqual([]);
    const all = (await get('proc', '/ops/forecasts')).body.items;
    expect(all.find((x: { partId: string }) => x.partId === 'SP-001')).toMatchObject({ forecastStatus: 'valid', regime: 'established' });
    expect(all.find((x: { partId: string }) => x.partId === 'SP-002')).toMatchObject({ forecastStatus: 'none', values: [] });
  });

  it('AI-T4: a new forecast with no stock movement raises the alert in one evaluation; AI-T5: evaluating again keeps one open alert', async () => {
    const rows = [...flat('SP-001', 30), ...flat('SP-002', 10)];
    run2 = await newRun(rows); sha2 = sha('2026-12', rows);
    const r = await evaluateForecastAlerts(db);
    expect(r.raised.length).toBe(2);
    const [a] = await openAlerts('SP-001');
    alertId = a.alertId;
    expect(a).toMatchObject({ type: 'Forecast shortage', status: 'Open', locationId: 'LOC-CW', severity: 'Medium',
      forecast: { runId: run2, basisStatus: 'valid', ip: 10, expectedDemand: 30, leadDays: 30, recommendedQty: 20 }, conversion: null });
    expect((await db.query<{ alerts_evaluated_at: string | null }>('SELECT alerts_evaluated_at FROM forecast_runs WHERE run_id = $1', [run2])).rows[0].alerts_evaluated_at).not.toBeNull();
    const again = await evaluateForecastAlerts(db);
    expect(again).toMatchObject({ raised: [], evaluated: 0 });
    // a committed stock change is evaluated again: the same alert is updated, not a second one
    const s = await ok('unit', '/unit/requests', { partId: 'SP-001', quantity: 4, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Planned maintenance of two vehicles this week' }, 201);
    await ok('mgt', `/ops/requests/${s.result.requestId}/approval`, { approvedQty: 4 });
    const third = await evaluateForecastAlerts(db);
    expect(third.raised).toEqual([]); expect(third.updated).toContain(alertId);
    const open = await openAlerts('SP-001');
    expect(open.length).toBe(1); expect(open[0].forecast).toMatchObject({ ip: 6, recommendedQty: 24 });
  });

  it('AI-T1: the position excludes quarantined units and does not add inbound in transit again', async () => {
    const before = (await db.query<{ ip: number; on_hand: number }>("SELECT ip, on_hand FROM inventory_position WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'")).rows[0];
    await db.query("UPDATE gp2_stock SET quarantined = quarantined + 3 WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'");
    const after = (await db.query<{ ip: number; on_hand: number }>("SELECT ip, on_hand FROM inventory_position WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'")).rows[0];
    expect(after).toEqual(before);
    await db.query("UPDATE gp2_stock SET quarantined = quarantined - 3 WHERE part_id = 'SP-001' AND location_id = 'LOC-CW'");
    const def = (await db.query<{ def: string }>("SELECT pg_get_viewdef('inventory_position') AS def")).rows[0].def;
    expect(def).toMatch(/on_hand \+ s\.on_order\) - s\.reserved\) - s\.shortfall/);   // in_transit (outbound, display only) is not in ip
  });

  it('refuses new conversion when a stored forecast value was modified, before any operation or need is created', async () => {
    const before = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM operations WHERE kind = 'RaisePurchaseNeed'")).rows[0].n;
    await db.query("UPDATE forecast_values SET value = value + 1 WHERE run_id = $1 AND part_id = 'SP-001' AND month = '2027-01'", [run2]);
    try {
      const response = await post('wh', `/ops/alerts/${alertId}/purchase-need`, { reason: REASON });
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('FORECAST_INTEGRITY_MISMATCH');
      expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM operations WHERE kind = 'RaisePurchaseNeed'")).rows[0].n).toBe(before);
      expect((await get('wh', `/ops/alerts/${alertId}`)).body.conversion).toBeNull();
    } finally {
      await db.query("UPDATE forecast_values SET value = value - 1 WHERE run_id = $1 AND part_id = 'SP-001' AND month = '2027-01'", [run2]);
    }
    expect((await get('aud', `/ops/forecasts/runs/${run2}`)).body.verification.matches).toBe(true);
  });

  it('refuses a cached still-valid alert for a run that is now expired or no longer latest, before the evaluator runs', async () => {
    const saved = (await db.query<{ finished_at: string }>('SELECT finished_at FROM forecast_runs WHERE run_id = $1', [run2])).rows[0].finished_at;
    await db.query("UPDATE forecast_runs SET finished_at = now() - interval '40 days' WHERE run_id = $1", [run2]);
    try {
      const cached = (await get('wh', `/ops/alerts/${alertId}`)).body;
      expect(cached.forecast.basisStatus).toBe('valid');
      const response = await post('wh', `/ops/alerts/${alertId}/purchase-need`, { reason: REASON });
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('FORECAST_STALE');
      expect((await get('wh', `/ops/alerts/${alertId}`)).body.conversion).toBeNull();
    } finally {
      await db.query('UPDATE forecast_runs SET finished_at = $2 WHERE run_id = $1', [run2, saved]);
    }
  });

  it('only Warehouse converts; the need carries the alert, the run and forecastHash = the run sha256 (AI-T6); a second conversion is 409', async () => {
    expect((await post('mgt', `/ops/alerts/${alertId}/purchase-need`, { reason: REASON })).status).toBe(403);
    expect((await post('proc', `/ops/alerts/${alertId}/purchase-need`, { reason: REASON })).status).toBe(403);
    expect((await post('wh', `/ops/alerts/${alertId}/purchase-need`, { reason: 'short' })).status).toBe(422);
    const res = await ok('wh', `/ops/alerts/${alertId}/purchase-need`, { reason: REASON }, 201);
    const needId = res.result.needId as string;
    const need = (await db.query<{ source: string; source_alert_id: string; forecast_hash: string; qty: number; status: string }>(
      'SELECT source, source_alert_id, forecast_hash, qty, status FROM purchase_needs WHERE need_id = $1', [needId])).rows[0];
    expect(need).toEqual({ source: 'forecast', source_alert_id: alertId, forecast_hash: sha2, qty: 24, status: 'Raised' });
    const stored = (await db.query<{ sha256: string }>('SELECT sha256 FROM forecast_runs WHERE run_id = $1', [run2])).rows[0].sha256;
    expect(need.forecast_hash).toBe(stored);
    expect((await get('wh', `/ops/alerts/${alertId}`)).body.conversion).toMatchObject({ needId, needStatus: 'Raised' });
    const twice = await post('wh', `/ops/alerts/${alertId}/purchase-need`, { reason: REASON });
    expect(twice.status).toBe(409); expect(twice.body.error.code).toBe('ALERT_ALREADY_CONVERTED');
  });

  it('WA-68: a converted run is compared with the ledger, so values changed together with the stored hash are found; other runs are not checked', async () => {
    const check = async () => { const r = await contentCheck(db, supply, { serialPepper: null }); return { differences: r.differences, run: r.coverage.find(c => c.object === 'forecast run')! }; };
    expect(await check()).toMatchObject({ differences: [], run: { checked: 1, notChecked: [{ why: expect.stringContaining('no purchase need was made') }] } });
    const part = (await db.query<{ part_id: string; month: string; upper: string }>('SELECT part_id, month, upper FROM forecast_values WHERE run_id = $1 LIMIT 1', [run2])).rows[0];
    await db.query('UPDATE forecast_values SET upper = upper + 5 WHERE run_id = $1 AND part_id = $2 AND month = $3', [run2, part.part_id, part.month]);
    const run = (await db.query<never>('SELECT * FROM forecast_runs WHERE run_id = $1', [run2])).rows[0];
    const forged = createHash('sha256').update(canonicalRun(run, (await db.query<never>('SELECT * FROM forecast_values WHERE run_id = $1', [run2])).rows)).digest('hex');
    await db.query('UPDATE forecast_runs SET sha256 = $2 WHERE run_id = $1', [run2, forged]);
    try {
      expect((await get('wh', `/ops/forecasts/runs/${run2}`)).body.verification.matches).toBe(true);                    // the run page alone is satisfied
      expect((await check()).differences).toEqual([{ object: 'forecast run', key: String(run2), detail: 'the stored forecast does not give the hash on the ledger' }]);
    } finally {
      await db.query('UPDATE forecast_values SET upper = $4 WHERE run_id = $1 AND part_id = $2 AND month = $3', [run2, part.part_id, part.month, part.upper]);
      await db.query('UPDATE forecast_runs SET sha256 = $2 WHERE run_id = $1', [run2, sha2]);
    }
    expect((await check()).differences).toEqual([]);
  });

  it('a stale forecast marks open alerts stale, raises none, and cannot be converted (FDP-10 c)', async () => {
    await db.query("UPDATE forecast_runs SET finished_at = now() - interval '40 days' WHERE state = 'succeeded'");
    const r = await evaluateForecastAlerts(db);
    expect(r.basis).toBe('stale'); expect(r.staled).toBe(2);
    const [sp2] = await openAlerts('SP-002');
    expect(sp2.forecast.basisStatus).toBe('stale');
    const res = await post('wh', `/ops/alerts/${sp2.alertId}/purchase-need`, { reason: REASON });
    expect(res.status).toBe(409); expect(res.body.error.code).toBe('FORECAST_STALE');
    expect((await get('wh', '/ops/forecasts?partId=SP-001')).body.items[0].forecastStatus).toBe('stale');
  });

  it('a new run where the position covers demand closes the alert; a part dropped from the run is closed too', async () => {
    await newRun(flat('SP-001', 1));
    const r = await evaluateForecastAlerts(db);
    expect(r.closed.length).toBe(2);
    expect(await openAlerts('SP-001')).toEqual([]); expect(await openAlerts('SP-002')).toEqual([]);
  });

  it('after a close, a later shortage raises a new alert for the same part (a new alert may be converted again)', async () => {
    await newRun(flat('SP-001', 40));
    const r = await evaluateForecastAlerts(db);
    expect(r.raised.length).toBe(1);
    const [a] = await openAlerts('SP-001');
    expect(a.alertId).not.toBe(alertId); expect(a.conversion).toBeNull();
    expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM alerts WHERE part_id = 'SP-001' AND type = 'Forecast shortage'")).rows[0].n).toBe(2);
    await newRun(flat('SP-001', 1)); await evaluateForecastAlerts(db);
  });

  it('after Management rejects the need, only a later run raises a new alert; each alert is still converted once (CR-16)', async () => {
    const first = await newRun(flat('SP-001', 40)); await evaluateForecastAlerts(db);
    const [a] = await openAlerts('SP-001');
    const needId = (await ok('wh', `/ops/alerts/${a.alertId}/purchase-need`, { reason: REASON }, 201)).result.needId as string;
    // while the need is open, a later run only updates the alert
    await newRun(flat('SP-001', 41)); await evaluateForecastAlerts(db);
    expect((await openAlerts('SP-001')).map((x: { alertId: string }) => x.alertId)).toEqual([a.alertId]);
    await ok('mgt', `/ops/purchase-needs/${needId}/decision`, { approve: false, reason: 'The budget of this month does not allow it' });
    // the same run does not undo the decision, even when the part is evaluated again
    await db.query("DELETE FROM alert_evaluations WHERE part_id = 'SP-001'");
    await evaluateForecastAlerts(db);
    const [same] = await openAlerts('SP-001');
    expect(same.alertId).toBe(a.alertId);
    expect((await post('wh', `/ops/alerts/${a.alertId}/purchase-need`, { reason: REASON })).body.error.code).toBe('ALERT_ALREADY_CONVERTED');
    // a later run still shows the shortage: the old alert closes with its need, and a new one can be converted by a person
    await newRun(flat('SP-001', 42));
    const r = await evaluateForecastAlerts(db);
    expect(r.closed).toEqual([a.alertId]); expect(r.raised.length).toBe(1);
    const [b] = await openAlerts('SP-001');
    expect(b.alertId).toBe(r.raised[0]); expect(b.conversion).toBeNull();
    const old = (await get('wh', `/ops/alerts/${a.alertId}`)).body;
    expect(old).toMatchObject({ status: 'Closed', conversion: { needId, needStatus: 'Rejected' } });
    const again = (await ok('wh', `/ops/alerts/${b.alertId}/purchase-need`, { reason: REASON }, 201)).result.needId as string;
    expect(again).not.toBe(needId);
    expect((await db.query<{ status: string }>('SELECT status FROM purchase_needs WHERE need_id = ANY($1) ORDER BY need_id', [[needId, again]])).rows.map(x => x.status)).toEqual(['Rejected', 'Raised']);
    expect((await get('aud', `/ops/forecasts/runs/${first}`)).body.verification.matches).toBe(true);
    await ok('mgt', `/ops/purchase-needs/${again}/decision`, { approve: false, reason: 'End of this test, nothing is ordered' });
    await newRun(flat('SP-001', 1)); await evaluateForecastAlerts(db);
    expect(await openAlerts('SP-001')).toEqual([]);
  });

  it('a run detail recomputes the sha256 from the stored values (FR-AI-05); a changed value no longer matches', async () => {
    const d = (await get('aud', `/ops/forecasts/runs/${run2}`)).body;
    expect(d).toMatchObject({ runId: run2, state: 'succeeded', sha256: sha2, parts: 2, regimes: { established: 2 }, verification: { matches: true, recomputedSha256: sha2 } });
    await db.query("UPDATE forecast_values SET value = value + 1 WHERE run_id = $1 AND part_id = 'SP-002' AND month = '2027-01'", [run2]);
    expect((await get('aud', `/ops/forecasts/runs/${run2}`)).body.verification.matches).toBe(false);
  });
});

describe('BR-14 / P5-09: the forecast path cannot approve or order', () => {
  it('wq_forecast has no privilege on purchase, request, alert or ledger tables and writes only its two tables', async () => {
    const priv = async (table: string, p: string) => (await db.query<{ ok: boolean }>('SELECT has_table_privilege($1, $2, $3) AS ok', ['wq_forecast', table, p])).rows[0].ok;
    for (const t of ['purchase_needs', 'purchase_orders', 'purchase_order_needs', 'supply_requests', 'alerts', 'operations', 'gp2_stock', 'users'])
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await priv(t, p), `${p} ${t}`).toBe(false);
    expect(await priv('forecast_values', 'INSERT')).toBe(true);
    expect(await priv('forecast_runs', 'UPDATE')).toBe(true);
    expect(await priv('forecast_values', 'UPDATE')).toBe(false);
    expect(await priv('approved_demand_monthly', 'SELECT')).toBe(true);
    expect(await priv('forecast_manual_estimates', 'SELECT')).toBe(true);
    for (const p of ['INSERT', 'UPDATE', 'DELETE']) expect(await priv('forecast_manual_estimates', p), `${p} forecast_manual_estimates`).toBe(false);
  });

  it('no route under forecasts or alerts approves a need or issues an order', () => {
    type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };
    const walk = (stack: Layer[]): string[] => stack.flatMap(l => l.route ? Object.keys(l.route.methods).map(m => `${m.toUpperCase()} ${l.route!.path}`) : l.handle?.stack ? walk(l.handle.stack) : []);
    const routes = walk(((app as unknown as { _router?: { stack: Layer[] }; router?: { stack: Layer[] } })._router ?? (app as unknown as { router: { stack: Layer[] } }).router).stack);
    const forecast = routes.filter(r => /forecast|\/ops\/alerts/.test(r) && r.startsWith('POST'));
    expect(forecast.sort()).toEqual(['POST /ops/alerts/:id/purchase-need', 'POST /ops/forecasts/manual-estimates', 'POST /ops/forecasts/runs']);
  });
});

describe('FR-AI-08: a documented manual estimate for a part with no history and no group', () => {
  const PART = 'SP-013';
  const body = (over: object = {}) => ({ partId: PART, monthlyQty: 3, lower: 1, upper: 6, basis: 'Two new aircraft enter service; the fleet engineer expects about three a month', ...over });

  it('the forecast list flags the part after a run without it, and only Warehouse or Procurement record an estimate', async () => {
    expect((await put('mgt', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 50, validFrom: '2026-01-01' })).status).toBe(200);
    const run = await post('wh', '/ops/forecasts/runs', {});
    expect(run.status).toBe(202);
    await completeRun(run.body.runId, flat('SP-001', 4));
    const item = (await get('proc', '/ops/forecasts')).body.items.find((i: { partId: string }) => i.partId === PART);
    expect(item).toMatchObject({ forecastStatus: 'none', manualEstimateNeeded: true, manualEstimate: null, values: [] });   // never a zero (CR-17)
    expect((await post('mgt', '/ops/forecasts/manual-estimates', body())).status).toBe(403);
    expect((await post('aud', '/ops/forecasts/manual-estimates', body())).status).toBe(403);
    expect((await post('unit', '/ops/forecasts/manual-estimates', body())).status).toBe(403);
  });

  it('refuses an estimate outside its range, without a documented basis, or for an unknown part', async () => {
    const code = async (over: object) => { const r = await post('wh', '/ops/forecasts/manual-estimates', body(over)); return [r.status, r.body.error?.code]; };
    expect(await code({ lower: 4 })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await code({ upper: 2 })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await code({ monthlyQty: -1 })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await code({ monthlyQty: '3' })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await code({ basis: 'a guess' })).toEqual([422, 'REASON_TOO_SHORT']);
    expect(await code({ partId: 'SP-NONE' })).toEqual([404, 'NOT_FOUND']);
  });

  it('records the estimate append-only, audits it, shows the latest one and keeps the history', async () => {
    const first = await post('wh', '/ops/forecasts/manual-estimates', body());
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ partId: PART, monthlyQty: 3, lower: 1, upper: 6, enteredByName: expect.any(String), appliesFrom: 'the next forecast run' });
    const second = await post('proc', '/ops/forecasts/manual-estimates', body({ monthlyQty: 4, upper: 8, basis: 'Revised after the maintenance plan: four a month, at most eight' }));
    expect(second.status).toBe(201);
    const item = (await get('aud', `/ops/forecasts?partId=${PART}`)).body.items[0];
    expect(item.manualEstimate).toMatchObject({ estimateId: second.body.estimateId, monthlyQty: 4, upper: 8, enteredByName: 'Procurement One' });
    const history = (await get('aud', `/ops/forecasts/manual-estimates?partId=${PART}`)).body.items;
    expect(history.map((h: { estimateId: string }) => h.estimateId)).toEqual([second.body.estimateId, first.body.estimateId]);
    await expect(db.query('UPDATE forecast_manual_estimates SET monthly_qty = 0')).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM forecast_manual_estimates')).rejects.toThrow(/append-only/);
    const logged = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action = 'gp2.forecast.manual_estimate' AND target = $1", [PART])).rows[0].n;
    expect(logged).toBe(2);
  });

  it('concurrent estimates are both kept; the latest by entry is the one shown and used', async () => {
    const [a, b] = await Promise.all([post('wh', '/ops/forecasts/manual-estimates', body({ monthlyQty: 5, upper: 9, basis: 'Concurrent entry A from the warehouse planner' })),
      post('proc', '/ops/forecasts/manual-estimates', body({ monthlyQty: 6, upper: 9, basis: 'Concurrent entry B from the procurement officer' }))]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const latest = (await db.query<{ estimate_id: string }>(`SELECT estimate_id FROM forecast_manual_estimates WHERE part_id = $1 ORDER BY entered_at DESC, estimate_id DESC LIMIT 1`, [PART])).rows[0].estimate_id;
    expect((await get('aud', `/ops/forecasts?partId=${PART}`)).body.items[0].manualEstimate.estimateId).toBe(String(latest));
  });

  it('a run that used the manual estimate feeds the alert like any forecast; the alert approves nothing', async () => {
    const rows = flat(PART, 40).map(r => ({ ...r, method: 'manual_estimate', regime: 'cold_start', history_months: 0, lower: 30, upper: 50 }));
    await newRun(rows);
    const item = (await get('wh', `/ops/forecasts?partId=${PART}`)).body.items[0];
    expect(item).toMatchObject({ forecastStatus: 'valid', method: 'manual_estimate', regime: 'cold_start', manualEstimateNeeded: false });
    const r = await evaluateForecastAlerts(db);
    expect(r.basis).toBe('valid');
    const [alert] = await openAlerts(PART);
    expect(alert).toMatchObject({ type: 'Forecast shortage', status: 'Open', conversion: null });
    expect(alert.forecast.recommendedQty).toBeGreaterThan(0);
    const needs = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM purchase_needs WHERE part_id = $1 AND source = 'forecast'", [PART])).rows[0].n;
    expect(needs).toBe(0);                                                            // a person converts it, or nothing happens
  });

  it('a part the model forecasts from its own history does not take a manual estimate (409)', async () => {
    const withHistory = (await db.query<{ part_id: string }>('SELECT part_id FROM approved_demand_monthly WHERE approved_qty > 0 LIMIT 1')).rows[0]?.part_id;
    expect(withHistory, 'an earlier test approved demand').toBeTruthy();
    const r = await post('wh', '/ops/forecasts/manual-estimates', body({ partId: withHistory }));
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('MANUAL_ESTIMATE_NOT_NEEDED');
  });
});
