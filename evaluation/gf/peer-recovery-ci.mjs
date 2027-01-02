// KB-14: pre-submit failure and recovery on a fresh GitHub-hosted Fabric guide runner only.
import { randomUUID, createPrivateKey } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    process.env.WETHAQ_FAULT_DRILL !== 'disposable' || process.env.LEDGER_MODE !== 'fabric') {
  throw new Error('This fault drill is restricted to the disposable GitHub-hosted Fabric runner');
}
const require = createRequire(process.cwd() + '/');
const { Client } = require('pg');
const grpc = require('@grpc/grpc-js');
const { connect, signers } = require('@hyperledger/fabric-gateway');
const { common } = require('@hyperledger/fabric-protos');
const API = 'http://127.0.0.1:4000';
const peerName = 'peer0.org2.example.com';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const docker = (...args) => execFileSync('docker', args, { timeout: 30000 }).toString().trim();
let token;
async function http(method, path, body, key) {
  const r = await fetch(API + path, {
    method, signal: AbortSignal.timeout(45000),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(key ? { 'Idempotency-Key': key } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: r.status, body: await r.json(), replayed: r.headers.get('Idempotent-Replayed') };
}
const ready = () => http('GET', '/api/health/ready');
async function waitReady(status) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const r = await ready();
    if (r.status === status) return r;
    await sleep(1000);
  }
  throw new Error('Readiness did not reach ' + status);
}
const pass = msg => console.log('PASS ' + msg);
const path = '/api/v1/unit/requests';
const payload = { partId: 'SP-004', quantity: 1, priority: 'Routine', reasonCode: 'OPERATIONAL_NEED', reason: 'Synthetic peer fault drill on the disposable CI runner' };
const key = 'fault-' + randomUUID();
const login = await http('POST', '/api/v1/auth/login', { email: 'unit@wethaq.demo', password: process.env.DEMO_PASSWORD, portal: 'unit' });
assert.equal(login.status, 200);
token = login.body.token;
assert.ok(token);
assert.equal((await ready()).status, 200);
assert.equal(docker('inspect', '-f', '{{.State.Running}}', peerName), 'true');
let failed;
try {
  docker('stop', '-t', '3', peerName);
  const down = await waitReady(503);
  assert.equal(down.body.ledgerHealth.ok, false);
  assert.match(down.body.ledgerHealth.detail, /peer0\.org2/i);
  pass('explicit peer0.org2 outage is reflected in readiness 503');
  failed = await http('POST', path, payload, key);
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error.rule, 'LEDGER_UNAVAILABLE');
  assert.equal(failed.body.error.state, 'failed');
  assert.equal(failed.body.error.recordedOnLedger, false);
  assert.equal(failed.body.error.retryable, true);
  assert.ok(failed.body.error.operationId);
  pass('pre-submit write returns retryable 503, failed, not recorded on ledger');
} finally {
  // Always restore the exact container even when an assertion or HTTP request fails.
  docker('start', peerName);
}
await waitReady(200);
pass('readiness returns to 200 after restarting peer0.org2');

const failedId = failed.body.error.operationId;
const replay = await http('POST', path, payload, key);
assert.equal(replay.status, 503);
assert.equal(replay.replayed, 'true');
assert.equal(replay.body.error.operationId, failedId);
pass('same idempotency key replays original failure without a new write');

const pg = new Client({ connectionString: process.env.DATABASE_URL });
await pg.connect();
const net = '../fabric/fabric-samples/test-network';
const root = '../fabric/identities/org1/wq-auditor/msp';
const client = new grpc.Client('localhost:7051', grpc.credentials.createSsl(readFileSync(net + '/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt')), { 'grpc.ssl_target_name_override': 'peer0.org1.example.com' });
const gateway = connect({ client, identity: { mspId: 'Org1MSP', credentials: readFileSync(root + '/signcerts/cert.pem') }, signer: signers.newPrivateKeySigner(createPrivateKey(readFileSync(root + '/keystore/key.pem'))) });
try {
  const op = (await pg.query('SELECT state, rule, ref_id FROM operations WHERE operation_id = $1', [failedId])).rows[0];
  assert.equal(op.state, 'failed');
  assert.equal(op.rule, 'LEDGER_UNAVAILABLE');
  const attempts = (await pg.query('SELECT state FROM operation_attempts WHERE operation_id = $1', [failedId])).rows;
  assert.ok(attempts.every(a => ['prepared', 'endorse_failed', 'not_sent'].includes(a.state)));
  pass('failed operation has no submitted/possibly-submitted/valid attempts');
  const fresh = await http('POST', path, payload, 'fault-retry-' + randomUUID());
  assert.ok([201, 202].includes(fresh.status), 'fresh request must return 201 or 202, got ' + fresh.status + ' ' + (fresh.body.error?.rule ?? ''));
  const freshId = fresh.body.operationId;
  assert.ok(freshId && freshId !== failedId);
  let committed;
  for (let i = 0; i < 60; i++) {
    const result = await http('GET', '/api/v1/unit/operations/' + freshId);
    if (result.body.state === 'committed' && result.body.projectionStatus === 'applied') { committed = result.body; break; }
    await sleep(500);
  }
  assert.ok(committed, 'new request did not commit and project');
  const requestId = committed.result.requestId;
  assert.ok(requestId && requestId !== op.ref_id);
  pass('new key after recovery commits one new projected request');
  const qscc = gateway.getNetwork('wethaq').getContract('qscc');
  const info = common.BlockchainInfo.deserializeBinary(await qscc.evaluateTransaction('GetChainInfo', 'wethaq'));
  const height = Number(info.getHeight());
  assert.ok(Number.isSafeInteger(height) && height > 0 && height < 1000);
  let oldFound = false, newFound = false;
  for (let i = 0; i < height; i++) {
    const bytes = Buffer.from(await qscc.evaluateTransaction('GetBlockByNumber', 'wethaq', String(i)));
    if (bytes.includes(Buffer.from(failedId)) || bytes.includes(Buffer.from(op.ref_id))) oldFound = true;
    if (bytes.includes(Buffer.from(freshId))) newFound = true;
  }
  assert.equal(oldFound, false);
  assert.equal(newFound, true);
  pass('Fabric blocks contain recovered operation but not failed operation or its request ID');
  console.log('Peer recovery drill: 7 PASS, 0 FAIL');
} finally {
  gateway.close();
  client.close();
  await pg.end();
}
