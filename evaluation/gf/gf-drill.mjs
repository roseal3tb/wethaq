// GF E-03 restore drill (RST-1, RST-3; RST-2 is shown in the A-Z run, S15).
//   phase "post"   (API on p00b, after the backup was taken): new writes that the backup cannot hold.
//   phase "verify" (a second API on the drill database restored from that backup): what the restored system says.
// Usage (from wethaq-api): API=... PASS=... DATABASE_URL=... [DRILL_PART=P-1046] node gf-drill.mjs post|verify <state.json> [oldRequestId]
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');

const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? 'demo';
const [phase, stateFile, oldReq] = process.argv.slice(2);
const P = process.env.DRILL_PART ?? 'P-1044';   // an unused serialized part (gf-demo.sql P-1042..1049)
const tok = {}; const portal = {};
let failures = 0; let passes = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const check = (ok, what, extra) => { ok ? passes++ : failures++; log(ok ? 'PASS' : 'FAIL', what, extra === undefined ? '' : JSON.stringify(extra)); };
const sleep = ms => new Promise(res => setTimeout(res, ms));
async function http(who, method, path, body) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = randomUUID();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined };
}
async function write(who, path, body, method = 'POST') {
  const r = await http(who, method, path, body);
  const opId = r.body?.operationId ?? r.body?.error?.operationId;
  if (!opId) return { http: r.status, error: r.body?.error };
  for (let i = 0; i < 1200; i++) {
    const o = (await http(who, 'GET', `/${portal[who]}/operations/${opId}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return o;
    await sleep(100);
  }
  throw new Error(`operation ${opId} did not settle`);
}
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['aud', 'auditor1@wethaq.demo', 'ops'], ['unitA', 'unita@wethaq.demo', 'unit']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token; portal[who] = p;
}
const pg = new Client({ connectionString: process.env.DATABASE_URL }); await pg.connect();

if (phase === 'post') {
  log('E-03 post-backup writes on', API, 'database', process.env.DATABASE_URL.replace(/:[^:@/]*@/, ':***@'));
  const serials = [1, 2, 3].map(n => `${P}-DRILL-S${n}`);
  const have = (await http('wh', 'GET', '/ops/inventory')).body.items.find(s => s.partId === P && s.locationId === 'LOC-CW');
  const os = have ? { state: 'committed', note: 'already registered after the backup (first attempt)', onHand: have.onHand } : await write('wh', '/ops/inventory/opening-stock', { partId: P, locationId: 'LOC-CW', onHand: 3, serials, source: 'Physical count (synthetic) for the E-03 restore drill' });
  check(os.state === 'committed', `RegisterOpeningStock ${P} with 3 serials after the backup`, { state: os.state, rule: os.rule, error: os.error, note: os.note });
  const pol = await write('mgt', `/ops/policies/LOC-DS/${P}`, { authorized: true, monthlyQuota: 20, validFrom: new Date().toISOString().slice(0, 10) }, 'PUT');
  check(pol.state === 'committed', `SetPolicy LOC-DS/${P} after the backup`, { state: pol.state, rule: pol.rule });
  const reason = 'E-03 drill: written after the backup, so the backup cannot hold this text';
  const rq = await write('unitA', '/unit/requests', { partId: P, quantity: 1, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason });
  check(rq.state === 'committed', 'SubmitRequest with a reason after the backup', { state: rq.state, rule: rq.rule, id: rq.result?.requestId });
  const v = (await http('aud', 'GET', `/ops/requests/${rq.result.requestId}/verify`)).body;
  check(v.reason.status === 'Verified', 'on p00b the new reason is Verified before the drill', v.reason);
  const sids = (await pg.query('SELECT n.sid, n.serial_no FROM serial_numbers n WHERE n.part_id = $1 ORDER BY n.serial_no', [P])).rows;
  check(sids.length === 3 && sids.every(s => s.serial_no), 'on p00b the 3 serial numbers are held off-chain by sid', sids);
  writeFileSync(stateFile, JSON.stringify({ requestId: rq.result.requestId, reason, serials, sids: sids.map(s => s.sid) }, null, 2));
} else {
  const st = JSON.parse(readFileSync(stateFile, 'utf8'));
  log('E-03 verify on the restored drill database', process.env.DATABASE_URL.replace(/:[^:@/]*@/, ':***@'), 'via', API);
  const r = await http('aud', 'GET', `/ops/requests/${st.requestId}`);
  check(r.status === 200 && r.body.status === 'Submitted', `the request written after the backup is back from the ledger (${st.requestId})`, { http: r.status, status: r.body?.status });
  const v = (await http('aud', 'GET', `/ops/requests/${st.requestId}/verify`)).body;
  check(v.reason?.status === 'Missing Content', 'RST-1: its reason is reported Missing Content (the hash is on the ledger, the text is not in the restored database)', v.reason);
  const txt = (await pg.query(`SELECT count(*)::int AS n FROM gp2_content WHERE ref_id = $1 AND field = 'reason'`, [st.requestId]).catch(e => ({ rows: [{ n: `query error: ${e.message}` }] }))).rows[0].n;
  check(txt === 0, 'no reason text was invented for it', { contentRows: txt });
  const f = (await pg.query(`SELECT kind, status, detected_by FROM integrity_findings WHERE ref_id = $1`, [st.requestId]).catch(e => ({ rows: [{ error: e.message }] }))).rows;
  check(f.some(x => x.kind === 'Missing Content'), 'a Missing Content finding is recorded', f);
  if (oldReq) {
    const o = (await http('aud', 'GET', `/ops/requests/${oldReq}/verify`)).body;
    check(o.reason?.status === 'Verified', `an older request held in the backup (${oldReq}) is still Verified`, o.reason);
  }
  const rows = (await pg.query(`SELECT x.sid, x.status, n.serial_no FROM serials x LEFT JOIN serial_numbers n ON n.sid = x.sid WHERE x.sid = ANY($1)`, [st.sids])).rows;
  check(rows.length === 3, 'RST-3: the 3 serials registered after the backup are back by sid from the ledger', rows.map(x => ({ sid: x.sid.slice(0, 12) + '…', status: x.status })));
  check(rows.every(x => x.serial_no === null), 'RST-3: their serial numbers are absent (NULL), none invented', rows.map(x => x.serial_no));
  const st2 = (await http('wh', 'GET', '/ops/inventory')).body.items.find(s => s.partId === P && s.locationId === 'LOC-CW');
  check(st2?.onHand === 3, `the stock of ${P} is back from the ledger`, st2);
}
await pg.end();
log(`E-03 ${phase}: ${passes} PASS, ${failures} FAIL`);
process.exit(failures ? 1 : 0);
