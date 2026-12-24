#!/usr/bin/env bash
# Show the isolated network and the team network side by side, to demonstrate
# they coexist without collision. Read-only. REQUIRES A DOCKER DAEMON.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/iso.env"
command -v docker >/dev/null || { echo "Docker CLI not found." >&2; exit 1; }

echo "== Team Fabric network (Compose project 'compose') =="
docker ps --filter "label=com.docker.compose.project=compose" \
  --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}' 2>/dev/null || echo "  (none running)"

echo
echo "== Isolated Fabric network (Compose project '$ISO_PROJECT') =="
docker ps --filter "label=com.docker.compose.project=$ISO_PROJECT" \
  --format 'table {{.Names}}\t{{.Ports}}\t{{.Status}}' 2>/dev/null || echo "  (none running)"

echo
echo "== Docker networks =="
docker network ls --format 'table {{.Name}}\t{{.Driver}}' | grep -E "fabric_test|$ISO_NETWORK|NAME" || true

echo
echo "== Host port check (no overlap expected) =="
for p in 7050 7051 9051 $((7050+ISO_PORT_OFFSET)) $((7051+ISO_PORT_OFFSET)) $((9051+ISO_PORT_OFFSET)); do
  who="$(docker ps --format '{{.Names}} {{.Ports}}' | grep -E ":$p->" | awk '{print $1}' | head -1 || true)"
  printf '  port %-6s -> %s\n' "$p" "${who:-free}"
done
