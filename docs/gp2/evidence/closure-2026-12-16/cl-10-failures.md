# cl-10: the three Playwright failures of the first run, and the rerun (cl-10b)

Both runs are kept unchanged: cl-10-playwright-regression.log (first run, 3 failed) and cl-10b-playwright-rerun.log
(the same 3 specs again, all passed). The traces and screenshots of the first run were not kept (test-results/ is
overwritten by the next run), and the API log of that run was not kept, so the causes below are read from the
failure messages in cl-10 and the code; they are not separately proven.

| Spec | Failure in cl-10 | Cause | Rerun (cl-10b) |
|---|---|---|---|
| forecasting.spec.ts:55 (W-07 convert once) | expected "Not converted", received "PN-2026-000305 (Raised)" | Data reuse, shown by the message itself: the default part SP-075's alert had already been converted in the Phase 05 run, and an alert converts only once (FR-AI-05). | passed with GP2_FORECAST_PART=SP-021 (an alert not yet converted) |
| requests.spec.ts:59 (M-01/M-02) | the Overview heading did not appear after sign-in | Most likely the GP2 sign-in limit (10 per minute per client, routes.ts answers 429 RATE_LIMITED): the full suite signs in more than 10 times within a minute from one address. Inferred, not confirmed by a kept log. | passed, one spec per minute |
| fulfilment.spec.ts:58 (W-02 -> W-03) | test timeout (30 s) inside the API set-up, waiting for an operation to settle | Most likely the same limit: the set-up's sign-in reads `.token` without checking the status, so after a 429 it polls with no valid token until the 30 s timeout. Inferred, not confirmed by a kept log. | passed, one spec per minute |

None of the three is a product defect found by the test; the sign-in limit is intended behaviour (it is part of the
security design). The suite has no wait between specs, so a full run from one client meets the limit.
