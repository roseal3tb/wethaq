"""Forecast model of the Wethaq forecast service (Implementation Plan P5-02, P5-07; FR-AI-01, FR-AI-08, FR-AI-09, CR-17).

Input: approved quantity per part and month (the view approved_demand_monthly), each part's group (demand class x
criticality) and lead time. Output: one flat forecast per part for each of the next `horizon` months, with a regime:

  established  own history of at least `warm_up_months` months: SES (smooth or erratic demand) or SBA (intermittent
               or lumpy, ADI >= 1.32), alpha = 0.1 as in analysis/scripts/forecast.py.
  warm_up      1 .. warm_up_months - 1 months: alpha = min(1, k/N)^gamma (N > 0, gamma > 0, so 0 <= alpha <= 1)
               times the own estimate plus (1 - alpha) times the group estimate (FR-AI-09, Could). With no group
               estimate alpha is 1.
  cold_start   no own history: the group estimate (mean monthly demand of the other parts of the group that have
               history, FR-AI-08). With no group estimate the part gets no forecast at all: no zero is stored as a
               forecast (CR-17).

Each series starts at the part's own first demand, with zeros between and after its demands; k counts from the same
month. SBA's first inter-demand interval is the mean interval of the part's own series (ADI), because the wait before
the first demand is not known. Up to version 1.2 every series started at the first month of any part, as the evaluated
baselines in analysis/scripts/forecast.py do: the demand of an older, unrelated part then lowered the forecast of a new
one (audit finding WA-33). Moving only the start is not enough: with the interval still starting at 1 the errors on the
RAF data grow. analysis/scripts/walkforward_service.py evaluates exactly this file.
Everything here is deterministic: the same input gives the same rows and the same sha256 (NFR-05).
"""
from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass

SMOOTHING = 0.1          # SES / SBA constant, the same as the evaluated baselines (analysis/scripts/forecast.py)
ADI_CUTOFF = 1.32        # Syntetos-Boylan: intermittent or lumpy at or above this average inter-demand interval
Z90 = 1.645              # normal-style multiplier for a nominal two-sided 90 % band; coverage not validated (heuristic range)
MODEL_VERSION = "wethaq-forecast 1.3"


@dataclass(frozen=True)
class Params:
    horizon: int = 6
    warm_up_months: int = 6
    gamma: float = 1.0

    def __post_init__(self):
        if self.horizon < 1 or self.horizon > 24:
            raise ValueError("horizon must be 1..24 months")
        if self.warm_up_months <= 0:
            raise ValueError("warm_up_months (N) must be > 0")
        if not self.gamma > 0:
            raise ValueError("gamma must be > 0")

    def as_dict(self):
        return {"horizon": self.horizon, "warm_up_months": self.warm_up_months, "gamma": self.gamma, "smoothing": SMOOTHING, "adi_cutoff": ADI_CUTOFF}


def month_add(month: str, n: int) -> str:
    y, m = int(month[:4]), int(month[5:7])
    t = y * 12 + (m - 1) + n
    return f"{t // 12:04d}-{t % 12 + 1:02d}"


def months_between(first: str, last: str) -> int:
    """Number of months from first to last, both included (0 if last is before first)."""
    a = int(first[:4]) * 12 + int(first[5:7]); b = int(last[:4]) * 12 + int(last[5:7])
    return max(0, b - a + 1)


def warm_up_alpha(k: int, n: int, gamma: float) -> float:
    """FR-AI-09: alpha = min(1, k/N)^gamma with N > 0 and gamma > 0, so 0 <= alpha <= 1 (k > N gives 1)."""
    if n <= 0 or not gamma > 0:
        raise ValueError("N and gamma must be > 0")
    return min(1.0, max(0, k) / n) ** gamma


def ses(y: list[float], a: float = SMOOTHING) -> tuple[float, list[float]]:
    """Level after the series, and the one-step-ahead fits (fit[t] forecasts y[t] from y[:t])."""
    level = y[0]; fits = [y[0]]
    for v in y[1:]:
        fits.append(level)
        level += a * (v - level)
    return level, fits


def sba(y: list[float], a: float = SMOOTHING, first_interval: float | None = None) -> tuple[float, list[float]]:
    """Syntetos-Boylan approximation of Croston: z / p * (1 - a/2), and one-step fits. The interval p starts at
    first_interval, or (as in forecast.py) at the number of months up to the first demand."""
    fits: list[float] = []
    z = p = None; q = 1
    for v in y:
        fits.append(0.0 if z is None else z / p * (1 - a / 2))
        if v > 0:
            if z is None: z, p = v, float(q) if first_interval is None else first_interval
            else: z += a * (v - z); p += a * (q - p)
            q = 1
        else:
            q += 1
    return (0.0 if z is None else z / p * (1 - a / 2)), fits


def mean_interval(y: list[float]) -> float:
    """ADI: months per month with demand. The series of a part with history always holds a demand."""
    return len(y) / sum(1 for v in y if v > 0)


