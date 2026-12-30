# WETHAQ GP2 — Final audit and remediation register

Sections 0–9 record the audit on branch `review/final-closure` (based on `69d1b67`), merged as PR #53 at `436be86`
(tree `542201a`) on 22–23 Dec 2026; they are kept as written then. Sections 10–14 record the post-merge validation on
`review/post-merge-final-closure`. This file is the persistent progress register of the final independent audit: what was checked, what was changed, the evidence, and what is still open.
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
| ~~Review and approve merging PR #53~~ done: merged at 436be86 | Team (Rose) | — | Merge SHA 436be86, tree 542201a |
| Upgrade the team Fabric network to the current chaincode (F03_UPGRADE_PROCEDURE.md), then run A–Z and blockcheck | Team, with approval | FR-PR-02/03, FR-SC-02, FR-BC-01/02, FR-AU-01 remain "not fully verified" until then | Upgrade log, A–Z, blockcheck |
| Apply migrations 019 and 020 to the team database, restart the forecast service (stop old workers first) | Team | Recovery and FR-AI-08 need them | `npm run migrate` output |
| E-04 usability sessions (5–8 volunteers), NFR-04 | Team + volunteers | Human evaluation cannot be simulated | Session sheets per E04_SESSION_KIT.md |
| E-06 manual keyboard and screen-reader checks | Team | Automated axe checks are not manual validation | E06_ACCESSIBILITY_CHECKLIST.md filled |
| Domain validation D-01 (quotas, approval levels, reason codes) | Domain specialist | Policies are synthetic | Signed responses register |
| Supervisor review of the final report and demo | Supervisor | Formal acceptance | Meeting notes |
| Decide on NFR-03: accept as limitation or test a shorter BatchTimeout | Team | Configuration trade-off | Decision recorded |

## 9. Readiness verdict

*(As written before the merge; superseded by §14.)* **Ready for integration validation** (then human evaluation). Not "ready for final approval": PR #53 was unmerged at the time,
the team network runs the pre-F-03 chaincode, E-04/E-06/D-01 have not happened, and NFR-03 is partially met. The
implementation and automated evidence support a defensible demonstration on a fresh install today.

---

## 10. Post-merge baseline (23 Dec 2026)

| Check | Result | Label |
|---|---|---|
| `main` HEAD | `436be86da63443d855cf581141a93447a71d8271`, merge of PR #53; parents `69d1b67` and `8d6d273` | [PROVEN — IE] |
| Tree | `542201afedd7b6e73374b2d8d866d20e547a8ede`, identical to the PR head's tree (`git diff 8d6d273 436be86` empty) | [PROVEN — IE] |
| Commits | the nine PR commits plus the merge; no commit after the merge | [PROVEN — IE] |
| Post-merge CI | Workflows run on pull requests only, so nothing ran on the push. Dispatched on `main`: *Wethaq quality checks* and *Fabric integration (manual)* (results in §14) | [PROVEN — IE] |
| Deployment | Vercel status "Deployment has completed" = static preview of the web build only. No API, database or Fabric deployment exists or was made. Team database and network untouched. | [PROVEN — IE] |

## 11. Post-merge verification of the merged remediation

