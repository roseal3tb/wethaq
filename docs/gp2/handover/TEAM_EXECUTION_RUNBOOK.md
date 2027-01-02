# WETHAQ GP2 — Team execution runbook (remaining external work, in order)

This is the single procedure for everything that needs the team's infrastructure, people or approval. Do the steps in
order; each step says who, prerequisites, commands, expected result, acceptance, failure handling and the evidence to
keep. Evidence goes to `docs/gp2/evidence/team-<date>/` (never passwords, tokens, keys or the database URL).
Throughout: `cd wethaq-api` for API commands; `$DB` is the team database URL kept in your shell, never typed into a file.

| # | Step | Owner |
|---|---|---|
| 1 | Verify repository and deployment state | Rose |
| 2 | Review and merge the remediation PR | Rose (approval) |
| 3 | Back up the team database | DB owner |
| 4 | Apply migrations 019 and 020 | DB owner |
| 5 | Stop and restart forecast workers | DB owner |
| 6 | Upgrade the team Fabric chaincode | Fabric admin, with approval |
| 7 | Verify F-02 and F-03 on the team network | Fabric admin |
| 8 | A–Z integration on the team network | Team |
| 9 | NFR-03 validation and decision | Team + supervisor |
| 10 | Volunteer usability sessions (E-04, NFR-04) | Sara + volunteers |
| 11 | Manual keyboard and screen-reader checks (E-06) | Team |
| 12 | Domain-specialist validation (D-01) | Team + specialist |
| 13 | Evidence collection and secret scan | Team |
| 14 | Complete the report with the real results | Team |
| 15 | Final team and supervisor acceptance | Supervisor |

**Status on 24 Dec 2026.** Steps 1 and 2 are done (`main` is `5b8ba41`). Steps 3 to 9 were written for the original team network, which
was deleted from the laptop that day. **They are done, in another way:** on 25 Dec `fabric/recovered/recover.sh` restored the original from copies of
its backups and upgraded it beside the laptop's current network (`FABRIC_RECOVERY_PLAN.md` §10). Copy `~/wethaq-backups-2026-12-23/` and
`~/wethaq-fresh/` (the matching keys) to a second place. Do not run steps 3 to 9 on the laptop's current network as if it were the original. Steps 10 to 15 do not
depend on this.

---

## 0. Rehearsed in isolation (23 Dec 2026)

Steps 3–8 were rehearsed end to end on a disposable Fabric 2.5.12 network (D3, BatchTimeout 500 ms like the team
network) and a scratch database, starting from the release the team network runs (pre-F-03, `bf0e72d`) with real
traffic on it, and upgrading to `main` `963d166`:

| Step | Result |
|---|---|
| Old release with traffic | A–Z (old script) 113/0; one legacy shortfall need left Raised |
| Backup, open operations | 0 open operations; `F03_LEGACY_NEEDS.sql` lists 1 need; dump taken |
| Migrations 018–020 | applied; second run "up to date" |
| Chaincode upgrade | sequence 1 → 2 (version 2.0), Org1 and Org2 approvals, D3 policy unchanged |
| Forecast worker (new) | run succeeded on the migrated database |
| F-03 behaviour (cases 1, 2, 6) | legacy need: raiser refused (SOD_VIOLATION), other manager approves; new system need approved by its manager (DBC-33, raisedBy System); Procurement issues the order — 5/5 |
| F-02 ledger history probe | 22/22 |
| A–Z (new script) on the upgraded ledger | 111/0 |
| blockcheck / rebuild over old and new blocks | 0 violations (127 blocks) / 0 differences |
| Rollback | backup restored to a new database at migration 017 |

Evidence: `docs/gp2/evidence/upgrade-rehearsal-2026-12-23/` (two failed attempts kept: the sandbox database was
stopped; a non-existent part id). Script: `upgrade_rehearsal.sh`; checks: `evaluation/upgrade/f03-upgrade-checks.mjs`.
F-03 cases 3–5 (Procurement who decided a need, mixed orders, manual-need raiser) are covered by chaincode tests only.
This rehearsal does not replace the team execution; it shows the order of steps works with existing data.

## 1. Verify repository and deployment state
- Commands: `git fetch origin && git switch main && git pull --ff-only && git rev-parse HEAD HEAD^{tree} && git log --oneline -5`
- Expected: HEAD is the merge of the remediation PR (or `436be86` if not merged yet). Workflows run on pull requests,
  not on pushes to main: to check main itself, run *Wethaq quality checks* and *Fabric integration (manual)* with
  "Run workflow" on main and wait for success. The Vercel status is the static preview only, not the API or Fabric.
