# WETHAQ — isolated real-Fabric network (coexists with the team network)

This directory stands up a **second, fully isolated Hyperledger Fabric network**
that runs **at the same time** as the team's network on one laptop, so the
chaincode upgrade (F-03) and a real blockchain-backed demonstration can be
exercised **without touching the team's running network, ledger, or
certificates**.

It exists because the stock `fabric-samples` test-network uses globally fixed
identifiers (network `fabric_test`, containers `orderer.example.com` /
`peer0.org1.example.com` / `ca_org1`, host ports 7050/7051/9051/7054…, volumes
`compose_*`). Two stock networks therefore cannot coexist — not a Docker or
Fabric limitation, a **naming** one. These scripts remove that collision by
building an isolated copy with every identifier changed.

> **Status: authored, logic unit-tested, NOT executed here.** The cloud
> workspace has the Docker CLI but **no Docker daemon**, so the bring-up could
> not be run. The transform (`isolate.py`) and its fail-closed safety check are
> unit-tested (see below). **Running `up.sh` on the laptop is the validation
> gate.** Expected output is documented under "Laptop validation".

## What gets isolated

| Collision class            | Stock value                     | Isolated value (`iso.env`)         |
|----------------------------|---------------------------------|------------------------------------|
| Compose project            | `compose`                       | `wethaqiso` (`ISO_PROJECT`)        |
| Docker bridge network      | `fabric_test`                   | `wethaq_iso` (`ISO_NETWORK`)       |
| Org domain / container DNS | `example.com`                   | `iso.wethaq.local` (`ISO_DOMAIN`)  |
| Bare container names       | `ca_org1`, `ca_orderer`, `cli`  | `wethaqiso_ca_org1`, …             |
| Published host ports       | 7050/7051/9051/7054/8054/…      | **+20000** (`ISO_PORT_OFFSET`)     |
| Volumes                    | `compose_*` (project-prefixed)  | `wethaqiso_*` (project-prefixed)   |
| Channel / chaincode        | `wethaq` / `wethaq`             | `wethaqiso` / `wethaqiso`          |

The port offset is **+20000** on purpose: it is larger than the whole stock
port span, so no isolated port can land on another stock port (a smaller offset
like +1000 maps 7054→8054, which is the stock `ca_org2` port — a real
collision). `isolate.py` **refuses** an unsafe offset.

## Safety model — fail closed

`isolate.py` copies the team test-network to `ISO_TESTNET_DIR` (never edits the
source), rewrites the compose files, then **re-scans the copy** for any
surviving stock network name, stock domain, stock host port, or stock bare
container name. If any remains it exits non-zero and `up.sh` **refuses to start
anything**. The worst case on the laptop is a clear refusal — never a network
that collides with the team's.

`down.sh` only ever acts on Compose project `wethaqiso`; it never targets the
team project `compose`.

## Files

- `iso.env` — all isolation parameters (edit here if a value is already taken).
- `isolate.py` — builds the isolated copy; fail-closed. Run with `python3 -I`.
- `up.sh` — build copy → start network → create channel → deploy chaincode (CCaaS, `AND('Org1MSP.peer','Org2MSP.peer')`).
- `down.sh` — tear down only the isolated project.
- `verify.sh` — containers up, channel joined, chaincode committed; team untouched.
- `status.sh` — isolated vs team networks side by side; host-port overlap check.

## Laptop validation (the gate)

Prerequisites: Docker Desktop running; the team network installed once via
`./fabric/setup.sh` (provides `fabric-samples/` and the Fabric binaries).

```bash
# 1. Bring up the isolated network beside the team network
./demo-env/fabric-iso/up.sh

# 2. Confirm coexistence and no port overlap
./demo-env/fabric-iso/status.sh

# 3. Verify the isolated network
./demo-env/fabric-iso/verify.sh

# 4. Point the API at the isolated network (wethaq-api/.env):
#      LEDGER_MODE=fabric
#      FABRIC_CHANNEL=wethaqiso
#      FABRIC_CHAINCODE=wethaqiso
#    then: (cd wethaq-api && npm run seed -- --reset && npm run dev)

# 5. Tear down when done (team network keeps running)
./demo-env/fabric-iso/down.sh
```

**Expected:** `up.sh` ends with "ISOLATED Fabric network is up"; `status.sh`
shows both projects running with no shared host port; `verify.sh` prints
`VERIFY: PASS` and lists the team containers as still running.

If `up.sh` stops at the isolation check, the installed `fabric-samples` layout
differs from what the transform expects — see the manual fallback below.

## Manual fallback (if the transform doesn't match your fabric-samples version)

`isolate.py` targets the documented `fabric-samples` 2.5 compose layout. If the
fail-closed check lists a file with a surviving stock identifier, edit that file
in `ISO_TESTNET_DIR` (the copy, never the source) and re-run
`python3 -I isolate.py --check-only …`:

| Surviving id                | Change it to                              |
|-----------------------------|-------------------------------------------|
| `fabric_test`               | `wethaq_iso`                              |
| `example.com`               | `iso.wethaq.local`                        |
| host port `N`               | `N+20000` (host side of `N:N` only)       |
| `container_name: ca_org1`   | `container_name: wethaqiso_ca_org1` (etc) |

Bring-up stays blocked until `--check-only` passes, so a partial edit can never
produce a colliding network.

## Not included

Org3/Org4 **client-only** members (GP2 D3 suppliers/delivery) are not added by
`up.sh`; the Org1+Org2 endorsement path is enough to exercise the chaincode end
to end. To add them, run the project's `fabric/client-orgs.sh` adapted to the
isolated copy (point it at `ISO_TESTNET_DIR`, the isolated domain and the
offset ports). This step is optional for the core demonstration.

## Unit-test evidence (what WAS run here)

`isolate.py` was exercised on a synthetic fabric-samples-style compose fixture:
the transform correctly renamed the network, domain, container names, offset
host ports and renamed volumes; the offset guard rejected +1000; and the
fail-closed scan both caught a residual stock port and passed a clean copy.
Captured in `../evidence/FABRIC_ISO_SELFTEST.txt`.
