/**
 * Time rules (Chaincode Design V1.2 §2.7): no Date.now(); the only clock is the proposal's timestamp, which the
 * gateway sets. Asia/Riyadh is a fixed +03:00 offset (no daylight saving), so the month is computed without a
 * time-zone library and stays deterministic.
 */
import type { Context } from 'fabric-contract-api';

export const RIYADH_OFFSET_MS = 3 * 3600 * 1000;
export const DEFAULT_MAX_CLOCK_SKEW_S = 300;

/** Proposal timestamp in milliseconds since the epoch. */
export function txTimeMs(ctx: Context): number {
  const ts = ctx.stub.getTxTimestamp();
  const raw = ts.seconds as unknown as number | { toNumber?: () => number; low?: number };
  const seconds = typeof raw === 'number' ? raw : raw.toNumber ? raw.toNumber() : Number(raw.low);
  return seconds * 1000 + Math.floor(ts.nanos / 1e6);
}

/** Strict ISO-8601 instant with an explicit offset, e.g. 2026-12-15T02:14:00+03:00 or ...Z. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;
export function parseInstant(value: string): number | null {
  if (!ISO_INSTANT.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Quota month (YYYY-MM) of an instant, in Asia/Riyadh. */
export function riyadhMonth(ms: number): string {
  return new Date(ms + RIYADH_OFFSET_MS).toISOString().slice(0, 7);
}
