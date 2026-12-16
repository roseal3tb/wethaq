// E2E-P1, CT-06-1, CT-X8 and a first NFR-03 timing against the running Wethaq API on real Fabric (LEDGER_MODE=fabric).
// Usage: API=http://127.0.0.1:4000 PASS=<demo password> RUN=<suffix> node e2e-p1.mjs <partA> <partC> <partD>
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1';
const PASS = process.env.PASS ?? (() => { throw new Error('set PASS to the demo password') })();
const [PA, PC, PD] = process.argv.slice(2);
const tok = {}; const timings = { SubmitRequest: [], ApproveRequest: [] };
let failures = 0;
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const check = (ok, what, extra) => { if (!ok) failures++; log(ok ? 'PASS' : 'FAIL', what, extra === undefined ? '' : JSON.stringify(extra)); };
async function http(who, method, path, body) {
  const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['Idempotency-Key'] = randomUUID();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined };
}
const portalOf = who => (who === 'unit' ? 'unit' : 'ops');
async function settle(who, op, kind) {
  const t0 = Date.now();
  for (let i = 0; i < 600; i++) {
    const r = await http(who, 'GET', `/${portalOf(who)}/operations/${op.operationId}`);
    const o = r.body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) { if (kind) timings[kind]?.push(Date.now() - op._t0); return o; }
    await new Promise(res => setTimeout(res, 100));
  }
  throw new Error(`operation ${op.operationId} did not settle in ${Date.now() - t0} ms`);
}
async function write(who, method, path, body, kind) {
  const t0 = Date.now();
  const r = await http(who, method, path, body);
  if (r.status >= 400 && !r.body?.error?.operationId) return { http: r.status, error: r.body?.error };
  const op = r.body?.operationId ? r.body : { operationId: r.body.error.operationId };
  op._t0 = t0;
  const o = await settle(who, op, kind);
  return { http: r.status, ...o };
}
const reason = 'Planned maintenance of the vehicles this week';
async function submit(part, qty) {
  const r = await write('unit', 'POST', '/unit/requests', { partId: part, quantity: qty, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason }, 'SubmitRequest');
  if (r.state !== 'committed') throw new Error(`submit failed ${JSON.stringify(r)}`);
  return r.ref?.id ?? r.result?.requestId;
}
const approve = (id, approvedQty, extra = {}) => write('mgt', 'POST', `/ops/requests/${id}/approval`, { approvedQty, acknowledgeRepeatWarning: true, repeatWarningReason: 'Second vehicle needs the same part now', ...(extra) }, 'ApproveRequest');
async function invariants(step, part) {
  const reqs = (await http('mgt', 'GET', `/ops/requests?partId=${part}`)).body.items;
  let bad = reqs.filter(r => r.approvedQty !== null && Object.values(r.quantities).reduce((a, b) => a + b, 0) !== r.approvedQty);
  const stock = (await http('mgt', 'GET', '/ops/inventory')).body.items.find(s => s.partId === part && s.locationId === 'LOC-CW');
  const reserved = reqs.reduce((a, r) => a + (r.quantities?.reserved ?? 0), 0);
  check(bad.length === 0, `${step}: approved = sum of the seven states for every ${part} request`, bad.map(r => r.requestId));
  check(stock && stock.reserved <= stock.onHand && stock.reserved === reserved, `${step}: Σreserved ≤ onHand and stock.reserved = Σ request reserved (${part})`, stock && { onHand: stock.onHand, reserved: stock.reserved, sumReqReserved: reserved, shortfall: stock.shortfall });
  return { reqs, stock };
}
const detail = async id => (await http('mgt', 'GET', `/ops/requests/${id}`)).body;
const today = new Date().toISOString().slice(0, 10);

