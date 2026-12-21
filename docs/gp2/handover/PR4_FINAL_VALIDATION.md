# PR 4 — final GP2 validation and evaluation freeze

21 Dec 2026 · Candidate, not merged. This is final hardening of the existing Wethaq project, not a feature expansion or a research paper.

## Starting point and changes

- Received Git archive main `bcd3abe4999cdcbf9cd47859462dd487b01f3a0a`, tree `95db9a1422d013ba7f40e457e02d1f4d6a314605`, 775 files: SHA-256 of archive `d6ecd6525ab77b4ac6e851105ec597fddb15fd2ed4c1206078895857ab3ca934`. The reconstructed Git index produced exactly this tree. The local import commit is synthetic, not a GitHub commit.
- F-02: native read-only composite-key range pagination; cap 100 raw keys per page, 2000 collected entries and 80 ledger evaluations per API read; empty pages advance by the peer bookmark, independently of the number of matching records. No new keys or writes. Explicit incomplete history warning. A read failure is not represented as complete.
- Accessibility: note and F-06 links keep the surrounding palette's foreground and have an underline in both themes. Tests exercise the links at 320 and 1440 px. Sidebar regression test waits for the actual computed canvas/topbar colors rather than the theme attribute alone. Sage sidebar, logo, navigation and theme palette unchanged.
- Corrected documentation (previous evidence and test results remain historical; the original E-04/E-06 protocols are unchanged).
- No migration, permissions, forecasting, or business rule changes beyond the previously merged F-03 and F-02. No team database or Fabric operation, nor production deployment.

## What was run on this candidate

The local executor uses Node 24.24.0, not the team's documented Node 22; dependency lockfiles match the supplied source. API tests use in-process PostgreSQL/PGlite with the local development ledger (not an external PostgreSQL 16 instance, not Fabric).

| Check | Result |
|---|---|
| Chaincode build and tests | 174 passed, including raw page traversal across 250 sparse rejection records, scope-bound bookmarks, and the 1000/1001 version boundary |
| API | 312 passed, 9 Fabric integration tests skipped; includes 6 new bounds/error tests |
| Frontend unit tests | 81 passed |
| Typecheck frontend / API | Pass |
| Production and live build | Pass |
| Caddy CSP and generated OpenAPI | Pass |
| Forecast model tests and analysis manifest | 11 passed; 6 manifest files match; exported results match the dashboard copy |
| Browser suite | **NOT VALIDATED:** local Chromium launcher could not find its binary (68 tests failed before launch); live suite could not start its tsx IPC server (EPERM); live test discovery succeeds |
| ESLint, Docker, PostgreSQL 16 migration/restore, real Fabric | **NOT RUN** in this executor; require CI/team environment |
| GitHub CI for PR 4 | **OPEN**, do not reuse the prior 14/14 |

These are checks on a local candidate; evidence awaits team review. Native range pagination is based on the documented inclusive Fabric range bookmark and tested via emulations, not on an actual peer in this round. Browser/axe results for the changes must be obtained before approval. Existing evidence from temporary Fabric ANY is not D3 network evidence.

## PR #52 verification and empty-range correction — 21 Dec 2026

The independently supplied verification archive (`Wethaq_PR4_verification_logs.zip`, SHA-256 `6269c6d50bd9197ab42bbee143d56debb372f8635d45426a407865c575065e53`) records the exact prior PR head `cb2c09a040de2bfd2d6beddd727b3beae2a984bf`, tree `8eede4e0b6ef4c0897f9b36cf0896c287e428623`. It is **historical evidence on that head only**.

| Check | Prior head |
|---|---|
| GitHub checks | 14/14 success in supplied log |
| UI / sage sidebar / live | 60 passed, 8 skipped / 5 passed, 5 skipped / 19 passed, 2 skipped |
| GP2 access checks | 9/9 gf-a11y, 1/1 ledger-history, 1/1 table-accessibility, with fixtures |
| Disposable real Fabric 2.5.12 D3 (LevelDB, history enabled) | **75/76**; empty committed range failed: shim returned no metadata |

Root cause: the actual Node fabric-shim handler only attaches query response metadata when the peer sends it; `QueryRecords` dereferenced `metadata.bookmark` unconditionally. The corrected interface allows omitted metadata. An empty **raw** range now ends normally with `items: [], scanned: 0, bookmark: null`. If raw rows exist but metadata is absent, the query fails explicitly (INVARIANT_VIOLATION) instead of silently claiming a complete history. Filtered empty pages with a real continuation are unaffected. The test stub and local ledger now emulate the missing-metadata response. No write path, schema, UI, or authorization change is introduced by this correction.

