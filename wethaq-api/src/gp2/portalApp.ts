import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { Gp2AppOptions } from '../app.js';
import { logger } from '../logger.js';
import { gp2Router } from './routes.js';

/** GP2-only HTTP server: does not construct GP1's ledger or start its synchronizer. */
export function createPortalApp(db: Db, config: Pick<Config, 'jwtSecret' | 'jwtTtl' | 'corsOrigin'>, gp2: Gp2AppOptions) {
  if (gp2.portals.length !== 1 || !gp2.ledger) throw new Error('A single portal and a supply ledger are required');
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use((req, res, next) => {
    const incoming = req.get('x-request-id');
    const id = incoming && /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    (req as Request & { requestId: string }).requestId = id;
    res.setHeader('X-Request-Id', id);
    const started = Date.now();
    res.on('finish', () => logger.info('http', { requestId: id, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started }));
    next();
  });
  if (config.corsOrigin) app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', config.corsOrigin!);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key, X-Request-Id, Last-Event-ID');
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Location, Retry-After, Idempotent-Replayed');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.get('/api/health/live', (_req, res) => res.json({ ok: true }));
  app.get('/api/health/ready', async (_req, res) => {
    const database = await db.query('SELECT 1').then(() => true, () => false);
    const ledger = await gp2.ledger!.lastBlock().then(() => true, () => false);
    const projector = database && ledger && gp2.projectorHealth
      ? await gp2.projectorHealth().then(h => h.ok, () => false) : undefined;
    const ok = database && ledger && (projector ?? true);
    res.status(ok ? 200 : 503).json({ ok, portal: gp2.portals[0], ledger: gp2.ledger!.kind, checks: { database, ledger, ...(projector !== undefined ? { projector } : {}) } });
  });
  app.use('/api/v1', gp2Router({ db, jwtSecret: config.jwtSecret, jwtTtl: config.jwtTtl, ...gp2 }));
  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (err as { type?: string })?.type;
    if (type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'The body is not valid JSON' } });
    if (type === 'entity.too.large') return res.status(413).json({ error: { code: 'VALIDATION_FAILED', message: 'The body is too large' } });
    logger.error('portal_http_error', { error: String(err) });
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Internal error' } });
  });
  return app;
}
