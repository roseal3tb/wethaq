/**
 * Supply requests: the start of the request-to-receipt loop (GP2).
 *
 *   1. A requesting unit (role Requester) submits a request with a quantity, a priority and a written reason.
 *   2. Depot management (role Approver) checks the business rules (src/domain/requestPolicy.ts) and approves or
 *      rejects it. A rejection needs a written reason.
 *   3. The warehouse (role Planner) fulfils an approved request from stock: a shipment from the Central Warehouse
 *      to the unit is created and linked to the request. If the stock is not there, it records that the items
 *      must be purchased first (Awaiting Procurement), and fulfils the request once they arrive.
 *   4. From then on the shipment follows the existing dispatch -> in transit -> receipt flow, and the unit sees
 *      its status on the same page.
 *
 * Every step is a ledger transaction checked by the chaincode (chaincode/shipment/src/requestRules.ts), so no one
 * can change a request's history afterwards. PostgreSQL keeps the readable copy for the dashboard.
 */
import { createHash } from 'node:crypto';
import type { Db, Queryable } from '../db.js';
import type { Ledger, LedgerRequestRecord, OrgMsp, RequestOperation, RequestOutcome } from '../ledger/types.js';
import { REQUEST_MSP, REQUEST_RULE_LABELS } from '../../../chaincode/shipment/src/requestRules.js';
import { checkRequestPolicy, parseReason, type PolicyRequest } from '../../../src/domain/requestPolicy.js';
import { allowed, type ApiUser } from '../auth.js';
import { logger } from '../logger.js';
import { audit } from './audit.js';
import { HttpError, locationName, orgName, recordId } from './common.js';
import { raiseAlert } from './inventory.js';
import { firstFreeNumber, idNumber, MAX_ID_ATTEMPTS, yearlyId } from './ledgerIds.js';
import { createShipment, type RequestContext } from './shipments.js';

/** The type shown in the ledger view for each request operation. */
const RECORD_TYPE: Record<RequestOperation, string> = {
  submit: 'SUPPLY_REQUEST', approve: 'REQUEST_APPROVAL', reject: 'REQUEST_REJECTION', needPurchase: 'PURCHASE_NEED', fulfil: 'REQUEST_FULFILMENT'
};

/** SHA-256 of a written text: the ledger keeps this, not the text, so it can prove later that the text was not changed. */
export const textHash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

interface RequestRow {
  request_id: string; part_id: string; requested_qty: number; approved_qty: number | null; location_id: string; priority: string;
  reason: string; status: string; requested_by: string; requested_at: Date | string; decided_by: string | null; decided_at: Date | string | null;
  decision_note: string | null; shipment_id: string | null; last_tx_id: string | null;
}
const getRequest = async (q: Queryable, id: string) => (await q.query<RequestRow>("SELECT * FROM supply_requests WHERE request_id = $1 AND ledger_kind = 'legacy_request_loop'", [id])).rows[0];

/** Who did the step and what they wrote, for the request's timeline. */
interface Actor { userId: string; userName: string; note?: string | null; }

// ---------------------------------------------------------------------------------------------------
// Writing a committed ledger record to PostgreSQL
// ---------------------------------------------------------------------------------------------------

/**
 * Applies a committed request record to PostgreSQL, once. It is called by the API right after the commit, and by
 * the ledger event consumer (services/operations.ts) for every commit; whichever comes first applies it.
 */
