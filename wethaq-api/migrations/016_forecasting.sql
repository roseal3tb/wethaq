-- Phase 05: AI & Forecasting (P5-01; Implementation Plan §3.3 "015_forecasting", numbered 016 after Phase 04's 015;
-- Database Design V1.2 §5.7 and §10.2, as changed by FDP-10 and CR-16/CR-17). Additive only.
--
-- forecast_runs / forecast_values are OFF tables written only by the forecast service (role wq_forecast); the API
-- queues a run (state queued) and reads results. The forecast service reads approved_demand_monthly, parts and
-- the lead times, and nothing else: it has no privilege on purchase tables and no Fabric identity (BR-14).

CREATE TABLE forecast_runs (
  run_id              TEXT PRIMARY KEY CHECK (run_id ~ '^FR-[0-9]{4}-[0-9]{6}$'),
  trigger             TEXT NOT NULL CHECK (trigger IN ('monthly', 'manual')),
  triggered_by        TEXT REFERENCES users(user_id),
  state               TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'succeeded', 'failed')),
  requested_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at          TIMESTAMPTZ,
  finished_at         TIMESTAMPTZ,
  data_cutoff         CHAR(7) CHECK (data_cutoff ~ '^\d{4}-\d{2}$'),   -- last month of approved demand used
  code_version        TEXT,
  params              JSONB,
  sha256              CHAR(64),                                          -- of the canonical outputs (NFR-05)
  error               TEXT,
  alerts_evaluated_at TIMESTAMPTZ,                                       -- FDP-10 (b): set by the Alert Evaluator
  CHECK ((state = 'succeeded') = (sha256 IS NOT NULL AND finished_at IS NOT NULL AND data_cutoff IS NOT NULL))
);
-- one run queued or running at a time (API-AC-16: a second request is 409)
CREATE UNIQUE INDEX forecast_runs_active_idx ON forecast_runs ((true)) WHERE state IN ('queued', 'running');
CREATE UNIQUE INDEX forecast_runs_monthly_idx ON forecast_runs (data_cutoff) WHERE trigger = 'monthly' AND state <> 'failed';
CREATE INDEX forecast_runs_done_idx ON forecast_runs (finished_at DESC) WHERE state = 'succeeded';
CREATE SEQUENCE forecast_run_seq;

-- One row per run, part and future month. regime: established (own history), warm_up (blend, FR-AI-09),
-- cold_start (group estimate, FR-AI-08). A part with no own history and no group estimate gets no row: no zero is
-- stored as a forecast (CR-17).
CREATE TABLE forecast_values (
  run_id          TEXT NOT NULL REFERENCES forecast_runs(run_id),
  part_id         TEXT NOT NULL REFERENCES parts(part_id),
  month           CHAR(7) NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  method          TEXT NOT NULL,
  regime          TEXT NOT NULL CHECK (regime IN ('cold_start', 'warm_up', 'established')),
  value           NUMERIC(12, 4) NOT NULL CHECK (value >= 0),
  lower           NUMERIC(12, 4) NOT NULL CHECK (lower >= 0),
  upper           NUMERIC(12, 4) NOT NULL,
  history_months  INTEGER NOT NULL CHECK (history_months >= 0),
  alpha           NUMERIC(6, 4) CHECK (alpha >= 0 AND alpha <= 1),          -- warm_up weight of the own history
  PRIMARY KEY (run_id, part_id, month),
  CHECK (lower <= value AND value <= upper)
);

-- The only input of the forecast service (Database Design §5.7): approved quantity per part and approval month
-- (the quota month fixed at approval, Asia/Riyadh), GP2 supply requests only.
CREATE VIEW approved_demand_monthly AS
  SELECT part_id, approval_month AS month, sum(approved_qty)::int AS approved_qty, count(*)::int AS requests
    FROM supply_requests
   WHERE ledger_kind = 'supply' AND approved_qty IS NOT NULL AND approval_month IS NOT NULL
   GROUP BY part_id, approval_month;

