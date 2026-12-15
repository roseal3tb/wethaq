// The request-to-receipt loop (GP2): a unit requests, management decides, the warehouse fulfils, the unit receives.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import type { Ledger } from '../src/ledger/types.js';
import { localLedger } from '../src/ledger/local.js';
import { seed } from '../src/seed.js';
import { decideRequest } from '../src/services/requests.js';
import { testDb } from './helpers.js';

let db: Db; let app: Express; let ledger: Ledger;
const tokens: Record<string, string> = {};
const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
const requests = async (role: string) => (await request(app).get('/api/requests').set(as(role))).body as any[];
const find = async (id: string, role = 'Planner') => (await requests(role)).find(r => r.id === id);

beforeAll(async () => {
  db = await testDb();
  ledger = localLedger(db);
  await seed(db, ledger, { password: 'test-pass' });
  app = createApp({ db, ledger, config: { jwtSecret: 'test-secret', jwtTtl: '1h', demoRoleSwitch: true } });
  for (const [role, email] of [['Requester', 'unit'], ['Approver', 'management'], ['Planner', 'planner'], ['Dispatcher', 'dispatcher'], ['Receiver', 'receiver']]) {
    const res = await request(app).post('/api/auth/login').send({ email: `${email}@wethaq.demo`, password: 'test-pass' });
    expect(res.status).toBe(200);
    tokens[role] = res.body.token;
  }
});
afterAll(async () => { await db?.close(); });

