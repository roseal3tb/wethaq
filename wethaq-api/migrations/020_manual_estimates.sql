-- FR-AI-08 (Requirements Baseline V1.3): a new part with no history and no group to borrow from gets a documented
-- manual estimate with its uncertainty, entered by Warehouse or Procurement. Append-only: a new estimate supersedes
-- the previous one (the latest is used), and the history stays. The forecast service reads the latest estimate and
-- uses it only for such parts (method manual_estimate, regime cold_start); it never invents a zero (CR-17).
CREATE TABLE forecast_manual_estimates (
  estimate_id  BIGSERIAL PRIMARY KEY,
  part_id      TEXT NOT NULL REFERENCES parts(part_id),
  monthly_qty  NUMERIC(12,4) NOT NULL CHECK (monthly_qty >= 0),
  lower_qty    NUMERIC(12,4) NOT NULL CHECK (lower_qty >= 0),
  upper_qty    NUMERIC(12,4) NOT NULL,
  basis        TEXT NOT NULL CHECK (length(btrim(basis)) BETWEEN 15 AND 2000),
  entered_by   TEXT NOT NULL REFERENCES users(user_id),
  entered_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (lower_qty <= monthly_qty AND monthly_qty <= upper_qty)
);
CREATE INDEX forecast_manual_estimates_part_idx ON forecast_manual_estimates (part_id, entered_at DESC, estimate_id DESC);

CREATE FUNCTION forecast_manual_estimates_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'forecast_manual_estimates is append-only (% is not allowed)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER forecast_manual_estimates_no_change BEFORE UPDATE OR DELETE ON forecast_manual_estimates
  FOR EACH ROW EXECUTE FUNCTION forecast_manual_estimates_append_only();

GRANT SELECT ON forecast_manual_estimates TO wq_forecast, wq_projector;
GRANT SELECT, INSERT ON forecast_manual_estimates TO wq_app;
GRANT USAGE, SELECT ON SEQUENCE forecast_manual_estimates_estimate_id_seq TO wq_app;
