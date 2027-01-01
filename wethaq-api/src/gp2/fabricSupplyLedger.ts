/**
 * The supply ledger on Hyperledger Fabric (LEDGER_MODE=fabric): contract WethaqSupply of chaincode 'wethaq'.
 * Every role identity of this process's organizations connects through peer0.org1's gateway (Org3 and Org4 have no
 * peers, Phase 00A S1-S4). One attempt = newProposal -> getTransactionId (recorded by the caller before anything is
 * sent) -> endorse -> submit -> getStatus. lookup() asks the peer's block store (qscc) about a txId, and blocks()
 * delivers full blocks with each transaction's validation code and its 'wethaq' write set, for the Projector.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createPrivateKey } from 'node:crypto';
import * as grpc from '@grpc/grpc-js';
import { connect, EndorseError as GatewayEndorseError, GatewayError, hash, signers, type Commit, type Gateway, type Network } from '@hyperledger/fabric-gateway';
import { common, ledger as fabricLedgerProtos, peer } from '@hyperledger/fabric-protos';
import { logger } from '../logger.js';
import { EndorseError, LedgerUnavailable, chaincodeErrorCode, endorsementErrorCode, type BlockHandler, type BlockTx, type PreparedAttempt, type RoleIdentity, type SupplyLedger, type TxLookup } from './ledger.js';

export interface FabricSupplyConfig {
  testNetworkPath: string;
  identityDir: string;
  /** The role identities this process may sign with (only its own organizations' ones). */
  identities: Map<string, RoleIdentity>;
  channel: string;
  chaincode: string;
  /** peer0.org1, the gateway peer for every organization. */
  endpoint: string;
  timeouts?: { evaluate?: number; endorse?: number; submit?: number };
}

const decoder = new TextDecoder();
// Opt-in diagnostics (WETHAQ_PROJECTOR_DEBUG=1): trace block-event stream open/delivery/error.
const DBGF = process.env.WETHAQ_PROJECTOR_DEBUG === '1';
const TX_CODE = Object.fromEntries(Object.entries(peer.TxValidationCode).map(([name, code]) => [code, name])) as Record<number, string>;
const unavailable = (err: unknown) => err instanceof GatewayError && [grpc.status.UNAVAILABLE, grpc.status.DEADLINE_EXCEEDED].includes(err.code);
const detailText = (err: unknown) => err instanceof GatewayError ? [err.message, ...err.details.map(d => `${d.mspId}@${d.address}: ${d.message}`)].join(' | ') : String((err as Error)?.message ?? err);

/** Full block -> transactions with validation code and the chaincode's writes (PUT and DELETE). */
export function parseBlock(block: common.Block, namespace: string): { block: number; txs: BlockTx[] } {
  const number = Number(block.getHeader()!.getNumber());
  const flags = block.getMetadata()!.getMetadataList_asU8()[common.BlockMetadataIndex.TRANSACTIONS_FILTER];
  const txs = block.getData()!.getDataList_asU8().map((bytes, txIndex): BlockTx => {
    const env = common.Envelope.deserializeBinary(bytes);
    const payload = common.Payload.deserializeBinary(env.getPayload_asU8());
    const ch = common.ChannelHeader.deserializeBinary(payload.getHeader()!.getChannelHeader_asU8());
    const tx: BlockTx = { txIndex, txId: ch.getTxId(), code: TX_CODE[flags[txIndex]] ?? String(flags[txIndex]), writes: [] };
    if (ch.getType() !== common.HeaderType.ENDORSER_TRANSACTION) return tx;
    for (const action of peer.Transaction.deserializeBinary(payload.getData_asU8()).getActionsList()) {
      const cap = peer.ChaincodeActionPayload.deserializeBinary(action.getPayload_asU8());
      const prp = peer.ProposalResponsePayload.deserializeBinary(cap.getAction()!.getProposalResponsePayload_asU8());
      const ca = peer.ChaincodeAction.deserializeBinary(prp.getExtension_asU8());
      const rws = fabricLedgerProtos.rwset.TxReadWriteSet.deserializeBinary(ca.getResults_asU8());
      const seenNs: string[] = [];
      for (const ns of rws.getNsRwsetList()) {
        seenNs.push(ns.getNamespace());
        if (ns.getNamespace() !== namespace) continue;
        const kv = fabricLedgerProtos.rwset.kvrwset.KVRWSet.deserializeBinary(ns.getRwset_asU8());
        for (const w of kv.getWritesList()) tx.writes.push({ key: w.getKey(), value: w.getIsDelete() ? null : decoder.decode(w.getValue_asU8()) });
      }
      if (DBGF && seenNs.length) logger.info('gp2_fabric_parse_dbg', { block: number, txIndex, want: namespace, namespaces: seenNs, matchedWrites: tx.writes.length });
    }
    return tx;
  });
  return { block: number, txs };
}

