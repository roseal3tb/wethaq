"""The Wethaq forecast service (Implementation Plan P5-01..P5-03; FDP-10; Database Design V1.2 §5.7 and §10.2).

One loop, one connection, database role wq_forecast (BR-14): it may read approved_demand_monthly, part_lead_days,
parts, app_settings and forecast_manual_estimates, and write forecast_runs and forecast_values. Nothing else: no purchase table, no alert, no
Fabric identity. A forecast never approves or orders anything; the Alert Evaluator (API) and a person do the rest.

Each pass:
  1. If no monthly run exists for the last complete month (Asia/Riyadh), queue one (FR-AI-01, monthly).
  2. Recover runs whose worker ended (see below).
  3. Claim the oldest queued run (FOR UPDATE SKIP LOCKED), take its ownership lock, mark it running.
  4. Read the inputs, run the model, insert forecast_values, mark the run succeeded with its sha256 (NFR-05),
     or failed with the error; then release the ownership lock.

Ownership and recovery (no timeout). The worker that claims a run holds a session-level PostgreSQL advisory lock
on it for as long as it works on it. PostgreSQL releases that lock when the worker's connection ends, including when
the process is killed. A run that is 'running' and whose lock can be taken therefore has no live worker: recovery
marks it failed (the error says so, with the recovering worker), which frees the single active-run slot; the
monthly run is queued again on the next pass, and a manual run can be requested again. A run whose worker is alive,
however slow, keeps its lock and is never touched. The values and the final state are written in one transaction,
so a recovered run never has partial values. Needs a direct (session) connection, not a transaction-pooling proxy.

Cutoff (the last month of demand used): a monthly run uses the last complete month; a manual run (POST
/ops/forecasts/runs) uses the current month to date, so a run asked for today reflects today's approvals.

  python3 -m wethaq_forecast.service --once      one pass, then exit (used by tests and the E2E)
  python3 -m wethaq_forecast.service             loop every FORECAST_POLL_S seconds (default 30)

Environment: DATABASE_URL (required); FORECAST_DB_ROLE (default wq_forecast; empty to stay the login role).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
import os
import signal
import socket
import sys
import time
from zoneinfo import ZoneInfo

import psycopg

from .model import MODEL_VERSION, Params, digest, forecast, month_add

RIYADH = ZoneInfo("Asia/Riyadh")
log = logging.getLogger("wethaq-forecast")
LOCK_NS = 0x57514652                     # advisory-lock namespace for forecast runs ('WQFR')
RECOVERED = "recovered: the worker that claimed this run ended before finishing"


def worker_id(conn) -> str:
    with conn.cursor() as cur:
        cur.execute("SELECT pg_backend_pid()")
        pid = cur.fetchone()[0]
    return f"{socket.gethostname()}:{os.getpid()}:pg{pid}"[:120]


def _try_lock(cur, run_id: str) -> bool:
    cur.execute("SELECT pg_try_advisory_lock(%s, hashtext(%s))", (LOCK_NS, run_id))
    return bool(cur.fetchone()[0])


def _unlock(conn, run_id: str) -> None:
    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_unlock(%s, hashtext(%s))", (LOCK_NS, run_id))
    conn.commit()


def recover_stale(conn) -> list[str]:
    """Marks failed every running run that no live worker owns (its advisory lock is free). Returns their ids."""
    recovered = []
    me = worker_id(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT run_id, claimed_by FROM forecast_runs WHERE state = 'running' ORDER BY run_id FOR UPDATE SKIP LOCKED")
        for run_id, owner in cur.fetchall():
            if owner is None:
                # Claimed by a worker older than migration 019, which holds no lock: a free lock proves nothing, so the
                # run is left for an operator (forecast-service/README.md, "Upgrading").
                log.warning("run %s is running without an owner record; not recovered automatically", run_id)
                continue
            if not _try_lock(cur, run_id):
                continue                                     # a live worker holds it: leave it alone
            try:
                cur.execute("""UPDATE forecast_runs SET state = 'failed', finished_at = now(), error = %s
                               WHERE run_id = %s AND state = 'running'""", (f"{RECOVERED} (recovered by {me})", run_id))
                recovered.append(run_id)
            finally:
                cur.execute("SELECT pg_advisory_unlock(%s, hashtext(%s))", (LOCK_NS, run_id))
    conn.commit()
    for run_id in recovered:
        log.warning("run %s %s", run_id, RECOVERED)
    return recovered


def current_month(now: dt.datetime | None = None) -> str:
    n = (now or dt.datetime.now(dt.timezone.utc)).astimezone(RIYADH)
    return f"{n.year:04d}-{n.month:02d}"


KEEPALIVE = {"tcp_keepalives_idle": 30, "tcp_keepalives_interval": 10, "tcp_keepalives_count": 3}


def connect(url: str, role: str | None) -> psycopg.Connection:
    """One direct session. Keepalives on both ends bound how long a vanished worker can keep its ownership lock: the
    client side notices a dead server, and the server-side settings (per session, no superuser needed) make PostgreSQL
    end the backend of a worker that disappeared without closing its socket, about 60 s later, which releases the
    lock. client_connection_check_interval does the same while a query runs (PostgreSQL 14+)."""
    conn = psycopg.connect(url, autocommit=False, keepalives=1, keepalives_idle=30, keepalives_interval=10, keepalives_count=3)
    with conn.cursor() as cur:
        for k, v in KEEPALIVE.items():
            cur.execute(psycopg.sql.SQL("SET {} = {}").format(psycopg.sql.Identifier(k), psycopg.sql.Literal(v)))
        cur.execute("SELECT set_config('client_connection_check_interval', '10s', false) WHERE current_setting('server_version_num')::int >= 140000")
    conn.commit()
    if role:
        with conn.cursor() as cur:
            cur.execute(psycopg.sql.SQL("SET ROLE {}").format(psycopg.sql.Identifier(role)))
        conn.commit()
    return conn


def setting(cur, key: str, default):
    cur.execute("SELECT value FROM app_settings WHERE key = %s", (key,))
    row = cur.fetchone()
    if not row or row[0] is None:
        return default
    v = row[0]
    return json.loads(v) if isinstance(v, str) else v


def ensure_monthly(conn, now: dt.datetime | None = None) -> str | None:
    """Queue the monthly run for the last complete month, once (forecast_runs_monthly_idx makes it idempotent)."""
    cutoff = month_add(current_month(now), -1)
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM forecast_runs WHERE trigger = 'monthly' AND data_cutoff = %s AND state <> 'failed'", (cutoff,))
        if cur.fetchone():
            conn.rollback(); return None
        cur.execute("SELECT 1 FROM forecast_runs WHERE state IN ('queued', 'running')")
        if cur.fetchone():
            conn.rollback(); return None                      # one active run at a time; try again next pass
        cur.execute("SELECT nextval('forecast_run_seq')")
        run_id = f"FR-{current_month(now)[:4]}-{cur.fetchone()[0]:06d}"
        try:
            cur.execute("INSERT INTO forecast_runs (run_id, trigger, state, data_cutoff) VALUES (%s, 'monthly', 'queued', %s)", (run_id, cutoff))
            conn.commit()
        except psycopg.errors.UniqueViolation:
            conn.rollback(); return None
    log.info("queued monthly run %s for %s", run_id, cutoff)
    return run_id


def claim(conn) -> tuple[str, str, str | None] | None:
    """Claims the oldest queued run. The ownership lock is taken before 'running' is committed, so no other worker
    can ever see this run running without its owner's lock."""
    me = worker_id(conn)
    with conn.cursor() as cur:
        cur.execute("""SELECT run_id, trigger, data_cutoff FROM forecast_runs WHERE state = 'queued'
                        ORDER BY requested_at, run_id LIMIT 1 FOR UPDATE SKIP LOCKED""")
        row = cur.fetchone()
        if not row:
            conn.rollback(); return None
        if not _try_lock(cur, row[0]):                      # held by a session that has not let go: skip this pass
            conn.rollback(); return None
        cur.execute("UPDATE forecast_runs SET state = 'running', started_at = now(), claimed_by = %s WHERE run_id = %s", (me, row[0]))
    try:
        conn.commit()
    except Exception:
        conn.rollback(); _unlock(conn, row[0]); raise
    return row[0], row[1], row[2]


