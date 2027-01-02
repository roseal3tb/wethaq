/**
 * Phase 01 routes: Request & Approval (P1-05, P1-10, P1-12; API Design V1.1 §3.1-3.2, FDP-08, FDP-09).
 *
 * Unit portal (Requester; Receiver reads)
 *   GET  /unit/catalog                                parts the unit may request, quota left this month
 *   GET  /unit/reason-codes
 *   GET  /unit/requests, /unit/requests/{id}           own unit only (another unit's request is 404)
 *   POST /unit/requests                                CC-05 SubmitRequest                       201
 *   POST /unit/requests/{id}/cancel                    CC-08 CancelRequest (before approval)     200
 *   POST /unit/requests/{id}/cancellation-requests     CC-09 RequestCancellation                 201
 *   GET  /unit/requests/{id}/verify                    the ledger's request against the projection and the reason text
 * Operations portal
 *   Management: GET /ops/requests, /ops/requests/{id}, /ops/requests/{id}/review, /ops/requests/{id}/verify;
 *   Management, Auditor: GET /ops/audit/objects/req/{id}/history (F-02, from the ledger only);
 *               POST /ops/requests/{id}/approval (CC-06), /rejection (CC-07), /cancellation-decision (CC-10);
 *               GET /ops/policies, PUT /ops/policies/{unitId}/{partId} (CC-01); PUT /ops/ledger-config/{key} (CC-02);
 *               GET/PUT /ops/settings[/{key}]; GET/POST/PATCH /ops/reason-codes[/{code}] (OFF + audit)
 *   Warehouse:  POST /ops/inventory/opening-stock (CC-03); inventory, fulfilment queue and shipments are in phase02Routes.ts
 *   Operations roles read /ops/purchase-needs.
 * The API checks input, role and scope only; every business rule is the chaincode's and is recorded (API Design §2.6).
 */
import { protectText, textCommitmentHash, type TextCommitment } from './textCommitment.js';
import { createHmac } from 'node:crypto';
import type { Router, Request, Response, NextFunction } from 'express';
import type { Db, Queryable } from '../db.js';
import { audit } from '../services/audit.js';
import { sha256 } from '../../../chaincode/shipment/src/supply/canonical.js';
import { riyadhMonth } from '../../../chaincode/shipment/src/supply/time.js';
import type { RoleIdentity, SupplyLedger } from './ledger.js';
import { runOperation, view, type Deps, type Portal } from './operations.js';
import { seqId } from './ids.js';
import { decodeCursor, HISTORY_MAX_LIMIT, HistoryCursorError, requestHistory } from './ledgerHistory.js';
import { EndorseError, LedgerUnavailable } from './ledger.js';
import { compareRequest, type FieldCheck } from './projection.js';
import { readCheckpoint } from './projector.js';

export type Role = 'Requester' | 'Receiver' | 'Management' | 'Warehouse' | 'Procurement' | 'Admin' | 'Auditor' | 'Supplier' | 'Delivery';
export interface User { id: string; name: string; portal: Portal; roles: Role[]; scope: { unit?: string } }
export type Req = Request & { gp2?: User; requestId?: string };
type Handler = (req: Req, res: Response) => Promise<unknown>;
type Mw = (req: Request, res: Response, next: NextFunction) => void;

export interface Phase01Context {
  db: Db;
  ledger: SupplyLedger | null;
  identities: Map<string, RoleIdentity>;
  deps(): Deps;
  wrap(fn: Handler): Mw;
  roles(...allowed: Role[]): Mw;
  idempotencyKey(req: Request): string;
  sendOperation(req: Req, res: Response, portal: Portal, r: { status: number; replayed: boolean; operation: ReturnType<typeof view> }): unknown;
  fail(status: number, code: string, message: string, extra?: Record<string, unknown>): never;
  /** Secret for serial ids (SERIAL_PEPPER); null when not configured. */
  serialPepper: string | null;
}

export const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QTY = 1_000_000;

export async function setting<T>(q: Queryable, key: string, fallback: T): Promise<T> {
  const r = (await q.query<{ value: T }>('SELECT value FROM app_settings WHERE key = $1', [key])).rows[0];
  return r ? r.value : fallback;
}

/** sid = HMAC-SHA-256(pepper, partId || serialNo) (Chaincode Design §2.11). The number itself never reaches the ledger. */
export const serialId = (pepper: string, partId: string, serialNo: string) => createHmac('sha256', pepper).update(`${partId}\u001f${serialNo}`, 'utf8').digest('hex');

/** The request as the portals show it (API Design §3.1: status, pendingAction, quantities, timeline). */
export interface RequestRow {
  request_id: string; part_id: string; part_name: string; location_id: string; unit_name: string; warehouse_id: string; requested_qty: number; approved_qty: number | null;
  priority: string; reason: string | null; reason_code: string; reason_label?: string | null; reason_hash: string; status: string; pending_action: string | null; pending_cancel_qty: number | null;
  requested_by: string; requested_by_name: string; requested_at: string; decided_by: string | null; decided_by_name: string | null; approved_at: string | null;
  approval_seq: string | null; approval_month: string | null; unallocated_qty: number; reserved_qty: number; in_transit_qty: number; disputed_qty: number;
  received_qty: number; settled_qty: number; cancelled_qty: number; repeat_warning_required: boolean | null; repeat_warning_acknowledged: boolean | null;
  ledger_block: string; ledger_tx_index: number; request_group_id: string | null;
}
export const REQUEST_SELECT = `SELECT r.request_id, r.part_id, p.name AS part_name, r.location_id, l.name AS unit_name, r.warehouse_id, r.requested_qty, r.approved_qty, r.priority, r.reason,
    r.reason_code, rc.label_en AS reason_label, r.reason_hash, r.status, r.pending_action, r.pending_cancel_qty, r.requested_by, u.name AS requested_by_name, r.requested_at, r.decided_by, d.name AS decided_by_name,
    r.approved_at, r.approval_seq, r.approval_month, r.unallocated_qty, r.reserved_qty, r.in_transit_qty, r.disputed_qty, r.received_qty, r.settled_qty, r.cancelled_qty,
    r.repeat_warning_required, r.repeat_warning_acknowledged, r.ledger_block, r.ledger_tx_index, r.request_group_id
  FROM supply_requests r JOIN parts p ON p.part_id = r.part_id JOIN locations l ON l.location_id = r.location_id
  LEFT JOIN users u ON u.user_id = r.requested_by LEFT JOIN users d ON d.user_id = r.decided_by
  LEFT JOIN reason_codes rc ON rc.code = r.reason_code
  WHERE r.ledger_kind = 'supply'`;

