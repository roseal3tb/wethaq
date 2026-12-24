# Phase 2 validation on a disposable Fabric network (2026-12-24)

Hyperledger Fabric 2.5.12, D3 (Org1 and Org2 peers both endorse, Org3 and Org4 client-only), BatchTimeout 500 ms, built from
nothing in a throwaway cloud container with 4 CPUs. The team network was not reachable from it and was not touched. Code: commit
`56aa927` of branch `fix/gp2-fabric-projector`; chaincode identical to `main`. All data is synthetic.

| File | What it shows | Result |
|---|---|---|
| `00-isolation-and-network.txt` | isolation and ownership, network checks | all checks ok |
| `01-clean-seed.txt` | migrations and full seed; a second `seed --reset` on the same ledger | 48/48 shipments confirmed; the second is refused before any change |
| `02-fabric-integration.txt` | `fabric.integration.test.ts` | 9/9 |
| `03-az-fabric.txt` | A-to-Z workflow | 16/16 |
| `04-f02-fabric.txt` | F-02 request history read from Fabric | 22/22 |
| `05-f03-fabric.txt` | F-03 separation of duties | 9/9 |
| `06-gf-az-fabric.txt` | full acceptance scenario S0..S15 | 111/111. Two starts before it stopped at sign-in (rate limit), before any operation |
| `07-consistency.txt` | every block replayed and compared with PostgreSQL; checkpoint across a restart | 0 differences at 135 blocks and at 1,349 blocks |
| `08-nfr-gp1*` | `npm run nfr` | 31/31 |
| `09` to `11-nfr03-*` | NFR-03 workloads, 100 operations each | sequential and reads met; 10 concurrent on one stock key **not met** |
| `12-restore-collision-fabric.txt` | identifiers after restoring an older PostgreSQL backup, before and after the fix | before: 14 of 16 creations refused; after: 16 of 16 succeed |
| `12a-restore-collision-first-drill.txt` | the first drill, kept because it found the GP2 half of the defect | GP1 fixed, GP2 still refused at `d6c1ce2` |
| `13-forecast-fabric.txt` | item-level forecasts; which demand is synthetic | 2 runs succeeded |
| `14-checks.txt` | unit suites, type check, lint | 331 API tests and 179 chaincode tests passed |
| `laptop-phase2-summary.txt` | the laptop's own Phase-2 run, failures included | integration 2/9, NFR 16/24: see the closure record |
| `restore-drill-traffic.mjs` | the traffic used in the restore drill | |

Left out on purpose: `.env` files, passwords, tokens, keys, certificates and the API request logs.
