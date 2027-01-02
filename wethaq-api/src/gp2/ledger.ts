/**
 * The GP2 ledger contract the API uses (P0-15..P0-17), with two implementations: fabricSupplyLedger.ts (Fabric
 * Gateway, the real network) and localSupplyLedger.ts (LEDGER_MODE=local development, never Fabric evidence).
 * One attempt = one Fabric transaction: prepare (the txId is known before anything is sent), endorse, submit,
 * then wait for the commit status. lookup() asks the ledger about a txId after a restart; blocks() gives the
 * projector every block in order with its transactions' validation codes and WethaqSupply write sets.
 */
import { readFileSync } from 'node:fs';

export interface CommitStatus { code: string; block: number }

export interface PreparedAttempt {
  readonly txId: string;
  /** Runs the chaincode on the endorsing peers. Throws EndorseError when the chaincode throws. */
  endorse(): Promise<string>;
  /** Sends the endorsed transaction to the orderer. */
  submit(): Promise<void>;
  /** The commit status, or null if it is not known within timeoutMs. */
  status(timeoutMs: number): Promise<CommitStatus | null>;
}

export interface TxLookup { found: boolean; code?: string; block?: number; txIndex?: number }

export interface Write { key: string; value: string | null }

/**
 * PostgreSQL text and JSONB cannot hold U+0000, which separates the parts of a Fabric composite key. Keys are stored
 * in PostgreSQL with U+2400 (the visible NUL symbol) in its place, which no chaincode identifier can contain.
 */
export const pgKey = (key: string) => key.split('\u0000').join('\u2400');
export const fabricKey = (key: string) => key.split('\u2400').join('\u0000');
export interface BlockTx { txIndex: number; txId: string; code: string; writes: Write[] }
export type BlockHandler = (block: number, txs: BlockTx[]) => Promise<void>;

export interface SupplyLedger {
  readonly kind: 'local' | 'fabric';
  prepare(identity: string, fn: string, args: string[]): Promise<PreparedAttempt>;
  evaluate(identity: string, fn: string, args: string[]): Promise<string>;
  lookup(txId: string): Promise<TxLookup>;
  /** Delivers every block from fromBlock on, in order, then follows new ones. Returns a stop function. */
  blocks(fromBlock: number, onBlock: BlockHandler, onError?: (err: Error) => void): () => void;
  /** The number of the last block on the ledger, or -1 when it has none. */
  lastBlock(): Promise<number>;
  close(): Promise<void>;
}

/** The chaincode threw (nothing reached the orderer): INVALID_INPUT, UNAUTHORIZED_IDENTITY, OPERATION_CONFLICT ... */
export class EndorseError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'EndorseError'; }
}
/** Fabric could not be reached for this step. */
export class LedgerUnavailable extends Error { constructor(message: string) { super(message); this.name = 'LedgerUnavailable'; } }

const CODES = ['INVALID_INPUT', 'UNAUTHORIZED_IDENTITY', 'OPERATION_CONFLICT', 'ACCESS_DENIED', 'OPERATION_VOIDED', 'NOT_FOUND_OR_OUT_OF_SCOPE', 'INVARIANT_VIOLATION'];
/** The WqError code at the start of a chaincode message (WethaqSupply errors.ts), or INTERNAL. */
export function chaincodeErrorCode(message: string): string {
  return CODES.find(c => message.includes(`${c}:`) || message.endsWith(c) || message.includes(`${c} `) || message.includes(`${c},`)) ?? 'INTERNAL';
}

/** Only an explicit peer response mismatch is safe to classify as a pre-submit concurrency conflict.
 * Keep recognized deterministic chaincode errors authoritative; a generic gateway failure is not proof of a mismatch.
 */
export function endorsementErrorCode(message: string): string {
  const rule = chaincodeErrorCode(message);
  if (rule !== 'INTERNAL') return rule;
  if (/ProposalResponsePayloads do not match/i.test(message)) return 'ENDORSEMENT_MISMATCH';
  // Once the other peers notice that an endorsing peer is gone, the gateway cannot even choose endorsers. Nothing was endorsed or sent.
  if (/no combination of peers can be derived|no peer combination can satisfy the endorsement policy/i.test(message)) return 'LEDGER_UNAVAILABLE';
  // Gateway may wrap an unreachable endorsing peer as ABORTED. Require an explicit transport failure, not just an unsatisfied endorsement policy.
  if (/connection refused|connection reset by peer|failed to connect to (?:all addresses|[a-z0-9.:_-]+)|no connection established|transport is closing|context deadline exceeded|rpc error: code = (?:Unavailable|DeadlineExceeded)\b/i.test(message)) return 'LEDGER_UNAVAILABLE';
  return rule;
}

/** One role identity from fabric/role-identities.conf. */
export interface RoleIdentity { org: 1 | 2 | 3 | 4; name: string; msp: string; role: string; scopeAttr: string | null; scopeValue: string | null }

/** Reads fabric/role-identities.conf, the one list of GP2 role identities (P0-05). */
export function readRoleIdentities(file: string): Map<string, RoleIdentity> {
  const out = new Map<string, RoleIdentity>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const [org, name, role, scopeAttr, scopeValue] = t.split(/\s+/);
    const n = Number(org) as RoleIdentity['org'];
    out.set(name, { org: n, name, msp: `Org${n}MSP`, role, scopeAttr: scopeAttr === '-' ? null : scopeAttr, scopeValue: scopeValue === '-' ? null : scopeValue });
  }
  return out;
}
