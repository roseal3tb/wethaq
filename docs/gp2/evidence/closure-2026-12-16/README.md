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
| cl-10, cl-10b | Playwright GP2 regression | 63f0f97 | cl-10: 3 failures, kept; causes in cl-10-failures.md (one proven: an alert already converted; two inferred: the sign-in limit). cl-10b, the same 3 specs one per minute: all pass |
| cl-11-e06-a11y-run1-overflow, cl-11-e06-a11y | e2e-gp2/gf-a11y.spec.ts | 63f0f97, then d6ccc24 | run 1 found Users screen 482 px overflow at 320 px; after d6ccc24 9/9 |
| cl-12-restore-drill | evaluation/gf/gf-drill.mjs DRILL_PART=P-1046 | d6ccc24 | RST-1/RST-3 8/8; restored DB rebuild 0 diff, blockcheck 0 violations; tampers T1..T7 all reported, 0 silent corrections |
| cl-13-blockcheck-rebuild-final | blockcheck, rebuild on p00b | d6ccc24 | blocks 0..2348: 0 violations; 10156 keys, 0 differences |
| cl-14-e04-prep-p03-p10 | evaluation/gf/e04-prep.mjs 3..10 | d6ccc24 | E-04 data for participants 03..10 ready (8/8) |
| cl-15-au03-a11y-admin | gf-a11y (now every Audit tab) + admin.spec | 527f56f | 8/8 accounts and admin spec 1/1 |
| cl-16-unit-after-au03 | api + root tests, tsc, eslint, build | 527f56f | api 250 passed / 9 skipped (Fabric-only, see cl-02); root 61; build ok |
| cl-17-security-api-527f56f | gf-sec-api.mjs | 527f56f | 82 routes, 581 calls all 403; 12 PASS |
| cl-18-fresh-db-runbook | migrate, seed --reset (local ledger), evaluation/demo/gp2-demo-reference.sql, gf-demo.sql on an empty database | be3bbbe | 18 accounts across the four portals, roles as listed (checks the runbook database steps; Fabric not part of this check) |
| cl-19-nfr03-receive-supply-concurrent | evaluation/gf/gf-nfr03-receive-supply.mjs SP-091, DEMO_ROLE_SWITCH=false | b7f4f61 | ReceiveSupply 10 concurrent x 10 on one stock key: 100/100 committed, p50 2535, p95 5243, max 5295 ms (over the 2 s target, as for Approve, Dispatch, ConfirmReceipt); MVCC 450 of 550 attempts; on hand +100 as expected |
| cl-20-p05-a11y | gf-a11y.spec.ts, new P-05 test (GP1 /forecasts) | b7f4f61 + test | FAILED, kept: colour contrast below 4.5:1 (sidebar year, eyebrow, chart labels, footer and others), a button whose name lacks its visible text, a scrollable table not reachable by keyboard, 75 px page overflow at 320 px. GP1 page, not changed. |
| cl-21-sensitive-data-scan | grep over every file the branch adds or changes | branch head | no keys, tokens, real hashes, demo password, JWT secret or pepper; hits reviewed in the log |
| cl-22-p05-a11y-after-fix | gf-a11y.spec.ts full (8 GP2 screens + P-05), then P-05 alone after the theme-transition wait | P-05 fix (on top of 3956ddb) | first full run: GP2 8 passed, P-05 failed only on dark .breadcrumbs measured mid colour transition (kept); after an 800 ms wait for the GP1 theme transition, P-05 passed: 0 axe violations light and dark, no overflow at 320 px |
| cl-23-gp1-regression-after-p05-fix | tsc, root unit tests, eslint on changed files, GP1 Playwright e2e (all four viewports) | P-05 fix | tsc ok, 61 unit tests passed, eslint clean, GP1 e2e 58 passed / 2 skipped (by design); the first GP1 attempt did not start a browser (sandbox has no bundled headless shell) and is kept in the log |
| cl-24-security-api-switch-off | GP1 /api/auth/switch probe + gf-sec-api.mjs, API DEMO_ROLE_SWITCH=false | 761343a (= 9459aed) | switch refused 15/15 (403 "Role switching is disabled") from management, planner, receiver; Admin-only POST /users 403 for each; GP2 matrix 82 routes, 581 calls all 403, 0 operations recorded, 12 PASS 0 FAIL. A first probe on the wrong base path (/api/v1, all 404) is kept and marked |
| cl-25-security-chaincode-rerun | gf-sec-cc.mts on chaincode 1.6 | 761343a | 204 refused, 0 accepted (with SEC_REQUEST); two earlier attempts kept: module path error, and a run without SEC_REQUEST (200 write checks only) |
| cl-26-admin-concurrency-switch-off | evaluation/closure/admin-concurrency.mjs, scratch copy closure_conc, API DEMO_ROLE_SWITCH=false | 761343a | 16 passed, 0 failed (same cases as cl-01) |
| cl-27-docs-only-and-secret-scan | git diff against main 5e2a49d, secret patterns of the CI job plus demo password, JWTs, bcrypt hashes and env secrets | evidence + handover commits | nothing outside docs/ and evaluation/ changed (evaluation/ only new script copies); 0 matches |

