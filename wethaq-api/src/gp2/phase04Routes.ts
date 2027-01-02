/**
 * Phase 04 routes: Delivery & Receipt (P4-05..P4-07; API Design V1.1 §3.1 Unit, §3.2 Warehouse/Management and §3.4
 * Delivery Portal, as changed by FDP-06..08 and §2.12 of the Chaincode Design).
 *
 * Operations portal
 *   Warehouse:  GET /ops/carriers; POST /ops/shipments/{id}/carrier (CC-19) 200; POST /ops/shipments/{id}/carrier-release (CC-29) 200
 *   Management: POST /ops/requests/{id}/settlements (CC-25) 200. Outbound resolutions (CC-24 Found, Reissue, Settle)
 *               use POST /ops/discrepancies/{id}/resolution (phase03Routes.ts).
 * Unit portal (own unit only: another unit's shipment is 404)
 *   GET /unit/shipments[/{id}]; POST /unit/shipments/{id}/receipts (CC-23, Receiver) 201; GET /unit/discrepancies
 * Delivery portal (own carrier only; never serial numbers, request reasons or receipt notes, Baseline §5.2)
 *   GET /delivery/assignments[/{id}]; POST /delivery/assignments/{id}/response (CC-20) 200;
 *   POST /delivery/assignments/{id}/transport (CC-21) 200
 *
 * The API checks input, role and scope only; every business rule is the chaincode's and is recorded (API Design §2.6).
 */
import { protectText } from './textCommitment.js';
import type { Response, Router } from 'express';
import type { Queryable } from '../db.js';
import { runOperation, type Portal } from './operations.js';
import { ID, content, qty, setting, text, type Phase01Context, type Req } from './phase01Routes.js';
import { discrepancyRows, iso, receiptArgs, shipmentSerials, type ReceiptShipment } from './phase03Routes.js';

const EVENTS = ['PickedUp', 'InTransit', 'Delivered', 'Issue'];

interface OutboundRow {
  shipment_id: string; request_id: string; part_id: string; name: string; serialized: boolean; from_ref: string; to_ref: string; to_name: string | null;
  shipped_qty: number; accepted_qty: number; rejected_qty: number; short_declared_qty: number; awaiting_qty: number; status: string; carrier_id: string | null;
  carrier_name: string | null; carrier_accepted: boolean; carrier_declines: number; delivery_confirmed_by_carrier: boolean;
  transport_events: { event: string; by: string; at: string; noteHash?: string; effect: boolean }[]; dispatched_at: string; ledger_block: string; ledger_tx_index: number;
}
const OUTBOUND = `SELECT s.*, p.name, p.serialized, l.name AS to_name, k.name AS carrier_name FROM gp2_shipments s JOIN parts p ON p.part_id = s.part_id
  LEFT JOIN locations l ON l.location_id = s.to_ref LEFT JOIN carriers k ON k.carrier_id = s.carrier_id WHERE s.direction = 'outbound'`;

/** What the unit and the operations portal see of an outbound shipment. */
function outboundDto(s: OutboundRow) {
  return {
    shipmentId: s.shipment_id, requestId: s.request_id, partId: s.part_id, partName: s.name, serialized: s.serialized, from: s.from_ref, to: s.to_ref, toName: s.to_name,
    shipped: s.shipped_qty, accepted: s.accepted_qty, rejected: s.rejected_qty, shortDeclared: s.short_declared_qty, awaiting: s.awaiting_qty, status: s.status,
    carrierId: s.carrier_id, carrierName: s.carrier_name, carrierAccepted: s.carrier_accepted, deliveryConfirmedByCarrier: s.delivery_confirmed_by_carrier,
    transport: (s.transport_events ?? []).map(t => ({ event: t.event, at: t.at, effect: t.effect, note: !!t.noteHash })),
    dispatchedAt: iso(s.dispatched_at), ledger: { block: Number(s.ledger_block), txIndex: s.ledger_tx_index }
  };
}

/** What a carrier sees (D-01, D-02): where, how many, the state, its own events. No request, serials or reasons. */
function carrierDto(s: OutboundRow) {
  return {
    shipmentId: s.shipment_id, partId: s.part_id, partName: s.name, from: s.from_ref, to: s.to_ref, toName: s.to_name, qty: s.shipped_qty, status: s.status,
    accepted: s.carrier_accepted, deliveryConfirmed: s.delivery_confirmed_by_carrier, received: ['Partially Received', 'Received'].includes(s.status),
    events: (s.transport_events ?? []).map(t => ({ event: t.event, at: t.at, effect: t.effect })), dispatchedAt: iso(s.dispatched_at),
    // the next step the carrier may take; the chaincode decides at submit
    next: !s.carrier_accepted ? 'Respond' : ({ Assigned: 'PickedUp', 'Picked Up': 'InTransit', 'In Transit': 'Delivered' } as Record<string, string>)[s.status] ?? null
  };
}