for (const [who, email, portal] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['unit', 'unit@wethaq.demo', 'unit']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal }) });
  const b = await r.json(); if (r.status !== 200) throw new Error(`${email}: ${JSON.stringify(b)}`); tok[who] = b.token;
}
log('E2E-P1 on Fabric, parts', PA, PC, PD);
// Setup through the portals
let r = await write('mgt', 'PUT', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' }); check(r.state === 'committed', 'SetConfig warehouse_id', r.state);
for (const [p, quota] of [[PA, 50], [PC, 50], [PD, 10]]) { r = await write('mgt', 'PUT', `/ops/policies/LOC-DS/${p}`, { authorized: true, monthlyQuota: quota, validFrom: today }); check(r.state === 'committed', `SetPolicy LOC-DS/${p} quota ${quota}`, r.state); }
for (const [p, n] of [[PA, 10], [PC, 10], [PD, 30]]) { r = await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: p, locationId: 'LOC-CW', onHand: n, source: 'Physical count (synthetic) for E2E-P1' }); check(r.state === 'committed', `RegisterOpeningStock ${p}=${n}`, r.state); }
r = await write('wh', 'POST', '/ops/inventory/opening-stock', { partId: PA, locationId: 'LOC-CW', onHand: 5, source: 'Second count (must be rejected)' });
check(r.state === 'rejected' && r.rule === 'StockAlreadyInitialized', 'CC-03 twice is rejected on the ledger', { state: r.state, rule: r.rule });
await invariants('after setup', PA);

// 1. Submit and approve in full
const R1 = await submit(PA, 6); log('submitted', R1);
r = await approve(R1, 6, { acknowledgeRepeatWarning: false, repeatWarningReason: undefined }); check(r.state === 'committed', `approve ${R1} 6 of 6`, { state: r.state, rule: r.rule });
let d = await detail(R1); check(d.status === 'Reserved' && d.quantities.reserved === 6, `${R1} Reserved, reserved 6`, { status: d.status, q: d.quantities });
await invariants('after R1 approval', PA);

// 2. Second request for the same part: repeat warning, partial approval with shortfall + need
const R2 = await submit(PA, 9);
const rv = (await http('mgt', 'GET', `/ops/requests/${R2}/review`)).body;
check(rv.repeatWarning.required === true && rv.stock.available === 4, 'M-02 review: repeat warning shown, available 4', { warning: rv.repeatWarning.required, available: rv.stock.available });
const noAck = await http('mgt', 'POST', `/ops/requests/${R2}/approval`, { approvedQty: 8, reductionReason: 'One vehicle can wait until next month', acknowledgeRepeatWarning: false });
check(noAck.status === 422 && noAck.body.error.code === 'REPEAT_WARNING_NOT_ACKNOWLEDGED', 'approval without acknowledging the warning: 422, nothing sent', { status: noAck.status, code: noAck.body?.error?.code });
r = await approve(R2, 8, { reductionReason: 'One vehicle can wait until next month' }); check(r.state === 'committed', `approve ${R2} 8 of 9 (reduced, warning acknowledged)`, { state: r.state, rule: r.rule });
d = await detail(R2); check(d.quantities.reserved === 4 && d.quantities.unallocated === 4 && d.status === 'Partially Reserved', `${R2}: Partially Reserved, reserved 4, waiting 4`, { status: d.status, q: d.quantities });
let s = await invariants('after R2 partial approval', PA);
check(s.stock.shortfall === 4, 'shortfall 4 recorded on stock', s.stock.shortfall);
const needs = (await http('mgt', 'GET', '/ops/purchase-needs')).body.items.filter(n => n.partId === PA);
check(needs.length >= 1 && needs.some(n => n.unordered >= 4), 'purchase need raised for the shortfall', needs.map(n => ({ id: n.needId, qty: n.qty, unordered: n.unordered })));

// 3. Cancellation request on R2 (3 of the waiting), Management approves; quota released
const quotaBefore = (await http('unit', 'GET', '/unit/catalog')).body.items.find(i => i.partId === PA).usedThisMonth;
r = await write('unit', 'POST', `/unit/requests/${R2}/cancellation-requests`, { quantity: 3, reason: 'One vehicle was repaired with a spare from stock' }); check(r.state === 'committed', `RequestCancellation ${R2} 3`, { state: r.state, rule: r.rule });
d = await detail(R2); check(d.pendingAction === 'CancellationRequested', `${R2} shows pendingAction`, d.pendingAction);
r = await write('mgt', 'POST', `/ops/requests/${R2}/cancellation-decision`, { approve: true, reason: 'Agreed, the part is no longer needed for that vehicle' }); check(r.state === 'committed', 'DecideCancellation approve', { state: r.state, rule: r.rule });
d = await detail(R2); check(d.quantities.cancelled === 3 && !d.pendingAction, `${R2}: cancelled 3, no pending action`, d.quantities);
const quotaAfter = (await http('unit', 'GET', '/unit/catalog')).body.items.find(i => i.partId === PA).usedThisMonth;
check(quotaBefore - quotaAfter === 3, 'quota released by the cancelled quantity', { quotaBefore, quotaAfter });
await invariants('after cancellation decision', PA);

