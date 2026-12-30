"""NFR-05, wider leakage check: all six forecast months and all nine methods of Table 7.

At one origin every month at or after it is replaced by random demand (fixed seed); each method must give identical forecasts for
all six months. Control: changing the months before the origin must change them. The gradient boosting model is trained again in each
case, with the saved settings: how those settings were chosen is outside this check.
Usage: leakage_all_methods.py <RAF_long.csv> <analysis dir> <forecast-service dir> <origin>"""
import json, sys
import numpy as np, pandas as pd
raf_path, an, svc, o = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
src = open(f'{an}/scripts/forecast.py', encoding='utf-8').read().split('\nresults = {}')[0].replace('raf_path, syn_path, gen_path, out = sys.argv[1:5]', '')
ns = {}; exec(compile(src, 'forecast.py', 'exec'), ns)
sys.path.insert(0, svc)
from wethaq_forecast.model import MODEL_VERSION, Params, forecast, month_add  # noqa: E402
gbm = json.load(open(f'{an}/results/forecast_results.json'))['RAF']['gbm_chosen']
P = pd.read_csv(raf_path).pivot(index='series_id', columns='month_index', values='demand_qty')
ids, Y, H, BASE = [str(s) for s in P.index], P.values.astype(float), 6, '2000-01'
rep = lambda v: np.repeat(np.asarray(v, float)[:, None], H, 1)


def service(Z):
    cut = month_add(BASE, o - 1)
    dem = {s: {month_add(BASE, m): int(Z[i, m]) for m in range(o) if Z[i, m] > 0} for i, s in enumerate(ids)}
    by = {(r['part_id'], r['month']): r['value'] for r in forecast(dem, {s: 'RAF' for s in ids}, cut, Params(horizon=H))}
    return np.array([[by.get((s, month_add(cut, h)), np.nan) for h in range(1, H + 1)] for s in ids], float)


def all_methods(Z):
    tr = Z[:, :o]
    m, cat = ns['train_gbm'](Z, o, H, None, gbm, stride=2)
    return {f'WETHAQ model {MODEL_VERSION.split()[-1]}': service(Z), 'Always zero': rep(np.zeros(len(Z))), 'Naive': rep(tr[:, -1]),
            '12-month average': rep(tr[:, -12:].mean(1)), 'SES': rep([ns['ses'](y) for y in tr]), 'Croston': rep([ns['croston'](y) for y in tr]),
            'SBA': rep([ns['croston'](y, sba=True) for y in tr]), 'TSB': rep([ns['tsb'](y) for y in tr]),
            'Gradient boosting': ns['predict_gbm'](m, cat, Z, o, H, None)}


rng = np.random.default_rng(20261230)
fut, past = Y.copy(), Y.copy()
fut[:, o:] = rng.poisson(5.0, size=fut[:, o:].shape); past[:, :o] = rng.poisson(5.0, size=past[:, :o].shape)
a, b, c = all_methods(Y), all_methods(fut), all_methods(past)
for k in a:
    same, ctl = np.array_equal(a[k], b[k], equal_nan=True), not np.array_equal(a[k], c[k], equal_nan=True)
    ok = same and (ctl or k == 'Always zero')
    print(f"{'PASS' if ok else 'FAIL'} origin {o} {k}: forecasts {a[k].shape[0]} x {a[k].shape[1]} months, identical after the future changed={same}; control differs={ctl}")
