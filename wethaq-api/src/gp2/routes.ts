/**
 * GP2 portal routes (P0-14, P0-18; API Design V1.1 §2, §6). Mounted at /api/v1 next to the GP1 routes, which stay.
 *
 *   POST /auth/login {email, password, portal}  token {sub, portal, roles[], scope, sv, jti}
 *   GET  /auth/me, POST /auth/logout
 *   GET  /{portal}/health
 *   GET  /{portal}/operations?mine=true&state=open|<state,...>   only the caller's own operations (API-AC-31)
 *        &idempotencyKey=<key>                                 the one operation that this key created, or none (WA-47)
 *   GET  /{portal}/operations/{operationId}                       404 for another user's operation
 *   GET  /{portal}/events                                         SSE, resumes with Last-Event-ID (API-AC-32)
 *   GET  /ops/reconciliation/operations?state=...                 Management, Auditor, Admin
 *   POST /ops/reconciliation/operations/{id}/check                Management
 *   POST /ops/reconciliation/operations/{id}/void                 Management; signed by wq-reconciler (CC-04)
 *
 * Checks in order: token (401 UNAUTHENTICATED / TOKEN_REVOKED), portal (403 WRONG_PORTAL), role (403
 * FORBIDDEN_ROLE), then resource scope (404 NOT_FOUND, the same answer as a resource that does not exist).
 */
import { protectText } from './textCommitment.js';
import { randomUUID } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { checkPassword, findUser, temporaryPasswordExpired } from '../auth.js';
import type { Db } from '../db.js';
import { logger } from '../logger.js';
import { audit } from '../services/audit.js';
import type { RoleIdentity, SupplyLedger } from './ledger.js';
import { OperationError, getOperation, runOperation, view, PENDING_HOLDS_SELECT, type Deps, type OperationRow, type Portal } from './operations.js';
import { resumeOne } from './resumer.js';
import { phase01Routes, setting, content } from './phase01Routes.js';
import { phase02Routes } from './phase02Routes.js';
import { phase03Routes } from './phase03Routes.js';
import { phase04Routes } from './phase04Routes.js';
import { forecastRoutes } from './forecasting.js';
import { adminRoutes } from './adminRoutes.js';

export type Gp2Role = 'Requester' | 'Receiver' | 'Management' | 'Warehouse' | 'Procurement' | 'Admin' | 'Auditor' | 'Supplier' | 'Delivery';
export const PORTALS: Portal[] = ['ops', 'unit', 'supplier', 'delivery'];
export const ROLE_PORTAL: Record<Gp2Role, Portal> = {
  Requester: 'unit', Receiver: 'unit', Management: 'ops', Warehouse: 'ops', Procurement: 'ops', Admin: 'ops', Auditor: 'ops', Supplier: 'supplier', Delivery: 'delivery'
};
export interface Gp2Scope { unit?: string; supplier?: string; carrier?: string }
export interface Gp2User { id: string; name: string; email: string; portal: Portal; roles: Gp2Role[]; scope: Gp2Scope }
interface Gp2Request extends Request { gp2?: Gp2User; jti?: string | null; exp?: number; requestId?: string }

export interface Gp2Options {
  db: Db;
  jwtSecret: string;
  jwtTtl: string;
  /** null: the supply ledger is not configured in this process; writes answer 503 LEDGER_UNAVAILABLE. */
  ledger: SupplyLedger | null;
  identities: Map<string, RoleIdentity>;
  /** The portals this process serves ('all' in development). */
  portals: Portal[];
  settings?: Deps['settings'];
  reconcileAlertMs?: number;
  ssePollMs?: number;
  /** Sign-in attempts per minute and client (default 10). */
  loginLimit?: number;
  /** Secret for serial ids (SERIAL_PEPPER, Chaincode Design §2.11); serialized opening stock is refused without it. */
  serialPepper?: string | null;
}

