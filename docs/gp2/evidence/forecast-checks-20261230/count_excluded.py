"""Counts the RAF series that the MASE and RMSSE averages leave out: forecast.py skips a series whose one-step
differences in the training months are all zero. Usage: count_excluded.py <RAF_long.csv>"""
import hashlib, sys
import numpy as np, pandas as pd
p = sys.argv[1]
Y = pd.read_csv(p).pivot(index='series_id', columns='month_index', values='demand_qty').values.astype(float)
print('RAF_long.csv sha256', hashlib.sha256(open(p, 'rb').read()).hexdigest())
for o in (60, 66, 72, 78):
    tr = Y[:, :o]
    print(f'origin {o}: {len(Y)} series, left out {int((np.abs(np.diff(tr, axis=1)).max(1) == 0).sum())}, no demand in training {int((tr.sum(1) == 0).sum())}')
