-- A private 256-bit random nonce for new GP2 content commitments.
-- NULL means a legacy SHA-256(text) row; historical ledger values are never changed.
ALTER TABLE gp2_content ADD COLUMN commitment_nonce TEXT CHECK (commitment_nonce IS NULL OR commitment_nonce ~ '^[0-9a-f]{64}$');
