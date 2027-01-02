// GF E-02 / NFR-01, chaincode side: every write function of WethaqSupply called directly on Fabric (peer gateway,
// bypassing the API) with every role identity that its grants do not allow. Each call carries a valid input, so the
// refusal is the identity check (UNAUTHORIZED_IDENTITY), thrown before anything is read or written. Then every
// identity that may not read another scope's record gets NOT_FOUND_OR_OUT_OF_SCOPE, the same answer as for a missing one.
// Usage (from wethaq-api): ROOT=.. npx tsx ../evaluation/gf/gf-sec-cc.mts
import { createPrivateKey, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Gateway } from '@hyperledger/fabric-gateway';
const require = createRequire(`${process.cwd()}/`);   // the packages are wethaq-api's, not this folder's
const grpc = require('@grpc/grpc-js') as typeof import('@grpc/grpc-js');
const { connect, signers } = require('@hyperledger/fabric-gateway') as typeof import('@hyperledger/fabric-gateway');
const ROOT = process.env.ROOT ?? '..';
const { WRITE_FUNCTIONS } = await import(`${process.cwd()}/${ROOT}/chaincode/shipment/src/supply/functions.ts`);

type Field = { type: string; optional?: boolean; min?: number; max?: number; values?: string[]; fields?: Record<string, Field>; of?: Field };
function sample(f: Field): unknown {
  switch (f.type) {
    case 'id': return 'SEC-X1';
    case 'hash': return '0'.repeat(64);
    case 'int': return Math.max(f.min ?? 1, 1) <= (f.max ?? Infinity) ? Math.max(f.min ?? 1, 1) : f.min;
    case 'instant': return new Date().toISOString().replace('Z', '+00:00');
    case 'date': return new Date().toISOString().slice(0, 10);
    case 'bool': return false;
    case 'scalar': return 'X1';
    case 'enum': return f.values![0];
    case 'object': return input(f.fields!);
    case 'list': return [];
  }
  return null;
}
const input = (schema: Record<string, Field>) => Object.fromEntries(Object.entries(schema).filter(([, f]) => !f.optional).map(([k, f]) => [k, sample(f)]));

const IDS: [string, number, string, string][] = [
  ['wq-management', 1, 'Org1MSP', 'management'], ['wq-warehouse', 1, 'Org1MSP', 'warehouse'], ['wq-procurement', 1, 'Org1MSP', 'procurement'],
  ['wq-reconciler', 1, 'Org1MSP', 'reconciler'], ['wq-auditor', 1, 'Org1MSP', 'auditor'], ['wq-requester-LOC-DS', 2, 'Org2MSP', 'requester'],
  ['wq-receiver-LOC-DS', 2, 'Org2MSP', 'receiver'], ['wq-supplier-SUP-1', 3, 'Org3MSP', 'supplier'], ['wq-delivery-CAR-1', 4, 'Org4MSP', 'delivery']];
const NET = `${ROOT}/fabric/fabric-samples/test-network`;
const tls = readFileSync(`${NET}/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt`);
const client = new grpc.Client('localhost:7051', grpc.credentials.createSsl(tls), { 'grpc.ssl_target_name_override': 'peer0.org1.example.com' });
const gws: Record<string, Gateway> = {};
const gw = (name: string, org: number, msp: string) => gws[name] ??= (() => { const dir = `${ROOT}/fabric/identities/org${org}/${name}/msp`;
  return connect({ client, identity: { mspId: msp, credentials: readFileSync(`${dir}/signcerts/cert.pem`) }, signer: signers.newPrivateKeySigner(createPrivateKey(readFileSync(`${dir}/keystore/key.pem`))) }); })();
const msg = (e: unknown) => [(e as Error).message, ...(((e as { details?: { message: string }[] }).details) ?? []).map(d => d.message)].join(' | ');

let pass = 0, fail = 0; const rows: string[] = [];
for (const [fn, spec] of Object.entries(WRITE_FUNCTIONS) as [string, { schema: Record<string, Field>; grants: { msp: string; roles: string[] }[] }][]) {
  const before = fail; let tried = 0;
  for (const [name, org, msp, role] of IDS) {
    if (spec.grants.some(g => g.msp === msp && g.roles.includes(role))) continue;
    tried++;
    const env = JSON.stringify({ operationId: `sec-${randomUUID()}`, actorId: 'SEC-ACTOR', ...input(spec.schema) });
    let out: string;
    try { out = `COMMITTED ${Buffer.from(await gw(name, org, msp).getNetwork('wethaq').getContract('wethaq', 'WethaqSupply').submitTransaction(fn, env)).toString()}`; }
    catch (e) { out = msg(e); }
    const ok = /UNAUTHORIZED_IDENTITY/.test(out);
    ok ? pass++ : fail++;
    if (!ok) rows.push(`FAIL ${fn} as ${name}: ${out.slice(0, 200)}`);
  }
  console.log(`${fn}: allowed ${spec.grants.map(g => `${g.msp}/${g.roles.join('+')}`).join(', ')}; ${tried - (fail - before)} of ${tried} other identities refused`);
}
// reads out of scope: a request of LOC-DS read by LOC-DC requester, a supplier and a carrier, vs a missing key
const read = async (name: string, org: number, msp: string, fn: string, ...args: string[]) => {
  try { return Buffer.from(await gw(name, org, msp).getNetwork('wethaq').getContract('wethaq', 'WethaqSupply').evaluateTransaction(fn, ...args)).toString(); } catch (e) { return msg(e); }
};
const reqId = process.env.SEC_REQUEST ?? '';
if (reqId) {
  for (const [name, org, msp] of [['wq-requester-LOC-DC', 2, 'Org2MSP'], ['wq-supplier-SUP-1', 3, 'Org3MSP'], ['wq-delivery-CAR-1', 4, 'Org4MSP']] as [string, number, string][]) {
    const a = await read(name, org, msp, 'GetObject', 'req', JSON.stringify([reqId])); const b = await read(name, org, msp, 'GetObject', 'req', JSON.stringify(['RQ-0000-999999']));
    const ok = /NOT_FOUND_OR_OUT_OF_SCOPE/.test(a) && a.replace(reqId, '') === b.replace('RQ-0000-999999', '');
    ok ? pass++ : fail++; rows.push(`${ok ? 'PASS' : 'FAIL'} GetObject req ${reqId} as ${name}: ${a.slice(0, 120)}`);
  }
  const own = await read('wq-requester-LOC-DS', 2, 'Org2MSP', 'GetObject', 'req', JSON.stringify([reqId]));
  const ok = own.includes(reqId); ok ? pass++ : fail++; rows.push(`${ok ? 'PASS' : 'FAIL'} GetObject req ${reqId} as its own unit: readable`);
}
for (const r of rows) console.log(r);
console.log(`chaincode direct calls: ${pass} refused as expected, ${fail} not`);
client.close();
process.exit(fail ? 1 : 0);
