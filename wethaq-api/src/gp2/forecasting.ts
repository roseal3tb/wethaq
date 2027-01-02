/**
 * Phase 05: AI & Forecasting (P5-03..P5-06, P5-09; FDP-10, CR-16, CR-17; API Design V1.1 forecast and alert routes).
 *
 * The forecast service (forecast-service/, database role wq_forecast) computes runs; this module only:
 *   Warehouse, Procurement: POST /ops/forecasts/runs 202 {runId, state: queued}; 409 FORECAST_RUN_ACTIVE (API-AC-16)
 *   Operations roles:      GET /ops/forecasts/runs[/{id}] (a run's sha256 is checked again from its stored values),
 *                          GET /ops/forecasts[?partId=] with forecastStatus valid | stale | none (never a zero as a forecast),
 *                          GET /ops/alerts[?type=&status=]
 *   Warehouse, Procurement: POST /ops/forecasts/manual-estimates (FR-AI-08): a documented manual estimate with its range
 *                          for a part with no history (and, in the next run, no group); append-only, latest one used;
 *                          Operations roles: GET /ops/forecasts/manual-estimates[?partId=] (the history)
 *   Warehouse:             POST /ops/alerts/{id}/purchase-need: CC-13 with source forecast, alertId, forecastRunId and
 *                          forecastHash = the run's sha256 (AI-T6). The ledger allows one conversion per alert (pnsrc).
 * and the Alert Evaluator (evaluateForecastAlerts), which the ops process runs before each Resumer pass.
 *
 * Nothing here approves a need or issues an order (BR-14): a converted alert is a Raised purchase need that
 * Management decides (CC-14) and Procurement orders (CC-15), as any other need.
 */
import { protectText } from './textCommitment.js';
import type { Router } from 'express';
import { createHash } from 'node:crypto';
import type { Queryable } from '../db.js';
import { runOperation } from './operations.js';
import { ID, content, qty, setting, text, type Phase01Context, type Req } from './phase01Routes.js';
import { seqId } from './ids.js';
import { iso } from './phase03Routes.js';
import { audit } from '../services/audit.js';

export const FORECAST_ROLES = ['Warehouse', 'Management', 'Procurement', 'Auditor'] as const;
const DAY_MS = 86_400_000;

export interface RunRow {
  run_id: string; trigger: string; triggered_by: string | null; triggered_by_name?: string | null; state: string; requested_at: string; started_at: string | null;
  finished_at: string | null; data_cutoff: string | null; code_version: string | null; params: Record<string, number> | null; sha256: string | null; error: string | null;
  alerts_evaluated_at: string | null;
}
export interface ValueRow { run_id: string; part_id: string; month: string; method: string; regime: string; value: string; lower: string; upper: string; history_months: number; alpha: string | null }

const monthAdd = (month: string, n: number) => { const t = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n; return `${String(Math.floor(t / 12)).padStart(4, '0')}-${String(t % 12 + 1).padStart(2, '0')}`; };
const f4 = (v: string | number | null) => (v === null ? null : Number(v).toFixed(4));

/**
 * The canonical text of a run, as forecast-service/wethaq_forecast/model.py writes it (sorted keys, numbers as fixed
 * 4-decimal strings), so the API can check a stored run against its sha256 (FR-AI-05, NFR-05).
 */
export function canonicalRun(run: Pick<RunRow, 'data_cutoff' | 'code_version' | 'params'>, values: ValueRow[]): string {
  const params = Object.fromEntries(Object.keys(run.params ?? {}).sort().map(k => [k, f4(run.params![k])]));
  const rows = [...values].sort((a, b) => (a.part_id < b.part_id ? -1 : a.part_id > b.part_id ? 1 : a.month < b.month ? -1 : a.month > b.month ? 1 : 0)).map(r => ({
    alpha: f4(r.alpha), history_months: Number(r.history_months), lower: f4(r.lower), method: r.method, month: r.month, part_id: r.part_id, regime: r.regime, upper: f4(r.upper), value: f4(r.value)
  }));
  return JSON.stringify({ cutoff: run.data_cutoff, model: run.code_version, params, rows });
}

export interface ForecastBasis { run: RunRow | null; status: 'valid' | 'stale' | 'none'; maxAgeDays: number }

