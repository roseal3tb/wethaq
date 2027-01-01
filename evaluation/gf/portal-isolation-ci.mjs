// KB-5 lab acceptance, disposable hosted runner only. No real accounts or keys.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.env.WETHAQ_ISOLATION_DRILL !== 'disposable') throw Error('Disposable runner only');
const ports = { ops: 8401, unit: 8402, supplier: 8403, delivery: 8404 };
const emails = { ops: 'management@wethaq.demo', unit: 'unit@wethaq.demo', supplier: 'supplier1@wethaq.demo', delivery: 'carrier1@wethaq.demo' };
const ps = Object.keys(ports), tokens = {};
const compose = (...args) => execFileSync('docker', ['compose','-f','deploy/compose.portal-isolation.yml',...args], { encoding: 'utf8', timeout: 30000 }).trim();
const sleep = ms => new Promise(r=>setTimeout(r,ms));
let passes=0;
const pass = name => { passes++; console.log('PASS '+name); };
async function call(portal,method,path,{body,token,key}={}) {
  const res = await fetch('http://127.0.0.1:'+ports[portal]+path,{method,signal:AbortSignal.timeout(30000),
    headers:{ 'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(key?{'Idempotency-Key':key}:{}) },...(body?{body:JSON.stringify(body)}:{})});
  const str=await res.text(); let data; try {data=JSON.parse(str)} catch {data=null}
  return {status:res.status,data,replay:res.headers.get('Idempotent-Replayed')};
}
const login=(server,portal,email=emails[portal])=>call(server,'POST','/api/v1/auth/login',{body:{email,password:process.env.DEMO_PASSWORD,portal}});
const ids=[];
for (const [i,p] of ps.entries()) {
  ids.push(compose('ps','-q',p));
  assert.equal(compose('exec','-T',p,'sh','-c','ls -1 /fabric/identities'), 'org'+(i+1));
  assert.equal((await call(p,'GET','/api/health/live')).status,200);
  // readiness may be temporarily 503 while the sole ops projector catches up; require 200 within a bounded period.
  let ready=false; for(let j=0;j<60;j++){if((await call(p,'GET','/api/health/ready')).status===200){ready=true;break} await sleep(500)}
  assert.ok(ready,p+' never became ready');
  const a=await login(p,p); assert.equal(a.status,200); assert.ok(a.data.token); tokens[p]=a.data.token;
  pass(p+' has only its own identity mount, is ready and authenticates');
}
assert.equal(new Set(ids).size,4); assert.ok(ids.every(Boolean)); pass('four distinct containers');
for(const server of ps)for(const caller of ps){
  const same=server===caller, token=tokens[caller];
  assert.equal((await call(server,'GET','/api/v1/'+caller+'/health')).status,same?200:404);
  assert.equal((await login(server,caller)).status,same?200:403);
  assert.equal((await call(server,'GET','/api/v1/auth/me',{token})).status,same?200:401);
  assert.equal((await call(server,'GET','/api/v1/'+caller+'/operations',{token})).status,same?200:404);
  if(!same) assert.equal((await call(server,'POST','/api/v1/auth/logout',{token})).status,401);
  pass(server+' / '+caller+' route and JWT boundary');
}
for(const p of ps){
  assert.equal((await call(p,'GET','/api/state')).status,404);
  assert.equal((await call(p,'POST','/api/auth/login',{body:{email:emails[p],password:process.env.DEMO_PASSWORD}})).status,404);
  pass(p+' has no GP1 routes');
}
const users={mgt:['ops',tokens.ops],unit:['unit',tokens.unit],supplier:['supplier',tokens.supplier],carrier:['delivery',tokens.delivery]};
for(const [who,p,email] of [['mgt2','ops','management2@wethaq.demo'],['wh','ops','dispatcher@wethaq.demo'],['proc','ops','procurement@wethaq.demo'],['receiver','unit','receiver.ds@wethaq.demo']]){
  const a=await login(p,p,email);assert.equal(a.status,200);users[who]=[p,a.data.token];
}
async function get(who,path){const [p,token]=users[who];const r=await call(p,'GET','/api/v1'+path,{token});assert.equal(r.status,200,path);return r.data}
async function write(who,method,path,body,key=randomUUID()){
  const [p,token]=users[who];const r=await call(p,method,'/api/v1'+path,{token,body,key});
  assert.ok([200,201,202].includes(r.status),path+' unexpected '+r.status+' '+(r.data?.error?.rule??r.data?.error?.code??''));
  const id=r.data.operationId; assert.ok(id,path+' missing operation ID');
  for(let i=0;i<180;i++){
    const o=await get(who,'/'+p+'/operations/'+id);
    if(o.state==='committed'&&o.projectionStatus==='applied'){pass(who+' '+method+' '+path+' committed');return o}
    if(['failed','rejected','voided','needs_reconciliation'].includes(o.state))throw Error(path+' '+o.state+' '+o.rule);
    await sleep(500);
  }
  throw Error(path+' operation did not project');
}
const part='SP-004', today=new Date().toISOString().slice(0,10), expectedDate=new Date(Date.now()+30*864e5).toISOString().slice(0,10);
const writeReason='Synthetic isolated portal acceptance';
await write('mgt','PUT','/ops/ledger-config/warehouse_id',{value:'LOC-CW'});
await write('mgt','PUT','/ops/policies/LOC-DS/'+part,{authorized:true,monthlyQuota:10,validFrom:today});
await write('wh','POST','/ops/inventory/opening-stock',{partId:part,locationId:'LOC-CW',onHand:1,source:writeReason});
const key=randomUUID(), body={partId:part,quantity:2,priority:'Routine',reasonCode:'OPERATIONAL_NEED',reason:writeReason};
const submit=await write('unit','POST','/unit/requests',body,key);
const rq=submit.result.requestId;
const replay=await call('unit','POST','/api/v1/unit/requests',{token:tokens.unit,body,key});
assert.equal(replay.replay,'true');assert.equal(replay.data.operationId,submit.operationId);pass('same key replays same operation');
await write('mgt','POST','/ops/requests/'+rq+'/approval',{approvedQty:2});
const pn=(await get('proc','/ops/purchase-needs')).items.find(n=>n.requestId===rq);
assert.ok(pn&&pn.qty===1);pass('shortage creates purchase need for one');
await write('mgt2','POST','/ops/purchase-needs/'+pn.needId+'/decision',{approve:true,reason:writeReason});
const po=(await write('proc','POST','/ops/purchase-orders',{supplierId:'SUP-1',partId:part,needs:[{needId:pn.needId,qty:1}],expectedDate})).result.poId;
await write('supplier','POST','/supplier/purchase-orders/'+po+'/response',{accept:true,expectedDate});
const ib=(await write('supplier','POST','/supplier/purchase-orders/'+po+'/shipments',{qty:1})).result.shipmentId;
await write('wh','POST','/ops/inbound-shipments/'+ib+'/receipts',{acceptedQty:1,final:true});
const sh=(await write('wh','POST','/ops/shipments',{requestId:rq,qty:2,carrierId:'CAR-1'})).result.shipmentId;
await write('carrier','POST','/delivery/assignments/'+sh+'/response',{accept:true});
for(const event of ['PickedUp','InTransit','Delivered'])await write('carrier','POST','/delivery/assignments/'+sh+'/transport',{event});
await write('receiver','POST','/unit/shipments/'+sh+'/receipts',{acceptedQty:2,final:true});
const req=await get('mgt','/ops/requests/'+rq), order=await get('proc','/ops/purchase-orders/'+po);
const stock=(await get('wh','/ops/inventory')).items.find(s=>s.partId===part&&s.locationId==='LOC-CW');
assert.equal(req.status,'Closed – Fulfilled');assert.equal(req.quantities.received,2);assert.equal(order.status,'Closed');
assert.equal(stock.onHand,0);assert.equal(stock.reserved,0);assert.equal(stock.inTransit,0);
pass('four-portal procurement and fulfillment loop closes; quantities reconcile');
// KB-1: protect a pending cancellation from overlapping settlement, on the same isolated Fabric.
const rq2=(await write('unit','POST','/unit/requests',{...body,quantity:5,reason:'Synthetic cancellation and settlement regression'})).result.requestId;
await write('mgt','POST','/ops/requests/'+rq2+'/approval',{approvedQty:5,acknowledgeRepeatWarning:true,repeatWarningReason:'Separate synthetic cancellation regression'});
let before=await get('mgt','/ops/requests/'+rq2);
assert.equal(before.quantities.unallocated,5);
await write('unit','POST','/unit/requests/'+rq2+'/cancellation-requests',{quantity:2,reason:'Two units are no longer required'});
const pending=await get('mgt','/ops/requests/'+rq2);
assert.equal(pending.pendingAction,'CancellationRequested');assert.equal(pending.pendingCancelQty,2);
const bad=await call('ops','POST','/api/v1/ops/requests/'+rq2+'/settlements',{token:tokens.ops,body:{qty:4,reason:'Overlapping settlement regression'},key:randomUUID()});
assert.ok([409,202].includes(bad.status));
const badId=bad.data.operationId??bad.data.error?.operationId;assert.ok(badId);
let refused;
for(let i=0;i<180;i++){
  const op=await get('mgt','/ops/operations/'+badId);
  if(op.state==='rejected'&&op.projectionStatus==='applied'){refused=op;break}
  if(['failed','committed','voided','needs_reconciliation'].includes(op.state))throw Error('overlapping settlement unexpectedly '+op.state);
  await sleep(500);
}
assert.ok(refused);assert.equal(refused.rule,'PendingCancellation');
const unchanged=await get('mgt','/ops/requests/'+rq2);
assert.deepEqual(unchanged.quantities,pending.quantities);assert.equal(unchanged.pendingCancelQty,2);
pass('KB-1 overlapping settlement rejected and pending cancellation quantities unchanged');
await write('mgt','POST','/ops/requests/'+rq2+'/settlements',{qty:3,reason:'Settle only three unallocated units outside the cancellation'});
await write('mgt','POST','/ops/requests/'+rq2+'/cancellation-decision',{approve:true,reason:'Approve two remaining cancellation units'});
const closed=await get('mgt','/ops/requests/'+rq2);
assert.equal(closed.pendingAction,undefined);assert.equal(closed.quantities.unallocated,0);assert.equal(closed.quantities.reserved,0);
assert.equal(closed.quantities.settled,3);assert.equal(closed.quantities.cancelled,2);assert.equal(closed.quantities.received,0);
pass('KB-1 non-overlapping settlement and cancellation close exactly five units without false receipt');

// KB-3: retain separate closure decisions and notes after supplier decline.
const need2=(await write('wh','POST','/ops/purchase-needs',{partId:part,qty:5,reason:'Synthetic two-stage need closure regression'})).result.needId;
await write('mgt','POST','/ops/purchase-needs/'+need2+'/decision',{approve:true,reason:writeReason});
const po2=(await write('proc','POST','/ops/purchase-orders',{supplierId:'SUP-1',partId:part,needs:[{needId:need2,qty:2}],expectedDate})).result.poId;
const note1='First remaining quantity is no longer required';
const note2='Supplier decline returned units no longer needed';
const close1=await write('proc','POST','/ops/purchase-needs/'+need2+'/purchase-rejection',{reason:'Rejected',note:note1});
await write('supplier','POST','/supplier/purchase-orders/'+po2+'/response',{accept:false,reason:'No available production capacity'});
const close2=await write('proc','POST','/ops/purchase-needs/'+need2+'/purchase-rejection',{reason:'Rejected',note:note2});
const detail=await get('proc','/ops/purchase-needs/'+need2);
assert.equal(detail.quantities.closed,5);assert.equal(detail.quantities.unordered,0);assert.equal(detail.quantities.onOrder,0);
assert.equal(detail.legacyClosure,null);
assert.deepEqual(detail.closureHistory.map(x=>({qty:x.qty,reason:x.reason,operationId:x.operationId,note:x.note})),[
  {qty:3,reason:'PurchaseRejected',operationId:close1.operationId,note:note1},
  {qty:2,reason:'PurchaseRejected',operationId:close2.operationId,note:note2}
]);
assert.notEqual(detail.closureHistory[0].decisionHash,detail.closureHistory[1].decisionHash);
pass('KB-3 both closure decisions and verified notes retained in order (3 + 2)');
console.log('Portal isolation lab: '+passes+' PASS, 0 FAIL');