| Area | Finding | Action on this branch | Evidence |
|---|---|---|---|
| Forecast recovery: legacy runs | A run left `running` by a worker older than migration 019 has no `claimed_by` and no lock; the merged code would have recovered it even if that old worker were still alive (rolling deployment). | Recovery now skips owner-less runs and logs them; operator SQL documented. | `test_a_run_claimed_by_an_older_worker_is_left_for_an_operator` |
| Forecast recovery: fencing | Final writes required `state='running'` only. | Success and failure writes now also require `claimed_by` = this session (host:pid:backend pid). | `test_only_the_claiming_session_can_finish_a_run` |
| Forecast recovery: vanished client | A worker whose host disappears without closing TCP keeps its backend (and lock) until the server notices. | The service sets `tcp_keepalives_idle/interval/count` = 30/10/3 and `client_connection_check_interval` = 10 s per session (≈ 1 min bound); client keepalives too. | `test_connect_sets_server_side_keepalives` |
| Forecast recovery: races, restart | — | Tests for two workers racing for one run (claimed once) and restart after a crash. | 2 tests |
| Deployment ordering | A 1.2 worker on a database without 020 fails its run with a clear error and leaves nothing running. | Documented (README "Upgrading", runbook step 4–5). | observed in test run |
| FR-AI-08 precedence | — | Tests: estimate ignored once own history or a group appears; concurrent estimates kept, latest used; a manual-estimate run feeds the alert, no need created. | model + API tests |
| Chaincode identity, bcrypt 72 bytes, wording | Re-read; no defect found. | — | chaincode 179/179, account tests |
| `forecasting.spec.ts` (skipped before) | Needed env vars and an unconverted alert; its third test needed a *closed* alert left by another fixture. | Deterministic fixture `evaluation/phases/p05/forecasting-spec-fixture.mjs`; third test made self-contained. 3/3 pass with axe light/dark. Attempts 1–3 kept. | `forecasting-spec*.log` |
| `gf-az.mjs` | Still expected the pre-F-03 rule (second manager approves a system need) → 2 FAIL on the merged chaincode. Script defect, not product. | Accept the DBC-33 outcome; 111/0 after. Failed run kept. | `nfr03/run2-az-500ms.log`, `az-100ms.log` |

## 12. NFR-03 controlled experiments (disposable Fabric 2.5.12, D3, merged chaincode, 2-CPU host)

Workload: 30 sequential approvals, then 10 × 10 concurrent approvals on one stock key (`evaluation/gf/nfr03-batch-experiment.mjs`).
Only the orderer `BatchTimeout` varies (MaxMessageCount 10), a fresh channel per configuration.

| BatchTimeout | Sequential p95 | Concurrent p50 / p95 / max | tx/s | Attempts / MVCC / blocks | Reserved = approved ≤ on hand |
|---|---|---|---|---|---|
| 1 s | 1,115 | 4,944 / 10,083 / 10,281 | 0.99 | 550 / 450 / 100 | yes |
| 500 ms | 602 | 2,845 / 5,522 / 5,652 | 1.81 | 550 / 450 / 100 | yes |
| 200 ms | 305 | 1,714 / 2,820 / 3,164 | 3.52 | 550 / 450 / 100 | yes |
| 100 ms, 4 runs | 190–214 | 1,006–1,176 / 1,686–1,942 / 1,835–2,234 | 5.23–5.95 | 529–543 / 429–443 / 100 | yes |

[PROVEN — IE] The 500 ms result reproduces the historical failure (cl-19: 550/450/100, p95 5.2 s). [PROVEN — IE] At
100 ms the concurrent p95 met the 2 s target in all four runs on this host. [OPEN — DD] Whether the team network
adopts a 100 ms batch timeout is a configuration decision needing approval and re-measurement there; the threshold was
not changed and nothing in the chaincode, endorsement policy or consistency rules was changed. Other hot-key write
types were not re-measured at 100 ms. Retry backoff and API-side serialization were analysed and not adopted: both
keep one valid write per block, so neither can beat k × block interval. Evidence: `postmerge-2026-12-23/nfr03/`.

## 13. Supervisor transcript, re-read

The ten observations in §6 stand. Two more concerns in the transcript are recorded:

| # | Observation (meaning) | Where answered | Gap |
|---|---|---|---|
| S11 | "The matters are sensitive" — who may see what (military context) | Visibility matrix FR-SC-04; supplier and carrier see only their slice; synthetic data only | Real classification rules unknown → D-01 Q8 |
| S12 | Transcript line 43, verbatim (speech-to-text): «الحين صار عندنا فور بلاش بورس. السبلاير مش بسارج مانجر نفسه. والرسيفر اللي هو مثلاً كليات اللي يتلبون. والمانجر نفسه اللي هو لو سبلاير ضغط طلب لازم ياخذ أطلوب من المانجر.» It follows line 41 «... طب دكتورة عندي سؤالس. أنت تحسين.», so it may be a **team member** summarising, not the supervisor. | Current design: Management approves needs before Procurement orders; supplier actions (accept, ship) need no manager approval | **Unresolved**: neither the speaker nor the meaning of "لو سبلاير ضغط طلب لازم ياخذ أطلوب من المانجر" can be established from the text. Ask the supervisor; record her answer; change nothing until then. **[DD ASSUMPTION] (2026-12-23):** keep the current supplier workflow as a team design decision — no new approval added, no code change; item stays **[RE][OPEN]** pending the supervisor. **[RE][CLOSED 26 Dec 2026]** the supervisor confirmed the current procedure (§15.3). Note: F-03 does not prove a supplier↔manager separation rule (see §15). |

