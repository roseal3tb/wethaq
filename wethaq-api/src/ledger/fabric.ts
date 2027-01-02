import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { connect as connectTls } from 'node:tls';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import * as grpc from '@grpc/grpc-js';
import {
  connect, EndorseError, GatewayError, hash, signers, SubmitError, CommitStatusError,
  type ChaincodeEvent, type CloseableAsyncIterable, type Contract, type Gateway, type Network
} from '@hyperledger/fabric-gateway';
import { common, peer } from '@hyperledger/fabric-protos';
import { NO_QUANTITY, type LedgerRecord, type LedgerShipment } from '../../../chaincode/shipment/src/rules.js';
import { logger } from '../logger.js';
import type { LedgerRequest, LedgerRequestRecord, RequestOperation } from '../../../chaincode/shipment/src/requestRules.js';
import { LedgerError, type Ledger, type LedgerCommitEvent, type LedgerHealth, type LedgerOperation, type LedgerOutcome, type OrgMsp, type PreparedTransaction, type RequestOutcome, type TransactionStatus, type VerifyOutcome } from './types.js';

export interface FabricConfig {
  /** Path to fabric-samples/test-network (holds the peers' TLS CA certificates). */
  testNetworkPath: string;
  /** Folder with the application identities enrolled from the Fabric CAs (fabric/identities). */
  identityDir: string;
  /** Name of the enrolled application identity (fabric/enroll-identities.sh registers it). */
  appUser: string;
  channel: string;
  chaincode: string;
  /** Peer endpoints on the host; the test network publishes Org1 on 7051 and Org2 on 9051. */
  org1Endpoint: string;
  org2Endpoint: string;
  /** The ordering service, checked by health() only: writes reach it through the peer's gateway. */
  ordererEndpoint: string;
  /** Time limits in milliseconds. */
  timeouts?: { evaluate?: number; endorse?: number; submit?: number; commitStatus?: number };
}

const ORGS = {
  Org1MSP: { domain: 'org1.example.com', endpoint: 'org1Endpoint', dir: 'org1' },
  Org2MSP: { domain: 'org2.example.com', endpoint: 'org2Endpoint', dir: 'org2' }
} as const;

const FUNCTION: Record<LedgerOperation, string> = { dispatch: 'Dispatch', transit: 'MarkInTransit', receive: 'Receive', receivePartial: 'ReceivePartial', cancel: 'Cancel', return: 'Return' };
/** Chaincode functions of the supply-request operations (version 3) and the arguments each takes. */
const REQUEST_FUNCTION: Record<RequestOperation, string> = { submit: 'SubmitSupplyRequest', approve: 'ApproveSupplyRequest', reject: 'RejectSupplyRequest', needPurchase: 'RaisePurchaseNeed', fulfil: 'FulfilSupplyRequest' };
const decoder = new TextDecoder();
const TX_CODE = Object.fromEntries(Object.entries(peer.TxValidationCode).map(([name, code]) => [code, name])) as Record<number, string>;

interface OrgConnection { gateway: Gateway; client: grpc.Client; network: Network; contract: Contract; identity: { msp: OrgMsp; subject: string; validTo: Date } }

/**
 * Loads an organization's application identity. The API signs with an identity enrolled from the
 * organization's Fabric CA for the application (never an admin identity). The identity is per
 * organization, not per dashboard user: the ledger shows which organization submitted a transaction,
 * and the API's PostgreSQL audit log shows which signed-in user asked for it.
 */
async function loadIdentity(cfg: FabricConfig, msp: OrgMsp) {
  const mspDir = path.join(cfg.identityDir, ORGS[msp].dir, cfg.appUser, 'msp');
  let certPem: Buffer; let keyPem: Buffer;
  try {
    const certFile = (await readdir(path.join(mspDir, 'signcerts')))[0];
    const keyFile = (await readdir(path.join(mspDir, 'keystore')))[0];
    certPem = await readFile(path.join(mspDir, 'signcerts', certFile));
    keyPem = await readFile(path.join(mspDir, 'keystore', keyFile));
  } catch {
    throw new Error(`No ${msp} application identity in ${mspDir}. Run ./fabric/enroll-identities.sh (up.sh does this).`);
  }
  const cert = new X509Certificate(certPem);
  const validTo = new Date(cert.validTo);
  if (validTo.getTime() <= Date.now()) throw new Error(`The ${msp} application certificate expired on ${validTo.toISOString()}. Re-enroll it with ./fabric/enroll-identities.sh after deleting ${path.dirname(mspDir)}.`);
  return { credentials: certPem, privateKey: createPrivateKey(keyPem), subject: cert.subject.replace(/\n/g, ', '), validTo };
}

