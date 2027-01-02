# Logs of the final validation, 2 January 2027

GitHub deletes the artifacts of these runs on 9 January 2027. This folder keeps the output of the steps that carry a result. Each file is the step's log as GitHub returned it; only colour codes and trailing spaces were removed. Secrets were masked by GitHub, and the files were searched for keys and tokens before they were stored.

Automated runs with synthetic data on disposable networks. Not a human evaluation, and not a result of the team's computer.

## Final runs, all on `fe065d2`

| Run | File | Result in the file |
|---|---|---|
| [A–Z](https://github.com/roseal3tb/wethaq/actions/runs/53231973225) | `az-acceptance.txt` | 224 pass, 0 fail |
| | `az-nfr03.txt` | p95 of 100 writes: 77 ms one at a time, 491 ms ten at a time |
| | `az-ledger-check.txt` | 669 blocks rebuilt, 1,907 keys, 0 differences |
| [Guide](https://github.com/roseal3tb/wethaq/actions/runs/53231975113) | `guide-cycle.txt` | 8 of 8 |
| | `guide-peer-recovery.txt` | 7 pass, 0 fail |
| | `guide-ledger-check.txt`, `guide-repair-on-copy.txt` | 0 differences |
| | `guide-actor-revocation.txt` | 3 pass, 0 fail |
| [Portal isolation](https://github.com/roseal3tb/wethaq/actions/runs/53231976895) | `portal-isolation.txt` | 58 pass, 0 fail |
| [Quality checks](https://github.com/roseal3tb/wethaq/actions/runs/53231978900) | `quality-api-tests.txt` | 442 passed, 11 skipped: nine tests that need a Fabric network and two projector-lock tests that need a PostgreSQL server (they run in the database job) |
| [Browser QA](https://github.com/roseal3tb/wethaq/actions/runs/53231980761) | `browser-responsive.txt`, `browser-live-mode.txt` | 60 passed; 19 passed, the skipped ones are listed in the file |

## Earlier runs that explain the last two fixes

| Run | File | Why it is kept |
|---|---|---|
| [Guide on `4e5650e`](https://github.com/roseal3tb/wethaq/actions/runs/53228529203), **failed** | `failed-guide-4e5650e-peer-recovery.txt` | Readiness said 200 too early (KB-13, PR 117) |
| [A–Z on `e63c672`](https://github.com/roseal3tb/wethaq/actions/runs/53230625668), **failed** | `failed-az-e63c672-seed.txt` | One peer a block behind (KB-18, PR 118) |
| [A–Z on `4e5650e`](https://github.com/roseal3tb/wethaq/actions/runs/53228526982) | `earlier-az-4e5650e-nfr03.txt` | Second hosted measurement: 367 ms ten at a time |

`runs.json` has the commit, times and job results of all eight runs. `SHA256SUMS` has the checksums (`sha256sum -c SHA256SUMS`).

## Reading the performance numbers

Compare only numbers from the same machine. The laboratory measured 5,110 ms before and at most 358 ms after ([nfr03-20270102](../nfr03-20270102/README.md)). The hosted runners measured 318 to 491 ms after (318 is from the check of PR 115, log not kept here), and have no "before" value on this page. So "5,110 to 491 ms, 90.4 % better" mixes two machines and should not be written.

## Not kept here

- The screenshots and the browser report of Browser QA (18 MB), which are only in the GitHub artifact until 9 January 2027.
- The set-up steps and the other quality jobs. The complete logs are in the project's files, folder `evidence-2027-01-02/`.