def load_inputs(cur, cutoff: str):
    cur.execute("SELECT part_id, demand_class, criticality FROM part_lead_days WHERE in_scope ORDER BY part_id")
    parts = {p: f"{dc}|{cr}" for p, dc, cr in cur.fetchall()}
    cur.execute("SELECT part_id, month, approved_qty FROM approved_demand_monthly WHERE month <= %s", (cutoff,))
    demand: dict[str, dict[str, int]] = {}
    for p, m, q in cur.fetchall():
        demand.setdefault(p, {})[m] = int(q)
    # FR-AI-08: the latest documented manual estimate of each part, for parts with no history and no group
    cur.execute("""SELECT DISTINCT ON (part_id) part_id, monthly_qty, lower_qty, upper_qty FROM forecast_manual_estimates
                   ORDER BY part_id, entered_at DESC, estimate_id DESC""")
    manual = {p: (float(v), float(lo), float(up)) for p, v, lo, up in cur.fetchall() if p in parts}
    return demand, parts, manual


def execute(conn, run_id: str, trigger: str, cutoff: str | None, now: dt.datetime | None = None) -> str:
    cutoff = cutoff or (current_month(now) if trigger == "manual" else month_add(current_month(now), -1))
    try:
        with conn.cursor() as cur:
            params = Params(warm_up_months=int(setting(cur, "warm_up_months", 6)), gamma=float(setting(cur, "warm_up_gamma", 1)))
            demand, parts, manual = load_inputs(cur, cutoff)
            rows = forecast(demand, parts, cutoff, params, manual)
            sha = digest(cutoff, params, rows)
            cur.executemany("""INSERT INTO forecast_values (run_id, part_id, month, method, regime, value, lower, upper, history_months, alpha)
                               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                            [(run_id, r["part_id"], r["month"], r["method"], r["regime"], f'{r["value"]:.4f}', f'{r["lower"]:.4f}',
                              f'{r["upper"]:.4f}', r["history_months"], None if r["alpha"] is None else f'{r["alpha"]:.4f}') for r in rows])
            cur.execute("""UPDATE forecast_runs SET state = 'succeeded', finished_at = now(), data_cutoff = %s, code_version = %s,
                                  params = %s, sha256 = %s, error = NULL WHERE run_id = %s AND state = 'running' AND claimed_by = %s""",
                        (cutoff, MODEL_VERSION, json.dumps(params.as_dict(), sort_keys=True), sha, run_id, worker_id(conn)))
            if cur.rowcount != 1:
                raise RuntimeError(f"run {run_id} is no longer running; its values were not kept")
        conn.commit()
        log.info("run %s succeeded: cutoff %s, %d parts, %d rows, sha256 %s", run_id, cutoff, len({r['part_id'] for r in rows}), len(rows), sha)
        return "succeeded"
    except Exception as e:                                   # a failed run is recorded, never left running
        conn.rollback()
        with conn.cursor() as cur:
            cur.execute("UPDATE forecast_runs SET state = 'failed', finished_at = now(), error = %s WHERE run_id = %s AND state = 'running' AND claimed_by = %s", (str(e)[:500], run_id, worker_id(conn)))
        conn.commit()
        log.error("run %s failed: %s", run_id, e)
        return "failed"
    finally:
        _unlock(conn, run_id)


def run_pass(conn, monthly: bool = True) -> list[tuple[str, str]]:
    done = []
    recover_stale(conn)
    if monthly:
        ensure_monthly(conn)
    while (job := claim(conn)) is not None:
        done.append((job[0], execute(conn, *job)))
    return done


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="wethaq-forecast")
    ap.add_argument("--once", action="store_true", help="one pass, then exit")
    ap.add_argument("--no-monthly", action="store_true", help="do not queue the monthly run (tests)")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    url = os.environ.get("DATABASE_URL")
    if not url:
        print("DATABASE_URL is required", file=sys.stderr); return 2
    role = os.environ.get("FORECAST_DB_ROLE", "wq_forecast") or None
    conn = connect(url, role)
    if args.once:
        for run_id, state in run_pass(conn, not args.no_monthly):
            print(f"{run_id} {state}")
        return 0
    stop = False
    def _stop(*_):
        nonlocal stop; stop = True
    signal.signal(signal.SIGTERM, _stop); signal.signal(signal.SIGINT, _stop)
    poll = float(os.environ.get("FORECAST_POLL_S", "30"))
    while not stop:
        try:
            run_pass(conn, not args.no_monthly)
        except psycopg.OperationalError as e:
            log.error("database: %s; reconnecting", e)
            time.sleep(poll); conn = connect(url, role); continue
        time.sleep(poll)
    return 0


if __name__ == "__main__":
    sys.exit(main())