Distinctions kept: S1–S12 are the supervisor's questions (RE); D3, FIFO by sequence, BatchTimeout are team design
decisions (DD); forecasting method choice is research evidence (SR); quotas, windows and approval levels are
unvalidated domain assumptions (DOMAIN_VALIDATION_INSTRUMENT.md).

## 14. Post-merge execution results and readiness verdict

| Run | Result |
|---|---|
| `main` 436be86: *Wethaq quality checks* (dispatched) | 11/11 jobs success |
| `main` 436be86: *Fabric integration (manual)* (dispatched, Docker test network on a GitHub runner) | success |
| Branch: chaincode / frontend tests / type check / ESLint / build | 179/179 · 84/84 · ok · 0 errors · ok |
| Branch: API suite | 319 passed, 9 skipped (need a live Fabric network) |
| Branch: forecast service (PostgreSQL 16) | 25/25 (13 model, 12 recovery) |
| Branch: browser `forecasting.spec` with fixture | 3/3 (was skipped) |
| Disposable Fabric, merged chaincode: ledger history harness | 82/82 |
| Disposable Fabric, merged chaincode: A–Z | 111 PASS, 0 FAIL |
| Upgrade drill 018 → 020 on a populated copy | counts unchanged, failure/retry, start, sign-in, forecast, restore identical |
| Remaining skipped tests | 9 API Fabric-integration tests (covered by the Fabric runs above, not by these tests) |

**Verdict: Ready for human evaluation.** The implementation is merged, verified at every automated level and on a
real (disposable) Fabric network with the merged chaincode, and the upgrade is rehearsed. Not "ready for final
approval": the team network has not been upgraded (steps 4–8 of TEAM_EXECUTION_RUNBOOK), E-04 and E-06 have no
results, D-01 is unanswered, the NFR-03 configuration decision is open, the report needs the university template
and the pending results, and no stakeholder has accepted anything yet.

## 15. Final documentation & acceptance-gap closure (23 Dec 2026)

A targeted documentation pass on the team's actual machine (desktop bridge). No code change; no live
certificate, ledger, or database was modified. Labels: [PROVEN] [UNMERGED] [ASSUMPTION] [PLANNED] [OPEN].

### 15.1 Live-environment finding — Fabric TLS certificate mismatch
**State on 23 Dec 2026. The network and database described here were replaced on 24 Dec: see the Phase 2 addendum.**

**[CORRECTED 24 Dec 2026] The mismatch is explained and resolved; the text below is kept as first recorded.** The files compared belong to
two generations of the network. `4B:28:15…` is the original Org1 CA (16 Dec), the one the channel trusts. `51:1F:3A…` is the CA of an older
network (27 Nov), whose files were in the project folder that day. `2E:87:FE…` is the peer's TLS **server certificate itself**, not a CA.
The materials that match the ledger are complete in `~/wethaq-fresh`, so nothing was corrupted and the iCloud assumption is not needed.
`fabric-crypto-2026-12-23.tgz` holds the 27 Nov materials and does not match this ledger. See `FABRIC_RECOVERY_PLAN.md` §10.

On the team host, the host CLI cannot complete TLS to the peers: the cert the peer **serves** is signed by a CA
with fingerprint `2E:87:FE…`, the on-disk cert files are all `51:1F:3A…`, and the peer's in-container trusted TLS
root is `4B:28:15…` — three non-matching CAs. **[ASSUMPTION]** the likely cause is iCloud sync of the project
folder mixing generated certificate files across generations (no direct proof of causation). **The data is intact:**
`peer channel list` inside the container shows the channel `wethaq` joined, the orderer elected a Raft leader at
block 67, and the real database is present. Consequence: the live chaincode upgrade could not run. The team network
**still runs the pre-F-03 chaincode [UNMERGED on the live ledger]**. Non-destructive recovery options are in
`FABRIC_RECOVERY_PLAN.md`.

