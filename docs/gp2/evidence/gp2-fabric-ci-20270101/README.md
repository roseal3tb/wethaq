# GP2 Fabric acceptance and offline restoration — 1 January 2027

> **On 2 January 2027:** the team's network was upgraded to `c2859b8`, contract 1.4, one transaction per block ([record](../mac-upgrade-c2859b8-20270102/README.md)). What this page says about that network describes the time before.

This is a **record of automated technical validation**, not a human evaluation or a deployment to the team's recovered network. The two jobs used separate disposable GitHub-hosted Linux runners, a new Fabric 2.5 test network with four channel members (two endorsing peers, Org1 and Org2), PostgreSQL 16, Node.js 22, synthetic data and randomly generated one-run credentials. Both used `PORTAL=all` and `DEMO_ROLE_SWITCH=false`. The A–Z job used Python 3.14.4 for the forecast service in this runner. The artifacts have seven-day retention; the permanent evidence summary below records the observed results and links to the runs.

## Successful runs (separate environments)

| Evidence | Guide / repair — [PR #97](https://github.com/roseal3tb/wethaq/pull/97) | Full A–Z — [PR #98](https://github.com/roseal3tb/wethaq/pull/98) |
|---|---|---|
| PR head | `7070b907e57684c6e280907883a792b54918bd6e` | `5b947991d38ae3a28b196ad695b61e86ca4d72d4` |
| Runner checkout (PR merge ref, observed in checkout logs) | `61eeed8bcb28e460dda3aea0ed0ce180acb213cf` | `726e1d10562eb9f90f9a2f33b9813ff2c02f440c` |
| GitHub Actions | [run 53072055653](https://github.com/roseal3tb/wethaq/actions/runs/53072055653) | [run 53072059616](https://github.com/roseal3tb/wethaq/actions/runs/53072059616) |
| Scenario | 8/8 browser tests, 29.7 s | S0–S15, 112 PASS, 0 FAIL |
| Ledger tip/checkpoint | 45/45; lag 0 blocks | 84/84; lag 0 blocks |
| Block invariants | 46 blocks (0–45), 27 record checks, 0 violations | 85 blocks (0–84), 495 record checks, 0 violations |
| Rebuild | 45 keys, 0 ledger differences, 0 typed-table differences | 205 keys, 0 ledger differences, 0 typed-table differences |
| Offline dry run | repairable, applied=false, repairedRows=0 | repairable, applied=false, repairedRows=0 |
| Repair on restored copy | one deliberately edited stock row discovered and repaired; original remained unchanged | not attempted in this run |
| Artifact | [18374461885](https://github.com/roseal3tb/wethaq/actions/runs/53072055653/artifacts/18374461885) | [18374122250](https://github.com/roseal3tb/wethaq/actions/runs/53072059616/artifacts/18374122250) |
| Standard checks | [quality](https://github.com/roseal3tb/wethaq/actions/runs/53072055756) (11/11), [browser](https://github.com/roseal3tb/wethaq/actions/runs/53072055699) (2/2) | [quality](https://github.com/roseal3tb/wethaq/actions/runs/53072059607) (11/11), [browser](https://github.com/roseal3tb/wethaq/actions/runs/53072059585) (2/2) |
| Squash merge | `f74c9ce12261d8b647172541d6126929c9bc8b66` | `1990d8362279ac0b701a74fef9df6c3c5ef81363` |

Successful workflow runs are each specific to their checkout; results are not aggregated into one test count and do not imply re-execution on the later combined main head.

## What was exercised

- Browser guide: management sets warehouse and policy; opening stock 5; unit requests 2; approval, dispatch, carrier assignment, transport without page reloads, receipt and closure; final warehouse on-hand 3 and in-transit 0. This is five roles across three portals, not the supplier purchase path.
- Full A–Z API scenario: shortage after partial allocation, linked purchase needs and orders, supplier acceptance and inbound shipment, damage, replacement, FIFO reservation, serial mismatch, reissue, final closure. S13 recorded PO-2 Closed, PN-3 Closed–Fulfilled, R1 received 10 and Closed–Fulfilled. S14 ran an actual forecast, converted an alert into a need and refused repeat conversion; the workflow rejected the need rather than placing an automated order. S15 checked a request reason, changed it in synthetic PostgreSQL, observed Integrity Mismatch and an Open finding; restoring the text restored Verified, with the finding retained.
- Recovery drill: after stopping the exact API process (which stops the projector), a PostgreSQL custom-format dump was restored to `wethaq_repair`. Before alteration the original and copy had on_hand=3 for SP-004 / LOC-CW. The workflow updated the copy alone to 4, verified dry-run exit 1 and a nonempty typed-difference list with no ledger differences; dry-run left the altered value 4. The guarded apply repaired one row, restored 3 on the copy, and a new rebuild reported zero differences. The original still had 3. Nothing was changed on the ledger; the copy was discarded during runner cleanup.

## Earlier failed attempts (retained, not counted as final success)

- [Guide run 53070712382](https://github.com/roseal3tb/wethaq/actions/runs/53070712382): Fabric setup and readiness passed, but Playwright rejected an unsupported screenshot CLI option before executing the eight tests.
- [Guide run 53071564009](https://github.com/roseal3tb/wethaq/actions/runs/53071564009): 8/8 browser steps, 46 blocks, 0 violations and 0 rebuild differences; repair declined to run because the projector was still active.
- [A–Z run 53071776755](https://github.com/roseal3tb/wethaq/actions/runs/53071776755): 112 PASS, 0 FAIL, 85 blocks, 0 violations and 0 rebuild differences; the same offline guard refused repair while the projector was active.

The successful jobs corrected the harness (removed the unsupported CLI flag and stopped the API before repair), without weakening the lock guard.

## Scope and next work

The A–Z run provides live Fabric evidence for request-reason verification and tamper detection after KB-9, not an exhaustive nonce-privacy experiment or proof for historical hashes and every content type. The guide provides live evidence for final receipt closure and transport transitions after KB-17/16, not a dedicated partial-receipt UI test or network-failure experiment. KB-14 pre-submit network failure remains to be re-exercised on live Fabric. Repair is bounded to an existing typed row with independently valid ledger/event state; it cannot restore private content, missing entries or a mismatched ledger. WA-51 is partially addressed by automatic tests when these workflow files change (and manually dispatched runs otherwise), not by participation of all GP2 portal specs in every PR. All organisations in each run share one runner; no organizational independence, security penetration test, production readiness, real demand forecasting accuracy, user satisfaction or manual accessibility result can be inferred. E-04/E-06 remain pending. Main branch protection still awaits the owner's explicit authorization and identity confirmation.

## Follow-up: two receipts through the browser (PR #100)

[Fabric run 53075559566](https://github.com/roseal3tb/wethaq/actions/runs/53075559566), job 164352983762, artifact 18376275541, head `4408f6792b2975b6ceffb99a079486ba2885fb6b`, checked-out PR merge `0946cc00c303d5f4c1041f0a90fd9847fa0051ea` (base `f74c9ce12261d8b647172541d6126929c9bc8b66`), squash merge `ab1cf0f4b7a486d25cc21b9f841850632d9896cb`. All 13 ordinary checks and the Fabric job succeeded. The modified guide passed 8/8 in 29.6 s, with the two-receipt step in 3.5 s. For a shipment of two, the browser confirmed one receipt, waited for projection, reopened the form with one remaining and a fresh operation, confirmed the second receipt without a page load, showed the all-accounted-for message, and then verified completed request and correct warehouse stock. Rebuild: 47 blocks, 49 keys, zero ledger or typed-table differences; copy-only repair also succeeded (one row). This adds bounded KB-17 evidence; it does not replace broader receipt/discrepancy tests or human usability sessions. The previous paragraph records the scope of the earlier jobs, not the state after this follow-up.

## Follow-ups: KB-9 and KB-14 (PRs #101, #102)

| Evidence | KB-9: private request commitments | KB-14: pre-submit peer outage |
|---|---|---|
| Run | [53076188560](https://github.com/roseal3tb/wethaq/actions/runs/53076188560) | [53076359014](https://github.com/roseal3tb/wethaq/actions/runs/53076359014) |
| Job | 164355004141 | 164355544157 |
| Artifact | [18376506143](https://github.com/roseal3tb/wethaq/actions/runs/53076188560/artifacts/18376506143) | [18374924574](https://github.com/roseal3tb/wethaq/actions/runs/53076359014/artifacts/18374924574) |
| PR head | `1b6f097dcc7616162d66ec93b6bfce2f178cbe50` | `aa87b566dbf81ed28f27d51e14ce25eac800dd5b` |
| Actual tested PR merge | `052e96c070b8671564d3e57044d6048db40f056a` | `dacc534a62b3ec3ad8511bcea7ee9e327c5a29ce` |
| Squash merge | `ef8265a3cf0857cbf9ee5ef29bb2e2d9b575cbd4` | `726df61317e499dc4bbeb223986e3a656f407bff` |
| Result | S0–S15b: 120 PASS, 0 FAIL, including 8 new privacy checks | 8/8 browser (31.6 s), 7/7 peer-recovery checks |
| Replay | 85 blocks, 205 keys, 0 ledger differences, 0 typed-table differences | 48 blocks, 53 keys, 0 ledger differences, 0 typed-table differences |
| Repair | Offline dry run passed | Offline dry run and one-row repair on restored copy passed |
| Ordinary checks | 13/13 | 13/13 |

S15b on fresh synthetic data intentionally used identical request reasons. Both committed reason hashes differed, both recomputed using their own private 256-bit nonce, and both verified against Fabric. The sampled request, operation and verification DTOs did not disclose the nonce. All 12 newly stored private nonces were distinct. An exact UTF-8 byte search of all 85 raw QSCC blocks found both commitment hashes, no occurrence of the known request plaintext and no occurrence of any of the 12 sampled nonce strings. A wrong nonce in PostgreSQL gave Integrity Mismatch; restoring the original nonce restored Verified. This is a bounded string/DTO test, not an exhaustive disclosure test across every API or possible encoding, nor evidence for historical GP1/GP2 hashes; private text is not encrypted by the commitment.

The peer drill stopped only peer0.org2 on its disposable hosted runner: readiness 503; a new request returned retryable 503, failed, not recorded on ledger; the same key replayed that failure; the operation had no submitted, possibly-submitted or valid attempt. Restarting the peer restored readiness 200, and a new key committed and projected one new request. A raw block scan found the recovered operation but neither the failed operation nor its reserved request ID. This tests explicit pre-submit failure, not after-submit uncertainty, orderer failure, multi-host failover or high availability.

These are separate run-specific results, not one combined test run. No team/production network, participant data, human evaluation or organizational-independence claim. The previous historical scope notes are retained; the named KB-9 and KB-14 gaps above are now covered to the stated extent.

## Follow-up: four-container isolation (PR #104)

[Run 53079948130](https://github.com/roseal3tb/wethaq/actions/runs/53079948130), job 164367054877, artifact 18378365285, PR head `33cdafed9d140535a09d7271b0d0e37d4c51e0b0`, actual merge checkout `311a7d3eb0076fc5233b5d83747e42feb134f834`, squash merge `8d8b5d53bc78c7acd19ed47d3bb049f0d18cd395`. 44 PASS, 0 FAIL; 16 committed VALID attempts across blocks 9–24. Four distinct containers, own identity mounts, independent JWT secrets, 4×4 route and authentication matrix, no GP1 routes, end-to-end procurement and fulfillment with idempotent replay and final quantity reconciliation. See [lab handover](../../handover/PORTAL_ISOLATION_LAB.md). Shared database and gateway on a disposable runner; no separate-host, post-submit restart or production evidence.


## Follow-ups: cancellation, actor revocation and concurrent approvals (PRs #105–#107)

Each PR passed 11 quality jobs, two browser jobs and its specialized Fabric job. All three were merged after the successful checks; their prior PR merge checkouts used the earlier common base, so these are separate run-specific results, not a claim that the combined main head was tested by all three.

| Evidence | #105 | #106 | #107 |
|---|---|---|---|
| Specialized run | [53089518034](https://github.com/roseal3tb/wethaq/actions/runs/53089518034) | [53089613016](https://github.com/roseal3tb/wethaq/actions/runs/53089613016) (second attempt) | [53089823649](https://github.com/roseal3tb/wethaq/actions/runs/53089823649) |
| Specialized job | 164397555838 | 164399028794 | 164398539671 |
| Artifact | 18380439519 | 18382076274 | 18381676976 |
| PR head | `97d9e3b151248128682460fcb1c6d7e24ec7bddd` | `e1da3a3d4561334142ee3d1d7a9c89f5ff7b9a06` | `fb5892ef71c1da1e82e03c4c63d14f55f81b71ce` |
| Main merge | `3b6ad95403cbd32365cbeacc6346f227760d0891` | `4f7af27a384ba188423ed08f7944b701d2afece9` | `3fd2c64d205b443013adeca2fefee8f896588e81` |
| Result | 58 PASS, 0 FAIL (portal isolation) | 8 browser, 7 peer recovery, 3 actor revocation checks passed | 131 PASS, 0 FAIL (A–Z S0–S16) |
| Replay and invariant evidence | Portal-specific evidence | 48 blocks, 53 keys, zero violations/differences before actor drill | 92 blocks, 237 keys, zero violations/differences |

- KB-1: overlapping settlement rejected; pending cancellation quantities remained unchanged. A settlement of three and cancellation of two closed five approved units without creating a fictitious receipt.
- KB-3: two closure decisions (three and two) and their verified notes retained, in order.
- KB-2: the direct controlled interruption harness retained an already committed outcome after a user was disabled, refused resending an unresolved prepared attempt and flagged it for reconciliation; reactivation did not authorize replay of that old operation. This was not a process crash or independent remote organization test.
- KB-14: the first attempt of run 53089613016 failed at the pre-existing peer-recovery drill's new-key request immediately after the restart, before actor revocation was exercised. The second attempt passed all seven checks; no evidence identifies the first failure's root cause. Retain this failure as a repeatability limitation, not proof of high availability.
- KB-6/S16: two concurrent same-part approvals committed, generated one purchase need each, conserved stock and quota, and cancelled cleanly. Both committed on their first invocation; forced divergent endorsement and MVCC exhaustion were not demonstrated by this run.

### Planned follow-up: S17 proactive replenishment feedback

S14 demonstrates forecast-to-need and the human rejection path, but not the authorized purchase and inventory feedback path. S17 adds a second clean synthetic part on the disposable runner, with demand committed through the API, real forecast worker, a human-role purchase decision, supplier shipment, warehouse receipt, another approved and fulfilled demand, a new forecast, and a new actionable alert. It tests that purchase receipts are not demand and that the first forecast remains independently verifiable. Inventory-position coverage may close an alert while a purchase is still open; physical receipt and purchase closure are asserted separately. Results must be recorded only after the new full CI run succeeds. No claim of actual forecast accuracy or operational benefit follows from this scenario.

An open converted alert with a rejected/closed unfulfilled need can be blocked from conversion until its shortage clears and a new alert is raised. The current rule is one conversion per alert; a follow-up review should define whether explicit authorized re-planning after rejected or under-sized purchases is required, without automatically placing orders or erasing the original forecast provenance. The input is approved demand (not physical consumption); cancellations and partial fulfillment therefore require domain validation before altering that definition.

## All three Fabric workflows on one main head (`f3b33ef`, after PRs #108 and #109)

Started by hand on `f3b33efcefe0d675a5b3b5125e5ddaeee2f7a702`, each on its own disposable runner, first attempt each. This is the first time the three workflows ran on the same combined main head.

| Workflow | Run | Result | Ledger replay |
|---|---|---|---|
| A–Z, S0–S17 | [53092334653](https://github.com/roseal3tb/wethaq/actions/runs/53092334653) | 169 PASS, 0 FAIL | 118 blocks, 340 keys, 0 differences |
| Guide, peer recovery, actor revocation | [53092333008](https://github.com/roseal3tb/wethaq/actions/runs/53092333008) | 8 browser, 7 and 3 checks passed | 48 blocks, 53 keys, 0 differences |
| Isolation of the four portals | [53092336580](https://github.com/roseal3tb/wethaq/actions/runs/53092336580) | 58 PASS, 0 FAIL | not part of this workflow |

The limits above still hold: one computer per run, synthetic data, automated checks only. This is not a human evaluation, and rose's computer still runs `c62d271` with contract 1.3.

## S18: planning again after a rejected need (PR #110)

This closes the gap named under "Planned follow-up" above for needs that are rejected or closed. An order that was too small is still covered only through the inventory position of the next run.

| Attempt | Run | Result |
|---|---|---|
| First, PR head `99f493e` | [53092540197](https://github.com/roseal3tb/wethaq/actions/runs/53092540197) | 176 PASS, 1 FAIL. The system answered 409 as it should; the check followed the earlier operation named in that answer and read it as committed. Only the check was corrected |
| Second, PR head `11061e5` | [53093038811](https://github.com/roseal3tb/wethaq/actions/runs/53093038811) | 177 PASS, 0 FAIL. 120 blocks, 356 keys, 0 differences |

Management rejected the need of a forecast alert. In the same forecast run a second conversion was refused (`ALERT_ALREADY_CONVERTED`) and no new alert appeared. The next run closed the old alert, kept its link to the rejected need, and raised one new alert. A person converted it, and Management approved the new need. The system ordered nothing by itself. Synthetic data, one disposable computer.
