# Forecasting evidence pack — 2 January 2027

Technical evidence for independent review. Everything here is a measurement or a reference to code; nothing is a human evaluation. Labels: **[F]** fact checked in files or by a run, **[A]** assumption, **[U]** not verified.

**In one paragraph.** The service model (wethaq-forecast 1.3) is not the best method on the evaluation data. On average SES and TSB have smaller scaled errors, and "always zero" has the smallest of all. The model is better than SES and TSB only for parts requested in the last six months, and clearly worse for parts that have been idle longer. No result shows that forecasting raises the service level. The model has not been changed: that is a decision for the team (section 9).

## 1. Data

| | RAF | Synthetic aviation panel | Wethaq demand |
|---|---|---|---|
| Use | comparison of forecasting methods | inventory simulation | running the service, demonstration |
| Size | 5,000 parts × 84 months (1996 to 2002) | 60 parts × 3 locations × 72 months | synthetic requests only |
| Nature | real historical demand of another organisation | generated, seed 42 | created by the demo seed and tests |
| Zero months | 89.83 % | see `assessment.json` | – |
| Missing, negative or duplicate values | 0 | 0 | – |
| License | **none found** | CC BY 4.0 very likely; the files were not compared byte by byte **[U]** | own data |
| In the repository | totals and checksums only | derived results only | generator |

Sources and open license questions: [docs/DATASETS.md](../../../DATASETS.md). Raw RAF data must not be redistributed. One pair of RAF series is identical (RAF0420 and RAF0421) **[F]**.

The input for the new run was the public copy named in `DATASETS.md`. Its file layout differs from the project's `RAF_long.csv`, so the checksum differs; the script stops unless its averages equal `raf_walkforward_service.json` for four methods and five measures, and they do **[F]**.

## 2. Preprocessing

- No imputation, outlier removal, scaling or smoothing of the input. Months without demand are zeros.
- `assess.py` checks completeness and classifies each series: ADI = months / months with demand, CV² of the non-zero quantities; limits 1.32 and 0.49. RAF: 2,905 intermittent, 2,095 lumpy, no smooth or erratic series **[F]**.
- In the service a part's series starts at its own first demand. In `forecast.py`'s methods it starts at the first month of the data.

## 3. Splits and leakage

| Experiment | Training | Choice of settings | Test |
|---|---|---|---|
| Single holdout (`forecast.py`) | months 1 to 72 | months 73 to 78 | months 79 to 84 |
| Rolling origin (`rolling_raf.py`, `walkforward_service.py`, `segments_raf.py`) | months up to 60, 66, 72, 78 | α = 0.1 fixed | the next six months each time |
| α tuning (`rolling_raf.py`) | as above | α from the first three windows | last window only |
| Inventory | 2022 warm-up | – | 2023 |

Controls **[F]**: changing every month after an origin changed no forecast for nine methods and six target months (36 of 36, `forecast-checks-20261230`, `leakage_check.py`). Segments in the new analysis use months up to the origin only.

Known weaknesses **[F]**:
1. The gradient boosting settings were chosen on months 73 to 78. These months are the test window of origin 72 and lie after origins 60 and 66. Its rolling results are therefore not free of later data. NFR-05 is "partially met" for this reason.
2. Model 1.3 was made after seeing these windows with model 1.2. Its improvement over 1.2 is not an independent test.
3. On the synthetic panel the gradient boosting receives the flight cycles of the target month. That is valid only if flying is planned in advance **[A]**.

## 4. Models and settings

| Method | Settings |
|---|---|
| Service model 1.3 | SBA if ADI ≥ 1.32, otherwise SES; α 0.1; first interval = the part's own ADI; flat for 1 to 24 months (default 6) |
| – fewer than 6 months of history | weight min(1, k/6)^1 on the own estimate, the rest on the group mean |
| – no history | mean monthly demand of the group (demand class × criticality), or a documented manual estimate, or no forecast. Never zero for unknown |
| – range | ± 1.645 standard deviations, cut at zero |
| Zero, Naive, 12-month mean | none |
| SES, Croston, SBA | α 0.1 |
| TSB | α 0.1 and β 0.1 |
| Gradient boosting | scikit-learn, Poisson loss, global model, lags 1 to 12 and rolling features; 400 rounds, rate 0.03, 31 leaves, at least 100 per leaf, L2 1.0, seed 0 |

**[F]** On RAF the service used SBA in all 20,000 cases, so RAF says nothing about its SES branch.

## 5. Measures