/** The latest succeeded run and whether it may still be used (forecast_max_age_days). */
export async function forecastBasis(q: Queryable, now = new Date()): Promise<ForecastBasis> {
  const maxAgeDays = Number(await setting(q, 'forecast_max_age_days', 35));
  const run = (await q.query<RunRow>(`SELECT * FROM forecast_runs WHERE state = 'succeeded' ORDER BY finished_at DESC, run_id DESC LIMIT 1`)).rows[0] ?? null;
  if (!run) return { run: null, status: 'none', maxAgeDays };
  return { run, status: now.getTime() - new Date(run.finished_at!).getTime() > maxAgeDays * DAY_MS ? 'stale' : 'valid', maxAgeDays };
}

export interface EvaluationResult { basis: ForecastBasis['status']; runId: string | null; evaluated: number; raised: string[]; updated: string[]; closed: string[]; staled: number }

/**
 * The Alert Evaluator (FDP-10, CR-16, FR-AI-03/07). For each part and warehouse, when its stock position changed since
 * the last evaluation (a), or a new run succeeded (b):
 *   IP = on_hand + on_order - reserved - shortfall (inventory_position: quarantine excluded, inbound in transit is
 *        already in on_order, AI-T1); expected demand during the lead time = the first forecast month x lead_days / 30.
 *   IP < expected demand: one open Forecast shortage alert per part and warehouse, raised or updated (AI-T5),
 *        recommended_qty = ceil(expected - IP). Otherwise the open alert is closed.
 * An alert is converted once (CR-16). When its need is finished (rejected, or closed with nothing left to order or
 * receive) and a later run still shows the shortage, the old alert is closed and a new one is raised, so people can
 * plan again. Within the same run nothing is raised: the decision on the need stands until there is a new forecast.
 * A part without a forecast gets no alert (CR-17, AI-T2). When the latest run is stale or there is none (c), open
 * alerts are marked basis_status 'stale' and no alert is raised.
 */
