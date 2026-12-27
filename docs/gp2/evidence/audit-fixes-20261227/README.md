# Checks of the audit fixes (27 December 2026)

Fixes for the audit findings WA-19, WA-20, WA-33, WA-41, WA-47 and WA-48, on branch `claude/audit-fixes-2026-12-27` (from `main` at
`c7a160e`). The chaincode is unchanged. Everything ran in a throwaway cloud container with synthetic data; the team's networks and
backups were not reachable from it and were not touched. What was fixed and why: `docs/gp2/handover/FINAL_AUDIT_REGISTER.md`, audit addendum.

| File | What it shows | Result |
|---|---|---|
| `01-fabric-drill.txt` | the new API on a disposable Hyperledger Fabric 2.5.12 D3 network: migration 021 on a copy of a used database, readiness with the ledger height, edits of four columns found by Verify, an edit found by the replay comparison, and a restore of a backup that lacks an account which acted later | 19/19 |
| `fabric-drill.mjs` | the script of that drill; it needs the disposable `wethaq-recovered` fixture and an image of this branch | |
| `02-walkforward-1.2-vs-1.3.txt` | the forecast model before and after WA-33 on the public RAF data | MASE 1.200 to 1.118, RMSSE 0.620 to 0.601; MASE still worse than Naive |
| `03-portal-browser-tests.txt` | the portal browser tests, every run, failed ones included | 55 of 59 passed; 4 not run |
| `04-checks.txt` | unit, API, forecast and dashboard tests, type checks, lint, build | see the file |

`INFO edit quantity: no such column` in file 01 is a mistake in the drill script (the column is `requested_qty`); that column is covered by
`wethaq-api/test/projection-tampering.test.ts`, which edits every ledger-derived column of the twelve tables on the local ledger.

Left out on purpose: `.env` files, passwords, tokens, keys, certificates and request logs.