async function connectOrg(cfg: FabricConfig, msp: OrgMsp): Promise<OrgConnection> {
  const { domain, endpoint } = ORGS[msp];
  // Unset values keep the defaults (a spread would copy undefined over them).
  const t = { evaluate: 5_000, endorse: 15_000, submit: 5_000, commitStatus: 60_000, ...Object.fromEntries(Object.entries(cfg.timeouts ?? {}).filter(([, v]) => Number.isFinite(v) && (v as number) > 0)) };
  const tlsCert = await readFile(path.join(cfg.testNetworkPath, 'organizations', 'peerOrganizations', domain, 'peers', `peer0.${domain}`, 'tls', 'ca.crt'));
  const id = await loadIdentity(cfg, msp);
  // TLS: the peer's certificate is verified against the organization's TLS CA.
  const client = new grpc.Client(cfg[endpoint], grpc.credentials.createSsl(tlsCert), { 'grpc.ssl_target_name_override': `peer0.${domain}` });
  const gateway = connect({
    client,
    identity: { mspId: msp, credentials: id.credentials },
    signer: signers.newPrivateKeySigner(id.privateKey),
    hash: hash.sha256,
    evaluateOptions: () => ({ deadline: Date.now() + t.evaluate }),
    endorseOptions: () => ({ deadline: Date.now() + t.endorse }),
    submitOptions: () => ({ deadline: Date.now() + t.submit }),
    commitStatusOptions: () => ({ deadline: Date.now() + t.commitStatus })
  });
  const network = gateway.getNetwork(cfg.channel);
  return { gateway, client, network, contract: network.getContract(cfg.chaincode), identity: { msp, subject: id.subject, validTo: id.validTo } };
}

const endorseDetail = (err: unknown) => err instanceof EndorseError ? err.details.map(d => d.message).join('; ') || err.message : (err as Error).message;

/** Waits before asking again, when one peer has the previous block and the other does not have it yet. */
const LEVEL_WAITS_MS = [100, 200, 400, 800];

/**
 * Endorses a proposal. Right after a commit one peer can be a block behind, and the two answers then differ
 * ("ProposalResponsePayloads do not match"). Nothing has reached the orderer at that point, so the same proposal, with
 * the same transaction id, is sent to the peers again. Every other refusal, and a difference that stays, is thrown.
 *
 * The log tells the two apart. fabric_endorsement_level (warn): the peers agreed after a retry, which is normal lag.
 * fabric_endorsement_divergence (error): they still differed after the last try. Nothing was submitted, and somebody
 * must look at the peers; inARow counts such operations since the last one the peers agreed on.
 */
export async function endorseOnceLevel<T>(proposal: { endorse(): Promise<T> }, waits: number[] = LEVEL_WAITS_MS, op: { txId?: string; fn?: string } = {}): Promise<T> {
  const started = Date.now();
  for (let mismatches = 0; ; mismatches++) {
    try {
      const endorsed = await proposal.endorse();
      if (mismatches) logger.warn('fabric_endorsement_level', { ...op, tries: mismatches + 1, mismatches, ms: Date.now() - started });
      divergedInARow = 0;
      return endorsed;
    } catch (err) {
      if (!/ProposalResponsePayloads do not match/i.test(endorseDetail(err))) throw err;
      if (mismatches >= waits.length) {
        logger.error('fabric_endorsement_divergence', { ...op, tries: mismatches + 1, mismatches: mismatches + 1, ms: Date.now() - started, reason: 'ProposalResponsePayloads do not match', submitted: false, inARow: ++divergedInARow });
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, waits[mismatches]));
    }
  }
}
let divergedInARow = 0;

/** How long health() waits for the orderer to answer. */
const ORDERER_CHECK_MS = 3_000;

/**
 * Opens a new TLS connection to the ordering service and closes it again. It writes nothing. A new connection each time,
 * because an old one can look open after the orderer has stopped. It shows that the orderer answers, not that it can order.
 */
export async function checkOrderer(endpoint: string, tlsCaPath: string, waitMs = ORDERER_CHECK_MS): Promise<void> {
  const ca = await readFile(tlsCaPath);
  const at = endpoint.lastIndexOf(':');
  await new Promise<void>((resolve, reject) => {
    // Plain TLS rather than a gRPC client: closing it always closes the socket, also when the orderer hangs.
    const socket = connectTls({ host: endpoint.slice(0, at), port: Number(endpoint.slice(at + 1)), ca, servername: 'orderer.example.com', ALPNProtocols: ['h2'] });
    const done = (err?: Error) => { clearTimeout(timer); socket.destroy(); if (err) reject(err); else resolve(); };
    const timer = setTimeout(() => done(new Error(`no answer within ${waitMs} ms`)), waitMs);
    socket.once('secureConnect', () => done());
    socket.on('error', done);
  });
}

