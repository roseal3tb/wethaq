import { describe, expect, it } from 'vitest';
import { protectText, textCommitmentHash } from '../src/gp2/textCommitment.js';
import { createHash } from 'node:crypto';

describe('KB-9 private text commitments', () => {
  it('uses a distinct secret for each commitment, including equal text', () => {
    const text = 'An ordinary predictable reason';
    const a = protectText(text)!;
    const b = protectText(text)!;
    expect(a.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.hash).not.toBe(b.hash);
    expect(a.hash).not.toBe(textCommitmentHash(text));
    expect(textCommitmentHash(text, a.nonce)).toBe(a.hash);
    expect(textCommitmentHash(text + ' edited', a.nonce)).not.toBe(a.hash);
    expect(textCommitmentHash(text, b.nonce)).not.toBe(a.hash);
  });
  it('verifies legacy hashes with no nonce and omits absent text', () => {
    const text = 'Historical reason';
    expect(textCommitmentHash(text, null)).toBe(createHash('sha256').update(text).digest('hex'));
    expect(protectText(undefined)).toBeUndefined();
  });
});
