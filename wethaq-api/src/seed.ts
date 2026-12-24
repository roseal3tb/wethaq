/**
 * Seeds the database with the same synthetic demonstration data as the dashboard (src/data/mock.ts):
 * 60 parts, 180 inventory positions, 8 users and 48 shipments. Shipment history is replayed through
 * the ledger, so every seeded transaction is a real ledger transaction with its own id and block.
 */
import type { Db, Queryable } from './db.js';
import type { Ledger } from './ledger/types.js';
import { findUser, hashPassword, ROLES } from './auth.js';
import { DEMO_ACCOUNTS } from './app.js';
import { LOCATIONS, locationId } from './services/common.js';
import { createShipment, invalidDemo, operate, DEMO_SCENARIOS } from './services/shipments.js';
import { decideRequest, submitRequest } from './services/requests.js';
import type { ApiUser } from './auth.js';
import { BASE_INVENTORY, INITIAL_USERS, PARTS, UNIT_AUTHORIZATIONS, initialData } from '../../src/data/mock.js';

export const ORGS = [
  ['ORG-LC', 'Logistics Command', null], ['ORG-1', 'Org1 (Issuing)', 'Org1MSP'],
  ['ORG-2', 'Org2 (Receiving)', 'Org2MSP'], ['ORG-ADMIN', 'System Administration', null],
  ['ORG-UNITS', 'Requesting Units', null], ['ORG-MGMT', 'Depot Management', null]
] as const;

const TABLES = ['unit_authorizations', 'supply_request_events', 'supply_requests', 'revoked_tokens', 'audit_log', 'event_checkpoints', 'ledger_operations', 'alerts', 'ledger_records', 'shipment_events', 'shipments', 'forecasts', 'inventory', 'users', 'parts', 'locations', 'roles', 'organizations', 'local_ledger_blocks', 'local_ledger_state',
  // GP2 projection + ledger-derived state (DBC-13..19). These MUST be cleared on reset: the projector keys
  // processed blocks by (block, tx_index), which is only unique within one ledger incarnation. After the Fabric
  // ledger is recreated (block numbers restart at 0), stale rows here collide with the fresh ledger's blocks, so
  // the projector treats new transactions as duplicates and silently skips their write sets (reads 404 forever).
  'processed_events', 'ledger_state', 'ledger_state_rebuild', 'operations', 'operation_attempts', 'holds',
  'gp2_content', 'gp2_events', 'gp2_shipments', 'gp2_stock', 'policies', 'quota_usage', 'fifo_waits',
  'purchase_needs', 'purchase_order_needs', 'purchase_orders', 'receipts', 'discrepancies',
  'serial_movements', 'serials', 'serial_numbers', 'permission_changes', 'integrity_findings',
  'alert_evaluations', 'forecast_runs', 'forecast_values', 'forecast_manual_estimates', 'local_supply_blocks'];



/**
 * The organizations, roles and storage locations that every installation needs, and optionally the parts
 * catalogue and the baseline inventory. The catalogue and inventory are the synthetic demonstration values
 * from src/data/mock.ts: a real installation loads its own instead.
 */
