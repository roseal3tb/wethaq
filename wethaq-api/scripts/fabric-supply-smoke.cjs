// P0-10 smoke on the real network: WethaqSupply next to WethaqShipment, role attributes read by the chaincode,
// VoidOperation / GetOperation through peer0.org1's gateway, and the MVCC race on op~ (CT-04-3 frame).
// Run from wethaq-api with the network up (./fabric/up.sh): npm run smoke:supply
const grpc = require('@grpc/grpc-js'); const crypto = require('crypto'); const fs = require('fs');
const { connect, signers } = require('@hyperledger/fabric-gateway');
const ROOT = process.argv[2] ?? require('path').resolve(__dirname, '../..'); const NET = `${ROOT}/fabric/fabric-samples/test-network`;
const ORG = { 'wq-reconciler': [1, 'Org1MSP'], 'wq-management': [1, 'Org1MSP'], 'wq-auditor': [1, 'Org1MSP'], 'wq-requester-LOC-DS': [2, 'Org2MSP'],
  'wq-requester-LOC-DC': [2, 'Org2MSP'], 'wq-supplier-SUP-1': [3, 'Org3MSP'], 'wq-delivery-CAR-1': [4, 'Org4MSP'] };
const H = s => crypto.createHash('sha256').update(s).digest('hex');
const run = `smoke-${Date.now().toString(36)}`;
let failures = 0;
const ok = (cond, label, extra = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? ' :: ' + extra : ''}`); if (!cond) failures++; };
(async () => {
  const tls = fs.readFileSync(`${NET}/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt`);
  const client = new grpc.Client('localhost:7051', grpc.credentials.createSsl(tls), { 'grpc.ssl_target_name_override': 'peer0.org1.example.com' });
  const gws = {};
  const gw = name => gws[name] ??= (() => { const [org, msp] = ORG[name]; const dir = `${ROOT}/fabric/identities/org${org}/${name}/msp`;
    return connect({ client, identity: { mspId: msp, credentials: fs.readFileSync(`${dir}/signcerts/cert.pem`) },
      signer: signers.newPrivateKeySigner(crypto.createPrivateKey(fs.readFileSync(`${dir}/keystore/key.pem`))) }); })();
  const supply = name => gw(name).getNetwork('wethaq').getContract('wethaq', 'WethaqSupply');
  const msg = e => [e.message, ...(e.details ?? []).map(d => d.message)].join(' | ');
  const voidEnv = (opId, target, actor = 'u-mgmt-1') => JSON.stringify({ operationId: opId, actorId: actor, targetOperationId: target, targetOpType: 'SubmitRequest',
    targetScope: { msp: 'Org2MSP', role: 'requester', unit: 'LOC-DS' }, targetPayloadHash: H('payload'), reasonHash: H('reason') });
  const submit = async (name, fn, arg) => { try { return { out: JSON.parse(Buffer.from(await supply(name).submitTransaction(fn, arg)).toString()) }; } catch (e) { return { err: msg(e) }; } };
  const get = async (name, id) => { try { return { out: JSON.parse(Buffer.from(await supply(name).evaluateTransaction('GetOperation', id)).toString()) }; } catch (e) { return { err: msg(e) }; } };

  const T1 = `${run}-T1`, V1 = `${run}-V1`;
  const v1 = await submit('wq-reconciler', 'VoidOperation', voidEnv(V1, T1));
  ok(v1.out?.outcome === 'Committed', 'Reconciler (Org1, wq.role=reconciler) VoidOperation commits', JSON.stringify(v1.out ?? v1.err));
  const again = await submit('wq-reconciler', 'VoidOperation', voidEnv(V1, T1));
  ok(again.out?.replay === true && again.out?.txId === v1.out?.txId, 'same void again is an IDEMPOTENT_REPLAY with the first txId', JSON.stringify(again.out ?? again.err));
  const conflict = await submit('wq-reconciler', 'VoidOperation', voidEnv(V1, `${run}-other`));
  ok(/OPERATION_CONFLICT/.test(conflict.err ?? ''), 'same operationId with another payload -> OPERATION_CONFLICT', conflict.err);
  const actor = await submit('wq-reconciler', 'VoidOperation', voidEnv(V1, T1, 'u-mgmt-2'));
  ok(/ACCESS_DENIED/.test(actor.err ?? ''), 'same operationId with another actor -> ACCESS_DENIED', actor.err);
  for (const name of ['wq-auditor', 'wq-management', 'wq-requester-LOC-DS', 'wq-supplier-SUP-1', 'wq-delivery-CAR-1']) {
    const r = await submit(name, 'VoidOperation', voidEnv(`${run}-X-${name}`, `${run}-T9`));
    ok(/UNAUTHORIZED_IDENTITY/.test(r.err ?? ''), `${name} (${ORG[name][1]}) VoidOperation -> UNAUTHORIZED_IDENTITY`, r.err);
  }
  const ds = await get('wq-requester-LOC-DS', T1);
  ok(ds.out?.outcome === 'Voided', 'GetOperation: the target scope (Org2 requester LOC-DS) sees Voided', JSON.stringify(ds.out ?? ds.err));
  for (const name of ['wq-auditor', 'wq-management']) { const r = await get(name, T1); ok(r.out?.outcome === 'Voided', `GetOperation: ${name} sees it`); }
  for (const name of ['wq-requester-LOC-DC', 'wq-supplier-SUP-1', 'wq-delivery-CAR-1']) {
    const r = await get(name, T1); ok(/NOT_FOUND_OR_OUT_OF_SCOPE/.test(r.err ?? ''), `GetOperation: ${name} -> NOT_FOUND_OR_OUT_OF_SCOPE`, r.err);
  }
  const missing = await get('wq-requester-LOC-DC', `${run}-missing`);
  ok(missing.err === (await get('wq-requester-LOC-DC', T1)).err, 'missing and out-of-scope give the same answer');
  const original = await submit('wq-reconciler', 'VoidOperation', voidEnv(`${run}-V1b`, T1));
  ok(original.out?.outcome === 'Rejected' && original.out?.rule === 'OperationAlreadyResolved', 'voiding an operation that has an outcome -> recorded OperationAlreadyResolved', JSON.stringify(original.out ?? original.err));

  // CT-04-3 frame: two transactions that read and write the same op~ key, ordered into the same block.
  const T2 = `${run}-T2`; const c = supply('wq-reconciler');
  const proposals = [`${run}-VA`, `${run}-VB`].map(id => c.newProposal('VoidOperation', { arguments: [voidEnv(id, T2)] }));
  const endorsed = await Promise.all(proposals.map(p => p.endorse()));
  const submitted = await Promise.all(endorsed.map(t => t.submit()));
  const statuses = await Promise.all(submitted.map(s => s.getStatus()));
  const codes = statuses.map(s => s.code); const blocks = statuses.map(s => String(s.blockNumber));
  console.log(`     race statuses: ${JSON.stringify(statuses.map(s => ({ tx: s.transactionId.slice(0, 12), code: s.code, block: String(s.blockNumber), ok: s.successful })))}`);
  ok(codes.filter(x => x === 0).length === 1 && codes.filter(x => x === 11).length === 1, 'two voids of one target in flight: exactly one VALID, the other MVCC_READ_CONFLICT (code 11)', JSON.stringify(codes));
  ok(blocks[0] === blocks[1], 'both ordered into the same block', JSON.stringify(blocks));
  const t2 = await get('wq-reconciler', T2);
  ok(t2.out?.outcome === 'Voided', 'the target has exactly the winner\'s outcome', JSON.stringify(t2.out));

  // Event of the first void, read back from the ledger.
  const events = await gw('wq-reconciler').getNetwork('wethaq').getChaincodeEvents('wethaq', { startBlock: BigInt(v1.out ? Number(statuses[0].blockNumber) - 40 : 0) });
  let seen = null; const deadline = Date.now() + 8000;
  for await (const e of events) { if (e.transactionId === v1.out.txId) { seen = e; break; } if (Date.now() > deadline) break; }
  events.close();
  const p = seen && JSON.parse(Buffer.from(seen.payload).toString());
  ok(seen?.eventName === 'OperationVoided' && p.changes.length === 4 && p.changes.every(ch => ch.action === 'PUT'),
    'OperationVoided event carries 4 PUTs (op~target, op~void, rec~, tx~)', seen ? `${seen.eventName} ${p.changes.length}` : 'not seen');

  // GP1 still answers through the default contract.
  const gp1 = await gw('wq-management').getNetwork('wethaq').getContract('wethaq').evaluateTransaction('GetHistory', 'SHP-VERIFY-NETWORK').then(() => true, () => false);
  ok(gp1, 'GP1 WethaqShipment (default contract) still answers');
  Object.values(gws).forEach(g => g.close()); client.close();
  console.log(failures ? `${failures} FAILED` : 'ALL OK');
  process.exit(failures ? 1 : 0);
})();