async function receiptsOf(q: Queryable, shipmentId: string) {
  const rows = (await q.query<{ receipt_no: number; accepted_qty: number; damaged_qty: number; shortage_qty: number; mismatch_qty: number; final: boolean; discrepancy_ids: string[]; name: string | null; received_at: string }>(
    `SELECT r.receipt_no, r.accepted_qty, r.damaged_qty, r.shortage_qty, r.mismatch_qty, r.final, r.discrepancy_ids, u.name, r.received_at FROM receipts r LEFT JOIN users u ON u.user_id = r.received_by
      WHERE r.shipment_id = $1 ORDER BY r.receipt_no`, [shipmentId])).rows;
  return rows.map(r => ({ receiptNo: r.receipt_no, accepted: r.accepted_qty, damaged: r.damaged_qty, shortage: r.shortage_qty, mismatch: r.mismatch_qty, final: r.final,
    discrepancyIds: r.discrepancy_ids, receivedBy: r.name, receivedAt: iso(r.received_at) }));
}

export function phase04Routes(router: Router, c: Phase01Context) {
  const { db, wrap, roles, fail } = c;
  const identity = (name: string) => { if (!c.identities.has(name)) fail(503, 'LEDGER_UNAVAILABLE', `The ledger identity ${name} is not configured`); return name; };
  const http = (req: Req, route: string) => ({ method: req.method, route: `/api/v1${route}`, params: Object.fromEntries(Object.entries(req.params).map(([k, v]) => [k, String(v)])), body: req.body ?? {} });
  const op = async (req: Req, res: Response, portal: Portal, r: Parameters<typeof runOperation>[1]) => c.sendOperation(req, res, portal, await runOperation(c.deps(), r));
  const minReason = async () => Number(await setting(db, 'min_reason_chars', 15));
  const body = (req: Req) => (req.body ?? {}) as Record<string, unknown>;
  const unitOf = (req: Req) => req.gp2!.scope.unit ?? fail(403, 'FORBIDDEN', 'This account has no unit');
  const carrierOf = (req: Req) => (req.gp2!.scope as { carrier?: string }).carrier ?? fail(403, 'FORBIDDEN', 'This account has no carrier');
  const loadOutbound = async (id: string) => (await db.query<OutboundRow>(`${OUTBOUND} AND s.shipment_id = $1`, [id])).rows[0];
  const carrierIdentity = async (carrierId: string) => {
    const k = (await db.query<{ fabric_identity: string | null }>('SELECT fabric_identity FROM carriers WHERE carrier_id = $1', [carrierId])).rows[0];
    return identity(k?.fabric_identity ?? `wq-delivery-${carrierId}`);
  };

  // ---- Operations: carrier assignment (CC-19) and settlement (CC-25) ---------------------------------------------
  router.get('/delivery/profile', roles('Delivery'), wrap(async (req, res) => {
    const row = (await db.query<{ carrier_id: string; name: string; active: boolean }>(
      'SELECT carrier_id, name, active FROM carriers WHERE carrier_id = $1', [carrierOf(req)])).rows[0];
    if (!row) fail(404, 'NOT_FOUND', 'Not found');
    res.json({ carrierId: row!.carrier_id, name: row!.name, active: row!.active });
  }));

  router.get('/ops/carriers', roles('Warehouse', 'Management', 'Auditor'), wrap(async (_req, res) => {
    const rows = (await db.query<{ carrier_id: string; name: string; active: boolean; open_assignments: number; last_activity: string | null }>(
      `SELECT k.carrier_id, k.name, k.active,
        (SELECT count(*)::int FROM gp2_shipments sh WHERE sh.carrier_id = k.carrier_id AND sh.direction = 'outbound'
           AND sh.status IN ('Assigned', 'Picked Up', 'In Transit')) AS open_assignments,
        (SELECT max(op.resolved_at) FROM operations op WHERE op.state = 'committed' AND op.ref_type = 'shp'
          AND ((op.kind IN ('DispatchShipment', 'AssignCarrier') AND op.ledger_args->>'carrierId' = k.carrier_id)
            OR (op.kind IN ('RespondToAssignment', 'RecordTransport') AND op.fabric_identity = k.fabric_identity)))
        AS last_activity FROM carriers k ORDER BY k.carrier_id`)).rows;
    res.json({ items: rows.map(k => ({ carrierId: k.carrier_id, name: k.name, active: k.active, openAssignments: k.open_assignments, lastActivity: iso(k.last_activity) })) });
  }));

  router.post('/ops/shipments/:id/carrier', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (typeof b.carrierId !== 'string' || !ID.test(b.carrierId)) fail(400, 'VALIDATION_FAILED', 'carrierId is required', { field: 'carrierId' });
    const k = (await db.query<{ active: boolean }>('SELECT active FROM carriers WHERE carrier_id = $1', [b.carrierId])).rows[0];
    if (!k || !k.active) fail(400, 'VALIDATION_FAILED', 'Unknown or inactive carrier', { field: 'carrierId' });
    const s = await loadOutbound(String(req.params.id));
    if (!s) fail(404, 'NOT_FOUND', 'Not found');
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'AssignCarrier', refType: 'shp', refId: s!.shipment_id, identity: identity('wq-warehouse'),
      http: http(req, '/ops/shipments/:id/carrier'), ledgerArgs: { shipmentId: s!.shipment_id, carrierId: b.carrierId }
    });
  }));

  /** Body: carrierId (the one that was read: another one is refused), reason. */
  router.post('/ops/shipments/:id/carrier-release', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (typeof b.carrierId !== 'string' || !ID.test(b.carrierId)) fail(400, 'VALIDATION_FAILED', 'carrierId is required', { field: 'carrierId' });
    const reason = text(b, 'reason', { min: await minReason() }, fail)!;
    const s = await loadOutbound(String(req.params.id));
    if (!s) fail(404, 'NOT_FOUND', 'Not found');
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'ReleaseCarrier', refType: 'shp', refId: s!.shipment_id, identity: identity('wq-warehouse'),
      http: http(req, '/ops/shipments/:id/carrier-release'), ledgerArgs: { shipmentId: s!.shipment_id, carrierId: b.carrierId, reasonHash: reasonCommitment!.hash },
      tx1: content('shp', s!.shipment_id, req.gp2!.id, [{ field: 'carrier_release', text: reason, commitment: reasonCommitment }])
    });
  }));

  router.post('/ops/requests/:id/settlements', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    const quantity = qty(b.qty, 'qty', fail);
    const reason = text(b, 'reason', { min: await minReason() }, fail)!;
    const r = (await db.query<{ request_id: string; part_id: string }>("SELECT request_id, part_id FROM supply_requests WHERE request_id = $1 AND ledger_kind = 'supply'", [String(req.params.id)])).rows[0];
    if (!r) fail(404, 'NOT_FOUND', 'Not found');
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'SettleQuantity', lane: r!.part_id, refType: 'req', refId: r!.request_id, identity: identity('wq-management'),
      http: http(req, '/ops/requests/:id/settlements'), ledgerArgs: { requestId: r!.request_id, qty: quantity, reasonHash: reasonCommitment!.hash },
      tx1: content('req', r!.request_id, req.gp2!.id, [{ field: 'settlement_reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  // ---- Unit portal: receipt (CC-23) ------------------------------------------------------------------------------
  router.get('/unit/shipments', roles('Receiver', 'Requester'), wrap(async (req, res) => {
    const open = req.query.open === 'true';
    const rows = (await db.query<OutboundRow>(`${OUTBOUND} AND s.to_ref = $1 ${open ? 'AND s.awaiting_qty > 0' : ''} ORDER BY (s.awaiting_qty = 0), s.dispatched_at DESC LIMIT 500`, [unitOf(req)])).rows;
    res.json({ items: rows.map(outboundDto), truncated: rows.length === 500 });
  }));

  const ownShipment = async (req: Req) => {
    const s = await loadOutbound(String(req.params.id));
    if (!s || s.to_ref !== unitOf(req)) fail(404, 'NOT_FOUND', 'Not found');                 // another unit's shipment is "not found"
    return s!;
  };

  router.get('/unit/shipments/:id', roles('Receiver', 'Requester'), wrap(async (req, res) => {
    const s = await ownShipment(req);
    const receipts = await receiptsOf(db, s.shipment_id);
    res.json({ ...outboundDto(s), serials: await shipmentSerials(db, s.shipment_id), receipts, nextReceiptNo: (receipts.at(-1)?.receiptNo ?? 0) + 1,
      // §2.12: a unit may receive once the carrier is on the way (In Transit, the shortcut), Delivered or Partially Received
      receivable: ['In Transit', 'Delivered', 'Partially Received'].includes(s.status) });
  }));

  router.post('/unit/shipments/:id/receipts', roles('Receiver'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const s = await ownShipment(req);
    const r = await receiptArgs(c, body(req), { shipment_id: s.shipment_id, part_id: s.part_id, serialized: s.serialized, awaiting_qty: s.awaiting_qty } satisfies ReceiptShipment);
    await op(req, res, 'unit', {
      userId: req.gp2!.id, portal: 'unit', idempotencyKey: key, kind: 'ConfirmReceipt', lane: s.part_id, refType: 'shp', refId: s.shipment_id, identity: identity(`wq-receiver-${s.to_ref}`), createdStatus: 201,
      http: http(req, '/unit/shipments/:id/receipts'), ledgerArgs: r.ledgerArgs, tx1: r.tx1(req.gp2!.id)
    });
  }));

  router.get('/unit/discrepancies', roles('Receiver', 'Requester'), wrap(async (req, res) => {
    const items = (await discrepancyRows(db, "AND d.direction = 'outbound' AND d.location_id = $1", [unitOf(req)])).map(({ supplierId: _s, poId: _p, ...x }) => x);
    res.json({ items, truncated: items.length === 500 });
  }));

  // ---- Delivery portal (CC-20, CC-21) ----------------------------------------------------------------------------
  router.get('/delivery/assignments', roles('Delivery'), wrap(async (req, res) => {
    const rows = (await db.query<OutboundRow>(`${OUTBOUND} AND s.carrier_id = $1 ORDER BY (s.status IN ('Delivered', 'Partially Received', 'Received')), s.dispatched_at DESC LIMIT 500`, [carrierOf(req)])).rows;
    res.json({ items: rows.map(carrierDto), truncated: rows.length === 500 });
  }));

  const ownAssignment = async (req: Req) => {
    const s = await loadOutbound(String(req.params.id));
    if (!s || s.carrier_id !== carrierOf(req)) fail(404, 'NOT_FOUND', 'Not found');           // another carrier's shipment is "not found"
    return s!;
  };

  router.get('/delivery/assignments/:id', roles('Delivery'), wrap(async (req, res) => res.json(carrierDto(await ownAssignment(req)))));

  router.post('/delivery/assignments/:id/response', roles('Delivery'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (typeof b.accept !== 'boolean') fail(400, 'VALIDATION_FAILED', 'accept must be true or false', { field: 'accept' });
    const reason = text(b, 'reason', { min: await minReason(), optional: b.accept === true }, fail);
    const s = await ownAssignment(req);
    const reasonCommitment = protectText(reason);
    await op(req, res, 'delivery', {
      userId: req.gp2!.id, portal: 'delivery', idempotencyKey: key, kind: 'RespondToAssignment', refType: 'shp', refId: s.shipment_id, identity: await carrierIdentity(s.carrier_id!),
      http: http(req, '/delivery/assignments/:id/response'),
      ledgerArgs: { shipmentId: s.shipment_id, accept: b.accept, ...(!b.accept && reason ? { reasonHash: reasonCommitment!.hash } : {}) },
      tx1: content('shp', s.shipment_id, req.gp2!.id, [{ field: 'carrier_decline', text: b.accept ? undefined : reason, commitment: reasonCommitment }])
    });
  }));

  router.post('/delivery/assignments/:id/transport', roles('Delivery'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (!EVENTS.includes(String(b.event))) fail(400, 'VALIDATION_FAILED', `event must be one of ${EVENTS.join(', ')}`, { field: 'event' });
    const note = text(b, 'note', { min: await minReason(), optional: b.event !== 'Issue' }, fail);
    const s = await ownAssignment(req);
    const noteCommitment = protectText(note);
    await op(req, res, 'delivery', {
      userId: req.gp2!.id, portal: 'delivery', idempotencyKey: key, kind: 'RecordTransport', refType: 'shp', refId: s.shipment_id, identity: await carrierIdentity(s.carrier_id!),
      http: http(req, '/delivery/assignments/:id/transport'),
      ledgerArgs: { shipmentId: s.shipment_id, event: b.event, ...(note ? { noteHash: noteCommitment!.hash } : {}) },
      tx1: content('shp', s.shipment_id, req.gp2!.id, [{ field: 'transport_note', text: note, commitment: noteCommitment }])
    });
  }));
}
