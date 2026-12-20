// Rollback of the GP2 demo-account isolation under concurrent administrative changes, on real PostgreSQL with
// several simultaneous sessions (PGlite has one connection, so the unit tests cannot show locking).
// Never run it on the team's or the evaluation database: it creates and drops scratch databases copied from
// BASE_DB, which must be a scratch database where the remediation was applied with --rollback-file ROLLBACK_FILE
// (and nothing else changed since). Usage (libpq environment for the connection, PGDATABASE unused):
//   PGHOST=... PGPORT=... PGUSER=... PGPASSWORD=... BASE_DB=rb_base ROLLBACK_FILE=/path/rollback.sql \
//     node evaluation/closure/rollback-concurrency.mjs
// A. An administrative change holds the account's row while the rollback starts: the rollback waits for it, then
//    sees the change and aborts as a whole (ROLLBACK_ABORTED); the change stays, nothing is restored.
// B. The rollback holds the rows while an administrative change made against the remediated state arrives: the
//    change waits, then matches nothing (its version is stale); the rollback restores everything; a new change made
//    against the restored state applies.
// C. Two copies of the rollback at the same moment: one restores, the other waits and aborts; one set of history rows.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE_DB; const FILE = process.env.ROLLBACK_FILE;
if (!BASE || !FILE) { console.error('Set BASE_DB and ROLLBACK_FILE'); process.exit(2); }
if (/^(wethaq|postgres)$/.test(BASE)) { console.error('BASE_DB must be a scratch database'); process.exit(2); }
const ACCOUNTS = ['USR-UNITA', 'USR-AUD-1', 'USR-MGT-2', 'USR-PROC-1', 'USR-SUP-1', 'USR-SUP-2', 'USR-RCV-DS', 'USR-RCV-DC', 'USR-CAR-1', 'USR-CAR-2'];
const ROLLBACK_ACTOR = 'system:gp2-demo-isolation-rollback';
let pass = 0; let fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` -- ${detail}` : ''}`); };
const tmp = mkdtempSync(join(tmpdir(), 'wq-rbconc-'));

/** Runs psql; resolves with exit code, output and how long it took. */
function psql(db, args) {
  const started = Date.now();
  return new Promise(resolve => {
    const p = spawn('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', db, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
    p.on('close', code => resolve({ code, out: out.trim(), ms: Date.now() - started }));
  });
}
const q = async (db, sql) => (await psql(db, ['-c', sql])).out;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const list = ACCOUNTS.map(a => `'${a}'`).join(',');
const STATE = `SELECT string_agg(u.user_id || ':' || u.role_id || ':' || coalesce(u.portal,'-') || ':' || u.session_version || ':' || u.active || ':' ||
  coalesce((SELECT string_agg(role, '+' ORDER BY role) FROM user_roles r WHERE r.user_id = u.user_id), ''), ' ' ORDER BY u.user_id) FROM users u WHERE u.user_id IN (${list})`;
const rollbackRows = db => q(db, `SELECT count(*) FROM permission_changes WHERE actor_id = '${ROLLBACK_ACTOR}'`);

async function scratch(name) {
  const db = `${BASE}_${name}_${Date.now().toString(36)}`;
  const made = await psql('postgres', ['-c', `CREATE DATABASE ${db} TEMPLATE ${BASE}`]);
  if (made.code !== 0) throw new Error(`could not copy ${BASE}: ${made.out}`);
  return db;
}
const drop = db => psql('postgres', ['-c', `DROP DATABASE IF EXISTS ${db}`]);

// A ------------------------------------------------------------------------------------------------------------
{
  const db = await scratch('a');
  const admin = psql(db, ['-c', "BEGIN; UPDATE users SET active = false WHERE user_id = 'USR-CAR-1'; SELECT pg_sleep(3); COMMIT;"]);
  await sleep(700);
  const rollback = await psql(db, ['-f', FILE]);
  const adminDone = await admin;
  check('A: the administrative change commits', adminDone.code === 0, adminDone.out);
  check('A: the rollback waited for the row lock', rollback.ms >= 1500, `${rollback.ms} ms`);
  check('A: the rollback aborted as a whole', rollback.code !== 0 && /ROLLBACK_ABORTED: account USR-CAR-1/.test(rollback.out), rollback.out.split('\n').pop());
  check('A: the change made during the rollback is kept', (await q(db, "SELECT active FROM users WHERE user_id = 'USR-CAR-1'")) === 'f');
  check('A: no account was restored (no rollback history rows)', (await rollbackRows(db)) === '0');
  check('A: every account still has the GP2 role', (await q(db, `SELECT count(*) FROM users WHERE user_id IN (${list}) AND role_id = 'ROLE-GP2'`)) === '10');
  await drop(db);
}

// B ------------------------------------------------------------------------------------------------------------
{
  const db = await scratch('b');
  const svBefore = Number(await q(db, "SELECT session_version FROM users WHERE user_id = 'USR-SUP-2'"));
  // The same rollback file with a pause before COMMIT, so its row locks are held while the change arrives.
  const held = join(tmp, 'held.sql');
  writeFileSync(held, readFileSync(FILE, 'utf8').replace(/^COMMIT;\s*$/m, 'SELECT pg_sleep(3);\nCOMMIT;'));
  const rollback = psql(db, ['-f', held]);
  await sleep(700);
  const stale = await psql(db, ['-c', `UPDATE users SET active = false WHERE user_id = 'USR-SUP-2' AND session_version = ${svBefore} RETURNING user_id`]);
  const done = await rollback;
  check('B: the rollback restores and commits', done.code === 0, done.out.split('\n').pop());
  check('B: the stale administrative change waited for the rollback', stale.ms >= 1500, `${stale.ms} ms`);
  check('B: the stale change matched nothing (version moved on)', stale.code === 0 && stale.out === '', `rows: ${stale.out || 'none'}`);
  check('B: the account stays active', (await q(db, "SELECT active FROM users WHERE user_id = 'USR-SUP-2'")) === 't');
  const svAfter = Number(await q(db, "SELECT session_version FROM users WHERE user_id = 'USR-SUP-2'"));
  check('B: session_version only increased', svAfter > svBefore, `${svBefore} -> ${svAfter}`);
  check('B: ten accounts restored, ten history rows', (await rollbackRows(db)) === '10' && (await q(db, `SELECT count(*) FROM users WHERE user_id IN (${list}) AND role_id <> 'ROLE-GP2'`)) === '10');
  const fresh = await psql(db, ['-c', `UPDATE users SET active = false WHERE user_id = 'USR-SUP-2' AND session_version = ${svAfter} RETURNING user_id`]);
  check('B: a change made against the restored state applies', fresh.out === 'USR-SUP-2', fresh.out);
  await drop(db);
}

// C ------------------------------------------------------------------------------------------------------------
{
  const db = await scratch('c');
  const before = await q(db, STATE);
  const [one, two] = await Promise.all([psql(db, ['-f', FILE]), sleep(100).then(() => psql(db, ['-f', FILE]))]);
  const ok = [one, two].filter(r => r.code === 0).length;
  const aborted = [one, two].filter(r => r.code !== 0 && /ROLLBACK_ABORTED/.test(r.out)).length;
  check('C: exactly one rollback restores', ok === 1, `${ok} succeeded`);
  check('C: the other one aborts', aborted === 1, [one, two].map(r => r.out.split('\n').pop()).join(' | '));
  check('C: one set of history rows', (await rollbackRows(db)) === '10');
  check('C: the state changed once (restored)', (await q(db, STATE)) !== before);
  await drop(db);
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
