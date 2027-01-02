# Logs of the validation after the independent review, 2 January 2027

Automated runs with synthetic data on disposable networks, all on `c2859b8` (main after PR 125). Not a human evaluation, and not a result of the
team's computer. Five runs on separate machines: do not add their numbers together. Each file is the log of the step that carries the result,
as GitHub returned it; only colour codes and trailing spaces were removed.

| Workflow | Result |
|---|---|
| [A–Z](https://github.com/roseal3tb/wethaq/actions/runs/53241049418) | 257 pass, 0 fail. NFR-03 writes, p95 of 100: 77 ms one at a time, 482 ms ten at a time. Rebuild of 693 blocks: 2,000 keys, 0 differences. Content check: 9 of 9, each of six planted edits found. Refusals: 236 direct contract calls and 666 API calls, all refused |
| [Guide, peer recovery, actor revocation](https://github.com/roseal3tb/wethaq/actions/runs/53241051327) | Browser guide 8 of 8, recovery 7 of 7, revocation 3 of 3, rebuild 0 differences |
| [Portal isolation](https://github.com/roseal3tb/wethaq/actions/runs/53241053124) | 58 pass, 0 fail |
| [Quality checks](https://github.com/roseal3tb/wethaq/actions/runs/53241054695) | Passed. API tests: 457 passed, 11 skipped (nine need a Fabric network, two projector-lock tests need a PostgreSQL server and run in the database job) |
| [Browser QA](https://github.com/roseal3tb/wethaq/actions/runs/53241056654) | 60 passed on three screen sizes; 19 passed in live mode |

| Run | Files |
|---|---|
| A–Z | `az-acceptance.txt`, `az-nfr03.txt`, `az-ledger-and-content-check.txt`, `az-refusals.txt` |
| Guide | `guide-cycle.txt`, `guide-peer-recovery.txt`, `guide-ledger-check.txt`, `guide-actor-revocation.txt` |
| Portal isolation | `portal-isolation.txt` |
| Quality checks | `quality-api-tests.txt` |
| Browser QA | `browser-responsive.txt`, `browser-live-mode.txt` |

The content check lists four operations that are on the ledger and not in PostgreSQL. The scenario sends them directly to the contract on purpose
(`gf-sod-…` once, `gf-s19-…` three times), and the script fails if it finds more or fewer.

## The failed run before it

The first validation of this round, on `928488f`, **failed in one of five workflows** ([guide run](https://github.com/roseal3tb/wethaq/actions/runs/53238408370)):
readiness said 200 after a restarted peer answered, and a write 0.1 seconds later got a retryable 503. Nothing reached the ledger. On a
disposable network the peer answered about 0.9 seconds after the restart, and in some restarts dropped out again from about 1.1 to 4.3 seconds.
PR 125 says ready again only after every check kept passing for 10 seconds. With it: 33 restarts, 2 of them with such a drop, and no write refused
after readiness said 200. An outage that nobody asked readiness about is not known, so that case can still answer early.

`restart-lab.txt` has the 33 restarts, measured on one laboratory computer with the code of PR 125.

`runs.json` has the commit, times and job results. `SHA256SUMS` has the checksums (`sha256sum -c SHA256SUMS`).