export function requestDto(r: RequestRow) {
  return {
    requestId: r.request_id, requestGroupId: r.request_group_id ?? undefined, partId: r.part_id, partName: r.part_name, unitId: r.location_id, unitName: r.unit_name, warehouseId: r.warehouse_id,
    requestedQty: r.requested_qty, approvedQty: r.approved_qty, priority: r.priority, reasonCode: r.reason_code, reasonLabel: r.reason_label ?? null, reason: r.reason, status: r.status,
    pendingAction: r.pending_action ?? undefined, pendingCancelQty: r.pending_cancel_qty ?? undefined,
    quantities: r.approved_qty === null ? null : {
      unallocated: r.unallocated_qty, reserved: r.reserved_qty, inTransit: r.in_transit_qty, disputed: r.disputed_qty, received: r.received_qty, settled: r.settled_qty, cancelled: r.cancelled_qty
    },
    requestedBy: { id: r.requested_by, name: r.requested_by_name }, requestedAt: new Date(r.requested_at).toISOString(),
    decidedBy: r.decided_by ? { id: r.decided_by, name: r.decided_by_name } : null, approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    approvalSeq: r.approval_seq === null ? null : Number(r.approval_seq), quotaMonth: r.approval_month,
    repeatWarning: r.repeat_warning_required === null ? null : { required: r.repeat_warning_required, acknowledged: r.repeat_warning_acknowledged },
    ledger: { block: Number(r.ledger_block), txIndex: r.ledger_tx_index }
  };
}

const KIND_LABEL: Record<string, string> = {
  SubmitRequest: 'Submitted', ApproveRequest: 'Approval', RejectRequest: 'Rejection', CancelRequest: 'Cancelled before approval',
  RequestCancellation: 'Cancellation requested', DecideCancellation: 'Cancellation decision', DispatchShipment: 'Dispatched',
  SettleQuantity: 'Settled', ConfirmReceipt: 'Receipt recorded'
};

/** The request's timeline: every operation on it with its outcome (rejections included, they are on the ledger too). */
/** The outbound shipments of a request (U-03, W-03): newest first. */
export async function requestShipments(q: Queryable, requestId: string) {
  const rows = (await q.query<{ shipment_id: string; shipped_qty: number; accepted_qty: number; rejected_qty: number; short_declared_qty: number; awaiting_qty: number; status: string; carrier_id: string | null; serialized: boolean; dispatched_at: string }>(
    `SELECT shipment_id, shipped_qty, accepted_qty, rejected_qty, short_declared_qty, awaiting_qty, status, carrier_id, serialized, dispatched_at FROM gp2_shipments
      WHERE request_id = $1 AND direction = 'outbound' ORDER BY dispatched_at DESC, shipment_id DESC`, [requestId])).rows;
  return rows.map(r => ({ shipmentId: r.shipment_id, shipped: r.shipped_qty, accepted: r.accepted_qty, rejected: r.rejected_qty, shortDeclared: r.short_declared_qty,
    awaiting: r.awaiting_qty, status: r.status, carrierId: r.carrier_id, serialized: r.serialized, dispatchedAt: new Date(r.dispatched_at).toISOString() }));
}

async function timeline(q: Queryable, requestId: string) {
  const rows = (await q.query<{ operation_id: string; kind: string; state: string; rule: string | null; created_at: string; resolved_at: string | null; name: string; result: Record<string, unknown> | null }>(
    `SELECT o.operation_id, o.kind, o.state, o.rule, o.created_at, o.resolved_at, u.name, o.result FROM operations o JOIN users u ON u.user_id = o.user_id
      WHERE (o.ref_type = 'req' AND o.ref_id = $1) OR (o.kind = 'DispatchShipment' AND o.ledger_args->>'requestId' = $1)
        OR (o.kind = 'ConfirmReceipt' AND o.ref_type = 'shp' AND EXISTS
          (SELECT 1 FROM gp2_shipments s WHERE s.shipment_id = o.ref_id AND s.direction = 'outbound' AND s.request_id = $1))
      ORDER BY COALESCE(o.resolved_at, o.created_at), o.operation_id`, [requestId])).rows;
  return rows.map(r => ({ operationId: r.operation_id, step: KIND_LABEL[r.kind] ?? r.kind, kind: r.kind, state: r.state, rule: r.rule ?? undefined, by: r.name,
    at: new Date(r.resolved_at ?? r.created_at).toISOString(), result: r.state === 'committed' ? r.result ?? undefined : undefined }));
}

/**
 * The requests an Operations role may read (Baseline V1.3 5.2, WA-08): Management and Auditor every one, Warehouse those
 * with an approved quantity, Procurement those a purchase need came from. The chaincode applies the same rows (access.ts).
 */
export function requestScope(user: User): string {
  if (user.roles.some(r => r === 'Management' || r === 'Auditor')) return '';
  if (user.roles.includes('Warehouse')) return 'AND r.approved_qty IS NOT NULL';
  if (user.roles.includes('Procurement')) return 'AND EXISTS (SELECT 1 FROM purchase_needs pn WHERE pn.request_id = r.request_id)';
  return 'AND false';
}
/** Procurement reads the supplier's side only: no outbound shipments or discrepancies, and no serial numbers (Baseline V1.3 5.2). */
export const supplierSideOnly = (user: User) => user.roles.includes('Procurement');

export async function loadRequest(q: Queryable, id: string, scope = ''): Promise<RequestRow | undefined> {
  return (await q.query<RequestRow>(`${REQUEST_SELECT} ${scope} AND r.request_id = $1`, [id])).rows[0];
}

/** F-06: the chaincode's conditions for CC-16 "Covered" (phase03.ts), as the projection shows them now; the ledger checks again. */
export function closableAsCovered(source: string, status: string, unordered: number, uncovered: number | null): boolean {
  return source === 'shortfall' && ['Approved', 'Partially Ordered'].includes(status) && unordered > 0 && uncovered === 0;
}

/**
 * Repeat warning (FR-RQ-05, BR-04, CR-12). Calculated here, in the API, and nowhere else: the chaincode only receives the
 * result (repeatWarningRequired) and enforces that a required warning carries an acknowledgement and a reason hash.
 * Counted: another request of the same unit for the same part, not Rejected or Cancelled, requested no later than this
 * request and no earlier than asOf minus repeat_warning_days (inclusive). asOf is the database's now() at the moment of
 * the call (review screen, and again at approval); tests pass a fixed time.
 */
export async function repeatWarning(q: Queryable, r: { request_id: string; location_id: string; part_id: string; requested_at: string }, asOf: Date | null = null) {
  const days = Number(await setting(q, 'repeat_warning_days', 30));
  const prior = (await q.query<{ request_id: string; requested_at: string; status: string; requested_qty: number }>(
    `SELECT request_id, requested_at, status, requested_qty FROM supply_requests WHERE ledger_kind = 'supply' AND location_id = $1 AND part_id = $2 AND request_id <> $3
       AND status NOT IN ('Rejected', 'Cancelled') AND requested_at >= COALESCE($6::timestamptz, now()) - ($4 || ' days')::interval AND requested_at <= $5 ORDER BY requested_at DESC`,
    [r.location_id, r.part_id, r.request_id, String(days), r.requested_at, asOf ? asOf.toISOString() : null])).rows;
  return { required: prior.length > 0, days, prior: prior.map(p => ({ requestId: p.request_id, requestedAt: new Date(p.requested_at).toISOString(), status: p.status, requestedQty: p.requested_qty })) };
}

