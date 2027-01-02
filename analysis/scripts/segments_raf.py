"""Wethaq GP2: where the forecast service's model is better or worse than simple methods on RAF, by kind of demand.

Same windows, data and metrics as walkforward_service.py and rolling_raf.py (origins 60, 66, 72, 78; 6 months ahead; every
forecast uses only months up to its origin). Three questions that the averages over all 5,000 series do not answer:

1. Segments. Each series is placed in a segment from its months UP TO THE ORIGIN only: Syntetos-Boylan class (the same rule as
   assess.py), a third of the series by mean monthly demand, and by months since the last demand. Methods: the service model
   (forecast-service/wethaq_forecast/model.py, unchanged) and forecast.py's Zero, Naive, 12-month mean, SES, Croston, SBA, TSB.
2. Cold start and warm-up. RAF has neither. A random tenth of the parts (seed 20270102 + origin) is given to the service with no
   history, and another tenth with its last 1 to 5 months only. The same parts with their full history are beside them. Groups:
   the parts are handled in 10 random groups of 500, so the group estimate is the mean of the other ~400 parts with full history.
3. Range. How often the month's demand lies inside the service's lower..upper range (nominal 90 %, never validated).

Differences service minus SES / TSB in the scaled errors get a 95 % interval from 2,000 bootstrap samples of the series.
Rules fixed before the first run; whatever comes out is reported. Gradient boosting is not repeated here (raf_rolling.json has it).
RAF is another organisation's demand, not Wethaq demand. Scaled errors leave out a series whose training months never change.

The run stops if its averages differ from raf_walkforward_service.json: that shows data, model and metrics are the same.

Usage: python3 segments_raf.py <RAF_long.csv> <forecast.py> <forecast-service dir> <raf_walkforward_service.json> <out_dir>
"""
import hashlib, json, os, platform, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pandas as pd

raf_path, fc_path, svc_dir, recorded_path, out = sys.argv[1:6]
src = open(fc_path, encoding='utf-8').read().split('\nresults = {}')[0].replace('raf_path, syn_path, gen_path, out = sys.argv[1:5]', '')
ns = {}; exec(compile(src, fc_path, 'exec'), ns)
sys.path.insert(0, svc_dir)
from wethaq_forecast.model import MODEL_VERSION, Params, forecast, month_add  # noqa: E402

H, ORIGINS, GROUPS, BASE, SEED, SAMPLES = 6, [60, 66, 72, 78], 10, '2000-01', 20270102, 2000
NAME = 'Wethaq service model'
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()


def service(args):
    """Value, lower, upper, method and regime of each part of one group; history[i] = months that the service may see."""
    Y, o, start = args
    cutoff = month_add(BASE, o - 1); first = month_add(cutoff, 1)
    demand = {str(i): {month_add(BASE, t): int(Y[i, t]) for t in range(start[i], o) if Y[i, t] > 0} for i in range(len(Y))}
    by = {r['part_id']: r for r in forecast(demand, {str(i): 'RAF' for i in range(len(Y))}, cutoff, Params(horizon=H)) if r['month'] == first}
    return [(by[str(i)]['value'], by[str(i)]['lower'], by[str(i)]['upper'], by[str(i)]['method'], by[str(i)]['regime']) for i in range(len(Y))]


def classical(args):
    tr, _ = args
    f = ns['classical'](tr, tr.shape[1], 1, seasonal=False)
    return {k.replace('Naive (last month)', 'Naive'): v[:, 0] for k, v in f.items()}


def run_service(ex, Y, o, start, seed):
    idx = np.array_split(np.random.default_rng(seed).permutation(len(Y)), GROUPS)
    rows = [None] * len(Y)
    for i, part in zip(idx, ex.map(service, [(Y[i], o, start[i]) for i in idx])):
        for j, r in zip(i, part): rows[j] = r
    return pd.DataFrame(rows, columns=['value', 'lower', 'upper', 'method', 'regime'])


