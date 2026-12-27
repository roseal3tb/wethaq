"""Inventory policies when unmet demand waits (audit findings WA-30, WA-31 and WA-32). Protocol, fixed before the first run on
the panel: docs/gp2/evidence/audit-closure-20261227/WA-31_PROTOCOL.md.

inventory_sim.py deletes demand that cannot be served; the system keeps it waiting (Awaiting Procurement) and serves it first
when stock arrives. This script runs the same five policies on the same panel, demand, starting stock and lead times twice:
"lost" (the published run, which must be reproduced exactly) and "waiting". The policies, the demand estimates and the panel
come from inventory_sim.py itself, not from a copy.

Waiting: stock that arrives serves the oldest waiting demand first, then the month's own demand. Inventory position = on hand
+ on order - waiting; the generator's rule looks at on hand - waiting.
Extra rows, not among the five: the generator's rule with overlapping orders, and the alert rule of the system (order the
difference when IP < forecast x lead days / 30, forecast by forecast-service/wethaq_forecast/model.py).

Measures over 2023: fill rate (share of demand served from stock in its own month), mean backorder (units waiting at a month's
end, per series), mean waiting time in months per unit demanded (units that never waited count as 0; units still waiting at the
end count until then) and units still waiting at the end. 95 % intervals: 10,000 bootstrap samples of the 60 parts, the same
samples for every policy.

Usage: python inventory_backorder.py <obj1_synthetic_demand.csv> <forecast.py> <generator.py> <sprint3_out_dir> <out_dir> <published inventory_sim.json>
"""
import sys, os, json, hashlib, collections, numpy as np
here = os.path.dirname(os.path.abspath(__file__))
published = json.load(open(sys.argv[6], encoding='utf-8')); out = sys.argv[5]
sys.argv = sys.argv[:6]
sim = {'__name__': 'inventory_sim'}
source = open(os.path.join(here, 'inventory_sim.py'), encoding='utf-8').read().split("\npolicies = ['Current policy'")[0]
exec(compile(source, 'inventory_sim.py', 'exec'), sim)
D, LT, OPEN, N, W0, T0, T1, cls, keys, gen, est = (sim[k] for k in ('D', 'LT', 'OPEN', 'N', 'W0', 'T0', 'T1', 'cls', 'keys', 'gen', 'est'))
lt_months, mu_w, sigma_w, P_w, sigma, P = (sim[k] for k in ('lt_months', 'mu_w', 'sigma_w', 'P_w', 'sigma', 'P'))
model_py = os.path.join(here, '..', '..', 'forecast-service', 'wethaq_forecast', 'model.py')
sys.path.insert(0, os.path.join(here, '..', '..', 'forecast-service'))
from wethaq_forecast import model as service

FIVE = ['Current policy', 'Fixed threshold', 'Forecast: TSB', 'Forecast: GB', 'Oracle mean (reference)']
OVERLAP, ALERT = "Generator's rule, overlapping orders", 'Alert rule of the system'
lead_days = LT[:, :T0].mean(1)


def service_forecast(i, t):
    """The deployed method on the series' history up to and including month t."""
    y = D[i, :t + 1]; first = np.flatnonzero(y > 0)
    return 0.0 if len(first) == 0 else service.own_estimate([float(v) for v in y[first[0]:]])[1]


alert_f = np.array([[service_forecast(i, t) for t in range(W0, T1)] for i in range(N)])


def simulate(policy, waiting, z=1.645):
    n = T1 - T0
    r = {k: np.zeros((N, n)) for k in ('served', 'closing', 'short', 'backorder')}; r['orders'] = np.zeros(N); r['wait'] = np.zeros(N); r['open_end'] = np.zeros(N)
    for i in range(N):
        stock = float(OPEN[i, W0]); pipeline = []; queue = collections.deque()          # queue: [month of the demand, units]
        def serve(units, t):
            while units > 0 and queue:
                month, q = queue[0]; take = min(units, q); units -= take
                if month >= T0: r['wait'][i] += take * (t - month)
                if take == q: queue.popleft()
                else: queue[0][1] -= take
            return units
        for t in range(W0, T1):
            j = t - T0
            if t > W0: stock += sum(q for a, q in pipeline if a == t)
            pipeline = [(a, q) for a, q in pipeline if a > t]
            stock = serve(stock, t)
            d = D[i, t]; now = min(d, stock); stock -= now
            if waiting and d > now: queue.append([t, d - now])
            back = sum(q for _, q in queue)
            if j >= 0: r['served'][i, j] = now; r['closing'][i, j] = stock; r['short'][i, j] = float(now < d); r['backorder'][i, j] = back
            on_order = sum(q for _, q in pipeline); ip = stock + on_order - back; q = 0
            if policy in ('Current policy', OVERLAP):
                rule = gen.CLASS_PARAMS[cls[i]]
                if (stock - back <= rule['reorder_point'] and not pipeline) if policy == 'Current policy' else ip <= rule['reorder_point']: q = rule['order_qty']
            elif policy == ALERT:
                need = alert_f[i, t - W0] * lead_days[i] / 30
                if ip < need: q = max(1, int(np.ceil(need - ip - 1e-9)))
            else:
                f, sg, pp = (mu_w[i], sigma_w[i], P_w[i]) if j + 1 < 0 else (est[policy][i, min(j + 1, n - 1)], sigma[i], P[i])
                s = f * pp + z * sg * np.sqrt(pp)
                if ip <= s: q = max(0, int(np.ceil(s + f - ip)))
            if q > 0:
                pipeline.append((t + lt_months[i, t], q)); r['orders'][i] += (j >= 0)
        for month, q in queue:
            if month >= T0: r['wait'][i] += q * (T1 - month); r['open_end'][i] += q
    return r


