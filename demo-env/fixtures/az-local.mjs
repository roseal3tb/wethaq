#!/usr/bin/env node
// WETHAQ — complete successful A-to-Z supply workflow in LOCAL ledger mode.
//
// One run exercises the whole chain end to end and captures the actual API
// response of every step (no fabrication — every printed line is the server's
// own response):
//
//   Phase 1 — Pre-stock (procurement cycle):
//     warehouse raises a manual purchase need -> management approves it
//     -> procurement issues a PO -> supplier accepts -> supplier ships
//     -> warehouse receives (ReceiveSupply). Ledger stock is now on hand.
//   Phase 2 — Fulfilment cycle (outbound to the unit):
//     unit submits a request -> management approves (reserves from stock)
//     -> warehouse dispatches -> carrier accepts -> carrier records
//     PickedUp/InTransit/Delivered -> unit receiver confirms (ConfirmReceipt).
//
// LOCAL mode = the real chaincode logic runs inside PostgreSQL; there is NO
// Hyperledger Fabric network. Results prove the application logic, not a
// Fabric deployment (that path is validated separately on the laptop).
//
// Env: BASE (default http://127.0.0.1:4000), DEMO_PASSWORD (default "demo"),
//      AZ_PART (default SP-004, a pristine non-serialized part), AZ_UNIT
//      (LOC-DS), AZ_WH (LOC-CW), AZ_SUPPLIER (SUP-1), AZ_CARRIER (CAR-1),
//      AZ_QTY (2).

const BASE = process.env.BASE || 'http://127.0.0.1:4000';
const PW = process.env.DEMO_PASSWORD || 'demo';
const PART = process.env.AZ_PART || 'SP-004';
const UNIT = process.env.AZ_UNIT || 'LOC-DS';
const WH = process.env.AZ_WH || 'LOC-CW';
const SUPPLIER = process.env.AZ_SUPPLIER || 'SUP-1';
const CARRIER = process.env.AZ_CARRIER || 'CAR-1';
const QTY = Number(process.env.AZ_QTY || 2);
const REASON = 'A-to-Z demonstration run — authorized demo workflow';

const ACCOUNTS = {
  management: { email: 'management2@wethaq.demo', portal: 'ops' },
  procurement: { email: 'procurement@wethaq.demo', portal: 'ops' },
  warehouse: { email: 'planner@wethaq.demo', portal: 'ops' },
  unit: { email: 'unit@wethaq.demo', portal: 'unit' },
  supplier: { email: 'supplier1@wethaq.demo', portal: 'supplier' },
  receiver: { email: 'receiver.ds@wethaq.demo', portal: 'unit' },
  delivery: { email: 'carrier1@wethaq.demo', portal: 'delivery' },
};

let step = 0;
const results = [];
const tok = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nkey = (p) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function login(role) {
  const a = ACCOUNTS[role];
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(`${BASE}/api/v1/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: a.email, password: PW, portal: a.portal }),
    });
    const j = await r.json();
    if (r.ok && j.token) return j.token;
    if (r.status === 429) { await sleep(15000); continue; }
    throw new Error(`login ${role} failed: ${r.status} ${JSON.stringify(j)}`);
  }
  throw new Error(`login ${role} rate-limited`);
}

// Read-model projection catches up asynchronously (GP2 projector, DBC-17).
// Routes that look a ref up by id read that projection, so wait before the
// next step. The ledger write itself already committed synchronously.
async function waitProjection(label, { path, token, until, timeoutMs = 120000 }) {
  const t0 = Date.now();
  for (;;) {
    const r = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (r.ok) { const j = await r.json(); if (!until || until(j)) return j; }
    if (Date.now() - t0 > timeoutMs) throw new Error(`projection wait timed out: ${label} (${path})`);
    await sleep(1000);
  }
}

async function call(name, { method = 'POST', path, token, body, expect }) {
  step += 1;
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'Idempotency-Key': nkey('az') };
  const r = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j; try { j = await r.json(); } catch { j = null; }
  const ok = expect ? expect.includes(r.status) : r.ok;
  results.push({ step, name, status: r.status, ok });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] S${step} ${name} -> HTTP ${r.status}${j && j.ledgerStatus ? ` (ledger:${j.ledgerStatus})` : ''}`);
  console.log(`       ${JSON.stringify((j && (j.result || j.error)) || j).slice(0, 240)}`);
  if (!ok) throw new Error(`${name} failed at S${step}`);
  return j;
}

// ---- procurement cycle: deposit `qty` of ledger stock via a manual need -------------------
async function prestock(qty) {
  const need = await call('Warehouse raises manual purchase need (RaisePurchaseNeed)', {
    path: '/api/v1/ops/purchase-needs', token: tok.warehouse, expect: [201],
    body: { partId: PART, qty, reason: REASON },
  });
  const needId = need.result.needId || need.ref?.id;
  await waitProjection('manual need projected', { path: `/api/v1/ops/purchase-needs/${needId}`, token: tok.management });
  await call(`Management approves need ${needId} (DecidePurchaseNeed)`, {
    path: `/api/v1/ops/purchase-needs/${needId}/decision`, token: tok.management, expect: [200, 201],
    body: { approve: true, reason: REASON },
  });
  await waitProjection('need approved', { path: `/api/v1/ops/purchase-needs/${needId}`, token: tok.management, until: (n) => ['Approved', 'Partially Ordered'].includes(n.status) });
  const expectedDate = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  const po = await call('Procurement issues PO (IssuePurchaseOrder)', {
    path: '/api/v1/ops/purchase-orders', token: tok.procurement, expect: [201],
    body: { supplierId: SUPPLIER, partId: PART, needs: [{ needId, qty }], expectedDate },
  });
  const poId = po.result.poId || po.ref?.id;
  await waitProjection('PO projected', { path: `/api/v1/supplier/purchase-orders/${poId}`, token: tok.supplier });
  await call(`Supplier accepts ${poId} (RespondToPurchaseOrder)`, {
    path: `/api/v1/supplier/purchase-orders/${poId}/response`, token: tok.supplier, expect: [200, 201], body: { accept: true },
  });
  const shp = await call(`Supplier ships ${poId} (ShipPurchaseOrder)`, {
    path: `/api/v1/supplier/purchase-orders/${poId}/shipments`, token: tok.supplier, expect: [201], body: { qty },
  });
  const inbound = shp.result.shipmentId || shp.ref?.id;
  await waitProjection('inbound shipment projected', { path: `/api/v1/ops/inbound-shipments/${inbound}`, token: tok.warehouse });
  const rec = await call(`Warehouse receives ${inbound} (ReceiveSupply)`, {
    path: `/api/v1/ops/inbound-shipments/${inbound}/receipts`, token: tok.warehouse, expect: [201], body: { acceptedQty: qty, final: true },
  });
  return { needId, poId, inbound, allocations: rec.result.allocations || [] };
}

