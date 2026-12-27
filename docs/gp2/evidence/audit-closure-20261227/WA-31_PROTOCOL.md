# WA-31: the inventory simulation with waiting demand. Protocol

Written and committed on 27 December 2026 **before** the script was run on the project's panel. The script was tried only on a made-up
panel with the same columns. Whatever the run gives is reported; no policy, measure or limit is added or dropped after seeing it.

## Question

The published simulation deletes demand that cannot be served. The system keeps it waiting. Does the comparison of the five policies
change when unmet demand waits?

## Data and policies

- The project's original panel `obj1_synthetic_demand.csv` (supervisor's generator, 60 parts x 3 locations, 2018 to 2023), a copy, unchanged.
  Its SHA-256 must equal the one in `analysis/results/MANIFEST.json`. Synthetic data: the result says nothing about real demand.
- The same five policies with the same code, demand estimates, starting stock and lead times: the generator's own rule ("current policy"),
  fixed threshold without a forecast, TSB forecast, gradient-boosting forecast, and the true mean as a reference. z = 1.645.
- 2022 is the warm-up year, 2023 is measured.
- Two extra rows that are not policies of the published comparison: the generator's rule with overlapping orders (to see how much the
  "one open order" limit matters), and the alert rule of the system (WA-32), as if a person ordered exactly what it recommends.

## Control

The run with lost demand must give every published number again. If one number differs, the script stops and there is no result.

## What changes

Demand that cannot be served waits. Arriving stock serves the oldest waiting demand first. The inventory position is stock on hand plus on
order minus waiting demand.

## Measures (2023)

Fill rate: share of demand served from stock in its own month. Mean backorder: units waiting at a month's end, per series. Mean waiting
time: months per unit demanded; a unit served at once counts 0, and a unit still waiting in December 2023 counts until then. Also average
stock, orders, and units still waiting at the end.

Uncertainty: 95% bootstrap intervals over the 60 parts (10,000 samples, seed 20261227), the same samples for every policy. They cover the choice of
parts, not another random year or another generator.

## How the result will be read

1. **Order of the policies.** Reported for each measure. A difference whose interval contains 0 is reported as "not distinguishable".
2. **Value of the forecast.** Only TSB minus fixed threshold and gradient boosting minus fixed threshold answer this, with the difference in average stock
   beside them, because more stock alone raises the fill rate. The gain over the generator's rule is not evidence for the forecast.
3. **The alert rule** is reported beside the policies and never under their numbers.
4. The report shows both runs. If the new run contradicts a sentence in the report, the sentence changes.

Months are the smallest unit, so waits shorter than a month are not seen. There are no costs in the model.
