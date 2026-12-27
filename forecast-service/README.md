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

## Model 1.3 (27 Dec 2026)

A part's history now starts at its own first month with demand, not at the first month of any part. Before, a new part
next to an old one was given years of zero months, which pushed its forecast towards zero. For SBA the first interval is
now the mean interval of the part itself, because its series no longer begins with a gap. Runs made with 1.2 keep their stored values and version;
the next run uses 1.3. No migration is needed. Walk-forward results of both versions: `analysis/README.md`.
Known limit: a part with a short, intermittent history is forecast too high (1.89 times its demand in
`docs/gp2/evidence/audit-closure-20261227/WA-33_late_parts.txt`), because the introduction month of a part is not stored.

## Upgrading (migrations 019 and 020, model 1.2)

1. Stop every forecast worker. Check that no run is `running` (`SELECT run_id, state, claimed_by FROM forecast_runs WHERE state IN ('queued','running')`).
2. Back up, then `npm run migrate` in `wethaq-api` (applies 019 `claimed_by` and 020 `forecast_manual_estimates`).
3. Start the new worker. A new worker against a database without 020 fails its run with
   `relation "forecast_manual_estimates" does not exist` (recorded as failed, nothing left running): migrate first.
4. Never run old and new workers together: an old worker records no `claimed_by` and holds no lock.

Recovery rules: only runs with a `claimed_by` are recovered automatically. A run left `running` by a pre-019 worker
(no `claimed_by`) is logged and left for an operator, because a free lock proves nothing for it. After confirming no
old worker is running:
`UPDATE forecast_runs SET state = 'failed', finished_at = now(), error = 'operator: worker of an older version stopped' WHERE run_id = '<id>' AND state = 'running' AND claimed_by IS NULL;`

Fencing: a worker finishes a run (succeeded or failed) only while `claimed_by` still names its own session
(host:pid:backend pid), so a worker whose run was recovered or reassigned cannot write values or a final state.
Keepalives: the service sets `tcp_keepalives_*` (30 s / 10 s / 3) for its session and `client_connection_check_interval`
10 s, so PostgreSQL ends the backend of a worker that vanished without closing its connection after about a minute,
and the run becomes recoverable on the next pass of any worker.
