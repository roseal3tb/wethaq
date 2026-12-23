// F-03 upgrade rehearsal checks through the API (F03_UPGRADE_PROCEDURE.md "behavioural verification", cases 1, 2, 6).
//   before <part>: on the OLD chaincode, leave a legacy shortfall need Raised (approved by management@).
//   after  <part> <legacyNeed>: on the NEW chaincode:
//     case 6: the legacy need's raiser (management@) is refused (SOD_VIOLATION); management2@ approves it;
//     case 1: a new request with a shortfall, approved by management@, whose system need management@ approves (DBC-33);
//     case 2: Procurement issues the order for that need.
// Valid operations only. Scratch or disposable environments, or the team network with approval and an unused part.
// Usage: API=... PASS=... node evaluation/upgrade/f03-upgrade-checks.mjs before P-1045 | after P-1045 PN-2026-000123
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS'); })();
const [MODE, PART, LEGACY] = process.argv.slice(2);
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
    const o = await (await fetch(`${API}/${who.portal}/operations/${op}`, { headers: { Authorization: `Bearer ${who.token}` } })).json();
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return { http: r.status, ...o };
    await sleep(200);
  }
  return { http: r.status, state: 'timeout' };
}
const get = async (who, path) => (await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${who.token}` } })).json();
const mgt = await login('management@wethaq.demo', 'ops');
const unit = await login('unit@wethaq.demo', 'unit');
const today = new Date().toISOString().slice(0, 10);
async function shortfallNeed(qty) {
  const s = await call(unit, 'POST', '/unit/requests', { partId: PART, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Upgrade rehearsal: planned maintenance this week' });
  const id = s.result?.requestId; if (s.state !== 'committed' || !id) throw new Error(`submit: ${JSON.stringify(s)}`);
  const a = await call(mgt, 'POST', `/ops/requests/${id}/approval`, { approvedQty: qty, acknowledgeRepeatWarning: true, repeatWarningReason: 'Upgrade rehearsal, separate job' });
  if (a.state !== 'committed') throw new Error(`approve: ${JSON.stringify(a)}`);
  const need = (await get(mgt, '/ops/purchase-needs')).items.find(n => n.requestId === id);
  return { requestId: id, needId: need?.needId };
}
if (MODE === 'before') {
  check((await call(mgt, 'PUT', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 500, validFrom: today })).state === 'committed', `policy ${PART}`);
  const { requestId, needId } = await shortfallNeed(3);
  check(!!needId, `legacy shortfall need ${needId} raised on the old chaincode for ${requestId} (left Raised)`);
  console.log(JSON.stringify({ legacyNeed: needId }));
} else if (MODE === 'after') {
  const mgt2 = await login('management2@wethaq.demo', 'ops');
  const proc = await login('procurement@wethaq.demo', 'ops');
  const own = await call(mgt, 'POST', `/ops/purchase-needs/${LEGACY}/decision`, { approve: true, reason: 'Upgrade rehearsal decision on a legacy need' });
  check(own.state === 'rejected' && own.rule === 'SOD_VIOLATION', `case 6: legacy need ${LEGACY}, its raiser is refused`, { state: own.state, rule: own.rule });
  const other = await call(mgt2, 'POST', `/ops/purchase-needs/${LEGACY}/decision`, { approve: true, reason: 'Upgrade rehearsal decision on a legacy need' });
  check(other.state === 'committed', `case 6: another manager approves ${LEGACY}`, { state: other.state, rule: other.rule });
  const { needId } = await shortfallNeed(2);
  const self = await call(mgt, 'POST', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: 'Upgrade rehearsal: DBC-33 system need' });
  check(self.state === 'committed', `case 1: the approving manager approves the system need ${needId} (DBC-33)`, { state: self.state, rule: self.rule });
  const n = await get(mgt, `/ops/purchase-needs/${needId}`);
  check(n.raisedBy === 'system' || n.raisedByKind === 'system' || /system/i.test(JSON.stringify(n.raised ?? n.raisedBy ?? '')), `case 1: ${needId} records that the system raised it`, { raisedBy: n.raisedBy, triggeredBy: n.triggeredBy });
  const po = await call(proc, 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: PART, needs: [{ needId, qty: 2 }], expectedDate: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10) });
  check(po.state === 'committed', `case 2: Procurement issues the order for ${needId}`, { state: po.state, rule: po.rule, po: po.result?.poId });
}
console.log(`F-03 upgrade checks (${MODE}): ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
