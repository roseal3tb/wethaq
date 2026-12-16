#!/usr/bin/env bash
# Phase 00A spike: add OrgN (N=3|4) to channel spikech as a CLIENT-ONLY org (own CA, MSP in channel, NO peer started).
set -e
N=$1; ROLE=$2; SCOPEATTR=$3; SCOPEVAL=$4
TN=/home/user/spike/fabric-samples/test-network
cd $TN/addOrg$N
export PATH=$TN/../bin:$PATH FABRIC_CFG_PATH=$TN/../config VERBOSE=false
. ../scripts/utils.sh
docker compose -f compose/compose-ca-org$N.yaml up -d 2>&1 | tail -1
sleep 8
. fabric-ca/registerEnroll.sh
createOrg$N >/dev/null 2>&1
echo "CA ca-org$N enrolled; org MSP at organizations/peerOrganizations/org$N.example.com"
# Role identity with Wethaq-style attributes (ecert = embedded in the certificate)
OD=$TN/organizations/peerOrganizations/org$N.example.com
export FABRIC_CA_CLIENT_HOME=$OD
fabric-ca-client register --caname ca-org$N --id.name wq-$ROLE --id.secret pw --id.type client \
  --id.attrs "wq.role=$ROLE:ecert,$SCOPEATTR=$SCOPEVAL:ecert" --tls.certfiles $PWD/fabric-ca/org$N/tls-cert.pem 2>&1 | tail -1
fabric-ca-client enroll -u https://wq-$ROLE:pw@localhost:$([ $N = 3 ] && echo 11054 || echo 12054) --caname ca-org$N \
  -M $OD/users/wq-$ROLE@org$N.example.com/msp --enrollment.attrs "wq.role,$SCOPEATTR" --tls.certfiles $PWD/fabric-ca/org$N/tls-cert.pem 2>&1 | tail -1
cp $OD/msp/config.yaml $OD/users/wq-$ROLE@org$N.example.com/msp/config.yaml
export FABRIC_CFG_PATH=$PWD
configtxgen -printOrg Org${N}MSP > $OD/org$N.json
export FABRIC_CFG_PATH=$TN/../config TEST_NETWORK_HOME=$TN
cd $TN
. scripts/configUpdate.sh
fetchChannelConfig 1 spikech channel-artifacts/config.json
jq -s ".[0] * {\"channel_group\":{\"groups\":{\"Application\":{\"groups\": {\"Org${N}MSP\":.[1]}}}}}" channel-artifacts/config.json $OD/org$N.json > channel-artifacts/modified_config.json
createConfigUpdate spikech channel-artifacts/config.json channel-artifacts/modified_config.json channel-artifacts/org${N}_update_in_envelope.pb
signConfigtxAsPeerOrg 1 channel-artifacts/org${N}_update_in_envelope.pb
setGlobals 2
peer channel update -f channel-artifacts/org${N}_update_in_envelope.pb -c spikech -o localhost:7050 --ordererTLSHostnameOverride orderer.example.com --tls --cafile "$ORDERER_CA" 2>&1 | tail -1
echo "Org${N}MSP added to spikech (signed by Org1 and Org2 admins); no peer for Org$N"