- Acceptance: all 14 checks green on the commit you will deploy. Failure: do not deploy; open the failing job's log.
- Evidence: commit, tree, workflow run URLs.

## 2. Review and merge the remediation PR
- Prerequisite: its CI 14/14 on the exact head. Read its description and FINAL_AUDIT_REGISTER §10.
- Action: merge only by your explicit decision. Record merge SHA and tree; confirm the tree equals the PR head's tree.

## 3. Back up the team database
- Prerequisite: maintenance window agreed; API stopped or read-only; forecast workers stopped (step 5 first half).
- Commands (inside the PostgreSQL 16 container or with a 16 client):
  `pg_dump --format=custom --no-owner "$DB" > wethaq-before-019-020-$(date +%F).dump`
  `pg_restore --list wethaq-before-019-020-*.dump | head` (readable) and restore once into a scratch database:
  `createdb wethaq_restore_check && pg_restore --no-owner --exit-on-error -d <scratch url> <dump>`
- Acceptance: the scratch restore has the same row counts as the source (use the query in step 4).
- Failure: stop; do not migrate without a verified backup. Evidence: dump size, checksum (`sha256sum`), count comparison.

## 4. Apply migrations 019, 020 and 021
- Prerequisite: step 3 done; workers stopped; `SELECT run_id FROM forecast_runs WHERE state IN ('queued','running')`
  returns nothing (if a run is `running`, see step 5 operator rule first).
- Command: `npm run migrate` → expect `Applied: 019_forecast_run_owner.sql, 020_manual_estimates.sql,
  021_projection_integrity.sql` (only 021 on a database that already has 020); run again → `Database is up to date`.
- 021 (27 Dec 2026) adds no table and changes no row: two functions for the projector and wider checks on
  `reason_codes` and `integrity_findings`. Run `npx tsx src/cli/rebuild.ts` afterwards → expect 0 differences and
  0 typed-table differences.
- Checks: row counts unchanged for every existing table; new table `forecast_manual_estimates`; column
  `forecast_runs.claimed_by`; `has_table_privilege('wq_forecast','forecast_manual_estimates','SELECT')` = true and
  `'INSERT'` = false; `has_table_privilege('wq_app','forecast_manual_estimates','INSERT')` = true.
- Failure: each migration is one transaction. If 020 fails (for example a conflicting object), 019 stays applied and
  020 leaves nothing behind; fix the cause and run again. To go back entirely, restore the step-3 dump into a new
  database and point the API to it.
- Locally verified (isolated drill on a copy of a populated database, 23 Dec 2026): counts unchanged, failure case,
  restart, sign-in, forecast pass as `wq_forecast`, restore identical — `docs/gp2/evidence/postmerge-2026-12-23/upgrade-drill.log`.
  Team execution is **pending**.

## 5. Stop and restart forecast workers
- Before migrating: stop every worker (`systemctl stop`, `docker stop`, or Ctrl-C). Never run an old and a new worker
  together: old workers write no `claimed_by` and hold no lock.
- Operator rule for a run left `running` by an old worker (no `claimed_by`), after confirming no old worker runs:
  `UPDATE forecast_runs SET state='failed', finished_at=now(), error='operator: worker of an older version stopped' WHERE run_id='<id>' AND state='running' AND claimed_by IS NULL;`
- After migrating: start one new worker on a **direct** PostgreSQL connection (not a transaction-pooling proxy):
  `cd forecast-service && DATABASE_URL="$DB" python3 -m wethaq_forecast.service` (or `--once` to test).
- Expected: log lines `queued monthly run ...` or nothing to do; a manual run from the Forecasts page succeeds; the run
  shows model `wethaq-forecast 1.3` and a `claimed_by`.
- Failure: `relation "forecast_manual_estimates" does not exist` → migration 020 missing (step 4).

## 6. Upgrade the team Fabric chaincode
- Prerequisite: written approval; maintenance window; backups of peer and orderer volumes; F03_UPGRADE_PROCEDURE.md
  read fully (it is the authoritative step list: package, install on Org1 and Org2 peers, approve with the same D3
  signature policy, commit with the next sequence, verify `querycommitted`).
