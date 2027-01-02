# Wethaq GP2: index of documents, scripts and evidence

**Evaluation version [OPEN] (21 Dec 2026):** the historical freeze was `5e2a49d` (PR #33).
Main has changed since then; the received archive at `bcd3abe4999cdcbf9cd47859462dd487b01f3a0a` includes
F-03 and F-02. Do not use the old freeze for new sessions or treat its evidence as results on new code.
After PR 4 is merged and its checks and the Fabric validation pass, record the exact main SHA and
tree as a new freeze; do not change code during E-04/E-06. See [PR 4 final validation](handover/PR4_FINAL_VALIDATION.md).

**Current version (24 Dec 2026):** `main` `5b8ba41`, tree `44cae0c`; its code equals `56aa927`, validated on a disposable Fabric network
(PR #60). Use this code for E-04 and E-06 and do not change it during them. `main` is now `b7d1fb6` (PR #61, documents only). The original
team network was deleted from the laptop on 24 Dec, then recovered from its 23 Dec backup and upgraded on 25 Dec:
[recovery plan](handover/FABRIC_RECOVERY_PLAN.md) §10, [kit](../../fabric/recovered/README.md), [evidence](evidence/original-network-recovery-20261224/).

Status (16 Dec 2026): GF open. G1 open on the five-steps condition until E-04 results. NFR-03 not fully met (known
limit). D-01 an open research question. No claim of full WCAG 2.2 AA conformance. Results below are "run, awaiting
the team's review" until the team has checked the logs.

## 1. Start here (team handover)

| File | Use |
|---|---|
| `docs/knowledge-base/README.md` | knowledge base (Arabic, 29 Dec 2026): history, business rules, architecture, decisions, code, data, forecasting, tests, limits, setup, traceability and AI use, each with its source and status; checked by `docs/knowledge-base/tools/kb.py check` |
| `docs/DATASETS.md` | dataset sources and licenses (29 Dec 2026): RAF, the synthetic panel and the demo data, what is stored here, what is still open |
| `docs/gp2/handover/FINAL_AUDIT_REGISTER.md` | final independent audit (PR #53): baseline, defects fixed, NFR-03 root cause, supervisor mapping, external actions, readiness verdict |
| `docs/gp2/handover/AUDIT_CLOSURE_2026-12-27.md` (+ `.csv`) | state of every audit finding (WA-01..67) with its evidence, four separate verdicts, and answers to the four hardest questions; evidence in `docs/gp2/evidence/audit-closure-20261227/` |
| `docs/gp2/handover/WA16_DELIVERY_DATE_CHANGE.md` | in force since 28 December (contract 1.3), the team's technical decision: the supplier offers a delivery date and Procurement decides (FR-PR-05); contract upgrade, way back and test results; evidence in `docs/gp2/evidence/wa16-delivery-date-20261227/` |
| `docs/gp2/handover/PHASE2_FABRIC_PROJECTOR_CLOSURE.md` | Phase 2 closure (PR #60): defects, fixes, Fabric results, NFR-03 re-run, limitations; evidence in `docs/gp2/evidence/phase2-d3-20261224/` and `phase2-laptop-20261224/` |
| `docs/gp2/handover/RTM_FINAL.md` (+ `.csv`) | authoritative RTM: all 64 requirements with baseline acceptance criteria, implementation, automated evidence and status |
| `docs/gp2/handover/DEFENSE_PACK.md` | demo script (reactive, proactive, integrity), examiner questions with English answers and Arabic explanations |
| `docs/gp2/handover/REPORT_GP2_RECONCILIATION.md` | verified content and figures per report chapter, and corrections of older claims |
| `docs/gp2/handover/RUNBOOK.md` | install on a new machine, `.env`, data, daily start, checks, restore, PORTAL=all limits, section 10: the team's stable version |
| `docs/gp2/handover/E04_SESSION_KIT.md` | current rules of the expert sessions: version, data 03..10, tasks, scoring. The printed papers are not in the repository |
| `docs/gp2/handover/E06_ACCESSIBILITY_CHECKLIST.md` | manual keyboard and screen-reader check of every Must screen, data 51..54 |
| `docs/gp2/handover/CLOSURE_READINESS_REPORT.md` | FR/NFR status, gates G0..G5, every evidence log and what remains |
| `docs/gp2/handover/RULES_AND_SETTINGS.md` | where the repeat warning is calculated and enforced; which settings the system reads and which are editable (PR 3) |
| `docs/gp2/handover/F03_LEGACY_NEEDS.sql` | read-only query for open shortfall needs raised before the DBC-33 chaincode upgrade (F-03); their completion path is in RULES_AND_SETTINGS |
| `docs/gp2/handover/F03_UPGRADE_PROCEDURE.md` | coordinated maintenance procedure for the F-03 upgrade on the team network: stop writes and background work, synchronized backups, migration, chaincode, verification, resume, rollback (not executed) |
| `docs/gp2/handover/F02_FABRIC_HISTORY.md` | F-02 ledger history: CC-R4 GetHistory, CC-R5 QueryRecords, the history route and panel, access, ordering, paging, evidence and the team-network commands |

The handover files are markdown copies (16 Dec) of the living Claude Docs; if the two differ, the repository copy is
what the frozen version was checked against.

## 2. Design (frozen versions, governing order: FDP V1 first)

| File | Content |
|---|---|
| `docs/gp2/design/Proposed_Requirements_Baseline_V1.3.md` | 59 FR, 16 BR, 5 NFR, 9 roles, 4 portals |
| `docs/gp2/design/System_Architecture_V1.3.md` | architecture, figures in `docs/gp2/design/figures/` |
| `docs/gp2/design/Database_Design_V1.2.md` | PostgreSQL design, ERD `figures/erd.png` |
| `docs/gp2/design/Chaincode_Design_V1.2.md` | 25 write and 5 read functions, keys, SoD |
| `docs/gp2/design/API_Design_V1.1.md` | API design (generated contract: `wethaq-api/openapi.json`) |
| `docs/gp2/design/UI_UX_Design_V1.md` | 41 screens, states, accessibility rules |
| `docs/gp2/design/Cross_Document_Correction_Register_V1.md` | CR-01..25 |
| `docs/gp2/design/Final_Design_Consistency_Patch_V1.md` | FDP-01..13, governs on conflict |
| `docs/gp2/design/Implementation_Plan_V1.md` | phases 00..05, gates, A-Z |
| `docs/gp2/design/DESIGN_BASELINE_Phase00_Corrections.md` | corrections found while verifying the repository |
| `docs/gp2/DESIGN_BASELINE.md`, `docs/gp2/REQUEST_LOOP.md` | earlier repository notes |
| `docs/gp2/GF_EVALUATION.md` | GF evaluation plan and results E-01..E-08 |

## 3. Scripts

| Path | What it does | Usage |
|---|---|---|
| `evaluation/gf/e04-prep.mjs` | prepares one participant's independent data (E-04: 03..10, E-06: 51..54) | first lines of the file |
| `evaluation/gf/e04-data-independence.mjs` | checks that participants' data do not interfere | first lines |
| `evaluation/gf/gf-az.mjs` | A-Z run on Fabric (CT-X1) | first lines |
| `evaluation/gf/gf-nfr03.mjs`, `gf-nfr03-conc2.mjs`, `gf-nfr03-receive-supply.mjs` | NFR-03 sequential and concurrent | first lines |
| `evaluation/gf/gf-sec-api.mjs`, `gf-sec-cc.mts` | API role matrix and chaincode authorization (NFR-01) | first lines; `gf-sec-cc.mts` must be copied into `wethaq-api` and needs `SEC_REQUEST` |
| `evaluation/gf/gf-drill.mjs` | restore drill and tamper detection | first lines |
| `evaluation/gf/gf-demo.sql`, `evaluation/demo/gp2-demo-reference.sql` | demo accounts, suppliers, carriers | Runbook section 4 |
| `evaluation/closure/admin-concurrency.mjs` | FR-SC-03/FR-AU-01 concurrency and escalation (scratch database only) | first lines |
| `evaluation/closure/rollback-concurrency.mjs` | Isolation rollback under concurrent admin changes on real PostgreSQL (scratch database only) | first lines |
| `wethaq-api/src/cli/blockcheck.ts`, `rebuild.ts`, `contentcheck.ts` | ledger and database consistency | `npx tsx src/cli/blockcheck.ts` in `wethaq-api` |
| `analysis/` | forecasting evaluation (E-07), leakage check | `analysis/requirements.txt` |
| `e2e-gp2/*.spec.ts` | Playwright GP2 specs incl. `gf-a11y.spec.ts` (axe, 320 px, P-05) | `playwright.gp2.config.ts`, `PW_CHANNEL=chrome`, `GP2_PASSWORD` |
| `e2e/`, `e2e-live/`, `e2e-fabric/` | GP1 Playwright suites | `playwright*.config.ts` |
| `evaluation/phases/` | scripts of Phases 00A..05 | `evaluation/phases/README.md` |

## 4. Evidence logs

| Folder | What | Map |
|---|---|---|
| `docs/gp2/evidence/closure-2026-12-16/` | closure round cl-01..cl-26 (FR-SC-03, FR-AU-01, AU-03, P-05, security with DEMO_ROLE_SWITCH=false, ReceiveSupply concurrent) | its `README.md` |
| `docs/gp2/evidence/gp2-fabric-ci-20270101/` | GP2 guide 8/8 and full A–Z 112/112, independent real Fabric runners; offline repair on restored copy | its `README.md`, exact GitHub run and artifact links |
| `docs/gp2/handover/TECHNICAL_RELEASE_2027-01-02.md` | findings of 2 Jan 2027, task register, clean installation, upgrade of the team's computer (evidence in `docs/gp2/evidence/mac-upgrade-c2859b8-20270102/`) | – |
| `docs/gp2/evidence/technical-matrix-20270102/` | 64 requirements and 69 findings with source, tests, commit, run, outcome and limit | its `README.md` |
| `docs/gp2/evidence/content-check-20270102/` | what is compared with the ledger and what is not (WA-68) | its `README.md` |
| `docs/gp2/evidence/authorization-20270102/CROSSWALK.md` | matrices 5.1 and 5.2 row by row, with the tests behind each | the tests it names |
| `docs/gp2/FORECAST_REEVALUATION_PROTOCOL.md` | draft protocol for the forecast, not run, waits for the team | – |
| `docs/gp2/evidence/review-round-20270102/` | logs of the validation of `c2859b8` after the independent review, with checksums and the restart measurement | its `README.md` |
| `docs/gp2/evidence/final-validation-20270102/` | logs of the final runs on `fe065d2` and of the two failed runs before them, with checksums | its `README.md` |
| `docs/gp2/evidence/forecasting-pack-20270102/` | data, splits, models, results by kind of demand, operational outcomes | its `README.md` |
| `docs/gp2/evidence/authorization-20270102/`, `nfr03-20270102/`, `closed-loop-20270102/` | role-change conflicts and visibility; concurrent writes; exceptions of the supply loop | their `README.md` |
| `docs/gp2/evidence/gf-2026-12-15/` | GF evaluation gf-01..gf-17 | its `README.md` |
| `docs/gp2/evidence/phases/p00a/` .. `p05/` | phase runs: Fabric spike, crash tests, E2E-P1..P5, blockcheck, rebuild, Playwright | file names carry the step id |
| `docs/gp482/evidence/` | GP1 evidence (tag `gp1-final-evidence` -> dd02e73) | unchanged |

## 5. Not in the repository, on purpose

- `.env`, Fabric keys (`fabric/identities`, `fabric-samples`), Fabric and database backups: they hold keys or
  sandbox data. The team creates its own on a fresh install (Runbook sections 2, 3 and 8).
- The demo password: set it in your `.env`; never write it in logs or slides.
- Claude's sandbox snapshot for E-04 (`p00b-e04-frozen-527f56f.dump`): not used by the team.