// 4. Cancel R1 (reserved) -> freed stock goes FIFO to R2's waiting quantity
r = await write('unit', 'POST', `/unit/requests/${R1}/cancellation-requests`, { quantity: 6, reason: 'Maintenance moved to the next quarter' }); check(r.state === 'committed', `RequestCancellation ${R1} 6`, r.state);
r = await write('mgt', 'POST', `/ops/requests/${R1}/cancellation-decision`, { approve: true, reason: 'Approved, plan changed for this quarter' }); check(r.state === 'committed', `DecideCancellation ${R1}`, { state: r.state, rule: r.rule });
d = await detail(R2); check(d.quantities.unallocated === 0 && d.quantities.reserved === 5, `FIFO: ${R2} waiter allocated from freed stock (reserved 5, waiting 0)`, { status: d.status, q: d.quantities });
d = await detail(R1); check(d.status.startsWith('Closed') || d.status === 'Cancelled', `${R1} closed after full cancellation`, d.status);
await invariants('after FIFO allocation', PA);

// 5. Rejection, direct cancel, quota exceeded (ledger rule)
const R3 = await submit(PA, 1);
r = await write('mgt', 'POST', `/ops/requests/${R3}/rejection`, { reason: 'Not justified by the maintenance plan' }); check(r.state === 'committed' && (await detail(R3)).status === 'Rejected', `${R3} rejected`, r.state);
const R4 = await submit(PA, 1);
r = await write('unit', 'POST', `/unit/requests/${R4}/cancel`, { reason: 'Submitted by mistake, sorry about that' }); check(r.state === 'committed' && (await detail(R4)).status === 'Cancelled', `${R4} cancelled before approval`, r.state);
const R5 = await submit(PA, 48);
r = await approve(R5, 48); check(r.state === 'rejected' && r.rule === 'QuotaExceeded', 'approval over the quota left: rejected on the ledger (QuotaExceeded)', { state: r.state, rule: r.rule, result: r.result });
await invariants('after rejections', PA);

// CT-06-1: two concurrent approvals compete for 10 units of PC
const [C1, C2] = [await submit(PC, 8), await submit(PC, 8)];
const both = await Promise.all([approve(C1, 8), approve(C2, 8)]);
log('CT-06-1 outcomes', both.map(b => ({ state: b.state, rule: b.rule })));
const sc = await invariants('CT-06-1', PC);
const cq = [await detail(C1), await detail(C2)].map(x => x.quantities);
check(both.every(b => b.state === 'committed') && sc.stock.reserved === 10 && cq.reduce((a, q) => a + q.reserved, 0) === 10 && cq.reduce((a, q) => a + q.unallocated, 0) === 6,
  'CT-06-1: both approved, exactly 10 reserved in total, 6 waiting, never over-reserved', cq);

// CT-X8: concurrent approvals against a quota of 10 for PD (7 + 7)
const [D1, D2] = [await submit(PD, 7), await submit(PD, 7)];
const quota = await Promise.all([approve(D1, 7), approve(D2, 7)]);
log('CT-X8 outcomes', quota.map(b => ({ state: b.state, rule: b.rule })));
const used = (await http('unit', 'GET', '/unit/catalog')).body.items.find(i => i.partId === PD).usedThisMonth;
check(quota.filter(b => b.state === 'committed').length === 1 && quota.some(b => b.state === 'rejected' && b.rule === 'QuotaExceeded') && used === 7, 'CT-X8: one approved, one QuotaExceeded, quota used 7 ≤ 10', { used });
await invariants('CT-X8', PD);

const stats = a => { const x = [...a].sort((p, q) => p - q); return { n: x.length, min: x[0], p50: x[Math.floor(x.length / 2)], p95: x[Math.min(x.length - 1, Math.floor(x.length * 0.95))], max: x.at(-1) }; };
log('NFR-03 first measure (ms from POST to committed + projected):', JSON.stringify({ SubmitRequest: stats(timings.SubmitRequest), ApproveRequest: stats(timings.ApproveRequest) }));
log(failures === 0 ? 'E2E-P1: ALL CHECKS PASSED' : `E2E-P1: ${failures} CHECK(S) FAILED`);
process.exit(failures ? 1 : 0);
