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

## 3. Open items (to be completed or handed over)

See the end of this file for the current state; it is updated as work proceeds.

- [OPEN — IE] NFR-03 concurrent write p95 (5.2 s against 2 s, cl-19): root-cause analysis on a disposable network.
- [OPEN — RE] Consolidated RTM with acceptance criteria and current evidence.
- [OPEN — RE/SR] Domain validation (D-01), human sessions (E-04, E-06), supervisor review: external.
- [OPEN — IE] Team Fabric upgrade (F-03 procedure) and exact-head checks on the team network: external, needs approval.
