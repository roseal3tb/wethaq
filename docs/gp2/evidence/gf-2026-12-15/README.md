# GF run logs (E-01..E-08)

Copies of the logs of the GF runs on the local Fabric sandbox (15 Dec 2026), kept here so each figure in
docs/gp2/GF_EVALUATION.md and the Final GF Status Report can be checked against its run. They were scanned for
tokens, passwords, password hashes, JWT and pepper values before being added; none were present.

| Log | Script | What it shows |
|---|---|---|
| gf-01-az-run1, gf-01-az-run2 | gf-az.mjs | A-Z on Fabric (run 1 stopped on a set-up error; run 2: 113 PASS, 0 FAIL) |
| gf-02-nfr03 | gf-nfr03.mjs | NFR-03 sequential writes, reads, 10 concurrent Submit and Approve |
| gf-03-security-chaincode | gf-sec-cc.mts | 204 unauthorized chaincode calls refused |
| gf-04-security-api | gf-sec-api.mjs | 511 role/portal/scope refusals, token checks |
| gf-05, gf-06 | blockcheck, rebuild | blocks 0..1827 |
| gf-07-restore-drill | gf-drill.mjs | RST-1, RST-3, tamper detection |
| gf-08-e07-run_all | analysis run_all | E-07 reproduction |
| gf-09-e06-a11y | e2e-gp2/gf-a11y.spec.ts | axe, 320 px reflow, focus |
| gf-10-checks | npm test, tsc, lint | code checks |
| gf-11, gf-12 | gf-nfr03.mjs, SQL | Baseline C (LEDGER_MODE=local) |
| gf-13-e04-prep-p01 | e04-prep.mjs | data for participant 01 |
| gf-14-nfr03-verification | SQL on p00b | 286 vs 590 ms, 201 approvals, MVCC 450/550, invariants |
| gf-15-e04-data-independence | e04-data-independence.mjs | T6..T1 in reverse order, 7/7 (participant 02 used) |
| gf-16-nfr03-concurrent-dispatch-receipt | gf-nfr03-conc2.mjs | 10 concurrent Dispatch and Receipt |
| gf-17-blockcheck-rebuild-final | blockcheck, rebuild | blocks 0..2233 |

Commit under test: main b7ca01d (GF merge, PR #30); chaincode wethaq 1.6 sequence 6, unchanged since Phase 04.