demand = D[:, T0:T1]
def summary(r, waiting, mask=None):
    m = np.ones(N, bool) if mask is None else mask; dem = demand[m].sum()
    s = {'fill_rate_pct': 100 * r['served'][m].sum() / dem, 'stockout_months_pct': 100 * r['short'][m].mean(), 'avg_stock_units': r['closing'][m].mean(), 'orders_per_series_year': r['orders'][m].mean()}
    if waiting: s |= {'mean_backorder_units': r['backorder'][m].mean(), 'mean_wait_months': r['wait'][m].sum() / dem, 'waiting_at_end_units': r['open_end'][m].sum()}
    else: s |= {'lost_units': dem - r['served'][m].sum()}
    return {k: round(float(v), 3) for k, v in s.items()}


runs = {(p, w): simulate(p, w) for p in FIVE + [OVERLAP, ALERT] for w in (False, True)}

# 1. the published run, exactly
diffs = [f"{h['policy']}: {k} {h[k]} published, {v} now" for h in published['headline'] for k, v in summary(runs[h['policy'], False], False).items() if h[k] != v]
print('published lost-demand run reproduced:', 'yes, every number' if not diffs else diffs)
if diffs: sys.exit('STOP: the panel or the policies are not those of the published run')

# 2. intervals: whole parts are drawn, so the three locations of a part stay together
parts = keys.part_id.values; ids = np.unique(parts); rng = np.random.default_rng(20261227)
weight = np.array([np.bincount(rng.integers(0, len(ids), len(ids)), minlength=len(ids)) for _ in range(10_000)]).astype(float)
by_part = lambda x: np.array([x[parts == p].sum() for p in ids])
dem_p = by_part(demand.sum(1)); months_p = by_part(np.full(N, T1 - T0))
def boot(p, w, what):
    r = runs[p, w]
    if what == 'fill_rate_pct': return 100 * (weight @ by_part(r['served'].sum(1))) / (weight @ dem_p)
    if what == 'mean_wait_months': return (weight @ by_part(r['wait'])) / (weight @ dem_p)
    return (weight @ by_part({'mean_backorder_units': r['backorder'], 'avg_stock_units': r['closing']}[what].sum(1))) / (weight @ months_p)
ci = lambda x: [round(float(v), 3) for v in np.percentile(x, [2.5, 97.5])]

table = lambda w: [{'policy': p, **summary(runs[p, w], w), 'intervals_95': {k: ci(boot(p, w, k)) for k in ['fill_rate_pct', 'avg_stock_units'] + (['mean_backorder_units', 'mean_wait_months'] if w else [])},
                    'by_class': {c: summary(runs[p, w], w, cls == c) for c in ('fast_moving', 'slow_moving', 'intermittent')}} for p in FIVE + [OVERLAP, ALERT]]
def difference(a, b, w):
    keys_ = ['fill_rate_pct', 'avg_stock_units'] + (['mean_backorder_units', 'mean_wait_months'] if w else [])
    A, B = summary(runs[a, w], w), summary(runs[b, w], w)
    return {'policy': a, 'minus': b, **{k: {'difference': round(A[k] - B[k], 3), 'interval_95': ci(boot(a, w, k) - boot(b, w, k))} for k in keys_}}
pairs = [('Fixed threshold', 'Current policy'), ('Forecast: TSB', 'Fixed threshold'), ('Forecast: GB', 'Fixed threshold'), (OVERLAP, 'Current policy'), (ALERT, 'Fixed threshold')]
curve = [{'policy': p, 'z': z, **summary(simulate(p, True, z), True)} for p in FIVE[1:] for z in (0.0, 0.5, 1.0, 1.28, 1.645, 2.0, 2.5)]
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
result = {'title': 'Inventory policies on the synthetic aviation panel: unmet demand lost (published) and waiting (as in the system)',
          'note': 'Synthetic demand of the supervisor\'s generator: 60 parts x 3 locations, 2022 warm-up, 2023 measured. It says nothing about real demand.',
          'panel_sha256': sha(sys.argv[1]), 'service_model': {'version': service.MODEL_VERSION, 'model_py_sha256': sha(model_py)},
          'lost': table(False), 'waiting': table(True), 'differences': {'lost': [difference(a, b, False) for a, b in pairs], 'waiting': [difference(a, b, True) for a, b in pairs]}, 'waiting_curve': curve}
json.dump(result, open(os.path.join(out, 'inventory_backorder.json'), 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
for w in ('lost', 'waiting'):
    print(f'\n{w}'); [print(f"  {x['policy']:38}", {k: v for k, v in x.items() if k not in ('policy', 'by_class', 'intervals_95')}, x['intervals_95']['fill_rate_pct']) for x in result[w]]
    [print('   ', d['policy'], 'minus', d['minus'], {k: v for k, v in d.items() if k not in ('policy', 'minus')}) for d in result['differences'][w]]
