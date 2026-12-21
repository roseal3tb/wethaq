/**
 * Typed projection of Phase 01-03 objects (P1-11, P2-05, P3-10; Database Design V1.2 §5.2-5.3, FDP-03, FDP-05). Called by
 * applyWriteSet for every WethaqSupply key it applies to ledger_state, in the same PostgreSQL transaction and only
 * when the change is newer than the stored row, so the typed tables follow the same (block, txIndex) order.
 * Typed rows are a function of the ledger_state row alone (plus off-chain text for display), so verifyTypedProjection
 * can check them against ledger_state after a rebuild (Implementation Plan G1 item 4).
 */
import type { Queryable } from '../db.js';

type Json = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' ? v : 0);

/** The types this module projects; every other GP2 type stays in ledger_state only. */
export const TYPED = new Set(['policy', 'quota', 'stock', 'wait', 'pn', 'ser', 'req', 'shp', 'po', 'pol', 'rcv', 'dsc']);

export async function applyTyped(q: Queryable, type: string, attrs: string[], value: Json | null, block: number, txIndex: number): Promise<void> {
  const pos = [block, txIndex];
  switch (type) {
    case 'policy': {
      const [unit, part] = attrs;
      if (!value) { await q.query('DELETE FROM policies WHERE unit_location_id = $1 AND part_id = $2', [unit, part]); return; }
      await q.query(`INSERT INTO policies (unit_location_id, part_id, authorized, monthly_quota, valid_from, valid_to, set_by, ledger_block, ledger_tx_index)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (unit_location_id, part_id) DO UPDATE SET authorized = EXCLUDED.authorized, monthly_quota = EXCLUDED.monthly_quota, valid_from = EXCLUDED.valid_from,
          valid_to = EXCLUDED.valid_to, set_by = EXCLUDED.set_by, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [unit, part, value.authorized, value.monthlyQuota, value.validFrom, value.validTo ?? null, value.setBy ?? null, ...pos]);
      return;
    }
    case 'quota': {
      const [unit, part, month] = attrs;
      await q.query(`INSERT INTO quota_usage (unit_location_id, part_id, month, approved_qty, released_qty, ledger_block, ledger_tx_index) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (unit_location_id, part_id, month) DO UPDATE SET approved_qty = EXCLUDED.approved_qty, released_qty = EXCLUDED.released_qty, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [unit, part, month, num(value?.approved), num(value?.released), ...pos]);
      return;
    }
    case 'stock': {
      const [part, loc] = attrs;
      const v = value ?? {};
      const opening = v.opening as { qty: number; txId: string } | undefined;
      await q.query(`INSERT INTO gp2_stock (part_id, location_id, on_hand, reserved, quarantined, shortfall, on_order, opening_qty, opening_tx_id, ledger_block, ledger_tx_index)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (part_id, location_id) DO UPDATE SET on_hand = EXCLUDED.on_hand, reserved = EXCLUDED.reserved, quarantined = EXCLUDED.quarantined, shortfall = EXCLUDED.shortfall,
          on_order = EXCLUDED.on_order, opening_qty = EXCLUDED.opening_qty, opening_tx_id = EXCLUDED.opening_tx_id, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [part, loc, num(v.onHand), num(v.reserved), num(v.quarantined), num(v.shortfall), num(v.onOrder), opening?.qty ?? null, opening?.txId ?? null, ...pos]);
      return;
    }
    case 'wait': {
      const [part, loc, seq, requestId] = attrs;
      if (!value) await q.query('DELETE FROM fifo_waits WHERE part_id = $1 AND location_id = $2 AND approval_seq = $3 AND request_id = $4', [part, loc, Number(seq), requestId]);
      else await q.query(`INSERT INTO fifo_waits (part_id, location_id, approval_seq, request_id, ledger_block, ledger_tx_index) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [part, loc, Number(seq), requestId, ...pos]);
      return;
    }
    case 'pn': {
      if (!value) return;
      await q.query(`INSERT INTO purchase_needs (need_id, part_id, location_id, qty, unordered_qty, on_order_qty, delivered_qty, closed_qty, close_reason, source, request_id,
          source_alert_id, forecast_hash, status, raised_by, decided_by, ledger_block, ledger_tx_index, triggered_by, source_operation_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
        ON CONFLICT (need_id) DO UPDATE SET qty = EXCLUDED.qty, unordered_qty = EXCLUDED.unordered_qty, on_order_qty = EXCLUDED.on_order_qty, delivered_qty = EXCLUDED.delivered_qty,
          closed_qty = EXCLUDED.closed_qty, close_reason = EXCLUDED.close_reason, status = EXCLUDED.status, decided_by = EXCLUDED.decided_by,
          ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [value.needId, value.partId, value.loc, value.qty, value.unordered, value.onOrder, value.delivered, value.closed, value.closeReason ?? null, value.source,
        value.requestId ?? null, value.alertId ?? null, value.forecastHash ?? null, value.status, value.raisedBy ?? null, value.decidedBy ?? null, ...pos,
        value.triggeredBy ?? null, value.sourceOperationId ?? null]);   // F-03 DBC-33; set once when the need is raised
      return;
    }
    case 'ser': {
      const [part, sid] = attrs;
      if (!value) return;
      await serialMovement(q, part, sid, value, block, txIndex);
      await q.query(`INSERT INTO serials (sid, part_id, custody_type, custody_ref, status, ledger_block, ledger_tx_index) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (sid) DO UPDATE SET custody_type = EXCLUDED.custody_type, custody_ref = EXCLUDED.custody_ref, status = EXCLUDED.status, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [sid, part, value.custodyType, value.custodyRef, value.status, ...pos]);
      return;
    }
    case 'req': {
      if (!value) return;
      await projectRequest(q, value, block, txIndex);
      return;
    }
    case 'shp': {
      if (!value) return;
      await q.query(`INSERT INTO gp2_shipments (shipment_id, direction, request_id, po_id, part_id, from_ref, to_ref, shipped_qty, accepted_qty, rejected_qty, short_declared_qty,
          awaiting_qty, status, carrier_id, serialized, serial_list_hash, delivery_confirmed_by_carrier, dispatched_by, dispatched_at, ledger_block, ledger_tx_index,
          carrier_accepted, carrier_actor, carrier_declines, transport_events)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
        ON CONFLICT (shipment_id) DO UPDATE SET accepted_qty = EXCLUDED.accepted_qty, rejected_qty = EXCLUDED.rejected_qty, short_declared_qty = EXCLUDED.short_declared_qty,
          awaiting_qty = EXCLUDED.awaiting_qty, status = EXCLUDED.status, carrier_id = EXCLUDED.carrier_id, delivery_confirmed_by_carrier = EXCLUDED.delivery_confirmed_by_carrier,
          carrier_accepted = EXCLUDED.carrier_accepted, carrier_actor = EXCLUDED.carrier_actor, carrier_declines = EXCLUDED.carrier_declines,
          transport_events = EXCLUDED.transport_events, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [value.shipmentId, value.direction, value.requestId ?? null, value.poId ?? null, value.partId, value.from, value.to, value.shipped, num(value.accepted), num(value.rejected),
        num(value.shortDeclared), num(value.awaiting), value.status, value.carrierId ?? null, value.serialized === true, value.serialListHash ?? null,
        value.deliveryConfirmedByCarrier === true, value.dispatchedBy, value.dispatchedAt, ...pos,
        value.carrierAccepted === true, value.carrierActor ?? null, ((value.carrierDeclines ?? []) as unknown[]).length, JSON.stringify(value.transport ?? [])]);
      // A write set is applied in key order, so ser~ (listed movements) comes before shp~ in the same transaction.
      await q.query("UPDATE serial_movements SET to_ref = $2 WHERE shipment_id = $1 AND event = 'Listed' AND to_ref IS NULL", [value.shipmentId, value.to]);
      return;
    }
    case 'po': {
      if (!value) return;
      const h = (value.history ?? {}) as Record<string, number>;
      await q.query(`INSERT INTO purchase_orders (po_id, supplier_id, part_id, location_id, ordered_qty, unshipped_qty, in_transit_qty, disputed_qty, accepted_qty, short_closed_qty,
          declined_qty, shipped_total, rejected_total, short_declared_total, found_total, replaced_total, closed_short_total, supplier_accepted, links, expected_date, status,
          issued_by, issued_at, ledger_block, ledger_tx_index)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
        ON CONFLICT (po_id) DO UPDATE SET unshipped_qty = EXCLUDED.unshipped_qty, in_transit_qty = EXCLUDED.in_transit_qty, disputed_qty = EXCLUDED.disputed_qty,
          accepted_qty = EXCLUDED.accepted_qty, short_closed_qty = EXCLUDED.short_closed_qty, declined_qty = EXCLUDED.declined_qty, shipped_total = EXCLUDED.shipped_total,
          rejected_total = EXCLUDED.rejected_total, short_declared_total = EXCLUDED.short_declared_total, found_total = EXCLUDED.found_total, replaced_total = EXCLUDED.replaced_total,
          closed_short_total = EXCLUDED.closed_short_total, supplier_accepted = EXCLUDED.supplier_accepted, expected_date = EXCLUDED.expected_date, status = EXCLUDED.status,
          ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [value.poId, value.supplierId, value.partId, value.loc, value.ordered, num(value.unshipped), num(value.inTransit), num(value.disputed), num(value.accepted),
        num(value.shortClosed), num(value.declined), num(h.shippedTotal), num(h.rejectedTotal), num(h.shortDeclaredTotal), num(h.foundTotal), num(h.replacedTotal),
        num(h.closedShortTotal), value.supplierAccepted === true, value.links ?? [], value.expectedDate, value.status, value.issuedBy, value.issuedAt, ...pos]);
      return;
    }
    case 'pol': {
      if (!value) return;
      await q.query(`INSERT INTO purchase_order_needs (po_id, need_id, qty, delivered_qty, returned_qty, ledger_block, ledger_tx_index) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (po_id, need_id) DO UPDATE SET qty = EXCLUDED.qty, delivered_qty = EXCLUDED.delivered_qty, returned_qty = EXCLUDED.returned_qty,
          ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [value.poId, value.needId, value.qty, num(value.delivered), num(value.returned), ...pos]);
      return;
    }
    case 'rcv': {
      if (!value) return;
      await q.query(`INSERT INTO receipts (shipment_id, receipt_no, accepted_qty, damaged_qty, shortage_qty, mismatch_qty, total_qty, final, discrepancy_ids, received_by, received_at,
          ledger_block, ledger_tx_index) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (shipment_id, receipt_no) DO NOTHING`,
      [value.shipmentId, value.receiptNo, num(value.accepted), num(value.damaged), num(value.shortage), num(value.mismatch), value.total, value.final === true,
        value.discrepancyIds ?? [], value.receivedBy, value.receivedAt, ...pos]);
      return;
    }
    case 'dsc': {
      if (!value) return;
      const res = (value.resolutions ?? []) as { resolution: string }[];
      await q.query(`INSERT INTO discrepancies (discrepancy_id, direction, type, qty, resolved_qty, shipment_id, po_id, request_id, part_id, location_id, expected_serials,
          presented_serials, status, last_resolution, raised_by, raised_at, ledger_block, ledger_tx_index)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        ON CONFLICT (discrepancy_id) DO UPDATE SET resolved_qty = EXCLUDED.resolved_qty, status = EXCLUDED.status, last_resolution = EXCLUDED.last_resolution,
          ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [value.discrepancyId, value.direction, value.type, value.qty, num(value.resolvedQty), value.shipmentId, value.poId ?? null, value.requestId ?? null, value.partId, value.loc,
        ((value.expectedSids ?? []) as unknown[]).length, ((value.presentedSids ?? []) as unknown[]).length, value.status, res.length ? res[res.length - 1].resolution : null,
        value.raisedBy, value.raisedAt, ...pos]);
      return;
    }
  }
}

