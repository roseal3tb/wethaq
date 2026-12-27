"""Writes the tables of report section 7.6 from the result files, so that no number or smoothing constant in them is
typed by hand (audit finding WA-29: the constants in the first version of the table were wrong).

    python3 report_tables.py            print the tables
    python3 report_tables.py --write    replace the generated blocks in the report
    python3 report_tables.py --check    exit code 1 if a block in the report differs (check_manifest.py runs this in CI)

Sources: raf_rolling.json (study), raf_walkforward_service.json (the service's own model.py), inventory_sim.json (unmet
demand is lost) and inventory_backorder.json (unmet demand waits). The smoothing constant in the labels
is read from the scripts that computed the rows; check_manifest.py proves that they did not change since."""
import json, os, re, sys
from decimal import ROUND_HALF_EVEN, Decimal

here = os.path.dirname(os.path.abspath(__file__))
RESULTS = os.path.join(here, '..', 'results')
REPORT = os.path.join(here, '..', '..', 'docs', 'gp2', 'report', 'WETHAQ_GP2_REPORT.md')
COVER = 'Coverage % (sum fcst >= sum demand)'
load = lambda name: json.load(open(os.path.join(RESULTS, name), encoding='utf-8'))
source = lambda name: open(os.path.join(here, name), encoding='utf-8').read()


def num(x, digits=3, sign=False):
    """Rounds the decimal text of the result file; an exact half goes to the even digit, because the files are already rounded."""
    d = Decimal(repr(x)).quantize(Decimal(1).scaleb(-digits), ROUND_HALF_EVEN)
    return ('+' if sign and d > 0 else '') + str(d).replace('-', '−')


def one(pattern, text, what):
    found = set(re.findall(pattern, text))
    if len(found) != 1: sys.exit(f'{what}: expected one value, found {sorted(found)}')
    return found.pop()


def table(head, rows):
    return '\n'.join(['| ' + ' | '.join(head) + ' |', '|' + '---|' * len(head)] + ['| ' + ' | '.join(r) + ' |' for r in rows])


def rolling():
    study, service = load('raf_rolling.json'), load('raf_walkforward_service.json')
    alpha = one(r'\(df\.alpha == ([\d.]+)\)\]\nsummary', source('rolling_raf.py'), 'smoothing constant of the four-window mean')
    default = one(r'(?m)^ALPHA = ([\d.]+)', source('forecast.py'), 'smoothing constant in forecast.py')
    deployed = service['model']['params']['smoothing']
    if not float(alpha) == float(default) == deployed: sys.exit(f'different smoothing constants in one table: {alpha}, {default}, {deployed}')
    # The label must also fit the numbers: the last window's row for this constant lies inside the range of the four windows.
    for r in study['final_tuned']:
        if r['alpha'] == float(alpha) and not study['summary_min'][r['method']]['RMSSE'] <= r['RMSSE'] <= study['summary_max'][r['method']]['RMSSE']:
            sys.exit(f"{r['method']}: the four-window mean was not computed with α {alpha}")
    windows = [w for w in service['windows'] if w['method'] == 'Wethaq service model']
    if [w['origin'] for w in windows] != study['origins']: sys.exit('the two result files cover different windows')
    own = {**service['summary_mean_over_windows']['Wethaq service model'], COVER: round(sum(w[COVER] for w in windows) / len(windows), 4)}
    m = study['summary_mean']
    version = service['model']['version'].split()[-1]
    rows = [('Zero (always 0)', m['Zero (always 0)']), ('Naive', m['Naive']), ('Moving average 12', m['Moving average 12m']), ('Gradient boosting (Poisson)', m['Gradient boosting']),
            *[(f'{k} (α {alpha})', m[k]) for k in ('SES', 'TSB', 'Croston')], (f'SBA as in the study (α {alpha}; equal to service model 1.2)', m['SBA']),
            (f'**WETHAQ service model {version} (SBA on these series, α {alpha})**', own)]
    rows.sort(key=lambda r: r[1]['RMSSE'])
    return table(['Method', 'MAE', 'MASE', 'RMSSE', 'Bias', 'Coverage %'],
                 [[name, num(v['MAE']), num(v['MASE']), num(v['RMSSE']), num(v['Bias (ME)'], sign=True), num(v[COVER], 1)] for name, v in rows])


