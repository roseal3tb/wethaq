// E-04 data check: run the six tasks of one prepared participant through the API in REVERSE order (T6..T1),
// to show the task data do not depend on each other. Machine run of the data only; not a usability result.
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1'; const PASS = process.env.PASS;
const [k, RA2, SH1, RA1, PN, DSC] = process.argv.slice(2);
const A = `UX${k}-A`, S = `UX${k}-S`; const tok = {}; const portal = {}; let pass = 0, fail = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (ok, what, x) => { ok ? pass++ : fail++; console.log(new Date().toISOString().slice(11, 23), ok ? 'PASS' : 'FAIL', what, x === undefined ? '' : JSON.stringify(x)); };
async function http(who, method, path, body) { const headers = { Accept: 'application/json', Authorization: `Bearer ${tok[who]}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json'; if (method !== 'GET') headers['Idempotency-Key'] = randomUUID();
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : undefined }; }
async function write(who, method, path, body) { const r = await http(who, method, path, body); const id = r.body?.operationId ?? r.body?.error?.operationId;
  if (!id) return { http: r.status, error: r.body?.error?.code };
  for (let i = 0; i < 1200; i++) { const o = (await http(who, 'GET', `/${portal[who]}/operations/${id}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return o; await sleep(100); } }
for (const [who, email, p] of [['mgt', 'management@wethaq.demo', 'ops'], ['wh', 'dispatcher@wethaq.demo', 'ops'], ['proc', 'procurement@wethaq.demo', 'ops'], ['unitA', 'unita@wethaq.demo', 'unit']]) {
  const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal: p }) }); const b = await r.json(); tok[who] = b.token; portal[who] = p; }
const later = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
console.log(`E-04 data independence, participant ${k}, tasks in reverse order T6..T1`);
let o = await write('mgt', 'POST', `/ops/discrepancies/${DSC}/resolution`, { resolution: 'Settle', qty: 1, serials: [`${S}-3`], decision: 'Declared lost after a search' });
log(o.state === 'committed', `T6 resolve ${DSC} (Settle)`, { state: o.state, rule: o.rule, error: o.error });
o = await write('proc', 'POST', '/ops/purchase-orders', { supplierId: 'SUP-1', partId: `UX${k}-B`, needs: [{ needId: PN, qty: 3 }], expectedDate: later });
log(o.state === 'committed', `T5 order the other 3 of ${PN}`, { state: o.state, rule: o.rule, po: o.result?.poId, error: o.error });
o = await write('wh', 'POST', '/ops/shipments', { requestId: RA1, qty: 2, carrierId: 'CAR-1' });
log(o.state === 'committed', `T4 dispatch ${RA1}`, { state: o.state, rule: o.rule, sh: o.result?.shipmentId, error: o.error });
o = await write('unitA', 'POST', `/unit/shipments/${SH1}/receipts`, { acceptedQty: 1, acceptedSerials: [`${S}-1`], missingSerials: [`${S}-2`], presentedUnknownSerials: [`${S}-X9`], final: true, note: 'X9 in place of S-2' });
log(o.state === 'committed' && o.result?.discrepancyIds?.length === 1, `T3 receive ${SH1}: S-1 accepted, S-2 missing, X9 presented`, { state: o.state, rule: o.rule, dsc: o.result?.discrepancyIds, error: o.error });
const w = await write('mgt', 'POST', `/ops/requests/${RA2}/approval`, { approvedQty: 1 });
log(w.http === 422 || w.rule, `T2 without acknowledging: the repeat warning stops it (nothing sent)`, w);
o = await write('mgt', 'POST', `/ops/requests/${RA2}/approval`, { approvedQty: 1, acknowledgeRepeatWarning: true, repeatWarningReason: 'Third generator, confirmed with the unit' });
log(o.state === 'committed', `T2 approve ${RA2} with acknowledgement`, { state: o.state, rule: o.rule, error: o.error });
o = await write('unitA', 'POST', '/unit/requests', { partId: A, quantity: 3, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Filter change on three pumps' });
log(o.state === 'committed', `T1 submit ${A} x3`, { state: o.state, rule: o.rule, id: o.result?.requestId, error: o.error });
console.log(`E-04 data independence: ${pass} PASS, ${fail} FAIL`);