## Run settings

cl-01..cl-18 ran with DEMO_ROLE_SWITCH=true on the sandbox API (the switch only lets the GP1 dashboard change role;
the GP2 portals and every script signed in per account). From cl-19 the API runs with DEMO_ROLE_SWITCH=false, as for
the official human tests. The critical security runs were repeated with false: cl-24 (API matrix, switch refused),
cl-25 (chaincode) and cl-26 (admin concurrency and escalation); results match cl-08, cl-01 and cl-17. Every run used PORTAL=all (all four portals in one API process on one machine): this says
nothing about running each organization's service with only its own keys.

## G2 concurrency (CT-X2) and NFR-03 are different measurements

- CT-X2 (Phase 02, G2): 20 approvals sent at once on one stock key with Available 50. It checks correctness and
  liveness: all 20 committed (with MVCC_RETRIES=20; with 1 retry only 2 of 20 did), reservations follow approval order,
  no double reservation. It measured one burst (7.2 s for all 20), not a per-operation latency target.
- NFR-03 in G2 was sequential (Dispatch x100, p95 672 ms), which meets the 2 s target.
- NFR-03 concurrent (GF gf-02/gf-16, closure cl-19): 10 operations at once on one stock key, 10 rounds, each timed
  from the POST to committed and projected. Every type lands around p95 5.2-5.3 s. Same cause as in CT-X2: writes to
  one stock key conflict (MVCC_READ_CONFLICT) and only one per block commits, so the tenth waits for about ten blocks.
- Same environment for all: the local sandbox, one machine, Fabric test network with two endorsing peers. The results
  do not contradict each other: CT-X2 shows the concurrent writes stay correct; NFR-03 shows they are slow.

## E-04 fixed version

The E-04 sessions (volunteers 03..10) run on one frozen system:

- Code: branch gp2/closure; application code as at 527f56f (later commits add logs and docs only).
- Database: sandbox p00b after cl-14, dump p00b-e04-frozen-527f56f.dump, sha256
  8ebddaecff614f9906aa92cdd48a6e44518a0be174dfa7d9bbc227a066af6ed5 (kept outside the repo with the sandbox backups).
- Ledger: channel wethaq, height 2565 when the dump was taken; chaincode wethaq 1.6 sequence 6.
- Each participant's task ids are in cl-14. Participant 02's data was used by the independence check (GF gf-15).

This snapshot is the sandbox's own; it cannot be moved to the team's machines (a matching Fabric backup holds private
keys). The team installs from the runbook and prepares its own data with e04-prep.mjs (03..10 for E-04, 51..54 for
E-06). After the snapshot, cl-19 wrote on the same sandbox with an unused part (SP-091); no participant task data was
touched. A fresh dump was taken first: p00b-before-receive-supply.dump.

No E-04 or screen-reader result is recorded here: those sessions are run by the team.

## P-05 fix (after cl-20, Sara chose to fix rather than document)

GP1 /forecasts only received presentation and naming changes; no behaviour, data or route changed. `src/theme/a11y-contrast.css` darkens light-theme secondary text (and lightens two dark-theme labels) to at least 4.5:1, wraps the long data-source badge and narrows the header controls below 380 px. The three Forecasts tables are now focusable named regions. The role button's avatar initial is drawn by CSS and a space separates "DEMO ROLE" from the role, so the visible label is part of the accessible name ("Demo role: …", which GP1 tests rely on, is unchanged). The cl-20 dark-theme counts were partly taken mid colour transition; the real dark failures (sidebar year, bell count, filter heading) were confirmed with a settled page before the fix.
