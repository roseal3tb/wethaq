# Closure run logs (16 Dec 2026)

Logs of the runs made for the closure patch (branch gp2/closure) on the local Fabric sandbox: Fabric 2.5.12, chaincode
wethaq 1.6 sequence 6 (unchanged since Phase 04), PostgreSQL 16, Node 22. They were scanned for tokens, passwords,
password hashes, JWT and pepper values before being added; none were present. This is a sandbox, not a production
deployment.

"Code under test" names the commit whose application code ran. wethaq-api/src did not change between a1cf54a and
527f56f, and the UI changed only in d6ccc24 (Users screen reflow) and 527f56f (AU-03 tab).

| Log | Script / command | Code under test | Result |
|---|---|---|---|
| cl-01-admin-concurrency | evaluation/closure/admin-concurrency.mjs, real PostgreSQL (copy closure_conc) | a1cf54a | 16/16 (stale versions, duplicate email, mutual deactivation, escalation, SQL self-change, append-only, token revoke, no hash) |
| cl-02-gp1-fabric-integration | wethaq-api FABRIC_IT=1 (the 9 tests CI skips) | 17001ce | 9/9 on Fabric |
| cl-03-gp1-tag-verification | git, sha256 | tag gp1-final-evidence -> dd02e73 | ancestor of main; zip sha matches; zip vs git archive 0 differences / 365 files |
| cl-04-nfr05-leakage-check | analysis/scripts/leakage_check.py | model 1.1 | 4/4 origins: future changes leave forecasts identical; past-change control differs |
| cl-05-forecast-hash-verification | SQL + recompute | p00b | 7/7 runs recompute to their sha256; 5/5 needs carry the conversion run's hash on chain |
| cl-06-checks | chaincode, api, root tests, tsc, eslint, build, forecast-service | 63f0f97 | all pass; eslint 0 errors (117 warnings, same count on main) |
| cl-07-az | evaluation/gf/gf-az.mjs, part P-1045 | 63f0f97 | 113 PASS, 0 FAIL |
| cl-08-security-chaincode | evaluation/gf/gf-sec-cc.mts | chaincode 1.6 | 204 unauthorized calls refused, 0 accepted |
| cl-09-security-api | evaluation/gf/gf-sec-api.mjs | 63f0f97 | 81 routes, 574 calls all 403; 12 PASS |
| cl-10, cl-10b | Playwright GP2 regression | 63f0f97 | cl-10: 3 failures (sign-in rate limit x2, used alert); cl-10b one spec per minute: all pass |
| cl-11-e06-a11y-run1-overflow, cl-11-e06-a11y | e2e-gp2/gf-a11y.spec.ts | 63f0f97, then d6ccc24 | run 1 found Users screen 482 px overflow at 320 px; after d6ccc24 9/9 |
| cl-12-restore-drill | evaluation/gf/gf-drill.mjs DRILL_PART=P-1046 | d6ccc24 | RST-1/RST-3 8/8; restored DB rebuild 0 diff, blockcheck 0 violations; tampers T1..T7 all reported, 0 silent corrections |
| cl-13-blockcheck-rebuild-final | blockcheck, rebuild on p00b | d6ccc24 | blocks 0..2348: 0 violations; 10156 keys, 0 differences |
| cl-14-e04-prep-p03-p10 | evaluation/gf/e04-prep.mjs 3..10 | d6ccc24 | E-04 data for participants 03..10 ready (8/8) |
| cl-15-au03-a11y-admin | gf-a11y (now every Audit tab) + admin.spec | 527f56f | 8/8 accounts and admin spec 1/1 |
| cl-16-unit-after-au03 | api + root tests, tsc, eslint, build | 527f56f | api 250 passed / 9 skipped (Fabric-only, see cl-02); root 61; build ok |
| cl-17-security-api-527f56f | gf-sec-api.mjs | 527f56f | 82 routes, 581 calls all 403; 12 PASS |
| cl-18-fresh-db-runbook | migrate, seed --reset (local ledger), evaluation/demo/gp2-demo-reference.sql, gf-demo.sql on an empty database | be3bbbe | 18 accounts across the four portals, roles as listed (checks the runbook database steps; Fabric not part of this check) |

## E-04 fixed version

The E-04 sessions (volunteers 03..10) run on one frozen system:

- Code: branch gp2/closure; application code as at 527f56f (later commits add logs and docs only).
- Database: sandbox p00b after cl-14, dump p00b-e04-frozen-527f56f.dump, sha256
  8ebddaecff614f9906aa92cdd48a6e44518a0be174dfa7d9bbc227a066af6ed5 (kept outside the repo with the sandbox backups).
- Ledger: channel wethaq, height 2565 when the dump was taken; chaincode wethaq 1.6 sequence 6.
- Each participant's task ids are in cl-14. Participant 02's data was used by the independence check (GF gf-15).

No E-04 or screen-reader result is recorded here: those sessions are run by the team.