export async function evaluateForecastAlerts(q: Queryable, now = new Date()): Promise<EvaluationResult> {
  const basis = await forecastBasis(q, now);
  const out: EvaluationResult = { basis: basis.status, runId: basis.run?.run_id ?? null, evaluated: 0, raised: [], updated: [], closed: [], staled: 0 };
  if (basis.status !== 'valid') {
    out.staled = (await q.query(`UPDATE alerts SET basis_status = 'stale', evaluated_at = $1 WHERE type = 'Forecast shortage' AND status = 'Open' AND basis_status <> 'stale'
      RETURNING alert_id`, [now])).rows.length;
    return out;
  }
  const run = basis.run!;
  const first = monthAdd(run.data_cutoff!, 1);
  // every in-scope part at every warehouse: with a stock row its position, without one a position of zero
  const due = (await q.query<{ part_id: string; location_id: string; ip: number; stock_block: string | null; stock_tx: number | null; lead_days: number; value: string | null;
    alert_id: string | null; alert_run: string | null; done_need: string | null; done_status: string | null }>(
    `SELECT p.part_id, w.location_id, COALESCE(v.ip, 0)::int AS ip, v.ledger_block AS stock_block, v.ledger_tx_index AS stock_tx, p.lead_days,
            f.value, a.alert_id, a.forecast_run_id AS alert_run, n.need_id AS done_need, n.status AS done_status
       FROM part_lead_days p CROSS JOIN locations w
       LEFT JOIN inventory_position v ON v.part_id = p.part_id AND v.location_id = w.location_id
       LEFT JOIN forecast_values f ON f.run_id = $1 AND f.part_id = p.part_id AND f.month = $2
       LEFT JOIN alerts a ON a.type = 'Forecast shortage' AND a.status = 'Open' AND a.part_id = p.part_id AND a.location_id = w.location_id
       LEFT JOIN purchase_needs n ON n.source_alert_id = a.alert_id AND (n.status = 'Rejected' OR n.status LIKE 'Closed%')
       LEFT JOIN alert_evaluations e ON e.part_id = p.part_id AND e.location_id = w.location_id
      WHERE w.kind = 'warehouse' AND (p.in_scope OR a.alert_id IS NOT NULL)
        AND (e.part_id IS NULL OR e.run_id IS DISTINCT FROM $1 OR e.stock_block IS DISTINCT FROM v.ledger_block OR e.stock_tx IS DISTINCT FROM v.ledger_tx_index
             OR (a.alert_id IS NOT NULL AND a.basis_status = 'stale'))
      ORDER BY p.part_id, w.location_id`, [run.run_id, first])).rows;
  const errors: string[] = [];
  for (const d of due) {
    try { await evaluateOne(d); } catch (e) { errors.push(`${d.part_id}@${d.location_id}: ${String(e)}`); }      // one part must not stop the others
  }
  await q.query('UPDATE forecast_runs SET alerts_evaluated_at = $2 WHERE run_id = $1 AND alerts_evaluated_at IS NULL', [run.run_id, now]);
  if (errors.length) throw new Error(`forecast alert evaluation failed for ${errors.length} part(s): ${errors.slice(0, 3).join('; ')}`);
  return out;

  async function evaluateOne(d: (typeof due)[number]) {
    out.evaluated++;
    const expected = d.value === null ? null : Number(d.value) * d.lead_days / 30;
    if (expected !== null && d.ip < expected) {
      const recommended = Math.max(1, Math.ceil(expected - d.ip - 1e-9));
      const severity = d.ip <= 0 ? 'High' : 'Medium';
      const detail = `Inventory position ${d.ip} is below the expected demand of ${expected.toFixed(1)} during the ${d.lead_days}-day lead time (forecast ${run.run_id}). Recommended order: ${recommended}.`;
      const replan = d.alert_id !== null && d.done_need !== null && d.alert_run !== run.run_id;
      if (replan) {
        await q.query(`UPDATE alerts SET status = 'Closed', closed_at = $2, evaluated_at = $2, resolution_note = $3, acknowledged = TRUE, acknowledged_at = $2 WHERE alert_id = $1`,
          [d.alert_id, now, `Need ${d.done_need} ended as ${d.done_status} and the shortage remains in run ${run.run_id}; a new alert replaces this one`]);
        out.closed.push(d.alert_id!);
      }
      if (d.alert_id && !replan) {
        await q.query(`UPDATE alerts SET severity = $2, detail = $3, forecast_run_id = $4, basis_status = 'valid', ip = $5, expected_demand = $6, lead_days = $7, recommended_qty = $8,
            evaluated_at = $9 WHERE alert_id = $1`, [d.alert_id, severity, detail, run.run_id, d.ip, expected.toFixed(4), d.lead_days, recommended, now]);
        out.updated.push(d.alert_id);
      } else {
        const id = await seqId(q, 'forecast_alert_seq', 'FA');
        await q.query(`INSERT INTO alerts (alert_id, type, severity, title, detail, part_id, location_id, status, forecast_run_id, basis_status, ip, expected_demand, lead_days,
            recommended_qty, evaluated_at, at, dedupe_key) VALUES ($1, 'Forecast shortage', $2, $3, $4, $5, $6, 'Open', $7, 'valid', $8, $9, $10, $11, $12, $12, $13)`,
          [id, severity, `Forecast shortage: ${d.part_id}`, detail, d.part_id, d.location_id, run.run_id, d.ip, expected.toFixed(4), d.lead_days, recommended, now, `forecast:${d.part_id}:${d.location_id}`]);
        out.raised.push(id);
      }
    } else if (d.alert_id) {
      // acknowledged too: GP1's alerts_open_dedupe_idx keeps one unacknowledged alert per dedupe_key, so a later alert can be raised
      await q.query(`UPDATE alerts SET status = 'Closed', closed_at = $2, evaluated_at = $2, ip = $3, forecast_run_id = $4, basis_status = 'valid',
          resolution_note = $5, acknowledged = TRUE, acknowledged_at = $2 WHERE alert_id = $1`, [d.alert_id, now, d.ip, run.run_id, expected === null ? 'No forecast for this part in the latest run' : 'Inventory position covers the expected demand']);
      out.closed.push(d.alert_id);
    }
    await q.query(`INSERT INTO alert_evaluations (part_id, location_id, stock_block, stock_tx, run_id, evaluated_at) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (part_id, location_id) DO UPDATE SET stock_block = EXCLUDED.stock_block, stock_tx = EXCLUDED.stock_tx, run_id = EXCLUDED.run_id, evaluated_at = EXCLUDED.evaluated_at`,
      [d.part_id, d.location_id, d.stock_block, d.stock_tx, run.run_id, now]);
  }
}

