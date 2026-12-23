// F-02 probe: an API with LEDGER_MODE=fabric (the team network after the chaincode upgrade, or a disposable one). It
// writes synthetic test records (part SP-009, unit LOC-DS) that stay on the ledger: run it only where that is agreed.
// Needs procurement@ and auditor@ accounts. Prints a JSON report; no
// secret is printed. Usage: GP2_API=http://127.0.0.1:4000 GP2_PASSWORD=... node evaluation/f02/probe-history.mjs
const API = (process.env.GP2_API || 'http://127.0.0.1:4000').replace(/\/+$/, '') + '/api/v1';
const PW = process.env.GP2_PASSWORD;
const report = []; let failures = 0;
const check = (name, ok, detail) => { report.push({ check: name, ok: !!ok, ...(detail === undefined ? {} : { detail }) }); if (!ok) failures++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tok = {};
async function login(who, email, portal) {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW, portal }) });
    if (r.status === 429) { await sleep(11_000); continue; }
    tok[who] = { token: (await r.json()).token, portal }; return;
  }
  throw new Error(`login ${email}`);
}
const h = who => ({ Authorization: `Bearer ${tok[who].token}`, 'content-type': 'application/json', 'Idempotency-Key': crypto.randomUUID() });
const get = async (who, path) => { const r = await fetch(`${API}${path}`, { headers: h(who) }); return { status: r.status, body: await r.json().catch(() => null) }; };
async function send(who, method, path, data) {
  const r = await fetch(`${API}${path}`, { method, headers: h(who), body: JSON.stringify(data) });
  const body = await r.json().catch(() => null);
  const opId = body?.operationId ?? body?.error?.operationId;
  if (opId && (r.status < 300 || body?.error?.recordedOnLedger)) {
    for (let i = 0; i < 100; i++) {
      const o = (await get(who, `/${tok[who].portal}/operations/${opId}`)).body;
      if (o?.projectionStatus === 'applied') break;
      await sleep(300);
    }
  }
  return { status: r.status, body };
}

await login('mgt', 'management@wethaq.demo', 'ops'); await login('wh', 'dispatcher@wethaq.demo', 'ops');
await login('proc', 'procurement@wethaq.demo', 'ops'); await login('aud', (process.env.GP2_AUDITOR || 'auditor1@wethaq.demo'), 'ops'); await login('unit', 'unit@wethaq.demo', 'unit');
const me = (await get('aud', '/auth/me')).body;
check('the API reports it is connected to Fabric', me.ledgerKind === 'fabric', me.ledgerKind);

const PART = 'SP-009';
await send('mgt', 'PUT', '/ops/ledger-config/warehouse_id', { value: 'LOC-CW' });
await send('mgt', 'PUT', `/ops/policies/LOC-DS/${PART}`, { authorized: true, monthlyQuota: 500, validFrom: '2026-01-01' });
const opening = await send('wh', 'POST', '/ops/inventory/opening-stock', { partId: PART, locationId: 'LOC-CW', onHand: 1, source: 'Physical count for the F-02 Fabric probe (synthetic)' });
check('opening stock registered on Fabric', [200, 201, 409, 422].includes(opening.status), opening.status);
const sub = await send('unit', 'POST', '/unit/requests', { partId: PART, quantity: 3, priority: 'Routine', reasonCode: 'SCHEDULED_MAINTENANCE', reason: 'Planned maintenance of two vehicles this week' });
const requestId = sub.body.result.requestId;
const review = (await get('mgt', `/ops/requests/${requestId}/review`)).body;
const appr = await send('mgt', 'POST', `/ops/requests/${requestId}/approval`, { approvedQty: 3, ...(review.repeatWarning?.required ? { acknowledgeRepeatWarning: true, repeatWarningReason: 'Second job for the same part this month' } : {}) });
check('request approved on Fabric', appr.status === 200, appr.status);
const needId = (await get('mgt', '/ops/purchase-needs')).body.items.find(i => i.requestId === requestId)?.needId;
const reqView = (await get('mgt', `/ops/requests/${requestId}`)).body;
const reserved = reqView.quantities?.reserved ?? 0;
let shipmentId = null;
if (reserved > 0) shipmentId = (await send('wh', 'POST', '/ops/shipments', { requestId, qty: reserved })).body?.result?.shipmentId ?? null;
check('a shipment carries part of the request', !!shipmentId, { reserved });
check('a shortfall need was raised', !!needId);
await send('mgt', 'POST', `/ops/purchase-needs/${needId}/decision`, { approve: true, reason: 'Shortfall confirmed for the open request' });
const covered = await send('proc', 'POST', `/ops/purchase-needs/${needId}/purchase-rejection`, { reason: 'Covered', note: 'Stock arrived from another source this week' });
check('close-as-covered while uncovered: a business rejection recorded on Fabric', covered.body?.error?.recordedOnLedger === true, covered.body?.error?.code);
const short = await send('proc', 'POST', `/ops/purchase-needs/${needId}/purchase-rejection`, { reason: 'Rejected', note: 'short' });
check('a too-short note: refused by the API before submission', short.status === 422 && !short.body?.error?.recordedOnLedger, short.status);

