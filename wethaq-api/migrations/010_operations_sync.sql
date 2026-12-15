-- GP2 operation lifecycle and projection bookkeeping (P0-12; Database Design V1.2 §5.6, FDP-04, FDP-05,
-- DESIGN_BASELINE DBC-05..19). GP1's ledger_operations stays as it is for the GP1 screens (GP1 legacy); GP2
-- operations use the tables below.

-- One row per business operation. operation_id is stable across attempts and is the chaincode's op~ key.
CREATE TABLE operations (
  operation_id         TEXT PRIMARY KEY CHECK (operation_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  user_id              TEXT NOT NULL REFERENCES users(user_id),       -- the actorId sent to the chaincode
  idempotency_key      TEXT NOT NULL,
  request_payload_hash CHAR(64) NOT NULL,      -- hash of the HTTP contract (method, path, normalised body)
  portal               TEXT NOT NULL CHECK (portal IN ('ops', 'unit', 'supplier', 'delivery')),
  kind                 TEXT NOT NULL,           -- chaincode function, e.g. ApproveRequest
  ref_type             TEXT NOT NULL,
  ref_id               TEXT NOT NULL,
  fabric_identity      TEXT NOT NULL,           -- the role identity that signs every attempt (DBC-05, DBC-11)
  ledger_args          JSONB NOT NULL,          -- frozen: every retry sends these values unchanged
  ledger_payload_hash  CHAR(64) NOT NULL,       -- matches the payloadHash the chaincode keeps in op~
  approved_at          TIMESTAMPTZ,             -- dated operations: fixed at TX1, the same for every attempt
  quota_month          TEXT CHECK (quota_month ~ '^\d{4}-\d{2}$'),
  state                TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'in_flight', 'committed', 'rejected', 'failed', 'unknown', 'needs_reconciliation', 'voided')),
  rule                 TEXT,                    -- business rule of a rejected operation
  result               JSONB,                   -- chaincode result of a committed operation
  projection_status    TEXT NOT NULL DEFAULT 'pending' CHECK (projection_status IN ('pending', 'applied', 'failed')),
  projected_at         TIMESTAMPTZ,
  lease_owner          TEXT,                    -- the process that may send the next attempt (DBC-06)
  lease_until          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at          TIMESTAMPTZ,
  CHECK ((approved_at IS NULL) = (quota_month IS NULL)),
  CHECK ((state IN ('committed', 'rejected', 'failed', 'voided')) = (resolved_at IS NOT NULL)),
  CHECK (state <> 'rejected' OR rule IS NOT NULL)
);
-- Two concurrent requests with one key create one operation (TX1 is INSERT ... ON CONFLICT DO NOTHING).
CREATE UNIQUE INDEX operations_idempotency_idx ON operations(user_id, idempotency_key);
CREATE INDEX operations_open_idx ON operations(portal, state) WHERE resolved_at IS NULL;
CREATE INDEX operations_ref_idx ON operations(ref_type, ref_id);
CREATE INDEX operations_user_idx ON operations(user_id, created_at DESC);

-- ledger_args, the payload hashes and the identity never change once written.
CREATE FUNCTION operations_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.operation_id <> OLD.operation_id OR NEW.user_id <> OLD.user_id OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.request_payload_hash <> OLD.request_payload_hash OR NEW.portal <> OLD.portal OR NEW.kind <> OLD.kind
     OR NEW.ref_type <> OLD.ref_type OR NEW.ref_id <> OLD.ref_id OR NEW.fabric_identity <> OLD.fabric_identity
     OR NEW.ledger_args <> OLD.ledger_args OR NEW.ledger_payload_hash <> OLD.ledger_payload_hash
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.quota_month IS DISTINCT FROM OLD.quota_month THEN
    RAISE EXCEPTION 'OPERATION_FROZEN: the arguments of operation % cannot change', OLD.operation_id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- committed, rejected and voided are final (DBC-07). failed is final too.
  IF OLD.state IN ('committed', 'rejected', 'voided', 'failed') AND NEW.state <> OLD.state THEN
    RAISE EXCEPTION 'OPERATION_FINAL: operation % is % and cannot become %', OLD.operation_id, OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER operations_frozen BEFORE UPDATE ON operations FOR EACH ROW EXECUTE FUNCTION operations_frozen();
CREATE FUNCTION operations_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'operations are kept: % cannot be deleted', OLD.operation_id USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER operations_no_delete BEFORE DELETE ON operations FOR EACH ROW EXECUTE FUNCTION operations_no_delete();

-- One row per Fabric transaction sent for an operation (FDP-04). Written as 'prepared' before endorsement.
CREATE TABLE operation_attempts (
  tx_id           TEXT PRIMARY KEY CHECK (tx_id ~ '^[0-9a-f]{64}$'),
  operation_id    TEXT NOT NULL REFERENCES operations(operation_id),
  attempt_no      INTEGER NOT NULL CHECK (attempt_no >= 1),
  state           TEXT NOT NULL CHECK (state IN ('prepared', 'endorse_failed', 'not_sent', 'submitted', 'valid', 'invalid', 'possibly_submitted')),
  validation_code TEXT,                         -- e.g. VALID, MVCC_READ_CONFLICT, DUPLICATE_TXID
  block           BIGINT CHECK (block >= 0),
  tx_index        INTEGER CHECK (tx_index >= 0),
  error           TEXT,
  tx_bytes        BYTEA,                        -- diagnosis only
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (operation_id, attempt_no),
  CHECK ((state IN ('valid', 'invalid')) = (validation_code IS NOT NULL))
);
CREATE INDEX operation_attempts_open_idx ON operation_attempts(operation_id) WHERE state IN ('prepared', 'submitted', 'possibly_submitted');

