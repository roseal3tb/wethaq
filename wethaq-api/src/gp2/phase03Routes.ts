/**
 * Phase 03 routes: Procurement & Supplier (P3-02..P3-10; API Design V1.1 §3.2 Management, Warehouse, Procurement and
 * §3.3 Supplier Portal, as changed by FDP-01, FDP-02, FDP-03 and FDP-06).
 *
 * Operations portal
 *   Warehouse:   POST /ops/purchase-needs (CC-13, manual) 201; GET /ops/inbound-shipments[/{id}];
 *                POST /ops/inbound-shipments/{id}/receipts (CC-22) 201
 *   Management:  POST /ops/purchase-needs/{id}/decision (CC-14) 200; GET /ops/discrepancies[/{id}];
 *                POST /ops/discrepancies/{id}/resolution (CC-24: inbound Found, Replace, CloseShort; outbound Found, Reissue, Settle) 200
 *   Procurement: POST /ops/purchase-orders (CC-15) 201; POST /ops/purchase-orders/{id}/date-decision (CC-27) 200; POST /ops/purchase-orders/{id}/withdrawal (CC-28) 200; POST /ops/purchase-needs/{id}/purchase-rejection (CC-16) 200
 *   Read (operations roles): GET /ops/purchase-needs/{id} (coverage), GET /ops/purchase-orders[/{id}], GET /ops/suppliers
 * Supplier portal (own orders only: another supplier's order is 404)
 *   GET /supplier/purchase-orders[/{id}]; POST /supplier/purchase-orders/{id}/response (CC-17) 200;
 *   POST /supplier/purchase-orders/{id}/date-proposal (CC-26) 200; POST /supplier/purchase-orders/{id}/shipments (CC-18) 201; GET /supplier/shipments[/{id}]; GET /supplier/discrepancies
 *
 * The API checks input, role and scope only; every business rule is the chaincode's and is recorded (API Design §2.6).
 * Forecast needs (POST /ops/alerts/{id}/purchase-need) come with the forecasting service in Phase 05.
 */
import { protectText, textCommitmentHash } from './textCommitment.js';
import type { Router, Response } from 'express';
import type { Queryable } from '../db.js';
import { sidListHash } from '../../../chaincode/shipment/src/supply/phase02.js';
import { runOperation, type Portal } from './operations.js';
import { seqId } from './ids.js';
import type { DateDecision, DateProposal, NeedClosure, LegacyNeedClosure, PoWithdrawal } from '../../../chaincode/shipment/src/supply/model.js';
import { ID, content, qty, serialId, setting, text, type Phase01Context, type Req, closableAsCovered, supplierSideOnly } from './phase01Routes.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SERIAL = /^[A-Za-z0-9._/-]{1,64}$/;
export const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

interface PoRow {
  po_id: string; supplier_id: string; supplier_name: string; part_id: string; part_name: string; serialized: boolean; location_id: string; ordered_qty: number;
  unshipped_qty: number; in_transit_qty: number; disputed_qty: number; accepted_qty: number; short_closed_qty: number; declined_qty: number;
  shipped_total: number; rejected_total: number; short_declared_total: number; found_total: number; replaced_total: number; closed_short_total: number;
  supplier_accepted: boolean; links: string[]; expected_date: string; status: string; issued_by: string; issued_by_name: string | null; issued_at: string;
  ledger_block: string; ledger_tx_index: number; date_proposal: DateProposal | null; date_history: DateDecision[]; withdrawn_qty: number; withdrawals: PoWithdrawal[];
}
const PO_SELECT = `SELECT o.*, o.expected_date::text AS expected_date, s.name AS supplier_name, p.name AS part_name, p.serialized, u.name AS issued_by_name
  FROM purchase_orders o JOIN suppliers s ON s.supplier_id = o.supplier_id JOIN parts p ON p.part_id = o.part_id LEFT JOIN users u ON u.user_id = o.issued_by`;

/** FDP-01: the quantities (they add up to ordered) and the history (counters that only grow) are shown apart. */
function poDto(o: PoRow) {
  return {
    poId: o.po_id, supplierId: o.supplier_id, supplierName: o.supplier_name, partId: o.part_id, partName: o.part_name, serialized: o.serialized, locationId: o.location_id,
    ordered: o.ordered_qty, status: o.status, supplierAccepted: o.supplier_accepted, expectedDate: o.expected_date, proposedDate: o.date_proposal?.date ?? null,
    dateOffer: o.date_proposal ? 'Waiting' : o.date_history.at(-1)?.outcome ?? null,                       // where the latest offered date stands
    quantities: { unshipped: o.unshipped_qty, inTransit: o.in_transit_qty, disputed: o.disputed_qty, accepted: o.accepted_qty, shortClosed: o.short_closed_qty, declined: o.declined_qty, withdrawn: o.withdrawn_qty },
    open: o.unshipped_qty + o.in_transit_qty + o.disputed_qty,
    history: { shipped: o.shipped_total, rejected: o.rejected_total, shortDeclared: o.short_declared_total, found: o.found_total, replaced: o.replaced_total, closedShort: o.closed_short_total },
    issuedBy: o.issued_by_name, issuedAt: iso(o.issued_at), ledger: { block: Number(o.ledger_block), txIndex: o.ledger_tx_index }
  };
}

/** The date offers of one order (FR-PR-05). A text is shown only while its hash is the one on the ledger; names stay inside operations. */
async function poDates(q: Queryable, o: PoRow, names: boolean) {
  const all = [...(o.date_proposal ? [o.date_proposal] : []), ...o.date_history] as (DateProposal & Partial<DateDecision>)[];
  if (all.length === 0) return { dateProposal: null, dateHistory: [] };
  const texts = new Map((await q.query<{ text: string; commitment_nonce: string | null }>("SELECT text, commitment_nonce FROM gp2_content WHERE ref_type = 'po' AND ref_id = $1 AND field IN ('date_reason', 'date_decision')", [o.po_id])).rows.map(x => [textCommitmentHash(x.text, x.commitment_nonce), x.text]));
  const users = new Map(names ? (await q.query<{ user_id: string; name: string }>('SELECT user_id, name FROM users WHERE user_id = ANY($1)', [all.flatMap(x => [x.by, x.decidedBy ?? x.by])])).rows.map(u => [u.user_id, u.name]) : []);
  const offer = (x: DateProposal) => ({ proposalId: x.proposalId, date: x.date, reason: texts.get(x.reasonHash) ?? null, at: iso(x.at), ...(names ? { by: users.get(x.by) ?? x.by } : {}) });
  return {
    dateProposal: o.date_proposal ? offer(o.date_proposal) : null,
    dateHistory: o.date_history.map(x => ({ ...offer(x), previousDate: x.previousDate, outcome: x.outcome, decision: x.decisionHash ? texts.get(x.decisionHash) ?? null : null, decidedAt: iso(x.decidedAt),
      ...(names ? { decidedBy: users.get(x.decidedBy) ?? x.decidedBy } : {}) }))
  };
}