/**
 * serial_movements (P2-05, P3-10): one row per serial and shipment event, derived from the serial's previous custody
 * (the serials row, still unchanged here) and its new one. Listed: into a shipment; Received / Rejected: from a
 * shipment into a location; Held: missing at receipt; Found / WrittenOff / Lost: a discrepancy resolution.
 */
async function serialMovement(q: Queryable, part: string, sid: string, v: Json, block: number, txIndex: number) {
  const before = (await q.query<{ custody_type: string; custody_ref: string; status: string }>('SELECT custody_type, custody_ref, status FROM serials WHERE sid = $1', [sid])).rows[0];
  const lastShipment = async () => (await q.query<{ shipment_id: string }>('SELECT shipment_id FROM serial_movements WHERE sid = $1 ORDER BY ledger_block DESC, ledger_tx_index DESC, movement_id DESC LIMIT 1', [sid])).rows[0]?.shipment_id;
  let event: string | null = null; let shipmentId: string | undefined; let from: string | null = null; let to: string | null = null;
  if (v.custodyType === 'shipment' && v.status === 'In Transit') {
    event = 'Listed'; shipmentId = v.custodyRef as string; from = before?.custody_ref ?? null;
    to = (await q.query<{ to_ref: string }>('SELECT to_ref FROM gp2_shipments WHERE shipment_id = $1', [shipmentId])).rows[0]?.to_ref ?? null;
  } else if (v.status === 'Held') { event = 'Held'; shipmentId = v.custodyRef as string; }
  else if (v.status === 'Lost') { event = 'Lost'; shipmentId = v.custodyRef as string; }
  else if (before?.custody_type === 'shipment' && v.custodyType === 'location') {
    shipmentId = before.custody_ref; to = v.custodyRef as string;
    event = before.status === 'Held' ? 'Found' : v.status === 'Rejected' ? 'Rejected' : 'Received';
  } else if (v.status === 'WrittenOff' && before?.status !== 'WrittenOff') { event = 'WrittenOff'; shipmentId = await lastShipment(); from = v.custodyRef as string; }
  if (!event || !shipmentId) return;
  await q.query(`INSERT INTO serial_movements (sid, part_id, shipment_id, from_ref, to_ref, event, ledger_block, ledger_tx_index) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (shipment_id, sid, event) DO NOTHING`, [sid, part, shipmentId, from, to, event, block, txIndex]);
}

