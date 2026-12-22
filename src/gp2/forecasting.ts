/**
 * Phase 05 data for the operations portal: forecast runs (P-05), forecasts per part with ForecastStatus (P-04) and
 * Forecast shortage alerts (W-07). API Design V1.1 forecast and alert routes (FDP-10, CR-16, CR-17).
 * A forecast never approves or orders anything (BR-14): converting an alert raises a purchase need that Management decides.
 */
import { ofAtLeast, tooShort, type MinChars } from './reasonRule';
import { call } from './api';

export type ForecastStatus = 'valid' | 'stale' | 'none';
export interface ForecastRun {
  runId: string; trigger: 'monthly' | 'manual'; triggeredBy: string | null; state: 'queued' | 'running' | 'succeeded' | 'failed'; requestedAt: string; startedAt: string | null;
  finishedAt: string | null; dataCutoff: string | null; codeVersion: string | null; params: Record<string, number> | null; sha256: string | null; error: string | null; alertsEvaluatedAt: string | null;
}
export interface ForecastRunDetail extends ForecastRun {
  parts: number; regimes: Record<string, number>; alerts: number; verification: { recomputedSha256: string; matches: boolean } | null;
}
export interface ForecastValue { month: string; value: number; lower: number; upper: number; method: string; regime: string; historyMonths: number; alpha: number | null }
/** FR-AI-08: a documented manual estimate for a part with no history and no group (append-only; the latest is used). */
export interface ManualEstimate { estimateId: string; partId: string; monthlyQty: number; lower: number; upper: number; basis: string; enteredBy: string; enteredByName: string | null; enteredAt: string }
export interface PartForecast {
  partId: string; name: string; inScope: boolean; leadDays: number; forecastStatus: ForecastStatus; regime: string | null; method: string | null; historyMonths: number | null; values: ForecastValue[];
  manualEstimateNeeded: boolean; manualEstimate: ManualEstimate | null;
}
export interface Forecasts { run: { runId: string; finishedAt: string; dataCutoff: string; sha256: string; status: ForecastStatus; maxAgeDays: number } | null; items: PartForecast[] }
export interface ForecastAlert {
  alertId: string; type: string; severity: string; title: string; detail: string; partId: string | null; partName: string | null; locationId: string | null; status: 'Open' | 'Closed';
  at: string; evaluatedAt: string | null; closedAt: string | null;
  forecast?: { runId: string; basisStatus: 'valid' | 'stale'; ip: number; expectedDemand: number; leadDays: number; recommendedQty: number | null };
  conversion: { needId: string | null; needStatus: string | null; operationId?: string } | null;
}

const e = encodeURIComponent;
const get = <T,>(path: string) => call<T>('ops', path).then(r => r.body);
export const forecastApi = {
  runs: () => get<{ items: ForecastRun[] }>('/ops/forecasts/runs').then(r => r.items),
  run: (id: string) => get<ForecastRunDetail>(`/ops/forecasts/runs/${e(id)}`),
  startRun: () => call<{ runId: string; state: string }>('ops', '/ops/forecasts/runs', { method: 'POST' }).then(r => r.body),
  forecasts: (partId?: string) => get<Forecasts>(`/ops/forecasts${partId ? `?partId=${e(partId)}` : ''}`),
  alerts: (status?: 'Open' | 'Closed') => get<{ items: ForecastAlert[] }>(`/ops/alerts?type=${e('Forecast shortage')}${status ? `&status=${status}` : ''}`).then(r => r.items),
  alert: (id: string) => get<ForecastAlert>(`/ops/alerts/${e(id)}`),
  addManualEstimate: (b: { partId: string; monthlyQty: number; lower: number; upper: number; basis: string }) =>
    call<ManualEstimate & { appliesFrom: string }>('ops', '/ops/forecasts/manual-estimates', { method: 'POST', body: b }).then(r => r.body)
};

/** What the Basis column says: a documented manual estimate is named as such, not as a group estimate. */
export const basisText = (p: Pick<PartForecast, 'regime' | 'method' | 'historyMonths'>) =>
  !p.regime ? '—' : p.method === 'manual_estimate' ? 'Documented manual estimate (cold start)'
    : `${REGIME_TEXT[p.regime] ?? p.regime} · ${p.method}${p.historyMonths ? ` · ${p.historyMonths} months` : ''}`;

/** FR-AI-08 form checks: whole or decimal quantities, the estimate inside its range, and a documented basis. */
export function manualEstimateProblems({ partId, monthlyQty, lower, upper, basis }: { partId: string; monthlyQty: string; lower: string; upper: string; basis: string }): string[] {
  const n = (v: string) => (v.trim() === '' ? NaN : Number(v));
  const [q, lo, up] = [n(monthlyQty), n(lower), n(upper)];
  const ok = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1_000_000;
  return [!partId && 'Choose a part.', !(ok(q) && ok(lo) && ok(up)) && 'Enter the estimate and its range as numbers from 0.',
    ok(q) && ok(lo) && ok(up) && !(lo <= q && q <= up) && 'The range must contain the estimate (lowest ≤ estimate ≤ highest).',
    basis.trim().length < 15 && 'Explain the basis of the estimate in at least 15 characters.'].filter(Boolean) as string[];
}

export const STATUS_TEXT: Record<ForecastStatus, string> = {
  valid: 'Valid',
  stale: 'Stale: older than the allowed age; run a new forecast before acting on it',
  none: 'No forecast: not enough history and no group estimate (shown as none, never as zero)'
};
export const REGIME_TEXT: Record<string, string> = { established: 'Own history', warm_up: 'Warm-up blend', cold_start: 'Group estimate (cold start)' };

/** W-07: why the convert button is off, or null when the Warehouse may convert now (the ledger still decides, CR-16). */
export function convertBlocked(a: Pick<ForecastAlert, 'status' | 'conversion' | 'forecast'>): string | null {
  if (a.conversion) return a.conversion.needId ? `Already converted to ${a.conversion.needId}.` : 'A conversion is in progress.';
  if (a.status !== 'Open') return 'This alert is closed.';
  if (!a.forecast || a.forecast.basisStatus !== 'valid') return 'The forecast behind this alert is stale. Run a new forecast first.';
  return null;
}

export function convertProblems({ qty, reason, minChars }: { qty: number; reason: string; minChars: MinChars }): string[] {
  return [!(Number.isInteger(qty) && qty >= 1) && 'Enter a whole quantity of at least 1.', tooShort(reason, minChars) && `Give a reason ${ofAtLeast(minChars)}.`].filter(Boolean) as string[];
}
