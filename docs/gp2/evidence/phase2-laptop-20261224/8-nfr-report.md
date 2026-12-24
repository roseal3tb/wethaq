# Wethaq NFR measurements

Measured 2026-12-24T18:27:29.095Z against http://127.0.0.1:4000/api with the Hyperledger Fabric test network (2 organizations, 1 orderer, endorsement by both organizations).
10 workflow runs one at a time, then 20 requests at once. Target response time: 2000 ms.
Node v26.14.0 on darwin/x64.

Result: 16 of 24 checks passed.

## Response times

| Action | Runs | Average | Median | 95th percentile | Max |
|---|---|---|---|---|---|
| Sign in | 4 | 116 ms | 115 ms | 120 ms | 120 ms |
| Create request (Planner, ledger) | 10 | 36 ms | 34 ms | 42 ms | 42 ms |
| Create request, 20 at once | 20 | 299 ms | 300 ms | 321 ms | 322 ms |

Throughput: 0 of 20 concurrent requests committed in 0.32 s (0.0 transactions per second).

Note: a ledger write returns once its block is committed. The orderer cuts a block after its BatchTimeout (500 ms in fabric/up.sh; the sample network's default is 2 s) or as soon as 10 transactions are waiting, so a single write waits for the timeout while concurrent writes share blocks.

## Checks

| Quality attribute | Test | Expected | Observed | Result |
|---|---|---|---|---|
| Performance | Average time of each ledger write (one at a time) | < 2000 ms | slowest average 36 ms | Pass |
| Performance | Reads and sign-in (95th percentile) | < 2000 ms | slowest 120 ms | Pass |
| Performance | 20 concurrent shipment requests | all committed | 0/20 committed in 0.32 s (0.0 tx/s) | Fail |
| Reliability | Workflow runs without errors (10 × request, dispatch, transit, receipt) | 0 errors | 10 errors, 0/10 completed | Fail |
| Security | Data without signing in | 401 | 401 | Pass |
| Security | Forged token | 401 | 401 | Pass |
| Security | Admin token signed with another key | 401 | 401 | Pass |
| Security | Expired token | 401 | 401 | Pass |
| Security | Wrong password and unknown email give the same answer | 401, same message | 401 / 401, same message | Pass |
| Security | SQL injection in the sign-in form | 400 or 401 | 429 | Fail |
| Security | Planner adds a user | 403 | 403 | Pass |
| Security | Dispatcher creates a shipment request | 403 | 403 | Pass |
| Security | Receiver resets a password | 403 | 403 | Pass |
| Security | Dispatcher changes a role | 403 | 403 | Pass |
| Security | A non-admin sees only their own user record | 1 user | 1 user(s) | Pass |
| Security | Password hashes are never returned by the API | not present | not present | Pass |
| Security | Passwords stored as bcrypt hashes | all users | 18/18 | Pass |
| Security | Security headers (helmet) | 4 headers | 4: x-content-type-options, content-security-policy, strict-transport-security, x-frame-options | Pass |
| Integrity | Completed shipments match the ledger | 0/0 | 0/0 | Fail |
| Reliability | Rule noDuplicate: Duplicate receipt | rejected by noDuplicate | 409 No shipment is in a suitable state for the "Duplicate receipt" demonstration | Fail |
| Reliability | Rule authorizedOrg: Unauthorized organization | rejected by authorizedOrg | 409 No shipment is in a suitable state for the "Unauthorized organization" demonstration | Fail |
| Reliability | Rule validTransition: Invalid status transition | rejected by validTransition | 409 No shipment is in a suitable state for the "Invalid status transition" demonstration | Fail |
| Reliability | Rule validQuantity: Quantity exceeds dispatched | rejected by validQuantity | 409 No shipment is in a suitable state for the "Quantity exceeds dispatched" demonstration | Fail |
| Reliability | Rule validReference: Unknown shipment reference | rejected by validReference | rejected by validReference (chaincode) | Pass |
