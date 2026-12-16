"""NFR-05 leakage check (closure patch): the walk-forward forecasts must not change when the future changes.

For each origin of walkforward_service.py (60, 66, 72, 78), the forecast service's model is run twice: on the real
RAF series, and on a copy where every month at or after the origin is replaced by random demand (fixed seed). The
first forecast month of every series must be identical; the Naive and 12-month moving-average baselines too. Any
difference means data after the origin reached the forecast. Months before the origin are also checked to matter
(a control: changing the past must change at least one forecast), so the check cannot pass by ignoring the data.

Usage: python3 leakage_check.py <RAF_long.csv> <forecast-service dir>
"""
import sys
import numpy as np, pandas as pd

raf_path, svc_dir = sys.argv[1:3]
sys.path.insert(0, svc_dir)
from wethaq_forecast.model import MODEL_VERSION, Params, forecast, month_add  # noqa: E402

raf = pd.read_csv(raf_path)
pivot = raf.pivot(index='series_id', columns='month_index', values='demand_qty')
ids, Y = list(pivot.index), pivot.values.astype(float)
H, ORIGINS, BASE = 6, [60, 66, 72, 78], '2000-01'
params = Params(horizon=H)
rng = np.random.default_rng(20261216)


def service(Ym, origin):
    """Same construction as walkforward_service.service_forecast: data up to the origin only."""
    cutoff = month_add(BASE, origin - 1)
    demand = {str(s): {month_add(BASE, m): int(Ym[i, m]) for m in range(origin) if Ym[i, m] > 0} for i, s in enumerate(ids)}
    rows = forecast(demand, {str(s): 'RAF' for s in ids}, cutoff, params)
    first = month_add(cutoff, 1)
    by = {r['part_id']: r['value'] for r in rows if r['month'] == first}
    return np.array([by.get(str(s), np.nan) for s in ids], float)


def baselines(Ym, origin):
    tr = Ym[:, :origin]
    return tr[:, -1], tr[:, -12:].mean(1)


fails = 0
print(f'model {MODEL_VERSION}; {len(ids)} series x {Y.shape[1]} months; origins {ORIGINS}')
for o in ORIGINS:
    future = Y.copy(); future[:, o:] = rng.poisson(5.0, size=future[:, o:].shape)
    past = Y.copy(); past[:, :o] = rng.poisson(5.0, size=past[:, :o].shape)
    a, b, c = service(Y, o), service(future, o), service(past, o)
    same_future = np.array_equal(a, b, equal_nan=True)
    na, ma = baselines(Y, o); nb, mb = baselines(future, o)
    base_same = np.array_equal(na, nb) and np.array_equal(ma, mb)
    past_matters = not np.array_equal(a, c, equal_nan=True)
    ok = same_future and base_same and past_matters
    fails += not ok
    print(f"{'PASS' if ok else 'FAIL'} origin {o}: future changed -> service forecasts identical={same_future}, Naive/MA12 identical={base_same}; "
          f"control: past changed -> forecasts differ={past_matters} ({int(np.sum(~np.isclose(a, c, equal_nan=True)))} of {len(ids)} series)")
print(f'# {len(ORIGINS) - fails} passed, {fails} failed')
sys.exit(1 if fails else 0)
