-- Phase 03: Procurement & Supplier (P3-01; Implementation Plan §3.4 "013_procurement", numbered 014 after Phase 02's
-- 013; Database Design V1.2 §5.4 purchase orders, receipts, discrepancies, as changed by FDP-01, FDP-02 and FDP-06).
-- All four tables are PROJ: written only by the projector from po~, pol~, rcv~ and dsc~. No foreign keys, as in 012/013
-- (a rebuild applies write sets in key order, not in dependency order).

-- PROJ: po~poId. Operational buckets never overlap and add up to ordered (PO-INV-1); the history counters only grow
-- and are shown apart from the quantities (FDP-01: "quantities and history separate").
CREATE TABLE purchase_orders (
  po_id                TEXT PRIMARY KEY,
  supplier_id          TEXT NOT NULL,
  part_id              TEXT NOT NULL,
  location_id          TEXT NOT NULL,
  ordered_qty          INTEGER NOT NULL CHECK (ordered_qty > 0),
  unshipped_qty        INTEGER NOT NULL CHECK (unshipped_qty >= 0),
  in_transit_qty       INTEGER NOT NULL CHECK (in_transit_qty >= 0),
  disputed_qty         INTEGER NOT NULL CHECK (disputed_qty >= 0),
  accepted_qty         INTEGER NOT NULL CHECK (accepted_qty >= 0),
  short_closed_qty     INTEGER NOT NULL CHECK (short_closed_qty >= 0),
  declined_qty         INTEGER NOT NULL CHECK (declined_qty >= 0),
  shipped_total        INTEGER NOT NULL DEFAULT 0 CHECK (shipped_total >= 0),
  rejected_total       INTEGER NOT NULL DEFAULT 0 CHECK (rejected_total >= 0),
  short_declared_total INTEGER NOT NULL DEFAULT 0 CHECK (short_declared_total >= 0),
  found_total          INTEGER NOT NULL DEFAULT 0 CHECK (found_total >= 0),
  replaced_total       INTEGER NOT NULL DEFAULT 0 CHECK (replaced_total >= 0),
  closed_short_total   INTEGER NOT NULL DEFAULT 0 CHECK (closed_short_total >= 0),
  supplier_accepted    BOOLEAN NOT NULL,
  links                TEXT[] NOT NULL,
  expected_date        DATE NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('Issued', 'Accepted', 'Partially Shipped', 'Shipped', 'Closed', 'Declined')),
  issued_by            TEXT NOT NULL,
  issued_at            TIMESTAMPTZ NOT NULL,
  ledger_block         BIGINT NOT NULL,
  ledger_tx_index      INTEGER NOT NULL,
  CHECK (ordered_qty = unshipped_qty + in_transit_qty + disputed_qty + accepted_qty + short_closed_qty + declined_qty)
);
CREATE INDEX purchase_orders_supplier_idx ON purchase_orders(supplier_id, issued_at DESC);
CREATE INDEX purchase_orders_part_idx ON purchase_orders(part_id, location_id) WHERE status NOT IN ('Closed', 'Declined');

-- PROJ: pol~poId~needId (FDP-02). A link's place is its need's position in purchase_orders.links (issue order:
-- deliveries fill links in this order, returns take from the last link first). open = qty - delivered - returned.
CREATE TABLE purchase_order_needs (
  po_id            TEXT NOT NULL,
  need_id          TEXT NOT NULL,
  qty              INTEGER NOT NULL CHECK (qty > 0),
  delivered_qty    INTEGER NOT NULL CHECK (delivered_qty >= 0),
  returned_qty     INTEGER NOT NULL CHECK (returned_qty >= 0),
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  PRIMARY KEY (po_id, need_id),
  CHECK (delivered_qty + returned_qty <= qty)
);
CREATE INDEX purchase_order_needs_need_idx ON purchase_order_needs(need_id);