/** Validates text kept off-chain; new ledger commitments use a private nonce. */
export function text(body: Record<string, unknown>, field: string, { min, max = 2000, optional = false }: { min: number; max?: number; optional?: boolean }, fail: Phase01Context['fail']): string | undefined {
  const v = body[field];
  if (v === undefined || v === null || v === '') { if (optional) return undefined; fail(422, 'REASON_TOO_SHORT', `${field} is required (at least ${min} characters)`, { field, min }); }
  if (typeof v !== 'string') fail(400, 'VALIDATION_FAILED', `${field} must be text`, { field });
  const t = (v as string).trim();
  if (t.length < min) fail(422, 'REASON_TOO_SHORT', `${field} must have at least ${min} characters`, { field, min });
  if (t.length > max) fail(400, 'VALIDATION_FAILED', `${field} must have at most ${max} characters`, { field });
  return t;
}
export function qty(v: unknown, field: string, fail: Phase01Context['fail'], min = 1): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > MAX_QTY) fail(400, 'VALIDATION_FAILED', `${field} must be a whole number from ${min} to ${MAX_QTY}`, { field });
  return v as number;
}
export const content = (refType: string, refId: string, userId: string, items: { field: string; text?: string; commitment?: TextCommitment }[]) => async (q: Queryable, operationId: string) => {
  for (const i of items) if (i.text !== undefined) {
    const nonce = i.commitment?.nonce ?? null;
    const hash = textCommitmentHash(i.text, nonce);
    if (i.commitment && hash !== i.commitment.hash) throw new Error('Text commitment does not match its text');
    await q.query('INSERT INTO gp2_content (ref_type, ref_id, field, operation_id, text, text_hash, created_by, commitment_nonce) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [refType, refId, i.field, operationId, i.text, hash, userId, nonce]);
  }
};

export function phase01Routes(router: Router, c: Phase01Context) {
  const { db, wrap, roles, fail } = c;
  const identity = (name: string) => { if (!c.identities.has(name)) fail(503, 'LEDGER_UNAVAILABLE', `The ledger identity ${name} is not configured`); return name; };
  const op = async (req: Req, res: Response, portal: Portal, r: Parameters<typeof runOperation>[1]) => c.sendOperation(req, res, portal, await runOperation(c.deps(), r));
  const http = (req: Req, route: string) => ({ method: req.method, route: `/api/v1${route}`, params: Object.fromEntries(Object.entries(req.params).map(([k, v]) => [k, String(v)])), body: req.body ?? {} });

  // ---- Unit portal --------------------------------------------------------------------------------------------
  router.get('/unit/catalog', roles('Requester'), wrap(async (req, res) => {
    const unit = req.gp2!.scope.unit!;
    const month = riyadhMonth(Date.now());
    const rows = (await db.query<{ part_id: string; name: string; criticality: string; serialized: boolean; authorized: boolean; monthly_quota: number; valid_from: string; valid_to: string | null; used: number }>(
      `SELECT p.part_id, p.name, p.criticality, p.serialized, pol.authorized, pol.monthly_quota, pol.valid_from::text, pol.valid_to::text,
              COALESCE(q.approved_qty - q.released_qty, 0)::int AS used
         FROM policies pol JOIN parts p ON p.part_id = pol.part_id
         LEFT JOIN quota_usage q ON q.unit_location_id = pol.unit_location_id AND q.part_id = pol.part_id AND q.month = $2
        WHERE pol.unit_location_id = $1 AND pol.authorized AND pol.valid_from <= (now() AT TIME ZONE 'Asia/Riyadh')::date
          AND (pol.valid_to IS NULL OR pol.valid_to >= (now() AT TIME ZONE 'Asia/Riyadh')::date) ORDER BY p.part_id`, [unit, month])).rows;
    res.json({ unitId: unit, quotaMonth: month, items: rows.map(r => ({ partId: r.part_id, name: r.name, criticality: r.criticality, serialized: r.serialized,
      monthlyQuota: r.monthly_quota, usedThisMonth: r.used, remainingThisMonth: Math.max(0, r.monthly_quota - r.used), validFrom: r.valid_from, validTo: r.valid_to })) });
  }));

  router.get('/unit/reason-codes', roles('Requester'), wrap(async (_req, res) => {
    const rows = (await db.query<{ code: string; label_en: string; label_ar: string }>('SELECT code, label_en, label_ar FROM reason_codes WHERE active ORDER BY code')).rows;
    res.json({ minReasonChars: Number(await setting(db, 'min_reason_chars', 15)), items: rows.map(r => ({ code: r.code, label: r.label_en, labelAr: r.label_ar })) });
  }));

  router.get('/unit/profile', roles('Requester', 'Receiver'), wrap(async (req, res) => {
    const row = (await db.query<{ location_id: string; name: string }>(
      'SELECT location_id, name FROM locations WHERE location_id = $1', [req.gp2!.scope.unit])).rows[0];
    if (!row) fail(404, 'NOT_FOUND', 'Not found');
    res.json({ unitId: row!.location_id, name: row!.name, locationName: row!.name });
  }));

  router.get('/unit/requests', roles('Requester', 'Receiver'), wrap(async (req, res) => {
    const rows = (await db.query<RequestRow>(`${REQUEST_SELECT} AND r.location_id = $1 ORDER BY r.requested_at DESC LIMIT 200`, [req.gp2!.scope.unit])).rows;
    res.json({ items: rows.map(requestDto), truncated: rows.length === 200 });
  }));

  const ownRequest = async (req: Req) => {
    const r = await loadRequest(db, String(req.params.id));
    if (!r || r.location_id !== req.gp2!.scope.unit) fail(404, 'NOT_FOUND', 'Not found');
    return r!;
  };

  router.get('/unit/requests/:id', roles('Requester', 'Receiver'), wrap(async (req, res) => {
    const r = await ownRequest(req);
    const orders = (await db.query<{ po_id: string; status: string; expected_date: string | null }>(
      `SELECT DISTINCT o.po_id, o.status,
          CASE WHEN o.supplier_accepted AND EXISTS (
            SELECT 1 FROM operations op WHERE op.kind = 'RespondToPurchaseOrder' AND op.ref_type = 'po' AND op.ref_id = o.po_id
              AND op.state = 'committed' AND op.ledger_args->>'accept' = 'true' AND op.ledger_args ? 'expectedDate'
          ) OR o.date_history @> '[{"outcome": "Approved"}]' THEN o.expected_date::text ELSE NULL END AS expected_date
        FROM purchase_needs n JOIN purchase_order_needs l ON l.need_id = n.need_id
        JOIN purchase_orders o ON o.po_id = l.po_id
        WHERE n.request_id = $1 ORDER BY o.po_id`, [r.request_id])).rows;
    res.json({ ...requestDto(r), timeline: await timeline(db, r.request_id), shipments: await requestShipments(db, r.request_id),
      purchaseOrders: orders.map(o => ({ poId: o.po_id, status: o.status, expectedDate: o.expected_date })) });
  }));

  router.post('/unit/requests', roles('Requester'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const user = req.gp2!; const unit = user.scope.unit!;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.partId !== 'string' || !ID.test(b.partId)) fail(400, 'VALIDATION_FAILED', 'partId is required', { field: 'partId' });
    const requestedQty = qty(b.quantity, 'quantity', fail);
    if (!['Routine', 'Urgent'].includes(String(b.priority))) fail(400, 'VALIDATION_FAILED', 'priority must be Routine or Urgent', { field: 'priority' });
    if (b.requestGroupId !== undefined && (typeof b.requestGroupId !== 'string' || !ID.test(b.requestGroupId))) fail(400, 'VALIDATION_FAILED', 'requestGroupId must be an identifier', { field: 'requestGroupId' });
    const code = (await db.query('SELECT 1 FROM reason_codes WHERE code = $1 AND active', [b.reasonCode])).rows.length;
    if (!code) fail(400, 'VALIDATION_FAILED', 'reasonCode must be an active reason code', { field: 'reasonCode' });
    if (!(await db.query('SELECT 1 FROM parts WHERE part_id = $1', [b.partId])).rows.length) fail(400, 'VALIDATION_FAILED', 'Unknown part', { field: 'partId' });
    const reason = text(b, 'reason', { min: Number(await setting(db, 'min_reason_chars', 15)) }, fail)!;
    // A replay with the same key finds the first operation; the number drawn here is then unused (a gap, never a duplicate).
    const requestId = await seqId(db, 'gp2_request_seq', 'RQ');
    const reasonCommitment = protectText(reason);
    await op(req, res, 'unit', {
      userId: user.id, portal: 'unit', idempotencyKey: key, kind: 'SubmitRequest', refType: 'req', refId: requestId, identity: identity(`wq-requester-${unit}`), createdStatus: 201,
      http: http(req, '/unit/requests'),
      ledgerArgs: { requestId, ...(b.requestGroupId ? { requestGroupId: b.requestGroupId } : {}), unitId: unit, partId: b.partId, requestedQty, priority: b.priority, reasonCode: b.reasonCode, reasonHash: reasonCommitment!.hash },
      tx1: content('req', requestId, user.id, [{ field: 'reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  router.post('/unit/requests/:id/cancel', roles('Requester'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const r = await ownRequest(req);
    const reason = text(req.body ?? {}, 'reason', { min: Number(await setting(db, 'min_reason_chars', 15)) }, fail)!;
    const reasonCommitment = protectText(reason);
    await op(req, res, 'unit', {
      userId: req.gp2!.id, portal: 'unit', idempotencyKey: key, kind: 'CancelRequest', refType: 'req', refId: r.request_id, identity: identity(`wq-requester-${r.location_id}`),
      http: http(req, '/unit/requests/:id/cancel'), ledgerArgs: { requestId: r.request_id, reasonHash: reasonCommitment!.hash },
      tx1: content('req', r.request_id, req.gp2!.id, [{ field: 'cancel_reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  router.post('/unit/requests/:id/cancellation-requests', roles('Requester'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const r = await ownRequest(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const quantity = qty(b.quantity, 'quantity', fail);
    const reason = text(b, 'reason', { min: Number(await setting(db, 'min_reason_chars', 15)) }, fail)!;
    const reasonCommitment = protectText(reason);
    await op(req, res, 'unit', {
      userId: req.gp2!.id, portal: 'unit', idempotencyKey: key, kind: 'RequestCancellation', refType: 'req', refId: r.request_id, identity: identity(`wq-requester-${r.location_id}`), createdStatus: 201,
      http: http(req, '/unit/requests/:id/cancellation-requests'), ledgerArgs: { requestId: r.request_id, qty: quantity, reasonHash: reasonCommitment!.hash },
      tx1: content('req', r.request_id, req.gp2!.id, [{ field: 'cancellation_reason', text: reason, commitment: reasonCommitment }])
    });
  }));

  // ---- Operations portal: Management --------------------------------------------------------------------------
  router.get('/ops/requests', roles('Management', 'Warehouse', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const f = req.query;
    const where: string[] = []; const args: unknown[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
    if (typeof f.status === 'string' && f.status) add('r.status = ANY(?)', f.status.split(','));
    if (typeof f.unitId === 'string' && f.unitId) add('r.location_id = ?', f.unitId);
    if (typeof f.partId === 'string' && f.partId) add('r.part_id = ?', f.partId);
    if (typeof f.from === 'string' && DATE.test(f.from)) add('r.requested_at >= ?::date', f.from);
    if (typeof f.to === 'string' && DATE.test(f.to)) add("r.requested_at < ?::date + interval '1 day'", f.to);
    if (f.pendingAction === 'true') where.push('r.pending_action IS NOT NULL');
    const rows = (await db.query<RequestRow>(`${REQUEST_SELECT} ${requestScope(req.gp2!)} ${where.map(w => `AND ${w}`).join(' ')} ORDER BY r.requested_at DESC LIMIT 500`, args)).rows;
    res.json({ items: rows.map(requestDto), truncated: rows.length === 500 });
  }));

  const anyRequest = async (req: Req) => { const r = await loadRequest(db, String(req.params.id), requestScope(req.gp2!)); if (!r) fail(404, 'NOT_FOUND', 'Not found'); return r!; };

  router.get('/ops/requests/:id', roles('Management', 'Warehouse', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const r = await anyRequest(req);
    const steps = await timeline(db, r.request_id);
    if (supplierSideOnly(req.gp2!)) return res.json({ ...requestDto(r), timeline: steps.filter(t => !['DispatchShipment', 'ConfirmReceipt'].includes(t.kind)), shipments: [] });
    res.json({ ...requestDto(r), timeline: steps, shipments: await requestShipments(db, r.request_id) });
  }));

  /**
   * Review (FR-RQ-05, FR-RQ-07): what Management needs to decide, as information. Every rule is checked again by the
   * chaincode at approval; the repeat warning is evaluated again at approval time (TX1), not taken from here.
   */
  router.get('/ops/requests/:id/review', roles('Management'), wrap(async (req, res) => {
    const r = await anyRequest(req);
    const month = riyadhMonth(Date.now());
    const pol = (await db.query<{ authorized: boolean; monthly_quota: number; valid_from: string; valid_to: string | null; in_force: boolean }>(
      `SELECT authorized, monthly_quota, valid_from::text, valid_to::text, (valid_from <= (now() AT TIME ZONE 'Asia/Riyadh')::date AND (valid_to IS NULL OR valid_to >= (now() AT TIME ZONE 'Asia/Riyadh')::date)) AS in_force
         FROM policies WHERE unit_location_id = $1 AND part_id = $2`, [r.location_id, r.part_id])).rows[0];
    const used = (await db.query<{ n: number }>('SELECT COALESCE(approved_qty - released_qty, 0)::int AS n FROM quota_usage WHERE unit_location_id = $1 AND part_id = $2 AND month = $3', [r.location_id, r.part_id, month])).rows[0]?.n ?? 0;
    const stock = (await db.query<{ on_hand: number; reserved: number; shortfall: number }>('SELECT on_hand, reserved, shortfall FROM gp2_stock WHERE part_id = $1 AND location_id = $2', [r.part_id, r.warehouse_id])).rows[0];
    const waiting = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM fifo_waits WHERE part_id = $1 AND location_id = $2', [r.part_id, r.warehouse_id])).rows[0].n;
    const history = (await db.query<RequestRow>(`${REQUEST_SELECT} AND r.location_id = $1 AND r.part_id = $2 AND r.request_id <> $3 ORDER BY r.requested_at DESC LIMIT 10`, [r.location_id, r.part_id, r.request_id])).rows;
    const warning = await repeatWarning(db, r);
    const remaining = pol ? Math.max(0, pol.monthly_quota - used) : 0;
    const available = stock ? stock.on_hand - stock.reserved : 0;
    const selfReview = r.requested_by === req.gp2!.id;
    res.json({
      request: requestDto(r),
      quota: { month, monthlyQuota: pol?.monthly_quota ?? 0, used, remaining },
      stock: { warehouseId: r.warehouse_id, onHand: stock?.on_hand ?? 0, reserved: stock?.reserved ?? 0, available, waitingRequests: waiting },
      repeatWarning: warning,
      history: history.map(requestDto),
      rules: [
        { rule: 'BR-01 Part authorized for the unit', ok: !!pol?.authorized },
        { rule: 'BR-01 Policy in force today', ok: !!pol?.in_force },
        { rule: 'BR-02 Requested quantity within the quota left this month', ok: r.requested_qty <= remaining, detail: { remaining } },
        { rule: 'BR-06 Reviewer is not the requester', ok: !selfReview },
        { rule: 'BR-07 Stock available to reserve now (otherwise the rest waits, FIFO)', ok: waiting === 0 && available >= r.requested_qty, detail: { available, waitingRequests: waiting }, informational: true },
        { rule: 'FR-RQ-05 No request for this part in the last days', ok: !warning.required, detail: { days: warning.days }, informational: true }
      ]
    });
  }));

  router.post('/ops/requests/:id/approval', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const r = await anyRequest(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const approvedQty = qty(b.approvedQty, 'approvedQty', fail);
    const min = Number(await setting(db, 'min_reason_chars', 15));
    if (approvedQty > r.requested_qty) fail(400, 'VALIDATION_FAILED', `approvedQty must be at most the requested ${r.requested_qty}`, { field: 'approvedQty' });
    const reductionReason = text(b, 'reductionReason', { min, optional: approvedQty === r.requested_qty }, fail);
    // The repeat warning is evaluated now, at approval (CR-12), not taken from the review screen.
    const warning = await repeatWarning(db, r);
    const ack = b.acknowledgeRepeatWarning === true;
    // API Design §3.2: a required warning needs acknowledgement and a reason of min_reason_chars, else 422 with nothing sent.
    const given = typeof b.repeatWarningReason === 'string' ? b.repeatWarningReason.trim() : '';
    if (warning.required && !(ack && given.length >= min)) {
      fail(422, 'REPEAT_WARNING_NOT_ACKNOWLEDGED', `This unit requested ${r.part_id} in the last ${warning.days} days. Acknowledge the warning and give a reason of at least ${min} characters.`, { repeatWarning: warning, min });
    }
    const warningReason = warning.required ? text(b, 'repeatWarningReason', { min }, fail) : undefined;
    const needId = await seqId(db, 'gp2_need_seq', 'PN');
    const reductionReasonCommitment = protectText(reductionReason);
    const warningReasonCommitment = protectText(warningReason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'ApproveRequest', lane: r.part_id, refType: 'req', refId: r.request_id, identity: identity('wq-management'), dated: true,
      http: http(req, '/ops/requests/:id/approval'),
      ledgerArgs: {
        requestId: r.request_id, approvedQty, ...(reductionReason ? { reductionReasonHash: reductionReasonCommitment!.hash } : {}),
        repeatWarningRequired: warning.required, repeatWarningAcknowledged: warning.required && ack, ...(warning.required && warningReason ? { repeatWarningReasonHash: warningReasonCommitment!.hash } : {}),
        shortfallNeedId: needId
      },
      holds: [{ kind: 'quota', partId: r.part_id, locationId: r.location_id, qty: approvedQty }, { kind: 'stock', partId: r.part_id, locationId: r.warehouse_id, qty: approvedQty }],
      tx1: content('req', r.request_id, req.gp2!.id, [{ field: 'reduction_reason', text: reductionReason, commitment: reductionReasonCommitment }, { field: 'repeat_warning_reason', text: warning.required ? warningReason : undefined, commitment: warningReasonCommitment }])
    });
  }));

  router.post('/ops/requests/:id/rejection', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const r = await anyRequest(req);
    const reason = text(req.body ?? {}, 'reason', { min: Number(await setting(db, 'min_reason_chars', 15)) }, fail)!;
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'RejectRequest', refType: 'req', refId: r.request_id, identity: identity('wq-management'),
      http: http(req, '/ops/requests/:id/rejection'), ledgerArgs: { requestId: r.request_id, decisionHash: reasonCommitment!.hash },
      tx1: content('req', r.request_id, req.gp2!.id, [{ field: 'decision', text: reason, commitment: reasonCommitment }])
    });
  }));

  router.post('/ops/requests/:id/cancellation-decision', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const r = await anyRequest(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.approve !== 'boolean') fail(400, 'VALIDATION_FAILED', 'approve must be true or false', { field: 'approve' });
    const reason = text(b, 'reason', { min: Number(await setting(db, 'min_reason_chars', 15)) }, fail)!;
    const reasonCommitment = protectText(reason);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'DecideCancellation', lane: r.part_id, refType: 'req', refId: r.request_id, identity: identity('wq-management'),
      http: http(req, '/ops/requests/:id/cancellation-decision'), ledgerArgs: { requestId: r.request_id, approve: b.approve, decisionHash: reasonCommitment!.hash },
      tx1: content('req', r.request_id, req.gp2!.id, [{ field: 'cancellation_decision', text: reason, commitment: reasonCommitment }])
    });
  }));

  router.get('/ops/policies', roles('Management', 'Auditor'), wrap(async (req, res) => {
    const rows = (await db.query<{ unit_location_id: string; unit_name: string; part_id: string; part_name: string; authorized: boolean; monthly_quota: number; valid_from: string; valid_to: string | null }>(
      `SELECT pol.unit_location_id, l.name AS unit_name, pol.part_id, p.name AS part_name, pol.authorized, pol.monthly_quota, pol.valid_from::text, pol.valid_to::text
         FROM policies pol JOIN locations l ON l.location_id = pol.unit_location_id JOIN parts p ON p.part_id = pol.part_id
        WHERE ($1::text IS NULL OR pol.unit_location_id = $1) ORDER BY 1, 3`, [typeof req.query.unitId === 'string' ? req.query.unitId : null])).rows;
    res.json({ items: rows.map(r => ({ unitId: r.unit_location_id, unitName: r.unit_name, partId: r.part_id, partName: r.part_name, authorized: r.authorized, monthlyQuota: r.monthly_quota, validFrom: r.valid_from, validTo: r.valid_to })) });
  }));

  router.put('/ops/policies/:unitId/:partId', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const { unitId, partId } = req.params as Record<string, string>;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const unit = (await db.query<{ kind: string | null }>('SELECT kind FROM locations WHERE location_id = $1', [unitId])).rows[0];
    if (!unit || unit.kind === 'warehouse') fail(404, 'NOT_FOUND', 'Unknown unit');
    if (!(await db.query('SELECT 1 FROM parts WHERE part_id = $1', [partId])).rows.length) fail(404, 'NOT_FOUND', 'Unknown part');
    if (typeof b.authorized !== 'boolean') fail(400, 'VALIDATION_FAILED', 'authorized must be true or false', { field: 'authorized' });
    const monthlyQuota = qty(b.monthlyQuota, 'monthlyQuota', fail, 0);
    if (typeof b.validFrom !== 'string' || !DATE.test(b.validFrom)) fail(400, 'VALIDATION_FAILED', 'validFrom must be a date YYYY-MM-DD', { field: 'validFrom' });
    if (b.validTo !== undefined && b.validTo !== null && (typeof b.validTo !== 'string' || !DATE.test(b.validTo) || b.validTo < (b.validFrom as string))) fail(400, 'VALIDATION_FAILED', 'validTo must be a date on or after validFrom', { field: 'validTo' });
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'SetPolicy', refType: 'policy', refId: `${unitId}/${partId}`, identity: identity('wq-management'),
      http: http(req, '/ops/policies/:unitId/:partId'),
      ledgerArgs: { unitId, partId, authorized: b.authorized, monthlyQuota, validFrom: b.validFrom, ...(b.validTo ? { validTo: b.validTo } : {}) }
    });
  }));

  router.put('/ops/ledger-config/:key', roles('Management'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const name = String(req.params.key);
    const value = (req.body ?? {}).value;
    if (!['max_clock_skew_s', 'max_allocations_per_tx', 'warehouse_id'].includes(name)) fail(404, 'NOT_FOUND', 'Unknown ledger setting');
    if (name === 'warehouse_id') {
      const loc = (await db.query<{ kind: string | null }>('SELECT kind FROM locations WHERE location_id = $1', [value])).rows[0];
      if (!loc || loc.kind !== 'warehouse') fail(400, 'VALIDATION_FAILED', 'warehouse_id must be a warehouse location', { field: 'value' });
    } else if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(400, 'VALIDATION_FAILED', 'value must be a whole number', { field: 'value' });
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'SetConfig', refType: 'cfg', refId: name, identity: identity('wq-management'),
      http: http(req, '/ops/ledger-config/:key'), ledgerArgs: { key: name, value }
    });
  }));

  // M-07 (FR-RQ-13). Only settings the running system reads are listed, and only those in SETTING_RANGE can be changed.
  // F-11: mvcc_retries and hold_alert_minutes are kept in app_settings but nothing reads them (retries come from the
  // server's MVCC_RETRIES and the reconciliation alert from RECONCILE_ALERT_MINUTES), so they are neither shown nor editable.
  const SETTING_RANGE: Record<string, [number, number]> = { repeat_warning_days: [1, 365], min_reason_chars: [5, 200] };
  const UNUSED_SETTINGS = ['mvcc_retries', 'hold_alert_minutes'];
  router.get('/ops/settings', roles('Management', 'Auditor'), wrap(async (_req, res) => {
    const rows = (await db.query<{ key: string; value: unknown; updated_at: string }>('SELECT key, value, updated_at FROM app_settings WHERE NOT (key = ANY($1::text[])) ORDER BY key', [UNUSED_SETTINGS])).rows;
    res.json({ items: rows.map(r => ({ key: r.key, value: r.value, editable: r.key in SETTING_RANGE, updatedAt: new Date(r.updated_at).toISOString() })) });
  }));

  router.put('/ops/settings/:key', roles('Management'), wrap(async (req, res) => {
    const k = String(req.params.key); const v = (req.body ?? {}).value;
    const range = SETTING_RANGE[k];
    if (!range) fail(404, 'NOT_FOUND', 'Unknown or read-only setting');
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < range[0] || v > range[1]) fail(400, 'VALIDATION_FAILED', `value must be a whole number from ${range[0]} to ${range[1]}`, { field: 'value' });
    const before = await setting(db, k, null);
    await db.query('UPDATE app_settings SET value = $2, updated_by = $3, updated_at = now() WHERE key = $1', [k, JSON.stringify(v), req.gp2!.id]);
    await audit(db, { action: 'gp2.settings.update', outcome: 'ok', userId: req.gp2!.id, target: k, requestId: req.requestId, detail: { before, after: v } });
    res.json({ key: k, value: v });
  }));

  router.get('/ops/reason-codes', roles('Management', 'Auditor'), wrap(async (_req, res) => {
    const rows = (await db.query<{ code: string; label_en: string; label_ar: string; active: boolean }>('SELECT code, label_en, label_ar, active FROM reason_codes ORDER BY code')).rows;
    res.json({ items: rows.map(r => ({ code: r.code, label: r.label_en, labelAr: r.label_ar, active: r.active })) });
  }));
  router.post('/ops/reason-codes', roles('Management'), wrap(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.code !== 'string' || !/^[A-Z0-9_-]{2,40}$/.test(b.code)) fail(400, 'VALIDATION_FAILED', 'code must be 2-40 capital letters, digits, _ or -', { field: 'code' });
    const label = text(b, 'label', { min: 2, max: 120 }, fail)!; const labelAr = text(b, 'labelAr', { min: 2, max: 120 }, fail)!;
    const ins = (await db.query('INSERT INTO reason_codes (code, label_en, label_ar, updated_by) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING RETURNING code', [b.code, label, labelAr, req.gp2!.id])).rows.length;
    if (!ins) fail(409, 'ALREADY_EXISTS', 'This reason code exists');
    await audit(db, { action: 'gp2.reason_code.create', outcome: 'ok', userId: req.gp2!.id, target: String(b.code), requestId: req.requestId });
    res.status(201).json({ code: b.code, label, labelAr, active: true });
  }));
  router.patch('/ops/reason-codes/:code', roles('Management'), wrap(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (b.active !== undefined && typeof b.active !== 'boolean') fail(400, 'VALIDATION_FAILED', 'active must be true or false', { field: 'active' });
    const label = text(b, 'label', { min: 2, max: 120, optional: true }, fail); const labelAr = text(b, 'labelAr', { min: 2, max: 120, optional: true }, fail);
    const row = (await db.query<{ code: string; label_en: string; label_ar: string; active: boolean }>(`UPDATE reason_codes SET label_en = COALESCE($2, label_en), label_ar = COALESCE($3, label_ar),
        active = COALESCE($4, active), updated_by = $5, updated_at = now() WHERE code = $1 RETURNING code, label_en, label_ar, active`, [req.params.code, label ?? null, labelAr ?? null, b.active ?? null, req.gp2!.id])).rows[0];
    if (!row) fail(404, 'NOT_FOUND', 'Unknown reason code');
    await audit(db, { action: 'gp2.reason_code.update', outcome: 'ok', userId: req.gp2!.id, target: row.code, requestId: req.requestId, detail: { label, labelAr, active: b.active } });
    res.json({ code: row.code, label: row.label_en, labelAr: row.label_ar, active: row.active });
  }));

  // ---- Operations portal: Warehouse ---------------------------------------------------------------------------
  // GET /ops/inventory and /ops/fulfilment-queue: phase02Routes.ts (inventory_position, dispatchable quantities).

  router.post('/ops/inventory/opening-stock', roles('Warehouse'), wrap(async (req, res) => {
    const key = c.idempotencyKey(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const part = (await db.query<{ serialized: boolean }>('SELECT serialized FROM parts WHERE part_id = $1', [b.partId])).rows[0];
    if (!part) fail(400, 'VALIDATION_FAILED', 'Unknown part', { field: 'partId' });
    const loc = (await db.query('SELECT 1 FROM locations WHERE location_id = $1', [b.locationId])).rows.length;
    if (!loc) fail(400, 'VALIDATION_FAILED', 'Unknown location', { field: 'locationId' });
    const onHand = qty(b.onHand, 'onHand', fail, 0);
    const source = text(b, 'source', { min: 5, max: 500 }, fail)!;
    let sids: string[] | undefined; let serials: { sid: string; serialNo: string }[] = [];
    if (part.serialized) {
      if (!Array.isArray(b.serials) || b.serials.length !== onHand || !b.serials.every(s => typeof s === 'string' && /^[A-Za-z0-9._/-]{1,64}$/.test(s))) {
        fail(422, 'SERIAL_COUNT_MISMATCH', `A serialized part needs exactly ${onHand} serial numbers`, { field: 'serials' });
      }
      if (new Set(b.serials as string[]).size !== onHand) fail(422, 'DUPLICATE_SERIAL', 'A serial number repeats', { field: 'serials' });
      if (!c.serialPepper) fail(503, 'SERIAL_PEPPER_MISSING', 'SERIAL_PEPPER is not configured on this server');
      serials = (b.serials as string[]).map(s => ({ serialNo: s, sid: serialId(c.serialPepper!, String(b.partId), s) }));
      sids = serials.map(s => s.sid);
    } else if (b.serials !== undefined) fail(400, 'VALIDATION_FAILED', 'This part is not serialized', { field: 'serials' });
    const sourceCommitment = protectText(source);
    await op(req, res, 'ops', {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'RegisterOpeningStock', lane: String(b.partId), refType: 'stock', refId: `${b.partId}/${b.locationId}`, identity: identity('wq-warehouse'), createdStatus: 201,
      http: http(req, '/ops/inventory/opening-stock'),
      ledgerArgs: { partId: b.partId, locationId: b.locationId, onHand, ...(sids ? { sids } : {}), sourceHash: sourceCommitment!.hash },
      tx1: async (q, operationId) => {
        await content('stock', `${b.partId}/${b.locationId}`, req.gp2!.id, [{ field: 'opening_source', text: source, commitment: sourceCommitment }])(q, operationId);
        for (const s of serials) await q.query('INSERT INTO serial_numbers (sid, part_id, serial_no, operation_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [s.sid, b.partId, s.serialNo, operationId]);
      }
    });
  }));

  // F-06: each shortfall need carries the part's uncovered quantity (CR-01: max(0, shortfall - onOrder), the same
  // inventory_position row the detail screen reads, in this one query) and whether it can be closed as covered now
  // (the chaincode's CC-16 conditions). Display only: the status stays as the ledger set it, and CC-16 checks again.
  router.get('/ops/purchase-needs', roles('Warehouse', 'Management', 'Procurement', 'Auditor'), wrap(async (req, res) => {
    const rows = (await db.query<{ need_id: string; part_id: string; name: string; location_id: string; qty: number; unordered_qty: number; on_order_qty: number; delivered_qty: number; closed_qty: number; source: string; request_id: string | null; status: string; raised_by: string | null; ledger_block: string; ledger_tx_index: number; uncovered: number | null }>(
      `SELECT n.need_id, n.part_id, p.name, n.location_id, n.qty, n.unordered_qty, n.on_order_qty, n.delivered_qty, n.closed_qty, n.source, n.request_id, n.status, n.raised_by, n.ledger_block, n.ledger_tx_index,
              CASE WHEN n.source = 'shortfall' THEN GREATEST(0, COALESCE(ip.shortfall, 0) - COALESCE(ip.on_order, 0)) END AS uncovered
         FROM purchase_needs n JOIN parts p ON p.part_id = n.part_id LEFT JOIN inventory_position ip ON ip.part_id = n.part_id AND ip.location_id = n.location_id
        WHERE ($1::text IS NULL OR n.status = $1) ORDER BY n.need_id DESC LIMIT 500`, [typeof req.query.status === 'string' ? req.query.status : null])).rows;
    res.json({ items: rows.map(r => ({ needId: r.need_id, partId: r.part_id, partName: r.name, locationId: r.location_id, qty: r.qty, unordered: r.unordered_qty, onOrder: r.on_order_qty,
      delivered: r.delivered_qty, closed: r.closed_qty, source: r.source, requestId: r.request_id, status: r.status,
      uncovered: r.uncovered === null ? null : Number(r.uncovered), closableAsCovered: closableAsCovered(r.source, r.status, r.unordered_qty, r.uncovered === null ? null : Number(r.uncovered)),
      lastLedgerPosition: String(r.ledger_block).padStart(20, '0') + ':' + String(r.ledger_tx_index).padStart(10, '0') })), truncated: rows.length === 500 });
  }));

  // ---- Verify (P1-12) -----------------------------------------------------------------------------------------
  // Read with an identity of the caller's own portal (each portal process holds only its organization's identities, DBC-05).
  const verify = async (r: RequestRow, reader: string) => {
    if (!c.ledger) fail(503, 'LEDGER_UNAVAILABLE', 'The supply ledger is not available in this process');
    const read = async (): Promise<Record<string, unknown> | null> => {
      try { return (JSON.parse(await c.ledger!.evaluate(identity(reader), 'GetObject', ['req', JSON.stringify([r.request_id])])) as { value: Record<string, unknown> }).value; } catch (e) {
        if (e instanceof EndorseError && e.code === 'NOT_FOUND_OR_OUT_OF_SCOPE') return null;   // a row the ledger does not explain (WA-20)
        return fail(502, 'LEDGER_READ_FAILED', 'The ledger could not be read');
      }
    };
    // F-02: say which ledger answered (the object that made the read), so a local development read is never shown as Fabric.
    return { ...(await verifyRequest(db, r, read, () => c.ledger!.lastBlock())), ledgerKind: c.ledger!.kind };
  };
  router.get('/unit/requests/:id/verify', roles('Requester', 'Receiver'), wrap(async (req, res) => { const r = await ownRequest(req); res.json(await verify(r, `wq-requester-${r.location_id}`)); }));
  router.get('/ops/requests/:id/verify', roles('Management', 'Auditor'), wrap(async (req, res) => res.json(await verify(await anyRequest(req), 'wq-auditor'))));

  // ---- F-02: ledger history (CC-R4 key history and CC-R5 business operations), from the ledger only -------------
  // Management and Auditor, read with the read-only auditor identity (DBC-34). ?limit=1..100 (default 50),
  // ?versionsCursor= and ?operationsCursor= as returned. The request id is checked by the ledger, not PostgreSQL.
  router.get('/ops/audit/objects/req/:id/history', roles('Management', 'Auditor'), wrap(async (req, res) => {
    if (!c.ledger) fail(503, 'LEDGER_UNAVAILABLE', 'The supply ledger is not available in this process');
    const id = String(req.params.id);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) fail(404, 'NOT_FOUND', 'Not found');
    const rawLimit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > HISTORY_MAX_LIMIT) fail(400, 'INVALID_INPUT', `limit must be an integer from 1 to ${HISTORY_MAX_LIMIT}`);
    let versionsAfter: string[] | null = null; let operationsAfter: string[] | null = null;
    try { versionsAfter = decodeCursor(req.query.versionsCursor); operationsAfter = decodeCursor(req.query.operationsCursor); }
    catch (e) { if (e instanceof HistoryCursorError) fail(400, 'INVALID_CURSOR', 'The cursor is not valid'); throw e; }
    try {
      res.json(await requestHistory(c.ledger!, identity('wq-auditor'), id, { limit: rawLimit, versionsAfter, operationsAfter }));
    } catch (e) {
      if (e instanceof EndorseError && e.code === 'NOT_FOUND_OR_OUT_OF_SCOPE') fail(404, 'NOT_FOUND', 'Not found');
      if (e instanceof LedgerUnavailable) fail(503, 'LEDGER_UNAVAILABLE', 'The supply ledger is not available');
      if (e instanceof EndorseError) fail(502, 'LEDGER_READ_FAILED', 'The ledger could not be read');
      throw e;
    }
  }));
}