function runDto(r: RunRow) {
  return {
    runId: r.run_id, trigger: r.trigger, triggeredBy: r.triggered_by_name ?? r.triggered_by, state: r.state, requestedAt: iso(r.requested_at), startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at), dataCutoff: r.data_cutoff, codeVersion: r.code_version, params: r.params, sha256: r.sha256, error: r.error, alertsEvaluatedAt: iso(r.alerts_evaluated_at)
  };
}
const valueDto = (v: ValueRow) => ({ month: v.month, value: Number(v.value), lower: Number(v.lower), upper: Number(v.upper), method: v.method, regime: v.regime,
  historyMonths: v.history_months, alpha: v.alpha === null ? null : Number(v.alpha) });

interface EstimateRow { estimate_id: string; part_id: string; monthly_qty: string; lower_qty: string; upper_qty: string; basis: string; entered_by: string; entered_by_name: string | null; entered_at: string }
const ESTIMATE_COLUMNS = `e.estimate_id, e.part_id, e.monthly_qty, e.lower_qty, e.upper_qty, e.basis, e.entered_by, u.name AS entered_by_name, e.entered_at
  FROM forecast_manual_estimates e LEFT JOIN users u ON u.user_id = e.entered_by`;
const estimateDto = (e: EstimateRow) => ({ estimateId: String(e.estimate_id), partId: e.part_id, monthlyQty: Number(e.monthly_qty), lower: Number(e.lower_qty),
  upper: Number(e.upper_qty), basis: e.basis, enteredBy: e.entered_by, enteredByName: e.entered_by_name, enteredAt: iso(e.entered_at) });

interface AlertRow {
  alert_id: string; type: string; severity: string; title: string; detail: string; part_id: string | null; part_name: string | null; location_id: string | null; status: string | null;
  forecast_run_id: string | null; basis_status: string | null; ip: number | null; expected_demand: string | null; lead_days: number | null; recommended_qty: number | null;
  evaluated_at: string | null; closed_at: string | null; at: string; need_id: string | null; need_status: string | null; pending_op: string | null;
}
const ALERT_SELECT = `SELECT a.*, p.name AS part_name, n.need_id, n.status AS need_status,
    (SELECT o.operation_id FROM operations o WHERE o.kind = 'RaisePurchaseNeed' AND o.ledger_args->>'alertId' = a.alert_id AND o.state NOT IN ('rejected', 'failed', 'voided')
      ORDER BY o.created_at DESC LIMIT 1) AS pending_op
  FROM alerts a LEFT JOIN parts p ON p.part_id = a.part_id LEFT JOIN purchase_needs n ON n.source_alert_id = a.alert_id`;
function alertDto(a: AlertRow) {
  return {
    alertId: a.alert_id, type: a.type, severity: a.severity, title: a.title, detail: a.detail, partId: a.part_id, partName: a.part_name, locationId: a.location_id,
    status: a.status ?? 'Open', at: iso(a.at), evaluatedAt: iso(a.evaluated_at), closedAt: iso(a.closed_at),
    forecast: a.type === 'Forecast shortage' ? { runId: a.forecast_run_id, basisStatus: a.basis_status, ip: a.ip, expectedDemand: a.expected_demand === null ? null : Number(a.expected_demand),
      leadDays: a.lead_days, recommendedQty: a.recommended_qty } : undefined,
    // CR-16: converted once; the need is on the ledger (pnsrc~alertId) and projected with source_alert_id
    conversion: a.need_id ? { needId: a.need_id, needStatus: a.need_status } : a.pending_op ? { operationId: a.pending_op, needId: null, needStatus: null } : null
  };
}

