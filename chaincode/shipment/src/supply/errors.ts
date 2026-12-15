/**
 * Errors that stop a GP2 transaction before commit (Chaincode Design V1.2 §2.3 and §7). Nothing reaches the ledger:
 * the gateway sees the message, which starts with the code, so the API maps it without parsing free text.
 * Business-rule violations are not errors: they are recorded rejections (see operation.ts).
 */
export type ErrorCode =
  | 'INVALID_INPUT' | 'UNAUTHORIZED_IDENTITY' | 'OPERATION_CONFLICT' | 'ACCESS_DENIED' | 'OPERATION_VOIDED'
  | 'NOT_FOUND_OR_OUT_OF_SCOPE' | 'INVARIANT_VIOLATION';

export class WqError extends Error {
  constructor(public readonly code: ErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'WqError';
  }
}