(async () => {
  const { ledger } = await (await fetch(`${BASE}/api/health`)).json();
  console.log(`=== WETHAQ A-to-Z (${ledger} ledger mode) — ${new Date().toISOString()} ===`);
  console.log(`BASE=${BASE} PART=${PART} UNIT=${UNIT} WH=${WH} SUPPLIER=${SUPPLIER} CARRIER=${CARRIER} QTY=${QTY}\n`);

  for (const role of Object.keys(ACCOUNTS)) tok[role] = await login(role);
  console.log(`[PASS] S0 logged in: ${Object.keys(ACCOUNTS).join(', ')}\n`);

  await call('Configure warehouse (SetConfig)', {
    path: '/api/v1/ops/ledger-config/warehouse_id', method: 'PUT', token: tok.management, body: { value: WH }, expect: [200],
  });
  await call('Authorize item policy (CC-01 SetPolicy)', {
    path: `/api/v1/ops/policies/${UNIT}/${PART}`, method: 'PUT', token: tok.management,
    body: { authorized: true, monthlyQuota: 100, validFrom: '2026-01-01' }, expect: [200],
  });

  // Phase 1: deposit surplus ledger stock (enough for the unit request below).
  console.log('\n--- Phase 1: pre-stock the warehouse (procurement cycle) ---\n');
  const pre = await prestock(QTY);

  // Phase 2: unit request fulfilled from stock, delivered to the unit.
  console.log('\n--- Phase 2: unit request -> fulfilment -> delivery ---\n');
  const sub = await call('Unit submits supply request (SubmitRequest)', {
    path: '/api/v1/unit/requests', token: tok.unit, expect: [201],
    body: { partId: PART, quantity: QTY, priority: 'Routine', reasonCode: 'OPERATIONAL_NEED', reason: REASON },
  });
  const requestId = sub.result.requestId;
  // The approval route reads the projection, which follows the ledger asynchronously.
  await waitProjection('request projected', { path: `/api/v1/ops/requests/${requestId}`, token: tok.management });

  const appr = await call(`Management approves ${requestId} (ApproveRequest)`, {
    path: `/api/v1/ops/requests/${requestId}/approval`, token: tok.management, expect: [200, 201],
    body: { approvedQty: QTY, acknowledgeRepeatWarning: true, repeatWarningReason: REASON },
  });
  if (appr.result.needId) throw new Error(`expected reservation from stock but a shortfall need ${appr.result.needId} was raised (pre-stock consumed elsewhere)`);
  console.log(`       reserved=${appr.result.reserved} (fulfilled from on-hand stock)`);

  const disp = await call(`Warehouse dispatches ${requestId} (DispatchShipment)`, {
    path: '/api/v1/ops/shipments', token: tok.warehouse, expect: [201], body: { requestId, qty: QTY, carrierId: CARRIER },
  });
  const outbound = disp.result.shipmentId || disp.ref?.id;

  await waitProjection('assignment projected', { path: `/api/v1/delivery/assignments/${outbound}`, token: tok.delivery });
  await call(`Carrier accepts ${outbound} (RespondToAssignment)`, {
    path: `/api/v1/delivery/assignments/${outbound}/response`, token: tok.delivery, expect: [200, 201], body: { accept: true },
  });
  for (const event of ['PickedUp', 'InTransit', 'Delivered']) {
    await call(`Carrier records transport: ${event} (RecordTransport)`, {
      path: `/api/v1/delivery/assignments/${outbound}/transport`, token: tok.delivery, expect: [200, 201], body: { event },
    });
  }
  await waitProjection('outbound receivable by unit', { path: `/api/v1/unit/shipments/${outbound}`, token: tok.receiver, until: (s) => s.receivable === true });
  const conf = await call(`Unit receiver confirms ${outbound} (ConfirmReceipt)`, {
    path: `/api/v1/unit/shipments/${outbound}/receipts`, token: tok.receiver, expect: [201], body: { acceptedQty: QTY, final: true },
  });

  console.log(`\n=== A-to-Z COMPLETE (${ledger} ledger mode) ===`);
  console.log(`pre-stock: need=${pre.needId} po=${pre.poId} inbound=${pre.inbound}`);
  console.log(`fulfilment: request=${requestId} outbound=${outbound} receiptStatus=${conf.result.shipmentStatus || conf.result.status || 'Received'}`);
  const pass = results.filter((r) => r.ok).length;
  console.log(`steps PASS: ${pass}/${results.length}`);
})().catch((e) => { console.error(`\n!!! A-to-Z HALTED: ${e.message}`); process.exit(1); });
