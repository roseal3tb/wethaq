# NFR-03: ten concurrent writes on one part — 2 January 2027

> **Later the same day:** the team's network was upgraded to `c2859b8`, contract 1.4, one transaction per block ([record](../mac-upgrade-c2859b8-20270102/README.md)). What this page says about that network describes the time before.

A record of automated measurements with synthetic data on disposable networks. The target is unchanged: write p95 ≤ 2,000 ms, read p95 ≤ 500 ms, at least 100 operations per type, sequential and 10 concurrent. The team's network was not touched and still runs the earlier setting, so its own result is still "partially met" until it is changed and measured there.

## Conditions

Fabric 2.5.12 test network (two endorsing peers, one orderer, four organizations), PostgreSQL 16, the API and all containers on one machine: 4 virtual CPUs, Intel Xeon 2.1 GHz, 16 GB, Linux. Chaincode and API of `main` at `4d700ce`; the paced runs add this change. Time is measured from the POST until the operation is committed on the ledger and applied to PostgreSQL.

## Cause, reproduced

A block accepts only one of several writes that read the same stock key. With blocks closed every 500 ms, the tenth of ten writes waits for ten blocks. Baseline here: p95 5,110 ms, 135 conflicts for 30 commits (`screening-runs.json`, first entry), the same as the earlier records.

## Screening (30 to 100 concurrent approvals each)

| Block setting | Writes to one part | p95, 10 concurrent | Failed |
|---|---|---|---|
| 500 ms or 10 transactions (before) | as before | 5,110 ms | 0 of 30 |
| 500 ms or 10 transactions | paced | 5,417 and 5,430 ms | 0 of 80 |
| 100 ms or 10 transactions | as before | 1,480 ms | 0 of 30 |
| 100 ms or 10 transactions | paced | 1,373 ms | 0 of 30 |
| 1 transaction per block | as before | 654 and 645 ms | **1 of 130** |
| 1 transaction per block | paced | 380 ms | 0 of 30 |

## Full runs, one transaction per block

| Workload (100 each, 10 concurrent on one part) | Not paced | Paced (adopted) |
|---|---|---|
| ApproveRequest p95 | 610 ms, 0 failed | 358 ms, 0 failed |
| DispatchShipment p95 | 515 ms, 0 failed | 322 ms, 0 failed |
| ConfirmReceipt p95 | 627 ms, **1 failed** | 319 ms, 0 failed |
| ReceiveSupply p95 | 639 ms, **2 failed**, and 1 in the set-up | 350 ms, 0 failed |
| Sequential writes, worst type p95 | 70 ms | 69 ms |
| Reads, worst p95 | 10 ms | 9 ms |

The failures were `CONCURRENT_UPDATE`: the two peers were one block apart, the gateway could not collect matching endorsements, and the operation ran out of its bounded attempts. Nothing was written and the user is told, but the block setting alone is therefore not enough. Invariants held in every run. After all runs the checker reported 5,242 blocks with 0 violations, and a rebuild from the ledger gave 14,855 keys with 0 differences.

## The change

1. `fabric/up.sh`: `MaxMessageCount` 1 on a new network. Each user action is one transaction, so there is nothing to gather into a block.
2. `wethaq-api/src/gp2/operations.ts` (`inLane`): one API process sends the writes to one part in arrival order, waiting at most 10 s for earlier ones. This is pacing, not a lock: no rule depends on it, and the ledger's own conflict check is unchanged. Endorsement, separation of duties and the retry limits are unchanged.
3. `fabric/block-per-transaction.sh`: shows, applies or reverts the setting on a running network. Applied and reverted here on a disposable network; the ledger continued.

Pacing without the block setting does not help the team's network (5,430 ms) and does not harm it.

## Limits

- One laboratory machine and, in the A–Z workflow, one hosted runner. Not a production claim.
- With one transaction per block the number of blocks equals the number of transactions. At much higher load, larger blocks would give more throughput.
- Pacing works inside one API process. With several API processes the ledger still protects the data, but conflicts and retries return.
- The trial of 26 December (100 ms) was on another computer; its times cannot be compared directly with these.
- Requirement status in `RTM_FINAL.csv` was not changed: that is the team's decision.

Files: `screening-runs.json`, `one-per-block-no-pacing.json`, `one-per-block-paced.json`.
