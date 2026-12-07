-- GP2: the request-to-receipt loop (chaincode version 3, chaincode/shipment/src/requestRules.ts).
-- A requesting unit asks for items, depot management approves or rejects, and the warehouse fulfils the request
-- from stock (a shipment linked to the request) or records that the items must be purchased first.

-- Two new roles: the requesting unit and depot management.
ALTER TABLE roles DROP CONSTRAINT roles_name_check;
ALTER TABLE roles ADD CONSTRAINT roles_name_check CHECK (name IN ('Planner', 'Dispatcher', 'Receiver', 'Admin', 'Requester', 'Approver'));
INSERT INTO roles (role_id, name) SELECT 'ROLE-REQUESTER', 'Requester' WHERE EXISTS (SELECT 1 FROM roles);
INSERT INTO roles (role_id, name) SELECT 'ROLE-APPROVER', 'Approver' WHERE EXISTS (SELECT 1 FROM roles);
INSERT INTO organizations (org_id, name, msp_id) SELECT 'ORG-UNITS', 'Requesting Units', NULL WHERE EXISTS (SELECT 1 FROM organizations);
INSERT INTO organizations (org_id, name, msp_id) SELECT 'ORG-MGMT', 'Depot Management', NULL WHERE EXISTS (SELECT 1 FROM organizations);

-- The location a requesting unit receives its items at (NULL for every other user).
ALTER TABLE users ADD COLUMN location_id TEXT REFERENCES locations(location_id);

CREATE TABLE supply_requests (
  request_id      TEXT PRIMARY KEY,                       -- REQ-2026-0001
  part_id         TEXT NOT NULL REFERENCES parts(part_id),
  requested_qty   INTEGER NOT NULL CHECK (requested_qty > 0),
  approved_qty    INTEGER CHECK (approved_qty > 0 AND approved_qty <= requested_qty),
  location_id     TEXT NOT NULL REFERENCES locations(location_id),   -- where the unit receives the items
  priority        TEXT NOT NULL CHECK (priority IN ('Routine', 'Urgent')),
  reason          TEXT NOT NULL,                          -- the written reason; its SHA-256 is on the ledger
  status          TEXT NOT NULL CHECK (status IN ('Submitted', 'Approved', 'Rejected', 'Awaiting Procurement', 'In Fulfilment')),
  requested_by    TEXT NOT NULL REFERENCES users(user_id),
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT REFERENCES users(user_id),
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT,                                   -- management's note (required for a rejection)
  shipment_id     TEXT REFERENCES shipments(shipment_id), -- the shipment that fulfils the request
  last_tx_id      TEXT
);
CREATE INDEX supply_requests_status_idx ON supply_requests(status);
CREATE INDEX supply_requests_location_idx ON supply_requests(location_id, part_id, requested_at DESC);

-- The request's timeline, one row per accepted ledger transaction.
CREATE TABLE supply_request_events (
  event_id    BIGSERIAL PRIMARY KEY,
  request_id  TEXT NOT NULL REFERENCES supply_requests(request_id),
  status      TEXT NOT NULL,
  time        TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id    TEXT REFERENCES users(user_id),
  tx_id       TEXT,                                       -- ledger_records.record_id
  note        TEXT
);
CREATE INDEX supply_request_events_request_idx ON supply_request_events(request_id);

-- Request transactions are listed in the ledger view with the shipment transactions. Their reference (the
-- shipment_id column) is the request id.
ALTER TABLE ledger_records DROP CONSTRAINT ledger_records_type_check;
ALTER TABLE ledger_records ADD CONSTRAINT ledger_records_type_check CHECK (type IN ('REQUEST', 'DISPATCH', 'STATUS_CHANGE', 'RECEIPT', 'PARTIAL_RECEIPT', 'CANCELLATION', 'RETURN', 'ATTEMPT',
  'SUPPLY_REQUEST', 'REQUEST_APPROVAL', 'REQUEST_REJECTION', 'PURCHASE_NEED', 'REQUEST_FULFILMENT'));
