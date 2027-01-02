/**
 * Phase 02 routes: Inventory & Fulfilment (P2-04, P2-08; API Design V1.1 §3.3 Warehouse).
 *
 *   GET  /ops/inventory                    inventory_position (OnHand, Reserved, Available, Quarantined, InTransit, OnOrder, Shortfall, IP)
 *   GET  /ops/fulfilment-queue             reserved and waiting requests in FIFO order, with what can be dispatched now
 *   POST /ops/shipments                    CC-11 DispatchShipment (partial dispatches; serial numbers for serialized parts)   201
 *   POST /ops/allocations/continue         CC-12 ContinueAllocation                                                          200
 *   GET  /ops/shipments, /ops/shipments/{id}   (not Procurement: Baseline 5.2, inbound only) GP2 outbound shipments, and GP1 shipments as Legacy (read-only, P2-08)
 *
 * The gateway also sends ContinueAllocation itself after an AllocationPending (P2-03): see enqueueContinueAllocation.
 */
import type { Router } from 'express';
import type { Queryable } from '../db.js';
import { sha256 } from '../../../chaincode/shipment/src/supply/canonical.js';
import { dispatchableQty, sidListHash } from '../../../chaincode/shipment/src/supply/phase02.js';
import { newOperationId, ledgerPayloadHash, notice, runOperation } from './operations.js';
import { seqId } from './ids.js';
import { textCommitmentHash } from './textCommitment.js';
import type { CarrierRelease } from '../../../chaincode/shipment/src/supply/model.js';
import { ID, REQUEST_SELECT, loadRequest, qty, requestDto, requestScope, serialId, type Phase01Context, type Req, type RequestRow } from './phase01Routes.js';

/** The carriers that accepted and never collected (CC-29). A reason is shown only while its hash is the one on the ledger. */
async function carrierReleases(q: Queryable, shipmentId: string, releases: CarrierRelease[]) {
  if (releases.length === 0) return [];
  const texts = new Map((await q.query<{ text: string; commitment_nonce: string | null }>("SELECT text, commitment_nonce FROM gp2_content WHERE ref_type = 'shp' AND ref_id = $1 AND field = 'carrier_release'", [shipmentId])).rows.map(x => [textCommitmentHash(x.text, x.commitment_nonce), x.text]));
  const users = new Map((await q.query<{ user_id: string; name: string }>('SELECT user_id, name FROM users WHERE user_id = ANY($1)', [releases.map(r => r.by)])).rows.map(u => [u.user_id, u.name]));
  return releases.map(r => ({ carrierId: r.carrierId, reason: texts.get(r.reasonHash) ?? null, by: users.get(r.by) ?? r.by, at: r.at, notes: r.transport?.length ?? 0 }));
}

