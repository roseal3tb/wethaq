// WA-16 / FR-PR-05 on a running network: who changes the delivery date of an order. It WRITES labelled synthetic records
// (a need and orders), so run it on a disposable copy, not on a network whose data is kept. Runs in the tools container.
//   node check-dates.mjs old <part>   on the contract before the change: shows the fault, leaves one order Issued
//   node check-dates.mjs new <part>   on the new contract: the order left Issued, and the whole flow
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const { Client } = createRequire('/work/node_modules/')('pg');
const API = `${process.env.API}/api/v1`, PASS = process.env.PASS; const [MODE, PART] = process.argv.slice(2);
if (!['old', 'new'].includes(MODE) || !PART) { console.error('node check-dates.mjs old|new <part>'); process.exit(2); }
const LABEL = 'Delivery date check (synthetic)'; const D1 = '2027-03-01', D2 = '2027-04-10', D3 = '2027-03-20';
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
async function post(who, path, body) {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: { authorization: `Bearer ${who.token}`, 'content-type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) });
  const b = await r.json().catch(() => null); const id = b?.operationId ?? b?.error?.operationId;
  if (!id) return { http: r.status, state: 'refused' };
  for (let i = 0; i < 1200; i++) {
    const o = (await get(who, `/${who.portal}/operations/${id}`)).body;
    if (!['pending', 'in_flight', 'unknown'].includes(o.state) && (o.state !== 'committed' || o.projectionStatus === 'applied')) return { http: r.status, ...o };
    await sleep(50);
  }
  return { http: r.status, state: 'timeout' };
}
const brief = o => ({ http: o.http, state: o.state, rule: o.rule });
const committed = (o, name) => { check(o.state === 'committed', name, brief(o)); return o; };
const refused = (o, rule, name) => check(o.state === 'rejected' && o.rule === rule, name, brief(o));
const mgt = await login('management@wethaq.demo', 'ops'), wh = await login('dispatcher@wethaq.demo', 'ops'), proc = await login('procurement@wethaq.demo', 'ops'), sup = await login('supplier1@wethaq.demo', 'supplier');
const need = async qty => {
  const id = committed(await post(wh, '/ops/purchase-needs', { partId: PART, qty, reason: LABEL }), `a need of ${qty}`).result.needId;
  committed(await post(mgt, `/ops/purchase-needs/${id}/decision`, { approve: true, reason: LABEL }), `management approves ${id}`); return id;
};
const issue = async needId => committed(await post(proc, '/ops/purchase-orders', { supplierId: 'SUP-1', partId: PART, needs: [{ needId, qty: 1 }], expectedDate: D1 }), `an order for ${D1}`).result.poId;
const order = async id => (await get(proc, `/ops/purchase-orders/${id}`)).body;
const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
const onLedger = async id => (await db.query("SELECT value FROM ledger_state WHERE object_type = 'po' AND attributes = ARRAY[$1]::text[]", [id])).rows[0].value;

if (MODE === 'old') {
  const n = await need(2);
  const a = await issue(n); committed(await post(sup, `/supplier/purchase-orders/${a}/response`, { accept: true, expectedDate: D2 }), `the supplier accepts ${a} with another date`);
  check((await order(a)).expectedDate === D2, `WA-16 is there: the date of ${a} changed without Procurement`, { from: D1, to: (await order(a)).expectedDate });
  const b = await issue(n); check((await order(b)).status === 'Issued', `${b} is left Issued for the new contract`);
} else {
  const left = (await db.query("SELECT po_id FROM purchase_orders WHERE part_id = $1 AND status = 'Issued' AND supplier_id = 'SUP-1' ORDER BY issued_at DESC LIMIT 1", [PART])).rows[0]?.po_id;
  if (left) {
    const before = await order(left);
    refused(await post(sup, `/supplier/purchase-orders/${left}/response`, { accept: true, expectedDate: D2 }), 'DateNotApproved', `${left}, issued on the old contract: an acceptance cannot change its date`);
    committed(await post(sup, `/supplier/purchase-orders/${left}/response`, { accept: true, expectedDate: before.expectedDate }), `${left}: the supplier accepts its own date`);
  }
  const n = await need(3); const a = await issue(n);
  committed(await post(sup, `/supplier/purchase-orders/${a}/date-proposal`, { proposedDate: D2, reason: LABEL }), `the supplier offers ${D2} for ${a}`);
  let o = await order(a); check(o.status === 'Issued' && o.expectedDate === D1 && o.dateProposal?.date === D2, 'the order keeps its date while Procurement has not decided', { status: o.status, date: o.expectedDate, offered: o.dateProposal?.date });
  const first = o.dateProposal?.proposalId; check(/^[A-Za-z0-9_-]{8,64}$/.test(first ?? ''), 'the offer has its own id', first);
  refused(await post(sup, `/supplier/purchase-orders/${a}/shipments`, { qty: 1 }), 'InvalidState', 'nothing ships on an undecided date');
  refused(await post(sup, `/supplier/purchase-orders/${a}/date-proposal`, { proposedDate: D3, reason: LABEL }), 'DateProposalPending', 'one offer at a time');
  for (const [who, name] of [[mgt, 'Management'], [wh, 'Warehouse'], [sup, 'the supplier']]) { const r = await post(who, `/ops/purchase-orders/${a}/date-decision`, { proposalId: first, proposedDate: D2, approve: true, reason: LABEL }); check(r.http === 403, `${name} cannot decide`, { http: r.http }); }
  refused(await post(proc, `/ops/purchase-orders/${a}/date-decision`, { proposalId: first, proposedDate: D3, approve: true, reason: LABEL }), 'NoSuchDateProposal', 'a decision on a date that is not offered');
  committed(await post(proc, `/ops/purchase-orders/${a}/date-decision`, { proposalId: first, proposedDate: D2, approve: true, reason: LABEL }), 'Procurement approves');
  o = await order(a); check(o.status === 'Accepted' && o.expectedDate === D2 && !o.dateProposal, `${a} is accepted with the approved date`, { status: o.status, date: o.expectedDate });
  const l = (await onLedger(a)).dateHistory?.[0]; check(l?.outcome === 'Approved' && l.proposalId === first && l.previousDate === D1 && l.date === D2 && l.by && l.decidedBy && l.by !== l.decidedBy && l.reasonHash && l.decisionHash, 'the ledger holds the offer id, both dates, both accounts and both hashes', l);
  committed(await post(sup, `/supplier/purchase-orders/${a}/shipments`, { qty: 1 }), 'then it ships');
  const b = await issue(n);
  committed(await post(sup, `/supplier/purchase-orders/${b}/date-proposal`, { proposedDate: D2, reason: LABEL }), `the supplier offers ${D2} for ${b}`);
  const old = (await order(b)).dateProposal.proposalId;
  committed(await post(proc, `/ops/purchase-orders/${b}/date-decision`, { proposalId: old, proposedDate: D2, approve: false, reason: LABEL }), 'Procurement refuses');
  o = await order(b); check(o.status === 'Issued' && o.expectedDate === D1 && o.dateHistory[0].outcome === 'Rejected', `${b} stays open with its own date`, { status: o.status, date: o.expectedDate });
  // the same date offered again is another offer: a decision page that still shows the first one cannot approve it
  committed(await post(sup, `/supplier/purchase-orders/${b}/date-proposal`, { proposedDate: D2, reason: `${LABEL}, second reason` }), `the supplier offers ${D2} again for ${b}`);
  const again = (await order(b)).dateProposal?.proposalId; check(again && again !== old, 'the second offer has another id', { first: old, second: again });
  refused(await post(proc, `/ops/purchase-orders/${b}/date-decision`, { proposalId: old, proposedDate: D2, approve: true, reason: LABEL }), 'NoSuchDateProposal', 'an approval that names the first offer does not close the second');
  o = await order(b); check(o.status === 'Issued' && o.expectedDate === D1 && o.dateOffer === 'Waiting', 'the second offer still waits', { status: o.status, date: o.expectedDate, offer: o.dateOffer });
  committed(await post(sup, `/supplier/purchase-orders/${b}/response`, { accept: false, reason: LABEL }), 'the supplier declines the order');
  o = await order(b); const lb = (await onLedger(b)).dateHistory; check(o.status === 'Declined' && lb.map(x => `${x.proposalId} ${x.outcome}`).join() === `${old} Rejected,${again} Withdrawn`, 'the ledger holds both offers, each with its own outcome', lb.map(x => ({ id: x.proposalId, outcome: x.outcome })));
  // both at once: the ledger lets one of them win, never a mix
  const c = await issue(n); committed(await post(sup, `/supplier/purchase-orders/${c}/date-proposal`, { proposedDate: D2, reason: LABEL }), `the supplier offers ${D2} for ${c}`);
  const racing = (await order(c)).dateProposal.proposalId;
  const [x, y] = await Promise.all([post(proc, `/ops/purchase-orders/${c}/date-decision`, { proposalId: racing, proposedDate: D2, approve: true, reason: LABEL }), post(sup, `/supplier/purchase-orders/${c}/response`, { accept: true, expectedDate: D1 })]);
  o = await order(c); const h = o.dateHistory; const won = [x, y].filter(r => r.state === 'committed').length;
  check(won === 1 && h.length === 1 && ((h[0].outcome === 'Approved' && o.expectedDate === D2) || (h[0].outcome === 'Withdrawn' && o.expectedDate === D1)), 'Procurement approves while the supplier accepts the original date: exactly one is recorded', { decision: brief(x), answer: brief(y), outcome: h[0]?.outcome, date: o.expectedDate });
}
await db.end(); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
