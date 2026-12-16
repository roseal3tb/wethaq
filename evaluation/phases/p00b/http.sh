#!/bin/bash
# Phase 00B P0-14/P0-18 on real Fabric: HTTP calls to the API (LEDGER_MODE=fabric), every GP2 write signed by a role identity.
A=http://127.0.0.1:4000/api/v1
E=01M9VFW4AX0JZKH9AHMSK4QB0F; F=01M9VFW4BP88E53BM05S4XYVW4; RC1=01M9VFV8HDCDAMDFMMDN7F9153
say() { echo; echo "== $*"; }
login() { curl -s $A/auth/login -H 'content-type: application/json' -d "{\"email\":\"$1\",\"password\":\"$PASS\",\"portal\":\"$2\"}"; }
MGT=$(login management@wethaq.demo ops | jq -r .token); WH=$(login dispatcher@wethaq.demo ops | jq -r .token); UNIT=$(login unit@wethaq.demo unit | jq -r .token)
say "login unit portal"; login unit@wethaq.demo unit | jq -c .user
say "unit account on ops portal -> 403 FORBIDDEN_ROLE"; login unit@wethaq.demo ops | jq -c .error
say "unit token on ops route -> 403 WRONG_PORTAL"; curl -s -w ' %{http_code}' $A/ops/operations -H "authorization: Bearer $UNIT"; echo
say "Warehouse on reconciliation -> 403 FORBIDDEN_ROLE"; curl -s -w ' %{http_code}' $A/ops/reconciliation/operations -H "authorization: Bearer $WH"; echo
say "reconciliation list (Management)"; curl -s $A/ops/reconciliation/operations -H "authorization: Bearer $MGT" | jq -c '.items[] | {operationId, state, attempts}'
say "void without Idempotency-Key -> 400"; curl -s -w ' %{http_code}' -X POST $A/ops/reconciliation/operations/$E/void -H "authorization: Bearer $MGT" -H 'content-type: application/json' -d '{"reason":"No ledger answer for 20 minutes"}'; echo
say "void E (Fabric commit)"; K=p18-void-E-$RANDOM
time curl -s -D /tmp/p18/h1 -w ' %{http_code}' -X POST $A/ops/reconciliation/operations/$E/void -H "authorization: Bearer $MGT" -H "Idempotency-Key: $K" -H 'content-type: application/json' -d '{"reason":"No ledger answer for 20 minutes"}'; echo
say "replay same key -> same operation, Idempotent-Replayed"; curl -s -D - -o /tmp/p18/b2 -X POST $A/ops/reconciliation/operations/$E/void -H "authorization: Bearer $MGT" -H "Idempotency-Key: $K" -H 'content-type: application/json' -d '{"reason":"No ledger answer for 20 minutes"}' | grep -i -E "^HTTP|idempotent"; jq -c '{operationId,state}' /tmp/p18/b2
say "same key, other reason -> 409 IDEMPOTENCY_KEY_REUSED"; curl -s -w ' %{http_code}' -X POST $A/ops/reconciliation/operations/$E/void -H "authorization: Bearer $MGT" -H "Idempotency-Key: $K" -H 'content-type: application/json' -d '{"reason":"Another reason, long enough"}'; echo
say "check E -> the original attempt now gets OPERATION_VOIDED from the chaincode"; curl -s -X POST $A/ops/reconciliation/operations/$E/check -H "authorization: Bearer $MGT" -H "Idempotency-Key: p18-check-E-$RANDOM"; echo
say "void a committed operation -> 409 INVALID_STATE (API pre-check)"; curl -s -w ' %{http_code}' -X POST $A/ops/reconciliation/operations/$RC1/void -H "authorization: Bearer $MGT" -H "Idempotency-Key: p18-void-rc1-$RANDOM" -H 'content-type: application/json' -d '{"reason":"No ledger answer for 20 minutes"}'; echo
say "race: two voids of F at once (different keys)"
for i in 1 2; do curl -s -w " %{http_code}\n" -X POST $A/ops/reconciliation/operations/$F/void -H "authorization: Bearer $MGT" -H "Idempotency-Key: p18-race-F-$i-$RANDOM" -H 'content-type: application/json' -d "{\"reason\":\"Race attempt $i for operation F\"}" > /tmp/p18/race$i & done; wait; cat /tmp/p18/race1 /tmp/p18/race2
say "own operations (Management) and Warehouse sees none of them"; curl -s "$A/ops/operations?mine=true" -H "authorization: Bearer $MGT" | jq -c '[.items[] | {kind, state, rule}]'; curl -s "$A/ops/operations?mine=true" -H "authorization: Bearer $WH" | jq -c .
OPID=$(jq -r .operationId /tmp/p18/b2); say "Warehouse reads Management's operation -> 404"; curl -s -w ' %{http_code}' $A/ops/operations/$OPID -H "authorization: Bearer $WH"; echo
say "SSE (Management, Last-Event-ID: 0, 3 s)"; timeout 3 curl -s -N $A/ops/events -H "authorization: Bearer $MGT" -H 'Last-Event-ID: 0' | head -24
say "SSE (unit user, 3 s) - must carry no Management events"; timeout 3 curl -s -N $A/unit/events -H "authorization: Bearer $UNIT" -H 'Last-Event-ID: 0'; echo "(end)"
say "logout then reuse -> 401 TOKEN_REVOKED"; curl -s -X POST $A/auth/logout -H "authorization: Bearer $WH"; curl -s -w ' %{http_code}' $A/ops/operations -H "authorization: Bearer $WH"; echo