export async function insertReferenceData(q: Queryable, { catalogue }: { catalogue: boolean }) {
  for (const [id, name, msp] of ORGS) await q.query('INSERT INTO organizations (org_id, name, msp_id) VALUES ($1, $2, $3)', [id, name, msp]);
  for (const role of ROLES) await q.query('INSERT INTO roles (role_id, name) VALUES ($1, $2)', [`ROLE-${role.toUpperCase()}`, role]);
  // GP2-only accounts (migration 017): no GP1 role, and organizations for supplier and carrier accounts.
  await q.query("INSERT INTO roles (role_id, name) VALUES ('ROLE-GP2', 'GP2 Portal') ON CONFLICT (role_id) DO NOTHING");
  await q.query("INSERT INTO organizations (org_id, name, kind) VALUES ('ORG-SUPPLIERS', 'Suppliers', 'supplier'), ('ORG-CARRIERS', 'Carriers', 'carrier') ON CONFLICT (org_id) DO NOTHING");
  for (const l of LOCATIONS) await q.query('INSERT INTO locations (location_id, name, kind) VALUES ($1, $2, $3)', [l.id, l.name, l.kind]);
  if (!catalogue) return;
  for (const p of PARTS) await q.query('INSERT INTO parts (part_id, name, demand_class, criticality, unit) VALUES ($1, $2, $3, $4, $5)', [p.id, p.name, p.demandClass, p.criticality, p.unit]);
  for (const r of BASE_INVENTORY) {
    await q.query('INSERT INTO inventory (part_id, location_id, on_hand, reorder_point, safety_stock, lead_days, monthly_demand) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [r.partId, locationId(r.location), r.onHand, r.reorderPoint, r.safetyStock, r.leadDays, r.monthlyDemand]);
  }
  for (const a of UNIT_AUTHORIZATIONS) {
    await q.query('INSERT INTO unit_authorizations (location_id, part_id, max_quantity) VALUES ($1, $2, $3)', [locationId(a.location), a.partId, a.maxQuantity]);
  }
}

export async function seed(db: Db, ledger: Ledger, { password, reset = false, log = () => undefined }: { password: string; reset?: boolean; log?: (s: string) => void }) {
  if (!reset && (await db.query('SELECT 1 FROM users LIMIT 1')).rows.length) { log('Database already seeded (use --reset to start again)'); return false; }
  // Seeding replays the demonstration shipments through the ledger. A Fabric ledger that already holds them refuses
  // the first one, which would leave an emptied, half-seeded database: stop before anything is changed.
  const first = initialData().shipments[0].id;
  if (ledger.kind === 'fabric' && await ledger.read(first)) {
    throw new Error(`The Fabric ledger already holds ${first}, so the demonstration data cannot be replayed onto it. Nothing was changed. Seeding needs an empty ledger: use a new disposable network, never the team network.`);
  }
  if (reset) {
    // CASCADE also empties reason_codes and app_settings, whose rows only the migrations insert (012, 016),
    // because they reference users. Keep their rows; updated_by is cleared since those users are gone.
    await db.transaction(async q => {
      await q.query('CREATE TEMP TABLE keep_reason_codes ON COMMIT DROP AS SELECT code, label_en, label_ar, active FROM reason_codes');
      await q.query('CREATE TEMP TABLE keep_app_settings ON COMMIT DROP AS SELECT key, value FROM app_settings');
      await q.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
      await q.query('INSERT INTO reason_codes (code, label_en, label_ar, active) SELECT code, label_en, label_ar, active FROM keep_reason_codes');
      await q.query('INSERT INTO app_settings (key, value) SELECT key, value FROM keep_app_settings');
    });
  }
  const demo = initialData();
  const hash = await hashPassword(password);
  // The first account of each role uses the short demonstration email shown on the sign-in page.
  const demoEmails = Object.fromEntries(ROLES.map(role => [INITIAL_USERS.find(u => u.role === role)!.id, DEMO_ACCOUNTS[role]]));
  const orgId = (name: string) => ORGS.find(o => o[1] === name)![0];

  await db.transaction(async q => {
    await insertReferenceData(q, { catalogue: true });
    for (const u of INITIAL_USERS) {
      await q.query('INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, last_seen, location_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [u.id, u.name, demoEmails[u.id] ?? u.email, hash, `ROLE-${u.role.toUpperCase()}`, orgId(u.org), u.active, u.lastSeen, u.location ? locationId(u.location) : null]);
    }
  });
  log(`Seeded ${ORGS.length} organizations, ${INITIAL_USERS.length} users, ${PARTS.length} parts and ${BASE_INVENTORY.length} inventory positions`);

  const [planner, dispatcher, receiver, admin, unit, management] = await Promise.all(ROLES.map(role => findUser(db, 'email', DEMO_ACCOUNTS[role]).then(u => u!)));
  // Replay each shipment's history through the ledger; shipments run in parallel because Fabric
  // commits in blocks, and each shipment's own operations stay in order.
  let replayed = 0;
  const replay = async (s: (typeof demo.shipments)[number]) => {
    const created = await createShipment(db, ledger, planner, { partId: s.partId, location: s.to, qty: s.quantity, month: s.forecastMonth, note: s.note }, s.id);
    if (created.status !== 201) throw new Error(`Seeding ${s.id} was not confirmed by the ledger (HTTP ${created.status})`);
    const id = s.id;
    // Keep the seeded baseline apart from shipments created later (the dashboard treats them differently).
    await db.query('UPDATE shipments SET created_live = FALSE, requested_at = $2, expected_at = $3 WHERE shipment_id = $1', [id, s.requestedAt, s.expectedAt]);
    // The baseline inventory already includes these historical movements, so they do not change stock levels.
    const steps: [Parameters<typeof operate>[3], typeof dispatcher, number][] = [];
    if (s.status !== 'Requested') steps.push(['dispatch', dispatcher, s.dispatchedQty!]);
    if (s.status === 'In Transit' || s.status === 'Received') steps.push(['transit', dispatcher, 0]);
    if (s.status === 'Received') steps.push(['receive', receiver, s.receivedQty!]);
    for (const [op, user, qty] of steps) {
      const result = await operate(db, ledger, user, op, id, qty, 'Seeded demonstration history', { adjustInventory: false });
      if (result.status !== 200) throw new Error(`Seeding ${id} ${op} was not accepted (HTTP ${result.status}): ${String(result.body.reason ?? result.body.message ?? '')}`);
    }
    replayed += 1 + steps.length;
  };
  const queue = [...demo.shipments];
  await Promise.all(Array.from({ length: ledger.kind === 'fabric' ? 12 : 1 }, async () => { for (let s = queue.shift(); s; s = queue.shift()) await replay(s); }));
  log(`Replayed ${demo.shipments.length} shipments through the ${ledger.kind} ledger (${replayed} transactions)`);

  for (const scenario of DEMO_SCENARIOS) await invalidDemo(db, ledger, admin, scenario);
  log(`Recorded ${DEMO_SCENARIOS.length} rejected demonstration attempts`);

  await seedRequests(db, ledger, { unit, management, planner });
  log('Recorded 4 supply requests (awaiting management, outside the rules, approved, rejected)');

  // Shortage and delay alerts from the dashboard's demonstration data (discrepancies come from the replay).
  for (const a of demo.alerts.filter(a => a.type === 'Shortage' || a.type === 'Delay')) {
    // Shortage alerts use the same key as the live shortage check, so it does not raise a second open alert.
    const location = a.type === 'Shortage' ? LOCATIONS.find(l => a.detail.includes(l.name))?.name : undefined;
    const key = a.type === 'Shortage' && a.partId && location ? `shortage:${a.partId}:${location}` : `seed:${a.id}`;
    await db.query(`INSERT INTO alerts (alert_id, type, severity, title, detail, part_id, shipment_id, at, acknowledged, dedupe_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT DO NOTHING`,
      [a.id, a.type, a.severity, a.title, a.detail, a.partId ?? null, a.shipmentId ?? null, a.at, a.acknowledged, key]);
  }
  return true;
}

/**
 * Four supply requests from the Deployment Site unit, so each screen of the loop has something to show:
 * one waiting for management, one that breaks the quantity rule (it can only be rejected), one approved and
 * waiting for the warehouse, and one rejected with a written reason.
 */
async function seedRequests(db: Db, ledger: Ledger, { unit, management }: { unit: ApiUser; management: ApiUser; planner: ApiUser }) {
  const submit = async (partId: string, qty: number, priority: 'Routine' | 'Urgent', reason: string) => {
    const result = await submitRequest(db, ledger, unit, { partId, qty, priority, reason });
    if (result.status !== 201) throw new Error(`Seeding a supply request was not accepted (HTTP ${result.status})`);
    return result.body.id as string;
  };
  await submit('SP-003', 8, 'Urgent', 'OPERATIONAL_NEED: Two aircraft grounded at the site waiting for this part');
  await submit('SP-008', 30, 'Routine', 'SCHEDULED_MAINTENANCE: Planned maintenance of the whole fleet next month');
  const approved = await submit('SP-010', 6, 'Routine', 'PERIODIC_INSPECTION: Replacing worn units found in the weekly inspection');
  await decideRequest(db, ledger, management, approved, { decision: 'approve', qty: 6, note: 'Within the unit allowance' });
  const rejected = await submit('SP-012', 4, 'Routine', 'OPERATIONAL_NEED: Spare stock for the site');
  await decideRequest(db, ledger, management, rejected, { decision: 'reject', note: 'Spare stock is held at the Distribution Center, not at the site' });
}
