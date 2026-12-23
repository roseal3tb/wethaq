#!/usr/bin/env bash
# Disposable network only: issue each role identity of fabric/role-identities.conf from its org's cryptogen CA,
# with OU=client and the attribute extension Fabric CA writes (OID 1.2.3.4.5.6.7.8.1, raw JSON {"attrs":{...}}).
set -euo pipefail
ROLEATTR=${ROLEATTR:-wq.role}
CONF=$1; OUT=$2; ORGS=$(cd "$(dirname "$0")" && pwd)/organizations/peerOrganizations
grep -vE '^\s*(#|$)' "$CONF" | while read -r org name role attr value; do
  ca=$ORGS/org$org.example.com/ca; cacert=$(ls $ca/*-cert.pem); cakey=$(ls $ca/*_sk)
  dir=$OUT/org$org/$name/msp; mkdir -p $dir/signcerts $dir/keystore
  if [ "$attr" = "-" ]; then json="{\"attrs\":{\"$ROLEATTR\":\"$role\"}}"; else json="{\"attrs\":{\"wq.role\":\"$role\",\"$attr\":\"$value\"}}"; fi
  hex=$(printf '%s' "$json" | od -An -tx1 | tr -d ' \n')
  openssl ecparam -name prime256v1 -genkey -noout -out $dir/keystore/key.pem 2>/dev/null
  openssl req -new -key $dir/keystore/key.pem -subj "/C=US/ST=California/L=San Francisco/OU=client/CN=$name" -out /tmp/$name.csr 2>/dev/null
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n1.2.3.4.5.6.7.8.1=DER:%s\n' "$hex" > /tmp/$name.ext
  openssl x509 -req -in /tmp/$name.csr -CA $cacert -CAkey $cakey -CAcreateserial -days 30 -sha256 -extfile /tmp/$name.ext -out $dir/signcerts/cert.pem 2>/dev/null
  echo "org$org $name $role ${attr}=${value}"
done
