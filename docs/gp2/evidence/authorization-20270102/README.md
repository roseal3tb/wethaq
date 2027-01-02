# Separation of duties after a role change, and request visibility — 2 January 2027

> **Later the same day:** the team's network was upgraded to `c2859b8`, contract 1.4, one transaction per block ([record](../mac-upgrade-c2859b8-20270102/README.md)). What this page says about that network describes the time before.

A record of automated technical validation with synthetic data. It is not a human evaluation, and it is not deployed to the team's network (that needs a contract upgrade and its owner's approval). The dispositions in `docs/gp2/handover/AUDIT_CLOSURE_2026-12-27.csv` and `RTM_FINAL.csv` are historical and stay as they were; changing them is a decision of the team.

Baseline: `main` at `a87f362`. Reference rules: Requirements Baseline V1.3 sections 5.1 (separation of duties) and 5.2 (visibility), FDP-08.

## Reproduction on the baseline

The new contract tests (`chaincode/shipment/test/supply/sod-role-change.test.ts`, 9 tests) were run against the contract source of `a87f362`: 8 failed and 1 passed. The conflicting steps were committed and the hidden objects were readable. The findings were therefore reproducible, not only documented.

| Finding | Before | After |
|---|---|---|
| WA-01 | The manager who approved a request could dispatch it once an administrator moved the account to Warehouse | `SOD_VIOLATION`, recorded on the ledger. Also in reverse: a dispatcher cannot later decide a cancellation or settle that request |
| WA-02 | The account that raised a need could order it, and the account that ordered could receive it | `SOD_VIOLATION` for both |
| WA-10 | A dispatcher who became a manager could resolve the discrepancy of the same shipment | `SOD_VIOLATION`; the same for the carrier account and the account that raised the discrepancy |
| WA-08 | Warehouse and Procurement could read every request; Procurement also read outbound shipments and serial numbers | Warehouse: requests with an approved quantity. Procurement: requests a purchase need came from, inbound shipments and discrepancies only, no serial numbers. In the API (list, filters, detail, dispatch) and in the contract's reads |

## How it works

- The rule compares `actorId`, the stable `users.user_id`. It does not look at the role, so a role change does not matter.
- `RequestRecord` has two optional lists, `managedBy` and `dispatchedBy`. No database migration is needed. Records written before the change have no lists; the fields they already had (`decidedBy`, `cancellations[].decidedBy`, the shipment's `dispatchedBy`, `issuedBy`, `raisedBy`) are compared too. Two cases on old records cannot be detected: a manager who only settled part of a request before the upgrade and then dispatches it, and a dispatcher who later settles or decides a cancellation of it.
- A request outside the caller's rows answers 404, the same as one that does not exist.

## Tests

| Level | File | What it covers |
|---|---|---|
| Contract | `chaincode/shipment/test/supply/sod-role-change.test.ts` | every pair above, both directions, ledger reads per role |
| API, local ledger | `wethaq-api/test/sod-visibility.test.ts` | the administrator really moves the account, which signs in again and is refused; lists, filters, details, shipments, discrepancies, serials, direct dispatch |
| Fabric | `evaluation/gf/gf-az.mjs`, step S19 | the same conflicts and reads through the Fabric gateway with the role identities |

The Fabric run is the A–Z workflow on the pull request that adds this file; its run link is in that pull request.

## Limits that remain

- WA-03: the contract guarantees different account ids, not two different people. One administrator can still create two accounts.
- `actorId` is supplied by the trusted API, because one Fabric identity is shared per role (CR-22).
- An operator of a peer reads the ledger directly, outside these rules (CR-15).
- A system-raised need keeps the manager whose approval triggered it (`triggeredBy`). That person is not compared when the order is issued, because matrix 5.1 names the person who raised or approved the need.
- The warehouse account that raised a need may receive its goods; matrix 5.1 does not separate those two.
