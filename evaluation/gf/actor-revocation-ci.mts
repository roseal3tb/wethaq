// KB-2 / DBC-11: real Fabric with deliberately interrupted operation driver, isolated CI only.
// Run after the guide API/projector has stopped, so no other Resumer can race these controlled cases.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { postgres } from '../../wethaq-api/src/db.js';
import { readRoleIdentities } from '../../wethaq-api/src/gp2/ledger.js';
import { fabricSupplyLedger } from '../../wethaq-api/src/gp2/fabricSupplyLedger.js';
import { getOperation, runOperation, SimulatedCrash } from '../../wethaq-api/src/gp2/operations.js';
import { markAfterRestart, resumeOnce } from '../../wethaq-api/src/gp2/resumer.js';
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    process.env.WETHAQ_REVOCATION_DRILL !== 'disposable' || process.env.LEDGER_MODE !== 'fabric') throw Error('Disposable CI only');
const db=postgres(process.env.DATABASE_URL!);
const all=readRoleIdentities('../fabric/role-identities.conf');
const ledger=await fabricSupplyLedger({testNetworkPath:'../fabric/fabric-samples/test-network',identityDir:'../fabric/identities',
  identities:new Map([...all].filter(([,i])=>i.org===1)),channel:'wethaq',chaincode:'wethaq',endpoint:'localhost:7051'});
const actor=(await db.query<{user_id:string;active:boolean}>("SELECT user_id, active FROM users WHERE email='management@wethaq.demo'")).rows[0];
assert.ok(actor?.active);
const deps={db,ledger};
const opts={portals:['ops' as const],reconcileAlertMs:900000};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const attempts=async(id:string)=>(await db.query<{tx_id:string;state:string;validation_code:string|null}>('SELECT tx_id,state,validation_code FROM operation_attempts WHERE operation_id=$1 ORDER BY attempt_no',[id])).rows;
const setActive=(active:boolean)=>db.query('UPDATE users SET active=$2 WHERE user_id=$1',[actor.user_id,active]);
async function interrupted(at:'afterSubmit'|'afterPrepared',value:number){
  const key='revoke-ci-'+randomUUID();
  await assert.rejects(runOperation({...deps,faults:{[at]:()=>{throw new SimulatedCrash(at)}}},{
    userId:actor.user_id,portal:'ops',idempotencyKey:key,kind:'SetConfig',refType:'cfg',refId:'max_allocations_per_tx',identity:'wq-management',
    http:{method:'PUT',route:'/ops/ledger-config/:key',params:{key:'max_allocations_per_tx'},body:{value}},ledgerArgs:{key:'max_allocations_per_tx',value}
  }),SimulatedCrash);
  const row=(await db.query<{operation_id:string}>('SELECT operation_id FROM operations WHERE idempotency_key=$1',[key])).rows[0];
  assert.ok(row);return row.operation_id;
}
try{
  const already=await interrupted('afterSubmit',24);
  const submitted=await attempts(already);
  assert.equal(submitted.length,1);assert.equal(submitted[0].state,'submitted');
  await setActive(false);
  // The gateway was deliberately stopped after submit but before status; first wait for authoritative Fabric evidence.
  let known=false;
  for(let i=0;i<60;i++){const x=await ledger.lookup(submitted[0].tx_id);if(x.found){assert.equal(x.code,'VALID');known=true;break}await sleep(500)}
  assert.ok(known,'submitted transaction did not appear on Fabric');
  await markAfterRestart(deps,opts.portals);
  await resumeOnce(deps,opts);
  assert.equal((await getOperation(db,already)).state,'committed');
  assert.equal((await attempts(already)).length,1);
  const onChain=JSON.parse(await ledger.evaluate('wq-management','GetOperation',[already]));
  assert.equal(onChain.outcome,'Committed');
  console.log('PASS known committed outcome retained after account disable; no duplicate attempt');
  await setActive(true);

  const unsent=await interrupted('afterPrepared',25);
  const prepared=await attempts(unsent);
  assert.equal(prepared.length,1);assert.equal(prepared[0].state,'prepared');
  await setActive(false);
  await markAfterRestart(deps,opts.portals);
  await resumeOnce(deps,opts);
  const blocked=await getOperation(db,unsent);
  assert.equal(blocked.state,'needs_reconciliation');assert.equal(blocked.rule,'ACTOR_ACCESS_REVOKED');assert.equal(blocked.resolved_at,null);
  assert.equal((await attempts(unsent)).length,1);assert.equal((await ledger.lookup(prepared[0].tx_id)).found,false);
  console.log('PASS disabled actor with unknown prepared attempt is not resent and is flagged for reconciliation');
  await setActive(true);
  await resumeOnce(deps,opts);
  const still=await getOperation(db,unsent);
  assert.equal(still.state,'needs_reconciliation');assert.equal(still.rule,'ACTOR_ACCESS_REVOKED');
  assert.equal((await attempts(unsent)).length,1);assert.equal((await ledger.lookup(prepared[0].tx_id)).found,false);
  console.log('PASS reactivation does not authorize replay of the old operation');
  console.log('Actor revocation drill: 3 PASS, 0 FAIL');
  // The deliberately unresolved operation remains in the runner's disposable DB for evidence; never auto-void it.
}finally{await setActive(true);await ledger.close();await db.close()}