describe('supply requests', () => {
  it('seeds one request in each state, and a unit sees only its own requests without the approval rules', async () => {
    const all = await requests('Approver');
    expect(all.map(r => r.status).sort()).toEqual(['Approved', 'Rejected', 'Submitted', 'Submitted']);
    expect(all.find(r => r.partId === 'SP-008').policy).toMatchObject({ passed: false });
    const own = await requests('Requester');
    expect(own).toHaveLength(4);
    expect(own.every(r => r.location === 'Deployment Site' && r.policy === undefined)).toBe(true);
  });

  let id = '';
  it('runs the whole loop: request -> approval -> fulfilment -> dispatch -> receipt, every step on the ledger', async () => {
    const submitted = await request(app).post('/api/requests').set(as('Requester')).send({ partId: 'SP-020', qty: 5, priority: 'Urgent', reason: 'OPERATIONAL_NEED: Generator failure at the forward site' });
    expect(submitted.status).toBe(201);
    id = submitted.body.id;
    expect(id).toMatch(/^REQ-\d{4}-\d{4}$/);
    expect((await find(id, 'Requester')).status).toBe('Submitted');

    const approved = await request(app).post(`/api/requests/${id}/decision`).set(as('Approver')).send({ decision: 'approve', qty: 4, note: 'Four now, the rest next week' });
    expect(approved.status).toBe(200);
    expect(await find(id)).toMatchObject({ status: 'Approved', approvedQty: 4, decidedBy: 'Director F. Mutairi' });

    const fulfilled = await request(app).post(`/api/requests/${id}/fulfil`).set(as('Planner')).send({ action: 'fulfil' });
    expect(fulfilled.status).toBe(200);
    const linked = await find(id);
    expect(linked).toMatchObject({ status: 'In Fulfilment', shipmentStatus: 'Requested' });
    const shipmentId = linked.shipmentId;

    // From here on it is the existing shipment flow; the unit sees the shipment's status on its request.
    expect((await request(app).post(`/api/shipments/${shipmentId}/dispatch`).set(as('Dispatcher')).send({ qty: 4 })).status).toBe(200);
    expect((await request(app).post(`/api/shipments/${shipmentId}/receive`).set(as('Receiver')).send({ qty: 4 })).status).toBe(200);
    expect(await find(id, 'Requester')).toMatchObject({ status: 'In Fulfilment', shipmentId, shipmentStatus: 'Received' });

    const history = await ledger.requestHistory(id);
    expect(history.map(r => r.operation)).toEqual(['submit', 'approve', 'fulfil']);
    expect(history.every(r => r.status === 'Committed')).toBe(true);
    expect(history[0].org).toBe('Org2MSP');
    expect(history[1].org).toBe('Org1MSP');
  });

  it('verifies a request against the ledger, and notices a reason changed in the database', async () => {
    const ok = await request(app).get(`/api/requests/${id}/verify`).set(as('Requester'));
    expect(ok.body).toMatchObject({ onLedger: true, match: true });
    await db.query('UPDATE supply_requests SET reason = $2 WHERE request_id = $1', [id, 'Edited later']);
    const changed = await request(app).get(`/api/requests/${id}/verify`).set(as('Approver'));
    expect(changed.body.match).toBe(false);
    expect(changed.body.differences.join(' ')).toMatch(/reason .* changed/);
  });

  it('refuses an approval that breaks the rules, and only lets management reject it with a reason', async () => {
    const outside = (await requests('Approver')).find(r => r.partId === 'SP-008');
    const res = await request(app).post(`/api/requests/${outside.id}/decision`).set(as('Approver')).send({ decision: 'approve' });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/authorized for this unit/);   // 30 is over the unit's allowance of 25 (the fixed 20/50 cap is gone, P1-14)
    expect((await request(app).post(`/api/requests/${outside.id}/decision`).set(as('Approver')).send({ decision: 'reject' })).status).toBe(400);
    const rejected = await request(app).post(`/api/requests/${outside.id}/decision`).set(as('Approver')).send({ decision: 'reject', note: 'Over the unit allowance of 25 for this part' });
    expect(rejected.status).toBe(200);
    expect(await find(outside.id, 'Requester')).toMatchObject({ status: 'Rejected', decisionNote: 'Over the unit allowance of 25 for this part' });
  });

  it('refuses to approve a part the unit is not authorized for', async () => {
    const submitted = await request(app).post('/api/requests').set(as('Requester')).send({ partId: 'SP-001', qty: 2, priority: 'Routine', reason: 'OPERATIONAL_NEED: Testing a part outside the unit list' });
    expect(submitted.status).toBe(201);
    const rid = submitted.body.id;
    const shown = await find(rid, 'Approver');
    expect(shown.maxQuantity).toBeNull();
    expect(shown.policy.rules.find((r: any) => r.key === 'itemEligible').passed).toBe(false);
    expect((await request(app).post(`/api/requests/${rid}/decision`).set(as('Approver')).send({ decision: 'approve', qty: 2 })).status).toBe(422);
    expect((await request(app).post(`/api/requests/${rid}/decision`).set(as('Approver')).send({ decision: 'reject', note: 'Not on the unit list' })).status).toBe(200);
  });

  it('refuses a request without an approved reason when it is submitted', async () => {
    const res = await request(app).post('/api/requests').set(as('Requester')).send({ partId: 'SP-003', qty: 1, priority: 'Routine', reason: 'A long reason but with no approved code' });
    expect(res.status).toBe(400);
  });

  it('keeps each step to its role', async () => {
    const waiting = (await requests('Approver')).find(r => r.status === 'Submitted');
    expect((await request(app).post(`/api/requests/${waiting.id}/decision`).set(as('Requester')).send({ decision: 'approve' })).status).toBe(403);
    expect((await request(app).post(`/api/requests/${waiting.id}/fulfil`).set(as('Approver')).send({ action: 'fulfil' })).status).toBe(403);
    expect((await request(app).post('/api/requests').set(as('Planner')).send({ partId: 'SP-001', qty: 1, priority: 'Routine', reason: 'Planner cannot request' })).status).toBe(403);
  });

  it('never lets an account decide a request it submitted, even after its role changes', async () => {
    const mine = (await requests('Requester')).find(r => r.status === 'Submitted');
    const unit = (await db.query<{ user_id: string }>("SELECT user_id FROM users WHERE email = 'unit@wethaq.demo'")).rows[0];
    const asApprover = { id: unit.user_id, name: 'Unit as approver', email: 'unit@wethaq.demo', role: 'Approver' as const, org: 'Depot Management', mspId: null, active: true, lastSeen: '', mustChangePassword: false, passwordExpiresAt: null };
    await expect(decideRequest(db, ledger, asApprover, mine.id, { decision: 'approve' })).rejects.toMatchObject({ status: 403 });
    await expect(decideRequest(db, ledger, asApprover, mine.id, { decision: 'reject', note: 'Rejecting my own request' })).rejects.toMatchObject({ status: 403 });
    expect((await find(mine.id)).status).toBe('Submitted');
  });

  it('records a step the chaincode refuses as a rejected attempt on the ledger', async () => {
    const waiting = (await requests('Approver')).find(r => r.status === 'Submitted');
    // The warehouse cannot fulfil a request management has not approved yet.
    const res = await request(app).post(`/api/requests/${waiting.id}/fulfil`).set(as('Planner')).send({ action: 'needPurchase' });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ passed: false, failedRule: 'validTransition', source: 'chaincode' });
    const attempts = (await ledger.requestHistory(waiting.id)).filter(r => r.status === 'Rejected');
    expect(attempts).toHaveLength(1);
    expect((await find(waiting.id)).status).toBe('Submitted');
  });

  it('records a purchase need when the stock is not there, and fulfils after it arrives', async () => {
    const approved = (await requests('Planner')).find(r => r.status === 'Approved');
    await db.query(`UPDATE inventory SET on_hand = 0 WHERE part_id = $1 AND location_id = 'LOC-CW'`, [approved.partId]);
    const short = await request(app).post(`/api/requests/${approved.id}/fulfil`).set(as('Planner')).send({ action: 'fulfil' });
    expect(short.status).toBe(409);
    expect((await request(app).post(`/api/requests/${approved.id}/fulfil`).set(as('Planner')).send({ action: 'needPurchase' })).status).toBe(200);
    expect((await find(approved.id)).status).toBe('Awaiting Procurement');
    await db.query(`UPDATE inventory SET on_hand = 50 WHERE part_id = $1 AND location_id = 'LOC-CW'`, [approved.partId]);
    expect((await request(app).post(`/api/requests/${approved.id}/fulfil`).set(as('Planner')).send({ action: 'fulfil' })).status).toBe(200);
    expect((await find(approved.id)).status).toBe('In Fulfilment');
  });
});