Errors e = forecast − demand over the six months of a window.
- MASE = mean |e| / mean |monthly change in training|. RMSSE = √(mean e² / mean squared monthly change in training). Per series, then averaged. A series that never changes in training is left out.
- Bias = mean e. Positive is too high. It shows direction and size, it is not an accuracy measure.
- All values are averages over the four windows. MASE rewards forecasts near the median, which is zero here, so "always zero" wins it while it never covers a demand. Read it with the bias.

## 6. Results on RAF

### All series (4 windows × 5,000)

| Method | MASE | RMSSE | Bias | Forecast / demand |
|---|---|---|---|---|
| Always zero | 0.637 | 0.504 | −1.244 | 0.00 |
| Naive | 1.024 | 0.626 | −0.154 | 0.88 |
| SES | 1.052 | 0.594 | +0.058 | 1.05 |
| 12-month mean | 1.054 | 0.602 | +0.036 | 1.03 |
| TSB | 1.059 | 0.595 | +0.103 | 1.08 |
| **Service model 1.3** | **1.118** | **0.601** | **+0.315** | **1.25** |
| SBA | 1.200 | 0.620 | +0.578 | 1.47 |
| Croston | 1.230 | 0.627 | +0.674 | 1.54 |
| Gradient boosting | 1.335 | 0.642 | +0.144 | – |

Service model minus the other, 95 % bootstrap interval over series: SES MASE +0.066 [0.058, 0.075], RMSSE +0.007 [0.005, 0.009]; TSB MASE +0.059 [0.053, 0.066], RMSSE +0.006 [0.004, 0.008]. Small in RMSSE, but not chance.

### By kind of demand (new; MASE / RMSSE)

| Segment (cases) | Zero | Naive | SES | TSB | SBA | Service | Service forecast / demand |
|---|---|---|---|---|---|---|---|
| Intermittent (12,367) | 0.712 / 0.592 | 1.082 / 0.717 | 1.136 / 0.687 | 1.140 / 0.688 | 1.267 / 0.708 | 1.191 / 0.690 | 1.04 |
| Lumpy (7,633) | 0.512 / 0.359 | 0.925 / 0.475 | 0.914 / 0.442 | 0.927 / 0.443 | 1.089 / 0.475 | 0.998 / 0.454 | 1.44 |
| Demand in the last 6 months (9,431) | 0.485 / 0.419 | 1.305 / 0.676 | 1.073 / 0.556 | 1.085 / 0.558 | 1.005 / 0.540 | **0.959 / 0.527** | 1.38 |
| Last demand 6 to 23 months ago (10,226) | 0.737 / 0.559 | 0.737 / 0.559 | **1.004 / 0.608** | 1.007 / 0.608 | 1.336 / 0.673 | 1.227 / 0.649 | 1.20 |
| 24 months ago or more (343) | 2.098 / 1.364 | 2.098 / 1.364 | 2.151 / 1.354 | 2.150 / 1.354 | 2.730 / 1.326 | 2.489 / 1.315 | 0.48 |
| Low third by volume (6,668) | 0.834 / 0.663 | 1.215 / 0.784 | 1.267 / 0.756 | 1.268 / 0.756 | 1.394 / 0.770 | 1.324 / 0.756 | 0.77 |
| Middle third (6,664) | 0.594 / 0.466 | 0.980 / 0.587 | 1.004 / 0.554 | 1.014 / 0.555 | 1.145 / 0.580 | 1.069 / 0.562 | 0.98 |
| High third (6,668) | 0.482 / 0.383 | 0.876 / 0.506 | 0.885 / 0.473 | 0.895 / 0.474 | 1.062 / 0.509 | 0.962 / 0.484 | 1.32 |

The clearest pattern is the time since the last demand. SBA changes its forecast only in months with demand, so an idle part keeps its old level (audit finding WA-36). SES and TSB fall every month. That explains the average result: the model wins on active parts (against SES: MASE −0.115 [−0.127, −0.103]) and loses on idle ones (+0.210 [0.202, 0.217]).

The comparison of segments was chosen before the run, but it uses the same windows as all earlier work. It explains the result; it does not prove that a changed model would do better on new data.

### New parts (new, simulated)

At each origin a random tenth of the parts was given no history, and another tenth its last one to five months only. Groups were 500 random parts.

| Case (2,000 each) | MASE | RMSSE | Forecast / demand | Same parts, full history |
|---|---|---|---|---|
| No history (group mean) | 4.122 | 1.633 | 1.35 | MASE 1.113, RMSSE 0.605 |
| Last 1 to 5 months | 4.125 | 1.598 | 1.58 | MASE 1.097, RMSSE 0.589 |