### 15.2 Evidence reconciliation (from original logs, `evidence/upgrade-rehearsal-2026-12-23/run3`)
- **A–Z 113 (old) vs 111 (new):** both 0 FAIL. The −2 is the exact DBC-33 effect: before the upgrade each of the
  two shortfall needs was raised by the *approving manager*, so approving it was refused for that manager
  (SOD_VIOLATION) and a *second* manager approved — two check lines per need (4 total). After the upgrade shortfall
  needs are attributed to the **system**, so the same approving manager approves the system need directly — one line
  per need (2 total). 4→2 = −2. Not a regression. (az-old.log, az-new.log)
- **blockcheck "2,799 record checks":** `blockcheck` replays blocks 0..126 (127 blocks) from the chain; after **each**
  block it reconstructs state and checks every stock/request/shipment record's invariants. 2,799 is the cumulative
  count of those per-record checks across all blocks; 0 violations. Distinct keys = 477 (rebuild.log).
- **The five F-03 "after" cases establish** (f03-after.log): (case 6) a legacy shortfall need raised by a person keeps
  the old rule — its raiser is refused (SOD_VIOLATION, CC-14) and another manager can approve; (case 1) a DBC-33
  system need is approved by the approving manager because it is system-raised, and the need records
  `raisedBy=System, triggeredBy=<human>`; (case 2) Procurement issues the PO (CC-15: the decider does not issue).
  Plus "before" (2): policy set, legacy need left Raised on the old chaincode.
- **Supplier↔manager separation:** F-03 does **not** prove it. None of the five cases has a supplier approving; the
  supplier only receives/executes the PO. F-03 proves separation of duties within the **needs/approval/procurement**
  workflow (raiser ≠ approver; decider ≠ PO issuer). Supplier-vs-approver separation is a property of the role model,
  not an F-03 assertion.
