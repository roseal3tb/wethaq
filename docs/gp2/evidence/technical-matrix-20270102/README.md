# Technical evidence matrices — 2 January 2027

- [`requirements.csv`](requirements.csv): the 64 requirements (59 functional, 5 non-functional) of baseline V1.3.
- [`findings.csv`](findings.csv): the 69 audit findings, WA-01 to WA-69.

Each row has the expected behaviour, source file and symbol, tests, commit, run link, outcome, limitation and status. The commit and run links are in [`run.json`](run.json).

**The historical records are unchanged.** `RTM_FINAL.csv` still says 48 of 59 functional and 0 of 5 non-functional verified, and `AUDIT_CLOSURE_2026-12-27.csv` still says 20 closed, 44 open and 5 waiting for people. Their values stand in the last column of each matrix. The new statuses are a technical proposal about `main`. The team's computer runs the same application and contract since 2 January 2027 ([record](../mac-upgrade-c2859b8-20270102/README.md)), but the scenario tests behind the statuses ran on disposable networks, not there.

## Counts

| | Verified | Partial | Missing | Blocked | Other |
|---|---|---|---|---|---|
| Functional (59) | 51 | 5 | 3 | 0 | 0 |
| Non-functional (5) | 1 | 3 | 0 | 1 | 0 |
| Findings (69), status of the remedy | 26 | 5 | 32 | 5 | 1 not applicable |

Why 51 and not 48: FR-BC-02, FR-SC-02 and FR-SC-04 depended on WA-01 and WA-08, which are fixed on `main` and tested on Fabric. NFR-01
missed the same two fixes and a refusal sweep on the current version, which now runs in CI. That makes 52 of 64 proposed. FR-AI-05 was proposed
for a few hours and is partial again: the independent review asked for a check against the exact criterion, and it is not met to the letter. The report must keep 48 of 64 until the team accepts this.
The independent review of the upgrade recommends accepting the four rows. It treats NFR-03 as a separate decision, so NFR-03 is not in the 52.
The historical 48 + 4 + 2 + 2 + 3 = 59 functional rows became 51 + 5 + 3.

## How to read a status

| Status | Meaning here |
|---|---|
| Verified | A test or run on the named commit shows the behaviour. For findings closed in December: the evidence of the closure register stands, and only what CI repeats was repeated now |
| Implemented but unverified | Code exists, no fitting test |
| Partial | Part of the criterion is met; the limitation says which part is not |
| Missing | Not built, or a finding whose cause is unchanged. Most of these were accepted as known limits |
| Blocked | Needs people |
| Not applicable | Not a defect |

A status is written by hand. [`matrix.py`](matrix.py) builds the tables and stops if an id is missing, a symbol is not in its file, a named test does not exist, or a scenario step does not exist. It does not decide whether a test is good enough: that is the reviewer's question.
