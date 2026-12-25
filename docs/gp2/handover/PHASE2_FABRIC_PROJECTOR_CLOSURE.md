# Phase 2: Fabric projector fix and identifier safeguard, technical closure record

PR #60, merged into `main` on 24 Dec 2026 as `5b8ba41` after rose approved the evidence; CI 14/14 on its head `cc5edae`. Validated code:
`56aa927`; everything merged after it is documentation. Evidence: `docs/gp2/evidence/phase2-d3-20261224/`
(numbers in brackets are its files).

## 1. Defects and fixes

**A. The projector skipped blocks of a recreated ledger.** `processed_events` is keyed by `(block, tx_index)`, unique only within
one ledger. `seed --reset` did not clear the GP2 projection tables, so after the network was recreated the old rows made the
projector treat new blocks as already applied, and reads returned 404 although the transactions had committed. Fix: `--reset` clears
those tables, and the projector stops with `gp2_projector_ledger_reset` when a stored block has another transaction id.

**B. New objects reused identifiers the ledger already holds.** An earlier version of this record called this "a test-data
precondition, not a defect". That was wrong. It happens in a supported procedure: restoring PostgreSQL from a backup older than the
ledger (`docs/gp482/BACKUP_AND_RECOVERY.md` §2). It also happened when `seed --reset` was run against a ledger that was kept, which
is how the laptop got into this state. Restoring an older *ledger* is not a cause: there PostgreSQL is ahead, not behind.

| On real Fabric after the restore [12] | Before (`8225ee5`) | After (`56aa927`) |
|---|---|---|
| GP1 shipments (`SHP-`) | 0 of 4, always the same number: blocked for good | 4 of 4 |
| GP1 supply requests (`REQ-`) | 0 of 4, blocked for good | 4 of 4 |
| GP2 unit requests (`RQ-`) | 1 of 4: refused until the sequence passed the gap | 4 of 4 |
| GP2 purchase needs (`PN-`) | 1 of 4: the same | 4 of 4 |

Fix (API only): GP1 takes the first number free on the ledger when the ledger refuses one as existing
(`services/ledgerIds.ts`); GP2 skips sequence numbers present in the projection (`gp2/ids.ts`, also used for `PO-`, `SH-`, `DS-`);
`seed --reset` stops before changing anything if the Fabric ledger is not empty. Tests: `test/ledger-identifiers.test.ts`,
`test/seed-reset-projection.test.ts`.

**C. `npm run nfr` counted refused writes as fast writes.** It now times committed writes only, reports refused ones separately and
needs committed samples of every write type to pass.

Not changed: chaincode, endorsement policy, authorization, separation of duties, migrations, NFR thresholds.

## 2. Results on the disposable D3 network

Clean seed 48/48 shipments, 120 transactions [01] · `fabric.integration.test.ts` **9/9** [02] · A-to-Z **16/16** [03] ·
F-02 **22/22** [04] · F-03 **9/9** [05] · acceptance scenario S0..S15 **111/111** [06] · ledger replay against PostgreSQL
**0 differences** at 135 blocks, at 1,349 blocks after the load, and on the restored database [07, 12] · restart resumes from the
checkpoint [07] · API suite 331 passed, chaincode 179 passed [14].

## 3. NFR-03 against the original criterion: partially met

Criterion (baseline V1.3): at least 100 operations of each main type one at a time, then 10 concurrent; write p95 ≤ 2,000 ms, read
p95 ≤ 500 ms. Every measured operation committed; none was refused or failed [09, 10, 11].

| Workload (100 committed each) | mean | p95 | max | committed/s | Target |
|---|---|---|---|---|---|
| Submit, one at a time | 561 | 578 | 587 | 1.7 | met |
| Approve | 588 | 597 | 618 | 1.7 | met |
| Dispatch | 578 | 585 | 598 | 1.7 | met |
| Confirm receipt | 581 | 589 | 592 | 1.6 | met |
| Submit, 10 concurrent (no shared key) | 197 | 244 | 281 | 43 | met |
| Approve, 10 concurrent on one stock key | 2,738 | 5,210 | 5,291 | 1.9 | **not met** |
| Dispatch, 10 concurrent on one stock key | 2,710 | 5,186 | 5,245 | 1.9 | **not met** |
| Confirm receipt, 10 concurrent | 2,763 | 5,259 | 5,338 | 1.9 | **not met** |
| Receive supply, 10 concurrent on one stock key | 2,765 | 5,253 | 5,340 | 1.9 | **not met** |
| Reads, 7 routes | 4 to 10 | 5 to 14 | 19 | | met |

