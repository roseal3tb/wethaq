// P0-05 smoke: each client-only identity (Org3, Org4) and one Org1/Org2 role identity connects through peer0.org1's
// gateway and evaluates a GP1 query on channel wethaq. Run from wethaq-api (uses its node_modules).
const grpc = require('@grpc/grpc-js'); const crypto = require('crypto'); const fs = require('fs'); const path = require('path');
const { connect, signers } = require('@hyperledger/fabric-gateway');
const ROOT = process.argv[2]; const NET = `${ROOT}/fabric/fabric-samples/test-network`;
const ids = [['Org1MSP', 1, 'wq-management'], ['Org2MSP', 2, 'wq-requester-LOC-DS'], ['Org3MSP', 3, 'wq-supplier-SUP-1'], ['Org4MSP', 4, 'wq-delivery-CAR-1']];
(async () => {
  const tls = fs.readFileSync(`${NET}/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt`);
  const client = new grpc.Client('localhost:7051', grpc.credentials.createSsl(tls), { 'grpc.ssl_target_name_override': 'peer0.org1.example.com' });
  for (const [msp, org, name] of ids) {
    const dir = `${ROOT}/fabric/identities/org${org}/${name}/msp`;
    const gw = connect({ client, identity: { mspId: msp, credentials: fs.readFileSync(`${dir}/signcerts/cert.pem`) },
      signer: signers.newPrivateKeySigner(crypto.createPrivateKey(fs.readFileSync(`${dir}/keystore/key.pem`))) });
    try {
      const r = await gw.getNetwork('wethaq').getContract('wethaq').evaluateTransaction('GetHistory', 'SHP-VERIFY-NETWORK');
      console.log(`${msp} ${name}: evaluate GetHistory via peer0.org1 OK (${Buffer.from(r).toString().slice(0, 40)})`);
    } catch (e) { console.log(`${msp} ${name}: FAIL ${e.message} ${JSON.stringify(e.details ?? '')}`); process.exitCode = 1; }
    gw.close();
  }
  client.close();
})();
