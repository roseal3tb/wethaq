# Wethaq analysis scripts (Sprints 3–4)

These scripts produce the forecasting and inventory results that the dashboard shows. They are kept here so the results can be reproduced, as the proposal requires.

## Run

1. Install Python 3.11 or newer, then the packages:
   ```
   pip install -r requirements.txt
   ```
2. Run everything (about 2–3 minutes), giving the path to the `Wethaq_Datasets` folder supplied by the supervisor:
   ```
   bash run_all.sh ~/path/to/Wethaq_Datasets
   ```
3. Results are written to `out/`, with `out/MANIFEST.json` (SHA-256 of every result, of the scripts that produced it and of the input datasets, plus the Python and package versions). Compare them with the reference copies in `results/`:
   ```
   python3 scripts/compare_results.py results out
   ```
   It compares every number and exits with code 1 if anything differs. On 27 November 2026 a full run (Python 3.13, pandas 3.1, NumPy 2.5, scikit-learn 1.9) reproduced every file in `results/` exactly; see `docs/gp482/evidence/completion-2026-11-27/python-reproduction.txt`.

`results/MANIFEST.json` describes the reference copies. The API reads it and labels each result it serves as `verified`, `modified` (the file changed after the manifest was written), `outdated` (a script that produced it changed since) or `unverified` (no manifest entry). A missing result file is answered with HTTP 503 (`reason: missing`), a file that is not valid JSON with 503 (`reason: damaged`) and a file with an unexpected structure with 503 (`reason: invalid`); the API never substitutes other data. After running the scripts again and copying `out/` into `results/`, write the manifest again:
   ```
   python3 scripts/write_manifest.py results ~/path/to/Wethaq_Datasets scripts
   ```
When only one result was produced again, `write_manifest.py --only <result> results <input file> scripts` updates that entry alone and records its own date, versions and input file.
`scripts/check_manifest.py` (run in CI) also fails when `raf_walkforward_service.json` or `raf_segments.json` was made with another version of the service's `model.py`, and when a generated table of report section 7.6 differs from the result files (`scripts/report_tables.py --check`; `--write` writes the tables).

The datasets are not stored in this repository. `raf-forecasts.json` holds the aggregate RAF results and 40 synthetic demonstration series; until 29 December 2026 it held the real history of 40 RAF parts, which older commits still contain. Sources and licenses: [docs/DATASETS.md](../docs/DATASETS.md). The scripts read:

| File | Used for |
|---|---|
| `01_RAF_Spare_Parts_Demand/Data/RAF_long.csv` | Forecasting (real RAF demand, 5,000 parts, 1996–2002) |
| `04_Optional_Extras/A_Synthetic_Aviation_Demand_12960/obj1_synthetic_demand.csv` | Inventory simulation (synthetic panel, 60 parts × 3 locations, 2018–2023) |
| `04_Optional_Extras/A_Synthetic_Aviation_Demand_12960/generate_obj1_synthetic_demand.py` | The supervisor's generator, used for the synthetic panel's lead times and settings |

## Scripts, in run order