Times in ms. Each same-key workload needed 550 attempts for 100 operations: 450 MVCC conflicts (82%), one valid write per block. No
stock was allocated twice. GP1 (`npm run nfr`): 31/31, slowest average write 542 ms, 10/10 workflows, 20/20 concurrent [08]. The
cause and the 100 ms BatchTimeout experiment are in `FINAL_AUDIT_REGISTER.md` §4 and §12. **Pending:** the team and supervisor
decide between accepting the limit and changing BatchTimeout, which must then be measured on the recovered team network.

## 4. Forecasting in Fabric mode

The forecast service ran against the read model fed by Fabric [13]. `FR-2026-000001` used only demand approved on the ledger during
the tests (P-1042: 12, SP-004: 2, SP-009: 3, SP-021: 3 a month, one month of history). `FR-2026-000002` added the **synthetic** 12-month
fixture: SP-002 35.44, SP-003 16.48, SP-004 24.13, SP-007 11.58, SP-013 28.12 a month for 2027-01 to 2027-06. The fixture rows (`RQ-HX-*`,
block 0) are written to PostgreSQL only and are **not on the ledger**, so `gp2:rebuild` reports them as differences once loaded. The
values are flat by design of the method (SES) and say nothing about accuracy on real demand.

## 5. The laptop run of the same day

Evidence, failures included: `docs/gp2/evidence/phase2-laptop-20261224/`. Its good results stand: 0 differences over 64 blocks, checkpoint
at 63, chaincode sequence 1, and forecast `FR-2026-000001` (SP-004, 2.00). That forecast used ledger demand only: loading the synthetic
history had failed. Integration passed 2 of 9 and NFR 16 of 24. Defect B caused these failures, except one NFR check that met the sign-in
rate limit. **Its "ledger write average 36 ms, target met" is withdrawn**: no write had committed (0/10 workflows, 0/20 concurrent), so
refusals were timed.

## 6. Remaining limitations

- The disposable network is one host with fresh certificates and an empty start. It is not the team's original network.
- **The original team network was deleted from the laptop on 24 Dec, but its ledger was not permanently lost.** It was recovered from the
  23 Dec backups and upgraded on 25 Dec. See section 9.
- The laptop's output indicates that its PostgreSQL was reset while its ledger was kept: the demonstration shipments are on the ledger
  but not in its GP1 tables. This fix lets new work continue; it does not bring those rows back. A PostgreSQL backup from before the
  reset, if there is one, would.
- After any restore, GP1 rows newer than the backup stay on the ledger only. GP2 ledger state is rebuilt in full, but text kept only in
  PostgreSQL (reasons, notes, serial lists) is not.
- Until the projector has caught up after a restore, a GP2 creation can still be refused; nothing is recorded twice.

## 7. The `demo/fabric-laptop-fixes` branch

Never pushed (`e78da63`). Compared with its base it changes only `demo-env/fixtures/az-local.mjs` and adds
`demo-env/FABRIC_PROJECTOR_ISSUE.md`. The script changes (longer projection wait, waiting for the request before approval) are applied here,
and this record replaces the note. Nothing from it needs merging. The laptop's checkout has the same script change uncommitted, so run
`git stash` there before pulling this branch.

## 8. Operating rules

Ordinary restart: restart the API; nothing is reset. `npm run seed -- --reset` is only for a disposable environment with an empty
ledger. **Never run `./fabric/up.sh --recreate` against the team network.**

## 9. The environments are not the same thing

| Environment | State | What it proves |
|---|---|---|
| Disposable D3 network (cloud, 24 Dec) | created and discarded for this validation | sections 2 to 4 of this record |
| Network now on the laptop | **created 24 Dec, about 03:47**, by `./fabric/up.sh --recreate`; chaincode sequence 1 | only the results in section 5 |
| Original team network (67 blocks, chaincode before F-03) and its database | **deleted from the laptop by that command**, which removed its three ledger volumes; `seed --reset` then cleared its PostgreSQL. Both came before the rule against recreating it | nothing from Phase 2 |

Evidence: `docs/gp2/evidence/phase2-laptop-20261224/9-network-recreation.txt`. The original survives only in
`~/wethaq-backups-2026-12-23/` (ledgers and database) and `~/wethaq-fresh/` (the matching certificates and keys) on the laptop.

**Update, 25 Dec.** The original network was recovered from those copies on the laptop, beside the network now there, and upgraded to `b7d1fb6`:
blocks 0–67 byte for byte, no original database row missing, chaincode sequence 2 with the same endorsement policy. The certificate mismatch is
explained. NFR-03 was measured on a temporary clone of it and stays partially met. Results and limits: `FABRIC_RECOVERY_PLAN.md` §10.
