-- Forecast run ownership (FR-AI-02 recovery). The worker that claims a run records itself here; ownership itself is a
-- session-level advisory lock that PostgreSQL releases when the worker's connection ends, so the service can tell a
-- run whose worker died (lock free) from one still being computed (lock held) without any timeout. A recovered run
-- is marked failed with an explanatory error and keeps claimed_by, so the history shows which worker had it.
ALTER TABLE forecast_runs ADD COLUMN IF NOT EXISTS claimed_by TEXT CHECK (claimed_by IS NULL OR length(claimed_by) <= 120);
