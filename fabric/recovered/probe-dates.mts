/**
 * WA-16 / FR-PR-05 on the running contract, writing nothing: every call below is EVALUATED by a peer (a simulation that is
 * never sent to the orderer), so the ledger, the database and the orders stay as they are. It answers what the committed
 * contract would say. The flow with real writes is check-dates.mjs, on a disposable copy.
 * In the tools container, in /work/app/wethaq-api: tsx /tmp/probe-dates.mts
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const app = (f: string) => import(pathToFileURL(path.resolve('src', f)).href);
const { loadConfig } = await app('config.ts');
const { postgres } = await app('db.ts');
const { readRoleIdentities } = await app('gp2/ledger.ts');
const { fabricSupplyLedger } = await app('gp2/fabricSupplyLedger.ts');
const config = loadConfig();
const db = postgres(config.databaseUrl);
const identities = readRoleIdentities(path.resolve(config.roleIdentities));
const ledger = await fabricSupplyLedger({
  testNetworkPath: process.env.FABRIC_TEST_NETWORK, identityDir: process.env.FABRIC_IDENTITY_DIR, identities,
  channel: process.env.FABRIC_CHANNEL || 'wethaq', chaincode: process.env.FABRIC_CHAINCODE || 'wethaq', endpoint: process.env.FABRIC_ORG1_ENDPOINT
});
let pass = 0; let fail = 0;
const check = (ok: boolean, name: string, detail?: unknown) => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`); };
const H = 'a'.repeat(64);
const say = async (identity: string, fn: string, input: object): Promise<{ outcome?: string; rule?: string | null; error?: string }> => {
  try { const r = JSON.parse(await ledger.evaluate(identity, fn, [JSON.stringify({ operationId: randomUUID(), ...input })])); return { outcome: r.outcome, rule: r.rule ?? null }; }
  catch (e) { const t = `${String(e)} ${JSON.stringify((e as { details?: unknown }).details ?? '')}`; return { error: /UNAUTHORIZED_IDENTITY|INVALID_INPUT|not exist|not found/i.exec(t)?.[0] ?? t.slice(0, 200) }; }
};
const state = async () => (await db.query<{ v: string }>("SELECT md5(string_agg(t::text, '|' ORDER BY t.po_id)) AS v FROM purchase_orders t")).rows[0].v;
try {
  const before = await state();
  const o = (await db.query<{ po_id: string; supplier_id: string; expected_date: string }>("SELECT po_id, supplier_id, expected_date::text AS expected_date FROM purchase_orders WHERE status = 'Issued' AND supplier_id IN ('SUP-1','SUP-2') ORDER BY issued_at DESC LIMIT 1")).rows[0];
  if (!o) { console.log('No order waits for its supplier, so the contract cannot be asked. Nothing was checked.'); process.exitCode = 3; }
  else {
    const sup = `wq-supplier-${o.supplier_id}`, other = `wq-supplier-${o.supplier_id === 'SUP-1' ? 'SUP-2' : 'SUP-1'}`, s = { actorId: 'PROBE-SUP', poId: o.po_id }, p = { actorId: 'PROBE-PROC', poId: o.po_id };
    const later = new Date(Date.parse(o.expected_date) + 40 * 86_400_000).toISOString().slice(0, 10);
    console.log(`order ${o.po_id}, date ${o.expected_date}, another date ${later}`);
    let r = await say(sup, 'RespondToPurchaseOrder', { ...s, accept: true, expectedDate: later }); check(r.outcome === 'Rejected' && r.rule === 'DateNotApproved', 'the supplier cannot change the date by accepting (WA-16)', r);
    r = await say(sup, 'RespondToPurchaseOrder', { ...s, accept: true, expectedDate: o.expected_date }); check(r.outcome === 'Committed', 'the supplier can accept the order on its own date', r);
    r = await say(sup, 'ProposeDeliveryDate', { ...s, proposedDate: later, reasonHash: H }); check(r.outcome === 'Committed', 'the supplier can offer another date', r);
    r = await say(other, 'ProposeDeliveryDate', { ...s, proposedDate: later, reasonHash: H }); check(r.outcome === 'Rejected', 'another supplier cannot', r);
    r = await say('wq-procurement', 'DecideDeliveryDate', { ...p, proposalId: 'PROBE', proposedDate: later, approve: true, decisionHash: H }); check(r.outcome === 'Rejected' && r.rule === 'NoSuchDateProposal', 'Procurement cannot decide an offer that does not exist', r);
    r = await say('wq-procurement', 'DecideDeliveryDate', { ...p, proposedDate: later, approve: true, decisionHash: H }); check(r.error === 'INVALID_INPUT', 'a decision must name the offer', r);
    for (const id of [sup, 'wq-management']) { r = await say(id, 'DecideDeliveryDate', { ...p, proposalId: 'PROBE', proposedDate: later, approve: true, decisionHash: H }); check(r.error === 'UNAUTHORIZED_IDENTITY', `${id} cannot decide`, r); }
    check(await state() === before, 'no order changed');
    console.log(`${pass} passed, ${fail} failed`); process.exitCode = fail ? 1 : 0;
  }
} finally { await ledger.close(); await db.close(); }
