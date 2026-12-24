#!/usr/bin/env bash
# Verify the isolated Fabric network: containers up, channel joined, chaincode
# committed. Read-only. REQUIRES A DOCKER DAEMON.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
. "$HERE/iso.env"
SRC="${WETHAQ_SRC_TESTNET:-$ROOT/fabric/fabric-samples/test-network}"
export PATH="$(dirname "$SRC")/bin:$PATH"
export FABRIC_CFG_PATH="$(dirname "$SRC")/config"
command -v docker >/dev/null || { echo "Docker CLI not found." >&2; exit 1; }

fail=0
echo "== containers (project $ISO_PROJECT) =="
up="$(docker ps --filter "label=com.docker.compose.project=$ISO_PROJECT" --format '{{.Names}}' | wc -l | tr -d ' ')"
docker ps --filter "label=com.docker.compose.project=$ISO_PROJECT" --format '  {{.Names}} ({{.Status}})'
[ "$up" -ge 3 ] && echo "  OK: $up isolated containers running" || { echo "  FAIL: expected >=3 containers"; fail=1; }

echo "== isolated peer sees committed chaincode '$ISO_CHAINCODE' on '$ISO_CHANNEL' =="
ORG1="$ISO_TESTNET_DIR/organizations/peerOrganizations/org1.$ISO_DOMAIN"
if [ -d "$ORG1" ]; then
  export CORE_PEER_TLS_ENABLED=true CORE_PEER_LOCALMSPID=Org1MSP
  export CORE_PEER_TLS_ROOTCERT_FILE="$ORG1/peers/peer0.org1.$ISO_DOMAIN/tls/ca.crt"
  export CORE_PEER_MSPCONFIGPATH="$ORG1/users/Admin@org1.$ISO_DOMAIN/msp"
  export CORE_PEER_ADDRESS="localhost:$((7051+ISO_PORT_OFFSET))"
  if peer lifecycle chaincode querycommitted -C "$ISO_CHANNEL" -n "$ISO_CHAINCODE" 2>/dev/null; then
    echo "  OK: chaincode committed"
  else
    echo "  FAIL: chaincode not committed (or peer unreachable on port $((7051+ISO_PORT_OFFSET)))"; fail=1
  fi
else
  echo "  SKIP: isolated org1 MSP not found at $ORG1 (run up.sh first)"; fail=1
fi

echo "== team network untouched =="
docker ps --filter "label=com.docker.compose.project=compose" --format '  team: {{.Names}}' | head -3 || true

[ "$fail" = 0 ] && echo "VERIFY: PASS" || { echo "VERIFY: FAIL"; exit 1; }
