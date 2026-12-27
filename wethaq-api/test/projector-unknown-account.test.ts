/**
 * WA-19 (audit of 2026-12-26): one valid ledger transaction by an account that PostgreSQL does not have stopped the
 * projector for good, every later block waited, and GET /api/health/ready still answered ok. Now the account gets an
 * inactive placeholder, and a projection that stops for any other reason turns readiness red.
 */
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import type { BlockHandler, SupplyLedger } from '../src/gp2/ledger.js';
import { projectBlock, readCheckpoint, startProjector } from '../src/gp2/projector.js';
import { watchProjector } from '../src/gp2/projectorHealth.js';
import { verifyTypedProjection } from '../src/gp2/projection.js';
import { PORTALS } from '../src/gp2/routes.js';
import { localLedger } from '../src/ledger/local.js';
import { testDb } from './helpers.js';
import { APPROVED, block, put, referenceData, requestValue } from './supplyFixture.js';

let db: Db;
beforeEach(async () => { db = await testDb(); });
afterEach(async () => { await db?.close(); });

const users = async () => (await db.query<{ user_id: string; name: string; active: boolean; portal: string | null; roles: number }>(
  `SELECT u.user_id, u.name, u.active, u.portal, (SELECT count(*)::int FROM user_roles r WHERE r.user_id = u.user_id) AS roles FROM users u WHERE u.name LIKE 'Unknown account%' ORDER BY 1`)).rows;
const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('timed out'); };

describe('a block that names an unknown account or reason code', () => {
  it('is projected with an inactive placeholder, once, and the names of the ledger are kept', async () => {
    await referenceData(db, ['USR-REQ']);                                              // USR-MGT approved, but is not in this database
    await projectBlock(db, 1, block(1, put('req', ['RQ-1'], requestValue('RQ-1'))));
    expect(await users()).toEqual([]);
    await projectBlock(db, 2, block(2, put('req', ['RQ-1'], requestValue('RQ-1', APPROVED))));
    await projectBlock(db, 3, block(3, put('req', ['RQ-2'], requestValue('RQ-2', { submittedBy: 'USR-GONE', reasonCode: 'new-code' }))));
    await projectBlock(db, 4, block(4, put('req', ['RQ-3'], requestValue('RQ-3', { submittedBy: 'USR-GONE' }))));
    expect(await readCheckpoint(db)).toMatchObject({ block: 4, complete: true });
    expect(await users()).toEqual([
      { user_id: 'USR-GONE', name: 'Unknown account USR-GONE', active: false, portal: null, roles: 0 }, { user_id: 'USR-MGT', name: 'Unknown account USR-MGT', active: false, portal: null, roles: 0 }]);
    expect((await db.query<{ decided_by: string }>("SELECT decided_by FROM supply_requests WHERE request_id = 'RQ-1'")).rows[0].decided_by).toBe('USR-MGT');
    expect((await db.query("SELECT target FROM audit_log WHERE action = 'projector.unknown_account' ORDER BY audit_id")).rows).toEqual([{ target: 'USR-MGT' }, { target: 'USR-GONE' }]);
    expect((await db.query("SELECT active FROM reason_codes WHERE code = 'new-code'")).rows).toEqual([{ active: false }]);
    expect(await verifyTypedProjection(db)).toEqual([]);
  });

  it('catches up after a restore from a copy that is older than an account (blocks from the first one)', async () => {
    await referenceData(db, []);                                                       // no account at all
    const chain = [block(1, put('req', ['RQ-1'], requestValue('RQ-1'))), block(2, put('req', ['RQ-1'], requestValue('RQ-1', APPROVED))), block(3, put('req', ['RQ-2'], requestValue('RQ-2')))];
    const p = startProjector(db, fakeLedger(chain), { retryMs: 5, useLock: false });
    await until(async () => (await readCheckpoint(db))?.block === 3 && !!(await readCheckpoint(db))?.complete);
    p.stop();
    expect(p.state.lastError).toBeNull();
    expect((await users()).map(u => u.user_id)).toEqual(['USR-MGT', 'USR-REQ']);
    expect(await verifyTypedProjection(db)).toEqual([]);
  });

  it('gives nobody a way in: no password, an administrator issue or an empty one opens a placeholder', async () => {
    await referenceData(db, []);
    await projectBlock(db, 1, block(1, put('req', ['RQ-1'], requestValue('RQ-1'))));
    const app = createApp({ db, ledger: localLedger(db), config: { jwtSecret: 's', jwtTtl: '1h', demoRoleSwitch: false }, gp2: { ledger: null, identities: new Map(), portals: PORTALS, loginLimit: 100 } });
    const email = (await db.query<{ email: string }>("SELECT email FROM users WHERE user_id = 'USR-REQ'")).rows[0].email;
    for (const password of ['!', '', 'demo']) for (const path of ['/api/auth/login', '/api/v1/auth/login']) {
      expect((await request(app).post(path).send({ email, password, portal: 'unit' })).status, `${path} "${password}"`).toBeGreaterThanOrEqual(400);
    }
    await app.sync.stop();
  });

  it('lets wq_projector make a placeholder but not an account, and wq_app neither', async () => {
    await referenceData(db, []);
    const as = (role: string, sql: string) => db.transaction(async q => { await q.query(`SET LOCAL ROLE ${role}`); return (await q.query<{ made: boolean }>(sql)).rows; });
    expect(await as('wq_projector', "SELECT wq_unknown_account('USR-9') AS made")).toEqual([{ made: true }]);
    expect(await as('wq_projector', "SELECT wq_unknown_account('USR-9') AS made")).toEqual([{ made: false }]);
    await expect(as('wq_projector', "INSERT INTO users (user_id, name, email, password_hash, role_id, org_id) VALUES ('U', 'U', 'U', 'x', 'ROLE-ADMIN', 'ORG-1')")).rejects.toThrow(/permission denied/);
    await expect(as('wq_app', "SELECT wq_unknown_account('USR-8') AS made")).rejects.toThrow(/permission denied/);
    await expect(as('wq_app', "SELECT wq_unknown_reason_code('X') AS made")).rejects.toThrow(/permission denied/);
  });
});