/** What Procurement took back (CC-28). The supplier sees how much and when; who and why stay inside operations. */
async function poWithdrawals(q: Queryable, o: PoRow, names: boolean) {
  const seen = o.withdrawals.map(w => ({ qty: w.qty, supplierAccepted: w.supplierAccepted, expectedDate: w.expectedDate, at: iso(w.at) }));
  if (!names || seen.length === 0) return { withdrawals: seen };
  const texts = new Map((await q.query<{ text: string; commitment_nonce: string | null }>("SELECT text, commitment_nonce FROM gp2_content WHERE ref_type = 'po' AND ref_id = $1 AND field = 'withdrawal_reason'", [o.po_id])).rows.map(x => [textCommitmentHash(x.text, x.commitment_nonce), x.text]));
  const users = new Map((await q.query<{ user_id: string; name: string }>('SELECT user_id, name FROM users WHERE user_id = ANY($1)', [o.withdrawals.map(w => w.by)])).rows.map(u => [u.user_id, u.name]));
  return { withdrawals: o.withdrawals.map((w, i) => ({ ...seen[i], reason: texts.get(w.reasonHash) ?? null, by: users.get(w.by) ?? w.by })) };
}

async function poLinks(q: Queryable, o: PoRow) {
  const rows = (await q.query<{ need_id: string; qty: number; delivered_qty: number; returned_qty: number; status: string; source: string; request_id: string | null }>(
    `SELECT l.need_id, l.qty, l.delivered_qty, l.returned_qty, n.status, n.source, n.request_id FROM purchase_order_needs l LEFT JOIN purchase_needs n ON n.need_id = l.need_id
      WHERE l.po_id = $1`, [o.po_id])).rows;
  const order = (id: string) => o.links.indexOf(id);
  return rows.sort((a, b) => order(a.need_id) - order(b.need_id)).map(l => ({
    needId: l.need_id, qty: l.qty, delivered: l.delivered_qty, returned: l.returned_qty, open: l.qty - l.delivered_qty - l.returned_qty,
    needStatus: l.status, source: l.source, requestId: l.request_id
  }));
}

async function inboundShipments(q: Queryable, where: string, args: unknown[]) {
  const rows = (await q.query<{ shipment_id: string; po_id: string; part_id: string; name: string; from_ref: string; to_ref: string; shipped_qty: number; accepted_qty: number;
    rejected_qty: number; short_declared_qty: number; awaiting_qty: number; status: string; serialized: boolean; dispatched_at: string }>(
    `SELECT s.shipment_id, s.po_id, s.part_id, p.name, s.from_ref, s.to_ref, s.shipped_qty, s.accepted_qty, s.rejected_qty, s.short_declared_qty, s.awaiting_qty, s.status,
            s.serialized, s.dispatched_at FROM gp2_shipments s JOIN parts p ON p.part_id = s.part_id
      WHERE s.direction = 'inbound' ${where} ORDER BY s.dispatched_at DESC, s.shipment_id DESC LIMIT 500`, args)).rows;
  return rows.map(s => ({ shipmentId: s.shipment_id, poId: s.po_id, partId: s.part_id, partName: s.name, supplierId: s.from_ref, to: s.to_ref, shipped: s.shipped_qty,
    accepted: s.accepted_qty, rejected: s.rejected_qty, shortDeclared: s.short_declared_qty, awaiting: s.awaiting_qty, status: s.status, serialized: s.serialized,
    shippedAt: iso(s.dispatched_at) }));
}

export async function shipmentSerials(q: Queryable, shipmentId: string) {
  const rows = (await q.query<{ serial_no: string | null; event: string; status: string | null }>(
    `SELECT n.serial_no, m.event, x.status FROM serial_movements m LEFT JOIN serial_numbers n ON n.sid = m.sid LEFT JOIN serials x ON x.sid = m.sid
      WHERE m.shipment_id = $1 ORDER BY n.serial_no, m.ledger_block, m.ledger_tx_index`, [shipmentId])).rows;
  const by = new Map<string, { serialNo: string | null; events: string[]; status: string | null }>();
  for (const r of rows) {
    const k = r.serial_no ?? '?';
    const e = by.get(k) ?? { serialNo: r.serial_no, events: [], status: r.status };
    e.events.push(r.event); by.set(k, e);
  }
  return [...by.values()];
}

export async function discrepancyRows(q: Queryable, where: string, args: unknown[]) {
  const rows = (await q.query<{ discrepancy_id: string; direction: string; type: string; qty: number; resolved_qty: number; shipment_id: string; po_id: string | null;
    request_id: string | null; part_id: string; name: string; location_id: string; status: string; last_resolution: string | null; raised_at: string; supplier_id: string | null; serialized: boolean }>(
    `SELECT d.*, p.name, p.serialized, o.supplier_id FROM discrepancies d JOIN parts p ON p.part_id = d.part_id LEFT JOIN purchase_orders o ON o.po_id = d.po_id
      WHERE true ${where} ORDER BY (d.status = 'Resolved'), d.raised_at DESC LIMIT 500`, args)).rows;
  return rows.map(d => ({ discrepancyId: d.discrepancy_id, direction: d.direction, type: d.type, qty: d.qty, resolved: d.resolved_qty, open: d.qty - d.resolved_qty,
    shipmentId: d.shipment_id, poId: d.po_id, requestId: d.request_id, supplierId: d.supplier_id, partId: d.part_id, partName: d.name, serialized: d.serialized,
    locationId: d.location_id, status: d.status, lastResolution: d.last_resolution, raisedAt: iso(d.raised_at) }));
}

export interface ReceiptShipment { shipment_id: string; part_id: string; serialized: boolean; awaiting_qty: number }