/** Asks peer0.org2 over the route that writes use: through the gateway of peer0.org1. It reads a key that does not exist. */
export async function gatewayRouteCheck(gateway: Pick<Contract, 'evaluate'>): Promise<void> {
  await gateway.evaluate('GetHistory', { arguments: ['SHP-HEALTH-CHECK'], endorsingOrganizations: ['Org2MSP'] });
}

/** One line per part of the network that every write needs (both endorsing peers, the route between them, the orderer). */
export function healthDetail(checks: { name: string; error?: string }[], ready: string): { ok: boolean; detail: string } {
  const down = checks.filter(c => c.error !== undefined);
  return down.length ? { ok: false, detail: `Writes cannot complete. Not available: ${down.map(c => `${c.name} (${c.error})`).join('; ')}` } : { ok: true, detail: ready };
}

/** How long every check must keep passing after an outage before the ledger is called ready again. */
export const SETTLE_MS = 10_000;

/**
 * Readiness after an outage (KB-13). When peer0.org2 restarts, peer0.org1 first works with what it remembers about it, so
 * the checks pass about one second later. Then the new membership record of peer0.org2 arrives, and until that record lists
 * the chaincode the gateway finds no endorsers and refuses writes again. One good answer is therefore not enough: after a
 * failed check, the checks must pass for SETTLE_MS without a failure in between. Without an earlier failure nothing waits.
 */
export function settleAfterOutage(settleMs = SETTLE_MS, now: () => number = Date.now) {
  let down = false;
  let passingSince: number | undefined;
  return (health: { ok: boolean; detail: string }): { ok: boolean; detail: string } => {
    if (!health.ok) { down = true; passingSince = undefined; return health; }
    if (!down) return health;
    passingSince ??= now();
    const left = settleMs - (now() - passingSince);
    if (left <= 0) { down = false; passingSince = undefined; return health; }
    return { ok: false, detail: `Recovering from an outage: every part answers, and must keep answering for ${Math.ceil(left / 1000)} more s` };
  };
}

const isUnavailable = (err: unknown) => err instanceof GatewayError && [grpc.status.UNAVAILABLE, grpc.status.DEADLINE_EXCEEDED].includes(err.code);

/**
 * Hyperledger Fabric ledger (LEDGER_MODE=fabric), through the Fabric Gateway SDK.
 * Each operation is signed by the identity of the organization the signed-in user belongs to
 * (Dispatcher → Org1MSP, Receiver → Org2MSP); the chaincode reads the submitter's MSP from the
 * verified client identity, never from an argument. The endorsement policy requires a peer of both
 * organizations to endorse every transaction.
 */
