#!/usr/bin/env bash
# Tear down ONLY the isolated Fabric network (Compose project ISO_PROJECT).
# Never touches the team network. REQUIRES A DOCKER DAEMON.
#
#   ./down.sh            stop the isolated network (ledger volumes removed by network.sh down)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
. "$HERE/iso.env"

command -v docker >/dev/null || { echo "Docker CLI not found." >&2; exit 1; }

# Ownership guard: only ever act on containers whose Compose project is ISO_PROJECT.
team_hit="$(docker ps -a --filter "label=com.docker.compose.project=compose" --format '{{.Names}}' 2>/dev/null | head -1 || true)"
echo "Tearing down ONLY Compose project '$ISO_PROJECT'. Team project 'compose' is left running${team_hit:+ (e.g. $team_hit)}."

if [ -d "$ISO_TESTNET_DIR" ]; then
  export COMPOSE_PROJECT_NAME="$ISO_PROJECT"
  export PATH="$(dirname "$ISO_TESTNET_DIR")/bin:$PATH" 2>/dev/null || true
  cd "$ISO_TESTNET_DIR"
  ./network.sh down || true
fi

# Belt-and-braces: remove any stragglers that still carry the ISO project label (never 'compose').
for c in $(docker ps -aq --filter "label=com.docker.compose.project=$ISO_PROJECT" 2>/dev/null || true); do
  docker rm -f "$c" >/dev/null 2>&1 || true
done
# Isolated CCaaS containers (started outside compose) carry the iso chaincode name.
for c in "peer0org1_${ISO_CHAINCODE}_ccaas" "peer0org2_${ISO_CHAINCODE}_ccaas"; do
  docker rm -f "$c" >/dev/null 2>&1 || true
done
echo "isolated network '$ISO_PROJECT' stopped."