/** Error body of API Design §2.5. */
export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly extra: Record<string, unknown> = {}) { super(message); }
}
const RULE_CODE: Record<string, string> = {
  NOT_FOUND_OR_OUT_OF_SCOPE: 'NOT_FOUND', OperationAlreadyResolved: 'INVALID_STATE', NeedNoLongerRequired: 'NEED_NO_LONGER_REQUIRED', INVALID_INPUT: 'VALIDATION_FAILED',
  RequestExists: 'ALREADY_EXISTS', StockAlreadyInitialized: 'ALREADY_EXISTS', ShipmentExists: 'ALREADY_EXISTS',
  NeedExists: 'ALREADY_EXISTS', PurchaseOrderExists: 'ALREADY_EXISTS', ReceiptExists: 'ALREADY_EXISTS', DiscrepancyExists: 'ALREADY_EXISTS'
};
/** API code of a chaincode rule (API Design §2.5): explicit names above, otherwise QuotaExceeded -> QUOTA_EXCEEDED. */
export const ruleCode = (rule: string) => RULE_CODE[rule] ?? (/^[A-Z][a-z]/.test(rule) ? rule.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase() : rule);
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

export function gp2Router(o: Gp2Options) {
  const router = express.Router();
  const { db } = o;
  const deps = (): Deps => {
    if (!o.ledger) throw new ApiError(503, 'LEDGER_UNAVAILABLE', 'The supply ledger is not available in this process');
    return { db, ledger: o.ledger, settings: o.settings };
  };
  const wrap = (fn: (req: Gp2Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req as Gp2Request, res).catch(next);
  const requestId = (req: Gp2Request) => req.requestId ?? (req as { requestId?: string }).requestId;

  /** Roles and scope of an account for one portal, from user_roles (009). */
  async function loadUser(userId: string, portal: Portal) {
    const u = (await db.query<{ user_id: string; name: string; email: string; active: boolean; session_version: number; location_id: string | null; supplier_id: string | null; carrier_id: string | null }>(
      'SELECT user_id, name, email, active, session_version, location_id, supplier_id, carrier_id FROM users WHERE user_id = $1', [userId])).rows[0];
    if (!u) return null;
    const roles = (await db.query<{ role: Gp2Role }>('SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role', [userId])).rows.map(r => r.role).filter(r => ROLE_PORTAL[r] === portal);
    const scope: Gp2Scope = portal === 'unit' ? { unit: u.location_id ?? undefined } : portal === 'supplier' ? { supplier: u.supplier_id ?? undefined } : portal === 'delivery' ? { carrier: u.carrier_id ?? undefined } : {};
    return { user: { id: u.user_id, name: u.name, email: u.email, portal, roles, scope } satisfies Gp2User, active: u.active, sv: u.session_version };
  }

  // ---- auth ---------------------------------------------------------------------------------------------------
  router.post('/auth/login', rateLimit({ windowMs: 60_000, limit: o.loginLimit ?? 10, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Wait a minute and try again.' } }) }), wrap(async (req, res) => {
    const { email, password, portal } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || !PORTALS.includes(portal)) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'email, password and portal (ops, unit, supplier or delivery) are required');
    }
    const found = await findUser(db, 'email', email.trim());
    const ok = await checkPassword(password, found?.passwordHash ?? '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
    if (!found || !ok || !found.active) {
      await audit(db, { action: 'auth.login', outcome: 'denied', userId: found?.id, requestId: requestId(req), detail: { portal, reason: 'bad credentials' } });
      throw new ApiError(401, 'UNAUTHENTICATED', 'Incorrect email or password');
    }
    if (temporaryPasswordExpired(found)) throw new ApiError(401, 'UNAUTHENTICATED', 'Your temporary password has expired. Ask an administrator to issue a new one.');
    if (found.mustChangePassword) throw new ApiError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your temporary password before signing in to a portal');
    if (!o.portals.includes(portal)) throw new ApiError(403, 'WRONG_PORTAL', `This server does not serve the ${portal} portal`);
    const loaded = (await loadUser(found.id, portal))!;
    if (!loaded.user.roles.length) {
      await audit(db, { action: 'auth.login', outcome: 'denied', userId: found.id, requestId: requestId(req), detail: { portal, reason: 'no role for portal' } });
      throw new ApiError(403, 'FORBIDDEN_ROLE', `Your account has no role in the ${portal} portal`);
    }
    const token = jwt.sign({ sub: found.id, portal, roles: loaded.user.roles, scope: loaded.user.scope, sv: loaded.sv, jti: randomUUID() }, o.jwtSecret,
      { expiresIn: o.jwtTtl as jwt.SignOptions['expiresIn'], algorithm: 'HS256' });
    await db.query('UPDATE users SET last_seen = now() WHERE user_id = $1', [found.id]);
    await audit(db, { action: 'auth.login', outcome: 'ok', userId: found.id, requestId: requestId(req), detail: { portal, roles: loaded.user.roles } });
    res.json({ token, user: loaded.user });
  }));

  /** Verifies the GP2 token. An older session version (password or role change, SEC-6) or a revoked jti is 401. */
  const authenticate = async (req: Gp2Request, portal: Portal | null) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';   // never in the URL (it would reach logs)
    if (!token) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in required');
    let p: jwt.JwtPayload;
    try { p = jwt.verify(token, o.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload; } catch { throw new ApiError(401, 'UNAUTHENTICATED', 'Session expired. Sign in again.'); }
    // A GP1 token has no portal and is not accepted on GP2 routes.
    if (!PORTALS.includes(p.portal)) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to a portal');
    if (!o.portals.includes(p.portal)) throw new ApiError(403, 'WRONG_PORTAL', 'This server does not serve the token portal');
    if (portal && p.portal !== portal) throw new ApiError(403, 'WRONG_PORTAL', `This token is for the ${p.portal} portal`);
    const loaded = await loadUser(String(p.sub), p.portal);
    if (!loaded || !loaded.active) throw new ApiError(401, 'UNAUTHENTICATED', 'Account is not active');
    if (Number(p.sv ?? -1) !== loaded.sv) throw new ApiError(401, 'TOKEN_REVOKED', 'This session has ended. Sign in again.');
    if (typeof p.jti === 'string' && (await db.query('SELECT 1 FROM revoked_tokens WHERE jti = $1', [p.jti])).rows.length) throw new ApiError(401, 'TOKEN_REVOKED', 'You have signed out. Sign in again.');
    // Roles come from the token; a role change bumps session_version, so a stale token never reaches here.
    req.gp2 = { ...loaded.user, roles: (p.roles as Gp2Role[]).filter(r => ROLE_PORTAL[r] === p.portal), scope: p.scope ?? {} };
    req.jti = typeof p.jti === 'string' ? p.jti : null; req.exp = p.exp;
  };
  const authed = (portal: Portal | null) => (req: Request, _res: Response, next: NextFunction) => { authenticate(req as Gp2Request, portal).then(() => next(), next); };
  const roles = (...allowed: Gp2Role[]) => (req: Request, _res: Response, next: NextFunction) => {
    const user = (req as Gp2Request).gp2!;
    if (!user.roles.some(r => allowed.includes(r))) return next(new ApiError(403, 'FORBIDDEN_ROLE', `This action needs one of: ${allowed.join(', ')}`));
    next();
  };
  const idempotencyKey = (req: Request) => {
    const key = req.get('idempotency-key');
    if (!key) throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    if (!IDEMPOTENCY_KEY.test(key)) throw new ApiError(400, 'VALIDATION_FAILED', 'Idempotency-Key must be 8-128 characters: letters, digits, . _ : -');
    return key;
  };

  // rules: values every portal form needs (F-11). The server checks them again on every write.
  router.get('/auth/me', authed(null), wrap(async (req, res) => res.json({ user: req.gp2, rules: { minReasonChars: Number(await setting(db, 'min_reason_chars', 15)) }, ledgerKind: o.ledger?.kind ?? null })));
  router.post('/auth/logout', authed(null), wrap(async (req, res) => {
    if (req.jti) await db.query('INSERT INTO revoked_tokens (jti, user_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT (jti) DO NOTHING', [req.jti, req.gp2!.id, new Date((req.exp ?? Date.now() / 1000 + 86_400) * 1000)]);
    await audit(db, { action: 'auth.logout', outcome: 'ok', userId: req.gp2!.id, requestId: requestId(req), detail: { portal: req.gp2!.portal } });
    res.json({ ok: true });
  }));

  // ---- per portal ---------------------------------------------------------------------------------------------
  /** Sends an operation as API Design §2.4 shows it: 202 with Location, or the outcome; errors in the §2.5 body. */
  const sendOperation = (req: Gp2Request, res: Response, portal: Portal, r: { status: number; replayed: boolean; operation: ReturnType<typeof view> }) => {
    if (r.replayed) res.setHeader('Idempotent-Replayed', 'true');
    const op = r.operation;
    if (r.status === 202) {
      res.setHeader('Location', `/api/v1/${portal}/operations/${op.operationId}`); res.setHeader('Retry-After', '2');
      return res.status(202).json({ operationId: op.operationId, state: op.state, ledgerStatus: op.ledgerStatus, projectionStatus: op.projectionStatus, pendingHolds: op.pendingHolds });
    }
    if (r.status < 400) return res.status(r.status).json(op);
    const rule = op.rule ?? 'INTERNAL';
    return res.status(r.status).json({ error: {
      code: ruleCode(rule), message: `The operation was ${op.state}: ${rule}`, operationId: op.operationId, rule,
      recordedOnLedger: op.state === 'rejected', retryable: rule === 'CONCURRENT_UPDATE' || rule === 'LEDGER_UNAVAILABLE', state: op.state, ...(op.result ? { details: op.result } : {})
    }, requestId: requestId(req) });
  };

  for (const portal of PORTALS) {
    const base = `/${portal}`;
    const served = o.portals.includes(portal);
    router.use(base, (_req, _res, next) => served ? next() : next(new ApiError(404, 'NOT_FOUND', `This server does not serve the ${portal} portal`)));
    router.get(`${base}/health`, (_req, res) => { res.json({ ok: true, portal, ledger: o.ledger?.kind ?? null }); });
    router.use(base, authed(portal));

    router.get(`${base}/operations`, wrap(async (req, res) => {
      if (req.query.mine !== undefined && req.query.mine !== 'true') throw new ApiError(400, 'INVALID_FILTER', 'Only mine=true is supported; open operations of others are under /ops/reconciliation');
      const states = parseStates(req.query.state);
      const key = req.query.idempotencyKey;
      if (key !== undefined && (typeof key !== 'string' || !IDEMPOTENCY_KEY.test(key))) throw new ApiError(400, 'INVALID_FILTER', 'idempotencyKey must be 8-128 characters: letters, digits, . _ : -');
      const rows = (await db.query<OperationRow>(`SELECT operation_id, user_id, portal, kind, ref_type, ref_id, fabric_identity, ledger_args, ledger_payload_hash, request_payload_hash,
          state, rule, result, projection_status, created_at, resolved_at, ${PENDING_HOLDS_SELECT} FROM operations o WHERE user_id = $1 AND portal = $2 AND ($3::text[] IS NULL OR state = ANY($3)) AND ($4::text IS NULL OR idempotency_key = $4) ORDER BY created_at DESC LIMIT 100`,
      [req.gp2!.id, portal, states, key ?? null])).rows;
      res.json({ items: rows.map(r => ({ ...view(r), createdAt: new Date(r.created_at).toISOString() })) });
    }));

    router.get(`${base}/operations/:operationId`, wrap(async (req, res) => {
      const row = await getOperation(db, String(req.params.operationId));
      if (!row || row.user_id !== req.gp2!.id || row.portal !== portal) throw new ApiError(404, 'NOT_FOUND', 'Not found');
      res.json({ ...view(row), createdAt: new Date(row.created_at).toISOString(), resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null });
    }));

    router.get(`${base}/events`, wrap(async (req, res) => streamEvents(req, res, portal)));
  }

  // ---- ops: reconciliation (API Design §6) --------------------------------------------------------------------
  router.get('/ops/reconciliation/operations', roles('Management', 'Auditor', 'Admin'), wrap(async (req, res) => {
    const states = parseStates(req.query.state ?? 'unknown,needs_reconciliation');
    const rows = (await db.query<OperationRow & { attempts: number }>(`SELECT o.operation_id, o.user_id, o.portal, o.kind, o.ref_type, o.ref_id, o.state, o.rule, o.projection_status, o.created_at,
        (SELECT count(*)::int FROM operation_attempts a WHERE a.operation_id = o.operation_id) AS attempts, ${PENDING_HOLDS_SELECT}
      FROM operations o WHERE ($1::text[] IS NULL OR o.state = ANY($1)) ORDER BY o.created_at LIMIT 200`, [states])).rows;
    res.json({ items: rows.map(r => ({ operationId: r.operation_id, portal: r.portal, userId: r.user_id, kind: r.kind, ref: { type: r.ref_type, id: r.ref_id }, state: r.state, rule: r.rule ?? undefined,
      projectionStatus: r.projection_status, attempts: r.attempts, pendingHolds: r.pending_holds ?? [], createdAt: new Date(r.created_at).toISOString() })) });
  }));

  router.post('/ops/reconciliation/operations/:operationId/check', roles('Management'), wrap(async (req, res) => {
    idempotencyKey(req);
    const target = await getOperation(db, String(req.params.operationId));
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    // Only the process that serves the operation's portal holds the identity to send it again (DBC-05).
    // A lease held by another process is respected (DBC-06): the answer says so instead of taking the operation over.
    if (!target.resolved_at && o.portals.includes(target.portal)) await resumeOne(deps(), target.operation_id, o.reconcileAlertMs ?? 15 * 60_000);
    const after = await getOperation(db, target.operation_id);
    const lease = (await db.query<{ lease_owner: string | null }>('SELECT lease_owner FROM operations WHERE operation_id = $1 AND lease_until > now()', [target.operation_id])).rows[0];
    await audit(db, { action: 'gp2.reconciliation.check', outcome: 'ok', userId: req.gp2!.id, target: target.operation_id, requestId: requestId(req), detail: { before: target.state, after: after.state } });
    res.json({ operationId: after.operation_id, before: target.state, state: after.state, rule: after.rule ?? undefined, ...(lease?.lease_owner ? { leaseHeldBy: lease.lease_owner } : {}),
      ...(o.portals.includes(target.portal) ? {} : { servedBy: target.portal }) });
  }));

  router.post('/ops/reconciliation/operations/:operationId/void', roles('Management'), wrap(async (req, res) => {
    const key = idempotencyKey(req);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500) throw new ApiError(422, 'REASON_TOO_SHORT', 'A reason of 10 to 500 characters is required');
    const target = await getOperation(db, String(req.params.operationId));
    if (!target) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    const existing = (await db.query('SELECT 1 FROM operations WHERE user_id = $1 AND idempotency_key = $2', [req.gp2!.id, key])).rows.length > 0;
    if (!existing && !['unknown', 'needs_reconciliation'].includes(target.state)) {
      throw new ApiError(409, 'INVALID_STATE', `Only an operation in unknown or needs_reconciliation can be voided (this one is ${target.state})`);
    }
    const signer = o.identities.get(target.fabric_identity);
    if (!signer) throw new ApiError(500, 'INTERNAL', `Unknown identity ${target.fabric_identity}`);
    const targetScope: Record<string, string> = { msp: signer.msp, role: signer.role };
    if (signer.scopeAttr && signer.scopeValue) targetScope[signer.scopeAttr.replace('wq.', '')] = signer.scopeValue;
    const reasonCommitment = protectText(reason);
    const r = await runOperation(deps(), {
      userId: req.gp2!.id, portal: 'ops', idempotencyKey: key, kind: 'VoidOperation', refType: 'operation', refId: target.operation_id, identity: 'wq-reconciler',
      http: { method: 'POST', route: '/api/v1/ops/reconciliation/operations/:operationId/void', params: { operationId: target.operation_id }, body: { reason } },
      ledgerArgs: { targetOperationId: target.operation_id, targetOpType: target.kind, targetScope, targetPayloadHash: target.ledger_payload_hash, reasonHash: reasonCommitment!.hash },
      tx1: content('operation', target.operation_id, req.gp2!.id, [{ field: 'void_reason', text: reason, commitment: reasonCommitment }])
    });
    if (!r.replayed) await audit(db, { action: 'gp2.reconciliation.void', outcome: r.operation.state === 'committed' ? 'ok' : r.operation.state === 'rejected' || r.operation.state === 'failed' ? r.operation.state : 'pending', userId: req.gp2!.id, target: target.operation_id, requestId: requestId(req), detail: { reason, operationId: r.operation.operationId } });
    sendOperation(req, res, 'ops', r);
  }));

  // ---- Phase 01: Request & Approval ----------------------------------------------------------------------------
  const phaseContext: Parameters<typeof phase01Routes>[1] = {
    db, ledger: o.ledger, identities: o.identities, deps, wrap: wrap as never, roles: roles as never, idempotencyKey, sendOperation: sendOperation as never,
    fail: (status, code, message, extra) => { throw new ApiError(status, code, message, extra); }, serialPepper: o.serialPepper ?? null
  };
  phase01Routes(router, phaseContext);
  // ---- Phase 02: Inventory & Fulfilment ------------------------------------------------------------------------
  phase02Routes(router, phaseContext);
  // ---- Phase 03: Procurement & Supplier -----------------------------------------------------------------------
  phase03Routes(router, phaseContext);
  phase04Routes(router, phaseContext);
  // ---- Phase 05: AI & Forecasting ------------------------------------------------------------------------------
  forecastRoutes(router, phaseContext);
  // ---- Closure: account administration (FR-SC-03) and audit reads (FR-AU-01) --------------------------------------
  adminRoutes(router, phaseContext);

  // ---- SSE ----------------------------------------------------------------------------------------------------
  /**
   * Operation notices for this user in this portal; Management, Auditor and Admin in ops also get reconciliation
   * notices. Only the DTO fields below leave the server (DBC-35). The stream reads gp2_events, so it also carries
   * notices written by another process (the Resumer or the Projector).
   */
  async function streamEvents(req: Gp2Request, res: Response, portal: Portal) {
    const user = req.gp2!;
    const supervisor = portal === 'ops' && user.roles.some(r => ['Management', 'Auditor', 'Admin'].includes(r));
    const given = req.get('last-event-id') ?? (typeof req.query.lastEventId === 'string' ? req.query.lastEventId : undefined);
    let last = given !== undefined && /^\d+$/.test(given) ? Number(given)
      : Number((await db.query<{ n: string }>('SELECT COALESCE(max(seq), 0) AS n FROM gp2_events')).rows[0].n);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`retry: 3000\n: connected\n\n`);
    let closed = false; let busy = false;
    const poll = async () => {
      if (closed || busy) return; busy = true;
      try {
        const rows = (await db.query<{ seq: string; operation_id: string | null; kind: string; payload: Record<string, unknown>; at: string }>(`SELECT seq, operation_id, kind, payload, at FROM gp2_events
          WHERE seq > $1 AND ((portal = $2 AND user_id = $3 AND kind <> 'reconciliation') OR ($4 AND kind = 'reconciliation')) ORDER BY seq LIMIT 200`, [last, portal, user.id, supervisor])).rows;
        for (const r of rows) {
          last = Number(r.seq);
          const p = r.payload ?? {};
          const dto = { operationId: r.operation_id, state: p.state, rule: p.rule, projectionStatus: p.projectionStatus, at: new Date(r.at).toISOString() };
          res.write(`id: ${r.seq}\nevent: ${r.kind}\ndata: ${JSON.stringify(dto)}\n\n`);
        }
      } catch (err) { logger.warn('gp2_sse_poll_failed', { error: String(err) }); } finally { busy = false; }
    };
    await poll();
    const timer = setInterval(() => { void poll(); }, o.ssePollMs ?? 500);
    const ping = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, 20_000);
    req.on('close', () => { closed = true; clearInterval(timer); clearInterval(ping); });
  }

  // ---- errors -------------------------------------------------------------------------------------------------
  router.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Not found')));
  router.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const id = requestId(req as Gp2Request);
    if (err instanceof ApiError) return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra }, requestId: id });
    if (err instanceof OperationError) return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra }, requestId: id });
    if ((err as { type?: string }).type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'The body is not valid JSON' }, requestId: id });
    logger.error('gp2_request_failed', { requestId: id, error: String(err) });
    return res.status(500).json({ error: { code: 'INTERNAL', message: 'Internal error' }, requestId: id });
  });
  return router;
}

const STATES = ['pending', 'in_flight', 'committed', 'rejected', 'failed', 'unknown', 'needs_reconciliation', 'voided'];
function parseStates(v: unknown): string[] | null {
  if (v === undefined || v === '') return null;
  if (typeof v !== 'string') throw new ApiError(400, 'INVALID_FILTER', 'state must be a comma-separated list');
  const list = v.split(',').flatMap(s => s === 'open' ? ['pending', 'in_flight', 'unknown', 'needs_reconciliation'] : [s]);
  if (list.some(s => !STATES.includes(s))) throw new ApiError(400, 'INVALID_FILTER', `state must be open or among ${STATES.join(', ')}`);
  return list;
}