const H = q => get('aud', `/ops/audit/objects/req/${requestId}/history${q ?? ''}`);
const full = await H('?limit=100');
check('history answers 200', full.status === 200, full.status);
const b = full.body;
check('source is fabric and the note names Hyperledger Fabric', b.source === 'fabric' && /Hyperledger Fabric/.test(b.notes[0]), { source: b.source, note: b.notes[0] });
check('linked shipment and need found from the ledger', JSON.stringify(b.linked) === JSON.stringify({ shipments: [shipmentId], needs: [needId] }), b.linked);
const objects = [...new Set(b.keyVersions.items.map(v => v.object))].sort();
check('key history covers req, shp and pn', JSON.stringify(objects) === JSON.stringify([`pn~${needId}`, `req~${requestId}`, `shp~${shipmentId}`].sort()), objects);
const reqFns = b.keyVersions.items.filter(v => v.object === `req~${requestId}`).map(v => v.fn);
check('req versions are SubmitRequest, ApproveRequest, DispatchShipment in order', JSON.stringify(reqFns) === JSON.stringify(['SubmitRequest', 'ApproveRequest', 'DispatchShipment']), reqFns);
const rej = b.operations.items.filter(o => o.outcome === 'Rejected');
check('exactly the ledger-recorded rejection is listed (not the API-level one)', rej.length === 1 && rej[0].rule === 'NotCovered' && rej[0].operationId === covered.body.error.operationId, rej.map(o => ({ fn: o.fn, rule: o.rule })));
check('committed operations include the key functions', ['SubmitRequest', 'ApproveRequest', 'DispatchShipment', 'DecidePurchaseNeed'].every(f => b.operations.items.some(o => o.fn === f && o.outcome === 'Committed')), b.operations.items.map(o => o.fn));
const vk = b.keyVersions.items.map(v => [v.timestamp, v.txId, v.object].join('|'));
check('versions ordered by time, txId, object', JSON.stringify(vk) === JSON.stringify([...vk].sort()));

for (const [list, param] of [['keyVersions', 'versionsCursor'], ['operations', 'operationsCursor']]) {
  const seen = []; let cursor = '';
  for (let i = 0; i < 100; i++) {
    const p = (await H(`?limit=1${cursor ? `&${param}=${cursor}` : ''}`)).body;
    seen.push(...p[list].items); if (!p[list].nextCursor) break; cursor = p[list].nextCursor;
  }
  check(`pages of 1 walk ${list} exactly once each`, JSON.stringify(seen) === JSON.stringify(b[list].items), { pages: seen.length });
}
check('a changed cursor is refused', (await H('?versionsCursor=bm90LWpzb24')).status === 400);
check('Warehouse is refused (403)', (await get('wh', `/ops/audit/objects/req/${requestId}/history`)).status === 403);
check('Procurement is refused (403)', (await get('proc', `/ops/audit/objects/req/${requestId}/history`)).status === 403);
check('Management may read it (200)', (await get('mgt', `/ops/audit/objects/req/${requestId}/history`)).status === 200);
check('an unknown request is 404 from the ledger', (await H('').then(() => get('aud', '/ops/audit/objects/req/REQ-NOPE-9/history'))).status === 404);

console.log(JSON.stringify({ requestId, needId, shipmentId, failures, report }, null, 1));
process.exit(failures ? 1 : 0);