-- PROJ: rcv~shipmentId~receiptNo (CC-22 now, CC-23 in Phase 04).
CREATE TABLE receipts (
  shipment_id      TEXT NOT NULL,
  receipt_no       INTEGER NOT NULL CHECK (receipt_no >= 1),
  accepted_qty     INTEGER NOT NULL CHECK (accepted_qty >= 0),
  damaged_qty      INTEGER NOT NULL CHECK (damaged_qty >= 0),
  shortage_qty     INTEGER NOT NULL CHECK (shortage_qty >= 0),
  mismatch_qty     INTEGER NOT NULL CHECK (mismatch_qty >= 0),
  total_qty        INTEGER NOT NULL CHECK (total_qty >= 1),
  final            BOOLEAN NOT NULL,
  discrepancy_ids  TEXT[] NOT NULL DEFAULT '{}',
  received_by      TEXT NOT NULL,
  received_at      TIMESTAMPTZ NOT NULL,
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  PRIMARY KEY (shipment_id, receipt_no),
  CHECK (total_qty = accepted_qty + damaged_qty + shortage_qty + mismatch_qty)
);

-- PROJ: dsc~discrepancyId (FDP-06): partial resolutions until resolved_qty = qty. The resolutions themselves (with
-- their decision hashes and serial ids) stay in ledger_state.value; this row carries what the screens filter on.
CREATE TABLE discrepancies (
  discrepancy_id   TEXT PRIMARY KEY,
  direction        TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  type             TEXT NOT NULL CHECK (type IN ('Damaged', 'Shortage', 'SerialMismatch')),
  qty              INTEGER NOT NULL CHECK (qty > 0),
  resolved_qty     INTEGER NOT NULL CHECK (resolved_qty >= 0),
  shipment_id      TEXT NOT NULL,
  po_id            TEXT,
  request_id       TEXT,
  part_id          TEXT NOT NULL,
  location_id      TEXT NOT NULL,
  expected_serials INTEGER NOT NULL DEFAULT 0,
  presented_serials INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL CHECK (status IN ('Open', 'Partially Resolved', 'Resolved')),
  last_resolution  TEXT CHECK (last_resolution IN ('Found', 'Replace', 'CloseShort', 'Reissue', 'Settle')),
  raised_by        TEXT NOT NULL,
  raised_at        TIMESTAMPTZ NOT NULL,
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  CHECK (resolved_qty <= qty),
  CHECK ((status = 'Resolved') = (resolved_qty = qty)),
  CHECK ((direction = 'inbound') = (po_id IS NOT NULL))
);
CREATE INDEX discrepancies_open_idx ON discrepancies(status, raised_at) WHERE status <> 'Resolved';
CREATE INDEX discrepancies_shipment_idx ON discrepancies(shipment_id);

-- serial_movements: an inbound shipment's serials are 'Listed' from the supplier; receipts add Received / Rejected /
-- Held (the events 013 already allows), and resolutions add Found / WrittenOff / Lost.
ALTER TABLE serial_movements DROP CONSTRAINT serial_movements_event_check;
ALTER TABLE serial_movements ADD CONSTRAINT serial_movements_event_check CHECK (event IN ('Listed', 'Received', 'Rejected', 'Held', 'Found', 'WrittenOff', 'Lost'));

-- Purchase order ids PO-<year>-<n>, discrepancy ids DS-<year>-<n> (API side, like RQ- and SH-).
CREATE SEQUENCE gp2_po_seq;
CREATE SEQUENCE gp2_discrepancy_seq;

GRANT SELECT ON purchase_orders, purchase_order_needs, receipts, discrepancies TO wq_app, wq_projector;
GRANT INSERT, UPDATE ON purchase_orders, purchase_order_needs, receipts, discrepancies TO wq_projector;
GRANT USAGE, SELECT ON SEQUENCE gp2_po_seq, gp2_discrepancy_seq TO wq_app;