export async function applyRequestRecord(db: Db, r: LedgerRequestRecord, block: number | undefined, actor?: Actor) {
  await db.transaction(async q => {
    const id = recordId(r.txId);
    const type = r.status === 'Rejected' ? 'ATTEMPT' : RECORD_TYPE[r.operation];
    const inserted = await q.query(
      `INSERT INTO ledger_records (record_id, tx_id, shipment_id, part_id, type, quantity, org, user_id, user_name, block, status, source, failed_rule, reason, from_status, to_status, timestamp)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'chaincode', $12, $13, $14, $15, $16)
       ON CONFLICT DO NOTHING RETURNING record_id`,
      [id, r.txId, r.requestId, r.partId, type, r.quantity, orgName(r.org), actor?.userId ?? null, actor?.userName ?? `${orgName(r.org)} (ledger client)`,
        block ?? null, r.status, r.failedRule ?? null, r.reason ?? null, r.fromStatus ?? null, r.toStatus ?? null, r.timestamp]);

    if (!inserted.rows.length) {
      // Already applied by the event consumer: only add who did it, which the ledger does not know.
      if (actor) {
        await q.query('UPDATE ledger_records SET user_id = $2, user_name = $3 WHERE record_id = $1 AND user_id IS NULL', [id, actor.userId, actor.userName]);
        await q.query('UPDATE supply_request_events SET actor_id = $2, note = COALESCE(note, $3) WHERE tx_id = $1 AND actor_id IS NULL', [id, actor.userId, actor.note ?? null]);
        if (r.operation === 'approve' || r.operation === 'reject') {
          await q.query('UPDATE supply_requests SET decided_by = $2, decision_note = COALESCE(decision_note, $3) WHERE request_id = $1 AND decided_by IS NULL', [r.requestId, actor.userId, actor.note ?? null]);
        }
      }
      return;
    }

    if (r.status === 'Rejected') {
      await raiseAlert(q, {
        type: 'Rejected attempt', severity: 'Medium', title: 'Request operation rejected',
        detail: `${r.requestId}: ${r.failedRule ? REQUEST_RULE_LABELS[r.failedRule] : 'Rejected'} — ${r.reason ?? ''}`.trim(), at: r.timestamp, dedupeKey: `rejected:${r.txId}`
      });
      return;
    }

    const row = await getRequest(q, r.requestId);
    if (!row) { logger.warn('ledger_request_without_row', { txId: r.txId, requestId: r.requestId }); return; }
    const note = actor?.note ?? null;
    switch (r.operation) {
      case 'submit':
        await q.query('UPDATE supply_requests SET last_tx_id = $2 WHERE request_id = $1', [r.requestId, r.txId]);
        break;
      case 'approve':
        await q.query(`UPDATE supply_requests SET status = 'Approved', approved_qty = $2, decided_by = $3, decided_at = $4, decision_note = $5, last_tx_id = $6 WHERE request_id = $1`,
          [r.requestId, r.quantity, actor?.userId ?? null, r.timestamp, note, r.txId]);
        break;
      case 'reject':
        await q.query(`UPDATE supply_requests SET status = 'Rejected', decided_by = $2, decided_at = $3, decision_note = $4, last_tx_id = $5 WHERE request_id = $1`,
          [r.requestId, actor?.userId ?? null, r.timestamp, note, r.txId]);
        break;
      case 'needPurchase':
        await q.query(`UPDATE supply_requests SET status = 'Awaiting Procurement', last_tx_id = $2 WHERE request_id = $1`, [r.requestId, r.txId]);
        break;
      case 'fulfil':
        await q.query(`UPDATE supply_requests SET status = 'In Fulfilment', shipment_id = $2, last_tx_id = $3 WHERE request_id = $1`, [r.requestId, r.linkedShipmentId ?? null, r.txId]);
        break;
    }
    await q.query('INSERT INTO supply_request_events (request_id, status, time, actor_id, tx_id, note) VALUES ($1, $2, $3, $4, $5, $6)',
      [r.requestId, r.toStatus, r.timestamp, actor?.userId ?? null, id, note]);
  });
}

/** Sends one request operation to the ledger and applies the result. Returns the HTTP status and body. */
async function submitToLedger(db: Db, ledger: Ledger, user: ApiUser, operation: RequestOperation, requestId: string, input: { partId?: string; qty: number; textHash?: string; shipmentId?: string }, note: string | null, ctx: RequestContext) {
  // The ledger identity is chosen by the operation: requests come from the requesting side (Org2),
  // decisions and fulfilment from the depot (Org1). The chaincode checks it again.
  const org: OrgMsp = REQUEST_MSP[operation];
  let outcome: RequestOutcome;
  try {
    outcome = await ledger.submitRequest({ operation, requestId, org, ...input });
  } catch (err) {
    await audit(db, { action: `request.${operation}`, outcome: 'failed', userId: user.id, org: user.org, target: requestId, requestId: ctx.requestId, detail: { message: String(err).slice(0, 300) } });
    throw new HttpError(503, 'The blockchain network did not confirm this step. Nothing was recorded; try again.');
  }
  await applyRequestRecord(db, outcome.record, outcome.block, { userId: user.id, userName: user.name, note });
  await audit(db, { action: `request.${operation}`, outcome: outcome.passed ? 'ok' : 'rejected', userId: user.id, org: user.org, target: requestId, requestId: ctx.requestId, detail: { txId: outcome.txId, failedRule: outcome.failedRule } });
  const body = {
    id: requestId, passed: outcome.passed, transactionId: recordId(outcome.txId), txId: outcome.txId, block: outcome.block, source: 'chaincode',
    ...(outcome.passed ? {} : { failure: outcome.failure, failedRule: outcome.failedRule, reason: outcome.reason })
  };
  return { status: outcome.passed ? 200 : 422, body };
}