export function phase02Routes(router: Router, c: Phase01Context) {
  const { db, wrap, roles, fail } = c;
  const identity = (name: string) => { if (!c.identities.has(name)) fail(503, 'LEDGER_UNAVAILABLE', `The ledger identity ${name} is not configured`); return name; };
  const http = (req: Req, route: string) => ({ method: req.method, route: `/api/v1${route}`, params: Object.fromEntries(Object.entries(req.params).map(([k, v]) => [k, String(v)])), body: req.body ?? {} });
  const op = async (req: Req, res: Parameters<Parameters<Phase01Context['wrap']>[0]>[1], r: Parameters<typeof runOperation>[1]) =>
    c.sendOperation(req, res, 'ops', await runOperation(c.deps(), r));

  // The configured warehouse is the projected SetConfig value, not a hard-coded demo location.
  const warehouseId = async () => (await db.query<{ warehouse_id: string }>(
    `SELECT value->>'value' AS warehouse_id FROM ledger_state
      WHERE object_type = 'cfg' AND attributes = ARRAY['warehouse_id'] AND deleted_at IS NULL`)).rows[0]?.warehouse_id ?? null;
  router.get('/ops/profile', roles('Warehouse', 'Management', 'Procurement', 'Auditor', 'Admin'), wrap(async (req, res) => {
    const canReadInventory = req.gp2!.roles.some(r => ['Warehouse', 'Management', 'Procurement', 'Auditor'].includes(r));
    res.json({ name: 'Operations', ...(canReadInventory ? { warehouseId: await warehouseId() } : {}) });
  }));

  router.get('/ops/catalog', roles('Warehouse', 'Management', 'Procurement', 'Auditor'), wrap(async (_req, res) => {
    const warehouse = await warehouseId();
    const rows = (await db.query<{ part_id: string; name: string; serialized: boolean; criticality: string; demand_class: string; unit: string; on_hand: number | null; reserved: number | null }>(
      `SELECT p.part_id, p.name, p.serialized, p.criticality, p.demand_class, p.unit, v.on_hand, v.reserved
        FROM parts p LEFT JOIN inventory_position v ON v.part_id = p.part_id AND v.location_id = $1
        ORDER BY p.part_id`, [warehouse])).rows;
    res.json({ warehouseId: warehouse, items: rows.map(p => ({ partId: p.part_id, name: p.name, serialized: p.serialized,
      criticality: p.criticality, demandClass: p.demand_class, unit: p.unit, onHand: p.on_hand, reserved: p.reserved })), truncated: false });
  }));

  router.get('/ops/inventory', roles('Warehouse', 'Management', 'Procurement', 'Auditor'), wrap(async (_req, res) => {
    const rows = (await db.query<{ part_id: string; name: string; location_id: string; serialized: boolean; on_hand: number; reserved: number; available: number; quarantined: number;
      in_transit: number; on_order: number; shortfall: number; ip: number; waiting_requests: number; opening_qty: number | null }>(
      `SELECT v.part_id, p.name, v.location_id, p.serialized, v.on_hand, v.reserved, v.available, v.quarantined, v.in_transit, v.on_order, v.shortfall, v.ip, v.waiting_requests, v.opening_qty
         FROM inventory_position v JOIN parts p ON p.part_id = v.part_id ORDER BY v.part_id, v.location_id`)).rows;
    res.json({ items: rows.map(r => ({
      partId: r.part_id, name: r.name, locationId: r.location_id, serialized: r.serialized, onHand: r.on_hand, reserved: r.reserved, available: r.available,
      quarantined: r.quarantined, inTransit: r.in_transit, onOrder: r.on_order, shortfall: r.shortfall, ip: r.ip, waitingRequests: r.waiting_requests,
      // AllocationPending as the screen shows it: stock is free while requests wait (W-02 "Continue allocation")
      allocationPending: r.available > 0 && r.waiting_requests > 0,
      openingBalance: r.opening_qty === null ? null : { qty: r.opening_qty, synthetic: true }
    })) });
  }));

  router.get('/ops/fulfilment-queue', roles('Warehouse', 'Management'), wrap(async (_req, res) => {
    const rows = (await db.query<RequestRow & { serialized: boolean }>(
      `SELECT x.*, p.serialized FROM (${REQUEST_SELECT} AND (r.reserved_qty > 0 OR r.unallocated_qty > 0)) x JOIN parts p ON p.part_id = x.part_id ORDER BY x.part_id, x.approval_seq`)).rows;
    res.json({ items: rows.map(r => ({ ...requestDto(r), serialized: r.serialized, dispatchable: dispatchableQty({ reserved: r.reserved_qty, unallocated: r.unallocated_qty }, r.pending_cancel_qty ?? 0) })), truncated: false });
  }));

  router.post('/ops/shipments', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.requestId !== 'string' || !ID.test(b.requestId)) fail(400, 'VALIDATION_FAILED', 'requestId is required', { field: 'requestId' });
    const quantity = qty(b.qty, 'qty', fail);
    if (b.carrierId !== undefined && b.carrierId !== null && (typeof b.carrierId !== 'string' || !ID.test(b.carrierId))) fail(400, 'VALIDATION_FAILED', 'carrierId must be an identifier', { field: 'carrierId' });
    const r = await loadRequest(db, b.requestId as string, requestScope(req.gp2!));
    if (!r) fail(404, 'NOT_FOUND', 'Not found');
    if (b.carrierId && !(await db.query('SELECT 1 FROM carriers WHERE carrier_id = $1', [b.carrierId])).rows.length) fail(400, 'VALIDATION_FAILED', 'Unknown carrier', { field: 'carrierId' });
    const part = (await db.query<{ serialized: boolean }>('SELECT serialized FROM parts WHERE part_id = $1', [r!.part_id])).rows[0];
    // Serial numbers (FR-IN-04, BR-11): exactly one per unit for a serialized part, none otherwise; each must be known.
    let sids: string[] | undefined;
    if (part?.serialized) {
      const serials = b.serials;
      if (!Array.isArray(serials) || serials.length !== quantity || !serials.every(s => typeof s === 'string' && /^[A-Za-z0-9._/-]{1,64}$/.test(s))) {
        fail(422, 'SERIAL_COUNT_MISMATCH', `A serialized part needs exactly ${quantity} serial numbers`, { field: 'serials' });
      }
      if (new Set(serials as string[]).size !== quantity) fail(422, 'DUPLICATE_SERIAL', 'A serial number repeats', { field: 'serials' });
      if (!c.serialPepper) fail(503, 'SERIAL_PEPPER_MISSING', 'SERIAL_PEPPER is not configured on this server');
      sids = (serials as string[]).map(s => serialId(c.serialPepper!, r!.part_id, s));
      const known = (await db.query<{ sid: string }>('SELECT sid FROM serial_numbers WHERE sid = ANY($1)', [sids])).rows.map(x => x.sid);
      const unknown = (serials as string[]).filter((_, i) => !known.includes(sids![i]));
      if (unknown.length) fail(422, 'UNKNOWN_SERIAL', `Unknown serial numbers for ${r!.part_id}: ${unknown.join(', ')}`, { field: 'serials', serials: unknown });
    } else if (b.serials !== undefined) fail(400, 'VALIDATION_FAILED', 'This part is not serialized', { field: 'serials' });
    const shipmentId = await seqId(db, 'gp2_shipment_seq', 'SH');
    await op(req, res, {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'DispatchShipment', lane: r!.part_id, refType: 'shp', refId: shipmentId, identity: identity('wq-warehouse'), createdStatus: 201,
      http: http(req, '/ops/shipments'),
      ledgerArgs: { shipmentId, requestId: r!.request_id, qty: quantity, ...(sids ? { sids, serialListHash: sidListHash(sids) } : {}), ...(b.carrierId ? { carrierId: b.carrierId } : {}) },
      holds: [{ kind: 'stock', partId: r!.part_id, locationId: r!.warehouse_id, qty: quantity }]
    });
  }));

  router.post('/ops/allocations/continue', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    for (const f of ['partId', 'locationId']) if (typeof b[f] !== 'string' || !ID.test(b[f] as string)) fail(400, 'VALIDATION_FAILED', `${f} is required`, { field: f });
    await op(req, res, {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'ContinueAllocation', lane: String(b.partId), refType: 'stock', refId: `${b.partId}/${b.locationId}`, identity: identity('wq-warehouse'),
      http: http(req, '/ops/allocations/continue'), ledgerArgs: { partId: b.partId, locationId: b.locationId }
    });
  }));

  router.get('/ops/shipments', roles('Warehouse', 'Management', 'Auditor'), wrap(async (req, res) => {
    const gp2 = (await db.query<{ shipment_id: string; request_id: string; part_id: string; name: string; from_ref: string; to_ref: string; shipped_qty: number; awaiting_qty: number;
      accepted_qty: number; status: string; carrier_id: string | null; serialized: boolean; dispatched_at: string; dispatched_by_name: string | null }>(
      `SELECT s.shipment_id, s.request_id, s.part_id, p.name, s.from_ref, s.to_ref, s.shipped_qty, s.awaiting_qty, s.accepted_qty, s.status, s.carrier_id, s.serialized, s.dispatched_at, u.name AS dispatched_by_name
         FROM gp2_shipments s JOIN parts p ON p.part_id = s.part_id LEFT JOIN users u ON u.user_id = s.dispatched_by
        WHERE s.direction = 'outbound' ORDER BY s.dispatched_at DESC, s.shipment_id DESC LIMIT 500`)).rows;
    const items = gp2.map(s => ({ shipmentId: s.shipment_id, legacy: false, requestId: s.request_id, partId: s.part_id, partName: s.name, from: s.from_ref, to: s.to_ref,
      shipped: s.shipped_qty, awaiting: s.awaiting_qty, accepted: s.accepted_qty, status: s.status, carrierId: s.carrier_id, serialized: s.serialized,
      dispatchedAt: new Date(s.dispatched_at).toISOString(), dispatchedBy: s.dispatched_by_name }));
    // P2-08: GP1 shipments stay visible as Legacy, read-only; GP2 routes never write them.
    const legacy = req.query.legacy === 'false' ? [] : (await db.query<{ shipment_id: string; part_id: string; name: string; from_location: string; to_location: string; requested_qty: number; dispatched_qty: number | null; received_qty: number | null; status: string; requested_at: string }>(
      `SELECT s.shipment_id, s.part_id, p.name, s.from_location, s.to_location, s.requested_qty, s.dispatched_qty, s.received_qty, s.status, s.requested_at
         FROM shipments s JOIN parts p ON p.part_id = s.part_id ORDER BY s.requested_at DESC LIMIT 200`)).rows.map(s => ({
      shipmentId: s.shipment_id, legacy: true, requestId: null, partId: s.part_id, partName: s.name, from: s.from_location, to: s.to_location,
      shipped: s.dispatched_qty ?? s.requested_qty, awaiting: null, accepted: s.received_qty ?? 0, status: s.status, carrierId: null, serialized: false,
      dispatchedAt: new Date(s.requested_at).toISOString(), dispatchedBy: null }));
    res.json({ items: [...items, ...legacy], truncated: gp2.length === 500 || legacy.length === 200 });
  }));

  router.get('/ops/shipments/:id', roles('Warehouse', 'Management', 'Auditor'), wrap(async (req, res) => {
    const s = (await db.query<Record<string, unknown> & { shipment_id: string; request_id: string; dispatched_at: string }>('SELECT * FROM gp2_shipments WHERE shipment_id = $1', [req.params.id])).rows[0];
    if (!s) fail(404, 'NOT_FOUND', 'Not found');
    const serials = (await db.query<{ serial_no: string | null; sid: string; event: string; from_ref: string | null; to_ref: string | null }>(
      `SELECT n.serial_no, m.sid, m.event, m.from_ref, m.to_ref FROM serial_movements m LEFT JOIN serial_numbers n ON n.sid = m.sid WHERE m.shipment_id = $1 ORDER BY n.serial_no`, [s!.shipment_id])).rows;
    res.json({
      shipmentId: s!.shipment_id, direction: s!.direction, requestId: s!.request_id, partId: s!.part_id, from: s!.from_ref, to: s!.to_ref, shipped: s!.shipped_qty, awaiting: s!.awaiting_qty,
      accepted: s!.accepted_qty, rejected: s!.rejected_qty, shortDeclared: s!.short_declared_qty, status: s!.status, carrierId: s!.carrier_id, serialized: s!.serialized,
      carrierReleases: await carrierReleases(db, s!.shipment_id, (s!.carrier_releases ?? []) as CarrierRelease[]),
      carrierAccepted: s!.carrier_accepted, carrierDeclines: s!.carrier_declines, deliveryConfirmedByCarrier: s!.delivery_confirmed_by_carrier,
      transport: ((s!.transport_events ?? []) as { event: string; at: string; effect: boolean; noteHash?: string }[]).map(t => ({ event: t.event, at: t.at, effect: t.effect, note: !!t.noteHash })),
      serialListHash: s!.serial_list_hash, dispatchedAt: new Date(s!.dispatched_at).toISOString(), ledger: { block: Number(s!.ledger_block), txIndex: s!.ledger_tx_index },
      serials: serials.map(x => ({ serialNo: x.serial_no, event: x.event, from: x.from_ref, to: x.to_ref })),
      request: s!.request_id ? requestDto((await loadRequest(db, s!.request_id))!) : null
    });
  }));
}