| Script | What it does | Main output |
|---|---|---|
| `assess.py` | Checks both datasets and classifies each series (smooth, erratic, intermittent, lumpy) | `assessment.json`, `raf_series_classes.csv` |
| `forecast.py` | Naive, MA12, SES, Croston, SBA, TSB and a global gradient-boosting model; chronological holdout; MAE, RMSE, MASE, RMSSE, bias | `forecast_results.json`, `forecast_results.xlsx` |
| `forecast_ablation_no_flight_cycles.py` | Same as above with the flight-cycle feature removed, to measure its effect | `ablation/forecast_results.json` |
| `raf_export.py` | Collects the aggregate RAF results and makes 40 synthetic demonstration series with their forecasts for the dashboard's forecasting page. Needs no dataset | `raf-forecasts.json` |
| `rolling_raf.py` | Rolling-origin evaluation of the RAF forecasts over four windows | `sprint4/raf_rolling.json` |
| `walkforward_service.py` | GP2 Phase 05 (P5-08): the same four RAF windows for the forecast service's own model (`forecast-service/wethaq_forecast/model.py`), against Naive, MA12 and Zero | `sprint4/raf_walkforward_service.json` |
| `segments_raf.py` | The same windows by kind of demand (class, volume, time since the last demand), simulated new parts, and how often demand lies inside the service's range | `sprint4/raf_segments.json` |
| `inventory_sim.py` | Monthly periodic-review simulation comparing the current policy, a fixed threshold and forecast-based reorder points (2022 warm-up, 2023 measured, z = 1.645) | `sprint4/inventory_sim.json` |
| `inventory_export.py` | Exports the simulation results for the dashboard | `inventory-sim.json` |
| `write_manifest.py` | Records the checksums of the results, scripts and datasets | `MANIFEST.json` |
| `compare_results.py` | Compares a new run with the reference copies (not part of `run_all.sh`) | — |

## Differences from the proposal

- **Forecasting dataset:** the proposal planned to forecast on the synthetic aviation panel. With the supervisor's approval (Option A), forecasting uses the real RAF dataset, and the synthetic panel is used for the inventory simulation.
- **Machine-learning model:** XGBoost could not be installed in the working environment, so scikit-learn's `HistGradientBoostingRegressor` (Poisson loss) is used as the gradient-boosting model.
- **Simulation:** SimPy was not available, so the inventory simulation is a direct monthly loop in Python. It models the same periodic-review, lost-sales process.
- **Shipment data:** the dashboard's demonstration shipments are generated by the application itself; the synthetic logistics dataset (folder `02_Logistics_Operations`) is not used.

## GP2 forecast service on RAF (Phase 05, P5-08)

`raf_walkforward_service.json` evaluates the model the GP2 forecast service runs (SES, or SBA when ADI >= 1.32, alpha 0.1)
on the 5,000 RAF series, origins 60, 66, 72 and 78, six months ahead, mean over the four windows:

| Method | MASE | RMSSE | Bias (ME) |
|---|---|---|---|
| Wethaq service model 1.3 | 1.118 | 0.601 | +0.315 |
| Naive | 1.024 | 0.626 | -0.154 |
| Moving average 12m | 1.054 | 0.602 | +0.036 |
| Zero (always 0) | 0.637 | 0.504 | -1.244 |

The service model is slightly better than Naive on RMSSE (0.96 of Naive, level with the 12-month average) and worse on MASE
(1.09 of Naive); it over-forecasts on average. On intermittent demand, MASE and RMSSE favour forecasts near zero (Zero has the best scores but never covers
demand), so these scores are read with the bias. **RAF series are not Wethaq parts**: this shows how the method behaves on
real intermittent spare-parts demand, not how well it forecasts Wethaq demand, which in the demonstration has one month of
synthetic history. The result is reproduced byte for byte by a second run, and `MANIFEST.json` records its checksum.

This row was produced again on 27 December 2026 for model 1.3. Model 1.2 gave MASE 1.200, RMSSE 0.620 and bias +0.578: it
padded a part's history with zeros back to the oldest part's first demand, which pulled down the forecast of a newer part
(audit finding WA-33). Model 1.3 starts each part at its own first demand and starts SBA from the part's own mean interval.
Neither uses data after the forecast origin. The change was made to repair new parts, and these windows were also used to
check it, so the better RAF row is not an independent test. The input was the public copy of the same RAF panel
(`canerturkmen/gluon-ts`, branch `intermittent-datasets`) in the layout of `RAF_long.csv`; with it, all twelve Naive,
moving-average and Zero rows equal the earlier ones exactly.

All results apply only to these datasets and assumptions. The synthetic panel shows how the policies behave, not real-world savings.
