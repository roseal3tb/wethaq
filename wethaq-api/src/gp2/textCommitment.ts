import { randomBytes, createHash } from 'node:crypto';

/** Version 1: commitment to text with a private 256-bit nonce, stored only in PostgreSQL.
 * Fixed-length secret suffix and domain separation; not a public salt, not encryption, and not HMAC.
 * Legacy rows with a NULL nonce still use SHA-256(text). Never send the nonce to Fabric or expose it in a DTO.
 */
export type TextCommitment = { hash: string; nonce: string };
export function textCommitmentHash(text: string, nonce?: string | null): string {
  return createHash('sha256').update(nonce == null ? text : `wethaq:text:v1:${text}:${nonce}`, 'utf8').digest('hex');
}
export function protectText(text: string | undefined): TextCommitment | undefined {
  if (text === undefined) return undefined;
  const nonce = randomBytes(32).toString('hex');
  return { hash: textCommitmentHash(text, nonce), nonce };
}
