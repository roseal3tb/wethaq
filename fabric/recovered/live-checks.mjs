// Checks through the running API of the recovered environment. Run by recover.sh in the tools container.
//   node live-checks.mjs original-history          F-02 on the ORIGINAL records: their histories come from Fabric (reads only)
//   node live-checks.mjs f03 <part>                F-03, valid operations: the system raises the need, the approving manager may
//                                                  decide it, another person orders it (writes labelled records)
//   node live-checks.mjs read-after-write <n>      n ledger writes; the first read after each one must show it (writes a policy)
//   node live-checks.mjs forecast [synthetic]      queues a run, waits for the forecast service, checks the stored result
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const { Client } = createRequire('/work/node_modules/')('pg');
const API = `${process.env.API}/api/v1`, PASS = process.env.PASS; const [MODE, ARG] = process.argv.slice(2);
const LABEL = 'Acceptance check of the recovered network';
let pass = 0, fail = 0;
const check = (ok, name, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function login(email, portal) {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal }) });
    if (r.status === 429) { await sleep(15_000); continue; }
    const b = await r.json(); if (!b.token) throw new Error(`sign-in ${email}: ${r.status}`); return { token: b.token, portal };
  }
  throw new Error('rate limited');
}
const get = async (who, path) => { const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${who.token}` } }); return { status: r.status, body: await r.json().catch(() => null) }; };
async function write(who, method, path, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${who.token}`, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
  const b = await r.json().catch(() => null); const id = b?.operationId ?? b?.error?.operationId;
  if (!id) return { http: r.status, state: 'refused', error: b?.error };
  for (let i = 0; i < 1200; i++) {
    const o = (await get(who, `/${who.portal}/operations/${id}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return { http: r.status, ...o };
    await sleep(50);
  }
  return { http: r.status, state: 'timeout' };
}
const brief = o => ({ http: o.http, state: o.state, rule: o.rule });
const pg = async url => { const c = new Client({ connectionString: url }); await c.connect(); return c; };

if (MODE === 'original-history') {
  const db = await pg(process.env.BASELINE_URL); const aud = await login('auditor1@wethaq.demo', 'ops');
  const reqs = (await db.query("SELECT request_id AS id, status FROM supply_requests WHERE ledger_block > 0 ORDER BY 1")).rows;
  const last = (await db.query('SELECT max(processed_at) AS t FROM processed_events')).rows[0]?.t;
  console.log(`${reqs.length} original GP2 requests in the backup; its last processed event is of ${last?.toISOString?.() ?? '-'}`);
  check(reqs.length > 0, 'the backup holds original requests');
  let versions = 0, operations = 0;
  for (const r of reqs) {
    const h = await get(aud, `/ops/audit/objects/req/${r.id}/history?limit=100`); const k = h.body?.keyVersions?.items ?? [], o = h.body?.operations?.items ?? [];
    const own = k.filter(v => v.object === `req~${r.id}`); versions += k.length; operations += o.length;
    check(h.status === 200 && h.body.source === 'fabric' && own[0]?.fn === 'SubmitRequest' && k.every(v => new Date(v.timestamp) <= last), `${r.id} (${r.status}): full history from Fabric, all of it older than the backup`, { versions: k.length, operations: o.length, first: k[0]?.timestamp });
  }
  console.log(`${versions} key versions and ${operations} operations read from the ledger for the original requests`);
  await db.end();
} else if (MODE === 'f03') {
  const [mgt, proc, unit] = [await login('management@wethaq.demo', 'ops'), await login('procurement@wethaq.demo', 'ops'), await login('unit@wethaq.demo', 'unit')];
  const step = async (name, p) => { const o = await p; check(o.state === 'committed', name, brief(o)); if (o.state !== 'committed') throw new Error(name); return o; };
  await step(`policy LOC-DS/${ARG}`, write(mgt, 'PUT', `/ops/policies/LOC-DS/${ARG}`, { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' }));
  const id = (await step('the unit submits a request', write(unit, 'POST', '/unit/requests', { partId: ARG, quantity: 2, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: `${LABEL} (F-03)` }))).result.requestId;
  const a = await step(`management approves ${id}; there is no stock, so the shortfall raises a need`, write(mgt, 'POST', `/ops/requests/${id}/approval`, { approvedQty: 2, acknowledgeRepeatWarning: true, repeatWarningReason: LABEL }));
  const need = a.result.needId; let n = (await get(mgt, `/ops/purchase-needs/${need}`)).body;
  check(/system/i.test(JSON.stringify(n.raisedBy)) && !!n.triggeredBy, `${need}: raised by the system, triggered by the approving manager`, { raisedBy: n.raisedBy, triggeredBy: n.triggeredBy });
  await step(`the same manager decides ${need} (allowed: the system raised it)`, write(mgt, 'POST', `/ops/purchase-needs/${need}/decision`, { approve: true, reason: `${LABEL} (F-03)` }));
  const own = await write(mgt, 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: ARG, needs: [{ needId: need, qty: 2 }], expectedDate: '2027-03-01' });
  check(own.http === 403, 'the manager who decided it cannot order it', brief(own));
  const po = await step('Procurement, another person, issues the order', write(proc, 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: ARG, needs: [{ needId: need, qty: 2 }], expectedDate: '2027-03-01' }));
  n = (await get(mgt, `/ops/purchase-needs/${need}`)).body; check(n.status === 'Ordered' || /Ordered/.test(n.status), `${need} is ${n.status} by ${po.result.poId}`);
} else if (MODE === 'read-after-write') {
  const mgt = await login('management@wethaq.demo', 'ops'); const N = Number(ARG ?? 10), PART = 'SP-024'; let stale = 0, failed = 0; const t = [];
  for (let i = N; i >= 1; i--) {
    const quota = 100 + i - 1; const t0 = performance.now();
    const o = await write(mgt, 'PUT', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: quota, validFrom: '2026-01-01' });
    const seen = (await get(mgt, '/ops/policies?unitId=LOC-DS')).body.items.find(p => p.partId === PART)?.monthlyQuota; t.push(performance.now() - t0);
    if (o.state !== 'committed') failed++; else if (seen !== quota) stale++;
  }
  t.sort((x, y) => x - y);
  check(failed === 0 && stale === 0, `${N} ledger writes: once the operation is applied, the first read shows the written value`, { failed, staleReads: stale, p50ms: Math.round(t[Math.floor(N / 2)]), maxMs: Math.round(t.at(-1)) });
} else if (MODE === 'forecast') {
  const db = await pg(process.env.DATABASE_URL); const proc = await login('procurement@wethaq.demo', 'ops');
  const before = (await db.query("SELECT block FROM event_checkpoints WHERE name = 'gp2-projector'")).rows[0].block;
  let q; for (let i = 0; i < 20; i++) { q = await fetch(`${API}/ops/forecasts/runs`, { method: 'POST', headers: { authorization: `Bearer ${proc.token}`, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() }, body: '{}' }); if (q.status !== 409) break; await sleep(3000); }
  const { runId } = await q.json(); check(q.status === 202, 'a manual run is queued', { runId });
  let run; for (let i = 0; i < 60; i++) { run = (await get(proc, `/ops/forecasts/runs/${runId}`)).body; if (['succeeded', 'failed'].includes(run.state)) break; await sleep(1000); }
  check(run.state === 'succeeded', 'the forecast service computed it', { state: run.state, dataCutoff: run.dataCutoff, parts: run.parts, regimes: run.regimes, error: run.error });
  check(run.verification?.matches === true, 'the stored values match the run hash', { sha256: run.sha256 });
  const f = (await get(proc, '/ops/forecasts')).body; const withValues = f.items.filter(i => i.values.length);
  check(ARG !== 'synthetic' || withValues.length >= 5, ARG === 'synthetic' ? 'item-level forecasts from the synthetic history' : 'forecast view', { partsInScope: f.items.length, withForecast: withValues.length, withoutHistory: f.items.length - withValues.length });
  for (const i of withValues.slice(0, 8)) console.log(`     ${i.partId} ${i.method} ${i.regime}, ${i.historyMonths} month(s) of history: ${i.values.slice(0, 3).map(v => `${v.month} ${v.value} [${v.lower}-${v.upper}]`).join('; ')}`);
  const src = (await db.query("SELECT count(*) FILTER (WHERE request_id LIKE 'RQ-HX-%')::int AS synthetic, count(*) FILTER (WHERE request_id NOT LIKE 'RQ-HX-%' AND approved_qty > 0)::int AS ledger FROM supply_requests")).rows[0];
  console.log(`     demand rows used: ${src.ledger} approved on the ledger, ${src.synthetic} synthetic (loaded only for this check)`);
  const after = (await db.query("SELECT block FROM event_checkpoints WHERE name = 'gp2-projector'")).rows[0].block;
  check(String(before) === String(after), 'forecasting wrote nothing to the ledger');
  await db.end();
} else throw new Error('unknown mode');
console.log(`${MODE}: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
