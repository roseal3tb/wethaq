# Wethaq forecast service (GP2 Phase 05)

Computes the monthly demand forecast per part from approved GP2 requests and stores it for the API.
It does not raise alerts, approve needs or order anything (BR-14): the API's Alert Evaluator compares the
forecast with the inventory position, and a Warehouse user may convert an alert into a purchase need,
which Management then decides as any other need.

- Input: the views `approved_demand_monthly` and `part_lead_days` (in-scope parts: those with an authorized policy).
- Output: `forecast_runs` (state, data cutoff, parameters, sha256 of the canonical outputs) and `forecast_values`.
- Database role: `wq_forecast` (migration 016): reads its inputs, writes only those two tables.
- Model (`wethaq_forecast/model.py`): SES or SBA (alpha 0.1, ADI >= 1.32) for parts with at least
  `warm_up_months` of history; a warm-up blend `alpha = min(1, k/N)^gamma` with the group mean before that;
  the group mean (demand class x criticality) for a part with no history; no row at all when there is neither.
  A missing forecast is never stored as zero.

```
pip install -r requirements.txt
DATABASE_URL=postgres://... python3 -m wethaq_forecast.service --once   # one pass (queues the monthly run if due, runs queued runs)
DATABASE_URL=postgres://... python3 -m wethaq_forecast.service          # loop, every FORECAST_POLL_S seconds (default 30)
python3 -m unittest discover -s tests                                   # model tests, standard library only
```

`FORECAST_DB_ROLE` (default `wq_forecast`) is the role the service switches to after connecting; the login
role must be a member of it.

## Operational limitations

The range uses a normal-style multiplier of 1.645 on estimated residual or group spread; empirical 90% coverage has not been established.
A worker that dies after claiming a run (crash, kill, lost connection) no longer blocks new runs: the claiming worker
holds a session-level advisory lock on the run, which PostgreSQL releases when its connection ends, and each pass
marks failed any running run whose lock is free (`recover_stale`). A slow but live worker keeps its lock and is never
touched; there is no timeout. The monthly run is queued again on the next pass; a manual run can be requested again.
`forecast_runs.claimed_by` (migration 019) records which worker had each run. Run the service on a direct PostgreSQL
connection (session locks do not survive a transaction-pooling proxy). Before upgrading, stop workers of the previous
version: their claims hold no lock. Integration tests: `tests/test_recovery.py` (needs WETHAQ_FORECAST_TEST_DATABASE_URL).
