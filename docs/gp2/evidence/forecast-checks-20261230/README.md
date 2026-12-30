# Checks of the forecasting evaluation, 30 December 2026

Run by Claude on a cloud Linux computer, with the original RAF file (sha256 `b43b0112...10d7`, not in the repository) and model 1.3.

| File | Question | Result |
|---|---|---|
| `01-leakage-model-1.3.txt` | Do the forecasts change when only the months after the origin change? (`analysis/scripts/leakage_check.py`) | No, in 4 of 4 windows. The earlier record (`closure-2026-12-16/cl-04`) was for model 1.1 |
| `02-excluded-series.txt` | How many series do the MASE and RMSSE averages leave out? (`count_excluded.py`) | 0 of 5,000 in each window, so every method is averaged over the same series |
| `03-second-run.txt` | Do second runs of `walkforward_service.py` (model 1.3) and `rolling_raf.py` (the other eight methods) give the saved files? | Yes, both byte for byte |
| `04-leakage-all-methods.txt` | The same leakage question for all six forecast months and all nine methods, gradient boosting trained again in each case (`leakage_all_methods.py`) | No forecast changed: 36 of 36 (nine methods, four windows). The control changed every method except the one that always predicts zero |

**What this means for NFR-05: partially met.** The repeated run matches, and no forecast uses a later month. The criterion also asks that
training always comes before the evaluation point. The settings of the gradient boosting comparison do not meet this in the first three
windows: `forecast.py` chose them with training up to month 72 and scores on months 73 to 78, and they were then used at origins 60, 66 and 72.
Only the last window (months 79 to 84) comes after the choice.

**Limits.** File 01 compares the first forecast month and three methods only; file 04 completes it. The same result twice shows that the
evaluation can be repeated, not that it is independent: model 1.3 was checked on the windows that were already used for version 1.2.