PR #52 remains OPEN until the **new exact head** passes all CI checks and the real D3 regression. Rerun the previous pagination checks on a fresh disposable D3 channel, and additionally check: no global rejection keys before any rejected operation; successful API history on such a channel; same-prefix cursor beyond the last raw row; normal continuation through filtered empty pages. This is not authorization to write to the team database or upgrade its network.

## Merge gate

1. Apply the reviewed patch only to the exact base tree above. Open a separate PR; no direct main changes.
2. Require all CI jobs (14 in the previous run) on the exact PR head. If main changes, update the branch and rerun all checks; pin merge to the verified head. Do not merge if checks fail or fail to run.
3. On an independent test install, run (Node 22, dependencies installed, Chrome/Chromium available):

```bash
npx playwright install chromium
npm run test:ui
npx playwright test -c playwright.config.ts e2e/sidebar-sage.spec.ts --project=desktop-1440 --repeat-each=5 --workers=1
npm run test:live
```

The live tests create synthetic data in their own memory API; do not point them at the team's database. The F-02 partial page UI assertion uses a controlled response solely to exercise warning/refresh. The rest of that test reads the configured ledger.

4. On a separate GP2 test install with seeded accounts, forecast fixtures and `DEMO_ROLE_SWITCH=false` (never a shared work database):
```bash
npm install --no-save @axe-core/playwright@4
npx playwright test -c playwright.gp2.config.ts e2e-gp2/gf-a11y.spec.ts
npx playwright test -c playwright.gp2.config.ts e2e-gp2/ledger-history.spec.ts
npx playwright test -c playwright.gp2.config.ts e2e-gp2/table-accessibility.spec.ts
```
Set GP2_PASSWORD in the shell privately. Ensure the GP2 test API is running, and do not run login-heavy suites in parallel. In particular a missing F-06 closable need or empty forecast is not proof of passing its UI; create the fixture on a disposable ledger. Save failed attempts and reruns separately. Verify the original three link findings and both themes, and repeat the GP1 sidebar test. The new direct axe coverage also opens the supplier/carrier filter notes.

5. **Before scheduling team upgrade**, validate native pagination on a disposable real Fabric 2.5.12 LevelDB network with history enabled and D3 endorsement. Confirm: pageSize 1 returns exactly the first row, next cursor resumes with no duplicate or missed rows; on rejection records follow empty filtered pages until a later matching record, and compare across page sizes; test exact last page, empty range, invalid and cross-ref cursor, both scope and correctness. See `F02_FABRIC_HISTORY.md`. Do not apply direct world-state alterations to the team network. Use valid synthetic operations for fixtures. A non-advancing or out-of-range peer cursor is an explicit failure. No claim of Fabric correctness until these tests succeed.
6. After successful validation and team review, merge pinned to the tested head; record tree equality on the resulting main.

## After merge — not automatically authorized

- Fresh installation: use the final SHA and the Runbook, never reset an existing ledger with unbacked evidence. Existing team network: use the coordinated F-03/F-02/PR 4 procedure in `F03_UPGRADE_PROCEDURE.md`, with synchronized verified backups, migration 018 if needed, and one upgrade sequence containing the final code. Do not reuse the temporary network or upload keys.
- Follow all F-03 and F-02 behavioral checks on D3, authorization suite (role switch disabled), A–Z, blockcheck/rebuild, and post-upgrade tests in the Runbook. Record the SHA, tree, sequence, environment, settings, and logs. Test GP1/GP2 isolation; if existing demo accounts have not been repaired, perform the approved dry-run and repair only under the coordinated maintenance procedure. Do not retroactively mark older proofs as results on this SHA.
- Rehearse the complete participant task set once with synthetic fixtures, no scores, before real sessions. Use distinct data sets (E-04 03–10, E-06 51–54) according to the kits. Freeze exact commit/tree, chaincode sequence, environment and matching database/Fabric snapshots. E-04 volunteers and scores, manual keyboard/screen reader E-06, and any installation of the final release on another machine remain OPEN until performed.
- Verify permissions and demo data; preserve approved UI. Record a backup A–Z video and rehearse on the presentation machine.
- GF is OPEN; G1 five-step condition and NFR-04 depend on actual E-04 results; FR-SC-02, FR-BC-02, FR-BC-01, FR-AU-01 remain partial pending Fabric verification. No blanket WCAG AA, production, decentralization, or proven security claim. NFR-03 concurrent latency is not met and is an accepted known limit; D-01 remains open. The source of synthetic domain policies remains a team/supervisor validation task, not a new feature.
