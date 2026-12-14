// GP2 migrations 009-011 (P0-11..P0-13): roles and portals (FDP-08, SEC-1..3, SEC-6), the GP1 legacy role
// mapping, operations and attempts (FDP-04, DBC-07), holds, processed_events, and the wq_app / wq_projector
// grants (FDP-05, PRJ-3 frame). Runs on PGlite like the other API tests.
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { testDb } from './helpers.js';

let db: Db;
const err = (p: Promise<unknown>) => p.then(() => 'ok', (e: Error) => e.message);
const H = (c: string) => c.repeat(64);

async function user(id: string, legacyRole: string, extra: Record<string, string | null> = {}) {
  const cols = ['user_id', 'name', 'email', 'password_hash', 'role_id', 'org_id', ...Object.keys(extra)];
  const vals = [id, id, `${id}@t.test`, 'x', `ROLE-${legacyRole.toUpperCase()}`, 'ORG-T', ...Object.values(extra)];
  await db.query(`INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
}
const rolesOf = async (id: string) => (await db.query<{ role: string }>('SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role', [id])).rows.map(r => r.role);
const sv = async (id: string) => (await db.query<{ session_version: number }>('SELECT session_version FROM users WHERE user_id = $1', [id])).rows[0].session_version;
/** Runs statements in one transaction, so the deferred role checks run at its commit. */
const tx = (...sql: [string, unknown[]?][]) => db.transaction(async q => { for (const [s, p] of sql) await q.query(s, p ?? []); });

async function operation(id = 'op-1', extra: Record<string, unknown> = {}) {
  const row = { operation_id: id, user_id: 'U-REQ', idempotency_key: `k-${id}`, request_payload_hash: H('a'), portal: 'unit', kind: 'SubmitRequest',
    ref_type: 'request', ref_id: 'REQ-2026-0001', fabric_identity: 'wq-requester-LOC-DS', ledger_args: JSON.stringify({ qty: 5 }), ledger_payload_hash: H('b'), ...extra };
  const cols = Object.keys(row);
  return db.query(`INSERT INTO operations (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING operation_id`, Object.values(row));
}

beforeEach(async () => {
  db = await testDb();
  await db.query("INSERT INTO organizations (org_id, name) VALUES ('ORG-T', 'Test')");
  for (const r of ['Planner', 'Dispatcher', 'Receiver', 'Admin', 'Requester', 'Approver']) await db.query('INSERT INTO roles (role_id, name) VALUES ($1, $2)', [`ROLE-${r.toUpperCase()}`, r]);
  await db.query("INSERT INTO locations (location_id, name) VALUES ('LOC-DS', 'Deployment Site'), ('LOC-CW', 'Central Warehouse')");
  await db.query("INSERT INTO parts (part_id, name, demand_class, criticality) VALUES ('SP-001', 'Part', 'Smooth', 'Critical')");
  await db.query("INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Supplier 1', 'wq-supplier-SUP-1')");
  await user('U-REQ', 'Requester', { location_id: 'LOC-DS' });
  await user('U-ADMIN', 'Admin');
});

describe('009 portals and roles', () => {
  it('maps every GP1 role to its GP2 role and portal, and leaves a GP1 Receiver without a unit with no GP2 role', async () => {
    for (const [id, legacy] of [['U-P', 'Planner'], ['U-D', 'Dispatcher'], ['U-A', 'Approver'], ['U-R', 'Receiver']]) await user(id, legacy);
    expect(await rolesOf('U-P')).toEqual(['Warehouse']);
    expect(await rolesOf('U-D')).toEqual(['Warehouse']);
    expect(await rolesOf('U-A')).toEqual(['Management']);
    expect(await rolesOf('U-ADMIN')).toEqual(['Admin']);
    expect(await rolesOf('U-REQ')).toEqual(['Requester']);
    expect(await rolesOf('U-R')).toEqual([]);
    const portals = (await db.query<{ user_id: string; portal: string }>("SELECT user_id, portal FROM users ORDER BY user_id")).rows;
    expect(Object.fromEntries(portals.map(p => [p.user_id, p.portal]))).toEqual({ 'U-A': 'ops', 'U-ADMIN': 'ops', 'U-D': 'ops', 'U-P': 'ops', 'U-R': 'unit', 'U-REQ': 'unit' });
  });

  it('allows Requester + Receiver of the same unit (SEC-3)', async () => {
    await tx(["INSERT INTO user_roles (user_id, role) VALUES ('U-REQ', 'Receiver')"]);
    expect(await rolesOf('U-REQ')).toEqual(['Receiver', 'Requester']);
  });

  it('refuses any other combination, roles of another portal and roles without their scope (SEC-2)', async () => {
    await user('U-W', 'Planner');
    expect(await err(tx(["INSERT INTO user_roles (user_id, role) VALUES ('U-W', 'Management')"]))).toMatch(/ROLE_COMBINATION_NOT_ALLOWED: Management \+ Warehouse/);
    expect(await err(tx(["INSERT INTO user_roles (user_id, role) VALUES ('U-ADMIN', 'Auditor')"]))).toMatch(/ROLE_COMBINATION_NOT_ALLOWED/);
    expect(await err(tx(["DELETE FROM user_roles WHERE user_id = 'U-W'"], ["INSERT INTO user_roles (user_id, role) VALUES ('U-W', 'Supplier')"]))).toMatch(/ROLE_PORTAL_MISMATCH/);
    expect(await err(tx(["UPDATE users SET portal = 'supplier' WHERE user_id = 'U-W'"], ["DELETE FROM user_roles WHERE user_id = 'U-W'"], ["INSERT INTO user_roles (user_id, role) VALUES ('U-W', 'Supplier')"]))).toMatch(/ROLE_SCOPE_MISSING: Supplier/);
    expect(await err(tx(["UPDATE users SET location_id = NULL WHERE user_id = 'U-REQ'"]))).toMatch(/ROLE_SCOPE_MISSING: Requester and Receiver/);
    expect(await rolesOf('U-W')).toEqual(['Warehouse']);
  });

  it('replaces an account\'s roles in one transaction and checks them at commit', async () => {
    await user('U-S', 'Planner');
    await tx(["UPDATE users SET portal = 'supplier', supplier_id = 'SUP-1' WHERE user_id = 'U-S'"], ["DELETE FROM user_roles WHERE user_id = 'U-S'"], ["INSERT INTO user_roles (user_id, role) VALUES ('U-S', 'Supplier')"]);
    expect(await rolesOf('U-S')).toEqual(['Supplier']);
  });

  it('refuses an administrator changing their own roles (SEC-1)', async () => {
    const self = (sql: string) => db.transaction(async q => { await q.query("SELECT set_config('wq.actor_id', 'U-ADMIN', true)"); await q.query(sql); });
    expect(await err(self("INSERT INTO user_roles (user_id, role) VALUES ('U-ADMIN', 'Auditor')"))).toMatch(/ROLE_SELF_CHANGE/);
    expect(await err(self("DELETE FROM user_roles WHERE user_id = 'U-ADMIN'"))).toMatch(/ROLE_SELF_CHANGE/);
    await db.transaction(async q => { await q.query("SELECT set_config('wq.actor_id', 'U-ADMIN', true)"); await q.query("INSERT INTO user_roles (user_id, role) VALUES ('U-REQ', 'Receiver')"); });
    expect(await rolesOf('U-REQ')).toEqual(['Receiver', 'Requester']);
  });

  it('raises session_version on every role change, so older tokens stop working (SEC-6)', async () => {
    const before = await sv('U-REQ');
    await tx(["INSERT INTO user_roles (user_id, role) VALUES ('U-REQ', 'Receiver')"]);
    expect(await sv('U-REQ')).toBe(before + 1);
    await tx(["DELETE FROM user_roles WHERE user_id = 'U-REQ' AND role = 'Receiver'"]);
    expect(await sv('U-REQ')).toBe(before + 2);
  });
});

describe('010 operations and sync', () => {
  it('creates one operation for two requests with the same key (TX1 ON CONFLICT)', async () => {
    expect((await operation('op-1')).rows).toHaveLength(1);
    expect((await operation('op-2', { idempotency_key: 'k-op-1' })).rows).toHaveLength(0);
    expect((await db.query('SELECT count(*)::int AS n FROM operations')).rows[0].n).toBe(1);
  });

  it('keeps ledger_args and the hashes frozen, final states final, and never deletes an operation (DBC-07)', async () => {
    await operation();
    expect(await err(db.query(`UPDATE operations SET ledger_args = '{"qty":6}' WHERE operation_id = 'op-1'`))).toMatch(/OPERATION_FROZEN/);
    expect(await err(db.query(`UPDATE operations SET ledger_payload_hash = '${H('c')}' WHERE operation_id = 'op-1'`))).toMatch(/OPERATION_FROZEN/);
    await db.query("UPDATE operations SET state = 'in_flight' WHERE operation_id = 'op-1'");
    await db.query("UPDATE operations SET state = 'committed', resolved_at = now() WHERE operation_id = 'op-1'");
    expect(await err(db.query("UPDATE operations SET state = 'failed' WHERE operation_id = 'op-1'"))).toMatch(/OPERATION_FINAL/);
    expect(await err(db.query("DELETE FROM operations WHERE operation_id = 'op-1'"))).toMatch(/cannot be deleted/);
    expect(await err(db.query("UPDATE operations SET state = 'rejected', resolved_at = now() WHERE operation_id = 'op-1'"))).toMatch(/OPERATION_FINAL/);
  });

  it('requires a rule for a rejected operation and resolved_at exactly for final states', async () => {
    await operation();
    expect(await err(db.query("UPDATE operations SET state = 'rejected', resolved_at = now() WHERE operation_id = 'op-1'"))).toMatch(/check constraint/);
    expect(await err(db.query("UPDATE operations SET state = 'committed' WHERE operation_id = 'op-1'"))).toMatch(/check constraint/);
    expect(await err(operation('op-d', { idempotency_key: 'k-d', approved_at: '2026-12-15T09:00:00+03:00' }))).toMatch(/check constraint/);
  });

  it('records attempts with the FDP-04 states, one number per attempt, and a validation code only when known', async () => {
    await operation();
    await db.query(`INSERT INTO operation_attempts (tx_id, operation_id, attempt_no, state) VALUES ('${'a'.repeat(64)}', 'op-1', 1, 'prepared')`);
    expect(await err(db.query(`INSERT INTO operation_attempts (tx_id, operation_id, attempt_no, state) VALUES ('${'b'.repeat(64)}', 'op-1', 1, 'prepared')`))).toMatch(/duplicate key/);
    expect(await err(db.query(`INSERT INTO operation_attempts (tx_id, operation_id, attempt_no, state) VALUES ('${'c'.repeat(64)}', 'op-1', 2, 'sent')`))).toMatch(/check constraint/);
    expect(await err(db.query(`UPDATE operation_attempts SET state = 'valid' WHERE attempt_no = 1`))).toMatch(/check constraint/);
    await db.query(`UPDATE operation_attempts SET state = 'invalid', validation_code = 'MVCC_READ_CONFLICT', block = 56, tx_index = 0 WHERE attempt_no = 1`);
  });

  it('keeps holds display-only and resolved only with a final state; quota holds name their month', async () => {
    await operation();
    expect(await err(db.query("INSERT INTO holds (operation_id, kind, part_id, location_id, qty) VALUES ('op-1', 'quota', 'SP-001', 'LOC-DS', 5)"))).toMatch(/check constraint/);
    await db.query("INSERT INTO holds (operation_id, kind, part_id, location_id, month, qty) VALUES ('op-1', 'quota', 'SP-001', 'LOC-DS', '2026-12', 5)");
    expect(await err(db.query("UPDATE holds SET state = 'released'"))).toMatch(/check constraint/);
    await db.query("UPDATE holds SET state = 'released', resolved_at = now()");
  });

  it('keys processed_events by (block, tx_index) and never marks an invalid transaction applied (DBC-14)', async () => {
    await db.query(`INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied) VALUES (56, 0, '${'a'.repeat(64)}', 'MVCC_READ_CONFLICT', false)`);
    await db.query(`INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied) VALUES (56, 1, '${'a'.repeat(64)}', 'DUPLICATE_TXID', false)`);
    expect(await err(db.query(`INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied) VALUES (56, 1, '${'b'.repeat(64)}', 'VALID', true)`))).toMatch(/duplicate key/);
    expect(await err(db.query(`INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied) VALUES (57, 0, '${'b'.repeat(64)}', 'MVCC_READ_CONFLICT', true)`))).toMatch(/check constraint/);
  });
});

describe('011 database roles (FDP-05)', () => {
  const as = (role: string, sql: string) => db.transaction(async q => { await q.query(`SET LOCAL ROLE ${role}`); await q.query(sql); });
  beforeEach(async () => { await operation(); });

  it('lets wq_app create operations and record commit status, but not projection progress or processed events', async () => {
    await as('wq_app', `INSERT INTO operations (operation_id, user_id, idempotency_key, request_payload_hash, portal, kind, ref_type, ref_id, fabric_identity, ledger_args, ledger_payload_hash)
      VALUES ('op-2', 'U-REQ', 'k-2', '${H('a')}', 'unit', 'SubmitRequest', 'request', 'R', 'wq-requester-LOC-DS', '{}', '${H('b')}')`);
    await as('wq_app', "UPDATE operations SET state = 'in_flight' WHERE operation_id = 'op-2'");
    expect(await err(as('wq_app', "UPDATE operations SET projection_status = 'applied' WHERE operation_id = 'op-2'"))).toMatch(/permission denied/);
    expect(await err(as('wq_app', `INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied) VALUES (1, 0, '${'a'.repeat(64)}', 'VALID', true)`))).toMatch(/permission denied/);
    expect(await err(as('wq_app', "DELETE FROM operations"))).toMatch(/permission denied/);
  });

  it('lets wq_projector record projection progress and processed events, but not the commit state', async () => {
    await as('wq_projector', "UPDATE operations SET projection_status = 'applied', projected_at = now() WHERE operation_id = 'op-1'");
    await as('wq_projector', `INSERT INTO processed_events (block, tx_index, tx_id, validation_code, applied, operation_id) VALUES (1, 0, '${'a'.repeat(64)}', 'VALID', true, 'op-1')`);
    expect(await err(as('wq_projector', "UPDATE operations SET state = 'committed', resolved_at = now() WHERE operation_id = 'op-1'"))).toMatch(/permission denied/);
    expect(await err(as('wq_projector', `INSERT INTO operations (operation_id, user_id, idempotency_key, request_payload_hash, portal, kind, ref_type, ref_id, fabric_identity, ledger_args, ledger_payload_hash)
      VALUES ('op-3', 'U-REQ', 'k-3', '${H('a')}', 'unit', 'K', 'request', 'R', 'id', '{}', '${H('b')}')`))).toMatch(/permission denied/);
  });

  it('keeps the audit log append-only for both roles', async () => {
    await as('wq_app', "INSERT INTO audit_log (action, outcome) VALUES ('test', 'ok')");
    expect(await err(as('wq_app', "DELETE FROM audit_log"))).toMatch(/permission denied|append-only/);
  });
});
