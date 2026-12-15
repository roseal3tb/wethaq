import { randomBytes } from 'node:crypto';
/** Runtime configuration, read from environment variables (see .env.example). */
export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  jwtTtl: string;
  /** Demonstration role switching (POST /auth/switch). Off unless DEMO_ROLE_SWITCH=true; always off when NODE_ENV=production. */
  demoRoleSwitch: boolean;
  /** Demonstration tools (POST /demo/invalid). Always off when NODE_ENV=production. */
  demoTools: boolean;
  ledgerMode: 'local' | 'fabric';
  corsOrigin?: string;
  /** Hours before a temporary password issued by an administrator stops working (default 24). */
  tempPasswordHours: number;
  production: boolean;
  /** Background reconciliation of pending ledger operations, in milliseconds (0 = off). */
  reconcileIntervalMs: number;
  /** An operation whose transaction id the ledger still does not know after this long is treated as never committed. */
  pendingExpiryMs: number;
  /** GP2: the portal this process serves (PORTAL), or 'all' for a single development process. */
  portal: 'all' | 'ops' | 'unit' | 'supplier' | 'delivery';
  /** GP2: how long a write waits for its commit status before answering 202 (COMMIT_WAIT_MS, API §2.4). */
  commitWaitMs: number;
  /** GP2: new attempts after an MVCC or phantom conflict before CONCURRENT_UPDATE (MVCC_RETRIES). */
  mvccRetries: number;
  /** GP2: an open operation the ledger cannot answer for becomes needs_reconciliation after this (RECONCILE_ALERT_MINUTES). */
  reconcileAlertMs: number;
  /** GP2: Resumer pass interval (RESUME_INTERVAL_S, 0 = only after a restart). */
  resumeIntervalMs: number;
  /** GP2: role identities file (ROLE_IDENTITIES, default ../fabric/role-identities.conf). */
  roleIdentities: string;
}

const WEAK_SECRETS = ['wethaq-dev-secret-change-me', 'change-me-to-a-long-random-string'];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  // Outside production a missing or publicly known secret is replaced by a random one for this process,
  // so a token cannot be forged with a value printed in the repository. Sessions end when the API restarts.
  const given = env.JWT_SECRET || '';
  const jwtSecret = production || (given && !WEAK_SECRETS.includes(given)) ? given : randomBytes(32).toString('hex');
  if (production && (jwtSecret.length < 32 || WEAK_SECRETS.includes(jwtSecret))) throw new Error('JWT_SECRET must be set to a random value of at least 32 characters in production');
  const ledgerMode = (env.LEDGER_MODE || 'local') as Config['ledgerMode'];
  if (!['local', 'fabric'].includes(ledgerMode)) throw new Error('LEDGER_MODE must be local or fabric');
  if (production && env.DEMO_PASSWORD) throw new Error('DEMO_PASSWORD must not be set in production: demonstration accounts are for local demonstrations only');
  const portal = (env.PORTAL || 'all') as Config['portal'];
  if (!['all', 'ops', 'unit', 'supplier', 'delivery'].includes(portal)) throw new Error('PORTAL must be all, ops, unit, supplier or delivery');
  const corsOrigin = env.CORS_ORIGIN || undefined;
  if (corsOrigin && corsOrigin !== '*' && !/^https?:\/\/[^/\s]+$/.test(corsOrigin)) throw new Error('CORS_ORIGIN must be an origin such as https://example.com');
  if (corsOrigin === '*') throw new Error('CORS_ORIGIN=* is not allowed: name the dashboard origin');
  return {
    port: Number(env.PORT || 4000),
    databaseUrl: env.DATABASE_URL || 'postgres://wethaq:wethaq@127.0.0.1:5434/wethaq',
    jwtSecret,
    jwtTtl: env.JWT_TTL || '8h',
    demoRoleSwitch: !production && env.DEMO_ROLE_SWITCH === 'true',
    demoTools: !production && env.DEMO_TOOLS !== 'false',
    ledgerMode,
    corsOrigin,
    tempPasswordHours: Number(env.TEMP_PASSWORD_HOURS || 24),
    production,
    reconcileIntervalMs: Number(env.RECONCILE_INTERVAL_MS ?? 30_000),
    pendingExpiryMs: Number(env.PENDING_EXPIRY_MS ?? 5 * 60_000),
    portal,
    commitWaitMs: Number(env.COMMIT_WAIT_MS ?? 2000),
    mvccRetries: Number(env.MVCC_RETRIES ?? 20),
    reconcileAlertMs: Number(env.RECONCILE_ALERT_MINUTES ?? 15) * 60_000,
    resumeIntervalMs: Number(env.RESUME_INTERVAL_S ?? 10) * 1000,
    roleIdentities: env.ROLE_IDENTITIES || '../fabric/role-identities.conf'
  };
}