async function projectRequest(q: Queryable, r: Json, block: number, txIndex: number) {
  const qty = (r.qty ?? {}) as Record<string, number>;
  const warn = r.repeatWarning as { required: boolean; acknowledged: boolean; reasonHash?: string } | undefined;
  const cr = r.cancelRequest as { qty: number; actorId: string; requestedAt: string } | undefined;
  // The reason text whose hash is on the ledger; NULL until restored if the database lost it (Missing Content).
  const reason = (await q.query<{ text: string }>(`SELECT text FROM gp2_content WHERE ref_type = 'req' AND ref_id = $1 AND field = 'reason' AND text_hash = $2 LIMIT 1`, [r.requestId, r.reasonHash])).rows[0]?.text ?? null;
  await q.query(`INSERT INTO supply_requests (request_id, ledger_kind, part_id, requested_qty, approved_qty, location_id, priority, reason, status, requested_by, requested_at,
      decided_by, decided_at, request_group_id, warehouse_id, reason_code, reason_hash, pending_action, pending_cancel_qty, cancel_requested_by, cancel_requested_at,
      unallocated_qty, reserved_qty, in_transit_qty, disputed_qty, received_qty, settled_qty, cancelled_qty,
      approved_at, approval_seq, approval_month, repeat_warning_required, repeat_warning_acknowledged, repeat_warning_reason_hash, reduction_reason_hash, decision_hash,
      ledger_block, ledger_tx_index)
    VALUES ($1, 'supply', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, $37)
    ON CONFLICT (request_id) DO UPDATE SET approved_qty = EXCLUDED.approved_qty, reason = COALESCE(EXCLUDED.reason, supply_requests.reason), status = EXCLUDED.status,
      decided_by = EXCLUDED.decided_by, decided_at = EXCLUDED.decided_at, pending_action = EXCLUDED.pending_action, pending_cancel_qty = EXCLUDED.pending_cancel_qty,
      cancel_requested_by = EXCLUDED.cancel_requested_by, cancel_requested_at = EXCLUDED.cancel_requested_at,
      unallocated_qty = EXCLUDED.unallocated_qty, reserved_qty = EXCLUDED.reserved_qty, in_transit_qty = EXCLUDED.in_transit_qty, disputed_qty = EXCLUDED.disputed_qty,
      received_qty = EXCLUDED.received_qty, settled_qty = EXCLUDED.settled_qty, cancelled_qty = EXCLUDED.cancelled_qty,
      approved_at = EXCLUDED.approved_at, approval_seq = EXCLUDED.approval_seq, approval_month = EXCLUDED.approval_month,
      repeat_warning_required = EXCLUDED.repeat_warning_required, repeat_warning_acknowledged = EXCLUDED.repeat_warning_acknowledged,
      repeat_warning_reason_hash = EXCLUDED.repeat_warning_reason_hash, reduction_reason_hash = EXCLUDED.reduction_reason_hash, decision_hash = EXCLUDED.decision_hash,
      ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index
    WHERE supply_requests.ledger_kind = 'supply'`,
  [r.requestId, r.partId, r.requestedQty, r.approvedQty ?? null, r.unitId, r.priority, reason, r.status, r.submittedBy, r.submittedAt,
    r.decidedBy ?? null, r.approvedAt ?? null, r.requestGroupId ?? null, r.warehouseId, r.reasonCode, r.reasonHash,
    r.pendingAction ?? null, cr?.qty ?? null, cr?.actorId ?? null, cr?.requestedAt ?? null,
    num(qty.unallocated), num(qty.reserved), num(qty.inTransit), num(qty.disputed), num(qty.received), num(qty.settled), num(qty.cancelled),
    r.approvedAt ?? null, r.approvalSeq ?? null, r.quotaMonth ?? null, warn?.required ?? null, warn?.acknowledged ?? null, warn?.reasonHash ?? null,
    r.reductionReasonHash ?? null, r.decisionHash ?? null, block, txIndex]);
}