/**
 * P2-03: when stock is free while requests wait (an AllocationPending after a capped allocation, a cancellation or an
 * approval behind older waiters), the gateway records a ContinueAllocation operation for the Resumer to send. Its key
 * is fixed by the stock row's ledger position, so each state of the stock gets at most one automatic operation, on
 * every process and after any restart (UNIQUE (user_id, idempotency_key)). An automatic operation that ended failed
 * or voided is queued again with the next retry suffix, up to AUTO_CONTINUE_RETRIES times for the same stock state.
 * Returns the operations it created.
 */
const AUTO_CONTINUE_RETRIES = 5;
export async function enqueueContinueAllocation(q: Queryable, identities: Map<string, unknown>): Promise<string[]> {
  if (!identities.has('wq-warehouse')) return [];
  const actor = (await q.query<{ user_id: string }>("SELECT min(ur.user_id) AS user_id FROM user_roles ur JOIN users u ON u.user_id = ur.user_id WHERE ur.role = 'Warehouse' AND u.active AND u.portal = 'ops'")).rows[0]?.user_id;
  if (!actor) return [];
  const due = (await q.query<{ part_id: string; location_id: string; ledger_block: string; ledger_tx_index: number }>(
    `SELECT part_id, location_id, ledger_block, ledger_tx_index FROM inventory_position WHERE available > 0 AND waiting_requests > 0`)).rows;
  const created: string[] = [];
  for (const d of due) {
    const base = `auto-continue:${d.part_id}:${d.location_id}:${d.ledger_block}.${d.ledger_tx_index}`;
    const ended = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM operations WHERE user_id = $1 AND (idempotency_key = $2 OR idempotency_key LIKE $3)
      AND state IN ('failed', 'voided')`, [actor, base, `${base}:retry-%`])).rows[0].n;
    if (ended > AUTO_CONTINUE_RETRIES) continue;                 // left for a person: W-02 "Continue allocation"
    const idempotencyKey = ended === 0 ? base : `${base}:retry-${ended}`;
    const operationId = newOperationId();
    const envelope = { partId: d.part_id, locationId: d.location_id, operationId, actorId: actor };
    const http = { method: 'POST', route: '/api/v1/ops/allocations/continue', params: {}, body: { partId: d.part_id, locationId: d.location_id } };
    const row = (await q.query<{ operation_id: string }>(`INSERT INTO operations (operation_id, user_id, idempotency_key, request_payload_hash, portal, kind, ref_type, ref_id,
        fabric_identity, ledger_args, ledger_payload_hash) VALUES ($1, $2, $3, $4, 'ops', 'ContinueAllocation', 'stock', $5, 'wq-warehouse', $6, $7)
      ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING operation_id`,
    [operationId, actor, idempotencyKey, sha256(JSON.stringify(http)), `${d.part_id}/${d.location_id}`, JSON.stringify(envelope), ledgerPayloadHash('ContinueAllocation', envelope)])).rows[0];
    if (row) { created.push(row.operation_id); await notice(q, { operation_id: row.operation_id, portal: 'ops', user_id: actor }, 'operation', { state: 'pending' }); }
  }
  return created;
}
