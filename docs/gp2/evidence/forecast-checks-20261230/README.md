# Checks of the forecasting evaluation, 30 December 2026

Run by Claude on a cloud Linux computer, with the original RAF file (sha256 `b43b0112...10d7`, not in the repository) and model 1.3.

| File | Question | Result |
|---|---|---|
| `01-leakage-model-1.3.txt` | Do the forecasts change when only the months after the origin change? (`analysis/scripts/leakage_check.py`) | No, in 4 of 4 windows. The earlier record (`closure-2026-12-16/cl-04`) was for model 1.1 |
| `02-excluded-series.txt` | How many series do the MASE and RMSSE averages leave out? (`count_excluded.py`) | 0 of 5,000 in each window, so every method is averaged over the same series |
| `03-second-run.txt` | Do second runs of `walkforward_service.py` (model 1.3) and `rolling_raf.py` (the other eight methods) give the saved files? | Yes, both byte for byte |

**Limits.** The leakage check compares the first forecast month of each window. It covers the model of the service, the naive method and
the 12-month average. It does not cover gradient boosting, whose settings were chosen on a period that overlaps the earlier windows. The
same result twice shows that the evaluation can be repeated, not that it is independent: model 1.3 was checked on the windows that
were already used for version 1.2.