// ---------------------------------------------------------------------------------------------------
// The four steps
// ---------------------------------------------------------------------------------------------------

export interface SubmitRequestInput { partId?: unknown; qty?: unknown; priority?: unknown; reason?: unknown; }

/** Step 1 — a requesting unit asks for items. */
export async function submitRequest(db: Db, ledger: Ledger, user: ApiUser, input: SubmitRequestInput, ctx: RequestContext = {}) {
  if (!allowed(user.role, 'submitRequest')) throw new HttpError(403, 'Only a requesting unit can submit a supply request');
  if (!user.locationId) throw new HttpError(409, 'Your account is not linked to a receiving location; ask an administrator');
  const { partId, qty, priority, reason } = input;
  if (typeof partId !== 'string' || !/^SP-\d{3}$/.test(partId)) throw new HttpError(400, 'Invalid part reference');
  if (!Number.isInteger(qty) || (qty as number) < 1 || (qty as number) > 100000) throw new HttpError(400, 'Quantity must be a whole number between 1 and 100,000');
  if (priority !== 'Routine' && priority !== 'Urgent') throw new HttpError(400, 'Priority must be Routine or Urgent');
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) throw new HttpError(400, 'A written reason (up to 1,000 characters) is required');
  const text = reason.trim();
  if (parseReason(text).code === null) throw new HttpError(400, 'Choose one of the approved reasons (DAMAGED, SCHEDULED_MAINTENANCE, PERIODIC_INSPECTION, OPERATIONAL_NEED)');

  // The row is written first, so the ledger event consumer can find it; it is removed again if the ledger refuses.
  const reserve = (from = 0) => db.transaction(async q => {
    if (!(await q.query('SELECT 1 FROM parts WHERE part_id = $1', [partId])).rows.length) throw new HttpError(400, 'Unknown part');
    await q.query('LOCK TABLE supply_requests IN SHARE ROW EXCLUSIVE MODE');
    const year = new Date().getUTCFullYear();
    const last = (await q.query<{ n: number | null }>(`SELECT max(split_part(request_id, '-', 3)::int) AS n FROM supply_requests WHERE request_id ~ $1`, [`^REQ-${year}-\\d+$`])).rows[0].n ?? 0;
    const newId = yearlyId('REQ', Math.max(last + 1, from), year);
    await q.query(`INSERT INTO supply_requests (request_id, part_id, requested_qty, location_id, priority, reason, status, requested_by) VALUES ($1, $2, $3, $4, $5, $6, 'Submitted', $7)`,
      [newId, partId, qty, user.locationId, priority, text, user.id]);
    return newId;
  });

  let id = await reserve();
  try {
    for (let attempt = 1; ; attempt++) {
      const result = await submitToLedger(db, ledger, user, 'submit', id, { partId, qty: qty as number, textHash: textHash(text) }, text, ctx);
      if (result.body.passed) return { ...result, status: 201 };
      await removeUnconfirmed(db, id);
      // For a new request, validReference fails only when the ledger already holds the identifier: PostgreSQL is behind
      // it (see ledgerIds.ts). The refused attempt stays on the ledger; the request is sent again under a free one.
      if (result.body.failedRule !== 'validReference' || attempt >= MAX_ID_ATTEMPTS) return { ...result, status: 422 };
      const next = await firstFreeNumber(idNumber(id), n => ledger.readRequest(yearlyId('REQ', n)).then(r => r !== null));
      logger.warn('ledger_identifier_taken', { requestId: id, next: yearlyId('REQ', next) });
      id = await reserve(next);
    }
  } catch (err) {
    await removeUnconfirmed(db, id);
    throw err;
  }
}
const removeUnconfirmed = (db: Db, id: string) => db.query('DELETE FROM supply_requests WHERE request_id = $1 AND last_tx_id IS NULL', [id]);