- Expected: new sequence committed with Org1 and Org2 approvals; policy unchanged `AND('Org1MSP.peer','Org2MSP.peer')`.
- Failure: if commit readiness lacks an org, approve again from that org; if the new chaincode does not start, the
  previous definition remains active until the commit succeeds (do not delete the old package).
- Evidence: `peer lifecycle chaincode querycommitted -C wethaq -n wethaq` output before and after.

## 7. Verify F-02 and F-03 on the team network
- F-03 cases 1, 2 and 6 through the API (use an unused part; writes permanent records, approval required):
  `API=... PASS=... node evaluation/upgrade/f03-upgrade-checks.mjs before <part>` **before** the upgrade (leaves one
  legacy need Raised and prints its id), then `... after <part> <legacyNeedId>` after it. Expect 2/0 and 5/0.
- F-02: `node evaluation/f02/probe-history.mjs` (account `auditor1@`) and the ledger-history browser spec; expect all
  checks pass. The 82-check pagination harness needs a fresh channel and is **not** for the team network.
- F-03: run `e2e-live/f03-dbc33.spec.ts` against the team API; expect a system need approved by the manager whose
  approval raised it, and a manual need refused to its raiser (SOD_VIOLATION).
- Evidence: logs with commit and environment line.

## 8. A–Z integration on the team network
- Command: `API=... PASS=... DATABASE_URL="$DB" FORECAST_DIR=../forecast-service ROOT=.. node ../evaluation/gf/gf-az.mjs <unused serialized part, e.g. P-1044>`
- Expected: `GF A–Z: <n> PASS, 0 FAIL`; then `npm run blockcheck` (or the documented rebuild/blockcheck) with 0 violations.
- Locally verified on a disposable network with the merged chaincode (see FINAL_AUDIT_REGISTER §11); team run **pending**.

## 9. NFR-03 validation and decision
- **Data warning:** the experiment script (and the A–Z script in step 8) writes permanent synthetic records to the
  ledger and database it runs against (a synthetic part, policy, opening stock and 130 approved requests). Ledger
  records cannot be removed. Run them on the team network only with explicit approval, with an unused part id, and
  before freezing the build for E-04; otherwise run them on a disposable network configured like the team's
  (`docs/gp2/evidence/postmerge-2026-12-23/fabric-d3-setup/`).
- Run `evaluation/gf/nfr03-batch-experiment.mjs` on the team network (not during sessions), once with the current
  `BatchTimeout`. Compare with FINAL_AUDIT_REGISTER §12. The target (write p95 ≤ 2 s) must not be changed by the team
  alone: if it is not met under concurrent load, the supervisor decides whether to accept it as a documented
  limitation, or the team decides on a configuration change and re-measures. Record the decision with its date.

## 10. Expert sessions (E-04, NFR-04)
- Follow E04_SESSION_KIT.md: 5–8 experts, not volunteers (decision of 29 December 2026). The printed papers are not in the repository.
- Acceptance: as defined in §5 of the kit. Never write a result that has no signed form behind it.

## 11. Manual keyboard and screen-reader checks (E-06)
- Use E06_ACCESSIBILITY_CHECKLIST.md with NVDA (Windows) or VoiceOver (macOS) on every Must screen, including the new
  Manual estimates panel. Record pass/fail per check with the screen reader and browser versions.

## 12. Domain-specialist validation (D-01)
- Use DOMAIN_VALIDATION_INSTRUMENT.md. Record verbatim answers. Changes the specialist asks for are new work items,
  not silent edits to the report.

## 13. Evidence collection and secret scan
- Copy logs into the evidence folder with a first line: date, commit, environment.
- Scan: `grep -rlE "BEGIN (EC |RSA )?PRIVATE KEY|postgres(ql)?://[^ ]*:[^ @]*@|eyJhbGci" docs/gp2/evidence/team-*` must print nothing.

## 14. Complete the report with the real results
- Fill every **[PENDING]** marker in `docs/gp2/report/WETHAQ_GP2_REPORT.md` from steps 7–12 only; move the text into
  the university template; render the diagrams (`docs/gp2/report/diagrams/*.mmd`, e.g. with mermaid-cli).
- Update RTM_FINAL (status of FR-PR-02/03, FR-SC-02, FR-BC-01/02, FR-AU-01 after step 7; NFR-04 after step 10).

## 15. Final team and supervisor acceptance
- Present the demo (DEFENSE_PACK §2), the RTM and the limitations. Record the supervisor's decisions in writing.
  Supervisor silence is not acceptance.