async function loadIdentity(dir: string) {
  const msp = path.join(dir, 'msp');
  try {
    const cert = await readFile(path.join(msp, 'signcerts', (await readdir(path.join(msp, 'signcerts')))[0]));
    const key = await readFile(path.join(msp, 'keystore', (await readdir(path.join(msp, 'keystore')))[0]));
    return { cert, key };
  } catch { throw new Error(`No role identity in ${msp}. Run ./fabric/enroll-identities.sh.`); }
}

export async function fabricSupplyLedger(cfg: FabricSupplyConfig): Promise<SupplyLedger> {
  const t = { evaluate: 5_000, endorse: 15_000, submit: 5_000, ...cfg.timeouts };
  const tls = await readFile(path.join(cfg.testNetworkPath, 'organizations', 'peerOrganizations', 'org1.example.com', 'peers', 'peer0.org1.example.com', 'tls', 'ca.crt'));
  const client = new grpc.Client(cfg.endpoint, grpc.credentials.createSsl(tls), { 'grpc.ssl_target_name_override': 'peer0.org1.example.com' });
  const gateways = new Map<string, Gateway>();
  // Load every identity at start, so a missing certificate stops the API instead of failing the first operation.
  for (const id of cfg.identities.values()) {
    const { cert, key } = await loadIdentity(path.join(cfg.identityDir, `org${id.org}`, id.name));
    gateways.set(id.name, connect({
      client, identity: { mspId: id.msp, credentials: cert }, signer: signers.newPrivateKeySigner(createPrivateKey(key)), hash: hash.sha256,
      evaluateOptions: () => ({ deadline: Date.now() + t.evaluate }), endorseOptions: () => ({ deadline: Date.now() + t.endorse }),
      submitOptions: () => ({ deadline: Date.now() + t.submit }), commitStatusOptions: () => ({ deadline: Date.now() + 60_000 })
    }));
  }
  if (!gateways.size) throw new Error('No role identities for this process');
  const network = (name: string): Network => {
    const g = gateways.get(name);
    if (!g) throw new EndorseError('UNAUTHORIZED_IDENTITY', `UNAUTHORIZED_IDENTITY: ${name} is not held by this process`);
    return g.getNetwork(cfg.channel);
  };
  const contract = (name: string) => network(name).getContract(cfg.chaincode, 'WethaqSupply');
  // Channel reads (qscc, block events) use any identity this process holds; every member may read the channel.
  const reader = network([...gateways.keys()][0]);
  const chaincodeError = (err: unknown, endorsing = false): never => {
    if (unavailable(err)) throw new LedgerUnavailable(`Fabric is not reachable: ${detailText(err)}`);
    const text = detailText(err);
    const code = endorsing ? endorsementErrorCode(text) : chaincodeErrorCode(text);
    if (code === 'LEDGER_UNAVAILABLE') throw new LedgerUnavailable(`Fabric is not reachable: ${text}`);
    throw new EndorseError(code, text);
  };

  return {
    kind: 'fabric',
    async prepare(identity, fn, args): Promise<PreparedAttempt> {
      const proposal = contract(identity).newProposal(fn, { arguments: args });
      let commit: Commit | undefined; let endorsed: Awaited<ReturnType<typeof proposal.endorse>> | undefined;
      return {
        txId: proposal.getTransactionId(),
        async endorse() {
          try { endorsed = await proposal.endorse(); } catch (err) {
            if (err instanceof GatewayEndorseError || (err instanceof GatewayError && !unavailable(err))) return chaincodeError(err, true);
            if (unavailable(err)) throw new LedgerUnavailable(`Fabric is not reachable: ${detailText(err)}`);
            throw err;
          }
          return decoder.decode(endorsed.getResult());
        },
        async submit() {
          if (!endorsed) throw new Error('submit before endorse');
          commit = await endorsed.submit();
        },
        async status(timeoutMs) {
          if (!commit) throw new Error('status before submit');
          try {
            const s = await commit.getStatus({ deadline: Date.now() + timeoutMs });
            return { code: TX_CODE[s.code] ?? String(s.code), block: Number(s.blockNumber) };
          } catch (err) {
            if (err instanceof GatewayError && err.code === grpc.status.DEADLINE_EXCEEDED) return null;
            logger.warn('gp2_fabric_status_failed', { error: detailText(err) });
            return null;                                       // unknown for now: the Resumer asks the ledger by txId
          }
        }
      };
    },
    async evaluate(identity, fn, args) {
      try { return decoder.decode(await contract(identity).evaluateTransaction(fn, ...args)); } catch (err) { return chaincodeError(err); }
    },
    async lookup(txId): Promise<TxLookup> {
      const qscc = reader.getContract('qscc');
      try {
        const tx = peer.ProcessedTransaction.deserializeBinary(await qscc.evaluateTransaction('GetTransactionByID', cfg.channel, txId));
        const block = common.Block.deserializeBinary(await qscc.evaluateTransaction('GetBlockByTxID', cfg.channel, txId));
        // The block store keeps the first transaction with a txId (a later duplicate is DUPLICATE_TXID, Phase 00A F-5).
        const parsed = parseBlock(block, cfg.chaincode);
        const index = parsed.txs.find(x => x.txId === txId)?.txIndex;
        return { found: true, code: TX_CODE[tx.getValidationcode()] ?? String(tx.getValidationcode()), block: parsed.block, txIndex: index };
      } catch (err) {
        if (unavailable(err)) throw new LedgerUnavailable(`Fabric is not reachable: ${detailText(err)}`);
        if (/not found|no such transaction|Failed to get transaction/i.test(detailText(err))) return { found: false };
        throw err;
      }
    },
    blocks(fromBlock, onBlock: BlockHandler, onError) {
      let stopped = false; let iterable: { close(): void } | undefined;
      void (async () => {
        try {
          if (DBGF) logger.info('gp2_fabric_blocks_dbg', { phase: 'open', fromBlock });
          const events = await reader.getBlockEvents({ startBlock: BigInt(fromBlock) });
          iterable = events;
          if (DBGF) logger.info('gp2_fabric_blocks_dbg', { phase: 'opened', fromBlock });
          if (stopped) { events.close(); return; }
          for await (const block of events) {
            if (stopped) break;
            const { block: n, txs } = parseBlock(block, cfg.chaincode);
            if (DBGF) logger.info('gp2_fabric_blocks_dbg', { phase: 'delivered', block: n, txs: txs.length, namespace: cfg.chaincode, writes: txs.map(t => t.writes.length), keys: txs.flatMap(t => t.writes.map(w => w.key.split('\u0000').join('|'))).slice(0, 10) });
            await onBlock(n, txs);
          }
          if (DBGF) logger.info('gp2_fabric_blocks_dbg', { phase: 'iterator_ended', fromBlock });
        } catch (err) { if (DBGF) logger.error('gp2_fabric_blocks_dbg', { phase: 'error', error: detailText(err) }); if (!stopped) onError?.(err as Error); }
      })();
      return () => { stopped = true; iterable?.close(); };
    },
    async lastBlock() {
      try {
        const info = common.BlockchainInfo.deserializeBinary(await reader.getContract('qscc').evaluateTransaction('GetChainInfo', cfg.channel));
        return Number(info.getHeight()) - 1;
      } catch (err) {
        if (unavailable(err)) throw new LedgerUnavailable(`Fabric is not reachable: ${detailText(err)}`);
        throw err;
      }
    },
    async close() { for (const g of gateways.values()) g.close(); client.close(); }
  };
}