def sbc(tr):
    nz = (tr > 0).sum(1); adi = tr.shape[1] / np.maximum(nz, 1)
    mean = tr.sum(1) / np.maximum(nz, 1)
    cv2 = np.where(nz > 1, ((tr ** 2).sum(1) / np.maximum(nz, 1) - mean ** 2) / mean ** 2, 0.0)
    return np.where(adi < 1.32, np.where(cv2 < 0.49, 'Smooth', 'Erratic'), np.where(cv2 < 0.49, 'Intermittent', 'Lumpy'))


def errors(F, A, tr):
    """Per series: mean absolute error, squared error, scales, forecast and demand totals."""
    e = F[:, None] - A; d = np.diff(tr, axis=1)
    with np.errstate(invalid='ignore', divide='ignore'):
        s_abs, s_sq = np.abs(d).mean(1), (d ** 2).mean(1)
        return pd.DataFrame({'ae': np.abs(e).mean(1), 'se': (e ** 2).mean(1), 'mase': np.where(s_abs > 0, np.abs(e).mean(1) / s_abs, np.nan),
                             'rmsse': np.where(s_abs > 0, np.sqrt((e ** 2).mean(1) / s_sq), np.nan), 'me': e.mean(1), 'f': F * H, 'a': A.sum(1)})


def summary(E):
    """Mean over the windows of the mean over the series, as in the other result files."""
    by = E.groupby('origin')
    m = lambda s: round(float(s.mean()), 6)
    return {'MAE': m(by.ae.mean()), 'RMSE': m(np.sqrt(by.se.mean())), 'MASE': m(by.mase.mean()), 'RMSSE': m(by.rmsse.mean()), 'Bias (ME)': m(by.me.mean()),
            'Forecast/Actual total': round(float(E.f.sum() / E.a.sum()), 4) if E.a.sum() else None, 'series_windows': int(len(E))}


def interval(Ea, Eb, col, rng):
    """Service minus other, mean over the series of the mean over the windows, with a bootstrap of the series."""
    d = (Ea[col].values - Eb[col].values); s = Ea.series.values
    per = pd.Series(d).groupby(s).mean().dropna().values
    boot = np.array([per[rng.integers(0, len(per), len(per))].mean() for _ in range(SAMPLES)])
    lo, hi = np.percentile(boot, [2.5, 97.5])
    return {'difference': round(float(per.mean()), 4), 'low95': round(float(lo), 4), 'high95': round(float(hi), 4)}


