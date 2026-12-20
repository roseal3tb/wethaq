/**
 * GP1/GP2 access isolation for databases seeded before the demo SQL fix (FINDINGS F-01).
 *
 *   npx tsx src/cli/isolate-gp2-demo-accounts.ts              dry run (default): prints the plan, changes nothing
 *   npx tsx src/cli/isolate-gp2-demo-accounts.ts --apply      applies it in one transaction and verifies it
 *   npx tsx src/cli/isolate-gp2-demo-accounts.ts --apply --rollback-file <path>   also writes the rollback SQL
 *
 * Reads DATABASE_URL (wethaq-api/.env). Only the ten GP2-only demo accounts created by evaluation/gf/gf-demo.sql and
 * evaluation/demo/gp2-demo-reference.sql are considered, by user id and email; an account that is also a real GP1
 * account (a 'gp1-legacy' GP2 role) is never changed. The affected accounts are signed out of GP1 and GP2
 * (session_version + 1) and sign in again to their portal. Running it twice changes nothing the second time.
 *
 * Before --apply on a team database: take the coordinated PostgreSQL + Fabric backup (Runbook §8). The change is
 * off-chain only (users table); nothing is written to the ledger. Rollback: `psql -v ON_ERROR_STOP=1 -f <file>` with
 * the SQL written by --apply, or restore the backup. That SQL restores nothing unless every account is still exactly
 * as this run left it (ROLLBACK_ABORTED otherwise), and it never lowers session_version.
 */
import { writeFileSync } from 'node:fs';
import '../env.js';
import { loadConfig } from '../config.js';
import { postgres } from '../db.js';
import { isolateGp2DemoAccounts, rollbackSql } from '../services/gp2DemoIsolation.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const rollbackIdx = args.indexOf('--rollback-file');
const rollbackFile = rollbackIdx >= 0 ? args[rollbackIdx + 1] : undefined;
const unknown = args.filter((a, i) => !['--apply', '--rollback-file'].includes(a) && i !== rollbackIdx + 1);
if (unknown.length || (rollbackIdx >= 0 && !rollbackFile)) {
  console.error('Usage: npx tsx src/cli/isolate-gp2-demo-accounts.ts [--apply] [--rollback-file <path>]');
  process.exit(2);
}

const db = postgres(loadConfig().databaseUrl);
try {
  const report = await isolateGp2DemoAccounts(db, { apply });
  console.log(`Mode: ${report.mode}${apply ? '' : ' (nothing written; run with --apply to change)'}`);
  for (const p of report.plans) {
    const b = p.before ? `GP1 role ${p.before.gp1Role ?? '?'} (${p.before.roleId}), GP2 roles ${p.before.gp2Roles.join('+') || 'none'}, session ${p.before.sessionVersion}` : 'not in this database';
    console.log(`  ${p.id.padEnd(11)} ${p.email.padEnd(26)} ${p.decision.padEnd(19)} ${b}${p.after ? ` -> GP2 Portal, session ${p.after.sessionVersion}` : ''}`);
  }
  for (const v of report.verification) if (!v.ok) console.log(`  VERIFY FAILED ${v.id}: ${v.detail}`);
  console.log(`${apply ? 'Changed' : 'Would change'}: ${report.changed} account(s). Verification: ${report.verification.filter(v => v.ok).length}/${report.verification.length} ok.`);
  if (apply && report.changed) {
    const sql = rollbackSql(report);
    if (rollbackFile) { writeFileSync(rollbackFile, sql + '\n', { mode: 0o600 }); console.log(`Rollback SQL written to ${rollbackFile}`); }
    else console.log('\nRollback SQL (keep it; it re-opens F-01):\n' + sql);
  }
} catch (err) {
  console.error(`Nothing was changed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally { await db.close(); }
