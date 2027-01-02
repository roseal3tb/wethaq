# Protocol for re-evaluating the demand forecast — draft for approval

2 January 2027. **Nothing in this document has been run.** No model, setting or result was changed. It answers the independent
review of 2 January 2027: some settings were chosen on months that were later used for evaluation. The team approves, changes or
rejects it. Values marked **[decide]** are proposals and must be fixed in writing before the first run.

## 1. What is being asked

1. Is the service model (wethaq-forecast 1.3) more accurate than simple methods on months that nobody used to design it?
2. For which parts: recently used or idle, critical or not?
3. Separately: does a better forecast change service or stock?

Until an answer exists, model 1.3 stays in the service and the report keeps the present wording: no general improvement is shown.

## 2. Two kinds of result

| Kind | Data | What may be claimed |
|---|---|---|
| **Exploratory** | RAF months 1 to 84, the synthetic panel | Description only. Every month of both was already seen while methods and settings were chosen |
| **Confirmatory** | A series no one on the project has opened: another dataset with a clear licence, or Wethaq demand collected after the freeze in section 5 | A claim about accuracy, limited to that kind of data |

RAF cannot become confirmatory by splitting it again. **If no new data is found, the whole exercise is labelled exploratory** and
FR-AI-06 and NFR-05 are judged with that limit. RAF has no licence on record, so raw data stays out of the repository.

## 3. What is forecast

| Target | Meaning | Use |
|---|---|---|
| **Approved quantity per month of approval** | what the service reads today (`approved_demand_monthly`) | primary; keeps the comparison with the service |
| Net quantity: approved minus later cancelled and settled, in the month of approval | real need, closer to demand | sensitivity, Wethaq data only |
| Fulfilled quantity per month of receipt | what was supplied | not a target: it hides shortages |

- Refused requests are missing from all three. Report their number beside the result.
- The net quantity of a month can change later. Use its value **as it was known at the cutoff**, never today's value.
- RAF has one demand column; it is used as it is and only the primary target applies.

## 4. Cutoffs, and what each method may see

- Rolling origin. At origin *t* every method sees months ≤ *t* and forecasts *t*+1 to *t*+6.
- **An unfinished month is never used**, neither for training nor for scoring. The monthly run already uses the last complete month in
  Asia/Riyadh. A manual run that is allowed to include the running month is evaluated separately, scaled by nothing and labelled.
- Features known only later (flight cycles of the target month) are excluded, or a second run states that they were planned in advance.
- Segments, scaling values, group means and starting values use months ≤ *t* only.
- Parts with no demand before *t* are scored in their own cold-start group, not mixed into the average.
- Leakage check before any score is read: change all months after *t* and require byte-identical forecasts for every method.

## 5. Order of work

1. **Design months.** All choices are made here: smoothing constants, limits (ADI 1.32), history weights, gradient boosting settings,
   segment limits. Inside them, choose by rolling origin. On RAF: months 1 to 60 **[decide]**.
2. **Freeze.** Commit the code, settings, seeds, input checksums, this protocol with its decided values, and the analysis script.
   Record the commit. From here on nothing changes.
3. **Holdout.** Run once. Confirmatory data, or for the exploratory run RAF origins 60, 66, 72 and 78.
4. **Publish everything**, including methods that lose and parts that fail. If an error forces a second run, keep both and say why.

A change after step 3 starts a new protocol and needs new holdout data.

## 6. Methods

Always zero; naive (last month); SES; Croston; SBA; TSB; gradient boosting; service model 1.3 unchanged. The same starting rule and
the same parts for all. A combination that switches by idle time (TSB or SES for idle parts) may be entered only if it is written
down before step 2. It was suggested by the present results, so on RAF it is exploratory by definition.

## 7. Measures of accuracy

| Measure | Role |
|---|---|
| **RMSSE**, per series, then averaged | primary. Squared error suits a mean forecast |
| MASE | secondary. Favours forecasts near the median, which is zero here: always read next to "always zero" |
| Bias (mean signed error) and total forecast / total demand | direction and size |
| Coverage of the range: all months, **and months with demand alone**, with the mean width | the second number is the useful one (now 44.3 %) |

- Series that never change in training have no scale: count them and report them apart.
- Difference between methods: paired by series, 95 % bootstrap interval over series (10,000 draws **[decide]**), not over months.
- One primary comparison: service model against SES, on RMSSE. All others are secondary; correct them with Holm's method **[decide]**.

## 8. Segments, fixed in advance

- Time since the last demand at the origin: up to 6 months, 7 to 23, 24 or more.
- Demand class (ADI 1.32, CV² 0.49), and volume thirds.
- Criticality of the part: Wethaq data only. RAF has no such field and none will be invented.
- Cold start: no history, 1 to 5 months.

A segment with fewer than 100 series **[decide]** is shown without an interval or a conclusion.

## 9. Service and stock, a separate experiment

- Never inferred from accuracy. Same demand, lead times and random numbers for every policy (common random streams), at least 200
  replications **[decide]**, and the difference between policies reported per stream.
- Policies: the system's alert rule as it is; the alert rule with safety stock; a fixed threshold without a forecast; thresholds from each
  forecast; true mean known.
- Report holding, ordering and shortage cost (unit costs **[decide]**), fill rate, number and length of stockouts, by criticality, and mean stock.
- Compare at equal mean stock or equal fill rate, otherwise a policy wins only by holding more.
- Add cases with intermittent demand, longer lead times and late suppliers. The present panel has steady demand.

## 10. Decision rule, agreed before step 3

| Result on confirmatory data | Decision |
|---|---|
| Service model better than SES by at least 0.01 RMSSE **[decide]** and the interval excludes 0 | keep 1.3; the claim is limited to that data |
| Interval includes 0, or the difference is smaller | no difference shown; prefer the simpler method, or keep 1.3 for its handling of new parts and say so |
| Service model worse by at least 0.01 and the interval excludes 0 | plan a new model version as a separate change with its own tests |
| Only exploratory data | no model decision is based on it |

Coverage: the range is called a 90 % range only if months with demand are also covered at 85 to 95 % **[decide]**. Otherwise the screens and
the report keep calling it an indicative range.

## 11. What is recorded

Commit, protocol version, data source, licence and SHA-256, library versions, seeds, run time, every score per method and segment, number of
parts left out and why, the leakage check, and a short list of departures from the protocol. Results go to `analysis/results/` and its manifest.

## 12. Needed from the team before starting

1. Approve or change the **[decide]** values.
2. Find confirmatory data with a licence, or accept an exploratory result.
3. Say who may open the holdout, and when.
4. Decide whether gradient boosting is still needed: the service does not use it.