export async function fabricLedger(cfg: FabricConfig): Promise<Ledger> {
  const orgs = { Org1MSP: await connectOrg(cfg, 'Org1MSP'), Org2MSP: await connectOrg(cfg, 'Org2MSP') };
  let closed = false;
  const streams = new Set<CloseableAsyncIterable<ChaincodeEvent>>();
  const qscc = orgs.Org1MSP.network.getContract('qscc');
  const settle = settleAfterOutage();

  /** Endorses, submits and waits for the commit; maps every failure to a LedgerError (Case C). */
  function prepare(msp: OrgMsp, fn: string, args: string[]): PreparedTransaction {
    const proposal = orgs[msp].contract.newProposal(fn, { arguments: args });
    const txId = proposal.getTransactionId();
    return {
      txId,
      async submit(): Promise<LedgerOutcome> {
        let transaction;
        try { transaction = await endorseOnceLevel(proposal, LEVEL_WAITS_MS, { txId, fn }); } catch (err) {
          if (isUnavailable(err)) throw new LedgerError('unavailable', `Fabric peers are not reachable (${(err as Error).message})`, txId);
          const detail = endorseDetail(err);
          throw new LedgerError('endorsement', `The transaction was not endorsed: ${detail}`, txId);
        }
        let commit;
        try { commit = await transaction.submit(); } catch (err) {
          throw new LedgerError('submit', `Submitting to the orderer failed; the outcome is unknown until reconciled (${(err as Error).message})`, txId);
        }
        let status;
        try { status = await commit.getStatus(); } catch (err) {
          if (err instanceof CommitStatusError || isUnavailable(err)) throw new LedgerError('commit_timeout', `No commit status received; the outcome is unknown until reconciled (${(err as Error).message})`, txId);
          throw new LedgerError('commit_timeout', (err as Error).message, txId);
        }
        if (!status.successful) {
          const code = TX_CODE[status.code] ?? String(status.code);
          throw new LedgerError('invalid', `Fabric marked the transaction invalid (${code}); nothing was written`, txId, code);
        }
        const result = JSON.parse(decoder.decode(commit.getResult())) as { passed: boolean; record: LedgerRecord; shipment?: LedgerShipment; failedRule?: LedgerOutcome['failedRule']; failure?: string; reason?: string };
        return { ...result, txId: status.transactionId, block: Number(status.blockNumber), timestamp: result.record.timestamp };
      }
    };
  }

  async function evaluate(fn: string, args: string[]) {
    try { return decoder.decode(await orgs.Org1MSP.contract.evaluateTransaction(fn, ...args)); } catch (err) {
      if (isUnavailable(err)) throw new LedgerError('unavailable', `Fabric peers are not reachable (${(err as Error).message})`);
      throw err;
    }
  }

  const isGp1Record = (r: unknown): r is LedgerRecord | LedgerRequestRecord =>
    !!r && typeof r === 'object' && ['record', 'requestRecord'].includes((r as { docType?: unknown }).docType as string);

  /**
   * Streams the chaincode events of committed blocks (through Org1's peer), so the API hears about
   * transactions from any client of the network. It resumes after the last delivered block if the
   * connection drops, and starts from options.fromBlock (a stored checkpoint) when given.
   */
  function listen(listener: (e: LedgerCommitEvent) => void | Promise<void>, fromBlock?: number) {
    let stopped = false;
    let next: bigint | undefined = fromBlock !== undefined ? BigInt(fromBlock) : undefined;
    let current: CloseableAsyncIterable<ChaincodeEvent> | undefined;
    void (async () => {
      while (!closed && !stopped) {
        try {
          current = await orgs.Org1MSP.network.getChaincodeEvents(cfg.chaincode, next === undefined ? undefined : { startBlock: next });
          streams.add(current);
          for await (const event of current) {
            if (stopped) break;
            let record: LedgerRecord | LedgerRequestRecord;
            try { record = JSON.parse(decoder.decode(event.payload)) as LedgerRecord | LedgerRequestRecord; } catch { continue; }
            // GP2 WethaqSupply events carry operation changes, not GP1 records; the GP2 projector applies those
            // from full blocks (DESIGN_BASELINE DBC-13..18). The GP1 projection only takes its own two record types.
            if (!isGp1Record(record)) { next = event.blockNumber; continue; }
            await listener({ name: event.eventName, txId: event.transactionId, block: Number(event.blockNumber), record });
            // Resume from the same block after a reconnect; the listener ignores events it already processed.
            next = event.blockNumber;
          }
        } catch (err) {
          if (closed || stopped) return;
          logger.warn('fabric.events.interrupted', { error: (err as Error).message, retryInMs: 3000 });
        } finally {
          if (current) { current.close(); streams.delete(current); }
        }
        if (!closed && !stopped) await new Promise(resolve => setTimeout(resolve, 3_000));
      }
    })();
    return () => { stopped = true; current?.close(); };
  }

  const ledger: Ledger = {
    kind: 'fabric',
    async prepareRegister({ shipmentId, partId, requestedQty }) { return prepare('Org1MSP', 'RegisterRequest', [shipmentId, partId, String(requestedQty)]); },
    async prepareSubmit({ operation, shipmentId, qty, org }) { return prepare(org, FUNCTION[operation], NO_QUANTITY.includes(operation) ? [shipmentId] : [shipmentId, String(qty)]); },
    registerRequest: async input => (await ledger.prepareRegister(input)).submit(),
    submit: async input => (await ledger.prepareSubmit(input)).submit(),
    async read(shipmentId) {
      const text = await evaluate('ReadShipment', [shipmentId]);
      return text ? JSON.parse(text) as LedgerShipment : null;
    },
    async history(shipmentId) { return JSON.parse(await evaluate('GetHistory', [shipmentId])) as LedgerRecord[]; },
    async readRecord(txId) {
      const text = await evaluate('ReadTransactionRecord', [txId]);
      return text ? JSON.parse(text) as LedgerRecord : null;
    },
    async transactionStatus(txId): Promise<TransactionStatus> {
      // The query system chaincode (qscc) answers from the peer's block store, including invalid transactions.
      try {
        const tx = peer.ProcessedTransaction.deserializeBinary(await qscc.evaluateTransaction('GetTransactionByID', cfg.channel, txId));
        const code = TX_CODE[tx.getValidationcode()] ?? String(tx.getValidationcode());
        const block = common.Block.deserializeBinary(await qscc.evaluateTransaction('GetBlockByTxID', cfg.channel, txId)).getHeader()?.getNumber();
        return { state: code === 'VALID' ? 'valid' : 'invalid', code, block: block === undefined ? undefined : Number(block) };
      } catch (err) {
        if (isUnavailable(err)) throw new LedgerError('unavailable', `Fabric peers are not reachable (${(err as Error).message})`);
        const detail = err instanceof GatewayError ? err.details.map(d => d.message).join(' ') + err.message : (err as Error).message;
        if (/not found|no such transaction|Failed to get transaction/i.test(detail)) return { state: 'not_found' };
        throw err;
      }
    },
    async verify(shipmentId, expected): Promise<VerifyOutcome> {
      return JSON.parse(await evaluate('VerifyShipment', [shipmentId, JSON.stringify(expected)])) as VerifyOutcome;
    },
    onCommit(listener, options = {}) { return listen(listener, options.fromBlock); },
    async height() {
      try {
        const info = common.BlockchainInfo.deserializeBinary(await qscc.evaluateTransaction('GetChainInfo', cfg.channel));
        return Number(info.getHeight());
      } catch (err) {
        if (isUnavailable(err)) throw new LedgerError('unavailable', `Fabric peers are not reachable (${(err as Error).message})`);
        throw err;
      }
    },
    async health(): Promise<LedgerHealth> {
      const identities = Object.values(orgs).map(o => ({
        msp: o.identity.msp, subject: o.identity.subject, expires: o.identity.validTo.toISOString(),
        daysLeft: Math.floor((o.identity.validTo.getTime() - Date.now()) / 86_400_000)
      }));
      // A write needs both endorsing peers and the orderer (endorsement policy), so all three are asked, each directly.
      // One peer alone can answer reads while no write can complete (KB-13).
      // Writes go through peer0.org1's gateway, which finds peer0.org2 again only some seconds after it restarts. So
      // peer0.org2 is also asked through that gateway: answering directly is not enough for a write to be endorsed.
      const peerCheck = (msp: OrgMsp) => orgs[msp].contract.evaluate('GetHistory', { arguments: ['SHP-HEALTH-CHECK'], endorsingOrganizations: [msp] });
      const ordererCa = path.join(cfg.testNetworkPath, 'organizations', 'ordererOrganizations', 'example.com', 'orderers', 'orderer.example.com', 'tls', 'ca.crt');
      const checks = await Promise.all(([
        ['peer0.org1', () => peerCheck('Org1MSP')], ['peer0.org2', () => peerCheck('Org2MSP')],
        ['peer0.org2 through the gateway of peer0.org1', () => gatewayRouteCheck(orgs.Org1MSP.contract)], ['orderer', () => checkOrderer(cfg.ordererEndpoint, ordererCa)]
      ] as [string, () => Promise<unknown>][]).map(([name, check]) => check().then(() => ({ name }), (err: unknown) => ({ name, error: String((err as Error).message).slice(0, 160) }))));
      const expiring = identities.filter(i => i.daysLeft < 30);
      const health = settle(healthDetail(checks, expiring.length ? `Certificates expiring soon: ${expiring.map(i => i.msp).join(', ')}` : `Connected to channel ${cfg.channel}, chaincode ${cfg.chaincode}; both endorsing peers and the orderer answer`));
      return { ok: health.ok && identities.every(i => i.daysLeft >= 0), detail: health.detail, identities };
    },
    async submitRequest({ operation, requestId, org, partId, qty, textHash, shipmentId }) {
      const args = operation === 'submit' ? [requestId, partId ?? '', String(qty), textHash ?? '']
        : operation === 'approve' ? [requestId, String(qty)]
        : operation === 'reject' ? [requestId, textHash ?? '']
        : operation === 'fulfil' ? [requestId, shipmentId ?? '']
        : [requestId];
      const transaction = prepare(org, REQUEST_FUNCTION[operation], args);
      // prepare() parses the chaincode's answer generically; for these functions it carries "request" instead of "shipment".
      return await transaction.submit() as unknown as RequestOutcome;
    },
    async readRequest(requestId) {
      const text = await evaluate('ReadSupplyRequest', [requestId]);
      return text ? JSON.parse(text) as LedgerRequest : null;
    },
    async requestHistory(requestId) { return JSON.parse(await evaluate('GetSupplyRequestHistory', [requestId])) as LedgerRequestRecord[]; },
    async close() {
      closed = true;
      for (const s of streams) s.close();
      for (const o of Object.values(orgs)) { o.gateway.close(); o.client.close(); }
    }
  };
  return ledger;
}
