// Drill on the disposable Fabric fixture: upgrade to the audit-fixes code, per-column tamper check (WA-20), and a
// restore of an older PostgreSQL backup without an account that acted later (WA-19). Prints no secrets.
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
const C = 'wethaq-recovered',
  IMG = 'wethaq-auditfix-api:drill',
  PG = `${C}-postgres-1`;
const env = Object.fromEntries(
  JSON.parse(execFileSync('docker', ['inspect', `${C}-api-1`, '--format', '{{json .Config.Env}}'])).map((x) => [
    x.slice(0, x.indexOf('=')),
    x.slice(x.indexOf('=') + 1),
  ]),
);
const PW = fs
  .readFileSync(process.argv[2], 'utf8')
  .match(/^DEMO_PASSWORD=(.*)$/m)[1]
  .replace(/^['"]|['"]$/g, '');
const out = [];
const log = (name, ok, detail) => {
  const l = `${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ': ' + detail : ''}`;
  out.push(l);
  console.log(l);
};
const psql = (db, sql) =>
  execFileSync('docker', ['exec', '-i', PG, 'psql', '-U', 'wethaq', '-d', db, '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql })
    .toString()
    .trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dbUrl = (db) => env.DATABASE_URL.replace(/\/[^/?]+(\?|$)/, `/${db}$1`);
const binds = JSON.parse(execFileSync('docker', ['inspect', `${C}-api-1`, '--format', '{{json .HostConfig.Binds}}'])).flatMap((b) => [
  '-v',
  b,
]);
const envFile = '/tmp/drill.env';
const writeEnv = (db) =>
  fs.writeFileSync(
    envFile,
    Object.entries({ ...env, DATABASE_URL: dbUrl(db) })
      .filter(([k]) => !['PATH'].includes(k))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n'),
    { mode: 0o600 },
  );
const run = (name, db, cmd, port) => {
  writeEnv(db);
  return spawnSync(
    'docker',
    [
      'run',
      ...(port ? ['-d'] : ['--rm']),
      '--name',
      name,
      '--network',
      `${C}_fabric`,
      '-u',
      '0',
      '--env-file',
      envFile,
      ...binds,
      ...(port ? ['-p', `127.0.0.1:${port}:4000`] : []),
      IMG,
      'node_modules/.bin/tsx',
      ...cmd,
    ],
    { encoding: 'utf8' },
  );
};
const stop = (n) => spawnSync('docker', ['rm', '-f', n]);
const O = 'http://127.0.0.1:4111',
  A = O + '/api/v1';
const j = async (m, u, t, b) => {
  const r = await fetch(u, {
    method: m,
    headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}), 'idempotency-key': randomUUID() },
    body: b ? JSON.stringify(b) : undefined,
  });
  let x = null;
  try {
    x = await r.json();
  } catch {}
  return { status: r.status, body: x };
};
const login = async (email, portal, pw = PW) => {
  const r = await j('POST', A + '/auth/login', null, { email, password: pw, portal });
  if (!r.body?.token) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.body.token;
};
const ready = async (s = 60) => {
  let r;
  for (let i = 0; i < s; i++) {
    r = await j('GET', O + '/api/health/ready').catch(() => null);
    if (r?.status === 200) return r;
    await sleep(1000);
  }
  return r;
};
const caughtUp = async (s = 60) => {
  let r;
  for (let i = 0; i < s; i++) {
    r = await j('GET', O + '/api/health/ready').catch(() => null);
    if (r?.body?.projector && r.body.projector.lagBlocks === 0 && r.body.projector.projectedBlock === r.body.projector.ledgerBlock)
      return r;
    await sleep(1000);
  }
  return r;
};
let failed = 0;
const check = (n, ok, d) => {
  if (!ok) failed++;
  log(n, !!ok, d);
};
try {
  // 1. upgrade a copy of the database, then run the new API on it
  for (const db of ['drill', 'drill_old']) psql('postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE);`);
  spawnSync('docker', ['stop', `${C}-api-1`, `${C}-forecast-1`]);
  psql('postgres', 'CREATE DATABASE drill TEMPLATE wethaq;');
  const mig = run('drill-mig', 'drill', ['src/cli/migrate.ts']);
  check(
    'migration on a populated copy',
    mig.status === 0 && /021_projection_integrity/.test(mig.stdout),
    mig.stdout.trim().split('\n').pop(),
  );
  run('drill-api', 'drill', ['src/server.ts'], 4111);
  let r = await caughtUp();
  check(
    'readiness on Fabric knows the ledger height (qscc) and the projector follows it',
    r?.status === 200 && r.body.ledger === 'fabric' && r.body.projector.ok,
    JSON.stringify(r?.body?.projector),
  );
  let rb = run('drill-rb', 'drill', ['src/cli/rebuild.ts']);
  check(
    'rebuild and comparison of every column',
    rb.status === 0 && / 0 differences, 0 typed-table differences/.test(rb.stdout),
    rb.stdout.trim().split('\n').slice(-2).join(' | '),
  );
  // 2. an ordinary backup, then an account created after it that acts on the ledger
  psql('postgres', 'CREATE DATABASE drill_old TEMPLATE drill;'.replace('TEMPLATE drill', ''));
  const dump = spawnSync(
    'docker',
    [
      'exec',
      PG,
      'sh',
      '-c',
      'pg_dump -U wethaq -Fc drill > /tmp/drill.dump && pg_restore -U wethaq --no-owner -d drill_old /tmp/drill.dump',
    ],
    { encoding: 'utf8' },
  );
  check('backup taken and restored into another database', dump.status === 0, dump.stderr.trim().slice(0, 200) || 'pg_dump, pg_restore');
  const adm = await login('admin@wethaq.demo', 'ops');
  const tag = Date.now().toString(36);
  const email = `late-${tag}@wethaq.demo`;
  const mk = await j('POST', A + '/ops/admin/users', adm, {
    name: 'Account after the backup',
    email,
    roles: ['Requester', 'Receiver'],
    portal: 'unit',
    unitId: 'LOC-DS',
    locationId: 'LOC-DS',
  });
  const uid = mk.body?.user?.userId ?? mk.body?.user?.id;
  const g = await j('POST', O + '/api/auth/login', null, { email, password: mk.body.temporaryPassword });
  const pw = 'Drill-' + randomUUID().slice(0, 16);
  await j('POST', O + '/api/auth/password', g.body?.token, { currentPassword: mk.body.temporaryPassword, newPassword: pw });
  const unit = await login(email, 'unit', pw);
  const part = psql(
    'drill',
    "SELECT part_id FROM policies WHERE unit_location_id='LOC-DS' AND authorized AND monthly_quota>5 AND valid_from<=now()::date ORDER BY part_id LIMIT 1;",
  );
  const s = await j('POST', A + '/unit/requests', unit, {
    partId: part,
    quantity: 1,
    priority: 'Routine',
    reasonCode: 'SCHEDULED_MAINTENANCE',
    reason: 'Drill: request by an account created after the backup',
  });
  const id = s.body?.result?.requestId ?? s.body?.ref?.id;
  check('the new account submits a request that Fabric commits', s.status === 201 && s.body?.state === 'committed', `${id} by ${uid}`);
  await caughtUp();
  // 3. WA-20 on Fabric: Verify on a clean request, then one edit per column
  const aud = await login('auditor1@wethaq.demo', 'ops');
  const verify = () => j('GET', A + `/ops/requests/${id}/verify`, aud);
  let v = await verify();
  if (v.status === 404) v = await j('POST', A + `/ops/requests/${id}/verify`, aud);
  check(
    'Verify on the untouched request',
    v.status === 200 && v.body.verified === true,
    JSON.stringify({ verified: v.body?.verified, onLedger: v.body?.onLedger, fields: v.body?.fields?.length ?? v.body?.checks?.length }),
  );
  const edits = {
    requested_by: "'USR-009'",
    priority: "'Urgent'",
    requested_at: "requested_at + interval '1 day'",
    quantity: 'quantity + 1',
    reason: "'edited by hand'",
  };
  const cols = psql(
    'drill',
    "SELECT string_agg(column_name,',') FROM information_schema.columns WHERE table_name='supply_requests';",
  ).split(',');
  for (const [c, e] of Object.entries(edits)) {
    if (!cols.includes(c)) {
      log(`edit ${c}`, null, 'no such column');
      continue;
    }
    psql('drill', `CREATE TABLE IF NOT EXISTS keep_row AS SELECT * FROM supply_requests WHERE request_id='${id}';`);
    try {
      psql('drill', `UPDATE supply_requests SET ${c}=${e} WHERE request_id='${id}';`);
    } catch (x) {
      log(`edit ${c}`, null, String(x.stderr).trim().slice(0, 160));
      continue;
    }
    v = await verify();
    check(
      `edited ${c} is found by Verify`,
      v.status === 200 && v.body.verified === false,
      JSON.stringify(
        (v.body.checks ?? v.body.fields ?? [])
          .filter((x) => x.ok === false || x.match === false || x.verified === false)
          .map((x) => x.field ?? x.name),
      ).slice(0, 200),
    );
    psql('drill', `UPDATE supply_requests s SET ${c}=k.${c} FROM keep_row k WHERE s.request_id=k.request_id;`);
  }
  psql('drill', 'DROP TABLE IF EXISTS keep_row;');
  v = await verify();
  check('after putting the values back Verify is clean again', v.body?.verified === true);
  psql('drill', `UPDATE supply_requests SET priority='Urgent' WHERE request_id='${id}';`);
  rb = run('drill-rb', 'drill', ['src/cli/rebuild.ts']);
  check(
    'the replay comparison finds the same edit and exits non-zero',
    rb.status !== 0 && /priority/.test(rb.stdout + rb.stderr),
    (rb.stdout + rb.stderr)
      .trim()
      .split('\n')
      .filter((x) => /differ|priority/.test(x))
      .slice(0, 2)
      .join(' | ')
      .slice(0, 260),
  );
  psql('drill', `UPDATE supply_requests SET priority='Routine' WHERE request_id='${id}';`);
  stop('drill-api');
  // 4. WA-19: the older database has never heard of the account
  check(
    'the restored database does not know the account',
    psql('drill_old', `SELECT count(*) FROM users WHERE user_id='${uid}';`) === '0',
    uid,
  );
  run('drill-api', 'drill_old', ['src/server.ts'], 4111);
  r = await caughtUp();
  check('the projection passes the block and catches up', r?.status === 200 && r.body.projector.ok, JSON.stringify(r?.body?.projector));
  check(
    'the account is a marked, inactive placeholder',
    /^Unknown account .*\|f\|/.test(psql('drill_old', `SELECT name,active,org_id FROM users WHERE user_id='${uid}';`)),
    psql('drill_old', `SELECT name,active,org_id FROM users WHERE user_id='${uid}';`),
  );
  const m2 = await login('management@wethaq.demo', 'ops');
  const q = await j('GET', A + `/ops/requests/${id}`, m2);
  check('the request is readable in the portal', q.status === 200, `${q.body?.requestId ?? q.body?.request?.requestId}`);
  const sg = await j('POST', A + '/auth/login', null, { email, password: pw, portal: 'unit' });
  check('nobody can sign in as the placeholder', sg.status === 401, String(sg.status));
  const u2 = await login('unit@wethaq.demo', 'unit');
  const s2 = await j('POST', A + '/unit/requests', u2, {
    partId: part,
    quantity: 1,
    priority: 'Routine',
    reasonCode: 'SCHEDULED_MAINTENANCE',
    reason: 'Drill: a new request after the restore',
  });
  check('new requests are committed and projected after the restore', s2.status === 201, `${s2.body?.result?.requestId}`);
  r = await caughtUp();
  rb = run('drill-rb', 'drill_old', ['src/cli/rebuild.ts']);
  check(
    'rebuild after the restore',
    rb.status === 0 && / 0 differences, 0 typed-table differences/.test(rb.stdout),
    rb.stdout.trim().split('\n').slice(-1)[0],
  );
} catch (e) {
  failed++;
  log('drill stopped', false, String(e.stack).slice(0, 600));
} finally {
  stop('drill-api');
  fs.rmSync(envFile, { force: true });
  console.log(`${out.filter((x) => x.startsWith('PASS')).length} passed, ${failed} failed`);
  fs.writeFileSync('/tmp/fabric-fix-drill.txt', out.join('\n') + '\n');
}
