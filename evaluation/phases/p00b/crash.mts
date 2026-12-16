// Phase 00B P0-15..18 real-Fabric run, step 1: operations left by a crashed API process (before the API starts).
import path from 'node:path';
import { postgres } from '/home/user/roseal3tb/wethaq/wethaq-api/src/db.js';
import { readRoleIdentities } from '/home/user/roseal3tb/wethaq/wethaq-api/src/gp2/ledger.js';
import { fabricSupplyLedger } from '/home/user/roseal3tb/wethaq/wethaq-api/src/gp2/fabricSupplyLedger.js';
import { SimulatedCrash, runOperation } from '/home/user/roseal3tb/wethaq/wethaq-api/src/gp2/operations.js';
const ROOT = '/home/user/roseal3tb/wethaq';
const db = postgres(process.env.DATABASE_URL!);
const all = readRoleIdentities(`${ROOT}/fabric/role-identities.conf`);
const ledger = await fabricSupplyLedger({ testNetworkPath: `${ROOT}/fabric/fabric-samples/test-network`, identityDir: `${ROOT}/fabric/identities`,
  identities: new Map([...all].filter(([, i]) => i.org === 1)), channel: 'wethaq', chaincode: 'wethaq', endpoint: 'localhost:7051' });
const mgt = (await db.query<{ user_id: string }>("SELECT user_id FROM users WHERE email = 'management@wethaq.demo'")).rows[0].user_id;
const H = (c: string) => c.repeat(64);
async function crashed(key: string, target: string, at: 'afterPrepared' | 'afterSubmit') {
  await runOperation({ db, ledger, faults: { [at]: () => { throw new SimulatedCrash(at); } } }, {
    userId: mgt, portal: 'ops', idempotencyKey: key, kind: 'VoidOperation', refType: 'operation', refId: target, identity: 'wq-reconciler',
    http: { method: 'POST', route: '/p18', params: {}, body: { target } },
    ledgerArgs: { targetOperationId: target, targetOpType: 'SubmitRequest', targetScope: { msp: 'Org2MSP', role: 'requester', unit: 'LOC-DS' }, targetPayloadHash: H('b'), reasonHash: H('c') }
  }).catch(e => { if (!(e instanceof SimulatedCrash)) throw e; });
  const r = (await db.query<{ operation_id: string; state: string }>('SELECT operation_id, state FROM operations WHERE idempotency_key = $1', [key])).rows[0];
  const a = (await db.query('SELECT attempt_no, tx_id, state FROM operation_attempts WHERE operation_id = $1', [r.operation_id])).rows;
  console.log(JSON.stringify({ key, crashAt: at, operationId: r.operation_id, state: r.state, attempts: a }));
  return r.operation_id;
}
await crashed('p18-rc1-after-submit', 'T-F1', 'afterSubmit');
await crashed('p18-rc2-after-prepared', 'T-F2', 'afterPrepared');
for (const k of ['p18-stuck-C', 'p18-stuck-D']) {
  const id = await crashed(k, `T-${k}`, 'afterPrepared');
  // Another (stopped) process still holds the lease for an hour, so the Resumer leaves it for Management to decide.
  await db.query("UPDATE operations SET state = 'unknown', lease_owner = 'stopped-process', lease_until = now() + interval '1 hour' WHERE operation_id = $1", [id]);
}
await ledger.close(); await db.close();
