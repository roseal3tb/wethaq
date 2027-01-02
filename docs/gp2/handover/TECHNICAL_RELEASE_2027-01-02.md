# Technical release notes and task register — 2 January 2027

Automated technical validation with synthetic data on disposable networks. Not a human evaluation, not a deployment, and not a claim of production readiness. The tested commit and its runs are in [`run.json`](../evidence/technical-matrix-20270102/run.json).

## 1. Findings that started this round

| Finding | Result | Evidence |
|---|---|---|
| a. Separation of duties after a role change | Reproduced on `a87f362` (8 of 9 new contract tests failed), **resolved on main** | [authorization](../evidence/authorization-20270102/README.md), PR 113 |
| b. Warehouse and Procurement saw too many requests | Reproduced, **resolved on main** | same |
| c. Ten writes on one part exceeded 2,000 ms | Reproduced (p95 5,110 ms), **resolved on new networks** (laboratory: 358 ms or less, 0 of 400 failed; final hosted runs: 318 to 491 ms). The team's network has the same setting since T9; an upgraded copy of it met the target in 12 of 12 write groups (highest p95 857 ms) | [NFR-03](../evidence/nfr03-20270102/README.md), PR 114, [upgrade](../evidence/mac-upgrade-c2859b8-20270102/README.md) |
| d. 48 of 59 functional requirements | Confirmed in `RTM_FINAL.csv`; with the five non-functional rows 48 of 64. On main 51 of 59 functional and 1 of 5 non-functional are proposed | [matrices](../evidence/technical-matrix-20270102/README.md) |
| e. No independent installation (WA-59) | **Open.** Only automated installations exist (section 3) | – |
| f. Changes not on the team's network | **Closed on 2 January** by the upgrade of the team's computer (T9, section 4) | [upgrade](../evidence/mac-upgrade-c2859b8-20270102/README.md) |

Found on the way: when an endorsing peer stops, one form of the gateway's message gave 500 and not 503 (KB-14). Fixed in PR 114.

