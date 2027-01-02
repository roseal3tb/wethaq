"""Forecast run ownership and crash recovery against a real PostgreSQL (service.py: claim, execute, recover_stale).

Needs a database with every wethaq-api migration applied (npm run migrate) and psycopg installed:
    WETHAQ_FORECAST_TEST_DATABASE_URL=postgres://... python3 -m unittest discover -s tests -v
Skipped when the variable is not set. The tests only touch forecast runs they create (run ids FR-1999-9....), and
refuse to start if another run is queued or running, so they never interfere with a real worker.
"""
from __future__ import annotations

import datetime as dt
import os
import threading
import unittest

URL = os.environ.get("WETHAQ_FORECAST_TEST_DATABASE_URL")

if URL:
    import psycopg

    from wethaq_forecast import service as svc


def _connect():
    return psycopg.connect(URL, autocommit=False)


@unittest.skipUnless(URL, "WETHAQ_FORECAST_TEST_DATABASE_URL is not set")
class RecoveryTest(unittest.TestCase):
    def setUp(self):
        self.admin = psycopg.connect(URL, autocommit=True)
        busy = self.admin.execute("SELECT run_id FROM forecast_runs WHERE state IN ('queued', 'running') AND run_id NOT LIKE 'FR-1999-9%'").fetchall()
        if busy:
            self.skipTest(f"another forecast run is active: {busy}")
        self._cleanup()
        self.conns = []

    def tearDown(self):
        for c in self.conns:
            try:
                c.close()
            except Exception:
                pass
        self._cleanup()
        self.admin.close()

    def _cleanup(self):
        self.admin.execute("DELETE FROM forecast_values WHERE run_id LIKE 'FR-1999-9%'")
        self.admin.execute("DELETE FROM forecast_runs WHERE run_id LIKE 'FR-1999-9%'")

    def conn(self):
        c = _connect(); self.conns.append(c); return c

    def queue(self, run_id: str, trigger: str = "manual", cutoff: str | None = "2026-01"):
        self.admin.execute("INSERT INTO forecast_runs (run_id, trigger, state, data_cutoff) VALUES (%s, %s, 'queued', %s)", (run_id, trigger, cutoff))

    def state(self, run_id: str):
        return self.admin.execute("SELECT state, error, claimed_by FROM forecast_runs WHERE run_id = %s", (run_id,)).fetchone()

    def lock_free(self, run_id: str) -> bool:
        probe = psycopg.connect(URL, autocommit=True)
        try:
            got = probe.execute("SELECT pg_try_advisory_lock(%s, hashtext(%s))", (svc.LOCK_NS, run_id)).fetchone()[0]
            if got:
                probe.execute("SELECT pg_advisory_unlock(%s, hashtext(%s))", (svc.LOCK_NS, run_id))
            return bool(got)
        finally:
            probe.close()

    def test_claim_records_the_owner_and_holds_the_lock(self):
        self.queue("FR-1999-900001")
        worker = self.conn()
        job = svc.claim(worker)
        self.assertEqual(job[0], "FR-1999-900001")
        state, _, owner = self.state("FR-1999-900001")
        self.assertEqual(state, "running")
        self.assertRegex(owner, r":pg\d+$")
        self.assertFalse(self.lock_free("FR-1999-900001"))

    def test_a_live_worker_is_never_recovered_however_long_it_takes(self):
        self.queue("FR-1999-900002")
        worker = self.conn(); svc.claim(worker)
        other = self.conn()
        self.assertEqual(svc.recover_stale(other), [])
        self.assertEqual(self.state("FR-1999-900002")[0], "running")

    def test_a_killed_worker_is_recovered_and_the_active_slot_is_freed(self):
        self.queue("FR-1999-900003")
        worker = self.conn(); svc.claim(worker)
        pid = worker.info.backend_pid
        self.admin.execute("SELECT pg_terminate_backend(%s)", (pid,))          # the worker process dies
        for _ in range(50):
            if not self.admin.execute("SELECT 1 FROM pg_stat_activity WHERE pid = %s", (pid,)).fetchone():
                break
            threading.Event().wait(0.1)
        other = self.conn()
        self.assertEqual(svc.recover_stale(other), ["FR-1999-900003"])
        state, error, owner = self.state("FR-1999-900003")
        self.assertEqual(state, "failed")
        self.assertIn(svc.RECOVERED, error)
        self.assertIn(f"pg{pid}", owner)                                         # the history keeps who had it
        self.queue("FR-1999-900004")                                               # the single active slot is free again
        self.assertEqual(self.state("FR-1999-900004")[0], "queued")

    def test_two_recoverers_recover_a_run_once(self):
        self.queue("FR-1999-900005")
        worker = self.conn(); svc.claim(worker); worker.close()
        a, b = self.conn(), self.conn()
        results = []
        threads = [threading.Thread(target=lambda c=c: results.append(svc.recover_stale(c))) for c in (a, b)]
        for t in threads: t.start()
        for t in threads: t.join()
        self.assertEqual(sorted(r for rs in results for r in rs), ["FR-1999-900005"])
        self.assertEqual(self.admin.execute("SELECT count(*) FROM forecast_runs WHERE run_id = 'FR-1999-900005' AND state = 'failed'").fetchone()[0], 1)

    def test_a_worker_that_lost_its_run_keeps_no_values(self):
        self.queue("FR-1999-900006")
        worker = self.conn(); job = svc.claim(worker)
        self.admin.execute("UPDATE forecast_runs SET state = 'failed', error = 'marked failed elsewhere' WHERE run_id = 'FR-1999-900006'")
        self.assertEqual(svc.execute(worker, *job), "failed")
        state, error, _ = self.state("FR-1999-900006")
        self.assertEqual((state, error), ("failed", "marked failed elsewhere"))
        self.assertEqual(self.admin.execute("SELECT count(*) FROM forecast_values WHERE run_id = 'FR-1999-900006'").fetchone()[0], 0)
        self.assertTrue(self.lock_free("FR-1999-900006"))

    def test_a_normal_run_succeeds_and_releases_its_lock(self):
        self.queue("FR-1999-900007")
        worker = self.conn()
        job = svc.claim(worker)
        self.assertEqual(svc.execute(worker, *job), "succeeded")
        self.assertEqual(self.state("FR-1999-900007")[0], "succeeded")
        self.assertTrue(self.lock_free("FR-1999-900007"))
        self.assertEqual(svc.recover_stale(self.conn()), [])

    def test_a_run_claimed_by_an_older_worker_is_left_for_an_operator(self):
        self.queue("FR-1999-900009")
        self.admin.execute("UPDATE forecast_runs SET state = 'running', started_at = now() WHERE run_id = 'FR-1999-900009'")  # pre-019 claim
        self.assertEqual(svc.recover_stale(self.conn()), [])
        self.assertEqual(self.state("FR-1999-900009")[0], "running")

    def test_only_the_claiming_session_can_finish_a_run(self):          # fencing by claimed_by
        self.queue("FR-1999-900010")
        worker = self.conn(); job = svc.claim(worker)
        self.admin.execute("UPDATE forecast_runs SET claimed_by = 'another-host:1:pg1' WHERE run_id = 'FR-1999-900010'")
        self.assertEqual(svc.execute(worker, *job), "failed")
        state, error, owner = self.state("FR-1999-900010")
        self.assertEqual((state, error, owner), ("running", None, "another-host:1:pg1"))   # nothing written by the fenced worker
        self.assertEqual(self.admin.execute("SELECT count(*) FROM forecast_values WHERE run_id = 'FR-1999-900010'").fetchone()[0], 0)

    def test_two_workers_racing_for_one_queued_run_claim_it_once(self):
        self.queue("FR-1999-900011")
        a, b = self.conn(), self.conn()
        got = []
        threads = [threading.Thread(target=lambda c=c: got.append(svc.claim(c))) for c in (a, b)]
        for t in threads: t.start()
        for t in threads: t.join()
        self.assertEqual(sorted(str(x and x[0]) for x in got), ["FR-1999-900011", "None"])

    def test_connect_sets_server_side_keepalives(self):
        c = svc.connect(URL, None); self.conns.append(c)
        with c.cursor() as cur:
            vals = {k: cur.execute(f"SHOW {k}").fetchone()[0] for k in svc.KEEPALIVE}
        self.assertEqual(vals, {"tcp_keepalives_idle": "30", "tcp_keepalives_interval": "10", "tcp_keepalives_count": "3"})

    def test_a_restarted_worker_finishes_the_queue_after_recovery(self):
        self.queue("FR-1999-900012")
        dead = self.conn(); svc.claim(dead); dead.close()                  # crash
        restarted = self.conn()
        self.assertEqual(svc.run_pass(restarted, monthly=False), [])       # recovers 012; nothing else queued
        self.assertEqual(self.state("FR-1999-900012")[0], "failed")
        self.queue("FR-1999-900013")
        self.assertEqual(svc.run_pass(restarted, monthly=False), [("FR-1999-900013", "succeeded")])

    def test_a_recovered_monthly_run_is_queued_again(self):
        cutoff = svc.month_add(svc.current_month(), -1)
        if self.admin.execute("SELECT 1 FROM forecast_runs WHERE trigger = 'monthly' AND data_cutoff = %s AND state <> 'failed'", (cutoff,)).fetchone():
            self.skipTest(f"a monthly run for {cutoff} already exists in this database")
        self.queue("FR-1999-900008", "monthly", cutoff)
        worker = self.conn(); svc.claim(worker); worker.close()
        other = self.conn()
        self.assertEqual(svc.recover_stale(other), ["FR-1999-900008"])
        new_id = svc.ensure_monthly(other)
        self.assertIsNotNone(new_id)
        self.admin.execute("DELETE FROM forecast_runs WHERE run_id = %s", (new_id,))

    def test_the_monthly_run_follows_the_calendar_in_riyadh(self):
        # FR-AI-02: what the service decides on each pass, with the clock moved over two month ends. Years before this
        # system, so no real run has these cutoffs.
        at = lambda *a: dt.datetime(*a, tzinfo=dt.timezone.utc)
        worker = self.conn(); made = []

        def tick(now):
            run_id = svc.ensure_monthly(worker, now)
            if run_id:
                made.append(run_id)
                trigger, state, cutoff = self.admin.execute("SELECT trigger, state, data_cutoff FROM forecast_runs WHERE run_id = %s", (run_id,)).fetchone()
                self.assertEqual((trigger, state), ("monthly", "queued"))
                return cutoff
            return None

        try:
            self.assertEqual(tick(at(1998, 2, 28, 20, 59, 59)), "1998-01")     # 23:59:59 on 28 February in Riyadh
            self.assertIsNone(tick(at(1998, 2, 28, 20, 59, 59)))               # every later pass of the same month: nothing
            self.assertIsNone(tick(at(1998, 2, 28, 21, 0, 0)))                 # March, but a run is still active: next pass
            self.admin.execute("UPDATE forecast_runs SET state = 'failed', finished_at = now(), error = 'test' WHERE run_id = %s", (made[0],))
            self.assertEqual(tick(at(1998, 2, 28, 21, 0, 0)), "1998-02")       # 00:00 on 1 March in Riyadh: the new month, once
            self.assertIsNone(tick(at(1998, 3, 31, 20, 59, 59)))
        finally:
            for run_id in made:
                self.admin.execute("DELETE FROM forecast_runs WHERE run_id = %s", (run_id,))


if __name__ == "__main__":
    unittest.main()
