// F-03 (DBC-33, CC-15) on a fresh Fabric network, through the running API: the same cases as test/f03-dbc33.test.ts, with
// the shared-ledger result read back from GET /operations. f03-upgrade-checks.mjs covers an upgraded network with legacy needs.
//   1. the manager who approved a request also approves the system need it raised (allowed), and Procurement orders it;
//   2. the approving manager, moved to Procurement, cannot order the need they approved: SOD_VIOLATION, recorded on the ledger;
//   3. an order mixing such a need with another one is refused whole; another Procurement actor can order both.
// It moves management2@ to Procurement and back (Admin API), so run it only on a disposable network.
// Usage: API=... PASS=... node evaluation/upgrade/f03-fabric-checks.mjs <non-serialized part>
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS'); })();
const [PART = 'SP-001'] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (ok, name, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`); };
async function login(email, portal) {
  for (let i = 0; i < 12; i++) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal }) });
    if (r.status === 429) { await sleep(10_000); continue; }
    const b = await r.json(); if (!b.token) throw new Error(`login ${email}: ${r.status}`); return { token: b.token, portal };
  }
  throw new Error('rate limited');
}
async function call(who, method, path, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${who.token}`, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() }, body: body ? JSON.stringify(body) : undefined });
  const b = await r.json().catch(() => null);
  const op = b?.operationId ?? b?.error?.operationId;
  if (!op) return { http: r.status, body: b };
  for (let i = 0; i < 400; i++) {
    const o = await get(who, `/${who.portal}/operations/${op}`);
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return { http: r.status, recordedOnLedger: b?.error?.recordedOnLedger, ...o };
    await sleep(200);
  }
  return { http: r.status, state: 'timeout' };
}
const get = async (who, path) => (await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${who.token}` } })).json();
const must = async p => { const o = await p; if (o.state !== 'committed') throw new Error(JSON.stringify(o)); return o; };

const health = await (await fetch(API.replace('/v1', '') + '/health')).json();
check(health.ledger === 'fabric', 'the API runs on Fabric', health.ledger);
const [mgt, mgt2, proc, unit, admin] = [await login('management@wethaq.demo', 'ops'), await login('management2@wethaq.demo', 'ops'), await login('procurement@wethaq.demo', 'ops'), await login('unit@wethaq.demo', 'unit'), await login('admin@wethaq.demo', 'ops')];
await must(call(mgt, 'PUT', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 500, validFrom: '2026-01-01' }));
async function shortfallNeed(quantity) {
  const { result: { requestId } } = await must(call(unit, 'POST', '/unit/requests', { partId: PART, quantity, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'F-03 check: planned maintenance this week' }));
  await must(call(mgt, 'POST', `/ops/requests/${requestId}/approval`, { approvedQty: quantity, acknowledgeRepeatWarning: true, repeatWarningReason: 'F-03 check, separate job' }));
  return (await get(mgt, '/ops/purchase-needs')).items.find(n => n.requestId === requestId).needId;
}
const decide = (who, id) => call(who, 'POST', `/ops/purchase-needs/${id}/decision`, { approve: true, reason: 'F-03 check of the need decision' });
const order = (who, needs) => call(who, 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: PART, needs: needs.map(needId => ({ needId, qty: 1 })), expectedDate: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10) });
const brief = o => ({ http: o.http, state: o.state, rule: o.rule });
const roles = async to => { const u = (await get(admin, '/ops/admin/users')).items.find(x => x.id === 'USR-MGT-2'); const r = await fetch(`${API}/ops/admin/users/USR-MGT-2`, { method: 'PATCH', headers: { Authorization: `Bearer ${admin.token}`, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ roles: [to], version: u.version }) }); if (r.status !== 200) throw new Error(`role change: ${r.status} ${await r.text()}`); };

const a = await shortfallNeed(1);
const own = await decide(mgt, a);
check(own.state === 'committed', `case 1: the approving manager approves the system need ${a} (DBC-33)`, brief(own));
const n = await get(mgt, `/ops/purchase-needs/${a}`);
check(/system/i.test(JSON.stringify(n.raisedBy)) && !!n.triggeredBy, `case 1: ${a} names the system as raiser and the manager as trigger`, { raisedBy: n.raisedBy, triggeredBy: n.triggeredBy });
check((await order(mgt, [a])).http === 403, 'case 1: Management itself cannot issue an order (role)');

const b = await shortfallNeed(1); const c = await shortfallNeed(1);
await must(decide(mgt2, b)); await must(decide(mgt2, c));
await roles('Procurement');
try {
  const moved = await login('management2@wethaq.demo', 'ops');
  const self = await order(moved, [b]);
  check(self.http === 403 && self.state === 'rejected' && self.rule === 'SOD_VIOLATION' && self.recordedOnLedger === true, `case 2: the actor who approved ${b} cannot order it; refusal recorded on the ledger`, { ...brief(self), recordedOnLedger: self.recordedOnLedger });
  const mixed = await order(moved, [a, c]);
  check(mixed.http === 403 && mixed.rule === 'SOD_VIOLATION', `case 3: an order mixing ${a} and ${c} is refused whole`, brief(mixed));
  const after = await Promise.all([a, b, c].map(id => get(mgt, `/ops/purchase-needs/${id}`)));
  check(after.every(x => x.status === 'Approved'), 'case 3: all three needs are unchanged', after.map(x => x.status));
} finally { await roles('Management'); }
for (const ids of [[b], [a, c]]) { const o = await order(proc, ids); check(o.state === 'committed', `another Procurement actor orders ${ids.join(' and ')}`, { ...brief(o), po: o.result?.poId }); }
console.log(`F-03 on Fabric: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
