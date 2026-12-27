"""Unit tests of the forecast model (P5-02, P5-07; AI-T3, NFR-05). Run: python3 -m unittest discover -s tests"""
import unittest

from wethaq_forecast.model import Params, canonical, digest, forecast, month_add, months_between, sba, ses, warm_up_alpha


class Calendar(unittest.TestCase):
    def test_months(self):
        self.assertEqual(month_add("2026-11", 2), "2027-01")
        self.assertEqual(month_add("2026-01", -1), "2025-12")
        self.assertEqual(months_between("2026-10", "2026-12"), 3)
        self.assertEqual(months_between("2026-12", "2026-10"), 0)


class WarmUpAlpha(unittest.TestCase):
    def test_bounds(self):                                   # AI-T3: k > N gives 1; always 0 <= alpha <= 1
        self.assertEqual(warm_up_alpha(9, 6, 1.0), 1.0)
        self.assertAlmostEqual(warm_up_alpha(3, 6, 1.0), 0.5)
        self.assertAlmostEqual(warm_up_alpha(3, 6, 2.0), 0.25)
        self.assertEqual(warm_up_alpha(0, 6, 0.5), 0.0)
        for k in range(0, 20):
            for g in (0.1, 0.5, 1, 3):
                self.assertTrue(0 <= warm_up_alpha(k, 6, g) <= 1)

    def test_requires_positive_n_and_gamma(self):
        with self.assertRaises(ValueError): warm_up_alpha(1, 0, 1.0)
        with self.assertRaises(ValueError): warm_up_alpha(1, 6, 0.0)
        with self.assertRaises(ValueError): Params(warm_up_months=0)
        with self.assertRaises(ValueError): Params(gamma=-1)


class Methods(unittest.TestCase):
    def test_ses_and_sba_match_the_evaluated_baselines(self):
        y = [4.0, 0, 0, 6, 0, 2]
        level, _ = ses(y)
        l = y[0]
        for v in y[1:]: l += 0.1 * (v - l)
        self.assertAlmostEqual(level, l)
        f, _ = sba([0, 3.0, 0, 0, 3])
        self.assertAlmostEqual(f, 3 / (2 + 0.1 * (3 - 2)) * 0.95)
        f, _ = sba([3.0, 0, 0, 3], first_interval=2.0)       # the service starts the interval at the own mean interval
        self.assertAlmostEqual(f, 3 / (2 + 0.1 * (3 - 2)) * 0.95)


GROUPS = {"P1": "Lumpy|Standard", "P2": "Lumpy|Standard", "P3": "Lumpy|Standard", "P4": "Smooth|Critical"}


