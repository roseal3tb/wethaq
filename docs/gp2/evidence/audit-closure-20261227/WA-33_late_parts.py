"""WA-33: is model 1.3 really better for parts that were introduced later, or only on the parts used to repair it?

The RAF walk-forward cannot answer that: every RAF series starts in the same month. This check makes parts late on purpose.
Rules, written before the first run on the RAF data:

- Data: RAF, 5,000 series, origins 60, 66, 72, 78, six months ahead (the windows of the report).
- At each origin a random half of the parts is "late": the service receives only their last L months, L drawn from 6 to 24
  (seed 20261227 + origin). The other half keeps its full history. Both models receive exactly the same input.
- A late part without any demand in its L months is left out (both models then use the group estimate, not this repair).
- Models: forecast-service/wethaq_forecast/model.py of 1.2 (commit b7d1fb6) and of 1.3, unchanged.
- Measured on the late parts only: mean absolute error, RMSSE (scaled with the part's full history), bias, and forecast total /
  demand total. Beside them: naive and the mean of the months that the part has.
- The difference in absolute error between 1.3 and 1.2 gets a 95 % interval from 2,000 bootstrap samples of the parts.
- Reading: the fault was about the level (a new part was forecast far too low), so forecast total / demand total and bias answer
  whether it is repaired. The error measures answer another question. A trial on made-up data showed that a forecast close to
  zero can have the lower MAE, as the report says of the forecast that is always zero. Both are reported, and if 1.3 has the
  larger error, that is written down as a cost of the repair.
- Whatever comes out is reported.

RAF is real demand of another organisation, not Wethaq demand. Late introduction is simulated.
Usage: python3 WA-33_late_parts.py <RAF_long.csv> <dir with wethaq_forecast of 1.2> <dir with wethaq_forecast of 1.3>"""
import hashlib, importlib.util, os, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pandas as pd

raf_path, old_dir, new_dir = sys.argv[1:4]
H, ORIGINS, SHARDS, BASE = 6, [60, 66, 72, 78], 10, '2000-01'


def load(folder, name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(folder, 'wethaq_forecast', 'model.py'))
    m = importlib.util.module_from_spec(spec); sys.modules[name] = m; spec.loader.exec_module(m)
    return m


def shard(args):
    Y, start, o = args
    out = []
    for m in (load(old_dir, 'old'), load(new_dir, 'new')):
        cutoff = m.month_add(BASE, o - 1)
        demand = {str(i): {m.month_add(BASE, t): int(Y[i, t]) for t in range(start[i], o) if Y[i, t] > 0} for i in range(len(Y))}
        first = m.month_add(cutoff, 1)
        rows = {r['part_id']: r['value'] for r in m.forecast(demand, {str(i): 'RAF' for i in range(len(Y))}, cutoff, m.Params(horizon=H)) if r['month'] == first}
        out.append([rows.get(str(i), np.nan) for i in range(len(Y))])
    return np.array(out)


def main():
    raf = pd.read_csv(raf_path)
    Y = raf.pivot(index='series_id', columns='month_index', values='demand_qty').values.astype(float); n = len(Y)
    err, num, den, bias, used = {}, {}, 0.0, {}, 0
    per_part = {}
    for o in ORIGINS:
        rng = np.random.default_rng(20261227 + o)
        late = rng.permutation(n) < n // 2; L = rng.integers(6, 25, n)
        start = np.where(late, o - L, 0)
        idx = np.array_split(rng.permutation(n), SHARDS)          # the group estimate is quadratic in the number of parts
        with ProcessPoolExecutor() as ex: parts = list(ex.map(shard, [(Y[i], start[i], o) for i in idx]))
        F = np.empty((2, n)); [F.__setitem__((slice(None), i), p) for i, p in zip(idx, parts)]
        seen = np.array([Y[i, start[i]:o].sum() > 0 for i in range(n)]); k = late & seen
        A = Y[:, o:o + H]; own = np.array([Y[i, start[i]:o].mean() for i in range(n)])
        scale = np.sqrt((np.diff(Y[:, :o], axis=1) ** 2).mean(1)); k &= scale > 0; used += int(k.sum()); den += A[k].sum()
        for name, f in (('Service model 1.2', F[0]), ('Service model 1.3', F[1]), ('Naive', Y[:, o - 1]), ("Mean of the part's own months", own)):
            e = f[:, None] - A
            err.setdefault(name, []).append(np.abs(e[k]).mean(1)); num[name] = num.get(name, 0) + H * f[k].sum()
            per_part.setdefault(name, []).append(np.sqrt((e[k] ** 2).mean(1)) / scale[k]); bias.setdefault(name, []).append(e[k].mean(1))
        per_part.setdefault('ids', []).append(np.flatnonzero(k))
        print(f'origin {o}: {int(late.sum())} late parts, {int(k.sum())} with demand in their own months')
    sha = lambda d: hashlib.sha256(open(os.path.join(d, 'wethaq_forecast', 'model.py'), 'rb').read()).hexdigest()
    print(f'model 1.2 sha256 {sha(old_dir)}\nmodel 1.3 sha256 {sha(new_dir)}\nRAF_long.csv sha256 {hashlib.sha256(open(raf_path, "rb").read()).hexdigest()}')
    print(f'\nLate parts only, {used} forecasts of six months over four windows')
    print(f"{'method':32s}{'MAE':>8s}{'RMSSE':>8s}{'bias':>8s}{'forecast/demand':>17s}")
    for name in err:
        print(f'{name:32s}{np.concatenate(err[name]).mean():8.3f}{np.concatenate(per_part[name]).mean():8.3f}{np.concatenate(bias[name]).mean():+8.3f}{num[name] / den:17.2f}')
    d = np.concatenate(err['Service model 1.3']) - np.concatenate(err['Service model 1.2']); ids = np.concatenate(per_part['ids'])
    s = np.bincount(ids, d, n); c = np.bincount(ids, minlength=n); r = np.random.default_rng(20261227)
    b = [(lambda w: s[w].sum() / c[w].sum())(r.integers(0, n, n)) for _ in range(2000)]
    print(f'\nMAE of 1.3 minus MAE of 1.2: {d.mean():+.3f}, 95 % interval {np.quantile(b, .025):+.3f} to {np.quantile(b, .975):+.3f}')


if __name__ == '__main__': main()
