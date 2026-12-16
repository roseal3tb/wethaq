// Phase 00A Fabric spike client (throwaway). Uses the same @hyperledger/fabric-gateway 1.13.0 as wethaq-api.
const NM = '/home/user/p00a/main/wethaq-api/node_modules/';
const grpc = require(NM + '@grpc/grpc-js');
const { connect, signers, hash } = require(NM + '@hyperledger/fabric-gateway');
const { common, peer, ledger } = require(NM + '@hyperledger/fabric-protos');
const crypto = require('node:crypto'); const fs = require('node:fs'); const path = require('node:path');
const TN = '/home/user/spike/fabric-samples/test-network/organizations/peerOrganizations';
const CH = 'spikech', CC = 'spike';
function ident(org, user) {
  const d = `${TN}/org${org}.example.com/users/${user}@org${org}.example.com/msp`;
  const cert = fs.readFileSync(path.join(d, 'signcerts', fs.readdirSync(path.join(d, 'signcerts'))[0]));
  const key = crypto.createPrivateKey(fs.readFileSync(path.join(d, 'keystore', fs.readdirSync(path.join(d, 'keystore'))[0])));
  return { identity: { mspId: `Org${org}MSP`, credentials: cert }, signer: signers.newPrivateKeySigner(key), hash: hash.sha256 };
}
function client() { // every org connects to peer0.org1's gateway
  const tls = fs.readFileSync(`${TN}/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt`);
  return new grpc.Client('localhost:7051', grpc.credentials.createSsl(tls), { 'grpc.ssl_target_name_override': 'peer0.org1.example.com' });
}
function gw(org, user, c) { return connect({ client: c, ...ident(org, user), evaluateOptions: () => ({ deadline: Date.now() + 10000 }), endorseOptions: () => ({ deadline: Date.now() + 20000 }), submitOptions: () => ({ deadline: Date.now() + 10000 }), commitStatusOptions: () => ({ deadline: Date.now() + 60000 }) }); }
const td = new TextDecoder();
const out = [];
function rec(id, name, result, detail) { out.push({ id, name, result, detail }); console.log(`${result.padEnd(5)} ${id} ${name} :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`); }
function errText(e) { return [e.message, ...(e.details || []).map(d => `${d.mspId}@${d.address}: ${d.message}`)].join(' | '); }
async function submit(g, fn, args, endorsingOrganizations) {
  const net = g.getNetwork(CH); const ct = net.getContract(CC);
  const prop = ct.newProposal(fn, { arguments: args, ...(endorsingOrganizations ? { endorsingOrganizations } : {}) });
  const tx = await prop.endorse(); const sub = await tx.submit(); const st = await sub.getStatus();
  return { txId: tx.getTransactionId(), result: td.decode(tx.getResult()), status: st, bytes: tx.getBytes() };
}
function parseBlock(block) { // full block -> [{txIndex, txId, type, code, writes:[{ns,key,isDelete}]}]
  const flags = block.getMetadata().getMetadataList_asU8()[common.BlockMetadataIndex.TRANSACTIONS_FILTER];
  return block.getData().getDataList_asU8().map((env, i) => {
    const e = common.Envelope.deserializeBinary(env); const pl = common.Payload.deserializeBinary(e.getPayload_asU8());
    const ch = common.ChannelHeader.deserializeBinary(pl.getHeader().getChannelHeader_asU8());
    const r = { txIndex: i, txId: ch.getTxId(), type: ch.getType(), code: flags[i], writes: [] };
    if (ch.getType() !== common.HeaderType.ENDORSER_TRANSACTION) return r;
    const t = peer.Transaction.deserializeBinary(pl.getData_asU8());
    for (const a of t.getActionsList()) {
      const cap = peer.ChaincodeActionPayload.deserializeBinary(a.getPayload_asU8());
      const prp = peer.ProposalResponsePayload.deserializeBinary(cap.getAction().getProposalResponsePayload_asU8());
      const ca = peer.ChaincodeAction.deserializeBinary(prp.getExtension_asU8());
      const rws = ledger.rwset.TxReadWriteSet.deserializeBinary(ca.getResults_asU8());
      for (const ns of rws.getNsRwsetList()) {
        const kv = ledger.rwset.kvrwset.KVRWSet.deserializeBinary(ns.getRwset_asU8());
        for (const w of kv.getWritesList()) r.writes.push({ ns: ns.getNamespace(), key: w.getKey(), isDelete: w.getIsDelete(), value: w.getIsDelete() ? null : td.decode(w.getValue_asU8()) });
      }
    }
    return r;
  });
}
module.exports = { gw, client, submit, parseBlock, rec, out, errText, td, CH, CC, common, peer };