def main():
    raf = pd.read_csv(raf_path)
    Y = raf.pivot(index='series_id', columns='month_index', values='demand_qty').values.astype(float); n = len(Y)
    seg, res, short, methods_used, cover = [], {}, [], {}, []
    with ProcessPoolExecutor() as ex:
        for o in ORIGINS:
            tr, A = Y[:, :o], Y[:, o:o + H]
            base = list(ex.map(classical, [(c, 0) for c in np.array_split(tr, 8)]))
            F = {k: np.concatenate([b[k] for b in base]) for k in base[0]}
            full = run_service(ex, Y, o, np.zeros(n, int), SEED)
            F[NAME] = full.value.values.astype(float)
            methods_used[str(o)] = {k: int(v) for k, v in full.method.value_counts().items()}
            inside = ((A >= full.lower.values[:, None]) & (A <= full.upper.values[:, None]))
            last = np.array([o - 1 - np.flatnonzero(y)[-1] for y in tr])
            g = pd.DataFrame({'series': np.arange(n), 'origin': o, 'class': sbc(tr),
                              'volume': pd.qcut(pd.Series(tr.mean(1)).rank(method='first'), 3, labels=['low third', 'middle third', 'high third']).astype(str),
                              'recency': np.where(last < 6, 'demand in last 6 months', np.where(last < 24, '6 to 23 months ago', '24 months ago or more'))})
            seg.append(g)
            cover.append(pd.DataFrame({'class': g['class'], 'inside': inside.mean(1), 'inside_demand': np.where(A > 0, inside, np.nan).tolist(), 'lower0': full.lower.values == 0}))
            for k, v in F.items(): res.setdefault(k, []).append(pd.concat([g, errors(v, A, tr)], axis=1))
            rng = np.random.default_rng(SEED + o); order = rng.permutation(n); start = np.zeros(n, int)
            cold, warm = order[:n // 10], order[n // 10:n // 5]
            start[cold] = o; start[warm] = o - rng.integers(1, 6, len(warm))
            part = run_service(ex, Y, o, start, SEED)  # not SEED + o: that permutation would put all cold parts in one group
            for regime, sel in (('cold_start', cold), ('short history, last 1 to 5 months', warm)):
                for label, f in ((NAME, part.value.values.astype(float)), (NAME + ', full history', F[NAME]), ('Zero (always 0)', F['Zero (always 0)']), ('Moving average 12m, full history', F['Moving average 12m'])):
                    E = errors(f, A, tr).iloc[sel].copy(); E['origin'] = o; E['case'] = regime; E['method'] = label; E['regime'] = part.regime.values[sel]
                    short.append(E)
            print('origin', o, 'done', flush=True)
    res = {k: pd.concat(v, ignore_index=True) for k, v in res.items()}
    total = {k: summary(v) for k, v in res.items()}
    recorded = json.load(open(recorded_path, encoding='utf-8'))['summary_mean_over_windows']
    for k, r in recorded.items():
        for m in ('MAE', 'RMSE', 'MASE', 'RMSSE', 'Bias (ME)'):
            if abs(total[k][m] - r[m]) > 2e-6: sys.exit(f'{k} {m}: {total[k][m]} here, {r[m]} in {recorded_path}: not the same data, model or metrics')
    rng = np.random.default_rng(SEED)
    segments = {}
    for col in ('class', 'volume', 'recency'):
        for name in sorted(res[NAME][col].unique()):
            k = res[NAME][col] == name
            segments[f'{col}: {name}'] = {'methods': {m: summary(E[k]) for m, E in res.items()},
                'service minus other': {f'{m} {c.upper()}': interval(res[NAME][k], res[m][k], c, rng) for m in ('SES', 'TSB') for c in ('mase', 'rmsse')}}
    short = pd.concat(short, ignore_index=True)
    cases = {}
    for case, S in short.groupby('case'):
        cases[case] = {'regimes the service used': {k: int(v) for k, v in S[S.method == NAME].regime.value_counts().items()}, 'methods': {m: summary(E) for m, E in S.groupby('method')}}
    C = pd.concat(cover, ignore_index=True)
    dm = np.array(C.inside_demand.tolist())
    coverage = {'nominal': 0.9, 'all months': round(float(C.inside.mean()), 4), 'months with demand': round(float(np.nanmean(dm)), 4),
                'by class, months with demand': {c: round(float(np.nanmean(dm[(C['class'] == c).values])), 4) for c in sorted(C['class'].unique())}, 'lower limit is 0': round(float(C.lower0.mean()), 4)}
    result = {
        'title': 'RAF walk-forward by kind of demand, with cold start, short histories and the range (GP2)',
        'note': "RAF is another organisation's demand, not Wethaq demand. Cold start and short histories are made on purpose from full series.",
        'model': {'version': MODEL_VERSION, 'params': Params(horizon=H).as_dict(), 'model_py_sha256': sha(os.path.join(svc_dir, 'wethaq_forecast', 'model.py'))},
        'design': {'origins': ORIGINS, 'horizon': H, 'series': n, 'seed': SEED, 'bootstrap_samples': SAMPLES, 'groups': GROUPS, 'segments_from': 'months up to the origin only'},
        'input_sha256': sha(raf_path), 'environment': {'python': platform.python_version(), 'numpy': np.__version__, 'pandas': pd.__version__},
        'same_as_recorded_walkforward': True, 'service_methods_by_origin': methods_used, 'all_series': total,
        'all_series service minus other': {f'{m} {c.upper()}': interval(res[NAME], res[m], c, rng) for m in ('SES', 'TSB', 'Moving average 12m') for c in ('mase', 'rmsse')},
        'segments': segments, 'short_histories': cases, 'range_coverage': coverage}
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, 'raf_segments.json'), 'w', encoding='utf-8') as f:
        json.dump(result, f, indent=1, sort_keys=True); f.write('\n')


if __name__ == '__main__': main()
