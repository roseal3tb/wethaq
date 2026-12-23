#!/usr/bin/env bash
# query-as.sh <org> <identity> <fn> <args...>: evaluate WethaqSupply on peer0.org1 signed by a role identity.
set -euo pipefail
cd "$(dirname "$0")"; org=$1; name=$2; fn=$3; shift 3
m=/tmp/cli-msp/org$org/$name; rm -rf $m; mkdir -p $m
cp -r identities/org$org/$name/msp/signcerts identities/org$org/$name/msp/keystore $m/
cp -r organizations/peerOrganizations/org$org.example.com/msp/cacerts organizations/peerOrganizations/org$org.example.com/msp/config.yaml $m/
args=$(python3 -c 'import json,sys; print(json.dumps({"Args": sys.argv[1:]}))' "WethaqSupply:$fn" "$@")
FABRIC_CFG_PATH=$PWD/cfg CORE_PEER_LOCALMSPID=Org${org}MSP CORE_PEER_MSPCONFIGPATH=$m CORE_PEER_ADDRESS=localhost:7051 CORE_PEER_TLS_ENABLED=true \
CORE_PEER_TLS_ROOTCERT_FILE=$PWD/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt \
  ./bin/peer chaincode query -C wethaq -n wethaq -c "$args" 2>&1 | grep -vE '^\s*$' | tail -1
