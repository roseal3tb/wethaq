#!/usr/bin/env bash
# Fresh disposable D3 channel on /home/claude/fabd3 (same crypto, configtx, genesis block, D3 policies) with chaincode
# built from the PR #52 hotfix head. The previous run's ledgers are kept aside, never reused.
set -euo pipefail
F=/home/claude/fabd3; R=${R:-/home/claude/wethaq}; CC=$R/chaincode/shipment
LABEL=${LABEL:-wethaq_pm}
echo "# $(date -u +%FT%TZ) head $(git -C $R rev-parse HEAD) tree $(git -C $R rev-parse 'HEAD^{tree}')"
git -C $R diff --quiet HEAD -- chaincode && echo "chaincode sources clean at HEAD"
[ -d $F/data ] && mv $F/data $F/data-prev-$(date +%s)
rm -rf $F/data; mkdir -p $F/data
(cd $CC && rm -rf dist && npm run -s build && echo "chaincode built (tsc)")
set -a; . $F/orderer.env; set +a; nohup $F/bin/orderer > $F/data/orderer.log 2>&1 &
( set -a; . $F/peer1.env; set +a; nohup $F/bin/peer node start > $F/data/peer1.log 2>&1 & )
( set -a; . $F/peer2.env; set +a; nohup $F/bin/peer node start > $F/data/peer2.log 2>&1 & )
sleep 6
OT=$F/organizations/ordererOrganizations/example.com/orderers/orderer.example.com/tls
$F/bin/osnadmin channel join --channelID wethaq --config-block ${BLOCK:-$F/channel/wethaq.block} -o 127.0.0.1:7053 --ca-file $OT/ca.crt --client-cert $OT/server.crt --client-key $OT/server.key
sleep 3
for o in 1 2; do ( set -a; . $F/admin$o.env; set +a; export FABRIC_CFG_PATH=$F/cfg; $F/bin/peer channel join -b ${BLOCK:-$F/channel/wethaq.block} 2>&1 | tail -1 ); done
# ccaas package with a new label
P=$F/ccpkg-hf; rm -rf $P; mkdir -p $P/src
cp $F/ccpkg/src/connection.json $P/src/
(cd $P/src && tar czf ../code.tar.gz connection.json)
printf '{ "type": "ccaas", "label": "%s" }\n' $LABEL > $P/metadata.json
(cd $P && tar czf $F/$LABEL.tgz metadata.json code.tar.gz)
for o in 1 2; do ( set -a; . $F/admin$o.env; set +a; export FABRIC_CFG_PATH=$F/cfg; $F/bin/peer lifecycle chaincode install $F/$LABEL.tgz 2>&1 | tail -1 ); done
PKG=$(set -a; . $F/admin1.env; set +a; FABRIC_CFG_PATH=$F/cfg $F/bin/peer lifecycle chaincode calculatepackageid $F/$LABEL.tgz)
echo "$PKG" > $F/package-id-hf.txt; echo "package id: $PKG"
(cd $CC && CHAINCODE_SERVER_ADDRESS=127.0.0.1:9999 CHAINCODE_ID=$PKG nohup npx fabric-chaincode-node server --chaincode-address=127.0.0.1:9999 --chaincode-id=$PKG > $F/data/chaincode.log 2>&1 &)
sleep 4
POL="AND('Org1MSP.peer','Org2MSP.peer')"
T1=$F/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt
T2=$F/organizations/peerOrganizations/org2.example.com/peers/peer0.org2.example.com/tls/ca.crt
for o in 1 2; do ( set -a; . $F/admin$o.env; set +a; export FABRIC_CFG_PATH=$F/cfg
  $F/bin/peer lifecycle chaincode approveformyorg -o localhost:7050 --tls --cafile $ORDERER_CA -C wethaq -n wethaq -v 1.0 --sequence 1 --package-id $PKG --signature-policy "$POL" 2>&1 | tail -1 ); done
sleep 3
set -a; . $F/admin1.env; set +a; export FABRIC_CFG_PATH=$F/cfg
$F/bin/peer lifecycle chaincode checkcommitreadiness -C wethaq -n wethaq -v 1.0 --sequence 1 --signature-policy "$POL" --output json
$F/bin/peer lifecycle chaincode commit -o localhost:7050 --tls --cafile $ORDERER_CA -C wethaq -n wethaq -v 1.0 --sequence 1 --signature-policy "$POL" \
  --peerAddresses localhost:7051 --tlsRootCertFiles $T1 --peerAddresses localhost:9051 --tlsRootCertFiles $T2 2>&1 | tail -3
sleep 4
$F/bin/peer lifecycle chaincode querycommitted -C wethaq -n wethaq
$F/bin/peer channel getinfo -c wethaq
