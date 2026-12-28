-- FR-PR-05 (WA-16): the supplier offers another delivery date and Procurement decides (CC-26, CC-27). Both columns
-- mirror po~ on the ledger and are written by the projector only. An order from before this contract has neither.
ALTER TABLE purchase_orders
  ADD COLUMN date_proposal JSONB,                              -- the offer waiting for Procurement, or NULL
  ADD COLUMN date_history  JSONB NOT NULL DEFAULT '[]'::jsonb; -- every closed offer: Approved, Rejected or Withdrawn
