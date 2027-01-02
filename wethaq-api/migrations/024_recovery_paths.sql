-- WA-13 and WA-14: an order taken back before it is shipped (CC-28) and a carrier released before pick-up (CC-29). The
-- columns mirror po~ and shp~ on the ledger and are written by the projector only. Additive: a row from before this
-- contract keeps 0 and [], and an API from before this migration still reads and writes both tables.
ALTER TABLE purchase_orders
  ADD COLUMN withdrawn_qty INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn_qty >= 0),
  ADD COLUMN withdrawals   JSONB NOT NULL DEFAULT '[]'::jsonb;    -- each decision: quantity, the order's date, who, when, reason hash
ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_check
  CHECK (ordered_qty = unshipped_qty + in_transit_qty + disputed_qty + accepted_qty + short_closed_qty + declined_qty + withdrawn_qty);
ALTER TABLE purchase_orders DROP CONSTRAINT purchase_orders_status_check;
ALTER TABLE purchase_orders ADD CONSTRAINT purchase_orders_status_check
  CHECK (status IN ('Issued', 'Accepted', 'Partially Shipped', 'Shipped', 'Closed', 'Declined', 'Withdrawn'));
DROP INDEX purchase_orders_part_idx;
CREATE INDEX purchase_orders_part_idx ON purchase_orders(part_id, location_id) WHERE status NOT IN ('Closed', 'Declined', 'Withdrawn');

ALTER TABLE gp2_shipments
  ADD COLUMN carrier_releases JSONB NOT NULL DEFAULT '[]'::jsonb; -- each released carrier: who released it, when, reason hash, its own notes