In the second case 1,489 of 2,000 parts had no demand in those months, so the service saw them as new. The group mean is a poor guess for one part: the group's few large parts dominate it. Limits: Wethaq groups by class and criticality, which RAF does not have, so these numbers may be too pessimistic **[A]**. An earlier check with 6 to 24 months of history gave forecast / demand 1.89 (`WA-33_late_parts.txt`).

### The range (new)

| | Share inside lower..upper |
|---|---|
| All months | 94.9 % (nominal 90 %) |
| Months with demand | **44.3 %** (intermittent 30.5 %, lumpy 66.5 %) |

The lower limit was zero in every case, so the many months without demand are inside automatically. The range must not be presented as "90 % of demands". This closes the open question "coverage was never checked" with a negative answer.

## 7. From forecast to stock and purchase

1. Expected demand in the lead time = first month's forecast × lead days / 30 (`wethaq-api/src/gp2/forecasting.ts`). Lead time from the part, otherwise 30 days.
2. Inventory position = on hand + on order − reserved − shortfall. Quarantined goods do not count, and inbound goods are not added twice.
3. An alert appears when the position is below the expected demand. Recommended quantity = the difference, rounded up, at least 1.
4. Warehouse decides to turn it into a need, Management approves, Procurement orders. The model never does any of these. A stale or altered forecast is refused.
5. The loop was run on Fabric with synthetic data: steps S14, S17 and S18 of the A–Z scenario.

Limits: no safety stock; the first month stands for a longer lead time; demand is the *approved* quantity, so refusals lower it and a later cancellation does not.

## 8. Operational outcomes (separate from accuracy)

Synthetic panel, 2023, unmet demand waits (`inventory_backorder.json`):

| Policy | Fill rate | Mean stock |
|---|---|---|
| Fixed threshold with safety stock, no forecast | 99.87 % | 13.9 |
| Threshold from TSB forecast | 99.89 % | 14.2 |
| Threshold from gradient boosting | 99.89 % | 13.9 |
| True mean known | 99.87 % | 13.8 |
| **The system's alert rule, ordered exactly** | **64.13 %** | 4.3 |

- The gain of a forecast over a fixed threshold is 0.014 points and its interval starts at zero. **No benefit of forecasting is shown.**
- The alert rule serves much less because it has no safety stock. It is a warning for a person, not an ordering policy.
- The panel has steady demand made by a generator. It cannot stand for RAF-like demand, and RAF has no stock data **[F]**. Accuracy and service were therefore never measured on the same data.

## 9. Decisions for the team

| Option | For | Against |
|---|---|---|
| A. Keep model 1.3 and report the results as they are (used now) | Nothing changes before the evaluation; honest | Known weakness on idle parts |
| B. Use TSB or SES for idle parts | Would follow the pattern in section 6 | Chosen after seeing these windows, so it needs data not used here; a new model version, and every stored result must be produced again |
| C. Add safety stock to the alert | Addresses the 64 % | Changes requirement FR-AI-03 |

Recommendation: A now, and B with C as a planned experiment with a protocol written first. No change was made.

## 10. How to repeat

```
pip install -r analysis/requirements.txt
python3 analysis/scripts/segments_raf.py <RAF_long.csv> analysis/scripts/forecast.py forecast-service \
        analysis/results/raf_walkforward_service.json <out>        # about 10 seconds on 4 cores
bash analysis/run_all.sh <Wethaq_Datasets>                          # everything, needs the team's dataset folder
python3 analysis/scripts/check_manifest.py                          # no data needed; also runs in CI
```

`RAF_long.csv` needs the columns `series_id`, `month_index` (1 to 84) and `demand_qty`. Raw outputs: `analysis/results/raf_segments.json` (new), `raf_rolling.json`, `raf_walkforward_service.json`, `forecast_results.json`, `inventory_sim.json`, `inventory_backorder.json`, with checksums, versions and input checksums in `MANIFEST.json`. Seed 20270102; Python 3.13, NumPy 2.5.5, pandas 3.1.1.

## 11. Not measured

- Accuracy on real Wethaq demand: there is none.
- The SES branch, and groups by class and criticality, on real data.
- Whether an alert comes early enough (WA-66), and the accuracy of manual estimates.
- A comparison with the published results on the same RAF data (WA-39: the team reads the papers).
