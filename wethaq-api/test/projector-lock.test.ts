/**
 * WA-69: after an error the projector must start again by itself. Its advisory lock used to be taken through the
 * connection pool, so it belonged to one pooled connection and a retry on another one was refused by the projector's
 * own lock. The lock now has a connection of its own and is kept across retries.
 * The second group needs a real PostgreSQL server: WETHAQ_LOCK_TEST_DATABASE_URL (CI sets it in the migrations job).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { postgres, type Db } from '../src/db.js';
import { startProjector } from '../src/gp2/projector.js';
import type { SupplyLedger } from '../src/gp2/ledger.js';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await wait(10); return ok(); };

/** A ledger whose block stream fails while `broken` is true, as when a block cannot be applied. */
function ledgerThat(state: { broken: boolean }, firstQuery: () => Promise<unknown> = async () => undefined) {
  const seen = { failed: 0, following: 0, closed: 0 };
  const ledger = {
    blocks(_from: number, _onBlock: unknown, onError: (e: unknown) => void) {
      let closed = false;
      void firstQuery().then(() => { if (closed) return; if (state.broken) { seen.failed++; onError(new Error('unknown part')); } else seen.following++; });
      return () => { closed = true; seen.closed++; };
    }
  } as unknown as SupplyLedger;
  return { ledger, seen };
}

const stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s(); });

describe('the projector and its lock', () => {
  function fakeDb(grant: () => boolean) {
    const calls = { lock: 0, released: 0, viaPool: 0 }; let lost: () => void = () => undefined;
    const db = {
      async query(sql: string) { if (/advisory/.test(sql)) calls.viaPool++; return { rows: [] }; },
      async lock(_id: number, onLost: () => void) { calls.lock++; lost = onLost; return grant() ? { release: () => { calls.released++; } } : null; }
    } as unknown as Db;
    return { db, calls, lose: () => lost() };
  }

  it('starts again after errors without asking for its own lock a second time', async () => {
    const state = { broken: true }; const { ledger, seen } = ledgerThat(state); const { db, calls } = fakeDb(() => true);
    const p = startProjector(db, ledger, { retryMs: 5 }); stops.push(() => p.stop());
    expect(await until(() => seen.failed >= 3)).toBe(true);
    state.broken = false;
    expect(await until(() => seen.following === 1)).toBe(true);
    expect(calls).toEqual({ lock: 1, released: 0, viaPool: 0 });
    p.stop(); expect(calls.released).toBe(1);
  });

  it('waits while another process has the lock, and starts when it is free', async () => {
    let free = false; const { ledger, seen } = ledgerThat({ broken: false }); const { db, calls } = fakeDb(() => free);
    const p = startProjector(db, ledger, { retryMs: 5 }); stops.push(() => p.stop());
    expect(await until(() => calls.lock >= 3)).toBe(true); expect(seen.following).toBe(0);
    free = true; expect(await until(() => seen.following === 1)).toBe(true);
  });

  it('stops following when the lock is lost, and takes it again', async () => {
    const { ledger, seen } = ledgerThat({ broken: false }); const { db, calls, lose } = fakeDb(() => true);
    const p = startProjector(db, ledger, { retryMs: 5 }); stops.push(() => p.stop());
    expect(await until(() => seen.following === 1)).toBe(true);
    lose(); expect(seen.closed).toBe(1);
    expect(await until(() => seen.following === 2)).toBe(true); expect(calls.lock).toBe(2);
  });

  it('tries again when the database cannot be reached at the start', async () => {
    let up = false; const { ledger, seen } = ledgerThat({ broken: false }); const { db } = fakeDb(() => { if (!up) throw new Error('ECONNREFUSED'); return true; });
    const p = startProjector(db, ledger, { retryMs: 5 }); stops.push(() => p.stop());
    await p.ready; expect(p.state.lastError).toContain('ECONNREFUSED');
    up = true; expect(await until(() => seen.following === 1)).toBe(true);
  });
});

const url = process.env.WETHAQ_LOCK_TEST_DATABASE_URL;
describe.skipIf(!url)('on PostgreSQL', () => {
  const open = () => { const db = postgres(url!); stops.push(() => db.close()); return db; };

  it('several connections in use at the same time: the projector starts again within one retry', async () => {
    const db = open(); const state = { broken: true };
    const { ledger, seen } = ledgerThat(state, () => db.query('SELECT 1'));
    const together = () => Promise.all([1, 2, 3].map(() => db.query('SELECT pg_sleep(0.01)')));   // the API's own queries: the pool changes hands
    await together(); const timer = setInterval(() => { void together().catch(() => undefined); }, 40); stops.push(() => clearInterval(timer));
    const p = startProjector(db, ledger, { retryMs: 30 }); stops.push(() => p.stop());
    await wait(1500);
    const holder = (await db.query<{ pid: number }>("SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND objid = 7141201")).rows.map(r => r.pid);
    const pooled = await Promise.all(Array.from({ length: 9 }, () => db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid FROM pg_sleep(0.2)').then(r => r.rows[0].pid)));   // every other connection of the pool
    expect(holder).toHaveLength(1); expect(pooled).not.toContain(holder[0]);
    state.broken = false;
    expect(await until(() => seen.following === 1, 500)).toBe(true);
  });

  it('one holder at a time; a lost connection frees the lock and is reported', async () => {
    const a = open(); const b = open(); const id = 7_141_299; let lost = 0;
    const first = await a.lock!(id, () => { lost++; }); expect(first).not.toBeNull();
    expect(await b.lock!(id, () => undefined)).toBeNull();
    expect(await a.lock!(id, () => undefined)).toBeNull();
    await b.query("SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objid = $1", [id]);
    expect(await until(() => lost === 1)).toBe(true);
    const second = await b.lock!(id, () => { lost++; }); expect(second).not.toBeNull();
    second!.release(); await wait(200);
    const third = await a.lock!(id, () => undefined); expect(third).not.toBeNull(); third!.release(); expect(lost).toBe(1);
  });
});
