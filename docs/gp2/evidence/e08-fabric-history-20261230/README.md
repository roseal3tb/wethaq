# E-08 on Fabric: the history edit, 30 December 2026

Run by Claude on a cloud Linux computer, on a new, disposable Fabric 2.5.12 network with synthetic data, from commit
`d62370f41dbdd9fe8f49f0286e2c20763c9dad72`. The team's network was not touched.

**Why.** The consistent edit of history by a database administrator had been run only on the central baseline (15 December,
`gf-2026-12-15/gf-12-e08-baseline-c-tamper.log`). For Fabric, the documents gave the expected result from the design. This run
repeats the edit on Fabric.

| Step | Fabric (`01-history-edit-on-fabric.txt`) | Central baseline (gf-12) |
|---|---|---|
| Before the edit | 248 keys, 0 differences | 2,849 keys, 0 differences |
| The edit, one transaction as the database owner | quantity of one purchase need 2 to 9, in `ledger_state` and `purchase_needs` | quantity 1 to 9, in the block table, `ledger_state` and `purchase_needs` |
| Rebuild after the edit | **found**: 1 difference, with the edited and the ledger value, exit code 1 | not found: 0 differences |
| Edit undone | 0 differences | not run |

The Fabric edit has no block table: the two block tables of this database are empty in Fabric mode (last lines of the output),
because the blocks are on the peers. `blockcheck` reports 0 violations in both cases, since it reads the blocks only.

**The baseline repeated on the same version.** The baseline run of 15 December used an older version (main `b7ca01d`) on another
cloud computer. To compare like with like, the edit was repeated on 30 December on the central baseline with the same commit
(`d62370f`), the same computer and the same PostgreSQL container as the Fabric run, in a separate database
(`02-history-edit-on-central-baseline.txt`): quantity 2 to 9 in the block table, `ledger_state` and `purchase_needs`. The rebuild
gave 0 differences and `blockcheck` 0 violations, so the edit was **not found**. The records and the amount of data still differ:
66 keys here, 248 on Fabric.

**Limits.** One record and one run on each side, on one computer. This is limited experimental evidence, not a general proof that tampering is prevented. The administrator changed PostgreSQL only. Nobody tried to change the blocks of a
peer, and one operator holds all the keys here, so the independence of the organizations was not tested. The edit is found when the
check is run, not at the moment of the edit.
