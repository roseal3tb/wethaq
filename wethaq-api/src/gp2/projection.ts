/**
 * Typed projection of Phase 01-03 objects (P1-11, P2-05, P3-10; Database Design V1.2 §5.2-5.3, FDP-03, FDP-05). Called by
 * applyWriteSet for every WethaqSupply key it applies to ledger_state, in the same PostgreSQL transaction and only
 * when the change is newer than the stored row, so the typed tables follow the same (block, txIndex) order.
 * Typed rows are a function of the ledger_state row alone (plus off-chain text for display), so verifyTypedProjection
 * can check them against ledger_state after a rebuild (Implementation Plan G1 item 4).
 */
import type { Queryable } from '../db.js';
import { logger } from '../logger.js';
import { audit } from '../services/audit.js';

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
          carrier_accepted, carrier_actor, carrier_declines, transport_events, carrier_releases)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)
        ON CONFLICT (shipment_id) DO UPDATE SET accepted_qty = EXCLUDED.accepted_qty, rejected_qty = EXCLUDED.rejected_qty, short_declared_qty = EXCLUDED.short_declared_qty,
          awaiting_qty = EXCLUDED.awaiting_qty, status = EXCLUDED.status, carrier_id = EXCLUDED.carrier_id, delivery_confirmed_by_carrier = EXCLUDED.delivery_confirmed_by_carrier,
          carrier_accepted = EXCLUDED.carrier_accepted, carrier_actor = EXCLUDED.carrier_actor, carrier_declines = EXCLUDED.carrier_declines,
          transport_events = EXCLUDED.transport_events, carrier_releases = EXCLUDED.carrier_releases, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [value.shipmentId, value.direction, value.requestId ?? null, value.poId ?? null, value.partId, value.from, value.to, value.shipped, num(value.accepted), num(value.rejected),
        num(value.shortDeclared), num(value.awaiting), value.status, value.carrierId ?? null, value.serialized === true, value.serialListHash ?? null,
        value.deliveryConfirmedByCarrier === true, value.dispatchedBy, value.dispatchedAt, ...pos,
        value.carrierAccepted === true, value.carrierActor ?? null, ((value.carrierDeclines ?? []) as unknown[]).length, JSON.stringify(value.transport ?? []), JSON.stringify(value.carrierReleases ?? [])]);
      // A write set is applied in key order, so ser~ (listed movements) comes before shp~ in the same transaction.
      await q.query("UPDATE serial_movements SET to_ref = $2 WHERE shipment_id = $1 AND event = 'Listed' AND to_ref IS NULL", [value.shipmentId, value.to]);
      return;
    }
    case 'po': {
      if (!value) return;
      const h = (value.history ?? {}) as Record<string, number>;
      await q.query(`INSERT INTO purchase_orders (po_id, supplier_id, part_id, location_id, ordered_qty, unshipped_qty, in_transit_qty, disputed_qty, accepted_qty, short_closed_qty,
          declined_qty, shipped_total, rejected_total, short_declared_total, found_total, replaced_total, closed_short_total, supplier_accepted, links, expected_date, status,
          issued_by, issued_at, ledger_block, ledger_tx_index, date_proposal, date_history, withdrawn_qty, withdrawals)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29)
        ON CONFLICT (po_id) DO UPDATE SET unshipped_qty = EXCLUDED.unshipped_qty, in_transit_qty = EXCLUDED.in_transit_qty, disputed_qty = EXCLUDED.disputed_qty,
          accepted_qty = EXCLUDED.accepted_qty, short_closed_qty = EXCLUDED.short_closed_qty, declined_qty = EXCLUDED.declined_qty, shipped_total = EXCLUDED.shipped_total,
          rejected_total = EXCLUDED.rejected_total, short_declared_total = EXCLUDED.short_declared_total, found_total = EXCLUDED.found_total, replaced_total = EXCLUDED.replaced_total,
          closed_short_total = EXCLUDED.closed_short_total, supplier_accepted = EXCLUDED.supplier_accepted, expected_date = EXCLUDED.expected_date, status = EXCLUDED.status,
          date_proposal = EXCLUDED.date_proposal, date_history = EXCLUDED.date_history, withdrawn_qty = EXCLUDED.withdrawn_qty,
          withdrawals = EXCLUDED.withdrawals, ledger_block = EXCLUDED.ledger_block, ledger_tx_index = EXCLUDED.ledger_tx_index`,
      [value.poId, value.supplierId, value.partId, value.loc, value.ordered, num(value.unshipped), num(value.inTransit), num(value.disputed), num(value.accepted),
        num(value.shortClosed), num(value.declined), num(h.shippedTotal), num(h.rejectedTotal), num(h.shortDeclaredTotal), num(h.foundTotal), num(h.replacedTotal),
        num(h.closedShortTotal), value.supplierAccepted === true, value.links ?? [], value.expectedDate, value.status, value.issuedBy, value.issuedAt, ...pos,
        value.dateProposal ? JSON.stringify(value.dateProposal) : null, JSON.stringify(value.dateHistory ?? []), num(value.withdrawn),
        JSON.stringify(value.withdrawals ?? [])]);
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
export interface SerialState { custodyType: string; custodyRef: string; status: string }
export interface Movement { event: string; shipmentId: string; from: string | null; to: string | null }

/** The movement one ser~ write means, or null. Used by the projector and by the content check, so the two cannot differ. */
export async function movementOf(before: SerialState | undefined, v: SerialState, find: { lastShipment(): Promise<string | undefined>; destination(shipmentId: string): Promise<string | null> }): Promise<Movement | null> {
  let event: string | null = null; let shipmentId: string | undefined; let from: string | null = null; let to: string | null = null;
  if (v.custodyType === 'shipment' && v.status === 'In Transit') {
    event = 'Listed'; shipmentId = v.custodyRef; from = before?.custodyRef ?? null;
    to = await find.destination(shipmentId);
  } else if (v.status === 'Held') { event = 'Held'; shipmentId = v.custodyRef; }
  else if (v.status === 'Lost') { event = 'Lost'; shipmentId = v.custodyRef; }
  else if (before?.custodyType === 'shipment' && v.custodyType === 'location') {
    shipmentId = before.custodyRef; to = v.custodyRef;
    event = before.status === 'Held' ? 'Found' : v.status === 'Rejected' ? 'Rejected' : 'Received';
  } else if (v.status === 'WrittenOff' && before?.status !== 'WrittenOff') { event = 'WrittenOff'; shipmentId = await find.lastShipment(); from = v.custodyRef; }
  return event && shipmentId ? { event, shipmentId, from, to } : null;
}

async function serialMovement(q: Queryable, part: string, sid: string, v: Json, block: number, txIndex: number) {
  const before = (await q.query<SerialState>('SELECT custody_type AS "custodyType", custody_ref AS "custodyRef", status FROM serials WHERE sid = $1', [sid])).rows[0];
  const m = await movementOf(before, v as unknown as SerialState, {
    lastShipment: async () => (await q.query<{ shipment_id: string }>('SELECT shipment_id FROM serial_movements WHERE sid = $1 ORDER BY ledger_block DESC, ledger_tx_index DESC, movement_id DESC LIMIT 1', [sid])).rows[0]?.shipment_id,
    destination: async id => (await q.query<{ to_ref: string }>('SELECT to_ref FROM gp2_shipments WHERE shipment_id = $1', [id])).rows[0]?.to_ref ?? null
  });
  if (!m) return;
  await q.query(`INSERT INTO serial_movements (sid, part_id, shipment_id, from_ref, to_ref, event, ledger_block, ledger_tx_index) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (shipment_id, sid, event) DO NOTHING`, [sid, part, m.shipmentId, m.from, m.to, m.event, block, txIndex]);
}

/**
 * WA-19: supply_requests has foreign keys to users and reason_codes, which are not on the ledger. An id this database
 * does not know gets an inactive placeholder (migration 021), so one block can never stop every later one.
 */
async function ensureKnown(q: Queryable, r: Json, block: number) {
  for (const id of new Set([r.submittedBy, r.decidedBy].filter((x): x is string => typeof x === 'string'))) {
    if (!(await q.query<{ made: boolean }>('SELECT wq_unknown_account($1) AS made', [id])).rows[0].made) continue;
    logger.warn('gp2_projector_unknown_account', { userId: id, requestId: r.requestId, block });
    await audit(q, { action: 'projector.unknown_account', outcome: 'ok', target: id, detail: { requestId: r.requestId, block, note: 'Named by the ledger, not known on this server; an inactive placeholder was made' } });
  }
  if ((await q.query<{ made: boolean }>('SELECT wq_unknown_reason_code($1) AS made', [r.reasonCode])).rows[0].made) {
    logger.warn('gp2_projector_unknown_reason_code', { reasonCode: r.reasonCode, requestId: r.requestId, block });
  }
}

async function projectRequest(q: Queryable, r: Json, block: number, txIndex: number) {
  await ensureKnown(q, r, block);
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

/**
 * What every typed column must hold, as an expression over the ledger value (s.value, s.attributes): the other half of
 * applyTyped. The consistency command and Verify are generated from this list, so a column that is projected is also
 * compared (WA-20). test/projection-tampering.test.ts fails when a table has a column that is neither here nor in
 * NOT_COMPARED, and changes every listed column once to see that it is found.
 */
interface TypedTable {
  type: string; table: string;
  /** Primary-key columns and the ledger key part each one comes from. */
  key: Record<string, string>;
  columns: Record<string, string>;
  /** Only these rows belong to WethaqSupply (alias x). */
  only?: string;
  /** Synthetic demonstration rows that are written straight into PostgreSQL and were never on a ledger (alias x). */
  demo?: string;
}
const t = (k: string) => `s.value->>'${k}'`;
const n = (k: string) => `COALESCE((s.value->>'${k}')::int, 0)`;
const nn = (k: string) => `(s.value->>'${k}')::int`;
const b = (k: string) => `COALESCE((s.value->>'${k}')::boolean, false)`;
const at = (k: string) => `(s.value->>'${k}')::timestamptz`;
const qty = (k: string) => `COALESCE((s.value->'qty'->>'${k}')::int, 0)`;
const list = (k: string) => `ARRAY(SELECT jsonb_array_elements_text(COALESCE(s.value->'${k}', '[]'::jsonb)))`;
const size = (k: string) => `jsonb_array_length(COALESCE(s.value->'${k}', '[]'::jsonb))`;
const attr = (i: number) => `s.attributes[${i}]`;
const SHA_OF = (column: string) => `encode(sha256(convert_to(${column}, 'UTF8')), 'hex')`;

export const TYPED_TABLES: TypedTable[] = [
  { type: 'policy', table: 'policies', key: { unit_location_id: attr(1), part_id: attr(2) }, demo: 'x.ledger_block = 0',
    columns: { authorized: b('authorized'), monthly_quota: nn('monthlyQuota'), valid_from: `(${t('validFrom')})::date`, valid_to: `(${t('validTo')})::date`, set_by: t('setBy') } },
  { type: 'quota', table: 'quota_usage', key: { unit_location_id: attr(1), part_id: attr(2), month: attr(3) }, columns: { approved_qty: n('approved'), released_qty: n('released') } },
  { type: 'stock', table: 'gp2_stock', key: { part_id: attr(1), location_id: attr(2) },
    columns: { on_hand: n('onHand'), reserved: n('reserved'), quarantined: n('quarantined'), shortfall: n('shortfall'), on_order: n('onOrder'),
      opening_qty: "(s.value->'opening'->>'qty')::int", opening_tx_id: "s.value->'opening'->>'txId'" } },
  { type: 'wait', table: 'fifo_waits', key: { part_id: attr(1), location_id: attr(2), approval_seq: `${attr(3)}::bigint`, request_id: attr(4) }, columns: {} },
  { type: 'pn', table: 'purchase_needs', key: { need_id: attr(1) },
    columns: { part_id: t('partId'), location_id: t('loc'), qty: nn('qty'), unordered_qty: nn('unordered'), on_order_qty: nn('onOrder'), delivered_qty: nn('delivered'), closed_qty: nn('closed'),
      close_reason: t('closeReason'), source: t('source'), request_id: t('requestId'), source_alert_id: t('alertId'), forecast_hash: t('forecastHash'), status: t('status'),
      raised_by: t('raisedBy'), decided_by: t('decidedBy'), triggered_by: t('triggeredBy'), source_operation_id: t('sourceOperationId') } },   // the last two: F-03, DBC-33
  { type: 'ser', table: 'serials', key: { part_id: attr(1), sid: attr(2) }, columns: { custody_type: t('custodyType'), custody_ref: t('custodyRef'), status: t('status') } },
  { type: 'req', table: 'supply_requests', key: { request_id: attr(1) }, only: "x.ledger_kind = 'supply'", demo: "x.ledger_block = 0 AND x.request_id LIKE 'RQ-HX-%'",
    columns: { part_id: t('partId'), location_id: t('unitId'), warehouse_id: t('warehouseId'), request_group_id: t('requestGroupId'), requested_qty: nn('requestedQty'), approved_qty: nn('approvedQty'),
      priority: t('priority'), reason_code: t('reasonCode'), reason_hash: t('reasonHash'), status: t('status'), requested_by: t('submittedBy'), requested_at: at('submittedAt'),
      decided_by: t('decidedBy'), decided_at: at('approvedAt'), approved_at: at('approvedAt'), approval_seq: `(${t('approvalSeq')})::bigint`, approval_month: t('quotaMonth'), decision_hash: t('decisionHash'),
      reduction_reason_hash: t('reductionReasonHash'), pending_action: t('pendingAction'), pending_cancel_qty: "(s.value->'cancelRequest'->>'qty')::int",
      cancel_requested_by: "s.value->'cancelRequest'->>'actorId'", cancel_requested_at: "(s.value->'cancelRequest'->>'requestedAt')::timestamptz",
      unallocated_qty: qty('unallocated'), reserved_qty: qty('reserved'), in_transit_qty: qty('inTransit'), disputed_qty: qty('disputed'), received_qty: qty('received'), settled_qty: qty('settled'),
      cancelled_qty: qty('cancelled'), repeat_warning_required: "(s.value->'repeatWarning'->>'required')::boolean", repeat_warning_acknowledged: "(s.value->'repeatWarning'->>'acknowledged')::boolean",
      repeat_warning_reason_hash: "s.value->'repeatWarning'->>'reasonHash'",
      // The text shown on the screens is off-chain: equal to itself only when its hash is the ledger's hash. NULL = Missing Content, which Verify reports.
      reason: `CASE WHEN x.reason IS NULL OR ${SHA_OF('x.reason')} = s.value->>'reasonHash' OR EXISTS (SELECT 1 FROM gp2_content c WHERE c.ref_type = 'req' AND c.ref_id = x.request_id AND c.field = 'reason' AND c.text_hash = s.value->>'reasonHash' AND c.commitment_nonce IS NOT NULL AND encode(sha256(convert_to('wethaq:text:v1:' || x.reason || ':' || c.commitment_nonce, 'UTF8')), 'hex') = s.value->>'reasonHash') THEN x.reason END`,
      // Columns of the GP1 request loop: always empty on a GP2 row.
      decision_note: 'NULL::text', shipment_id: 'NULL::text', last_tx_id: 'NULL::text' } },
  { type: 'shp', table: 'gp2_shipments', key: { shipment_id: attr(1) },
    columns: { direction: t('direction'), request_id: t('requestId'), po_id: t('poId'), part_id: t('partId'), from_ref: t('from'), to_ref: t('to'), shipped_qty: nn('shipped'), accepted_qty: n('accepted'),
      rejected_qty: n('rejected'), short_declared_qty: n('shortDeclared'), awaiting_qty: n('awaiting'), status: t('status'), carrier_id: t('carrierId'), serialized: b('serialized'),
      serial_list_hash: t('serialListHash'), delivery_confirmed_by_carrier: b('deliveryConfirmedByCarrier'), dispatched_by: t('dispatchedBy'), dispatched_at: at('dispatchedAt'),
      carrier_accepted: b('carrierAccepted'), carrier_actor: t('carrierActor'), carrier_declines: size('carrierDeclines'), transport_events: "COALESCE(s.value->'transport', '[]'::jsonb)",
      carrier_releases: "COALESCE(s.value->'carrierReleases', '[]'::jsonb)" } },
  { type: 'po', table: 'purchase_orders', key: { po_id: attr(1) },
    columns: { supplier_id: t('supplierId'), part_id: t('partId'), location_id: t('loc'), ordered_qty: nn('ordered'), unshipped_qty: n('unshipped'), in_transit_qty: n('inTransit'), disputed_qty: n('disputed'),
      accepted_qty: n('accepted'), short_closed_qty: n('shortClosed'), declined_qty: n('declined'),
      ...Object.fromEntries([['shipped_total', 'shippedTotal'], ['rejected_total', 'rejectedTotal'], ['short_declared_total', 'shortDeclaredTotal'], ['found_total', 'foundTotal'], ['replaced_total', 'replacedTotal'],
        ['closed_short_total', 'closedShortTotal']].map(([c, k]) => [c, `COALESCE((s.value->'history'->>'${k}')::int, 0)`])),
      supplier_accepted: b('supplierAccepted'), links: list('links'), expected_date: `(${t('expectedDate')})::date`, status: t('status'), issued_by: t('issuedBy'), issued_at: at('issuedAt'),
      date_proposal: "s.value->'dateProposal'", date_history: "COALESCE(s.value->'dateHistory', '[]'::jsonb)",
      withdrawn_qty: n('withdrawn'), withdrawals: "COALESCE(s.value->'withdrawals', '[]'::jsonb)" } },
  { type: 'pol', table: 'purchase_order_needs', key: { po_id: attr(1), need_id: attr(2) }, columns: { qty: nn('qty'), delivered_qty: n('delivered'), returned_qty: n('returned') } },
  { type: 'rcv', table: 'receipts', key: { shipment_id: attr(1), receipt_no: `${attr(2)}::int` },
    columns: { accepted_qty: n('accepted'), damaged_qty: n('damaged'), shortage_qty: n('shortage'), mismatch_qty: n('mismatch'), total_qty: nn('total'), final: b('final'), discrepancy_ids: list('discrepancyIds'),
      received_by: t('receivedBy'), received_at: at('receivedAt') } },
  { type: 'dsc', table: 'discrepancies', key: { discrepancy_id: attr(1) },
    columns: { direction: t('direction'), type: t('type'), qty: nn('qty'), resolved_qty: n('resolvedQty'), shipment_id: t('shipmentId'), po_id: t('poId'), request_id: t('requestId'), part_id: t('partId'),
      location_id: t('loc'), expected_serials: size('expectedSids'), presented_serials: size('presentedSids'), status: t('status'), last_resolution: "s.value->'resolutions'->-1->>'resolution'",
      raised_by: t('raisedBy'), raised_at: at('raisedAt') } }
];
/** The position of the change: compared after a replay, but not by Verify (GetObject returns the value only). */
const POSITION: Record<string, string> = { ledger_block: 's.ledger_block', ledger_tx_index: 's.ledger_tx_index' };
/** Columns with nothing of their own to compare: ledger_kind selects the rows, issued_qty is computed by PostgreSQL. */
export const NOT_COMPARED = ['supply_requests.ledger_kind', 'supply_requests.issued_qty'];

const joined = (d: TypedTable) => Object.entries(d.key).map(([c, e]) => `x.${c} = ${e}`).join(' AND ');

export interface TypedDifference { type: string; key: string; detail: string; fields?: string[] }

/**
 * Compares every typed row with the ledger_state row it was projected from, column by column, and the reverse: a row
 * that no ledger object explains was invented. Used after a rebuild (cli/rebuild.ts) and by the tests: an empty list
 * means the typed tables equal a replay of the write sets. Each table is one statement, so a block that is projected
 * meanwhile is seen in both sides or in neither.
 * serial_movements is a history (one row per event), not a copy of one ledger value: here only its objects are checked.
 * contentCheck.ts compares every one of its rows with a replay.
 */
export async function verifyTypedProjection(q: Queryable): Promise<TypedDifference[]> {
  const out: TypedDifference[] = [];
  for (const d of TYPED_TABLES) {
    const pk = Object.keys(d.key)[0];
    const rows = (await q.query<{ key: string; on_ledger: boolean; in_database: boolean; fields: string[] }>(`
      WITH s AS MATERIALIZED (SELECT attributes, value, ledger_block, ledger_tx_index FROM ledger_state WHERE object_type = $1 AND deleted_at IS NULL),
           x AS (SELECT * FROM ${d.table} x WHERE ${d.only ?? 'true'})
      SELECT * FROM (
        SELECT COALESCE(array_to_string(s.attributes, '/'), concat_ws('/', ${Object.keys(d.key).map(c => `x.${c}`).join(', ')})) AS key,
          s.attributes IS NOT NULL AS on_ledger, x.${pk} IS NOT NULL AS in_database,
          array_remove(ARRAY[${Object.entries({ ...d.columns, ...POSITION }).map(([c, e]) => `CASE WHEN x.${c} IS DISTINCT FROM ${e} THEN '${c}' END`).join(', ')}]::text[], NULL) AS fields,
          ${d.demo ?? 'false'} AS demo
        FROM s FULL JOIN x ON ${joined(d)}) c
      WHERE (on_ledger AND in_database AND cardinality(fields) > 0) OR (on_ledger AND NOT in_database) OR (in_database AND NOT on_ledger AND demo IS NOT TRUE)
      ORDER BY key`, [d.type])).rows;
    for (const r of rows) {
      if (!r.in_database) out.push({ type: d.type, key: r.key, detail: `${d.table}: the row is missing` });
      else if (!r.on_ledger) out.push({ type: d.type, key: r.key, detail: `${d.table}: a row without a ledger object` });
      else out.push({ type: d.type, key: r.key, detail: `${d.table} differs in ${r.fields.join(', ')}`, fields: r.fields });
    }
  }
  const moves = (await q.query<{ key: string }>(`SELECT m.shipment_id || '/' || m.sid || '/' || m.event AS key FROM serial_movements m
    WHERE NOT EXISTS (SELECT 1 FROM ledger_state s WHERE s.object_type = 'ser' AND s.deleted_at IS NULL AND s.attributes = ARRAY[m.part_id, m.sid::text])
       OR NOT EXISTS (SELECT 1 FROM ledger_state s WHERE s.object_type = 'shp' AND s.deleted_at IS NULL AND s.attributes = ARRAY[m.shipment_id]) ORDER BY 1`)).rows;
  return [...out, ...moves.map(m => ({ type: 'movement', key: m.key, detail: 'serial_movements: a row whose serial or shipment is not on the ledger' }))];
}

/**
 * Repair only existing, ledger-derived columns. Caller must have independently verified ledger_state
 * against a complete replay and hold exclusive writer locks. No row is inserted/deleted; private text
 * is not recoverable from a commitment. Refuse all changes if any discrepancy is outside that scope.
 */
export async function repairExistingTyped(q: Queryable, plan: TypedDifference[]): Promise<number> {
  if (plan.some(d => !d.fields?.length || d.fields.includes('reason'))) {
    throw new Error('Repair refused: missing/extra rows, serial history or private text require restore/manual investigation');
  }
  let repaired = 0;
  for (const d of TYPED_TABLES) {
    const expected = plan.filter(p => p.type === d.type).length;
    if (!expected) continue;
    const columns = Object.entries({ ...d.columns, ...POSITION }).filter(([c]) => c !== 'reason');
    const changed = columns.map(([c, e]) => `x.${c} IS DISTINCT FROM ${e}`).join(' OR ');
    const result = await q.query(`UPDATE ${d.table} x SET ${columns.map(([c, e]) => `${c} = ${e}`).join(', ')}
      FROM ledger_state s WHERE s.object_type = $1 AND s.deleted_at IS NULL AND ${joined(d)}
      AND (${d.only ?? 'true'}) AND (${changed}) RETURNING 1`, [d.type]);
    if (result.rows.length !== expected) throw new Error('Repair refused: plan changed during transaction');
    repaired += result.rows.length;
  }
  if (repaired !== plan.length || (await verifyTypedProjection(q)).length) throw new Error('Repair failed verification; transaction rolled back');
  return repaired;
}

/** How many synthetic demonstration rows (demo-env/fixtures/historical-demand.sql) the database holds: they are shown, never compared. */
export async function demoRows(q: Queryable): Promise<number> {
  let total = 0;
  for (const d of TYPED_TABLES) if (d.demo) total += (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${d.table} x WHERE ${d.only ?? 'true'} AND ${d.demo}`)).rows[0].n;
  return total;
}

export interface FieldCheck { field: string; ledger: unknown; projection: unknown; ok: boolean }

/** Verify: every projected column of one request against the value just read from the ledger. Null: the row is gone. */
export async function compareRequest(q: Queryable, requestId: string, onChain: Json): Promise<FieldCheck[] | null> {
  const d = TYPED_TABLES.find(x => x.type === 'req')!;
  const fields = Object.entries(d.columns).filter(([c]) => c !== 'reason');       // the text has its own answer (verifyRequest)
  const row = (await q.query<{ checks: FieldCheck[] }>(`SELECT to_jsonb(ARRAY[${fields.map(([c, e]) =>
    `jsonb_build_object('field', '${c}', 'ledger', to_jsonb(${e}), 'projection', to_jsonb(x.${c}), 'ok', x.${c} IS NOT DISTINCT FROM ${e})`).join(', ')}]) AS checks
    FROM (SELECT ARRAY[$1::text] AS attributes, $2::jsonb AS value) s JOIN ${d.table} x ON ${joined(d)} AND ${d.only}`, [requestId, JSON.stringify(onChain)])).rows[0];
  return row?.checks ?? null;
}
