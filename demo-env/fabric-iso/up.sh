#!/usr/bin/env bash
# Bring up the ISOLATED real-Fabric network (coexists with the team network).
#
# It (1) builds an isolated copy of the team's test-network with distinct
# network/ports/containers/volumes (isolate.py, FAIL CLOSED), then (2) starts
# that copy under its own Compose project, (3) creates the isolated channel and
# (4) deploys the wethaq chaincode as a service with the Org1+Org2 endorsement
# policy.
#
# REQUIRES A DOCKER DAEMON. This script is authored and its isolation logic is
# unit-tested, but it has NOT been executed here (no Docker). The bring-up is
# the laptop validation gate — see README.md for the exact expected output.
#
# SAFETY: operates only on the isolated copy (ISO_TESTNET_DIR) and the Compose
# project ISO_PROJECT. It never runs from, or tears down, the team's
# fabric-samples directory or its network.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
. "$HERE/iso.env"
SRC="${WETHAQ_SRC_TESTNET:-$ROOT/fabric/fabric-samples/test-network}"
BIN="$(dirname "$SRC")/bin"
CFG="$(dirname "$SRC")/config"
CC_SRC="$ROOT/chaincode/shipment"
CC_POLICY="AND('Org1MSP.peer','Org2MSP.peer')"

command -v docker >/dev/null || { echo "Docker is required (daemon must be running)." >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker daemon not reachable. Start Docker and retry." >&2; exit 1; }
[ -d "$SRC" ] || { echo "Team test-network not found at $SRC. Run ./fabric/setup.sh first, or set WETHAQ_SRC_TESTNET." >&2; exit 1; }
[ -x "$BIN/peer" ] || { echo "Fabric binaries not found at $BIN. Run ./fabric/setup.sh first." >&2; exit 1; }

echo "== 1/4 build isolated copy (fail-closed) =="
python3 -I "$HERE/isolate.py" --src "$SRC" --out "$ISO_TESTNET_DIR" \
  --network "$ISO_NETWORK" --domain "$ISO_DOMAIN" --offset "$ISO_PORT_OFFSET" --project "$ISO_PROJECT"
# Re-assert the fail-closed check before anything starts.
python3 -I "$HERE/isolate.py" --check-only --src "$SRC" --out "$ISO_TESTNET_DIR" \
  --network "$ISO_NETWORK" --domain "$ISO_DOMAIN" --offset "$ISO_PORT_OFFSET" --project "$ISO_PROJECT"

export PATH="$BIN:$PATH"
export FABRIC_CFG_PATH="$CFG"
export COMPOSE_PROJECT_NAME="$ISO_PROJECT"
# Faster block cutting for an interactive demo (local copy only).
if [ -f "$ISO_TESTNET_DIR/configtx/configtx.yaml" ]; then
  sed -i.bak 's/^\( *BatchTimeout:\).*/\1 500ms/' "$ISO_TESTNET_DIR/configtx/configtx.yaml" && rm -f "$ISO_TESTNET_DIR/configtx/configtx.yaml.bak"
fi

echo "== 2/4 + 3/4 start isolated network + create channel '$ISO_CHANNEL' =="
cd "$ISO_TESTNET_DIR"
./network.sh up createChannel -ca -c "$ISO_CHANNEL"

echo "== 4/4 deploy chaincode '$ISO_CHAINCODE' (CCaaS, policy $CC_POLICY) =="
./network.sh deployCCAAS -ccn "$ISO_CHAINCODE" -ccp "$CC_SRC" -ccl typescript -c "$ISO_CHANNEL" -ccep "$CC_POLICY"

cat <<EOF

================ WETHAQ ISOLATED Fabric network is up (project $ISO_PROJECT) ================
  Network:   $ISO_NETWORK        Domain: $ISO_DOMAIN
  Channel:   $ISO_CHANNEL         Chaincode: $ISO_CHAINCODE
  Ports:     stock + $ISO_PORT_OFFSET  (orderer $((7050+ISO_PORT_OFFSET)), peer0.org1 $((7051+ISO_PORT_OFFSET)), peer0.org2 $((9051+ISO_PORT_OFFSET)))

  Point the API at it (wethaq-api/.env):
     LEDGER_MODE=fabric
     FABRIC_CHANNEL=$ISO_CHANNEL
     FABRIC_CHAINCODE=$ISO_CHAINCODE
     (connection profile must use the +$ISO_PORT_OFFSET peer/orderer host ports)

  NOTE: Org3/Org4 client-only members (GP2 D3) are NOT added by this script.
        The Org1+Org2 endorsement path above is sufficient to exercise the
        chaincode end to end. To add the client orgs, run the project's
        fabric/client-orgs.sh adapted to this isolated copy (see README.md).

  Verify: ./demo-env/fabric-iso/verify.sh     Stop: ./demo-env/fabric-iso/down.sh
===========================================================================================
EOF
