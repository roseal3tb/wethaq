"""The Wethaq forecast service (Implementation Plan P5-01..P5-03; FDP-10; Database Design V1.2 §5.7 and §10.2).

One loop, one connection, database role wq_forecast (BR-14): it may read approved_demand_monthly, part_lead_days,
parts and app_settings, and write forecast_runs and forecast_values. Nothing else: no purchase table, no alert, no
Fabric identity. A forecast never approves or orders anything; the Alert Evaluator (API) and a person do the rest.

Each pass:
  1. If no monthly run exists for the last complete month (Asia/Riyadh), queue one (FR-AI-01, monthly).
  2. Claim the oldest queued run (FOR UPDATE SKIP LOCKED), mark it running.
  3. Read the inputs, run the model, insert forecast_values, mark the run succeeded with its sha256 (NFR-05),
     or failed with the error.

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
import sys
import time
from zoneinfo import ZoneInfo

import psycopg

from .model import MODEL_VERSION, Params, digest, forecast, month_add

RIYADH = ZoneInfo("Asia/Riyadh")
log = logging.getLogger("wethaq-forecast")


def current_month(now: dt.datetime | None = None) -> str:
    n = (now or dt.datetime.now(dt.timezone.utc)).astimezone(RIYADH)
    return f"{n.year:04d}-{n.month:02d}"


def connect(url: str, role: str | None) -> psycopg.Connection:
    conn = psycopg.connect(url, autocommit=False)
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
    with conn.cursor() as cur:
        cur.execute("""SELECT run_id, trigger, data_cutoff FROM forecast_runs WHERE state = 'queued'
                        ORDER BY requested_at, run_id LIMIT 1 FOR UPDATE SKIP LOCKED""")
        row = cur.fetchone()
        if not row:
            conn.rollback(); return None
        cur.execute("UPDATE forecast_runs SET state = 'running', started_at = now() WHERE run_id = %s", (row[0],))
    conn.commit()
    return row[0], row[1], row[2]


def load_inputs(cur, cutoff: str):
    cur.execute("SELECT part_id, demand_class, criticality FROM part_lead_days WHERE in_scope ORDER BY part_id")
    parts = {p: f"{dc}|{cr}" for p, dc, cr in cur.fetchall()}
    cur.execute("SELECT part_id, month, approved_qty FROM approved_demand_monthly WHERE month <= %s", (cutoff,))
    demand: dict[str, dict[str, int]] = {}
    for p, m, q in cur.fetchall():
        demand.setdefault(p, {})[m] = int(q)
    return demand, parts


def execute(conn, run_id: str, trigger: str, cutoff: str | None, now: dt.datetime | None = None) -> str:
    cutoff = cutoff or (current_month(now) if trigger == "manual" else month_add(current_month(now), -1))
    try:
        with conn.cursor() as cur:
            params = Params(warm_up_months=int(setting(cur, "warm_up_months", 6)), gamma=float(setting(cur, "warm_up_gamma", 1)))
            demand, parts = load_inputs(cur, cutoff)
            rows = forecast(demand, parts, cutoff, params)
            sha = digest(cutoff, params, rows)
            cur.executemany("""INSERT INTO forecast_values (run_id, part_id, month, method, regime, value, lower, upper, history_months, alpha)
                               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                            [(run_id, r["part_id"], r["month"], r["method"], r["regime"], f'{r["value"]:.4f}', f'{r["lower"]:.4f}',
                              f'{r["upper"]:.4f}', r["history_months"], None if r["alpha"] is None else f'{r["alpha"]:.4f}') for r in rows])
            cur.execute("""UPDATE forecast_runs SET state = 'succeeded', finished_at = now(), data_cutoff = %s, code_version = %s,
                                  params = %s, sha256 = %s, error = NULL WHERE run_id = %s""",
                        (cutoff, MODEL_VERSION, json.dumps(params.as_dict(), sort_keys=True), sha, run_id))
        conn.commit()
        log.info("run %s succeeded: cutoff %s, %d parts, %d rows, sha256 %s", run_id, cutoff, len({r['part_id'] for r in rows}), len(rows), sha)
        return "succeeded"
    except Exception as e:                                   # a failed run is recorded, never left running
        conn.rollback()
        with conn.cursor() as cur:
            cur.execute("UPDATE forecast_runs SET state = 'failed', finished_at = now(), error = %s WHERE run_id = %s", (str(e)[:500], run_id))
        conn.commit()
        log.error("run %s failed: %s", run_id, e)
        return "failed"


def run_pass(conn, monthly: bool = True) -> list[tuple[str, str]]:
    done = []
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
