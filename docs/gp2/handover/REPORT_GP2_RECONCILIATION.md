# WETHAQ GP2 report — reconciled content per chapter

Use this to complete the GP2 report in the university template. Structure follows the KSU release documents used as
benchmarks (TrustDose, Farm-to-Fork); content follows the verified implementation (RTM_FINAL.md,
FINAL_AUDIT_REGISTER.md). Figures are in `docs/gp2/design/figures/`. Every number below names its source; do not use
numbers that are not here or in the evidence folders. Sections marked **[PENDING]** depend on human or team-network
validation and must say so in the report until the evidence exists.

## 1. Introduction
- 1.1 Problem: requests by phone/paper, no eligibility or quota check, no end-to-end status for the unit, records
  editable by whoever controls the database (supervisor S1–S3, S8).
- 1.2 Solution: one traceable request-to-receipt loop on Hyperledger Fabric with a forecasting service for proactive
  replenishment; decisions stay with people.
- 1.3 Objectives (measurable): implement the loop across four portals; enforce rules on the ledger (FR-BC-02);
  evaluate write/read latency (NFR-03); evaluate forecasting walk-forward (FR-AI-06); evaluate tamper detection
  against a centralized baseline (E-08).
- 1.4 Scope and exclusions: no payment, contracts, IoT, classified or current operational military data, or production deployment; three Could
  requirements deferred (FR-IN-08, FR-DL-11, FR-AU-02).
- Contribution: honest statement (traceable multi-party workflow with ledger-enforced rules and a decision-support
  forecast), not "first" or "revolutionary".

## 2. Background
Fabric concepts actually used: MSPs and organisations, endorsement policy (D3: `AND('Org1MSP.peer','Org2MSP.peer')`),
ordering, MVCC validation, chaincode, history DB. Intermittent demand forecasting: SES, Croston, SBA, TSB, RMSSE/MASE.
Avoid generic Bitcoin/Ethereum history padding beyond what the reader needs.

## 3. Related work
Reuse the competitive-analysis table format of the benchmarks, but compare on: permissioned multi-organisation
endorsement, request-level eligibility/quotas, procurement integration, forecasting, verified receipt, evaluation
rigour. Cite only verified sources (check each DOI/URL). Do not copy the benchmarks' wording or claims.

## 4. System design and development
- 4.1 Methodology: phases P0–P5, CI gates, evidence per phase (docs/gp2/evidence/phases).
- 4.2 Requirements: baseline V1.3 — 59 FR, 5 NFR, MoSCoW; supervisor mapping (register §6); domain assumptions marked
  as unvalidated (D-01).
- 4.3 Architecture: figures 01-context, 02-logical, 03-physical, 04-identity. State the trust boundary: one API holds the
  role identities and supplies `actorId` (CR-22); peers on one host in the prototype.
- 4.4 Data design: erd.png; projection vs ledger (07-consistency); off-chain content with on-chain hash (FR-BC-04).
- 4.5 State machines: 05-request-sm, 06-po-shipment-sm.
- 4.6 Forecasting design: 08-ai; regimes (established, warm-up, cold start by group, documented manual estimate —
  new in PR #53), "no forecast" never zero, heuristic range (1.645 × spread; coverage not validated), crash recovery by
  advisory-lock ownership (PR #53).
- 4.7 Security: roles per portal, SoD on ledger and API, scope (404 for other units/suppliers), session version
  invalidation, bcrypt with 72-byte limit on new passwords (PR #53).
- 4.8 Interface design: screenshots from the final release (take them after PR #53 merges; the forecast page changed).

## 5. Evaluation
Use a table "measure / method / target / result / verdict" like the benchmarks, but with real n and percentiles.

| Item | Result | Source |
|---|---|---|
| Functional A–Z on Fabric | 113 PASS / 0 FAIL (historical, re-run on the release) | GF E-05, cl-07 |
| Unauthorized chaincode calls | 204/204 refused | cl-08, cl-25 |
| Unauthorized API calls | 581/581 refused (403) | cl-17, cl-24 |
| Tampering detection | 7/7 detected, no silent correction; 0 violations over 2,349 blocks | cl-12, cl-13 |
| NFR-03 sequential writes (n ≥ 100/type) | p95 581–688 ms ≤ 2,000 ms: **met** | GF E-01, closure |
| NFR-03 10 concurrent on one key | p95 5.16–5.28 s: **not met**; root cause register §4 | cl-19, GF |
| NFR-03 re-run, 24 Dec 2026 (disposable D3, 100 committed each) | sequential p95 578–597 ms: **met**; 10 concurrent on one key p95 5.19–5.26 s: **not met**; reads p95 ≤ 14 ms: met | evidence/phase2-d3-20261224, 09–11 |
| Recovery: identifiers after restoring an older PostgreSQL backup | defect found and fixed: 2 of 16 creations succeeded before, 16 of 16 after | evidence/phase2-d3-20261224, 12 |
| Reads p95 | ≤ 41 ms ≤ 500 ms: met | GF E-08 table |
| Fabric vs centralized (E-08) | centralized faster (writes p95 61–71 ms); consistent history rewrite by the DB admin detected only with Fabric | GF §4 |
| Forecast walk-forward (RAF, 5,000 series, origins 60/66/72/78, h = 6) | model 1.2: service RMSSE 0.620 vs naive 0.626; MAE 2.754 vs 2.250; zero forecast RMSSE 0.504. Model 1.3 (27 Dec 2026): service RMSSE 0.601, MAE 2.527, MASE 1.118 | analysis/results, AI evidence |
| Reproducibility | same inputs → same SHA-256; leakage check 4/4 | cl-04, cl-05 |
| Ledger history on Fabric (F-02) | 82/82 checks on a disposable Fabric 2.5.12 D3 network | PR #52 evidence |
| Forecast crash recovery | reproduced on main, fixed; 7 PostgreSQL tests in CI | PR #53 |
| Automated accessibility (axe, light/dark) | passed on the pages tested | PR #52, cl-11/20/22 |
| Usability E-04 (NFR-04) | **[PENDING]** volunteers | E04_SESSION_KIT.md |
| Manual keyboard/screen reader E-06 | **[PENDING]** | E06_ACCESSIBILITY_CHECKLIST.md |
| Domain validation D-01 | **[PENDING]** | — |

Discussion points: why error metrics favour a zero forecast on intermittent demand while service level needs stock;
why concurrency on one key costs blocks; what E-08 shows and does not show.

## 6. Conclusion, limitations, future work
Limitations: DEFENSE_PACK §5. Future work: separate hosts and key custody per organisation, per-employee signing,
shorter batch timeout or demand-aware batching, evaluation on real Wethaq demand and cold-start accuracy, deferred
Could requirements, advanced audit reports (FR-AU-02).

## Corrections to older text (GP1 and earlier GP2 drafts)
| Old claim | Replace with |
|---|---|
| "90% prediction interval" / "90% range" | "estimated range (heuristic, coverage not validated)" |
| "Every rule is checked again on the ledger" | authorization at submit and quota at approval are re-checked by the chaincode; reason text length and the repeat-warning computation are API rules |
| "Decentralized" / "tamper-proof" without qualification | "tamper-evident under the stated threat model, with two endorsing organisations; single-host prototype" |
| "Four independent endorsers" | two endorsing organisations (Org1, Org2); Org3/Org4 are client organisations |
| "FIFO by approval timestamp" | FIFO by committed approval sequence (FDP-12) |
| "The model outperforms baselines" | the comparison is reported as measured; no universal superiority |
| Cold start "always has a forecast" | group estimate, else documented manual estimate, else "no forecast" (never zero) |
