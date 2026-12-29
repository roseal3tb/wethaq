"""Export the forecasting results shown on the Wethaq dashboard.

Writes one JSON file with
  - overall test metrics for all 5,000 RAF parts (from forecast_results.json, produced by forecast.py)
  - RAF metrics by demand class (from forecast_results.xlsx and assessment.json)
  - 40 SYNTHETIC demonstration series (20 intermittent, 20 lumpy) for the interactive chart, with test-window
    forecasts (months 79-84, origin month 78) and a 6-month projection (origin month 84).

No RAF series is written. Until 29 December 2026 the file held the real history of 40 RAF parts; they were replaced
because no license or redistribution terms were found for the RAF data (docs/DATASETS.md). The demonstration series
come from the seeded generator below. Its settings were chosen for the demo, not fitted to RAF, and its series are not evidence
about any forecasting method. They reuse the calendar of the RAF study only so that the page keeps one layout.

The script needs no dataset, only the published result files.
Usage: python raf_export.py <results dir> <forecast.py> <out.json>
"""
import sys, json, numpy as np, pandas as pd

res_dir, fc_path, out_path = sys.argv[1:4]
# Reuse the exact model code from forecast.py (everything above its main section).
src = open(fc_path, encoding='utf-8').read().split('\nresults = {}')[0]
src = src.replace('raf_path, syn_path, gen_path, out = sys.argv[1:5]', '')
ns = {}
exec(compile(src, fc_path, 'exec'), ns)
croston, tsb, train_gbm, predict_gbm = ns['croston'], ns['tsb'], ns['train_gbm'], ns['predict_gbm']

res = json.load(open(f'{res_dir}/forecast_results.json'))
class_counts = json.load(open(f'{res_dir}/assessment.json'))['RAF']['class_counts']
gbm_params = res['RAF']['gbm_chosen']
SEED, SERIES, PER_CLASS, MONTHS, ORIGIN, H = 2026, 600, 20, 84, 78, 6
months = [str(m) for m in pd.period_range('1996-01', periods=MONTHS, freq='M')]
future_months = [str(m) for m in pd.period_range('2003-01', periods=H, freq='M')]


def demo_series():
    """Seeded synthetic monthly demand: each month has demand with a fixed chance; sizes are steady or highly variable."""
    rng = np.random.default_rng(SEED)
    rows = []
    for i in range(SERIES):
        chance = rng.uniform(0.12, 0.6)
        size = 1 + rng.poisson(rng.uniform(1, 5), MONTHS) if i % 2 else np.ceil(rng.lognormal(rng.uniform(0.3, 1.2), 1.0, MONTHS))
        rows.append(np.where(rng.random(MONTHS) < chance, size, 0))
    return np.array(rows, float)


def demand_class(y):
    nz = y[y > 0]
    adi, cv2 = len(y) / len(nz), float((nz.std() / nz.mean()) ** 2)
    return adi, cv2, ('Intermittent' if cv2 < 0.49 else 'Lumpy') if adi >= 1.32 else 'Other'


Y = demo_series()


def all_forecasts(origin):
    tr = Y[:, :origin]
    rep = lambda v: np.repeat(np.asarray(v, float)[:, None], H, 1)
    f = {'naive': rep(tr[:, -1]), 'croston': rep([croston(y) for y in tr]), 'tsb': rep([tsb(y) for y in tr])}
    m, cat = train_gbm(Y, origin, H, None, gbm_params, stride=2)
    f['gbm'] = predict_gbm(m, cat, np.hstack([Y, np.zeros((len(Y), H))]), origin, H, None)
    return f


test, proj = all_forecasts(ORIGIN), all_forecasts(MONTHS)

classes = [demand_class(y) for y in Y]
picked = sorted(i for c in ('Intermittent', 'Lumpy') for i in [j for j, k in enumerate(classes) if k[2] == c][:PER_CLASS])

r2 = lambda a: [round(float(x), 2) for x in a]
parts = []
for n, i in enumerate(picked, 1):
    a = Y[i, ORIGIN:]
    adi, cv2, cls = classes[i]
    pm = {}
    for k, F in test.items():
        e = F[i] - a
        pm[k] = {'mae': round(float(np.abs(e).mean()), 3), 'bias': round(float(e.mean()), 3), 'forecastTotal': round(float(F[i].sum()), 2)}
    parts.append({
        'id': f'DEMO-{n:02d}', 'demandClass': cls, 'adi': round(adi, 2), 'cv2': round(cv2, 3),
        'monthsWithDemand': int((Y[i] > 0).sum()), 'testActualTotal': int(a.sum()),
        'history': [int(v) for v in Y[i]],
        'test': {k: r2(F[i]) for k, F in test.items()},
        'projection': {k: r2(F[i]) for k, F in proj.items()},
        'metrics': pm,
    })

name_map = {'Zero (always 0)': 'Zero (always 0)', 'Naive (last month)': 'Naive', 'Moving average 12m': 'Moving average 12m',
            'SES': 'SES', 'Croston': 'Croston', 'SBA': 'SBA', 'TSB': 'TSB', 'Gradient boosting (Poisson)': 'Gradient boosting'}
overall = [{'method': name_map[r['method']], 'mae': r['MAE'], 'rmse': r['RMSE'], 'mase': r['MASE'], 'rmsse': r['RMSSE'], 'bias': r['Bias (ME)'],
            'forecastActual': r['Forecast/Actual total'], 'coverage': r['Coverage % (sum fcst >= sum demand)']}
           for r in res['RAF']['test']]
byc = pd.read_excel(f'{res_dir}/forecast_results.xlsx', sheet_name='RAF_test_by_SBC_class')
byclass = []
for c in ['Intermittent', 'Lumpy']:
    row = {'name': c, 'parts': int(class_counts[c])}
    for src_name, key in [('Naive (last month)', 'Naive'), ('Croston', 'Croston'), ('TSB', 'TSB'), ('Gradient boosting (Poisson)', 'Gradient boosting')]:
        r = byc[(byc.group == c) & (byc.method == src_name)].iloc[0]
        row[key] = round(float(r['Forecast/Actual total']), 3)
        row[key + ' coverage'] = round(float(r['Coverage % (sum fcst >= sum demand)']), 1)
    byclass.append(row)

out = {
    'meta': {
        'dataset': 'RAF spare-parts demand (Teunter & Duncan, 2009), 5,000 consumable parts, Jan 1996 - Dec 2002: overall and byClass only',
        'trainMonths': ORIGIN, 'testMonths': ['2002-07', '2002-12'], 'projectionMonths': [future_months[0], future_months[-1]],
        'alpha': 0.1, 'gbm': 'scikit-learn HistGradientBoostingRegressor, Poisson loss, one global model',
        'gbmSettings': gbm_params,
        'sample': f'{len(parts)} synthetic demonstration series ({PER_CLASS} intermittent, {PER_CLASS} lumpy), seed {SEED}; not RAF data',
        'generatedBy': 'raf_export.py',
    },
    'months': months, 'futureMonths': future_months,
    'overall': overall, 'byClass': byclass, 'parts': parts,
}
json.dump(out, open(out_path, 'w'), separators=(',', ':'))
print(len(parts), 'synthetic demonstration series,', len(overall), 'RAF method rows,', len(byclass), 'RAF class rows')
