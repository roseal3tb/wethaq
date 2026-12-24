# WETHAQ — laptop runbook (local-evaluation + real-Fabric modes)

One procedure for the two demonstration modes. Run everything from the repo
root. Nothing here modifies the team's original database, the team's Fabric
network, its ledger, or its certificates.

| Mode | What it proves | What it does NOT prove |
|------|----------------|------------------------|
| **A — Local evaluation** | The full application and chaincode **logic** end to end (requests, approvals, procurement, shipping, receipt, forecasting) against a dev ledger inside PostgreSQL. Fast, deterministic, isolated. | Fabric endorsement, consensus, immutability, or multi-org trust. |
| **B — Real Fabric** | A genuine Hyperledger Fabric network with the chaincode committed under the `AND(Org1,Org2)` endorsement policy, running **beside** the team network without collision. | (Full production HA; this is a dev/academic topology.) |

Use **Mode A** for E-04/E-06 facilitation and most of the defence. Use **Mode B**
to show real blockchain endorsement and the F-03 chaincode upgrade.

---

## Prerequisites

- Docker Desktop installed and running.
- Node 20+, Python 3.11+, `psql` client.
- One-time Fabric install (Mode B only): `./fabric/setup.sh` (fetches
  `fabric-samples/` and the Fabric binaries).
- iCloud note: if `wethaq-api/migrations/` ever shows ` 2.sql` duplicate files,
  move them out before migrating (they break `npm run migrate`).

---

## Mode A — local evaluation environment

```bash
# 1. Bring everything up (isolated Postgres in Docker, API, forecast worker, web app).
#    Default ports: DB 5440, API 4000, web 5173. Override with DEMO_*_PORT if busy.
./demo-env/bringup.sh
#    bringup.sh step 7 runs apply-fixtures.sh automatically. To skip it: SKIP_FIXTURES=1 ./demo-env/bringup.sh

# 2. (If skipped, or to re-apply) make the env demo-ready: warehouse + authorized
#    policies + 12 months of demand history + one computed forecast.
./demo-env/apply-fixtures.sh

# 3. Prove a complete successful A-to-Z transaction (pre-stock → request →
#    approve → dispatch → carrier → unit receipt), 16 committed steps.
node demo-env/fixtures/az-local.mjs

# 4. Health check (container, DB, migrations, API, GP1+GP2 login, forecast worker, web).
./demo-env/health.sh

# 5. Stop when done (verifies process + Docker ownership before acting).
./demo-env/stop.sh            # keep the demo data volume
./demo-env/stop.sh --wipe     # also delete ONLY the demo data volume
```

- Web app: `http://localhost:5173`  ·  API: `http://localhost:4000/api` (ledger: local)
- Accounts and passwords: `demo-env/DEMO_ACCOUNTS.md`
- Captured results: `demo-env/evidence/` (`AZ_LOCAL_RUN.txt`, `FORECAST_RUN.txt`, `FIXTURES_RUN.txt`)
- Facilitation scripts for the human evaluations: `demo-env/E04_E06_FACILITATION.md`

Mode A never touches the original DB (container `wethaq-api-db`, port 5434): it
runs its own Postgres as Compose project `wethaq-demo` (container
`wethaq-demo-db`, port 5440, volume `wethaq-demo_wethaq-demo-pgdata`).

---

## Mode B — real Fabric network (coexists with the team network)

Full detail and the fail-closed safety model: `demo-env/fabric-iso/README.md`.

```bash
# 1. Bring up an ISOLATED Fabric network beside the team network.
#    Builds an isolated copy (distinct network/ports/containers/volumes, fail-closed),
#    starts it, creates channel 'wethaqiso', deploys the chaincode with AND(Org1,Org2).
./demo-env/fabric-iso/up.sh

# 2. Show both networks coexisting, with no host-port overlap.
./demo-env/fabric-iso/status.sh

# 3. Verify: isolated containers up, channel joined, chaincode committed, team untouched.
./demo-env/fabric-iso/verify.sh     # expect: VERIFY: PASS

# 4. Point the API at the isolated Fabric network (wethaq-api/.env):
#      LEDGER_MODE=fabric
#      FABRIC_CHANNEL=wethaqiso
#      FABRIC_CHAINCODE=wethaqiso
#      (connection profile peer/orderer host ports = stock + 20000)
(cd wethaq-api && npm run seed -- --reset && npm run dev)

# 5. Tear down ONLY the isolated network (team network keeps running).
./demo-env/fabric-iso/down.sh
```

> Mode B requires a Docker daemon and was authored but not executed in the
> cloud workspace; its isolation transform is unit-tested
> (`demo-env/evidence/FABRIC_ISO_SELFTEST.txt`). The `up.sh` run on the laptop
> is the validation gate.

---

## Ownership & cleanup notes

- `stop.sh` kills a tracked PID only after confirming the live process still
  matches the program it started (PID-reuse guard), and tears down only the
  `wethaq-demo` Compose project.
- `fabric-iso/down.sh` only ever acts on the `wethaqiso` Compose project; it
  never touches the team project `compose`.
- If a bring-up aborts midway, re-running it is safe: fixtures are idempotent,
  and the Fabric isolation copy is rebuilt from scratch each time.
