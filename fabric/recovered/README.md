# The recovered original network

`up.sh --recreate` replaced the team's original network on 24 December 2026. Its ledgers, database, certificates and keys
survived in two folders on the team's machine. `recover.sh` restores them into a persistent, isolated environment beside whatever
network is running, upgrades the restored copy to the approved release, and checks it. How it was done and what it showed:
`docs/gp2/handover/FABRIC_RECOVERY_PLAN.md` §10.

```bash
./fabric/recovered/recover.sh all       # every step, in order; run it again after an interruption and it continues
```

| Day to day | |
|---|---|
| `recover.sh start`, `stop`, `status` | the recovered environment (it also starts with Docker) |
| `recover.sh backup <name>` | ledgers, database and settings of the same block, with checksums |
| `recover.sh psql`, `recover.sh peer 1 channel getinfo -c wethaq` | database shell; peer CLI |

- **Dashboard:** http://localhost:8180 (portals under `/portal`), API http://localhost:4100. If a port was taken at the first run, the
  next free one was used: `recover.sh start` prints it.
- **Isolation:** Compose project `wethaq-recovered` with its own network and volumes. The original hostnames exist only inside it.
  `up.sh`, `down.sh`, `start.sh` and `restore.sh` neither see nor remove it.
- **Private:** `~/wethaq-recovered` holds private keys, passwords, ledgers and database dumps. It must never be committed, uploaded or
  shared. Only `evidence/` is free of them.
- **The originals** (`~/wethaq-backups-2026-12-23`, `~/wethaq-fresh`) are only read; the last step proves with SHA-256 that no file in
  them changed. Keep both, and a second copy of both on another disk.
- **Going back:** `backups/1-restored-baseline` is the restored network before the upgrade, `2-upgraded` after it,
  `3-accepted` after the acceptance checks. Ledgers and database are always restored together, never one alone.

| File | |
|---|---|
| `compose.yml`, `Dockerfile` | the services: orderer, two peers, two chaincode containers, five CAs, PostgreSQL, API with the projector, forecast service, dashboard |
| `history.mjs` | compares every original database row with the upgraded database |
| `portals.mjs` | dashboard, sign-in on every portal, separation of roles, every shipment against the ledger |
| `live-checks.mjs` | original request histories from Fabric (F-02), F-03, read after write, forecasting |
| `ui-check.mjs` | optional browser check of the same pages |
| `update-app.sh` | updates only the application (same contract, same ledger) with a backup before it, and goes back with `rollback` |
| `check-fixes.sh`, `check-columns.mts` | shows the faults WA-19 and WA-20 with the old release and their repair with the running one, on copies of the database that it removes afterwards, and edits every column of the tables that mirror the ledger one at a time; checks the forecast model (WA-33) |
| `upgrade-contract.sh` | upgrades the contract and the application together with a backup before it; `revert` goes back on the same ledger, `restore` to a backup |
| `trial-contract.sh` | tries a contract upgrade on a temporary copy before the real one: backup, upgrade of the copy, session data, NFR-03 measurement at either block setting, then the copy is removed and the environment runs as before |
| `check-dates.mjs` | who changes an order's delivery date (WA-16), before and after the contract upgrade; writes synthetic records, so for a disposable copy only |
| `probe-dates.mts` | asks the installed contract what it would answer about delivery dates (WA-16); the peer only simulates, so nothing is written |
| `check-messages.mjs` | browser check of the corrected messages (WA-47, WA-48); writes nothing |
