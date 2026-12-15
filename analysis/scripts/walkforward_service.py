"""Wethaq GP2 Phase 05 (P5-08): walk-forward evaluation of the forecast service's model on the RAF data.

The model evaluated is forecast-service/wethaq_forecast/model.py, unchanged: SES or SBA by demand class (alpha 0.1),
a warm-up blend with the group estimate for short histories, the group estimate for a series with no demand yet,
and no forecast at all when there is neither. Here every RAF series is one "part" and all series form one group.

Same windows as rolling_raf.py: origins at months 60, 66, 72 and 78, 6 months ahead, each forecast from data up to
its origin only. Metrics (MAE, RMSE, MASE, RMSSE, bias...) are forecast.py's, compared with Naive, the 12-month
moving average and Zero on the same windows.

RAF series are not Wethaq parts: this shows how the method behaves on real intermittent spare-parts demand; it is
not a measurement of Wethaq's own demand, which in the demo has one month of synthetic history.

Usage: python3 walkforward_service.py <RAF_long.csv> <forecast.py> <forecast-service dir> <out_dir>
"""
import hashlib, json, os, platform, sys
import numpy as np, pandas as pd

raf_path, fc_path, svc_dir, out = sys.argv[1:5]
src = open(fc_path, encoding='utf-8').read().split('\nresults = {}')[0].replace('raf_path, syn_path, gen_path, out = sys.argv[1:5]', '')
ns = {}; exec(compile(src, fc_path, 'exec'), ns)
metrics = ns['metrics']
sys.path.insert(0, svc_dir)
from wethaq_forecast.model import MODEL_VERSION, Params, forecast, month_add  # noqa: E402

raf = pd.read_csv(raf_path)
pivot = raf.pivot(index='series_id', columns='month_index', values='demand_qty')
ids, Y = list(pivot.index), pivot.values.astype(float)
H, ORIGINS = 6, [60, 66, 72, 78]
params = Params(horizon=H)
BASE = '2000-01'                                  # month_index 1 -> 2000-01 (labels only; RAF has no calendar here)
rep = lambda v: np.repeat(np.asarray(v, float)[:, None], H, 1)


def service_forecast(origin):
    cutoff = month_add(BASE, origin - 1)
    demand = {str(s): {month_add(BASE, m): int(Y[i, m]) for m in range(origin) if Y[i, m] > 0} for i, s in enumerate(ids)}
    rows = forecast(demand, {str(s): 'RAF' for s in ids}, cutoff, params)
    first = month_add(cutoff, 1)
    by = {r['part_id']: r for r in rows if r['month'] == first}
    F = np.full(len(ids), np.nan)
    for i, s in enumerate(ids):
        if str(s) in by: F[i] = by[str(s)]['value']
    regimes = pd.Series([by[str(s)]['regime'] if str(s) in by else 'none' for s in ids]).value_counts().to_dict()
    return rep(F), regimes


def to_float(d):
    return {k: (None if v is None or (isinstance(v, float) and np.isnan(v)) else round(float(v), 6)) for k, v in d.items()}


rows, regimes_by_origin = [], {}
for o in ORIGINS:
    A, tr = Y[:, o:o + H], Y[:, :o]
    F, regimes = service_forecast(o)
    regimes_by_origin[o] = regimes
    covered = ~np.isnan(F[:, 0])                  # series with a forecast (all, unless a series has no demand and no group)
    methods = {'Wethaq service model': F, 'Naive': rep(tr[:, -1]), 'Moving average 12m': rep(tr[:, -12:].mean(1)), 'Zero (always 0)': rep(np.zeros(len(Y)))}
    for k, M in methods.items():
        rows.append({'origin': o, 'method': k, 'series': int(covered.sum()), **to_float(metrics(M[covered], A[covered], tr[covered]))})

df = pd.DataFrame(rows)
summary = df.groupby('method')[['MAE', 'RMSE', 'MASE', 'RMSSE', 'Bias (ME)']].mean()
naive = summary.loc['Naive']
summary_out = {m: {**to_float(r.to_dict()), 'MASE vs Naive': round(float(r['MASE'] / naive['MASE']), 6), 'RMSSE vs Naive': round(float(r['RMSSE'] / naive['RMSSE']), 6)}
               for m, r in summary.iterrows()}

sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
result = {
    'title': 'Walk-forward evaluation of the Wethaq forecast service model on RAF (GP2 Phase 05, P5-08)',
    'note': 'RAF series are real RAF spare-parts demand, not Wethaq parts. The result shows how the service method behaves on real intermittent demand; it does not measure Wethaq demand.',
    'model': {'version': MODEL_VERSION, 'params': params.as_dict(), 'model_py_sha256': sha(os.path.join(svc_dir, 'wethaq_forecast', 'model.py'))},
    'design': {'origins': ORIGINS, 'horizon': H, 'series': len(ids), 'grouping': 'all RAF series form one group (cold start and warm-up use its mean)'},
    'environment': {'python': platform.python_version(), 'numpy': np.__version__, 'pandas': pd.__version__},
    'regimes_by_origin': {str(k): v for k, v in regimes_by_origin.items()},
    'windows': rows,
    'summary_mean_over_windows': summary_out,
}
os.makedirs(out, exist_ok=True)
with open(os.path.join(out, 'raf_walkforward_service.json'), 'w', encoding='utf-8') as f:
    json.dump(result, f, indent=1, sort_keys=True)
    f.write('\n')
print(json.dumps(summary_out, indent=1))