export interface TypedDifference { type: string; key: string; detail: string }

/**
 * Compares every typed row with the ledger_state row it was projected from (and the reverse). Used after a rebuild
 * (cli/rebuild.ts) and by the tests: an empty list means the typed tables equal a replay of the write sets.
 */
export async function verifyTypedProjection(q: Queryable): Promise<TypedDifference[]> {
  const rows = (await q.query<{ type: string; key: string; detail: string }>(`
    WITH s AS (SELECT object_type, attributes, value FROM ledger_state WHERE deleted_at IS NULL)
    SELECT 'policy' AS type, array_to_string(s.attributes, '/') AS key, 'policy differs or is missing' AS detail FROM s
      LEFT JOIN policies p ON p.unit_location_id = s.attributes[1] AND p.part_id = s.attributes[2]
      WHERE s.object_type = 'policy' AND (p.part_id IS NULL OR p.monthly_quota <> (s.value->>'monthlyQuota')::int OR p.authorized <> (s.value->>'authorized')::boolean)
    UNION ALL SELECT 'quota', array_to_string(s.attributes, '/'), 'quota differs or is missing' FROM s
      LEFT JOIN quota_usage u ON u.unit_location_id = s.attributes[1] AND u.part_id = s.attributes[2] AND u.month = s.attributes[3]
      WHERE s.object_type = 'quota' AND (u.part_id IS NULL OR u.approved_qty <> (s.value->>'approved')::int OR u.released_qty <> (s.value->>'released')::int)
    UNION ALL SELECT 'stock', array_to_string(s.attributes, '/'), 'stock differs or is missing' FROM s
      LEFT JOIN gp2_stock g ON g.part_id = s.attributes[1] AND g.location_id = s.attributes[2]
      WHERE s.object_type = 'stock' AND (g.part_id IS NULL OR g.on_hand <> (s.value->>'onHand')::int OR g.reserved <> (s.value->>'reserved')::int OR g.shortfall <> (s.value->>'shortfall')::int
        OR g.quarantined <> COALESCE((s.value->>'quarantined')::int, 0) OR g.on_order <> COALESCE((s.value->>'onOrder')::int, 0))
    UNION ALL SELECT 'wait', array_to_string(s.attributes, '/'), 'wait row missing' FROM s
      LEFT JOIN fifo_waits w ON w.part_id = s.attributes[1] AND w.location_id = s.attributes[2] AND w.approval_seq = s.attributes[3]::bigint AND w.request_id = s.attributes[4]
      WHERE s.object_type = 'wait' AND w.request_id IS NULL
    UNION ALL SELECT 'wait', w.part_id || '/' || w.location_id || '/' || w.approval_seq || '/' || w.request_id, 'wait row without a ledger key' FROM fifo_waits w
      WHERE NOT EXISTS (SELECT 1 FROM s WHERE s.object_type = 'wait' AND s.attributes[4] = w.request_id AND s.attributes[3]::bigint = w.approval_seq)
    UNION ALL SELECT 'pn', s.attributes[1], 'need differs or is missing' FROM s
      LEFT JOIN purchase_needs n ON n.need_id = s.attributes[1]
      WHERE s.object_type = 'pn' AND (n.need_id IS NULL OR n.unordered_qty <> (s.value->>'unordered')::int OR n.status <> s.value->>'status'
        OR n.qty <> (s.value->>'qty')::int OR n.on_order_qty <> (s.value->>'onOrder')::int OR n.delivered_qty <> (s.value->>'delivered')::int
        OR n.closed_qty <> (s.value->>'closed')::int OR n.part_id <> s.value->>'partId' OR n.location_id <> s.value->>'loc'
        -- F-03: who raised and decided the need, and the DBC-33 attribution, as on the ledger
        OR n.raised_by IS DISTINCT FROM s.value->>'raisedBy' OR n.decided_by IS DISTINCT FROM s.value->>'decidedBy'
        OR n.triggered_by IS DISTINCT FROM s.value->>'triggeredBy' OR n.source_operation_id IS DISTINCT FROM s.value->>'sourceOperationId')
    UNION ALL SELECT 'req', s.attributes[1], 'request differs or is missing' FROM s
      LEFT JOIN supply_requests r ON r.request_id = s.attributes[1] AND r.ledger_kind = 'supply'
      WHERE s.object_type = 'req' AND (r.request_id IS NULL OR r.status <> s.value->>'status'
        OR r.reserved_qty <> COALESCE((s.value->'qty'->>'reserved')::int, 0) OR r.unallocated_qty <> COALESCE((s.value->'qty'->>'unallocated')::int, 0)
        OR r.cancelled_qty <> COALESCE((s.value->'qty'->>'cancelled')::int, 0) OR r.in_transit_qty <> COALESCE((s.value->'qty'->>'inTransit')::int, 0)
        OR r.pending_action IS DISTINCT FROM s.value->>'pendingAction'
        -- GF E-03: the fields fixed at creation or decision are covered too (NFR-02: every field with a value on the ledger)
        OR r.requested_qty <> (s.value->>'requestedQty')::int OR r.approved_qty IS DISTINCT FROM (s.value->>'approvedQty')::int
        OR r.part_id <> s.value->>'partId' OR r.location_id <> s.value->>'unitId' OR r.warehouse_id IS DISTINCT FROM s.value->>'warehouseId'
        OR r.reason_hash IS DISTINCT FROM s.value->>'reasonHash' OR r.approval_seq IS DISTINCT FROM (s.value->>'approvalSeq')::bigint
        OR r.received_qty <> COALESCE((s.value->'qty'->>'received')::int, 0) OR r.disputed_qty <> COALESCE((s.value->'qty'->>'disputed')::int, 0)
        OR r.settled_qty <> COALESCE((s.value->'qty'->>'settled')::int, 0))
    UNION ALL SELECT 'shp', s.attributes[1], 'shipment differs or is missing' FROM s
      LEFT JOIN gp2_shipments h ON h.shipment_id = s.attributes[1]
      WHERE s.object_type = 'shp' AND (h.shipment_id IS NULL OR h.shipped_qty <> (s.value->>'shipped')::int OR h.awaiting_qty <> (s.value->>'awaiting')::int
        OR h.accepted_qty <> (s.value->>'accepted')::int OR h.status <> s.value->>'status' OR h.carrier_id IS DISTINCT FROM s.value->>'carrierId'
        OR h.carrier_accepted <> COALESCE((s.value->>'carrierAccepted')::boolean, false) OR h.transport_events <> COALESCE(s.value->'transport', '[]'::jsonb)
        OR h.part_id <> s.value->>'partId' OR h.direction <> s.value->>'direction' OR h.from_ref IS DISTINCT FROM s.value->>'from' OR h.to_ref IS DISTINCT FROM s.value->>'to'
        OR h.request_id IS DISTINCT FROM s.value->>'requestId' OR h.po_id IS DISTINCT FROM s.value->>'poId' OR h.rejected_qty <> COALESCE((s.value->>'rejected')::int, 0))
    UNION ALL SELECT 'ser', s.attributes[2], 'serial custody differs or is missing' FROM s
      LEFT JOIN serials x ON x.sid = s.attributes[2]
      WHERE s.object_type = 'ser' AND (x.sid IS NULL OR x.custody_ref <> s.value->>'custodyRef' OR x.status <> s.value->>'status')
    UNION ALL SELECT 'po', s.attributes[1], 'purchase order differs or is missing' FROM s
      LEFT JOIN purchase_orders o ON o.po_id = s.attributes[1]
      WHERE s.object_type = 'po' AND (o.po_id IS NULL OR o.status <> s.value->>'status' OR o.unshipped_qty <> (s.value->>'unshipped')::int
        OR o.in_transit_qty <> (s.value->>'inTransit')::int OR o.disputed_qty <> (s.value->>'disputed')::int OR o.accepted_qty <> (s.value->>'accepted')::int
        OR o.short_closed_qty <> (s.value->>'shortClosed')::int OR o.declined_qty <> (s.value->>'declined')::int
        OR o.replaced_total <> (s.value->'history'->>'replacedTotal')::int OR o.shipped_total <> (s.value->'history'->>'shippedTotal')::int
        OR o.ordered_qty <> (s.value->>'ordered')::int OR o.supplier_id <> s.value->>'supplierId' OR o.part_id <> s.value->>'partId' OR o.location_id <> s.value->>'loc')
    UNION ALL SELECT 'pol', array_to_string(s.attributes, '/'), 'order link differs or is missing' FROM s
      LEFT JOIN purchase_order_needs l ON l.po_id = s.attributes[1] AND l.need_id = s.attributes[2]
      WHERE s.object_type = 'pol' AND (l.po_id IS NULL OR l.delivered_qty <> (s.value->>'delivered')::int OR l.returned_qty <> (s.value->>'returned')::int)
    UNION ALL SELECT 'rcv', array_to_string(s.attributes, '/'), 'receipt differs or is missing' FROM s
      LEFT JOIN receipts r ON r.shipment_id = s.attributes[1] AND r.receipt_no = s.attributes[2]::int
      WHERE s.object_type = 'rcv' AND (r.shipment_id IS NULL OR r.total_qty <> (s.value->>'total')::int OR r.accepted_qty <> (s.value->>'accepted')::int)
    UNION ALL SELECT 'dsc', s.attributes[1], 'discrepancy differs or is missing' FROM s
      LEFT JOIN discrepancies d ON d.discrepancy_id = s.attributes[1]
      WHERE s.object_type = 'dsc' AND (d.discrepancy_id IS NULL OR d.resolved_qty <> (s.value->>'resolvedQty')::int OR d.status <> s.value->>'status')
    ORDER BY 1, 2`)).rows;
  return rows;
}