-- Display-only holds (Database Design V1.2 §5.6): never a reservation and never used in a decision. Released only
-- after a final outcome, never by a timeout.
CREATE TABLE holds (
  hold_id          BIGSERIAL PRIMARY KEY,
  operation_id     TEXT NOT NULL REFERENCES operations(operation_id),
  kind             TEXT NOT NULL CHECK (kind IN ('stock', 'quota')),
  part_id          TEXT NOT NULL REFERENCES parts(part_id),
  location_id      TEXT NOT NULL REFERENCES locations(location_id),   -- the warehouse (stock) or the unit (quota)
  month            TEXT CHECK (month ~ '^\d{4}-\d{2}$'),
  qty              INTEGER NOT NULL CHECK (qty > 0),
  state            TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'replaced', 'released')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at      TIMESTAMPTZ,
  CHECK ((kind = 'quota') = (month IS NOT NULL)),
  CHECK ((state = 'pending') = (resolved_at IS NULL))
);
CREATE INDEX holds_pending_idx ON holds(part_id, location_id) WHERE state = 'pending';

-- Every transaction the GP2 projector has seen, by its position in the chain (DBC-14). Invalid transactions,
-- DUPLICATE_TXID copies and config blocks are recorded but change nothing.
CREATE TABLE processed_events (
  block        BIGINT NOT NULL CHECK (block >= 0),
  tx_index     INTEGER NOT NULL CHECK (tx_index >= 0),
  tx_id        TEXT NOT NULL,
  validation_code TEXT NOT NULL,
  applied      BOOLEAN NOT NULL,
  operation_id TEXT,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (block, tx_index),
  CHECK (NOT applied OR validation_code = 'VALID')
);
CREATE INDEX processed_events_tx_idx ON processed_events(tx_id);

-- The GP2 projector resumes inside a block it did not finish (DBC-13). GP1's checkpoint rows keep NULL here.
ALTER TABLE event_checkpoints ADD COLUMN last_tx_index INTEGER CHECK (last_tx_index >= -1);
ALTER TABLE event_checkpoints ADD COLUMN block_complete BOOLEAN;

-- Content whose hash on the chain does not match, or is missing, in PostgreSQL (Database Design V1.2 §9.2).
-- Only the finding is recorded; content is never changed automatically.
CREATE TABLE integrity_findings (
  finding_id     BIGSERIAL PRIMARY KEY,
  ref_type       TEXT NOT NULL,
  ref_id         TEXT NOT NULL,
  field          TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('Missing Content', 'Integrity Mismatch')),
  onchain_hash   CHAR(64) NOT NULL,
  offchain_hash  CHAR(64),
  detected_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  detected_by    TEXT NOT NULL CHECK (detected_by IN ('verify', 'restore', 'projector')),
  status         TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Acknowledged')),
  note           TEXT,
  CHECK ((kind = 'Missing Content') = (offchain_hash IS NULL))
);
CREATE INDEX integrity_findings_open_idx ON integrity_findings(detected_at DESC) WHERE status = 'Open';

-- The WethaqSupply world state as the projector last applied it (P0-17): one row per chaincode key, written only
-- from the write sets of valid transactions, in (block, tx_index) order. A deleted key keeps its row with
-- deleted_at, so an older change can never bring it back (DBC-16). Typed projection tables of Phases 01-04 are
-- filled by the same applyWriteSet call.
CREATE TABLE ledger_state (
  key             TEXT PRIMARY KEY,               -- the composite key, U+0000 stored as U+2400 (gp2/ledger.ts pgKey)
  object_type     TEXT NOT NULL,                  -- op, rej, rec, tx, req, stock ...
  attributes      TEXT[] NOT NULL,
  value           JSONB,
  ledger_block    BIGINT NOT NULL,
  ledger_tx_index INTEGER NOT NULL,
  deleted_at      TIMESTAMPTZ,
  CHECK ((value IS NULL) = (deleted_at IS NOT NULL))
);
CREATE INDEX ledger_state_type_idx ON ledger_state(object_type, attributes);

-- The rebuild CLI (cli/rebuild.ts, DBC-18) replays every block from 0 into this table with the same applyWriteSet,
-- then compares it with ledger_state. It is emptied at the start of each rebuild and never read by the portals.
CREATE TABLE ledger_state_rebuild (LIKE ledger_state INCLUDING ALL);

-- Operation and projection notices for the portals' event streams (P0-18). seq is the SSE event id, so a client
-- resumes with Last-Event-ID. Each row names who may see it; the stream filters before sending.
CREATE TABLE gp2_events (
  seq          BIGSERIAL PRIMARY KEY,
  portal       TEXT NOT NULL CHECK (portal IN ('ops', 'unit', 'supplier', 'delivery')),
  user_id      TEXT REFERENCES users(user_id),
  operation_id TEXT REFERENCES operations(operation_id),
  kind         TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}',
  at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX gp2_events_portal_idx ON gp2_events(portal, seq);

-- LEDGER_MODE=local only: the blocks of the development supply ledger (gp2/localSupplyLedger.ts), which runs the
-- WethaqSupply code in-process. It has no peers, endorsement policy, orderer or certificates and is never evidence
-- of Fabric behaviour.
CREATE TABLE local_supply_blocks (
  block      BIGINT NOT NULL,
  tx_index   INTEGER NOT NULL,
  tx_id      TEXT NOT NULL,
  code       TEXT NOT NULL,
  writes     JSONB NOT NULL,
  event      JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (block, tx_index)
);
