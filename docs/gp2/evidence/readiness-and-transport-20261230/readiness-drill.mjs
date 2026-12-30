// Readiness drill (KB-13): stops one part of the write path at a time and reads GET /api/health/ready before, during and
// after, then sends one request to compare the answer with what a write really does.
// ONLY on a disposable network (it stops containers and writes to the ledger):
//   DISPOSABLE=yes DEMO_PASSWORD=... node readiness-drill.mjs
import { execFileSync } from 'node:child_process';

if (process.env.DISPOSABLE !== 'yes') { console.error('Set DISPOSABLE=yes, and only on a disposable network.'); process.exit(2); }
const API = process.env.API || 'http://127.0.0.1:4000';
const PART = process.env.PART || 'SP-004';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const docker = (...a) => execFileSync('docker', a).toString().trim();
const json = (method, path, token, body, key) => fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
const { body: { token } } = await json('POST', '/api/v1/auth/login', null, { email: 'unit@wethaq.demo', password: process.env.DEMO_PASSWORD, portal: 'unit' });
let failed = 0;
async function ready() {
  const t = Date.now(); const r = await json('GET', '/api/health/ready');
  return { status: r.status, ms: Date.now() - t, detail: r.body.ledgerHealth.ok ? 'ready' : r.body.ledgerHealth.detail.replace(/\d+\.\d+\.\d+\.\d+/g, '<ip>') };
}
function expect(name, r, status, needle = '') {
  const ok = r.status === status && r.detail.includes(needle); if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${r.status} in ${r.ms} ms, ${r.detail}`);
}
async function write() {
  const r = await json('POST', '/api/v1/unit/requests', token, { partId: PART, quantity: 1, priority: 'Routine', reasonCode: 'OPERATIONAL_NEED', reason: 'Readiness drill on a disposable network' }, `drill-${Date.now()}`);
  return { status: r.status, id: r.body.operationId ?? r.body.error?.operationId, state: r.body.state ?? r.body.error?.state };
}
const stateOf = async id => (await json('GET', `/api/v1/unit/operations/${id}`, token)).body.state;

expect('all running', await ready(), 200, 'ready');
for (const [name, container, stop, start, tryWrite] of [
  ['peer0.org1', 'peer0.org1.example.com', 'stop', 'start', false],
  ['peer0.org2', 'peer0.org2.example.com', 'stop', 'start', true],
  ['orderer', 'orderer.example.com', 'stop', 'start', true],
  ['orderer', 'orderer.example.com', 'pause', 'unpause', false],
  ['peer0.org2', 'peer0org2_wethaq_ccaas', 'stop', 'start', false]
]) {
  docker(...(stop === 'stop' ? ['stop', '-t', '3', container] : [stop, container]));
  await sleep(1500);
  expect(`${container} ${stop === 'stop' ? 'stopped' : 'paused'}`, await ready(), 503, `${name} (`);
  let w; if (tryWrite) { w = await write(); console.log(`INFO  write while down: HTTP ${w.status}, state ${w.state}`); }
  docker(start, container);
  let r; const t = Date.now(); do { await sleep(500); r = await ready(); } while (r.status !== 200 && Date.now() - t < 45_000);
  expect(`${container} running again after ${Math.round((Date.now() - t) / 1000)} s`, r, 200, 'ready');
  if (w?.id) { let s; for (let i = 0; i < 40; i++) { s = await stateOf(w.id); if (!['pending', 'in_flight', 'unknown'].includes(s)) break; await sleep(500); } console.log(`INFO  that write ended as: ${s}`); }
}
let last; for (let i = 0; i < 20; i++) { last = await write(); if (last.state === 'committed') break; await sleep(1000); }
console.log(`${last.state === 'committed' ? 'PASS' : (failed += 1, 'FAIL')}  new write at the end: HTTP ${last.status}, state ${last.state}`);
console.log(failed ? `${failed} failed` : 'All checks passed'); process.exit(failed ? 1 : 0);