- **Disposable D3 vs the actual team environment** — *same:* 4-org topology (Org1+Org2 endorse, Org3/Org4
  client-only), policy `AND('Org1MSP.peer','Org2MSP.peer')`, Fabric 2.5.12, merged chaincode, migrations 018–020.
  *Different:* the disposable network has fresh crypto and a fresh ledger (not the team's 67-block history), runs in a
  separate (cloud) host, with BatchTimeout set per run; the team environment is a single host with centralized Fabric
  identity custody (gateway holds role identities, `actorId` for SoD), the real 67.6 MB DB and the 67-block ledger,
  and has not been upgraded.
- **Backup/restore scope:** backups taken 2026-12-23 (DB dump, crypto tgz, three ledger-volume tgz). **Verified:** DB
  archive integrity via `pg_restore -l`, and a restore to migration 017 on a **scratch** DB in the rehearsal.
  **Not done on 23 Dec:** verified recovery of the **actual live** environment. **[UPDATED 24 Dec]** the ledger, Raft and database
  backups were restored together from copies in an isolated rehearsal, 18 of 18 checks (Recovery addendum below).
- **Requirement counts + evidence levels (RTM_FINAL):** 64 rows (59 FR + 5 NFR) — 59 Implemented and verified,
  3 Deferred by documented scope, 1 Partially met (NFR-03), 1 Blocked by external dependency. Evidence levels
  U/A/B/F/H; **stakeholder acceptance: none yet.**

### 15.3 S12 (see the row in §13)
Classified **[RE][OPEN]**: neither the speaker (not attributable to the supervisor from the transcript) nor the exact
meaning is established. **[DD ASSUMPTION]** team decision: keep the current supplier workflow, no new approval, no code
change. Pending the supervisor's confirmation.

**[RE][CLOSED] The supervisor's answer, 26 Dec 2026 (relayed by rose in the project thread, not received directly):**

> الإجراء الحالي كافٍ، ولا أرى حاجة لموافقة إضافية من المدير عند قبول المورّد أو الشحن، ما دام ينفّذ أمر شراء معتمدًا دون تعديل الكميات أو الأسعار أو الشروط. وفي حال طلب تعديل أي منها، فتُعاد للمشتريات للموافقة عليها قبل التنفيذ.

No code change follows. How the system behaves (chaincode `supply/phase03.ts`, CC-17 and CC-18):

| Point of the answer | Current behaviour |
|---|---|
| No extra approval at acceptance or shipping | None is asked; the order was approved when Procurement issued it |
| Quantity | The supplier cannot change it: the whole order is accepted or declined, and shipments cannot exceed it (`QtyExceedsOrdered`) |
| Prices | Not recorded in the system |
| A requested change goes back to Procurement | There is no change request in the system. The supplier declines with a reason, the quantity returns to the need, and Procurement issues a new order |
| Terms | Since contract 1.3 (28 December) the supplier cannot change the delivery date. It may offer another one, and only Procurement changes the date. This is the team's technical decision (WA-16); the supervisor's answer does not mention the date |

### 15.4 Domain/synthetic assumptions still open
- **[ASSUMPTION]** forecasting/demo data is synthetic; RAF is proxy data (FR-AI-06).
- **[OPEN]** D-01 domain validation by a specialist (DOMAIN_VALIDATION_INSTRUMENT) — not done.
- **[CLOSED 26 Dec]** NFR-03 configuration: 100 ms measured on a clone of the recovered team network and not adopted (Recovery addendum).

### 15.5 Closure summary
- **Issues found:** live Fabric TLS certificate mismatch (data intact); local copy was 12 PRs behind; 31 iCloud
  duplicate files (3 in `migrations/` that would have broken `migrate`).
- **Documentation corrections completed:** iCloud stated as *suspected* (not proven); disposable-D3 success separated
  from the un-upgraded team network; migrations applied to the live DB (001–017) separated from 018–020 tested only on
  a copy; tested restore separated from unverified live recovery; NFR-03 marked partial; single-host and centralized
  identity-custody limitations recorded; no supervisor approval implied.
- **Evidence verified:** §15.2 above, from original logs.
- **Remaining uncertainties:** S12 [CLOSED 26 Dec, §15.3]; NFR-03 config [CLOSED 26 Dec, 500 ms kept]; empirical cold-start accuracy
  [OPEN]; cause of the certificate mismatch [ASSUMPTION].
- **Tasks that require people:** team — review/merge this docs PR, the live upgrade (with approval + a recovery plan);
  volunteers — E-04; domain specialist — D-01; supervisor — final acceptance.
- **Category separation:** **RE** (supervisor/requirements) = S1–S12, D-01, final acceptance. **SR** (source/reference
  benchmarks) = §7, unchanged. **DD** (design decisions) = keep supplier workflow (§15.3), D3/FIFO/BatchTimeout (§13).
  **IE** (implementation evidence) = §15.2 and RTM levels U/A/B/F; none is team-network deployment or acceptance.

---
## Phase 2 addendum (2026-12-24) — Fabric projector fix (PR #60)
| Item | Finding | Resolution | Evidence |
|---|---|---|---|
| Fabric-mode projector stall | `seed --reset` omitted the GP2 projection tables, so a recreated ledger's blocks met stale `processed_events` rows and were skipped (reads 404). | Reset clears the projection; a ledger-reset guard stops with an error instead of skipping. | `PHASE2_FABRIC_PROJECTOR_CLOSURE.md` §1A |
| Identifier collision with the ledger | **Confirmed defect** (first recorded as a test-data matter; corrected). After restoring an older PostgreSQL backup every new GP1 shipment and supply request was refused for good, GP2 creations until the sequence passed the gap. | GP1 and GP2 skip numbers the ledger holds; `seed --reset` refuses a non-empty Fabric ledger. Regression tests added. | `evidence/phase2-d3-20261224/12*`; `wethaq-api/test/ledger-identifiers.test.ts` |
| NFR tool counted refused writes | The laptop's "36 ms average, met" timed refusals; no write had committed. **Withdrawn.** | `npm run nfr` times committed writes only. | `evidence/phase2-d3-20261224/08*`, `evidence/phase2-laptop-20261224/8-nfr*` |
| Validation on a disposable D3 network at 56aa927 | Integration 9/9, A-to-Z 16/16, S0..S15 111/111, F-02 22/22, F-03 9/9, ledger replay 0 differences, API 331 and chaincode 179 passed. | None needed. Chaincode, endorsement, authorization and separation of duties unchanged. | `evidence/phase2-d3-20261224/` |
| NFR-03 re-measured with valid data | Sequential and reads met; 10 concurrent on one stock key not met (p95 5.2 to 5.3 s), 0 failed operations. | **[OPEN]** still partially met; BatchTimeout decision with the team and supervisor; threshold unchanged. | `evidence/phase2-d3-20261224/09` to `11` |
| Original team network | **Correction.** §15 describes the state on 23 Dec: 67-block ledger and database present on the laptop. On 24 Dec, about 03:47, `./fabric/up.sh --recreate` removed its ledger volumes and `seed --reset` cleared its database. The laptop now runs a new network. | Not a permanent loss: superseded by the Recovery addendum below. | `evidence/phase2-laptop-20261224/9-network-recreation.txt`; `FABRIC_RECOVERY_PLAN.md` §9 and §10 |
| PR #60 | Merged as `5b8ba41` (tree `44cae0c`, equal to its head `cc5edae`, CI 14/14). Code equals the validated `56aa927`. | Closed. | GitHub |

---
## Recovery addendum (2026-12-24 to 25) — original network
| Item | Finding | Status | Evidence |
|---|---|---|---|
| "The original ledger is lost" | **Corrected.** The running copy was deleted; blocks 0–67 and the matching database are complete in the 23 Dec backups. | [PROVEN — IE] isolated rehearsal on copies, 18 of 18 | `evidence/original-network-recovery-20261224/00-isolated-rehearsal.txt` |
| Certificate mismatch (§15.1) | **Corrected.** Two network generations were compared with each other. The matching materials are in `~/wethaq-fresh`. | [PROVEN — IE] the restored peers and orderer start with them | same; `FABRIC_RECOVERY_PLAN.md` §10.1 |
| Coverage of the backup | The recovered state is that of 23 Dec, 05:26 Riyadh time (height 68, projector at block 67). Transactions after it and before the deletion on 24 Dec, about 03:47, are not in it. Nothing indicates that there were any, but the files alone cannot rule it out. | [OPEN] limitation, cannot be closed from the files | `FABRIC_RECOVERY_PLAN.md` §10.2 |
| Persistent recovery | Restored on the team host beside its current network: height 68 and the same last-block hash on both peers, blocks 0–67 byte for byte, Raft leader, five CAs with their original keys, projector at 67, 139 `ledger_state` rows, 48 shipments equal on both peers. | [PROVEN — IE] | files 01 to 04 |
| Upgrade to `b7d1fb6` | Migrations 018–020, chaincode 1.2 at sequence 2, endorsement policy unchanged. 1,412 original rows: 0 missing, 11 changed as intended. Closes "team network not upgraded" (§13, §14, §15.1) for the recovered network. | [PROVEN — IE] | 05 |
| Complete application | 14 services; dashboard, sign-in and portals 21 of 21. | [PROVEN — IE] over HTTP | 06 |
| Acceptance on the recovered network | A–Z 16 of 16, F-02 on the original requests 6 of 6, F-03 8 of 8, read after write 10 of 10, forecast 5 of 5; after a full restart height 102, history unchanged. Its 31 blocks of labelled test records are permanent. | [PROVEN — IE]; not stakeholder acceptance | 09, 10 |
| Load and full scenario, on a temporary clone (removed) | F-03 9 of 9, F-02 22 of 22, S0..S15 111 of 111, read after write 100 of 100, original workflow 31 of 31; 1,457 blocks replayed with 0 differences and 0 violations. | [PROVEN — IE] for a clone of the recovered network | 08, 08a to 08i |
| NFR-03 on that clone | Sequential p95 593–641 ms and reads 8–16 ms: met. Ten concurrent: SubmitRequest 380 ms met; the four writes on one stock key 5,437–5,648 ms, **not met**; 0 failed operations. BatchTimeout 500 ms, target unchanged; on battery, beside the current network's containers. | **[OPEN]** partially met; 100 ms tried and not adopted (below) | 08f to 08h |
| Interruptions of the run | Docker stopped once and the laptop shut down once (cause not established). The run resumed; the interrupted evaluation was repeated from its start. Nine containers of the current network were started again as they were. | recorded | 02b (two files) |

**Decisions proposed by the team on 25 Dec 2026 (rose).** **S12:** keep the current approvals. Management approves the need, Procurement approves
the purchase and issues the order, and the supplier only executes it without changing quantities or terms; a second approval would repeat the
first. [CLOSED 26 Dec] the supervisor confirmed it (§15.3). **NFR-03:** try BatchTimeout 100 ms on the recovered network's clone, in
repeated runs, with the 2,000 ms target, the endorsement policy and the double-allocation checks unchanged; adopt it only if the target is met
consistently, otherwise NFR-03 stays partially met.

**Result of the 100 ms trial (26 Dec 2026, team host, three runs on a temporary clone).** Contended p95 fell from 5.4–5.6 s to 1,787–2,461 ms and
sequential p95 to 185–342 ms, but only 29 of 36 write groups met 2,000 ms and no run met it in every group. Eight of the concurrent operations
failed (run 2: two, run 3: six); at 500 ms none had. No double allocation, 4,582 blocks replayed with 0 differences and 0 violations, acceptance
scenario 111 of 111, endorsement policy unchanged. [PROVEN — IE] The condition is not met: **BatchTimeout stays 500 ms and NFR-03 stays partially
met.** The failed operations stopped before ordering, so nothing of them was recorded (rule `INTERNAL`, from the code path). [ASSUMPTION] the two
peers endorsed at different block heights, which short blocks make more likely; the clone's log was removed with it, so this is not
established. The script's line "runs with a failed operation: got '10'" counts matching lines; the number of operations is 8. The disposable-network
results in §12 and in the rehearsal (all under 2 s) did not carry over to the team host. Evidence: files `11-*` and `02b-*-1226-0431`.

Evidence files are in `evidence/original-network-recovery-20261224/`. Keys, certificates, dumps and ledger archives stay on the team host.

---

## Audit addendum (2026-12-26 to 27) — adversarial audit of `c7a160e` and its fixes

An adversarial audit of `main` at `c7a160e` recorded 66 findings (WA-01 to WA-66): none critical, 14 high, 32 medium, 18 low and 2 observations.
rose decided on 27 Dec 2026 to correct the texts and make five small code fixes, with **no chaincode upgrade**. Requirement, acceptance and
performance targets are unchanged.

**Fixed in code (branch `claude/audit-fixes-2026-12-27`)**

| Finding | Before | Now | Evidence |
|---|---|---|---|
| WA-19 | One valid ledger transaction by an account that PostgreSQL does not have (for example after restoring an older backup) stopped the projection for good, while readiness said "ok". | The projector adds an inactive "Unknown account" placeholder and continues (migration 021). Readiness also reports whether the database follows the ledger and answers 503 when it does not. An unknown part or location still stops it, and readiness says so. **The project's own backup of 23 December meets this case** (stops at block 106 of 344), so WA-19 is fixed for accounts and reason codes only. | `projector-unknown-account.test.ts`; `evidence/audit-fixes-20261227/01` (Fabric); `evidence/audit-closure-20261227/09` |
| WA-20 | Verify and the replay comparison did not see edits of persons, dates or priority in PostgreSQL, nor invented rows. | Both compare every column that comes from the ledger. The replay comparison also finds invented and deleted rows. | `projection-tampering.test.ts`; `evidence/audit-fixes-20261227/01` (Fabric, four columns) |
| WA-33 | A new part's history was filled with zeros back to the oldest part's first demand, which lowered its forecast. | Model 1.3: each part starts at its own first demand and SBA starts from the part's own mean interval. | `test_model.py`; `evidence/audit-fixes-20261227/02` |
| WA-41 | The stored walk-forward result had an old model label. | Produced again with 1.3; CI fails when the result and `model.py` do not belong together. | `check_manifest.py` |
| WA-47 | After a lost reply the form said "Nothing new was sent" although the request was on the ledger. | The form asks for the operation by its idempotency key, then shows its result, says that nothing was recorded, or says that the outcome is not known. | `gp2-operation.test.ts`, `gp2-routes.test.ts`, `e2e-gp2/lost-reply.spec.ts` |
| WA-48 | A wrong password showed "Your session has ended". | It says that the email or password is wrong. | `e2e-gp2/lost-reply.spec.ts` |

**Corrected in the texts.** The report, defense pack, one-pager, supervisor memo, RTM and five figures. The main ones: an invented `actorId`
is accepted by the chaincode, because the gateway holds the role identities (WA-06); Table 7.6 had wrong smoothing constants (WA-29); the
99.9% fill rate comes from the ordering rule, and a fixed threshold without any forecast reaches 99.87% (WA-30); the simulation loses unmet
demand while the system keeps it waiting (WA-31); what one administrator of all organizations could do (WA-25).

**Known and not changed in code [OPEN]**

| Finding | Limit | Why it stays |
|---|---|---|
| WA-01 | The person who approved a request can dispatch it after an administrator changes their role. FR-SC-02 and NFR-01 are "Contradicted in part". | Needs a chaincode upgrade. A one-line rule was tried in a throwaway copy only. |
| WA-10 | A dispatcher who later becomes a manager can settle a shortage on their own shipment. | Same. |
| WA-02, WA-03 | Role changes, or one administrator who creates two accounts, can bring separated duties to one person. The permission log records it; nothing prevents it. | Needs a design decision (a second confirmation for privileged accounts). |
| WA-08 | Procurement and Warehouse see more than the visibility matrix allows. | Filter the routes, or change the matrix with a recorded decision. |
| WA-34 | Warm-up and cold start were not evaluated: every RAF series is already established at the first origin. | Needs its own evaluation. |
| WA-35 | Demand is the approved quantity, so past refusals lower the forecast; a manual run counts the unfinished month. | Documented limit. |
| WA-62 | A serial mismatch creates a discrepancy but no alert (FR-DL-07 is partially met). | Documented limit. |
| WA-16 | At the time of this addendum a supplier could change the delivery date when accepting an order. | **[CLOSED]** on 28 December with contract 1.3 (PR #68) and the upgrade of the recovered network: see `WA16_DELIVERY_DATE_CHANGE.md`. The team's technical decision, not an academic approval. |
| WA-61 | No evidence from people yet. | E-04, E-06, D-01 and final acceptance. |

The findings not named here are texts, documented limits or future work.

**Requirement counts now (RTM_FINAL).** 64 rows: 52 Implemented and verified, 3 Implemented with incomplete verification (FR-AI-09, FR-SC-03,
FR-BC-02), 3 Contradicted in part (FR-SC-02, FR-SC-04, NFR-01), 2 Partially met (FR-DL-07, NFR-03), 3 Deferred, 1 Blocked (NFR-04). They replace
the counts in §15.2. NFR-03 stays partially met with its 2,000 ms target.

**Not covered.** The recovered team network was not touched: it runs `b7d1fb6`, and an update would add migration 021 only, with a backup first
and rose's approval. The code should not change between the first and the last E-04 session.

Evidence: `evidence/audit-fixes-20261227/`.

**After this addendum.** `AUDIT_CLOSURE_2026-12-27.md` gives the state of every finding and replaces the lists and counts above where they differ.
The total is now 69: the 66 of the audit and three found while closing it. WA-67: forecast model 1.3 is too high for parts with a short history.
WA-68: some content that has a value or hash on the ledger is not compared by any program (movement history and readable numbers of serials, texts
of needs and discrepancies; a forecast run only against the hash stored beside it). WA-69: after a stop the projector could wait for a lock that its
own idle connection held, and not continue by itself; fixed in PR #66 with a connection kept for the lock, which also ends WA-23.
The recovered team network was updated to `207eb47` on 27 December and to `b53bf87` with contract 1.3 on 28 December, each time with a backup first
and with rose's approval.

Corrections to this addendum:

- WA-20: "every column that comes from the ledger" means the twelve tables that mirror ledger objects (189 of 189 edited columns found). WA-68 is the rest.
- Requirement counts: 49 Implemented and verified, 4 with incomplete verification, 3 Contradicted in part, 4 Partially met, 3 Deferred, 1 Blocked.
  The audit had wrongly confirmed FR-BC-04 and FR-AI-05, and NFR-02 was marked as fixed; WA-68 lowers all three.
- Figure 7 was still wrong after PR #65 (WA-65), and so was one sentence about NFR-03 in the report (WA-42).
- 30 December 2026: NFR-05 is lowered from Implemented and verified to Partially met, because the settings of the gradient boosting comparison were
  chosen on months that fall in the evaluation windows. Counts since then: 48 Implemented and verified, 4 with incomplete verification, 3 Contradicted
  in part, 5 Partially met, 3 Deferred, 1 Blocked. The model of the service and the count of findings (69) do not change.