/** Step 2 — management approves (all or part of the quantity) or rejects with a written reason. */
export async function decideRequest(db: Db, ledger: Ledger, user: ApiUser, requestId: string, input: { decision?: unknown; qty?: unknown; note?: unknown }, ctx: RequestContext = {}) {
  if (!allowed(user.role, 'decideRequest')) throw new HttpError(403, 'Only depot management can approve or reject a request');
  const row = await getRequest(db, requestId);
  if (!row) throw new HttpError(404, 'Request not found');
  // Separation of duties: an account never decides a request it submitted (for example after an administrator changed its role).
  if (row.requested_by === user.id) throw new HttpError(403, 'You cannot approve or reject a request you submitted');
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 1000) : '';

  if (input.decision === 'reject') {
    if (note.length < 5) throw new HttpError(400, 'Write the reason for the rejection');
    return submitToLedger(db, ledger, user, 'reject', requestId, { qty: 0, textHash: textHash(note) }, note, ctx);
  }
  if (input.decision !== 'approve') throw new HttpError(400, 'decision must be approve or reject');
  const qty = input.qty === undefined ? row.requested_qty : input.qty;
  if (!Number.isInteger(qty)) throw new HttpError(400, 'The approved quantity must be a whole number');
  // The business rules: checked here, before the approval goes to the ledger.
  const policy = await policyFor(db, row, qty as number);
  if (!policy.passed) {
    const failed = policy.rules.filter(r => !r.passed).map(r => r.label).join('; ');
    throw Object.assign(new HttpError(422, `This request does not meet the approval rules: ${failed}. It can only be rejected.`), { rules: policy.rules });
  }
  return submitToLedger(db, ledger, user, 'approve', requestId, { qty: qty as number }, note || null, ctx);
}

/** Step 3 — the warehouse fulfils from stock (creates the shipment) or records that a purchase is needed. */
export async function fulfilRequest(db: Db, ledger: Ledger, user: ApiUser, requestId: string, input: { action?: unknown; note?: unknown }, ctx: RequestContext = {}) {
  if (!allowed(user.role, 'fulfilRequest')) throw new HttpError(403, 'Only the warehouse planner can fulfil a request');
  const row = await getRequest(db, requestId);
  if (!row) throw new HttpError(404, 'Request not found');
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 1000) : '';

  if (input.action === 'needPurchase') {
    return submitToLedger(db, ledger, user, 'needPurchase', requestId, { qty: 0 }, note || 'Not enough stock in the Central Warehouse', ctx);
  }
  if (input.action !== 'fulfil') throw new HttpError(400, 'action must be fulfil or needPurchase');
  if (row.status !== 'Approved' && row.status !== 'Awaiting Procurement') throw new HttpError(409, `A request that is ${row.status} cannot be fulfilled`);
  const qty = row.approved_qty ?? row.requested_qty;
  const stock = await centralStock(db, row.part_id);
  if (stock < qty) throw new HttpError(409, `The Central Warehouse has ${stock} of ${row.part_id}; ${qty} are needed. Record a purchase need instead.`);

  // The shipment goes through the existing flow (registered on the ledger), then the request is linked to it.
  const month = new Date().toISOString().slice(0, 7);
  const created = await createShipment(db, ledger, user, { partId: row.part_id, location: locationName(row.location_id), qty, month, note: `Fulfils supply request ${requestId}${note ? ` — ${note}` : ''}` }, undefined, ctx);
  const shipmentId = created.body.id as string;
  return submitToLedger(db, ledger, user, 'fulfil', requestId, { qty: 0, shipmentId }, note || `Shipment ${shipmentId} created`, ctx);
}

// ---------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------

const centralStock = async (q: Queryable, partId: string) =>
  Number((await q.query<{ on_hand: number }>(`SELECT on_hand FROM inventory WHERE part_id = $1 AND location_id = 'LOC-CW'`, [partId])).rows[0]?.on_hand ?? 0);

const toPolicy = (r: RequestRow): PolicyRequest => ({ id: r.request_id, partId: r.part_id, quantity: r.requested_qty, location: r.location_id, reason: r.reason, requestedAt: new Date(r.requested_at).toISOString(), status: r.status });

async function policyFor(q: Queryable, row: RequestRow, qty: number) {
  const criticality = (await q.query<{ criticality: 'Critical' | 'Standard' }>('SELECT criticality FROM parts WHERE part_id = $1', [row.part_id])).rows[0]?.criticality ?? 'Standard';
  const others = (await q.query<RequestRow>("SELECT * FROM supply_requests WHERE location_id = $1 AND part_id = $2 AND ledger_kind = 'legacy_request_loop'", [row.location_id, row.part_id])).rows;
  return checkRequestPolicy(toPolicy(row), criticality, others.map(toPolicy), qty, await allowanceFor(q, row.location_id, row.part_id));
}

/** The most this unit may request of this part, from unit_authorizations; null when the part is not authorized for it. */
async function allowanceFor(q: Queryable, locationId: string, partId: string): Promise<number | null> {
  const row = (await q.query<{ max_quantity: number }>('SELECT max_quantity FROM unit_authorizations WHERE location_id = $1 AND part_id = $2', [locationId, partId])).rows[0];
  return row ? Number(row.max_quantity) : null;
}

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : undefined);

/**
 * The requests the user may see, with their timeline, the approval rules and the linked shipment's status.
 * A requesting unit sees only its own location's requests.
 */