/**
 * The receipt body of CC-22 (inbound, Warehouse) and CC-23 (outbound, unit Receiver), FDP-06: acceptedQty, damagedQty,
 * shortageQty, final, and for a serialized part acceptedSerials, damagedSerials, missingSerials (listed in the
 * shipment, not there) and presentedUnknownSerials (there, not listed: mismatchQty is their count, CR-24). With final,
 * every unit not counted is short and missingSerials defaults to the rest of the list. Discrepancy ids come from
 * gp2_discrepancy_seq; the note goes off-chain with the operation (TX1).
 */
export async function receiptArgs(c: Phase01Context, b: Record<string, unknown>, s: ReceiptShipment) {
  const { db, fail } = c;
  const shipmentId = s.shipment_id;
  const minReason = Number(await setting(db, 'min_reason_chars', 15));
  const serialList = (v: unknown, field: string): string[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && SERIAL.test(x))) fail(400, 'VALIDATION_FAILED', `${field} must be a list of serial numbers`, { field });
    if (new Set(v as string[]).size !== (v as string[]).length) fail(422, 'DUPLICATE_SERIAL', `A serial number repeats in ${field}`, { field });
    return v as string[];
  };
  const acceptedQty = qty(b.acceptedQty ?? 0, 'acceptedQty', fail, 0);
  const damagedQty = qty(b.damagedQty ?? 0, 'damagedQty', fail, 0);
  let shortageQty = qty(b.shortageQty ?? 0, 'shortageQty', fail, 0);
  if (b.final !== undefined && typeof b.final !== 'boolean') fail(400, 'VALIDATION_FAILED', 'final must be true or false', { field: 'final' });
  const final = b.final === true;
  // a note explains damage or shortage; a final count that leaves nothing short needs none
  const finalShort = final && s.awaiting_qty - acceptedQty - damagedQty > 0;
  const note = text(b, 'note', { min: minReason, optional: !(damagedQty > 0 || shortageQty > 0 || finalShort) }, fail);
  const receiptNo = b.receiptNo === undefined
    ? 1 + Number((await db.query<{ n: number }>('SELECT COALESCE(max(receipt_no), 0)::int AS n FROM receipts WHERE shipment_id = $1', [shipmentId])).rows[0].n)
    : qty(b.receiptNo, 'receiptNo', fail);
  const lists: Record<string, string[]> = {};
  let mismatchQty = 0;
  if (s.serialized) {
    const p = c.serialPepper ?? fail(503, 'SERIAL_PEPPER_MISSING', 'SERIAL_PEPPER is not configured on this server');
    const sid = (n: string) => serialId(p, s.part_id, n);
    const accepted = serialList(b.acceptedSerials, 'acceptedSerials'); const damaged = serialList(b.damagedSerials, 'damagedSerials');
    const unknown = serialList(b.presentedUnknownSerials, 'presentedUnknownSerials');
    mismatchQty = unknown.length;
    let missing = serialList(b.missingSerials, 'missingSerials');
    if (final && b.missingSerials === undefined) {
      // the serials still in transit in this shipment that were not counted now
      const inTransit = (await db.query<{ serial_no: string }>(`SELECT n.serial_no FROM serials x JOIN serial_numbers n ON n.sid = x.sid
        WHERE x.custody_type = 'shipment' AND x.custody_ref = $1 AND x.status = 'In Transit'`, [shipmentId])).rows.map(r => r.serial_no);
      missing = inTransit.filter(n => !accepted.includes(n) && !damaged.includes(n));
    }
    if (final) shortageQty = Math.max(0, s.awaiting_qty - acceptedQty - damagedQty - mismatchQty);
    if (missing.length !== shortageQty + mismatchQty) fail(422, 'SERIAL_COUNT_MISMATCH', `missingSerials must list ${shortageQty + mismatchQty} serial numbers (short and mismatched units)`, { field: 'missingSerials' });
    lists.acceptedSids = accepted.map(sid); lists.damagedSids = damaged.map(sid); lists.missingSids = missing.map(sid); lists.presentedUnknownSids = unknown.map(sid);
    for (const [k, v] of Object.entries(lists)) if (!v.length) delete lists[k];
  } else {
    for (const f of ['acceptedSerials', 'damagedSerials', 'missingSerials', 'presentedUnknownSerials']) if (b[f] !== undefined) fail(400, 'VALIDATION_FAILED', 'This part is not serialized', { field: f });
  }
  const willBeShort = final ? s.awaiting_qty - acceptedQty - damagedQty > 0 : shortageQty + mismatchQty > 0;
  const damagedDiscrepancyId = damagedQty > 0 ? await seqId(db, 'gp2_discrepancy_seq', 'DS') : undefined;
  const shortDiscrepancyId = willBeShort ? await seqId(db, 'gp2_discrepancy_seq', 'DS') : undefined;
  return {
    ledgerArgs: { shipmentId, receiptNo, acceptedQty, damagedQty, shortageQty: final ? 0 : shortageQty, mismatchQty, final, ...lists,
      ...(damagedDiscrepancyId ? { damagedDiscrepancyId } : {}), ...(shortDiscrepancyId ? { shortDiscrepancyId } : {}) },
    tx1: (userId: string) => async (q: Queryable, operationId: string) => {
      for (const id of [damagedDiscrepancyId, shortDiscrepancyId]) if (id && note) await content('dsc', id, userId, [{ field: 'reason', text: note }])(q, operationId);
      if (note) await content('rcv', `${shipmentId}/${receiptNo}`, userId, [{ field: 'note', text: note }])(q, operationId);
    }
  };
}