/** A ledger that only delivers these blocks (block numbers from 1). */
function fakeLedger(chain: ReturnType<typeof block>[]) {
  return {
    blocks(from: number, onBlock: BlockHandler, onError?: (e: Error) => void) {
      let stopped = false;
      void (async () => { try { for (let i = Math.max(from, 1); i <= chain.length && !stopped; i++) await onBlock(i, chain[i - 1]); } catch (e) { onError?.(e as Error); } })();
      return () => { stopped = true; };
    },
    lastBlock: async () => chain.length
  } as unknown as SupplyLedger;
}

describe('projector health in GET /api/health/ready', () => {
  const at = async (blockNo: number) => { await projectBlock(db, blockNo, [{ txIndex: 0, txId: `t${blockNo}`, code: 'VALID', writes: [] }]); };

  it('is green while blocks are applied, red after 30 s without progress, and green again after recovery', async () => {
    let clock = 0; let last: number | null = 5;
    const w = watchProjector(db, { lastBlock: async () => { if (last === null) throw new Error('unreachable'); return last; } }, { lastError: 'boom' }, { stallMs: 30_000, intervalMs: 3_600_000, now: () => clock });
    await at(5);
    expect(await w.check()).toMatchObject({ ok: true, projectedBlock: 5, ledgerBlock: 5, lagBlocks: 0, noProgressSince: null });
    last = 8;
    expect(await w.check()).toMatchObject({ ok: true, lagBlocks: 3 });
    clock = 29_000; await at(6);                                                       // slow, but moving
    expect((await w.check()).ok).toBe(true);
    clock = 58_000; expect((await w.check()).ok).toBe(true);
    clock = 59_000;
    expect(await w.check()).toMatchObject({ ok: false, projectedBlock: 6, ledgerBlock: 8, lagBlocks: 2, lastError: 'boom', detail: expect.stringMatching(/Stopped before block 7 for 30 s/) });
    last = null; expect(await w.check()).toMatchObject({ ok: true, ledgerBlock: null, lagBlocks: null });   // the ledger's own health reports this
    last = 8; await at(7); await at(8);
    expect(await w.check()).toMatchObject({ ok: true, lagBlocks: 0 });
    last = 2; await w.check(); clock = 100_000;                                        // an older ledger was restored under a newer database
    expect(await w.check()).toMatchObject({ ok: false, lagBlocks: -6, detail: expect.stringMatching(/ahead of the ledger/) });
    w.stop();
  });

  it('answers 503 with the reason when a block cannot be applied (here: an unknown part), and 200 once it can', async () => {
    await referenceData(db);
    const ledger = fakeLedger([block(1, put('req', ['RQ-1'], requestValue('RQ-1', { partId: 'SP-NEW' })))]);
    const p = startProjector(db, ledger, { retryMs: 5, useLock: false });
    const w = watchProjector(db, ledger, p.state, { stallMs: 50 });
    const app = createApp({ db, ledger: localLedger(db), config: { jwtSecret: 's', jwtTtl: '1h', demoRoleSwitch: false }, gp2: { ledger: null, identities: new Map(), portals: PORTALS, projectorHealth: w.check } });
    const ready = () => request(app).get('/api/health/ready');
    await until(async () => (await ready()).status === 503);
    const red = (await ready()).body;
    expect(red).toMatchObject({ ok: false, database: { ok: true }, ledgerHealth: { ok: true }, projector: { ok: false, projectedBlock: null, ledgerBlock: 1 } });
    expect(red.projector.lastError).toMatch(/foreign key/);
    expect((await request(app).get('/api/health/live')).status).toBe(200);
    await db.query("INSERT INTO parts (part_id, name, demand_class, criticality) VALUES ('SP-NEW', 'New part', 'Lumpy', 'Standard')");
    await until(async () => (await ready()).status === 200);
    expect((await ready()).body.projector).toMatchObject({ ok: true, lagBlocks: 0, lastError: null });
    p.stop(); w.stop(); await app.sync.stop();
  });
});