export function forecastRoutes(router: Router, c: Phase01Context) {
  const { db, wrap, roles, fail } = c;
  const identity = (name: string) => { if (!c.identities.has(name)) fail(503, 'LEDGER_UNAVAILABLE', `The ledger identity ${name} is not configured`); return name; };

  // ---- Forecast runs (FR-AI-01, FR-AI-05, API-AC-16) -----------------------------------------------------------
  router.post('/ops/forecasts/runs', roles('Warehouse', 'Procurement'), wrap(async (req, res) => {
    const runId = await seqId(db, 'forecast_run_seq', 'FR');
    try {
      await db.query(`INSERT INTO forecast_runs (run_id, trigger, triggered_by, state) VALUES ($1, 'manual', $2, 'queued')`, [runId, req.gp2!.id]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') {
        const active = (await db.query<{ run_id: string; state: string }>(`SELECT run_id, state FROM forecast_runs WHERE state IN ('queued', 'running') LIMIT 1`)).rows[0];
        fail(409, 'FORECAST_RUN_ACTIVE', 'A forecast run is already queued or running', { runId: active?.run_id, state: active?.state });
      }
      throw e;
    }
    res.status(202).json({ runId, state: 'queued' });
  }));

  router.get('/ops/forecasts/runs', roles(...FORECAST_ROLES), wrap(async (_req, res) => {
    const rows = (await db.query<RunRow>(`SELECT r.*, u.name AS triggered_by_name FROM forecast_runs r LEFT JOIN users u ON u.user_id = r.triggered_by
      ORDER BY r.requested_at DESC, r.run_id DESC LIMIT 50`)).rows;
    res.json({ items: rows.map(runDto) });
  }));

  router.get('/ops/forecasts/runs/:id', roles(...FORECAST_ROLES), wrap(async (req, res) => {
    const r = (await db.query<RunRow>(`SELECT r.*, u.name AS triggered_by_name FROM forecast_runs r LEFT JOIN users u ON u.user_id = r.triggered_by WHERE r.run_id = $1`,
      [String(req.params.id)])).rows[0];
    if (!r) fail(404, 'NOT_FOUND', 'No such forecast run');
    const values = (await db.query<ValueRow>('SELECT * FROM forecast_values WHERE run_id = $1', [r!.run_id])).rows;
    const regimes: Record<string, number> = {};
    for (const p of new Map(values.map(v => [v.part_id, v.regime])).values()) regimes[p] = (regimes[p] ?? 0) + 1;
    const recomputed = r!.state === 'succeeded' ? createHash('sha256').update(canonicalRun(r!, values)).digest('hex') : null;
    const alerts = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM alerts WHERE forecast_run_id = $1`, [r!.run_id])).rows[0].n;
    res.json({ ...runDto(r!), parts: new Set(values.map(v => v.part_id)).size, regimes, alerts,
      verification: recomputed === null ? null : { recomputedSha256: recomputed, matches: recomputed === r!.sha256 } });
  }));

  // ---- Forecasts per part (FR-AI-02, CR-17: none / stale, never a zero) -----------------------------------------
  router.get('/ops/forecasts', roles(...FORECAST_ROLES), wrap(async (req, res) => {
    const partId = req.query.partId === undefined ? null : String(req.query.partId);
    if (partId !== null && !ID.test(partId)) fail(400, 'VALIDATION_FAILED', 'partId is not valid', { field: 'partId' });
    const basis = await forecastBasis(db);
    const run = basis.run;
    const parts = (await db.query<{ part_id: string; name: string; lead_days: number; in_scope: boolean }>(
      `SELECT d.part_id, p.name, d.lead_days, d.in_scope FROM part_lead_days d JOIN parts p ON p.part_id = d.part_id WHERE ($1::text IS NULL AND d.in_scope) OR d.part_id = $1 ORDER BY d.part_id`,
      [partId])).rows;
    if (partId !== null && !parts.length) fail(404, 'NOT_FOUND', 'No such part');
    const values = run ? (await db.query<ValueRow>(`SELECT * FROM forecast_values WHERE run_id = $1 AND ($2::text IS NULL OR part_id = $2) ORDER BY part_id, month`, [run.run_id, partId])).rows : [];
    const byPart = new Map<string, ValueRow[]>();
    for (const v of values) byPart.set(v.part_id, [...(byPart.get(v.part_id) ?? []), v]);
    const withHistory = new Set((await db.query<{ part_id: string }>(
      `SELECT DISTINCT part_id FROM approved_demand_monthly WHERE approved_qty > 0 AND ($1::text IS NULL OR month <= $1)`, [run?.data_cutoff ?? null])).rows.map(r => r.part_id));
    const estimates = new Map((await db.query<EstimateRow>(`SELECT DISTINCT ON (e.part_id) ${ESTIMATE_COLUMNS} ORDER BY e.part_id, e.entered_at DESC, e.estimate_id DESC`)).rows
      .map(e => [e.part_id, e]));
    const items = parts.map(p => {
      const vs = byPart.get(p.part_id) ?? [];
      const forecastStatus = !run || !vs.length ? 'none' : basis.status;
      const est = estimates.get(p.part_id);
      // FR-AI-08: the latest run had neither history nor a group for this part, so only a documented estimate can help
      const manualEstimateNeeded = !!run && p.in_scope && !vs.length && !withHistory.has(p.part_id);
      return { partId: p.part_id, name: p.name, inScope: p.in_scope, leadDays: p.lead_days, forecastStatus,
        regime: vs[0]?.regime ?? null, method: vs[0]?.method ?? null, historyMonths: vs[0]?.history_months ?? null, values: forecastStatus === 'none' ? [] : vs.map(valueDto),
        manualEstimateNeeded, manualEstimate: est ? estimateDto(est) : null };
    });
    res.json({ run: run ? { runId: run.run_id, finishedAt: iso(run.finished_at), dataCutoff: run.data_cutoff, sha256: run.sha256, status: basis.status, maxAgeDays: basis.maxAgeDays } : null,
      items });
  }));

  // ---- Manual estimates (FR-AI-08) -------------------------------------------------------------------------------
  router.post('/ops/forecasts/manual-estimates', roles('Warehouse', 'Procurement'), wrap(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const partId = typeof b.partId === 'string' && ID.test(b.partId) ? b.partId : fail(400, 'VALIDATION_FAILED', 'partId is required', { field: 'partId' }) as never;
    const num = (field: string) => {
      const v = b[field];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1_000_000) fail(400, 'VALIDATION_FAILED', `${field} must be a number from 0 to 1000000`, { field });
      return Math.round((v as number) * 10_000) / 10_000;
    };
    const monthlyQty = num('monthlyQty'), lower = num('lower'), upper = num('upper');
    if (!(lower <= monthlyQty && monthlyQty <= upper)) fail(400, 'VALIDATION_FAILED', 'The range must contain the estimate: lower ≤ monthlyQty ≤ upper', { field: 'lower' });
    const basisText = text(b, 'basis', { min: 15, max: 2000 }, fail)!;
    const part = (await db.query<{ in_scope: boolean }>('SELECT in_scope FROM part_lead_days WHERE part_id = $1', [partId])).rows[0];
    if (!part || !part.in_scope) fail(404, 'NOT_FOUND', 'No part that units may request has this id');
    if ((await db.query('SELECT 1 FROM approved_demand_monthly WHERE part_id = $1 AND approved_qty > 0 LIMIT 1', [partId])).rows.length) {
      fail(409, 'MANUAL_ESTIMATE_NOT_NEEDED', 'This part has approved demand, so the model forecasts it from its own history');
    }
    const row = (await db.query<EstimateRow>(`WITH e AS (INSERT INTO forecast_manual_estimates (part_id, monthly_qty, lower_qty, upper_qty, basis, entered_by)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING *) SELECT ${ESTIMATE_COLUMNS.replace('forecast_manual_estimates e', 'e')}`,
      [partId, monthlyQty, lower, upper, basisText, req.gp2!.id])).rows[0];
    await audit(db, { action: 'gp2.forecast.manual_estimate', outcome: 'ok', userId: req.gp2!.id, target: partId, requestId: (req as Req).requestId,
      detail: { estimateId: String(row.estimate_id), monthlyQty, lower, upper } });
    res.status(201).json({ ...estimateDto(row), appliesFrom: 'the next forecast run' });
  }));

  router.get('/ops/forecasts/manual-estimates', roles(...FORECAST_ROLES), wrap(async (req, res) => {
    const partId = req.query.partId === undefined ? null : String(req.query.partId);
    if (partId !== null && !ID.test(partId)) fail(400, 'VALIDATION_FAILED', 'partId is not valid', { field: 'partId' });
    const rows = (await db.query<EstimateRow>(`SELECT ${ESTIMATE_COLUMNS} WHERE ($1::text IS NULL OR e.part_id = $1) ORDER BY e.entered_at DESC, e.estimate_id DESC LIMIT 100`, [partId])).rows;
    res.json({ items: rows.map(estimateDto) });
  }));

  // ---- Alerts (W-07) ---------------------------------------------------------------------------------------------
  router.get('/ops/alerts', roles(...FORECAST_ROLES), wrap(async (req, res) => {
    const type = req.query.type === undefined ? 'Forecast shortage' : String(req.query.type);
    const status = req.query.status === undefined ? null : String(req.query.status);
    if (status !== null && !['Open', 'Closed'].includes(status)) fail(400, 'VALIDATION_FAILED', 'status must be Open or Closed', { field: 'status' });
    const rows = (await db.query<AlertRow>(`${ALERT_SELECT} WHERE a.type = $1 AND ($2::text IS NULL OR COALESCE(a.status, 'Open') = $2)
      ORDER BY (COALESCE(a.status, 'Open') = 'Open') DESC, a.at DESC, a.alert_id DESC LIMIT 200`, [type, status])).rows;
    res.json({ items: rows.map(alertDto) });
  }));

  router.get('/ops/alerts/:id', roles(...FORECAST_ROLES), wrap(async (req, res) => {
    const a = (await db.query<AlertRow>(`${ALERT_SELECT} WHERE a.alert_id = $1`, [String(req.params.id)])).rows[0];
    if (!a) fail(404, 'NOT_FOUND', 'No such alert');
    res.json(alertDto(a!));
  }));

  /** CC-13 from a forecast alert (FR-AI-04, CR-16). Raised only: Management decides it (CC-14) as any need (BR-14). */
  router.post('/ops/alerts/:id/purchase-need', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const a = (await db.query<AlertRow & { sha: string | null }>(`SELECT x.*, r.sha256 AS sha FROM (${ALERT_SELECT}) x LEFT JOIN forecast_runs r ON r.run_id = x.forecast_run_id
      WHERE x.alert_id = $1`, [String(req.params.id)])).rows[0];
    if (!a || a.type !== 'Forecast shortage') fail(404, 'NOT_FOUND', 'No such forecast alert');
    const replay = (await db.query('SELECT 1 FROM operations WHERE user_id = $1 AND idempotency_key = $2', [req.gp2!.id, key])).rows.length > 0;
    if (!replay) {
      if (a!.need_id || a!.pending_op) fail(409, 'ALERT_ALREADY_CONVERTED', 'This alert was already converted to a purchase need', { needId: a!.need_id, operationId: a!.pending_op });
      if (a!.status !== 'Open') fail(409, 'ALERT_CLOSED', 'This alert is closed');
      if (a!.basis_status !== 'valid') fail(409, 'FORECAST_STALE', 'The forecast behind this alert is no longer valid; run a new forecast first');
    }
    if (!a!.sha) fail(409, 'FORECAST_HASH_MISSING', 'The forecast run of this alert has no sha256');
    if (!replay) {
      // The evaluator runs asynchronously: do not rely only on the cached status of the alert.
      const basis = await forecastBasis(db);
      if (basis.status !== 'valid' || basis.run?.run_id !== a!.forecast_run_id)
        fail(409, 'FORECAST_STALE', 'A newer or expired forecast requires a fresh alert evaluation before conversion');
      const run = basis.run!;
      const rows = (await db.query<ValueRow>('SELECT * FROM forecast_values WHERE run_id = $1', [run.run_id])).rows;
      const recomputed = createHash('sha256').update(canonicalRun(run, rows)).digest('hex');
      if (run.sha256 !== a!.sha || recomputed !== run.sha256)
        fail(409, 'FORECAST_INTEGRITY_MISMATCH', 'Stored forecast values do not match their run hash; review the run before converting');
    }
    const quantity = b.qty === undefined ? a!.recommended_qty! : qty(b.qty, 'qty', fail);
    const reason = text(b, 'reason', { min: Number(await setting(db, 'min_reason_chars', 15)) }, fail)!;
    const needId = await seqId(db, 'gp2_need_seq', 'PN');
    const reasonCommitment = protectText(reason);
    const r = await runOperation(c.deps(), {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'RaisePurchaseNeed', refType: 'pn', refId: needId, identity: identity('wq-warehouse'), createdStatus: 201,
      http: { method: 'POST', route: '/api/v1/ops/alerts/:id/purchase-need', params: { id: a!.alert_id }, body: req.body ?? {} },
      ledgerArgs: { needId, partId: a!.part_id, qty: quantity, source: 'forecast', alertId: a!.alert_id, forecastRunId: a!.forecast_run_id, forecastHash: a!.sha, reasonHash: reasonCommitment!.hash },
      tx1: content('pn', needId, req.gp2!.id, [{ field: 'reason', text: reason, commitment: reasonCommitment }])
    });
    c.sendOperation(req as Req, res, 'ops', r);
  }));
}
