# Readiness check and transport steps (KB-13, KB-16), 30 December 2026

Run by Claude on a cloud Linux computer, with a new, disposable Fabric network created by the installation guide from
commit `d62370f41dbdd9fe8f49f0286e2c20763c9dad72`. The team's network was not touched.

| Check | Result |
|---|---|
| Unit tests: dashboard | 98 passed |
| Unit tests: API | 383 passed, 11 skipped (they need Fabric or a separate database) |
| Guide steps 8 and 9 through the screens, on Fabric, with no page reload (`e2e-gp2/guide-cycle.spec.ts`) | 8 of 8 passed |
| Readiness with one part stopped or paused at a time (`readiness-drill.mjs`, output in `readiness-drill.txt`) | all passed |
| Scripted full cycle (`demo-env/fixtures/az-local.mjs`) on Fabric | 16 of 16 |
| `blockcheck.ts` | 63 blocks, 0 violations |
| `rebuild.ts` | 114 keys, 0 differences |

Before the fix, seen the same day: with `peer0.org2` or the orderer stopped, readiness said ready; and on the carrier page
three attempts at the next transport step were refused with 409 `IDEMPOTENCY_KEY_REUSED` until the page was reloaded.

Limits: each stop was done once, on one computer. The orderer check shows that the orderer answers a TLS connection, not
that it can order a block. A write that fails while `peer0.org2` is stopped still ends with the code `INTERNAL` (KB-14).
This is not the independent installation of WA-59.
