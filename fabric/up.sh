#!/usr/bin/env bash
# Creates a fresh Wethaq network: Fabric CAs for both organizations and the orderer, one peer per organization,
# the channel, the client-only Org3 (Supplier) and Org4 (Delivery) with their own CAs and no peers (GP2),
# the shipment chaincode (as a service, endorsed by both organizations) and the application identities.
# Any previous test network and its ledger are removed first, so this is not a restart command: an existing
# network is only replaced after confirmation (type 'recreate', or pass --recreate). To restart, use ./fabric/start.sh.
source "$(dirname "$0")/lib.sh"
require_samples
existing=""
for c in $NETWORK_CONTAINERS; do docker inspect "$c" >/dev/null 2>&1 && existing="$existing $c"; done
for v in compose_orderer.example.com compose_peer0.org1.example.com compose_peer0.org2.example.com; do
  docker volume inspect "$v" >/dev/null 2>&1 && existing="$existing volume:$v"
done
if [ -n "$existing" ] && [ "${1:-}" != "--recreate" ]; then
  echo "A Wethaq Fabric network already exists (${existing# }). up.sh would delete its ledger and identities." >&2
  echo "To restart it with its ledger, use ./fabric/start.sh. To back it up first, use ./fabric/backup.sh." >&2
  if [ -t 0 ]; then
    read -r -p "Type 'recreate' to delete it and create a new network: " answer
    [ "$answer" = "recreate" ] || { echo "Cancelled. Nothing was changed." >&2; exit 1; }
  else
    echo "Not interactive: nothing was changed. Run ./fabric/up.sh --recreate to replace it." >&2
    exit 1
  fi
fi
cd "$NET"
# The sample orderer waits up to 2 s, or for 10 transactions, before it closes a block. Wethaq submits one transaction per
# user action, so each transaction closes its own block at once (MaxMessageCount 1): nobody waits for a block to fill, and
# 10 writes to one part finish within the 2 s of NFR-03 (docs/gp2/evidence/nfr03-20270102). BatchTimeout stays 500 ms; it no
# longer applies when every block holds one transaction. This changes only the channel configuration of a NEW local network.
sed -i.bak -e 's/^\( *BatchTimeout:\).*/\1 500ms/' -e 's/^\( *MaxMessageCount:\).*/\1 1/' configtx/configtx.yaml && rm -f configtx/configtx.yaml.bak
# The chaincode containers are started outside docker compose, so network.sh down does not always remove them.
# Optional: WETHAQ_PHASE_TIMINGS=<file> appends "up.sh: <phase><TAB><seconds><TAB>0" per phase (the arm64 workflow uses it).
phase_start=$(date +%s)
phase_done() {
  [ -n "${WETHAQ_PHASE_TIMINGS:-}" ] || return 0
  local now; now=$(date +%s)
  printf 'up.sh: %s\t%s\t0\n' "$1" "$((now - phase_start))" >> "$WETHAQ_PHASE_TIMINGS"
  phase_start=$now
}
docker rm -f $CCAAS_CONTAINERS >/dev/null 2>&1 || true
./network.sh down
rm -rf "$IDENTITIES"
docker run --rm -v "$NET/organizations/fabric-ca:/data" busybox sh -c 'rm -rf /data/org3 /data/org4'
phase_done "remove any previous network"
# -ca: the organizations' identities are issued by Fabric CA servers (not cryptogen).
./network.sh up createChannel -ca -c "$CHANNEL"
phase_done "CAs, orderer, peers and channel"
# GP2: Org3 and Org4 join as client-only members, after the channel's endorsement policies are set to Org1 and Org2.
"$FABRIC_DIR/client-orgs.sh"
phase_done "client-only Org3 and Org4"
"$FABRIC_DIR/deploy-chaincode.sh"
phase_done "chaincode build, install, approve, commit"
"$FABRIC_DIR/enroll-identities.sh"
phase_done "application identities"
"$FABRIC_DIR/verify-network.sh"
phase_done "verify-network"
echo
echo "Fabric network is running with the $CC_NAME chaincode."
echo "Next, in wethaq-api (LEDGER_MODE=fabric in .env): npm run seed -- --reset && npm run dev"
