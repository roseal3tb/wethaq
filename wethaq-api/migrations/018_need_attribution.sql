-- F-03, DBC-33: the attribution of an automatic shortfall need, as the chaincode records it on pn~.
-- A need raised by CC-06 or CC-24 Reissue after the chaincode upgrade has raised_by = 'system', triggered_by = the
-- employee whose operation raised it, and source_operation_id = that operation. Needs raised before (legacy) keep
-- their recorded raised_by and have NULL in both new columns: history is not rewritten.
-- No FK, like raised_by. decided_by <> raised_by (012) still holds: 'system' is no employee id (the chaincode and the
-- API refuse it as an actor).
ALTER TABLE purchase_needs ADD COLUMN triggered_by TEXT;
ALTER TABLE purchase_needs ADD COLUMN source_operation_id TEXT;
ALTER TABLE purchase_needs ADD CONSTRAINT purchase_needs_system_attribution CHECK (
  raised_by IS DISTINCT FROM 'system' OR (source = 'shortfall' AND triggered_by IS NOT NULL AND source_operation_id IS NOT NULL));