def tuned():
    rows = {}
    for r in load('raf_rolling.json')['final_tuned']: rows.setdefault(r['method'], {})[r['setting']] = r
    fixed = one(r"\('(alpha [\d.]+)', [\d.]+\), \('tuned'", source('rolling_raf.py'), 'fixed setting of the last window')
    label = fixed.replace('alpha', 'α')
    out = []
    for name in ('SES', 'TSB', 'SBA', 'Croston'):
        a, b = rows[name][fixed], rows[name]['tuned']
        out.append([f"{name}{' as in the study' if name == 'SBA' else ''} (tuned {b['alpha']})", num(a['RMSSE']), num(b['RMSSE']), num(a['Bias (ME)'], sign=True), num(b['Bias (ME)'], sign=True)])
    return table(['Method', f'RMSSE, {label}', 'RMSSE, tuned α', f'Bias, {label}', 'Bias, tuned α'], out)


NAMES = {'Current policy': "Rule of our data generator (one open order, no forecast)", 'Fixed threshold': 'Fixed reorder point with safety stock (no forecast)', 'Forecast: TSB': 'Reorder point from the TSB forecast',
         'Forecast: GB': 'Reorder point from the gradient-boosting forecast', 'Oracle mean (reference)': 'Reference: the true mean is known',
         "Generator's rule, overlapping orders": 'Extra: the generator\'s rule with overlapping orders', 'Alert rule of the system': '**Extra: the alert rule of the prototype, ordered exactly**'}
span = lambda pair, digits: f'{num(pair[0], digits)} to {num(pair[1], digits)}'


def inventory():
    run = load('inventory_backorder.json')
    published = {r['policy']: r for r in load('inventory_sim.json')['headline']}
    lost, rows = {r['policy']: r for r in run['lost']}, []
    if set(NAMES) != set(lost) or set(NAMES) != {r['policy'] for r in run['waiting']}: sys.exit('inventory: other policies than expected')
    for name, r in published.items():   # the control of the protocol: the run with lost demand is the published one
        if any(lost[name][k] != r[k] for k in ('fill_rate_pct', 'stockout_months_pct', 'avg_stock_units', 'orders_per_series_year', 'lost_units')): sys.exit(f'inventory: {name} differs from the published run')
    for r in run['waiting']:
        rows.append([NAMES[r['policy']], num(lost[r['policy']]['fill_rate_pct'], 2), num(r['fill_rate_pct'], 2), span(r['intervals_95']['fill_rate_pct'], 2),
                     num(r['mean_wait_months'], 2), num(r['waiting_at_end_units'], 0), num(r['avg_stock_units'], 1)])
    return table(['Policy', 'Fill rate %, demand lost', 'Fill rate %, demand waits', '95% interval', 'Mean wait, months', 'Units waiting at the end', 'Average stock'], rows)


def value():
    rows = []
    for r in load('inventory_backorder.json')['differences']['waiting']:
        if r['policy'] in ('Forecast: TSB', 'Forecast: GB', 'Alert rule of the system'):
            f, s = r['fill_rate_pct'], r['avg_stock_units']
            rows.append([NAMES[r['policy']].replace('*', ''), num(f['difference'], 3, True), span(f['interval_95'], 3), num(s['difference'], 2, True), span(s['interval_95'], 2)])
    return table(['Minus the fixed reorder point without a forecast', 'Fill rate, points', '95% interval', 'Average stock', '95% interval'], rows)


BLOCKS = {'forecast-rolling': rolling, 'forecast-tuned': tuned, 'inventory': inventory, 'inventory-value': value}


def apply(text):
    for name, make in BLOCKS.items():
        pattern = re.compile(rf'(<!-- generated by analysis/scripts/report_tables\.py: {name} -->\n\n).*?(\n\n<!-- end of {name} -->)', re.S)
        if len(pattern.findall(text)) != 1: sys.exit(f'{REPORT}: no single block for {name}')
        text = pattern.sub(lambda m: m[1] + make() + m[2], text)
    return text


if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode not in ('', '--write', '--check'): sys.exit(__doc__)
    if not mode:
        for name, make in BLOCKS.items(): print(f'{name}\n{make()}\n')
        sys.exit(0)
    now = open(REPORT, encoding='utf-8').read()
    new = apply(now)
    if mode == '--write': open(REPORT, 'w', encoding='utf-8').write(new); print('report tables written')
    elif new != now:
        for a, b in zip(now.splitlines(), new.splitlines()):
            if a != b: print(f'PROBLEM report: {a}\n        result: {b}')
        sys.exit(1)
    else: print(f'{len(BLOCKS)} report tables equal the result files')
