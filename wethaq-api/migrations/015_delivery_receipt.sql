-- Phase 04: Delivery & Receipt (P4-05; Implementation Plan §8 "014_delivery", numbered 015 after Phase 03's 014;
-- Chaincode Design V1.2 CC-19..21, CC-23, §2.12). Additive only: the carrier's answer and transport events on the
-- shipments PROJ table, written by the projector from shp~. Receipts and discrepancies (014) already hold both
-- directions. A carrier's decline reasons and transport notes stay off-chain text in gp2_content; the ledger has the hash.

ALTER TABLE gp2_shipments
  ADD COLUMN carrier_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN carrier_actor    TEXT,
  ADD COLUMN carrier_declines INTEGER NOT NULL DEFAULT 0 CHECK (carrier_declines >= 0),
  -- [{event, by, at, noteHash?, effect}] in ledger order; a late Delivered after the unit's shortcut has effect=false
  ADD COLUMN transport_events JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT gp2_shipments_carrier_accepted_check CHECK (NOT carrier_accepted OR carrier_id IS NOT NULL);

CREATE INDEX gp2_shipments_carrier_idx ON gp2_shipments(carrier_id, status) WHERE carrier_id IS NOT NULL;
CREATE INDEX gp2_shipments_to_idx ON gp2_shipments(to_ref, status) WHERE direction = 'outbound';