export async function listRequests(q: Queryable, user: ApiUser) {
  const own = user.role === 'Requester';
  const rows = (await q.query<RequestRow & { requested_by_name: string; decided_by_name: string | null; shipment_status: string | null; criticality: 'Critical' | 'Standard'; stock: number | null }>(
    `SELECT r.*, u.name AS requested_by_name, d.name AS decided_by_name, s.status AS shipment_status, p.criticality, i.on_hand AS stock
       FROM supply_requests r
       JOIN users u ON u.user_id = r.requested_by
       JOIN parts p ON p.part_id = r.part_id
       LEFT JOIN users d ON d.user_id = r.decided_by
       LEFT JOIN shipments s ON s.shipment_id = r.shipment_id
       LEFT JOIN inventory i ON i.part_id = r.part_id AND i.location_id = 'LOC-CW'
      WHERE r.last_tx_id IS NOT NULL AND r.ledger_kind = 'legacy_request_loop' ${own ? 'AND r.location_id = $1' : ''}
      ORDER BY r.requested_at DESC, r.request_id DESC`, own ? [user.locationId ?? ''] : [])).rows;
  const events = (await q.query<Record<string, any>>(
    `SELECT e.*, COALESCE(u.name, 'Ledger client') AS actor FROM supply_request_events e LEFT JOIN users u ON u.user_id = e.actor_id
      WHERE e.request_id = ANY($1) ORDER BY e.time, e.event_id`, [rows.map(r => r.request_id)])).rows;
  const all = rows.map(toPolicy);
  const allowances = (await q.query<{ location_id: string; part_id: string; max_quantity: number }>('SELECT * FROM unit_authorizations')).rows;
  const allowance = (r: RequestRow) => { const a = allowances.find(x => x.location_id === r.location_id && x.part_id === r.part_id); return a ? Number(a.max_quantity) : null; };
  return rows.map(r => ({
    id: r.request_id, partId: r.part_id, quantity: r.requested_qty, approvedQty: r.approved_qty ?? undefined,
    location: locationName(r.location_id), priority: r.priority, reason: r.reason, status: r.status,
    requestedBy: r.requested_by_name, requestedAt: iso(r.requested_at), decidedBy: r.decided_by_name ?? undefined, decidedAt: iso(r.decided_at),
    decisionNote: r.decision_note ?? undefined, shipmentId: r.shipment_id ?? undefined, shipmentStatus: r.shipment_status ?? undefined,
    lastTxId: r.last_tx_id ?? undefined,
    // Management sees the approval rules and the stock; a unit does not need them.
    policy: own ? undefined : checkRequestPolicy(toPolicy(r), r.criticality, all.filter(o => o.location === r.location_id), r.approved_qty ?? r.requested_qty, allowance(r)),
    maxQuantity: own ? undefined : allowance(r),
    centralStock: own ? undefined : Number(r.stock ?? 0),
    events: events.filter(e => e.request_id === r.request_id).map(e => ({ status: e.status, time: iso(e.time), actor: e.actor, txId: e.tx_id ?? undefined, note: e.note ?? undefined }))
  }));
}

/** Compares a request in PostgreSQL with the ledger, including the hash of the written reason. */
export async function verifyRequest(db: Db, ledger: Ledger, user: ApiUser, requestId: string) {
  const row = await getRequest(db, requestId);
  if (!row || (user.role === 'Requester' && row.location_id !== user.locationId)) throw new HttpError(404, 'Request not found');
  const onLedger = await ledger.readRequest(requestId);
  if (!onLedger) return { requestId, onLedger: false, match: false, differences: ['The request has no ledger record'] };
  const differences: string[] = [];
  if (onLedger.status !== row.status) differences.push(`Status: database ${row.status}, ledger ${onLedger.status}`);
  if (onLedger.requestedQty !== row.requested_qty) differences.push(`Requested quantity: database ${row.requested_qty}, ledger ${onLedger.requestedQty}`);
  if ((onLedger.approvedQty ?? null) !== (row.approved_qty ?? null)) differences.push(`Approved quantity: database ${row.approved_qty ?? '—'}, ledger ${onLedger.approvedQty ?? '—'}`);
  if ((onLedger.linkedShipmentId ?? null) !== (row.shipment_id ?? null)) differences.push(`Shipment: database ${row.shipment_id ?? '—'}, ledger ${onLedger.linkedShipmentId ?? '—'}`);
  if (onLedger.reasonHash !== textHash(row.reason)) differences.push('The written reason in the database was changed after it was recorded on the ledger');
  return { requestId, onLedger: true, match: differences.length === 0, differences, ledger: onLedger, history: await ledger.requestHistory(requestId), ledgerKind: ledger.kind };
}