/** The names Verify answers with: the ledger's own names for the seven quantity states, camel case for the rest. */
const checkName = (column: string) => (/^(unallocated|reserved|in_transit|disputed|received|settled|cancelled)_qty$/.test(column) ? column.slice(0, -4) : column).replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/**
 * Verify (CC-R3 through GetObject; Database Design §9.2): compares every projected column of the request with the value
 * just read from the ledger (WA-20), and the reason text, both the kept one and the one on the screens, with its on-chain
 * hash. What does not match is recorded once per field in integrity_findings; the content is never changed.
 * The projection may be a moment behind the ledger. A difference counts, and is recorded, only when no block was
 * committed or applied between the reads; otherwise the comparison is repeated, and at last answered as "catchingUp".
 */
export async function verifyRequest(db: Db, r: RequestRow, readLedger: () => Promise<Record<string, unknown> | null>, lastBlock: () => Promise<number>, { retries = 4, waitMs = 400 } = {}) {
  let onChain: Record<string, unknown> | null = null; let checks: FieldCheck[] = []; let settled = false;
  for (let i = 0; ; i++) {
    const before = await readCheckpoint(db);
    onChain = await readLedger();
    const last = await lastBlock().catch(() => null);
    checks = onChain ? ((await compareRequest(db, r.request_id, onChain)) ?? []).map(c => ({ ...c, field: checkName(c.field) })) : [];
    const after = await readCheckpoint(db);
    settled = !!before?.complete && !!after?.complete && before.block === after.block && last === before.block;
    if ((onChain && checks.every(c => c.ok)) || settled || i >= retries) break;
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
  const ledger = { block: Number(r.ledger_block), txIndex: r.ledger_tx_index };
  const find = (field: string, kind: string, onchainHash: string | null, offchainHash: string | null) => db.query(`INSERT INTO integrity_findings (ref_type, ref_id, field, kind, onchain_hash, offchain_hash, detected_by)
      SELECT 'req', $1, $2, $3, $4, $5, 'verify' WHERE NOT EXISTS (SELECT 1 FROM integrity_findings WHERE ref_type = 'req' AND ref_id = $1 AND field = $2 AND kind = $3 AND status = 'Open')`,
  [r.request_id, field, kind, onchainHash, offchainHash]);

  if (!onChain) {
    // Synthetic history of the demonstration (demo-env/fixtures/historical-demand.sql) is labelled, not reported as a finding.
    const demo = r.request_id.startsWith('RQ-HX-') && ledger.block === 0;
    if (settled && !demo) await find('request', 'Not On Ledger', null, null);
    return { requestId: r.request_id, verified: false, onLedger: false, demoHistory: demo, catchingUp: !settled && !demo, ledger, checks: [], reason: { status: 'Not On Ledger' as const } };
  }
  if (settled) for (const c of checks) if (!c.ok) await find(c.field, 'Integrity Mismatch', sha256(JSON.stringify(c.ledger)), sha256(JSON.stringify(c.projection)));

  const texts = (await db.query<{ field: string; text: string; text_hash: string; commitment_nonce: string | null }>(`SELECT field, text, text_hash, commitment_nonce FROM gp2_content WHERE ref_type = 'req' AND ref_id = $1 AND field = 'reason'`, [r.request_id])).rows;
  const hash = String(onChain.reasonHash);
  const current = texts.find(x => x.text_hash === hash);
  // A current row supplies the private nonce; without it an old plain SHA-256 check would falsely reject a valid new commitment.
  const shownWrong = current && r.reason !== null && textCommitmentHash(r.reason, current.commitment_nonce) !== hash;
  let reason: { status: 'Verified' | 'Missing Content' | 'Integrity Mismatch'; onChainHash: string; textHash?: string };
  if (shownWrong) reason = { status: 'Integrity Mismatch', onChainHash: hash, textHash: textCommitmentHash(r.reason!, current!.commitment_nonce) };
  else if (current && textCommitmentHash(current.text, current.commitment_nonce) === hash) reason = { status: 'Verified', onChainHash: hash, textHash: hash };
  else if (!texts.length) reason = { status: 'Missing Content', onChainHash: hash };
  else {
    // integrity_findings requires an off-chain hash for mismatches. Recompute with the row's nonce,
    // never downgrade a new commitment to a public unsalted SHA-256 digest.
    const candidate = current ?? texts[0];
    const recomputed = textCommitmentHash(candidate.text, candidate.commitment_nonce);
    reason = { status: 'Integrity Mismatch', onChainHash: hash, textHash: recomputed === hash ? candidate.text_hash : recomputed };
  }
  if (reason.status !== 'Verified') await find('reason', reason.status, hash, reason.textHash ?? null);
  const same = checks.length > 0 && checks.every(c => c.ok);
  return { requestId: r.request_id, verified: same && reason.status === 'Verified', onLedger: true, demoHistory: false, catchingUp: !same && !settled, ledger, checks, reason };
}
