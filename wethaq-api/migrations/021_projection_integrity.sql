-- WA-19: a valid ledger transaction may name an account, or a request reason code, that this database does not have,
-- for example after PostgreSQL is restored from a copy older than that account. supply_requests has foreign keys to
-- both, so the projector could never apply that block and every later block waited behind it. The projector now asks
-- these two functions for a placeholder first. A placeholder says only "the ledger names this id and this server does
-- not know it": the account is inactive, has no portal, no role and no password that can match, so nobody can sign in
-- with it. A part or a location is not covered: they are reference data, and an unknown one still stops the projector,
-- which GET /api/health/ready then reports. The functions run with their owner's rights, so wq_projector itself still
-- cannot insert into users or reason_codes (011).
CREATE FUNCTION wq_unknown_account(p_user_id TEXT) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_user_id IS NULL OR EXISTS (SELECT 1 FROM users WHERE user_id = p_user_id) THEN RETURN FALSE; END IF;
  INSERT INTO roles (role_id, name) VALUES ('ROLE-GP2', 'GP2 Portal') ON CONFLICT (role_id) DO NOTHING;
  INSERT INTO organizations (org_id, name) VALUES ('ORG-UNKNOWN', 'Unknown on this server') ON CONFLICT (org_id) DO NOTHING;
  INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active)
    VALUES (p_user_id, 'Unknown account ' || p_user_id, 'unknown-on-this-server:' || p_user_id, '!', 'ROLE-GP2', 'ORG-UNKNOWN', FALSE)
    ON CONFLICT (user_id) DO NOTHING;
  RETURN FOUND;
END
$$;

-- The ledger accepts any id as a reason code; the API keeps its own stricter format for new codes (POST reason-codes).
ALTER TABLE reason_codes DROP CONSTRAINT reason_codes_code_check;
ALTER TABLE reason_codes ADD CONSTRAINT reason_codes_code_check CHECK (code ~ '^[A-Za-z0-9_-]{1,64}$');
CREATE FUNCTION wq_unknown_reason_code(p_code TEXT) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_code IS NULL OR EXISTS (SELECT 1 FROM reason_codes WHERE code = p_code) THEN RETURN FALSE; END IF;
  INSERT INTO reason_codes (code, label_en, label_ar, active)
    VALUES (p_code, 'Unknown reason ' || p_code, 'سبب غير معروف ' || p_code, FALSE) ON CONFLICT (code) DO NOTHING;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION wq_unknown_account(TEXT), wq_unknown_reason_code(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wq_unknown_account(TEXT), wq_unknown_reason_code(TEXT) TO wq_projector;

-- WA-20: Verify now also finds a request row that the ledger does not explain. There is no hash to keep for it.
ALTER TABLE integrity_findings ALTER COLUMN onchain_hash DROP NOT NULL;
ALTER TABLE integrity_findings DROP CONSTRAINT integrity_findings_kind_check;
ALTER TABLE integrity_findings ADD CONSTRAINT integrity_findings_kind_check CHECK (kind IN ('Missing Content', 'Integrity Mismatch', 'Not On Ledger'));
ALTER TABLE integrity_findings DROP CONSTRAINT integrity_findings_check;
ALTER TABLE integrity_findings ADD CONSTRAINT integrity_findings_check CHECK (
  (kind = 'Integrity Mismatch') = (offchain_hash IS NOT NULL) AND (kind = 'Not On Ledger') = (onchain_hash IS NULL));
