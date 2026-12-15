-- Phase 01: Request & Approval (P1-01; Implementation Plan §3.3 "011_requests_policy_stock", renumbered 012 because
-- Phase 00B used 009-011 after main's 008; Database Design V1.2 §5.1-5.3, §6.1-6.2; FDP-03, FDP-06, FDP-13).
--
-- Each table has one source of truth:
--   OFF  written by the API (wq_app): reason codes, settings, the text behind on-chain hashes, serial numbers.
--   PROJ written only by the projector (wq_projector) from the write sets of valid WethaqSupply transactions, in the
--        same PostgreSQL transaction as ledger_state (gp2/projection.ts). They repeat the chaincode's invariants as
--        CHECKs to detect a projection fault; they are never the basis of a decision. They have no foreign keys to
--        reference data: the ledger is the source of truth and a missing reference row must not stop the projector
--        (the API checks references before it submits).
--
-- GP1 legacy (FDP-13): rows of the request loop of migration 007 stay as they are, marked legacy_request_loop, and are
-- never written on WethaqSupply. GP1's inventory table keeps its GP1 meaning (its shipments still change on_hand),
-- so the GP2 stock projection is a table of its own, gp2_stock, instead of new columns on inventory.

-- Serialized parts carry one sid per unit on the ledger (§2.11).
ALTER TABLE parts ADD COLUMN serialized BOOLEAN NOT NULL DEFAULT FALSE;

-- Databases seeded before 009 have no location kind, and a warehouse_id must name a warehouse (SetConfig).
-- The demo data has one central warehouse; every other existing location is a unit.
UPDATE locations SET kind = CASE WHEN location_id = 'LOC-CW' THEN 'warehouse' ELSE 'unit' END WHERE kind IS NULL;

-- OFF: request reason codes, edited by Management (FR-RQ-13).
CREATE TABLE reason_codes (
  code        TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{2,40}$'),
  label_en    TEXT NOT NULL,
  label_ar    TEXT NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by  TEXT REFERENCES users(user_id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO reason_codes (code, label_en, label_ar) VALUES
  ('OPERATIONAL_NEED', 'Operational need', 'حاجة تشغيلية'),
  ('SCHEDULED_MAINTENANCE', 'Scheduled maintenance', 'صيانة مجدولة'),
  ('PERIODIC_INSPECTION', 'Periodic inspection finding', 'نتيجة فحص دوري'),
  ('REPLACEMENT_DAMAGED', 'Replacement of a damaged part', 'استبدال قطعة تالفة');

-- OFF: synthetic policy settings read by the API (Database Design V1.2 §5.1). Chaincode settings are cfg~ (CC-02).
CREATE TABLE app_settings (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_by  TEXT REFERENCES users(user_id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO app_settings (key, value) VALUES
  ('repeat_warning_days', '30'), ('min_reason_chars', '15'), ('mvcc_retries', '1'),
  ('hold_alert_minutes', '10'), ('quota_timezone', '"Asia/Riyadh"');

-- OFF: the text behind a hash on the ledger (reasons, decisions). Written in TX1 with the operation, before anything
-- is sent, so a committed hash always has its text unless the database is restored from an older backup
-- (Missing Content, §9.2). text_hash = SHA-256 of the text as sent to the chaincode.
CREATE TABLE gp2_content (
  ref_type    TEXT NOT NULL,                   -- req, pn, cfg ...
  ref_id      TEXT NOT NULL,
  field       TEXT NOT NULL,                   -- reason, decision, reduction_reason, repeat_warning_reason, cancel_reason ...
  operation_id TEXT NOT NULL REFERENCES operations(operation_id),
  text        TEXT NOT NULL,
  text_hash   CHAR(64) NOT NULL CHECK (text_hash ~ '^[0-9a-f]{64}$'),
  created_by  TEXT NOT NULL REFERENCES users(user_id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ref_type, ref_id, field, operation_id)
);
CREATE INDEX gp2_content_hash_idx ON gp2_content(text_hash);

-- OFF: original serial numbers. On the ledger only sid = HMAC-SHA-256(pepper, partId || serialNo) appears (§2.11).
CREATE TABLE serial_numbers (
  sid         CHAR(64) PRIMARY KEY CHECK (sid ~ '^[0-9a-f]{64}$'),
  part_id     TEXT NOT NULL REFERENCES parts(part_id),
  serial_no   TEXT NOT NULL CHECK (length(serial_no) BETWEEN 1 AND 64),
  operation_id TEXT NOT NULL REFERENCES operations(operation_id),
  UNIQUE (part_id, serial_no)
);

-- PROJ: policy~unit~part (CC-01).
CREATE TABLE policies (
  unit_location_id TEXT NOT NULL,
  part_id          TEXT NOT NULL,
  authorized       BOOLEAN NOT NULL,
  monthly_quota    INTEGER NOT NULL CHECK (monthly_quota >= 0),
  valid_from       DATE NOT NULL,
  valid_to         DATE CHECK (valid_to IS NULL OR valid_to >= valid_from),
  set_by           TEXT,
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  PRIMARY KEY (unit_location_id, part_id)
);

-- PROJ: quota~unit~part~month (CC-06, CC-10). Used = approved - released.
CREATE TABLE quota_usage (
  unit_location_id TEXT NOT NULL,
  part_id          TEXT NOT NULL,
  month            CHAR(7) NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  approved_qty     INTEGER NOT NULL CHECK (approved_qty >= 0),
  released_qty     INTEGER NOT NULL CHECK (released_qty >= 0 AND released_qty <= approved_qty),
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  PRIMARY KEY (unit_location_id, part_id, month)
);

-- PROJ: stock~part~loc (INV-5). available = on_hand - reserved is computed, never stored.
CREATE TABLE gp2_stock (
  part_id          TEXT NOT NULL,
  location_id      TEXT NOT NULL,
  on_hand          INTEGER NOT NULL CHECK (on_hand >= 0),
  reserved         INTEGER NOT NULL CHECK (reserved >= 0),
  quarantined      INTEGER NOT NULL CHECK (quarantined >= 0),
  shortfall        INTEGER NOT NULL CHECK (shortfall >= 0),
  on_order         INTEGER NOT NULL CHECK (on_order >= 0),
  opening_qty      INTEGER CHECK (opening_qty >= 0),       -- "Opening balance (synthetic)", CC-03 (FDP-13 §3)
  opening_tx_id    TEXT,
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  PRIMARY KEY (part_id, location_id),
  CHECK (reserved <= on_hand)
);

-- PROJ: wait~part~loc~seq~requestId, the FIFO queue for display (the order that counts is on the ledger, §8.1).
CREATE TABLE fifo_waits (
  part_id          TEXT NOT NULL,
  location_id      TEXT NOT NULL,
  approval_seq     BIGINT NOT NULL CHECK (approval_seq >= 1),
  request_id       TEXT NOT NULL,
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  PRIMARY KEY (part_id, location_id, approval_seq, request_id)
);

-- PROJ: pn~needId with the FDP-03 buckets. qty = unordered + on_order + delivered + closed (PN-INV-1).
CREATE TABLE purchase_needs (
  need_id          TEXT PRIMARY KEY,
  part_id          TEXT NOT NULL,
  location_id      TEXT NOT NULL,
  qty              INTEGER NOT NULL CHECK (qty > 0),
  unordered_qty    INTEGER NOT NULL CHECK (unordered_qty >= 0),
  on_order_qty     INTEGER NOT NULL CHECK (on_order_qty >= 0),
  delivered_qty    INTEGER NOT NULL CHECK (delivered_qty >= 0),
  closed_qty       INTEGER NOT NULL CHECK (closed_qty >= 0),
  close_reason     TEXT CHECK (close_reason IN ('Covered', 'PurchaseRejected')),
  source           TEXT NOT NULL CHECK (source IN ('shortfall', 'forecast', 'manual')),
  request_id       TEXT,
  source_alert_id  TEXT UNIQUE,
  forecast_hash    CHAR(64),
  status           TEXT NOT NULL CHECK (status IN ('Raised', 'Approved', 'Rejected', 'Partially Ordered', 'Ordered', 'Closed – Fulfilled', 'Closed – Covered', 'Closed – Purchase Rejected', 'Closed – Partially Fulfilled')),
  raised_by        TEXT,
  decided_by       TEXT,
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  CHECK (qty = unordered_qty + on_order_qty + delivered_qty + closed_qty),
  CHECK (source <> 'shortfall' OR request_id IS NOT NULL),
  CHECK (decided_by IS NULL OR decided_by <> raised_by)
);
CREATE INDEX purchase_needs_status_idx ON purchase_needs(status);

-- PROJ: ser~part~sid, one current custody per unit (INV-9; FDP-06: primary key sid).
CREATE TABLE serials (
  sid              CHAR(64) PRIMARY KEY,
  part_id          TEXT NOT NULL,
  custody_type     TEXT NOT NULL CHECK (custody_type IN ('location', 'shipment')),
  custody_ref      TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('In Stock', 'In Transit', 'Received', 'Rejected', 'Held', 'Lost', 'WrittenOff')),
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL
);

-- PROJ (GP2 rows) + GP1 legacy rows: supply_requests extended with the seven non-overlapping states (§6.1).
ALTER TABLE supply_requests ADD COLUMN ledger_kind TEXT NOT NULL DEFAULT 'legacy_request_loop' CHECK (ledger_kind IN ('legacy_request_loop', 'supply'));
ALTER TABLE supply_requests ALTER COLUMN reason DROP NOT NULL;   -- GP2: the text is in gp2_content (Missing Content is possible after a restore)
ALTER TABLE supply_requests
  ADD COLUMN request_group_id TEXT,
  ADD COLUMN warehouse_id TEXT REFERENCES locations(location_id),
  ADD COLUMN reason_code TEXT REFERENCES reason_codes(code),
  ADD COLUMN reason_hash CHAR(64),
  ADD COLUMN pending_action TEXT CHECK (pending_action = 'CancellationRequested'),
  ADD COLUMN pending_cancel_qty INTEGER CHECK (pending_cancel_qty > 0),
  ADD COLUMN cancel_requested_by TEXT,
  ADD COLUMN cancel_requested_at TIMESTAMPTZ,
  ADD COLUMN unallocated_qty INTEGER NOT NULL DEFAULT 0 CHECK (unallocated_qty >= 0),
  ADD COLUMN reserved_qty INTEGER NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
  ADD COLUMN in_transit_qty INTEGER NOT NULL DEFAULT 0 CHECK (in_transit_qty >= 0),
  ADD COLUMN disputed_qty INTEGER NOT NULL DEFAULT 0 CHECK (disputed_qty >= 0),
  ADD COLUMN received_qty INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  ADD COLUMN settled_qty INTEGER NOT NULL DEFAULT 0 CHECK (settled_qty >= 0),
  ADD COLUMN cancelled_qty INTEGER NOT NULL DEFAULT 0 CHECK (cancelled_qty >= 0),
  ADD COLUMN issued_qty INTEGER GENERATED ALWAYS AS (in_transit_qty + disputed_qty + received_qty) STORED,
  ADD COLUMN approved_at TIMESTAMPTZ,
  ADD COLUMN approval_seq BIGINT,
  ADD COLUMN approval_month CHAR(7),
  ADD COLUMN repeat_warning_required BOOLEAN,
  ADD COLUMN repeat_warning_acknowledged BOOLEAN,
  ADD COLUMN repeat_warning_reason_hash CHAR(64),
  ADD COLUMN reduction_reason_hash CHAR(64),
  ADD COLUMN decision_hash CHAR(64),
  ADD COLUMN ledger_block BIGINT,
  ADD COLUMN ledger_tx_index INTEGER;
ALTER TABLE supply_requests DROP CONSTRAINT supply_requests_status_check;
ALTER TABLE supply_requests ADD CONSTRAINT supply_requests_status_check CHECK (
  (ledger_kind = 'legacy_request_loop' AND status IN ('Submitted', 'Approved', 'Rejected', 'Awaiting Procurement', 'In Fulfilment'))
  OR (ledger_kind = 'supply' AND status IN ('Submitted', 'Rejected', 'Cancelled', 'Reserved', 'Partially Reserved', 'Awaiting Procurement', 'In Delivery',
      'Partially Received', 'Closed – Fulfilled', 'Closed – Settled', 'Closed – Partially Fulfilled')));
ALTER TABLE supply_requests DROP CONSTRAINT supply_requests_priority_check;
ALTER TABLE supply_requests ADD CONSTRAINT supply_requests_priority_check CHECK (priority IN ('Routine', 'Urgent'));
-- INV-1, INV-2: approved = the sum of the seven states, once approved (GP2 rows only).
ALTER TABLE supply_requests ADD CONSTRAINT supply_requests_seven_states CHECK (
  ledger_kind <> 'supply' OR approved_qty IS NULL
  OR approved_qty = unallocated_qty + reserved_qty + in_transit_qty + disputed_qty + received_qty + settled_qty + cancelled_qty);
ALTER TABLE supply_requests ADD CONSTRAINT supply_requests_supply_fields CHECK (
  ledger_kind <> 'supply' OR (warehouse_id IS NOT NULL AND reason_code IS NOT NULL AND reason_hash IS NOT NULL AND ledger_block IS NOT NULL));
ALTER TABLE supply_requests ADD CONSTRAINT supply_requests_warning_ack CHECK (repeat_warning_required IS NOT TRUE OR repeat_warning_acknowledged IS TRUE);
ALTER TABLE supply_requests ADD CONSTRAINT supply_requests_pending CHECK ((pending_action IS NULL) = (pending_cancel_qty IS NULL));
CREATE INDEX supply_requests_fifo_idx ON supply_requests(part_id, approval_seq) WHERE unallocated_qty > 0;
CREATE INDEX supply_requests_kind_idx ON supply_requests(ledger_kind, requested_at DESC);

-- GP2 request ids: RQ-<year>-<n>, from a sequence (never the GP1 loop's REQ-<year>-<n> numbering).
CREATE SEQUENCE gp2_request_seq;
CREATE SEQUENCE gp2_need_seq;

-- Grants (011_db_roles pattern): the API writes OFF tables, the projector writes PROJ tables.
GRANT SELECT ON reason_codes, app_settings, gp2_content, serial_numbers, policies, quota_usage, gp2_stock, fifo_waits, purchase_needs, serials TO wq_app, wq_projector;
GRANT INSERT, UPDATE ON reason_codes, app_settings TO wq_app;
GRANT INSERT ON gp2_content, serial_numbers TO wq_app;
GRANT USAGE, SELECT ON SEQUENCE gp2_request_seq, gp2_need_seq TO wq_app;
GRANT INSERT, UPDATE ON policies, quota_usage, gp2_stock, purchase_needs, serials TO wq_projector;
GRANT INSERT, DELETE ON fifo_waits TO wq_projector;
GRANT INSERT, UPDATE ON supply_requests TO wq_projector;
