# WETHAQ GP2 — Final audit and remediation register

Branch `review/final-closure`, based on `main` at `69d1b67` (tree `e86c526`). This file is the persistent progress
register of the final independent audit: what was checked, what was changed, the evidence, and what is still open.
Labels: [PROVEN] directly verified (the evidence says how), [UNMERGED] on this branch only, [ASSUMPTION],
[PLANNED], [OPEN]. Categories: RE requirements/stakeholders, SR science/research, DD design decisions, IE
implementation/evaluation.

## 0. Baseline (Phase 0)

| Item | Finding | Label |
|---|---|---|
| Authoritative baseline | `main` 69d1b67, tree e86c526 (PR #52 merge). The supplied `wethaq-main 3.zip` is byte-identical to this commit (`diff -rq`: no differences). | [PROVEN — IE] |
| Candidate V2 (`wethaq-integrated-candidate-v2.zip`) | main + 9 changed files: identity own-property checks, 72-byte password guard, forecast range wording, request-page copy, a GP2 auth change. Not newer than main in any other file. | [PROVEN — IE] |
| Requirements baseline | `docs/gp2/design/Proposed_Requirements_Baseline_V1.3.md`: 59 FR, 5 NFR (counted from the tables). | [PROVEN — RE] |
| Previous audit conclusions | Treated as inputs. Each change below was re-derived from the source and tested here. | — |

## 1. Candidate V2 changes, reviewed one by one

| Change | Decision | Evidence |
|---|---|---|
| Chaincode identity: `role in allowed` and `ROLES[msp]` matched inherited names (`constructor`, `__proto__`) | Adopted (defense in depth). No exploit: downstream grants already refuse such callers (the new test also passes on main). | commit a6dd240; chaincode 179/179 |
| bcrypt 72-byte input limit on new passwords (API, admin, GP1 dialog) | Adopted. Existing hashes and login are unchanged, so no account is locked out. | commit 8da849f; account tests 8/8 |
| Forecast column "90% range" → "Estimated range" and a note that ranges are heuristic | Adopted: the model multiplies a residual or group spread by 1.645; no empirical coverage was measured. | commit 6fc40f0 |
| Request page: "Every rule is checked again on the ledger" | Corrected to what the chaincode actually re-checks: authorization at submit (`policyRule`, phase01.ts) and the monthly quota at approval. The reason length is checked by the API only (the ledger keeps its hash). | commit 6fc40f0 |
| GP2 authentication: take roles and scope from the database instead of the token | **Not adopted.** Migrations 009 and 017 already raise `session_version` on any role, scope, portal or status change, so a token with stale claims is refused (401 TOKEN_REVOKED, test `SEC-6` in gp2-routes.test.ts). The change had no demonstrated benefit. | source review |

## 2. Defects found and fixed on this branch

| ID | Defect | Severity | Root cause | Fix | Regression evidence |
|---|---|---|---|---|---|
| D-FC-1 | A forecast worker killed after claiming a run left it `running` forever, and the unique active-run index then refused every new run (monthly and manual). | High (forecasting stops silently) | `claim()` commits `running` before work; nothing could tell a dead worker from a slow one. | Ownership = session-level PostgreSQL advisory lock taken before `running` is committed; PostgreSQL releases it when the worker's connection ends. Each pass marks failed any running run whose lock is free (no timeout, a slow live worker is never touched); values and final state stay in one transaction; final UPDATE requires `state='running'`. `claimed_by` column (migration 019) keeps who had it. | Reproduced on main and fixed on the branch (`evidence: forecast-recovery-repro.log`); `tests/test_recovery.py` 7 tests on PostgreSQL 16 (claim, live worker untouched, killed worker recovered, two recoverers, lost run keeps no values, normal run, monthly re-queued); added to CI (migrations job). |
| D-AI-08 | FR-AI-08 acceptance: a new part with no history and no group got no forecast (correct: never zero) but there was no way to record the "documented manual estimate with its uncertainty" the requirement asks for. | Medium (Should requirement partly met) | Not implemented. | Migration 020 `forecast_manual_estimates` (append-only, range check, basis ≥ 15 chars); API `POST/GET /ops/forecasts/manual-estimates` (Warehouse, Procurement record; all forecast roles read; audit log entry; 409 for parts with demand); forecast model uses the latest estimate only when there is no history and no group (`manual_estimate`, `cold_start`); model version 1.2; forecast page panel and form. | Python model test; API tests (roles, validation, append-only, audit, history, 409); frontend helper tests; real service run as `wq_forecast` on a scratch copy (`evidence: fr-ai-08-service-check.log`). |

## 3. Reviewed and found correct (no change)

| Area | What was checked | Label |
|---|---|---|
| F-02 ledger history (CC-R4/R5) after PR #52 | Empty range, sparse rejected pages, cursor validation, scope: 82/82 on a disposable Fabric 2.5.12 D3 network (PR #52 evidence). | [PROVEN — IE] |
| F-03 DBC-33 and CC-15 actor rule | Chaincode tests (f03-dbc33.test.ts, phase03/04) and the D3 run. Team network not upgraded. | [PROVEN — IE] for code; [OPEN — IE] team network |
| Session invalidation | Migrations 009/017 raise `session_version` on role, scope, portal and status changes; test SEC-6. | [PROVEN — IE] |
| Forecast is decision support only | `wq_forecast` has no privilege on purchase, request or alert tables; no forecast route approves or orders (gp2-phase05 BR-14 tests, extended for the new route). | [PROVEN — IE] |
| Requirement counts | 59 FR + 5 NFR in baseline V1.3; RTM_FINAL has 64 rows, generated from the baseline text. | [PROVEN — RE] |

## 4. NFR-03 concurrent latency: root cause (no threshold changed)

Target (baseline V1.3): write p95 ≤ 2,000 ms on the documented local network, measured sequentially (≥100 per type) and
with 10 concurrent. Sequential: met (p95 581–688 ms). Ten concurrent writes on the **same stock key**: p95 5.2–5.3 s
(Approve, Dispatch, ConfirmReceipt, ReceiveSupply). Ten concurrent SubmitRequest (no shared key): p95 286 ms (met).

[PROVEN — IE] Root cause, from the recorded run cl-19 (ReceiveSupply, 10 × 10): 100 operations needed 550 attempts, 450
of them MVCC_READ_CONFLICT, and the 100 valid writes landed in 100 distinct blocks. That is exactly what optimistic
concurrency on one hot key gives: in each block only one of the waiting transactions that read the same version can be
valid, so the k-th of ten concurrent writes commits on its k-th attempt (1+2+…+10 = 55 attempts per round of 10 →
550). Latency ≈ k × block interval; with `BatchTimeout` 500 ms plus validation, ≈ 0.52 s per block, the 10th write
waits ≈ 5.2 s, matching p95 5,243 ms and p50 2,535 ms (≈ the 5th). The centralized Baseline C with the same API and
rules measured 334 ms (E-08), which isolates the cost in the ordering/validation cycle, not in the API.

What would change it, and why nothing was changed here:
- Shorter `BatchTimeout` (for example 150 ms) shortens each round; it is a network configuration decision for the team
  network, and NFR-03 is defined on the documented network. [PLANNED — DD] measure on a disposable network if the team
  wants the trade-off (more, smaller blocks).
- Serializing hot-key writes in the API removes wasted attempts but not the one-block-per-write limit.
- Splitting the stock key (per-reservation records) would break the atomic `min(approved, available)` reservation and
  the invariants FR-IN-01/02 rely on. Rejected: it would weaken consistency to pass a test.

[OPEN — IE] NFR-03 remains **partially met** and is reported as a limitation with this explanation.

## 5. Execution evidence on this branch

| Run | Result | Where |
|---|---|---|
| CI on PR #53 (head 1044f9f) | 14/14 jobs success, incl. the new PostgreSQL recovery tests in the migrations job | GitHub checks of PR #53 |
| Chaincode `npx vitest run` | 179/179 | local |
| Forecast service unit + PostgreSQL recovery tests | 12 + 7 (19 with model tests at the time of the run) | local, PostgreSQL 16 sandbox |
| Frontend `npm test`, `check`, ESLint (0 errors), build | 84/84, ok, ok, ok | `evidence/final-2026-12-23/frontend-checks.log` |
| API Phase 05 + integrity tests | 36/36 | local |
| API full suite `npx vitest run` (head 1044f9f) | 317 passed, 9 skipped (Fabric integration needs a network) | `api-vitest.log` |
| Browser, scratch GP2 install: `table-accessibility.spec.ts` | 1 passed | `gp2-forecast-browser.log` |
| Browser: `forecasting.spec.ts` | 3 **skipped**: needs `GP2_FORECAST_DIR`, `DATABASE_URL` and the e2e-p5 fixture part (SP-075), not present in this install. Not counted as a pass. | `gp2-forecast-browser.log` |
| Browser: `forecast-manual-estimate.spec.ts` (new) | 1 passed, axe light/dark clean, after fixing a stray dash in the Basis cell (run 1 kept) | `fr08-ui-browser*.log`, `fr08-forecast-page.png` |
| Stuck-run reproduction on main vs branch | main: run stays `running`, new run refused (`forecast_runs_active_idx`); branch: recovered, slot free | `forecast-recovery-repro.log` |
| FR-AI-08 on the real service as `wq_forecast` | part without history/group + estimate → 6 rows `manual_estimate`; part without estimate → 0 rows | `fr-ai-08-service-check.log` |

Historical evidence (not re-run here): GF E-01..E-08 (15 Dec), closure cl-01..cl-27 (16 Dec), PR #52 D3 82/82 (22 Dec).

## 6. Supervisor transcript → system (RE)

The transcript (speech-to-text, Arabic, noisy) is the source. Quotes are paraphrased where the text is garbled.

| # | Supervisor observation (meaning) | Where it is answered | Evidence | Gap |
|---|---|---|---|---|
| S1 | "Where do requests come from? Who requests, through which screen?" A university-style example: a college raises a request on its own screen. | Unit portal (Requester) raises requests; nothing is requested by phone or outside the system. | FR-RQ-01, e2e-gp2, A–Z | None |
| S2 | "I need the whole story A to Z." | REQUEST_LOOP.md and the demo script (DEFENSE_PACK §2): request → approval → reservation → shortage → procurement → supplier → receipt → dispatch → delivery → verified receipt → closure. | A–Z cl-07 (113/0, historical) | Re-run on the final release before the defense |
| S3 | "The requester must see the status of the request (open, when it arrives, closed)." | Unit request detail: status, quantities, expected date from PO, closure. | FR-RQ-12, FR-PR-08 | None |
| S4 | "Not anyone requests any amount: a higher management approves." | Management approval with written reason for rejection or reduction; SoD (no self-approval). | FR-RQ-08..10, FR-SC-02 | Domain policy values are synthetic (D-01) |
| S5 | "Is there stock? If not, the warehouse orders from the supplier." | Atomic reservation; shortfall → system purchase need → Management decides → Procurement orders. | FR-IN-01..03, FR-PR-01..04 | None |
| S6 | "The supplier is important: do we give them access/screen?" | Supplier portal: accept/decline orders, ship with serials; sees only its own orders. | FR-PR-05/06, FR-SC-04 | None |
| S7 | "AI part: alert before stock runs out, based on old requests; procurement management approves, another screen." | Forecast from approved demand → alert → Warehouse converts to need → Management → Procurement. The AI approves nothing. | FR-AI-01..05, BR-14 tests | Forecast accuracy on real data unknown (RAF proxy) |
| S8 | "Where is blockchain if only the planner uses the system?" Value only if several parties enter and nobody can change a transaction. | Four portals, several organizations' identities, two endorsing organizations (D3), committed rejections, history verification. | FR-BC-01..04, E-08 | Organizational independence is limited (see DEFENSE_PACK §4); D-01 open |
| S9 | "Explain it to me in clear Arabic." | DEFENSE_PACK has Arabic explanations for each step and concept. | — | Team must rehearse |
| S10 | Four parties: supplier, store/manager, receiver (units), and approval by the manager. | Roles: Requester/Receiver (unit), Management, Warehouse, Procurement, Admin, Auditor (ops), Supplier, Delivery. | FR-SC-01 | Role count ≠ organization count |

## 7. Reference projects (TrustDose, Farm-to-Fork) as benchmarks (SR/DD)

Adopt: their report structure (problem, objectives, scope, background, related work with a competitive comparison
table, requirements elicitation, backlog/user stories, architecture and class/data diagrams, interface design,
implementation, UAT with participant demographics, an NFR table "measure / target / result", discussion, future work,
appendices with instruments). Improve on: both measure NFRs with 3–5 users and report averages or "100%" (for example
Farm-to-Fork performance "≤ 60 s", min 42 s with 5 users; security "3 users attempted"); Wethaq reports n, p50, p95 and
max, the MVCC ratio, refused-call counts, and failures that did not meet the target. Avoid: calling a single-operator
private chain "decentralized" or "tamper-proof", choosing a platform for convenience without a threat model, unverified
citations (the Farm-to-Fork paper contains an "[add reference]" placeholder and a duplicated reference), and interview
quotes used as evaluation results.

## 8. Remaining external actions (only what needs people, approval or the team's infrastructure)

| Action | Who | Why | Evidence to return |
|---|---|---|---|
| Review and approve merging PR #53 | Team (Rose) | Branch changes migrations 019/020 and the forecast service | Merge SHA and tree |
| Upgrade the team Fabric network to the current chaincode (F03_UPGRADE_PROCEDURE.md), then run A–Z and blockcheck | Team, with approval | FR-PR-02/03, FR-SC-02, FR-BC-01/02, FR-AU-01 remain "not fully verified" until then | Upgrade log, A–Z, blockcheck |
| Apply migrations 019 and 020 to the team database, restart the forecast service (stop old workers first) | Team | Recovery and FR-AI-08 need them | `npm run migrate` output |
| E-04 usability sessions (5–8 volunteers), NFR-04 | Team + volunteers | Human evaluation cannot be simulated | Session sheets per E04_SESSION_KIT.md |
| E-06 manual keyboard and screen-reader checks | Team | Automated axe checks are not manual validation | E06_ACCESSIBILITY_CHECKLIST.md filled |
| Domain validation D-01 (quotas, approval levels, reason codes) | Domain specialist | Policies are synthetic | Signed responses register |
| Supervisor review of the final report and demo | Supervisor | Formal acceptance | Meeting notes |
| Decide on NFR-03: accept as limitation or test a shorter BatchTimeout | Team | Configuration trade-off | Decision recorded |

## 9. Readiness verdict

**Ready for integration validation** (then human evaluation). Not "ready for final approval": PR #53 is unmerged,
the team network runs the pre-F-03 chaincode, E-04/E-06/D-01 have not happened, and NFR-03 is partially met. The
implementation and automated evidence support a defensible demonstration on a fresh install today.
