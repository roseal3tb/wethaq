/**
 * GP1 identifiers when PostgreSQL is behind the ledger: after PostgreSQL is restored from an older backup, or after
 * `seed --reset` on a ledger that is kept, the next number in PostgreSQL is already on the ledger. Without the
 * safeguard in services/ledgerIds.ts every new shipment was refused with "already exists", for ever, because the
 * refused row is removed and the same number is proposed again. The local ledger refuses a duplicate like the
 * chaincode does; the same drill on Hyperledger Fabric is recorded in docs/gp2/evidence/phase2-d3-20261224/.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import { localLedger } from '../src/ledger/local.js';
import { LedgerError, type Ledger } from '../src/ledger/types.js';
import { seed } from '../src/seed.js';
import { seqId } from '../src/gp2/ids.js';
import { firstFreeNumber } from '../src/services/ledgerIds.js';
import { testDb } from './helpers.js';

let db: Db; let ledger: Ledger; let app: ReturnType<typeof createApp>;
let refuseWith: LedgerError | undefined;
const tokens: Record<string, string> = {};
const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
const year = new Date().getUTCFullYear();
const shp = (n: number) => `SHP-${year}-${String(n).padStart(4, '0')}`;
const req = (n: number) => `REQ-${year}-${String(n).padStart(4, '0')}`;
const one = async <T = any>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];
const highest = async (table: string, column: string) => Number((await one(`SELECT max(split_part(${column}, '-', 3)::int) AS n FROM ${table} WHERE ${column} ~ $1`, [`^(SHP|REQ)-${year}-\\d+$`])).n);
const create = (headers: Record<string, string> = {}) => request(app).post('/api/shipments').set(as('planner')).set(headers).send({ partId: 'SP-020', location: 'Distribution Center', qty: 5, month: '2026-12', note: 'Identifier test' });

beforeAll(async () => {
  db = await testDb();
  const base = localLedger(db);
  ledger = { ...base, prepareRegister: async input => { const p = await base.prepareRegister(input); return refuseWith ? { txId: p.txId, submit: () => Promise.reject(refuseWith) } : p; } };
  await seed(db, base, { password: 'test-pass' });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: true, pendingExpiryMs: 60_000 } });
  await app.sync.ready;
  for (const role of ['planner', 'unit', 'admin']) tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@wethaq.demo`, password: 'test-pass' })).body.token;
});
afterAll(async () => { app?.stopLedgerEvents(); await db?.close(); });

describe('a shipment number that is already on the ledger', () => {
  it('is skipped: the request is registered under the next free number and the earlier shipment is untouched', async () => {
    const last = await highest('shipments', 'shipment_id');
    // On the ledger, but unknown to PostgreSQL: what a restore of an older PostgreSQL backup leaves behind.
    for (let n = last + 1; n <= last + 7; n++) await ledger.registerRequest({ shipmentId: shp(n), partId: 'SP-011', requestedQty: 3 });
    const earlier = await ledger.read(shp(last + 1));

    const res = await create();
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.id).toBe(shp(last + 8));
    expect(await ledger.read(shp(last + 8))).toMatchObject({ partId: 'SP-020', requestedQty: 5, status: 'Requested', lastTxId: res.body.txId });
    expect(await ledger.read(shp(last + 1))).toEqual(earlier);
    // One confirmed row, no pending row left behind, and the refused attempt stays in the operations log as failed.
    expect((await db.query(`SELECT shipment_id, ledger_state FROM shipments WHERE split_part(shipment_id, '-', 3)::int > $1 AND shipment_id LIKE $2`, [last, `SHP-${year}-%`])).rows)
      .toEqual([{ shipment_id: shp(last + 8), ledger_state: 'confirmed' }]);
    expect(await one(`SELECT state FROM ledger_operations WHERE shipment_id = $1`, [shp(last + 1)])).toMatchObject({ state: 'failed' });
    // The next request is back to normal: one submission, the following number.
    expect((await create()).body.id).toBe(shp(last + 9));
  });

  it('keeps an Idempotency-Key with the registration that succeeded', async () => {
    const last = await highest('shipments', 'shipment_id');
    await ledger.registerRequest({ shipmentId: shp(last + 1), partId: 'SP-011', requestedQty: 3 });
    const key = { 'Idempotency-Key': 'identifier-test-1' };
    const first = await create(key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.id).toBe(shp(last + 2));
    const again = await create(key);
    expect(again.body).toEqual(first.body);
    expect(await highest('shipments', 'shipment_id')).toBe(last + 2);
  });

  it('does not retry any other refusal', async () => {
    const last = await highest('shipments', 'shipment_id');
    refuseWith = new LedgerError('endorsement', 'The transaction was not endorsed: policy failure');
    try {
      const before = Number((await one('SELECT count(*)::int AS n FROM ledger_operations')).n);
      const res = await create();
      expect(res.status).toBe(502);
      expect(Number((await one('SELECT count(*)::int AS n FROM ledger_operations')).n)).toBe(before + 1);
      expect(await highest('shipments', 'shipment_id')).toBe(last);
    } finally { refuseWith = undefined; }
  });
});

describe('a supply request number that is already on the ledger', () => {
  it('is skipped the same way', async () => {
    const last = await highest('supply_requests', 'request_id');
    for (let n = last + 1; n <= last + 3; n++) await ledger.submitRequest({ operation: 'submit', requestId: req(n), org: 'Org2MSP', partId: 'SP-011', qty: 3, textHash: 'a'.repeat(64) });
    const earlier = await ledger.readRequest(req(last + 1));
    const res = await request(app).post('/api/requests').set(as('unit')).send({ partId: 'SP-010', qty: 2, priority: 'Routine', reason: 'PERIODIC_INSPECTION: Identifier test' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.id).toBe(req(last + 4));
    expect(await ledger.readRequest(req(last + 1))).toEqual(earlier);
    expect((await db.query(`SELECT request_id FROM supply_requests WHERE request_id = ANY($1)`, [[req(last + 1), req(last + 2), req(last + 3)]])).rows).toEqual([]);
  });
});

describe('GP2 identifiers from a sequence that is behind the ledger', () => {
  it('skips numbers the projector already knows from the ledger, for that object type only', async () => {
    const id = (prefix: string, n: number) => `${prefix}-${year}-${String(n).padStart(6, '0')}`;
    const first = Number((await seqId(db, 'gp2_need_seq', 'PN')).split('-')[2]);
    for (const n of [first + 1, first + 2, first + 3])
      await db.query(`INSERT INTO ledger_state (key, object_type, attributes, value, ledger_block, ledger_tx_index) VALUES ($1, 'pn', ARRAY[$2]::text[], '{}', 1, 0)`, [`test-${n}`, id('PN', n)]);
    expect(await seqId(db, 'gp2_need_seq', 'PN')).toBe(id('PN', first + 4));
    expect(await seqId(db, 'gp2_need_seq', 'PN')).toBe(id('PN', first + 5));
    const rq = Number((await seqId(db, 'gp2_request_seq', 'RQ')).split('-')[2]);
    expect(await seqId(db, 'gp2_request_seq', 'RQ')).toBe(id('RQ', rq + 1));
  });
});

describe('firstFreeNumber', () => {
  it('returns the number after the last one on the ledger, with few reads', async () => {
    for (const [taken, last] of [[1, 1], [1, 2], [5, 9], [1, 48], [48, 1000]]) {
      let reads = 0;
      expect(await firstFreeNumber(taken, async n => { reads++; return n <= last; })).toBe(last + 1);
      expect(reads).toBeLessThan(25);
    }
  });
  it('never returns a number that is on the ledger, also with gaps', async () => {
    const used = new Set([3, 4, 5, 7, 8, 20]);
    expect(used.has(await firstFreeNumber(3, async n => used.has(n)))).toBe(false);
  });
});