The first integrated validation, on `4e5650e`, **failed in one of five workflows** ([run 53228529203](https://github.com/roseal3tb/wethaq/actions/runs/53228529203)). Readiness said 200 after a restarted peer answered, but the gateway that every write uses had not found that peer yet, so the next write got a retryable 503. On a disposable network this happened in 8 of 9 restarts. PR 117 makes readiness ask over the write route: 0 of 8 short outages, and 0 of 2 outages of 45 seconds, had a refused write after 200. A peer can still stop between the readiness answer and the write; that write gets the same retryable 503.

While that fix was checked, an A–Z run **stopped while loading the demonstration data** ([run 53230625668](https://github.com/roseal3tb/wethaq/actions/runs/53230625668)). Two quick steps on one shipment met peers that were one block apart, and the older shipment path refused the second step (KB-18). Nothing wrong was recorded. On a disposable network: 21 refusals in 3 runs before, 0 in 6 after, and 0 in 3 with the old block setting, so the one-transaction blocks of PR 114 probably made this existing race more frequent. PR 118 asks for endorsement again with the same transaction id, before anything is sent. The whole validation was then repeated on the commit with both fixes.

## 2. Task register

Owner "Claude" means technical implementation; the team decides and accepts.

| ID | Task | Owner | Priority | Depends on | Acceptance | Status | PR or commit | Evidence | Limitation |
|---|---|---|---|---|---|---|---|---|---|
| T1 | Reconcile main, runs and registers | Claude | High | – | Counts agree with the files | Done | `a87f362` | matrices | – |
| T2 | Separation of duties, visibility | Claude | High | T1 | Conflicts refused in contract and API, tested on Fabric | Done | #113 | authorization-20270102 | Two people are not proven (WA-03) |
| T3 | Concurrent writes on one part | Claude | High | T1 | p95 ≤ 2,000 ms, 100 per type, no failure, no weaker rule | Done for new networks | #114 | nfr03-20270102 | One machine, one API process |
| T4 | Closed-loop exceptions | Claude | Medium | T2 | Each case followed to the end | Done, no defect found | #115 | closed-loop-20270102 | Synthetic |
| T4b | Readiness says 200 only when writes can pass (KB-13) | Claude | High | T3 | Recovery drill passes, its assertion unchanged | Done | #117 | `docs/knowledge-base/09-known-issues.md` | Describes the moment of the question only |
| T4c | Quick steps on one shipment while one peer is a block behind (KB-18) | Claude | High | T3 | No refusal in the stress run, other refusals unchanged | Done | #118 | same | Small sample on one machine |
| T5 | Forecasting evidence pack | Claude | High | – | Data, splits, settings, segments, limits, repeatable | Done | with this file | forecasting-pack-20270102 | RAF is not Wethaq demand |
| T6 | Matrices for 64 and 69 | Claude | High | T2 to T5 | Every id, no changed history | Done | with this file | technical-matrix-20270102 | Statuses are proposals |
| T7 | Independent review | ChatGPT | High | T2 to T6 | Written answers to the handoff questions | Done on 2 January, in four rounds | – | – | The reviewer compared the published records with GitHub; it did not run the tests or access the team's computer |
| T8 | Accept or refuse the four raised statuses (FR-BC-02, FR-SC-02, FR-SC-04, NFR-01; the reviewer recommends accepting them), separately NFR-03, and the WA-01, 02, 08, 10, 13, 14 closures | Team | High | T7 | Recorded decision | Open | – | – | – |
| T9 | Upgrade the team's computer | Claude, with rose's approval | High | final main | Backup, trial on a copy, upgrade, six tasks, comparison, way back | Done on 2 January | #120, #124, #127 | [mac-upgrade](../evidence/mac-upgrade-c2859b8-20270102/README.md) | Latency was measured on the copy, not on the network itself |
| T10 | Independent installation (WA-59) | A team member | High | – | README only, no help, every obstacle written down | Open | – | – | Cannot be done by AI |
| T11 | Usability and expert sessions (NFR-04, WA-61) | Team | High | T9 | Real participants | Open | – | – | Never simulated |
| T12 | Forecast model: keep 1.3, or plan an experiment | Team | Medium | T7 | Recorded decision | Open | – | pack, section 9 | – |
| T13 | RAF terms of use, byte comparison of the synthetic panel | Team | Medium | – | Written answer, equal checksum | Open | – | `docs/DATASETS.md` | – |
| T14 | Order without an answer, carrier who never comes (WA-13, WA-14) | Claude; the team accepts | High | – | Each dead end has a recorded way out; no double order, no lost quantity; tested on Fabric | Done on main | #121 | contract and API tests, A–Z step S21 | Contract change and migration 024: the team's computer has them since T9. A carrier that stops after pick-up still has no way back |
| T15 | Compare stored texts, serial numbers, serial history and forecasts with the ledger (WA-68) | Claude; the team accepts | High | – | Each planted edit is found on Fabric, nothing is reported on unchanged data | Done on main | #122 | [content-check](../evidence/content-check-20270102/README.md) | Started by a person. Receipt notes, discrepancy reasons and acceptance comments send no hash |
| T16 | Full refusal sweep on the current version (NFR-01), retry log (KB-18) | Claude; the team accepts | High | T2 | Every call by a role that is not allowed is refused, and nothing is recorded | Done on main | #123 | [crosswalk](../evidence/authorization-20270102/CROSSWALK.md) | Two accounts of one person are not detected |
| T17 | Protocol for a fair re-evaluation of the forecast | Claude wrote it; the team decides | Medium | T12 | Approved before any run | Draft, nothing was run | #123 | [protocol](../FORECAST_REEVALUATION_PROTOCOL.md) | The values marked [decide] are open |
| T18 | Readiness after a restarted peer (KB-13, second part) | Claude | High | T4b | No refused write after readiness says 200 again | Done on main | #125 | section 5 | An outage that nobody asked readiness about is not known |

## 3. Clean installation

The steps are in the [README](../../../README.md#run-the-complete-system-from-zero): clone, `npm ci` twice, Python environment, `fabric/install.sh`, `fabric/up.sh`, `.env`, database, seed, API, portals, forecast service.

| What was shown | What was not |
|---|---|
| The A–Z and guide workflows start from an empty Linux runner each time and run the same scripts: network, migrations, seed, API, forecast service, full scenario | A person following the README without help |
| The guide workflow also runs the first set-up through the browser | macOS or Windows from zero on this version |
| One manual run on an empty cloud computer, 30 December | The time and the mistakes of a beginner |

An installation by an AI or by CI **does not close WA-59**. For T10 use a computer that never had Wethaq, give only the repository link, write each obstacle with its time, and finish with `/api/health/ready`, `blockcheck` and `rebuild`.

## 4. Gap between main and the team's computer

**Closed on 2 January 2027.** The team's computer was upgraded to `c2859b8`, contract 1.4, with migrations 023 and 024 and one transaction
per block ([record](../evidence/mac-upgrade-c2859b8-20270102/README.md)). The table shows what the upgrade brought from `c62d271`, contract 1.3.

| Change since then | Needs on that computer |
|---|---|
| Contract: role-change conflicts, visibility, settlement against a pending cancellation, kept decisions of needs, withdrawal of an order, release of a carrier | Contract upgrade by both organizations |
| Database: migrations 023 (private text commitments) and 024 (withdrawn orders, released carriers) | Migration after a backup |
| API and portals: visibility, forecast check before conversion, pacing per part, 503 for a stopped peer, readiness over the write route, repeated endorsement for shipments | New application version, at the same time as the contract |
| Channel: one transaction per block | Set with `fabric/recovered/recover.sh set-block-count 1` (undo: `set-block-count 10`) |

Results of the workflows on GitHub describe disposable networks. Only the record above describes that computer.

## 5. Final validation

### After the independent review

One commit, `c2859b8` (main after PR 125), five separate runs on separate machines. Do not add their numbers together.

| Workflow | Result |
|---|---|
| [A–Z](https://github.com/roseal3tb/wethaq/actions/runs/53241049418) | 257 pass, 0 fail. NFR-03 writes, p95 of 100: 77 ms one at a time, 482 ms ten at a time. Rebuild of 693 blocks: 2,000 keys, 0 differences. Content check: 9 of 9, each of six planted edits found. Refusals: 236 direct contract calls and 666 API calls, all refused |
| [Guide, peer recovery, actor revocation](https://github.com/roseal3tb/wethaq/actions/runs/53241051327) | Browser guide 8 of 8, recovery 7 of 7, revocation 3 of 3, rebuild 0 differences |
| [Portal isolation](https://github.com/roseal3tb/wethaq/actions/runs/53241053124) | 58 pass, 0 fail |
| [Quality checks](https://github.com/roseal3tb/wethaq/actions/runs/53241054695) | Passed. API tests: 457 passed, 11 skipped (nine need a Fabric network, two projector-lock tests need a PostgreSQL server and run in the database job) |
| [Browser QA](https://github.com/roseal3tb/wethaq/actions/runs/53241056654) | 60 passed on three screen sizes; 19 passed in live mode |

The first validation of this round, on `928488f`, **failed in one of five workflows** ([guide run](https://github.com/roseal3tb/wethaq/actions/runs/53238408370)):
readiness said 200 after a restarted peer answered, and a write 0.1 seconds later got a retryable 503. Nothing reached the ledger. On a
disposable network the peer answered about 0.9 seconds after the restart, and in some restarts dropped out again from about 1.1 to 4.3 seconds.
PR 125 says ready again only after every check kept passing for 10 seconds. With it: 33 restarts, 2 of them with such a drop, and no write refused
after readiness said 200. An outage that nobody asked readiness about is not known, so that case can still answer early.

Logs: [review-round-20270102](../evidence/review-round-20270102/README.md).

### First round

One commit, `fe065d2` (main after PR 118), five separate runs on separate machines. Do not add their numbers together.

| Workflow | Result |
|---|---|
| [A–Z](https://github.com/roseal3tb/wethaq/actions/runs/53231973225) | 224 pass, 0 fail. NFR-03 writes, p95 of 100: 77 ms one at a time, 491 ms ten at a time. Rebuild of 669 blocks: 1,907 keys, 0 differences |
| [Guide, peer recovery, actor revocation](https://github.com/roseal3tb/wethaq/actions/runs/53231975113) | Browser guide 8 of 8, recovery 7 of 7, revocation 3 of 3, rebuild 0 differences |
| [Portal isolation](https://github.com/roseal3tb/wethaq/actions/runs/53231976895) | 58 pass, 0 fail |
| [Quality checks](https://github.com/roseal3tb/wethaq/actions/runs/53231978900) | Passed. API tests: 442 passed, 11 skipped (nine need a Fabric network, two projector-lock tests need a PostgreSQL server) |
| [Browser QA](https://github.com/roseal3tb/wethaq/actions/runs/53231980761) | Passed |

## 6. Repeat the validation

On GitHub, run these on `main` with "Run workflow": *GP2 Fabric A-Z acceptance*, *GP2 Fabric guide cycle*, *GP2 Fabric portal isolation lab*, *Wethaq quality checks*. Artifacts are deleted after seven days. The result logs are kept in [review-round-20270102](../evidence/review-round-20270102/README.md) and, for the first round, [final-validation-20270102](../evidence/final-validation-20270102/README.md).