def own_estimate(y: list[float]) -> tuple[str, float, float]:
    """(method, forecast, residual sd) from the own series, which starts at the part's first demand."""
    adi = mean_interval(y)
    if adi >= ADI_CUTOFF:
        f, fits = sba(y, first_interval=adi); method = "SBA"
    else:
        f, fits = ses(y); method = "SES"
    res = [v - fv for v, fv in zip(y[1:], fits[1:])]
    sd = math.sqrt(sum(r * r for r in res) / len(res)) if res else math.sqrt(max(f, 0.0))   # Poisson-like spread with one month
    return method, f, sd


def r4(x: float) -> float:
    return float(f"{x:.4f}")


def forecast(demand: dict[str, dict[str, int]], parts: dict[str, str], cutoff: str, params: Params = Params(),
             manual: dict[str, tuple[float, float, float]] | None = None) -> list[dict]:
    """demand: part -> {month: approved qty} (months <= cutoff are used); parts: part -> group key, the parts to forecast.
    manual: part -> (monthly value, lower, upper), the latest documented manual estimate (FR-AI-08). It is used only
    for a part with no own history and no group to borrow from; a part with neither and no estimate gets no forecast."""
    # A part's series and its own history k both start at its first demand, so no other part can change them.
    used = {p: sorted(m for m, q in demand.get(p, {}).items() if m <= cutoff and q > 0) for p in parts}
    series: dict[str, list[float]] = {}
    for part in sorted(parts):
        if used[part]:
            series[part] = [float(demand[part].get(month_add(used[part][0], i), 0)) for i in range(months_between(used[part][0], cutoff))]

    def group_estimate(part: str) -> tuple[float, float] | None:
        means = [sum(y) / len(y) for p, y in series.items() if p != part and parts.get(p) == parts[part]]
        if not means:
            return None
        g = sum(means) / len(means)
        sd = math.sqrt(sum((m - g) ** 2 for m in means) / len(means)) if len(means) > 1 else math.sqrt(max(g, 0.0))
        return g, sd

    rows: list[dict] = []
    for part in sorted(parts):
        y = series.get(part); k = len(y) if y else 0
        grp = group_estimate(part)
        alpha = None
        if k >= params.warm_up_months:
            method, f, sd = own_estimate(y); regime = "established"
        elif k > 0:
            m_own, f_own, sd_own = own_estimate(y)
            alpha = warm_up_alpha(k, params.warm_up_months, params.gamma) if grp else 1.0
            g, sd_g = grp if grp else (0.0, 0.0)
            f = alpha * f_own + (1 - alpha) * g
            sd = math.sqrt(alpha * sd_own ** 2 + (1 - alpha) * sd_g ** 2)
            method = f"{m_own}+group" if grp else m_own; regime = "warm_up"
        elif grp:
            f, sd = grp; method = "group_mean"; regime = "cold_start"
        elif manual and part in manual:
            f, lo, up = (float(x) for x in manual[part])  # the stated range is kept as given, not recomputed
            for h in range(1, params.horizon + 1):
                rows.append({"part_id": part, "month": month_add(cutoff, h), "method": "manual_estimate", "regime": "cold_start", "value": r4(f),
                             "lower": r4(min(lo, f)), "upper": r4(max(up, f)), "history_months": 0, "alpha": None})
            continue
        else:
            continue                                   # no forecast, never a zero (CR-17); a manual estimate is needed
        f = max(0.0, f)
        lower, upper = max(0.0, f - Z90 * sd), f + Z90 * sd
        for h in range(1, params.horizon + 1):
            rows.append({"part_id": part, "month": month_add(cutoff, h), "method": method, "regime": regime, "value": r4(f),
                         "lower": r4(min(lower, f)), "upper": r4(max(upper, f)), "history_months": k, "alpha": None if alpha is None else r4(alpha)})
    return rows


def canonical(cutoff: str, params: Params, rows: list[dict]) -> str:
    """The canonical text the sha256 covers (NFR-05). Every number is written as a fixed 4-decimal string and keys are
    sorted, so the API can recompute it from forecast_values to verify a run (FR-AI-05)."""
    fx = lambda v: None if v is None else f"{float(v):.4f}"
    body = {"cutoff": cutoff, "model": MODEL_VERSION,
            "params": {k: fx(v) for k, v in params.as_dict().items()},
            "rows": [{"alpha": fx(r["alpha"]), "history_months": int(r["history_months"]), "lower": fx(r["lower"]), "method": r["method"],
                      "month": r["month"], "part_id": r["part_id"], "regime": r["regime"], "upper": fx(r["upper"]), "value": fx(r["value"])}
                     for r in sorted(rows, key=lambda r: (r["part_id"], r["month"]))]}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def digest(cutoff: str, params: Params, rows: list[dict]) -> str:
    return hashlib.sha256(canonical(cutoff, params, rows).encode()).hexdigest()
