# KB-10 — offline projection recovery

The old `gp2:rebuild` is a comparison, not repair. The new CLI adds a bounded recovery path for existing ledger-derived typed rows, not a full database restore.

**Operation:** stop all APIs, the projector, and any channel submitters; retain the original database and take an access-controlled, encrypted backup. Restore it into a separate database whose name ends in `_repair`. Use the auditor identity and the same Fabric channel/chaincode/ledger incarnation; point DATABASE_URL at the restored copy. Apply is deliberately not offered for the original database. The name guard is a precaution, not proof that a backup exists or that the database is isolated. Verify the target and backup before running.

From wethaq-api, first run:

    npm run gp2:repair

Default is a dry-run (even the staging-table changes roll back). A nonzero exit indicates differences or a refused verification. Review the JSON report; it contains keys/column names, not plaintext or nonce values. If the report is repairable and the copy is confirmed, run:

    npm run gp2:repair -- --apply --confirm-copy wethaq_repair

A transaction takes the projector's advisory lock and locks the projection, event index and private-content tables against concurrent writes. It requires a complete checkpoint at the ledger tip, replays contiguous valid Fabric write sets from block zero, checks processed transaction IDs and validation metadata, compares ledger_state including keys, types, attributes, values, positions and deletion flags, and compares typed rows. Only existing typed columns derived from independently verified ledger_state can be updated. It refuses missing/invented rows, inconsistent ledger_state, serial movement anomalies, or private text mismatches; it never deletes business rows or modifies gp2_content, checkpoints, processed_events, or Fabric. After updating, it verifies typed parity and rechecks the ledger tip before commit. Errors roll back all edits.

Take fresh backups of the repaired copy; run gp2:rebuild and inspect integrity findings, off-chain content, operational invariants and functional flows before considering a separately authorized cutover. Do not overwrite the original automatically. A clean report does not establish that every historical serial movement or off-chain record is authentic. Missing text/nonces, missing or extra rows, and a damaged event index or ledger_state require separate investigation/restore/replay; they are not repaired by this command. Freezing ledger submissions is operationally necessary: no transaction spans PostgreSQL and Fabric atomically.

Automated tests use a simulated block reader with PGlite and are not live Fabric evidence. On 1 January 2027 the bounded drill was also verified on an isolated real Fabric network and PostgreSQL 16 backup/restore: dry-run detected a changed stock row on a restored copy and did not change it, apply repaired exactly one row, rebuild returned zero differences, and the original database remained unchanged. [Run and evidence](../evidence/gp2-fabric-ci-20270101/README.md). This is not a real rollout or comprehensive disaster-recovery validation.