-- The parts the service forecasts: those a unit may request (an authorized policy), with their group (demand class x
-- criticality, the Cold Start group of FR-AI-08) and lead time at the warehouse (GP1 inventory.lead_days, or the default).
CREATE VIEW part_lead_days AS
  SELECT p.part_id, p.demand_class, p.criticality,
         EXISTS (SELECT 1 FROM policies x WHERE x.part_id = p.part_id AND x.authorized) AS in_scope,
         COALESCE((SELECT i.lead_days FROM inventory i WHERE i.part_id = p.part_id ORDER BY (i.location_id = 'LOC-CW') DESC, i.location_id LIMIT 1),
                  (SELECT (value #>> '{}')::int FROM app_settings WHERE key = 'default_lead_days'), 30) AS lead_days
    FROM parts p;

-- Forecast shortage alerts (FDP-10, CR-16, FR-AI-03/07): one open alert per (part, warehouse); a new evaluation
-- updates or closes it. basis_status 'stale' when its forecast is no longer valid. A conversion to a purchase need
-- is on the ledger (pnsrc~alertId) and in purchase_needs.source_alert_id; the alert row is not the record of it.
ALTER TABLE alerts DROP CONSTRAINT alerts_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_type_check CHECK (type IN ('Shortage', 'Discrepancy', 'Delay', 'Rejected attempt', 'Ledger sync', 'Pending transaction',
  'Forecast shortage', 'Pending operation', 'Serial rejected'));
ALTER TABLE alerts
  ADD COLUMN location_id      TEXT,
  ADD COLUMN status           TEXT CHECK (status IN ('Open', 'Closed')),
  ADD COLUMN forecast_run_id  TEXT REFERENCES forecast_runs(run_id),
  ADD COLUMN basis_status     TEXT CHECK (basis_status IN ('valid', 'stale')),
  ADD COLUMN ip               INTEGER,
  ADD COLUMN expected_demand  NUMERIC(12, 4),
  ADD COLUMN lead_days        INTEGER,
  ADD COLUMN recommended_qty  INTEGER CHECK (recommended_qty > 0),
  ADD COLUMN evaluated_at     TIMESTAMPTZ,
  ADD COLUMN closed_at        TIMESTAMPTZ,
  ADD COLUMN request_id       TEXT,
  ADD COLUMN po_id            TEXT,
  ADD CONSTRAINT alerts_forecast_check CHECK (type <> 'Forecast shortage'
    OR (part_id IS NOT NULL AND location_id IS NOT NULL AND status IS NOT NULL AND forecast_run_id IS NOT NULL AND basis_status IS NOT NULL));
CREATE UNIQUE INDEX alerts_forecast_open_idx ON alerts (part_id, location_id) WHERE type = 'Forecast shortage' AND status = 'Open';
CREATE SEQUENCE forecast_alert_seq;

-- FDP-10 (a): the stock position each part was last evaluated at, so a committed stock change is evaluated once.
CREATE TABLE alert_evaluations (
  part_id       TEXT NOT NULL,
  location_id   TEXT NOT NULL,
  stock_block   BIGINT,
  stock_tx      INTEGER,
  run_id        TEXT,
  evaluated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (part_id, location_id)
);

INSERT INTO app_settings (key, value) VALUES ('forecast_max_age_days', '35'), ('default_lead_days', '30'), ('warm_up_months', '6'), ('warm_up_gamma', '1')
  ON CONFLICT (key) DO NOTHING;

-- Roles. wq_forecast (Database Design §10.2, Must): writes only its two tables; reads only its inputs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wq_forecast') THEN CREATE ROLE wq_forecast NOLOGIN; END IF;
END
$$;
GRANT USAGE ON SCHEMA public TO wq_forecast;
GRANT SELECT ON approved_demand_monthly, part_lead_days, parts, app_settings, forecast_runs, forecast_values TO wq_forecast;
GRANT INSERT, UPDATE ON forecast_runs TO wq_forecast;
GRANT INSERT ON forecast_values TO wq_forecast;
GRANT USAGE, SELECT ON SEQUENCE forecast_run_seq TO wq_forecast;
-- the views read supply_requests and inventory with the owner's rights; wq_forecast has no direct grant on them

GRANT SELECT ON forecast_runs, forecast_values, approved_demand_monthly, part_lead_days, alert_evaluations TO wq_app, wq_projector;
GRANT INSERT ON forecast_runs TO wq_app;                                        -- queue a run (POST /ops/forecasts/runs)
GRANT UPDATE (alerts_evaluated_at) ON forecast_runs TO wq_app;                  -- the Alert Evaluator
GRANT INSERT, UPDATE ON alert_evaluations TO wq_app;
GRANT USAGE, SELECT ON SEQUENCE forecast_run_seq, forecast_alert_seq TO wq_app;