export function phase03Routes(router: Router, c: Phase01Context) {
  const { db, wrap, roles, fail } = c;
  const identity = (name: string) => { if (!c.identities.has(name)) fail(503, 'LEDGER_UNAVAILABLE', `The ledger identity ${name} is not configured`); return name; };
  const http = (req: Req, route: string) => ({ method: req.method, route: `/api/v1${route}`, params: Object.fromEntries(Object.entries(req.params).map(([k, v]) => [k, String(v)])), body: req.body ?? {} });
  const op = async (req: Req, res: Response, portal: Portal, r: Parameters<typeof runOperation>[1]) => c.sendOperation(req, res, portal, await runOperation(c.deps(), r));
  const minReason = async () => Number(await setting(db, 'min_reason_chars', 15));
  const body = (req: Req) => (req.body ?? {}) as Record<string, unknown>;
  const supplierOf = (req: Req) => (req.gp2!.scope as { supplier?: string }).supplier ?? fail(403, 'FORBIDDEN', 'This account has no supplier');
  const pepper = () => c.serialPepper ?? fail(503, 'SERIAL_PEPPER_MISSING', 'SERIAL_PEPPER is not configured on this server');
  const serialList = (v: unknown, field: string, optional = true): string[] => {
    if (v === undefined || v === null) { if (optional) return []; fail(400, 'VALIDATION_FAILED', `${field} is required`, { field }); }
    if (!Array.isArray(v) || !v.every(s => typeof s === 'string' && SERIAL.test(s))) fail(400, 'VALIDATION_FAILED', `${field} must be a list of serial numbers`, { field });
    if (new Set(v as string[]).size !== (v as string[]).length) fail(422, 'DUPLICATE_SERIAL', `A serial number repeats in ${field}`, { field });
    return v as string[];
  };
  const calendarDate = (v: unknown, field: string): string => {
    const d = typeof v === 'string' && DATE.test(v) ? new Date(`${v}T00:00:00Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) fail(400, 'VALIDATION_FAILED', `${field} must be YYYY-MM-DD`, { field });
    return v as string;
  };
  const loadPo = async (id: string) => (await db.query<PoRow>(`${PO_SELECT} WHERE o.po_id = $1`, [id])).rows[0];

  // ---- Purchase needs (CC-13, CC-14, CC-16) ---------------------------------------------------------------------
  router.post('/ops/purchase-needs', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (typeof b.partId !== 'string' || !ID.test(b.partId)) fail(400, 'VALIDATION_FAILED', 'partId is required', { field: 'partId' });
    const quantity = qty(b.qty, 'qty', fail);
    const reason = text(b, 'reason', { min: await minReason() }, fail)!;
    if (!(await db.query('SELECT 1 FROM parts WHERE part_id = $1', [b.partId])).rows.length) fail(400, 'VALIDATION_FAILED', 'Unknown part', { field: 'partId' });
    const needId = await seqId(db, 'gp2_need_seq', 'PN');
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'RaisePurchaseNeed', refType: 'pn', refId: needId, identity: identity('wq-warehouse'), createdStatus: 201,
      http: http(req, '/ops/purchase-needs'), ledgerArgs: { needId, partId: b.partId, qty: quantity, source: 'manual', reasonHash: reasonCommitment!.hash },
      tx1: content('pn', needId, req.gp2!.id, [{ field: 'reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  const loadNeed = async (id: string) => (await db.query<{ need_id: string; part_id: string; part_name: string; location_id: string; qty: number; unordered_qty: number; on_order_qty: number;
    delivered_qty: number; closed_qty: number; close_reason: string | null; source: string; request_id: string | null; status: string; raised_by: string | null; raised_by_name: string | null;
    decided_by_name: string | null; triggered_by: string | null; triggered_by_name: string | null; source_operation_id: string | null; ledger_block: string; ledger_tx_index: number; closure_history: NeedClosure[] | null; legacy_closure: LegacyNeedClosure | null }>(
    `SELECT n.*, p.name AS part_name, u.name AS raised_by_name, d.name AS decided_by_name, t.name AS triggered_by_name,
       ls.value->'closureHistory' AS closure_history, ls.value->'legacyClosure' AS legacy_closure FROM purchase_needs n JOIN parts p ON p.part_id = n.part_id
       LEFT JOIN ledger_state ls ON ls.object_type = 'pn' AND ls.attributes = ARRAY[n.need_id] AND ls.deleted_at IS NULL AND ls.ledger_block = n.ledger_block AND ls.ledger_tx_index = n.ledger_tx_index
       LEFT JOIN users u ON u.user_id = n.raised_by LEFT JOIN users d ON d.user_id = n.decided_by LEFT JOIN users t ON t.user_id = n.triggered_by WHERE n.need_id = $1`, [id])).rows[0];

  /** P-01..P-03 CoveragePanel: the need, its orders, and the part's current shortfall, onOrder, uncovered and IP (CR-01). */
  router.get('/ops/purchase-needs/:id', roles('Warehouse', 'Management', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const n = await loadNeed(String(req.params.id));
    if (!n) fail(404, 'NOT_FOUND', 'Not found');
    const stock = (await db.query<{ on_hand: number; reserved: number; available: number; on_order: number; shortfall: number; ip: number; waiting_requests: number }>(
      'SELECT on_hand, reserved, available, on_order, shortfall, ip, waiting_requests FROM inventory_position WHERE part_id = $1 AND location_id = $2', [n!.part_id, n!.location_id])).rows[0];
    const orders = (await db.query<{ po_id: string; supplier_id: string; status: string; qty: number; delivered_qty: number; returned_qty: number }>(
      `SELECT l.po_id, o.supplier_id, o.status, l.qty, l.delivered_qty, l.returned_qty FROM purchase_order_needs l JOIN purchase_orders o ON o.po_id = l.po_id
        WHERE l.need_id = $1 ORDER BY o.issued_at`, [n!.need_id])).rows;
    const reason = (await db.query<{ text: string }>(`SELECT text FROM gp2_content WHERE ref_type = 'pn' AND ref_id = $1 AND field = 'reason' ORDER BY created_at LIMIT 1`, [n!.need_id])).rows[0]?.text ?? null;
    const history = n!.closure_history ?? [];
    const notes = history.length === 0 ? [] : (await db.query<{ operation_id: string; text: string; text_hash: string; commitment_nonce: string | null }>(
      `SELECT operation_id, text, text_hash, commitment_nonce FROM gp2_content WHERE ref_type = 'pn' AND ref_id = $1 AND field IN ('decision', 'purchase_rejection')`, [n!.need_id])).rows;
    const closureHistory = history.map(entry => {
      const note = notes.find(x => x.operation_id === entry.operationId && x.text_hash === entry.decisionHash && textCommitmentHash(x.text, x.commitment_nonce) === entry.decisionHash);
      return { ...entry, note: note?.text ?? null };
    });
    const legacyClosure = n!.legacy_closure ?? (history.length === 0 && n!.closed_qty > 0 ? { qty: n!.closed_qty, lastReason: n!.close_reason } : null);
    const shortfall = stock?.shortfall ?? 0; const onOrder = stock?.on_order ?? 0;
    res.json({
      needId: n!.need_id, partId: n!.part_id, partName: n!.part_name, locationId: n!.location_id, source: n!.source, requestId: n!.request_id, reason, status: n!.status,
      qty: n!.qty, quantities: { unordered: n!.unordered_qty, onOrder: n!.on_order_qty, delivered: n!.delivered_qty, closed: n!.closed_qty }, closeReason: n!.close_reason, closureHistory, legacyClosure,
      // F-03 DBC-33: an automatic shortfall need is raised by the system, on the operation of triggeredBy
      raisedBy: n!.raised_by === 'system' ? 'System' : n!.raised_by_name, decidedBy: n!.decided_by_name,
      triggeredBy: n!.raised_by === 'system' ? (n!.triggered_by_name ?? n!.triggered_by) : null, sourceOperationId: n!.source_operation_id,
      coverage: { shortfall, onOrder, uncovered: Math.max(0, shortfall - onOrder), onHand: stock?.on_hand ?? 0, available: stock?.available ?? 0, ip: stock?.ip ?? 0,
        waitingRequests: stock?.waiting_requests ?? 0,
        // what IssuePurchaseOrder will accept now (the chaincode decides at submit, CR-01)
        orderableNow: n!.source === 'shortfall' ? Math.min(n!.unordered_qty, Math.max(0, shortfall - onOrder)) : n!.unordered_qty },
      closableAsCovered: closableAsCovered(n!.source, n!.status, n!.unordered_qty, n!.source === 'shortfall' ? Math.max(0, shortfall - onOrder) : null),
      orders: orders.map(o => ({ poId: o.po_id, supplierId: o.supplier_id, status: o.status, qty: o.qty, delivered: o.delivered_qty, returned: o.returned_qty })),
      ledger: { block: Number(n!.ledger_block), txIndex: n!.ledger_tx_index }
    });
  }));

  router.post('/ops/purchase-needs/:id/decision', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (typeof b.approve !== 'boolean') fail(400, 'VALIDATION_FAILED', 'approve must be true or false', { field: 'approve' });
    const reason = text(b, 'reason', { min: await minReason() }, fail)!;
    const n = await loadNeed(String(req.params.id));
    if (!n) fail(404, 'NOT_FOUND', 'Not found');
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'DecidePurchaseNeed', refType: 'pn', refId: n!.need_id, identity: identity('wq-management'),
      http: http(req, '/ops/purchase-needs/:id/decision'), ledgerArgs: { needId: n!.need_id, approve: b.approve, decisionHash: reasonCommitment!.hash },
      tx1: content('pn', n!.need_id, req.gp2!.id, [{ field: 'decision', text: reason, commitment: reasonCommitment }])
    });
  }));

  router.post('/ops/purchase-needs/:id/purchase-rejection', roles('Procurement'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (!['Rejected', 'Covered'].includes(String(b.reason))) fail(400, 'VALIDATION_FAILED', 'reason must be Rejected or Covered', { field: 'reason' });
    const note = text(b, 'note', { min: await minReason() }, fail)!;
    const n = await loadNeed(String(req.params.id));
    if (!n) fail(404, 'NOT_FOUND', 'Not found');
    const noteCommitment = protectText(note);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'RejectPurchase', refType: 'pn', refId: n!.need_id, identity: identity('wq-procurement'),
      http: http(req, '/ops/purchase-needs/:id/purchase-rejection'), ledgerArgs: { needId: n!.need_id, reason: b.reason, decisionHash: noteCommitment!.hash },
      tx1: content('pn', n!.need_id, req.gp2!.id, [{ field: 'purchase_rejection', text: note, commitment: noteCommitment }])
    });
  }));

  // ---- Purchase orders (CC-15) ----------------------------------------------------------------------------------
  router.get('/supplier/profile', roles('Supplier'), wrap(async (req, res) => {
    const row = (await db.query<{ supplier_id: string; name: string; active: boolean }>(
      'SELECT supplier_id, name, active FROM suppliers WHERE supplier_id = $1', [supplierOf(req)])).rows[0];
    if (!row) fail(404, 'NOT_FOUND', 'Not found');
    res.json({ supplierId: row!.supplier_id, name: row!.name, active: row!.active });
  }));

  router.get('/ops/suppliers', roles('Procurement', 'Management', 'Warehouse', 'Auditor'), wrap(async (_req, res) => {
    const rows = (await db.query<{ supplier_id: string; name: string; active: boolean; open_orders: number; last_activity: string | null }>(
      `SELECT s.supplier_id, s.name, s.active,
        (SELECT count(*)::int FROM purchase_orders o WHERE o.supplier_id = s.supplier_id AND o.status NOT IN ('Closed', 'Declined', 'Withdrawn')) AS open_orders,
        GREATEST(
          (SELECT max(o.issued_at) FROM purchase_orders o WHERE o.supplier_id = s.supplier_id),
          (SELECT max(sh.dispatched_at) FROM gp2_shipments sh WHERE sh.direction = 'inbound' AND sh.from_ref = s.supplier_id),
          (SELECT max(op.resolved_at) FROM operations op JOIN purchase_orders o ON op.ref_type = 'po' AND op.ref_id = o.po_id WHERE o.supplier_id = s.supplier_id AND op.state = 'committed'),
          (SELECT max(op.resolved_at) FROM operations op JOIN gp2_shipments sh ON op.ref_type = 'shp' AND op.ref_id = sh.shipment_id WHERE sh.direction = 'inbound' AND sh.from_ref = s.supplier_id AND op.state = 'committed')
        ) AS last_activity FROM suppliers s ORDER BY s.supplier_id`)).rows;
    res.json({ items: rows.map(s => ({ supplierId: s.supplier_id, name: s.name, active: s.active, openOrders: s.open_orders, lastActivity: iso(s.last_activity) })) });
  }));

  router.post('/ops/purchase-orders', roles('Procurement'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    for (const f of ['supplierId', 'partId']) if (typeof b[f] !== 'string' || !ID.test(b[f] as string)) fail(400, 'VALIDATION_FAILED', `${f} is required`, { field: f });
    if (typeof b.expectedDate !== 'string' || !DATE.test(b.expectedDate) || Number.isNaN(Date.parse(b.expectedDate))) fail(400, 'VALIDATION_FAILED', 'expectedDate must be YYYY-MM-DD', { field: 'expectedDate' });
    if (!Array.isArray(b.needs) || b.needs.length === 0 || b.needs.length > 50) fail(400, 'VALIDATION_FAILED', 'needs must list 1 to 50 needs', { field: 'needs' });
    const needs = (b.needs as Record<string, unknown>[]).map((n, i) => {
      if (typeof n?.needId !== 'string' || !ID.test(n.needId)) fail(400, 'VALIDATION_FAILED', `needs[${i}].needId is required`, { field: 'needs' });
      return { needId: n.needId as string, qty: qty(n.qty, `needs[${i}].qty`, fail) };
    });
    if (new Set(needs.map(n => n.needId)).size !== needs.length) fail(400, 'VALIDATION_FAILED', 'A need is listed twice', { field: 'needs' });
    const s = (await db.query<{ active: boolean }>('SELECT active FROM suppliers WHERE supplier_id = $1', [b.supplierId])).rows[0];
    if (!s || !s.active) fail(400, 'VALIDATION_FAILED', 'Unknown or inactive supplier', { field: 'supplierId' });
    const poId = await seqId(db, 'gp2_po_seq', 'PO');
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'IssuePurchaseOrder', lane: String(b.partId), refType: 'po', refId: poId, identity: identity('wq-procurement'), createdStatus: 201,
      http: http(req, '/ops/purchase-orders'), ledgerArgs: { poId, supplierId: b.supplierId, partId: b.partId, needs, expectedDate: b.expectedDate }
    });
  }));

  router.get('/ops/purchase-orders', roles('Procurement', 'Management', 'Warehouse', 'Auditor'), wrap(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const rows = (await db.query<PoRow>(`${PO_SELECT} WHERE ($1::text IS NULL OR o.status = $1) ORDER BY o.issued_at DESC LIMIT 500`, [status])).rows;
    res.json({ items: rows.map(poDto), truncated: rows.length === 500 });
  }));

  router.get('/ops/purchase-orders/:id', roles('Procurement', 'Management', 'Warehouse', 'Auditor'), wrap(async (req, res) => {
    const o = await loadPo(String(req.params.id));
    if (!o) fail(404, 'NOT_FOUND', 'Not found');
    res.json({ ...poDto(o!), ...await poDates(db, o!, true), ...await poWithdrawals(db, o!, true), links: await poLinks(db, o!), shipments: await inboundShipments(db, 'AND s.po_id = $1', [o!.po_id]),
      discrepancies: await discrepancyRows(db, 'AND d.po_id = $1', [o!.po_id]) });
  }));

  /** Body: proposedDate (the offer that was read: another one is refused), approve, reason. */
  router.post('/ops/purchase-orders/:id/date-decision', roles('Procurement'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (typeof b.approve !== 'boolean') fail(400, 'VALIDATION_FAILED', 'approve must be true or false', { field: 'approve' });
    if (typeof b.proposalId !== 'string' || !ID.test(b.proposalId)) fail(400, 'VALIDATION_FAILED', 'proposalId must name the offer that was read', { field: 'proposalId' });
    const proposedDate = calendarDate(b.proposedDate, 'proposedDate');
    const reason = text(b, 'reason', { min: await minReason() }, fail)!;
    const o = await loadPo(String(req.params.id));
    if (!o) fail(404, 'NOT_FOUND', 'Not found');
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'DecideDeliveryDate', refType: 'po', refId: o!.po_id, identity: identity('wq-procurement'),
      http: http(req, '/ops/purchase-orders/:id/date-decision'),
      ledgerArgs: { poId: o!.po_id, proposalId: b.proposalId, proposedDate, approve: b.approve, decisionHash: reasonCommitment!.hash },
      tx1: content('po', o!.po_id, req.gp2!.id, [{ field: 'date_decision', text: reason, commitment: reasonCommitment }])
    });
  }));

  /** Body: qty (what was read as not shipped: another one is refused), reason. */
  router.post('/ops/purchase-orders/:id/withdrawal', roles('Procurement'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    const quantity = qty(b.qty, 'qty', fail);
    const reason = text(b, 'reason', { min: await minReason() }, fail)!;
    const o = await loadPo(String(req.params.id));
    if (!o) fail(404, 'NOT_FOUND', 'Not found');
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'WithdrawPurchaseOrder', lane: o!.part_id, refType: 'po', refId: o!.po_id, identity: identity('wq-procurement'),
      http: http(req, '/ops/purchase-orders/:id/withdrawal'), ledgerArgs: { poId: o!.po_id, qty: quantity, reasonHash: reasonCommitment!.hash },
      tx1: content('po', o!.po_id, req.gp2!.id, [{ field: 'withdrawal_reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  // ---- Inbound receipt (CC-22) ----------------------------------------------------------------------------------
  router.get('/ops/inbound-shipments', roles('Warehouse', 'Management', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const open = req.query.open === 'true';
    const items = await inboundShipments(db, open ? 'AND s.awaiting_qty > 0' : '', []);
    res.json({ items, truncated: items.length === 500 });
  }));

  router.get('/ops/inbound-shipments/:id', roles('Warehouse', 'Management', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const [s] = await inboundShipments(db, 'AND s.shipment_id = $1', [String(req.params.id)]);
    if (!s) fail(404, 'NOT_FOUND', 'Not found');
    const receipts = (await db.query<{ receipt_no: number; accepted_qty: number; damaged_qty: number; shortage_qty: number; mismatch_qty: number; final: boolean; discrepancy_ids: string[]; name: string | null; received_at: string }>(
      `SELECT r.receipt_no, r.accepted_qty, r.damaged_qty, r.shortage_qty, r.mismatch_qty, r.final, r.discrepancy_ids, u.name, r.received_at FROM receipts r LEFT JOIN users u ON u.user_id = r.received_by
        WHERE r.shipment_id = $1 ORDER BY r.receipt_no`, [s.shipmentId])).rows;
    res.json({ ...s, serials: supplierSideOnly(req.gp2!) ? [] : await shipmentSerials(db, s.shipmentId),
      receipts: receipts.map(r => ({ receiptNo: r.receipt_no, accepted: r.accepted_qty, damaged: r.damaged_qty, shortage: r.shortage_qty, mismatch: r.mismatch_qty, final: r.final,
        discrepancyIds: r.discrepancy_ids, receivedBy: r.name, receivedAt: iso(r.received_at) })),
      nextReceiptNo: (receipts.at(-1)?.receipt_no ?? 0) + 1 });
  }));

  /**
   * Body: acceptedQty, damagedQty, shortageQty, final, and for a serialized part acceptedSerials, damagedSerials,
   * missingSerials (listed in the shipment, not there) and presentedUnknownSerials (there, not listed: mismatchQty is
   * their count, CR-24). With final, every unit not counted is short and missingSerials defaults to the rest of the list.
   */
  router.post('/ops/inbound-shipments/:id/receipts', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const shipmentId = String(req.params.id);
    const s = (await db.query<ReceiptShipment>(
      `SELECT shipment_id, part_id, serialized, awaiting_qty FROM gp2_shipments WHERE shipment_id = $1 AND direction = 'inbound'`, [shipmentId])).rows[0];
    if (!s) fail(404, 'NOT_FOUND', 'Not found');
    const r = await receiptArgs(c, body(req), s!);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'ReceiveSupply', lane: s!.part_id, refType: 'shp', refId: shipmentId, identity: identity('wq-warehouse'), createdStatus: 201,
      http: http(req, '/ops/inbound-shipments/:id/receipts'), ledgerArgs: r.ledgerArgs, tx1: r.tx1(req.gp2!.id)
    });
  }));

  // ---- Discrepancies (CC-24 inbound) -------------------------------------------------------------------------------
  router.get('/ops/discrepancies', roles('Management', 'Warehouse', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const args: unknown[] = []; let where = supplierSideOnly(req.gp2!) ? " AND d.direction = 'inbound'" : '';
    if (typeof req.query.direction === 'string') { args.push(req.query.direction); where += ` AND d.direction = $${args.length}`; }
    if (req.query.status === 'open') where += " AND d.status <> 'Resolved'";
    else if (typeof req.query.status === 'string') { args.push(req.query.status); where += ` AND d.status = $${args.length}`; }
    const items = await discrepancyRows(db, where, args);
    res.json({ items, truncated: items.length === 500 });
  }));

  router.get('/ops/discrepancies/:id', roles('Management', 'Warehouse', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const [d] = await discrepancyRows(db, 'AND d.discrepancy_id = $1', [String(req.params.id)]);
    const inboundOnly = supplierSideOnly(req.gp2!);
    if (!d || (inboundOnly && d.direction !== 'inbound')) fail(404, 'NOT_FOUND', 'Not found');
    const v = (await db.query<{ value: { expectedSids?: string[]; presentedSids?: string[]; resolutions?: { resolution: string; qty: number; sids?: string[]; by: string; at: string }[] } }>(
      `SELECT value FROM ledger_state WHERE object_type = 'dsc' AND attributes = ARRAY[$1]::text[] AND deleted_at IS NULL`, [d.discrepancyId])).rows[0]?.value ?? {};
    const names = async (sids: string[]) => sids.length ? (await db.query<{ sid: string; serial_no: string }>('SELECT sid, serial_no FROM serial_numbers WHERE sid = ANY($1)', [sids])).rows : [];
    const all = await names([...(v.expectedSids ?? []), ...(v.presentedSids ?? []), ...(v.resolutions ?? []).flatMap(r => r.sids ?? [])]);
    const no = (sid: string) => all.find(x => x.sid === sid)?.serial_no ?? null;
    const resolvedSids = new Set((v.resolutions ?? []).flatMap(r => r.sids ?? []));
    const users = new Map((await db.query<{ user_id: string; name: string }>('SELECT user_id, name FROM users WHERE user_id = ANY($1)', [(v.resolutions ?? []).map(r => r.by)])).rows.map(u => [u.user_id, u.name]));
    const texts = (await db.query<{ field: string; text: string }>(`SELECT field, text FROM gp2_content WHERE ref_type = 'dsc' AND ref_id = $1 ORDER BY created_at`, [d.discrepancyId])).rows;
    res.json({ ...d, reason: texts.find(t => t.field === 'reason')?.text ?? null,
      expectedSerials: (inboundOnly ? [] : v.expectedSids ?? []).map(sid => ({ serialNo: no(sid), resolved: resolvedSids.has(sid) })),
      presentedSerials: (inboundOnly ? [] : v.presentedSids ?? []).map(sid => ({ serialNo: no(sid) })),
      resolutions: (v.resolutions ?? []).map(r => ({ resolution: r.resolution, qty: r.qty, serials: inboundOnly ? [] : (r.sids ?? []).map(no), by: users.get(r.by) ?? r.by, at: r.at })),
      allowedResolutions: d.direction === 'inbound' ? ['Found', 'Replace', 'CloseShort'] : ['Found', 'Reissue', 'Settle'] });
  }));

  router.post('/ops/discrepancies/:id/resolution', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    const d = (await db.query<{ discrepancy_id: string; type: string; part_id: string }>('SELECT discrepancy_id, type, part_id FROM discrepancies WHERE discrepancy_id = $1', [String(req.params.id)])).rows[0];
    if (!d) fail(404, 'NOT_FOUND', 'Not found');
    if (!['Found', 'Replace', 'CloseShort', 'Reissue', 'Settle'].includes(String(b.resolution))) fail(400, 'VALIDATION_FAILED', 'resolution must be Found, Replace, CloseShort, Reissue or Settle', { field: 'resolution' });
    const quantity = qty(b.qty, 'qty', fail);
    const min = await minReason();
    const decision = text(b, 'decision', { min }, fail)!;
    // Damaged units leave quarantine only with a disposition note, except Found (FDP-06)
    const disposition = text(b, 'disposition', { min, optional: !(d!.type === 'Damaged' && b.resolution !== 'Found') }, fail);
    const serials = serialList(b.serials, 'serials');
    const sids = serials.length ? serials.map(n => serialId(pepper(), d!.part_id, n)) : undefined;
    // FDP-07: an outbound Reissue may raise a shortfall need for what stock cannot cover; its id is drawn here
    const needId = b.resolution === 'Reissue' ? await seqId(db, 'gp2_need_seq', 'PN') : undefined;
    const decisionCommitment = protectText(decision);
    const dispositionCommitment = protectText(disposition);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'ResolveDiscrepancy', lane: d!.part_id, refType: 'dsc', refId: d!.discrepancy_id, identity: identity('wq-management'),
      http: http(req, '/ops/discrepancies/:id/resolution'),
      ledgerArgs: { discrepancyId: d!.discrepancy_id, resolution: b.resolution, qty: quantity, ...(sids ? { sids } : {}), ...(needId ? { needId } : {}), decisionHash: decisionCommitment!.hash, ...(disposition ? { dispositionHash: dispositionCommitment!.hash } : {}) },
      tx1: content('dsc', d!.discrepancy_id, req.gp2!.id, [{ field: 'decision', text: decision, commitment: decisionCommitment }, { field: 'disposition', text: disposition, commitment: dispositionCommitment }])
    });
  }));

  // ---- Supplier portal (CC-17, CC-18) --------------------------------------------------------------------------
  const ownPo = async (req: Req) => {
    const o = await loadPo(String(req.params.id));
    if (!o || o.supplier_id !== supplierOf(req)) fail(404, 'NOT_FOUND', 'Not found');      // another supplier's order is "not found" (CT-17-1)
    return o!;
  };
  const supplierIdentity = async (supplierId: string) => {
    const s = (await db.query<{ fabric_identity: string }>('SELECT fabric_identity FROM suppliers WHERE supplier_id = $1', [supplierId])).rows[0];
    return identity(s?.fabric_identity ?? `wq-supplier-${supplierId}`);
  };

  router.get('/supplier/purchase-orders', roles('Supplier'), wrap(async (req, res) => {
    const rows = (await db.query<PoRow>(`${PO_SELECT} WHERE o.supplier_id = $1 ORDER BY o.issued_at DESC LIMIT 500`, [supplierOf(req)])).rows;
    res.json({ items: rows.map(o => { const { issuedBy: _i, ...dto } = poDto(o); return dto; }), truncated: rows.length === 500 });
  }));

  router.get('/supplier/purchase-orders/:id', roles('Supplier'), wrap(async (req, res) => {
    const o = await ownPo(req);
    const { issuedBy: _i, ...dto } = poDto(o);
    // the supplier sees its order, its shipments and the discrepancies on them, never the needs or the requests behind them
    res.json({ ...dto, ...await poDates(db, o, false), ...await poWithdrawals(db, o, false), shipments: await inboundShipments(db, 'AND s.po_id = $1', [o.po_id]), discrepancies: (await discrepancyRows(db, 'AND d.po_id = $1', [o.po_id])).map(({ requestId: _r, ...x }) => x) });
  }));

  router.post('/supplier/purchase-orders/:id/response', roles('Supplier'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    if (typeof b.accept !== 'boolean') fail(400, 'VALIDATION_FAILED', 'accept must be true or false', { field: 'accept' });
    if (b.expectedDate !== undefined) calendarDate(b.expectedDate, 'expectedDate');
    const reason = text(b, 'reason', { min: await minReason(), optional: b.accept === true }, fail);
    const o = await ownPo(req);
    const reasonCommitment = protectText(reason);
    await op(req, res, 'supplier', {
      userId: req.gp2!.id, portal: 'supplier', idempotencyKey: key, kind: 'RespondToPurchaseOrder', lane: o.part_id, refType: 'po', refId: o.po_id, identity: await supplierIdentity(o.supplier_id),
      http: http(req, '/supplier/purchase-orders/:id/response'),
      ledgerArgs: { poId: o.po_id, accept: b.accept, ...(b.expectedDate ? { expectedDate: b.expectedDate } : {}), ...(!b.accept && reason ? { declineReasonHash: reasonCommitment!.hash } : {}) },
      tx1: content('po', o.po_id, req.gp2!.id, [{ field: b.accept ? 'acceptance' : 'decline_reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  /** Body: proposedDate, reason. The order's date stays until Procurement approves (FR-PR-05). */
  router.post('/supplier/purchase-orders/:id/date-proposal', roles('Supplier'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    const proposedDate = calendarDate(b.proposedDate, 'proposedDate');
    const reason = text(b, 'reason', { min: await minReason() }, fail)!;
    const o = await ownPo(req);
    const reasonCommitment = protectText(reason);
    await op(req, res, 'supplier', {
      userId: req.gp2!.id, portal: 'supplier', idempotencyKey: key, kind: 'ProposeDeliveryDate', refType: 'po', refId: o.po_id, identity: await supplierIdentity(o.supplier_id),
      http: http(req, '/supplier/purchase-orders/:id/date-proposal'),
      ledgerArgs: { poId: o.po_id, proposedDate, reasonHash: reasonCommitment!.hash },
      tx1: content('po', o.po_id, req.gp2!.id, [{ field: 'date_reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  router.post('/supplier/purchase-orders/:id/shipments', roles('Supplier'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = body(req);
    const quantity = qty(b.qty, 'qty', fail);
    const o = await ownPo(req);
    let sids: string[] | undefined; let serials: string[] = [];
    if (o.serialized) {
      serials = serialList(b.serials, 'serials', false);
      if (serials.length !== quantity) fail(422, 'SERIAL_COUNT_MISMATCH', `A serialized part needs exactly ${quantity} serial numbers`, { field: 'serials' });
      const p = pepper();
      sids = serials.map(n => serialId(p, o.part_id, n));
    } else if (b.serials !== undefined) fail(400, 'VALIDATION_FAILED', 'This part is not serialized', { field: 'serials' });
    const shipmentId = await seqId(db, 'gp2_shipment_seq', 'SH');
    await op(req, res, 'supplier', {
      userId: req.gp2!.id, portal: 'supplier', idempotencyKey: key, kind: 'ShipPurchaseOrder', lane: o.part_id, refType: 'shp', refId: shipmentId, identity: await supplierIdentity(o.supplier_id), createdStatus: 201,
      http: http(req, '/supplier/purchase-orders/:id/shipments'),
      ledgerArgs: { poId: o.po_id, shipmentId, qty: quantity, ...(sids ? { sids, serialListHash: sidListHash(sids) } : {}) },
      // new serial numbers are registered off-chain with the operation; the chaincode refuses one that already exists (DuplicateSerial)
      tx1: async (q, operationId) => {
        for (let i = 0; i < serials.length; i++) await q.query('INSERT INTO serial_numbers (sid, part_id, serial_no, operation_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [sids![i], o.part_id, serials[i], operationId]);
      }
    });
  }));

  router.get('/supplier/shipments', roles('Supplier'), wrap(async (req, res) => {
    const items = await inboundShipments(db, 'AND s.from_ref = $1', [supplierOf(req)]);
    res.json({ items, truncated: items.length === 500 });
  }));

  router.get('/supplier/shipments/:id', roles('Supplier'), wrap(async (req, res) => {
    const [s] = await inboundShipments(db, 'AND s.shipment_id = $1 AND s.from_ref = $2', [String(req.params.id), supplierOf(req)]);
    if (!s) fail(404, 'NOT_FOUND', 'Not found');
    res.json({ ...s, serials: await shipmentSerials(db, s.shipmentId) });
  }));

  router.get('/supplier/discrepancies', roles('Supplier'), wrap(async (req, res) => {
    res.json({ items: (await discrepancyRows(db, "AND d.direction = 'inbound' AND o.supplier_id = $1", [supplierOf(req)])).map(({ requestId: _r, ...x }) => x) });
  }));
}