class Regimes(unittest.TestCase):
    def test_established_warm_up_cold_start_and_none(self):
        demand = {"P1": {f"2026-{m:02d}": 5 for m in range(1, 13)}, "P2": {"2026-11": 2, "2026-12": 4}}
        rows = forecast(demand, GROUPS, "2026-12", Params(horizon=3))
        by = {(r["part_id"], r["month"]): r for r in rows}
        self.assertEqual(by[("P1", "2027-01")]["regime"], "established")
        self.assertEqual(by[("P1", "2027-01")]["method"], "SES")
        self.assertAlmostEqual(by[("P1", "2027-01")]["value"], 5.0)
        self.assertEqual(by[("P2", "2027-01")]["regime"], "warm_up")
        self.assertAlmostEqual(by[("P2", "2027-01")]["alpha"], round((2 / 6), 4))
        self.assertEqual(by[("P3", "2027-03")]["regime"], "cold_start")         # FR-AI-08: the group estimate
        self.assertNotIn(("P4", "2027-01"), by)                                 # no history, no group: no row, never a zero
        self.assertEqual(len(rows), 3 * 3)
        for r in rows:
            self.assertTrue(0 <= r["lower"] <= r["value"] <= r["upper"])

    def test_manual_estimate_only_when_no_history_and_no_group(self):   # FR-AI-08
        demand = {"P1": {f"2026-{m:02d}": 5 for m in range(1, 13)}, "P2": {"2026-11": 2, "2026-12": 4}}
        manual = {"P4": (3.0, 1.0, 6.0), "P3": (99.0, 90.0, 120.0), "P1": (99.0, 90.0, 120.0)}
        by = {(r["part_id"], r["month"]): r for r in forecast(demand, GROUPS, "2026-12", Params(horizon=2), manual)}
        p4 = by[("P4", "2027-02")]
        self.assertEqual((p4["method"], p4["regime"], p4["value"], p4["lower"], p4["upper"], p4["history_months"]),
                         ("manual_estimate", "cold_start", 3.0, 1.0, 6.0, 0))
        self.assertEqual(by[("P3", "2027-01")]["method"], "group_mean")           # a group estimate comes first
        self.assertEqual(by[("P1", "2027-01")]["method"], "SES")                  # own history comes first
        self.assertNotIn(("P4", "2027-01"), {(r["part_id"], r["month"]) for r in forecast(demand, GROUPS, "2026-12", Params(horizon=2))})

    def test_manual_estimate_gives_way_when_history_or_a_group_appears(self):   # FR-AI-08 scenarios 7 and 8
        manual = {"P4": (3.0, 1.0, 6.0)}
        own = {(r["part_id"]): r for r in forecast({"P4": {"2026-12": 2}}, GROUPS, "2026-12", Params(horizon=1), manual)}
        self.assertEqual((own["P4"]["regime"], own["P4"]["method"]), ("warm_up", "SES"))     # its own month of demand wins
        groups = dict(GROUPS, P5="Smooth|Critical")
        grp = {(r["part_id"]): r for r in forecast({"P5": {f"2026-{m:02d}": 4 for m in range(1, 13)}}, groups, "2026-12", Params(horizon=1), manual)}
        self.assertEqual((grp["P4"]["regime"], grp["P4"]["method"]), ("cold_start", "group_mean"))   # a peer with history wins
        self.assertAlmostEqual(grp["P4"]["value"], 4.0)

    def test_only_months_up_to_the_cutoff_are_used(self):
        a = forecast({"P1": {"2026-11": 3, "2026-12": 3, "2027-01": 90}}, {"P1": "g"}, "2026-12", Params(horizon=1))
        b = forecast({"P1": {"2026-11": 3, "2026-12": 3}}, {"P1": "g"}, "2026-12", Params(horizon=1))
        self.assertEqual(a, b)

    def test_series_start_at_the_parts_own_first_demand(self):    # WA-33: this was the first month of any part
        demand = {"P1": {f"2026-{m:02d}": 5 for m in range(1, 13)}, "P2": {"2026-11": 6, "2026-12": 6}}
        r = {x["part_id"]: x for x in forecast(demand, {"P1": "a", "P2": "b"}, "2026-12", Params(horizon=1))}
        self.assertEqual((r["P2"]["history_months"], r["P2"]["regime"], r["P2"]["method"], r["P2"]["value"]), (2, "warm_up", "SES", 6.0))

    def test_an_unrelated_older_part_does_not_change_a_forecast(self):   # WA-33
        old = {"OLD": {f"{y}-{m:02d}": 3 for y in (2024, 2025, 2026) for m in range(1, 13)}}
        months = [f"2026-{m:02d}" for m in range(1, 13)]
        # Version 1.2 gave 0.978, 0.610 and 0.452 for these three parts, beside a part whose demand is 24 months older.
        cases = {"steady 10 a month for 11 months": ({m: 10 for m in months[1:]}, "SES", 10.0),
                 "10 every second month": ({m: 10 for m in months[0::2]}, "SBA", 4.75),
                 "10 every fourth month": ({m: 10 for m in months[0::4]}, "SBA", 2.375)}
        for name, (own, method, value) in cases.items():
            alone = forecast({"NEW": own}, {"NEW": "a"}, "2026-12", Params(horizon=1))
            beside = [r for r in forecast({"NEW": own, **old}, {"NEW": "a", "OLD": "b"}, "2026-12", Params(horizon=1)) if r["part_id"] == "NEW"]
            self.assertEqual(alone, beside, name)
            self.assertEqual((alone[0]["method"], alone[0]["regime"], alone[0]["value"]), (method, "established", value), name)

    def test_intermittent_uses_sba(self):
        demand = {"P1": {"2026-01": 4, "2026-04": 4, "2026-08": 4, "2026-12": 4}}
        rows = forecast(demand, {"P1": "g"}, "2026-12", Params(horizon=1))
        self.assertEqual(rows[0]["method"], "SBA")


class Reproducible(unittest.TestCase):
    def test_same_input_same_sha256(self):                  # NFR-05
        demand = {"P1": {"2026-10": 1, "2026-12": 7}, "P2": {"2026-12": 3}}
        p = Params(horizon=2)
        r1 = forecast(demand, GROUPS, "2026-12", p); r2 = forecast(dict(reversed(list(demand.items()))), GROUPS, "2026-12", p)
        self.assertEqual(digest("2026-12", p, r1), digest("2026-12", p, r2))
        changed = [dict(r) for r in r1]; changed[0]["value"] += 1
        self.assertNotEqual(digest("2026-12", p, r1), digest("2026-12", p, changed))

    def test_canonical_text_is_fixed(self):
        rows = [{"part_id": "P1", "month": "2027-01", "method": "SES", "regime": "established", "value": 2.5, "lower": 0.0, "upper": 5.0, "history_months": 7, "alpha": None}]
        self.assertEqual(canonical("2026-12", Params(horizon=1), rows),
                         '{"cutoff":"2026-12","model":"wethaq-forecast 1.3","params":{"adi_cutoff":"1.3200","gamma":"1.0000","horizon":"1.0000","smoothing":"0.1000","warm_up_months":"6.0000"},'
                         '"rows":[{"alpha":null,"history_months":7,"lower":"0.0000","method":"SES","month":"2027-01","part_id":"P1","regime":"established","upper":"5.0000","value":"2.5000"}]}')

    def test_shared_fixture_with_the_api(self):             # the API test (gp2-phase05.test.ts) checks canonicalRun gives the same sha256
        rows = [{"part_id": "SP-002", "month": "2027-01", "method": "SES+group", "regime": "warm_up", "value": 4.0, "lower": 0.0, "upper": 9.1234, "history_months": 3, "alpha": 0.5},
                {"part_id": "SP-001", "month": "2027-01", "method": "SES", "regime": "established", "value": 12.5, "lower": 3.25, "upper": 21.75, "history_months": 8, "alpha": None}]
        self.assertEqual(digest("2026-12", Params(), rows), "38d65cb64e22a589a729ade6f7d6aee925720516330ad4e5794bbffd243160ed")


if __name__ == "__main__":
    unittest.main()
