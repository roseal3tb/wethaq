-- Phase 02: Inventory & Fulfilment (P2-01; Implementation Plan §3.3 "012_fulfilment_shipments", numbered 013 after
-- Phase 01's 012; Database Design V1.2 §5.3 inventory_position (CR-17), §5.5 shipments and serial_movements).
--
-- GP2 shipments are a PROJ table of their own, gp2_shipments, written only by the projector from shp~ (CC-11 now,
-- CC-18..24 later). GP1's shipments table stays as it is: it is written by the GP1 application and its ledger, its
-- columns are GP1's (forecast month, review note...), and wq_app may write it, which a PROJ table must not allow
-- (011_db_roles). The Outbound Shipments screen (W-04) shows both, the GP1 rows as Legacy, read-only (P2-08).

-- PROJ: shp~shipmentId. awaiting = shipped - accepted - rejected - short_declared (CR-03, INV-8).
CREATE TABLE gp2_shipments (
  shipment_id        TEXT PRIMARY KEY,
  direction          TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  request_id         TEXT,
  po_id              TEXT,
  part_id            TEXT NOT NULL,
  from_ref           TEXT NOT NULL,
  to_ref             TEXT NOT NULL,
  shipped_qty        INTEGER NOT NULL CHECK (shipped_qty > 0),
  accepted_qty       INTEGER NOT NULL CHECK (accepted_qty >= 0),
  rejected_qty       INTEGER NOT NULL CHECK (rejected_qty >= 0),
  short_declared_qty INTEGER NOT NULL CHECK (short_declared_qty >= 0),
  awaiting_qty       INTEGER NOT NULL CHECK (awaiting_qty >= 0),
  status             TEXT NOT NULL CHECK (status IN ('Created', 'Assigned', 'Picked Up', 'In Transit', 'Delivered', 'Partially Received', 'Received')),
  carrier_id         TEXT,
  serialized         BOOLEAN NOT NULL,
  serial_list_hash   CHAR(64),
  delivery_confirmed_by_carrier BOOLEAN NOT NULL DEFAULT FALSE,
  dispatched_by      TEXT NOT NULL,
  dispatched_at      TIMESTAMPTZ NOT NULL,
  ledger_block       BIGINT NOT NULL,
  ledger_tx_index    INTEGER NOT NULL,
  CHECK (accepted_qty + rejected_qty + short_declared_qty + awaiting_qty = shipped_qty),
  CHECK ((direction = 'outbound') = (request_id IS NOT NULL)),
  CHECK ((direction = 'inbound') = (po_id IS NOT NULL)),
  CHECK (serialized = (serial_list_hash IS NOT NULL))
);
CREATE INDEX gp2_shipments_request_idx ON gp2_shipments(request_id);
CREATE INDEX gp2_shipments_part_idx ON gp2_shipments(part_id, from_ref);

-- PROJ: one row per serial and shipment event, from ser~ changes (Listed when it leaves in a shipment). The unique
-- key stops the same serial being recorded twice for one event in one shipment (INV-9c, Database Design §5.5).
CREATE TABLE serial_movements (
  movement_id      BIGSERIAL PRIMARY KEY,
  sid              CHAR(64) NOT NULL,
  part_id          TEXT NOT NULL,
  shipment_id      TEXT NOT NULL,
  from_ref         TEXT,
  to_ref           TEXT,
  event            TEXT NOT NULL CHECK (event IN ('Listed', 'Received', 'Rejected', 'Held')),
  ledger_block     BIGINT NOT NULL,
  ledger_tx_index  INTEGER NOT NULL,
  UNIQUE (shipment_id, sid, event)
);
CREATE INDEX serial_movements_sid_idx ON serial_movements(sid);

-- inventory_position (CR-17): per part and warehouse. on_hand excludes quarantine; in_transit is outbound stock on
-- its way to units (display only); on_order already includes supplier stock in transit, so inbound in transit is
-- not added again. ip = on_hand + on_order - reserved - shortfall.
CREATE VIEW inventory_position AS
  SELECT s.part_id, s.location_id, s.on_hand, s.reserved, s.on_hand - s.reserved AS available, s.quarantined,
         COALESCE(t.in_transit, 0)::int AS in_transit, s.on_order, s.shortfall,
         (s.on_hand + s.on_order - s.reserved - s.shortfall) AS ip,
         (SELECT count(*)::int FROM fifo_waits w WHERE w.part_id = s.part_id AND w.location_id = s.location_id) AS waiting_requests,
         s.opening_qty, s.ledger_block, s.ledger_tx_index
    FROM gp2_stock s
    LEFT JOIN (SELECT part_id, from_ref, sum(awaiting_qty) AS in_transit FROM gp2_shipments WHERE direction = 'outbound' GROUP BY part_id, from_ref) t
      ON t.part_id = s.part_id AND t.from_ref = s.location_id;

CREATE SEQUENCE gp2_shipment_seq;

GRANT SELECT ON gp2_shipments, serial_movements, inventory_position TO wq_app, wq_projector;
GRANT INSERT, UPDATE ON gp2_shipments TO wq_projector;
GRANT INSERT, UPDATE ON serial_movements TO wq_projector;
GRANT USAGE, SELECT ON SEQUENCE serial_movements_movement_id_seq TO wq_projector;
GRANT USAGE, SELECT ON SEQUENCE gp2_shipment_seq TO wq_app;
