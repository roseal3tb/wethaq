# WETHAQ: A Permissioned-Blockchain Platform for Traceable Spare-Parts Requests, Procurement and Demand Forecasting

**Graduation Project II — Release document (complete draft)**
King Saud University, College of Computer and Information Sciences, Department of Information Technology

> Draft status. The scientific and technical content is complete and reconciled with the implementation on `main`
> (see Appendix A for the exact source version). University formatting (cover page, declarations, page numbering,
> table of figures) waits for the official template. Sections marked **[PENDING]** depend on activities that have
> not happened yet (volunteer usability sessions, manual screen-reader checks, domain-specialist validation) and must
> be completed with real results only.

---

## Abstract

Central supply organisations that serve many operational units often run requests through telephone calls, paper and
spreadsheets. Units cannot see the status of their requests, approvers do not see eligibility, quota or history in one
place, shortages are discovered late, and whoever administers the central database can change the record of what
happened. WETHAQ is a web platform that turns the full loop — from a unit's request, through management approval,
stock reservation, procurement, supplier fulfilment and delivery, to receipt confirmed by the receiving unit — into a
sequence of transactions on a permissioned Hyperledger Fabric network whose endorsement policy requires the peers of
two organisations, which the prototype runs on one host. Business rules (roles, separation of duties, quotas, atomic reservation, first-in-first-out
allocation, quantity invariants, serial matching) are enforced by the smart contract, and business rejections are
committed with the rule that failed. A forecasting service estimates approved demand per part from the platform's own
history and raises shortage alerts with a recommended quantity; a person always converts, approves and orders.

The prototype implements 56 of 59 functional requirements, two of them partly (three low-priority requirements are
deferred by documented scope), across four portals and nine roles; an adversarial audit found three requirements that the
implementation contradicts in part, and Appendix B states where. Evaluation on a local Fabric network shows sequential write
latency at the 95th percentile of about 0.6 s (target ≤ 2 s) and read latency below 50 ms, but ten concurrent writes
on the same stock record reach 5 s because each block can validate only one of them; we explain this cost and report
it as unmet rather than relax the consistency guarantees. Against a centralized baseline with identical rules, the
Fabric design detected a consistent rewrite of history by a database administrator that the baseline could not
detect, at the cost of roughly tenfold write latency. On 5,000 intermittent spare-parts series (public historical Royal Air Force data),
walk-forward evaluation shows the deployed method slightly better than naive forecasting on RMSSE and worse on MASE; we argue
why error metrics alone cannot select an inventory policy. Usability and domain validation remain to be performed.

**Keywords:** Hyperledger Fabric; permissioned blockchain; supply chain traceability; separation of duties;
intermittent demand forecasting; spare parts; tamper evidence.

---

## 1. Introduction

### 1.1 Background and motivation
A central warehouse that supplies spare parts to many units sits between three groups with different interests: the
units that need parts quickly, the management that must control consumption against allowances, and the suppliers
and carriers that fulfil orders. When the process is run by phone and spreadsheets, three problems follow. First,
nobody outside the warehouse can see where a request is. Second, decisions are made without the facts they depend on
(is this part authorised for this unit, how much of the monthly allowance is left, was the same part requested last
week). Third, the record is only as trustworthy as the person who controls it: an administrator can alter quantities
or approvals after the fact without leaving a trace.

The project supervisor framed the problem as a story to be told "from A to Z": where a request comes from, who raises
it and through which screen, who approves it and why, what happens when the warehouse does not have the part, how the
supplier is involved, how delivery and receipt are verified, how the requester follows the status, and where
blockchain adds value if only one party uses the system (Appendix C maps each of these questions to the design).

### 1.2 Problem statement
How can a central supply organisation give each participant — requesting unit, management, warehouse, procurement,
supplier and carrier — a shared, verifiable record of every step of a spare-parts request, enforce the organisation's
rules at the point of record rather than by convention, and anticipate shortages early enough to order in time,
without letting any single administrator rewrite what happened and without delegating procurement decisions to an
algorithm? Section 8.2 states how far a prototype on one host can answer this question.

### 1.3 Objectives
1. Implement the complete request-to-receipt loop across separate portals for units, operations, suppliers and
   carriers, with status visible to the requester at every step (FR-RQ, FR-IN, FR-PR, FR-DL groups).
2. Enforce roles, separation of duties, state transitions, idempotency and quantity invariants in the smart contract,
   not only in the application (FR-BC-02, FR-SC-02), and record business rejections on the ledger (FR-BC-03).
3. Provide a decision-support forecast of approved demand per part, with shortage alerts and a recommended quantity
   that a person may accept or change (FR-AI-01..09), and evaluate the forecasting method with walk-forward
   validation against standard intermittent-demand baselines (FR-AI-06).
4. Measure write and read latency against the targets of NFR-03, and compare the design with a centralized baseline
   under a stated insider threat model (evaluation E-08).
5. Document precisely what is and is not guaranteed: which rules are on-chain, where the trust boundaries are, and
   which results are pending.

### 1.4 Scope
In scope: requests, eligibility and monthly quotas, approval, reservation and allocation, purchase needs, purchase
orders, supplier shipments with serial numbers, warehouse receipt with discrepancies, outbound delivery, receipt
confirmation, closure, audit and verification, forecasting and alerts, account administration.
Out of scope: payments and contracts, IoT sensing, integration with external ERP systems, classified or current
operational military data, and production deployment. Three low-priority (Could) requirements are deferred: stock-count
adjustments (FR-IN-08), internal returns (FR-DL-11) and advanced audit reports (FR-AU-02).

### 1.5 Contributions
- A working multi-portal prototype in which every state change of a supply request in the GP2 portals is a Fabric
  transaction endorsed by the peers of two organisations (both operated by the team on one host), with the quantity, state
  and role rules enforced by the chaincode and business rejections committed with their rule.
- A design that separates decision support (forecasting, alerts, recommended quantities) from authorisation
  (management decides needs; procurement issues orders), enforced in the code paths and tested.
- An evaluation that reports unfavourable results alongside favourable ones: concurrent-write latency above target
  with its measured cause, and forecasting accuracy that does not beat simple baselines on every metric.

### 1.6 Report organisation
Section 2 gives the background; Section 3 reviews related work; Section 4 covers methodology and requirements;
Section 5 the design; Section 6 the implementation; Section 7 testing and evaluation; Section 8 discusses results and
limitations; Section 9 concludes. Appendices hold the source version, the requirements traceability matrix, the
supervisor mapping, the evaluation instruments and the diagrams.

---

## 2. Background

### 2.1 Permissioned blockchains and Hyperledger Fabric
A blockchain is an append-only ledger replicated across nodes, where each block commits to the previous one by a
cryptographic hash. In a permissioned blockchain, participants are known organisations with certified identities,
which allows conventional crash- or Byzantine-fault-tolerant ordering instead of proof-of-work. Hyperledger Fabric
[1] is a permissioned platform built around an *execute–order–validate* architecture: a client asks endorsing peers to
simulate a transaction against their current state, producing a read set and a write set signed by each peer; an
ordering service sequences endorsed transactions into blocks; every peer then validates each transaction in the block
— checking that it satisfies the endorsement policy and that every key it read still has the version it read (the
multi-version concurrency control, or MVCC, check) — before applying its writes. A transaction that fails the MVCC
check is marked invalid and changes nothing; the client may retry it against the new state.

Identities are issued by each organisation's certificate authority and grouped in a Membership Service Provider
(MSP). Certificates can carry attributes (for example a role) that the chaincode reads. An *endorsement policy*
states which organisations' peers must sign a transaction; WETHAQ uses `AND('Org1MSP.peer','Org2MSP.peer')`, so no
write is valid unless both the central organisation's peer and the units' organisation's peer endorse it. Fabric also
keeps a history database that returns every committed version of a key, which WETHAQ uses for its ledger-history view.

### 2.2 Separation of duties
Separation of duties requires that conflicting steps of a process be performed by different people, so that no single
person can both initiate and approve an action [2]. In WETHAQ the conflicting pairs include: submitting and approving
the same request; raising and approving the same purchase need (with a documented exception for needs the system
raises from a shortage, DBC-33); approving a need and issuing its purchase order; dispatching and confirming receipt of
the same shipment; and raising and resolving the same discrepancy.

### 2.3 Intermittent demand forecasting
Spare-parts demand is typically *intermittent*: many periods have zero demand and non-zero demands vary in size.
Croston's method [3] forecasts the size of non-zero demands and the interval between them separately with exponential
smoothing; Syntetos and Boylan showed it is biased and proposed a corrected estimator (SBA) [4]; Teunter, Syntetos and
Babai proposed TSB, which updates the demand probability every period and reacts to obsolescence [5]. Simple
exponential smoothing (SES), moving averages and the naive forecast remain standard baselines. Because percentage
errors are undefined on zero demand, scaled errors such as MASE [6] and RMSSE (used in the M5 competition [7]) are
preferred. A known caveat is that on highly intermittent series these metrics can favour forecasts close to zero,
which would never trigger replenishment; forecast accuracy and the stock-control consequences of a forecast must be
evaluated separately [8], [9].

---

## 3. Related Work

### 3.1 Blockchain in supply chains
Commercial platforms such as IBM Food Trust (built on Hyperledger Fabric) and research prototypes record product
movements on a ledger for traceability. Two recent KSU graduation projects are directly relevant as benchmarks.
*Farm-to-Fork* [10] tracks food shipments on a private Ethereum network with IoT temperature sensing and smart
contracts that reject shipments outside temperature limits. *TrustDose* [11] manages prescriptions and the delivery
of sensitive medicines with smart contracts and IoT monitoring. Both demonstrate end-to-end flows and evaluate with
user acceptance testing and a table of quality attributes.

### 3.2 Comparison

| Aspect | Farm-to-Fork [10] | TrustDose [11] | WETHAQ |
|---|---|---|---|
| Platform | Private Ethereum (Ganache, MetaMask) | Ethereum toolchain (Solidity, Truffle) | Hyperledger Fabric 2.5, two endorsing organisations |
| Main flow | Manufacturer → distributor → retailer orders | Prescription → pharmacy → delivery → patient | Unit request → approval → stock/procurement → supplier → delivery → receipt |
| Rules on chain | Temperature thresholds, order status | Prescription validation, delivery status | Roles, SoD, quotas, reservation, FIFO, invariants, serials, committed rejections |
| Eligibility / allowances | — | Duplicate/unauthorised prescription checks | Per unit × part authorisation and monthly quota |
| Procurement | — | — | Purchase needs, orders, supplier portal |
| Forecasting | — | — | Intermittent-demand forecast, alerts, recommended quantity, cold start |
| Performance evaluation | 5 users, response time per transaction (target ≤ 60 s) | User acceptance and NFR tests | n ≥ 100 per write type, p50/p95/max, MVCC ratio, concurrent load |
| Comparison with centralized design | Argued | Argued | Measured (same API with a database-backed ledger, same attack) |

### 3.3 Gap addressed
The benchmarks show traceability of goods; they do not address *who may request what, how much, and who must approve
it*, nor the link between shortage and procurement, nor demand anticipation. WETHAQ's contribution is the
rule-enforced request loop with procurement and forecasting, and an evaluation that measures the cost of the ledger
rather than assuming its benefit.

---

## 4. Methodology and Requirements Engineering

### 4.1 Development approach
GP2 was built in six phases (P0 foundations; P1 request and approval; P2 stock and dispatch; P3 procurement and
supplier; P4 delivery and receipt; P5 forecasting), each closed by a gate with automated tests and an evidence log
(`docs/gp2/evidence/phases`). Design documents were written before code (requirements baseline V1.3, system
architecture V1.3, database design V1.2, chaincode design V1.2, API design V1.1, UI/UX design V1) and reconciled by a
consistency patch (FDP-01..FDP-12). Every change reached `main` through a pull request whose continuous-integration
pipeline (14 jobs: type checking, unit and API tests, chaincode tests, migrations on PostgreSQL 16 with dump and
restore, Docker builds, browser tests of the GP1 dashboard at four screen sizes, dependency audits, secret scanning) had to pass.

### 4.2 Sources of requirements
Requirements come from (a) the supervisor's review meeting (explicit questions and concerns, Appendix C), (b) the
GP1 proposal and its stakeholder analysis, (c) design decisions taken by the team and recorded with their rationale
(DD), and (d) research evidence for forecasting and security (SR). The team did not have access to a domain
specialist during GP2; policy values such as quotas, repeat-request windows and approval levels are therefore
synthetic and are listed as assumptions to validate (Appendix D, domain-validation instrument). **[PENDING]** Domain-specialist validation (D-01).

### 4.3 Requirements baseline
The authoritative baseline (`docs/gp2/design/Proposed_Requirements_Baseline_V1.3.md`) contains 59 functional
requirements in eight groups — request and approval (FR-RQ, 13), inventory (FR-IN, 8), procurement (FR-PR, 8),
delivery and receipt (FR-DL, 11), forecasting (FR-AI, 9), security (FR-SC, 4), blockchain (FR-BC, 4) and audit
(FR-AU, 2) — and five non-functional requirements: security and separation of duties (NFR-01), integrity and
traceability (NFR-02), performance (NFR-03), usability (NFR-04) and reproducibility (NFR-05). Each has a MoSCoW
priority, a source and an acceptance criterion. Appendix B gives the traceability matrix with the implementation and
the evidence for every requirement.

### 4.4 Business process
The process has a reactive loop driven by unit requests and a proactive loop driven by forecasts (Figure 4,
`diagrams/04-business-process.mmd`):

1. A requester submits a request for a part: quantity, priority, a reason code and a written justification of at least
   15 characters. Only parts authorised for the unit are offered; the chaincode checks the authorisation and its
   validity period again.
2. Management reviews the request with the unit's remaining monthly quota, its recent requests for the same part, a
   repeat-request warning (same part within a configurable window) and the result of every rule, then approves the
   full or a reduced quantity (a reduction needs a reason) or rejects with a reason. A manager cannot approve a request
   they submitted.
3. On approval the chaincode reserves `min(approved, available)` atomically, unless older approvals are still waiting
   for the same part, in which case the new one waits behind them. Any shortfall raises a purchase need linked to the
   request.
4. Management decides the purchase need; Procurement — a different role — issues a purchase order to a supplier.
5. The supplier accepts the order on its delivery date, offers another date with a reason, or declines with a reason. Only
   Procurement changes the date: when it approves an offer, the order takes the offered date and is accepted; when it
   refuses, the order stays open on its own date. The date of an accepted order is visible on the linked requests. The
   supplier then ships, listing serial numbers for serialised parts.
6. The warehouse receives the shipment, recording damaged or missing units as discrepancies; accepted stock is
   allocated to waiting requests in approval order (first-in-first-out by committed approval sequence).
7. The warehouse dispatches reserved stock, possibly in several shipments, and assigns a carrier, who records pick-up,
   transit and delivery. Delivery by the carrier is not receipt.
8. Only the receiving unit confirms receipt; shortages, damage and serial mismatches are recorded and resolved
   (found, reissued, or settled by management). The request closes automatically when every quantity is settled.

In the proactive loop, the forecast service computes monthly forecasts of approved demand per part. The API's alert
evaluator compares each part's inventory position with the expected demand during the supplier lead time and raises
a shortage alert with a recommended quantity. The warehouse may convert an alert, once, into a purchase need, which
then follows steps 4–6. The forecast never approves or orders anything.

### 4.5 Roles and visibility
Nine roles in four portals: Requester and Receiver (unit portal); Management, Warehouse, Procurement, Auditor and
Admin (operations portal); Supplier (supplier portal); Delivery (carrier portal). Visibility follows the role (matrix in
the requirements baseline): a unit sees its own requests; a supplier sees its own orders and shipments, not the requests behind them; a carrier
sees destinations and quantities, not requests, serials or reasons; the auditor reads everything and writes nothing;
the admin manages accounts and roles but cannot change its own roles, quotas or operational data. In the current version
Procurement and Warehouse can read all requests; the matrix limits them further.

---

## 5. System Design

### 5.1 Architecture
WETHAQ has five components (Figure 2, `diagrams/02-architecture.mmd`): React portals; an API server (Node.js,
Express) that authenticates users, checks roles and scope, prepares ledger operations and projects committed blocks
into PostgreSQL; a PostgreSQL database holding the queryable projection of ledger state and off-chain content
(reason texts, serial lists, forecast records); a Hyperledger Fabric network running the `WethaqSupply` chaincode; and
a forecasting service in Python with its own restricted database role.

The ledger is the system of record for state transitions. The ledger-derived tables of PostgreSQL can be recreated by
replaying the blocks, and are compared with them: a "blockcheck" replays every block and verifies invariants, and a
consistency command reports any edited column (quantities, statuses, persons, dates, priority) of the twelve tables that
mirror ledger objects, and any row that the ledger does not have. The Verify button does the same for one request and
compares its reason text with the hash on the ledger. Other off-chain content also has a hash on the ledger, which makes an
edit provable, but no program compares it yet (§8.2). Reason texts, readable serial numbers, the audit log, forecasts and
accounts exist only in PostgreSQL and need their own backup.

### 5.2 Blockchain design
**Organisations and identities** (Figure 3). Org1 is the central organisation (management, warehouse, procurement,
reconciler and auditor identities); Org2 represents the units (a requester and a receiver identity per unit, with a
`wq.unit` attribute); Org3 the suppliers and Org4 the carriers (client identities only). Org1 and Org2 run endorsing
peers; the endorsement and lifecycle-endorsement policies are `AND('Org1MSP.peer','Org2MSP.peer')`.

**Trust boundary.** The Fabric identities are role identities held by the WETHAQ API gateway, not personal keys of
employees. The gateway authenticates the employee and passes an `actorId` that the chaincode uses for
separation-of-duties checks. The chaincode independently enforces the organisation, role attribute and scope of the
signing identity, so a purchase order cannot be issued with a unit identity. The gateway holds the identities of all
roles, however, so a compromised gateway could act in any role and name any employee. Per-employee non-repudiation is
therefore not claimed. For the same reason the contract does not show that two different people acted: it guarantees that
the employee identifiers it receives for two conflicting steps are different.

**Chaincode rules.** Each function checks the caller's MSP and role, the allowed state transition, idempotency (an
operation identifier is recorded once and a replay returns the original outcome), separation of duties, and the
quantity invariants (for example reserved ≤ on hand, and the order and need balance rules PO-INV-1 and PN-INV-1). A business
rejection (over quota, part not authorised, need no longer required) is committed as a transaction with its rule, so
the refusal is itself part of the history; malformed input is refused without a transaction.

**Concurrency.** All writes that change a part's stock read and write the same stock key, which is what makes
reservation atomic: two approvals racing for the last units cannot both succeed, because the second fails Fabric's
MVCC validation and is retried against the new state. The cost of this design under contention is analysed in §7.4.

**History.** Chaincode read functions return the committed versions of a record (Fabric history database) and the
committed and rejected operations that refer to it, with native pagination over composite keys and strict cursor
validation (F-02).

### 5.3 Database design
PostgreSQL 16 holds three kinds of tables (Figure 8, `diagrams/08-erd.mmd`): typed projections of ledger state
(requests, needs, orders, shipments, stock, policies), each row carrying the block and transaction index it came from;
operational tables of the API (operations and their attempts, idempotency, sessions, audit log); and forecasting
tables (runs, values, manual estimates, alerts). Integrity rules live in the database too: the audit log and the
manual-estimate history are append-only by trigger; check constraints bound quantities; dedicated roles for the API
(`wq_app`), the projector (`wq_projector`) and the forecast service (`wq_forecast`, which can read its inputs and write
only its two tables) are defined and tested in the schema. In the prototype the processes still connect with the owner
account, and only the forecast service switches to its restricted role. Twenty-two ordered migrations create the schema;
each runs in its own transaction.

### 5.4 Forecasting design
The service forecasts approved quantity per part per month (not deliveries), from the platform's own records. For
each in-scope part it chooses a regime (Figure 9): *established* (six or more months of own history: SES, or SBA
when the average inter-demand interval is at least 1.32); *warm-up* (one to five months: a blend of the part's own
estimate and its group's mean with weight α = min(1, k/N)^γ); *cold start* (no history: the mean of parts with the
same demand class and criticality); and, when no such group exists, a *documented manual estimate* entered by the
warehouse or procurement with a lowest and highest likely value and a written basis. A part with none of these gets no
forecast — never a zero. Ranges are a heuristic band (1.645 × residual or group spread); their empirical coverage has
not been measured, so they are labelled "estimated range", not a 90% prediction interval. Each run's values are hashed
(SHA-256 over a canonical text). The run page computes the hash again and compares it with the one stored beside the run, and
the ledger carries the hash when an alert becomes a purchase need; the two are not compared automatically (§8.2). Each part's series starts at its own first recorded demand, and SBA starts from the part's
own mean interval; α is fixed at 0.1, and the choice between SES and SBA uses the interval between demands only, not how
much their size varies.

Runs are owned by the worker that claims them through a session-level PostgreSQL advisory lock, released by the server
when the worker's connection ends; a run whose owner has gone is marked failed on the next pass, and only the owning
session can write a run's values and final state.

### 5.5 Security design
Authentication uses bcrypt password hashes (new passwords limited to bcrypt's 72-byte input) and signed tokens bound
to a portal and to the account's session version; any change of roles, scope, portal or status increments the session
version in the database, which ends existing tokens. Every route checks the role and the scope (another unit's request
returns "not found", so its existence is not disclosed). Sign-in is rate-limited. Separation of duties is checked in
both the API and the chaincode. The Admin role cannot grant itself roles or act operationally. An administrator does,
however, create accounts and receive their first password, so a dishonest administrator could act through another account;
such changes are recorded in the permission log that the auditor reads. A second approval for privileged accounts is
future work.

### 5.6 User interface design
The portals follow one design system with light and dark themes, keyboard-reachable navigation, captions and scope
attributes on tables, and explicit status, loading, empty and error states (Section 6.3 and Appendix E).

---

## 6. Implementation

### 6.1 Technology stack
| Layer | Technology | Location in the repository |
|---|---|---|
| Web portals | React, TypeScript, Vite | `src/gp2` |
| API and projector | Node.js 22, Express, `pg`, Fabric Gateway SDK | `wethaq-api` |
| Smart contract | TypeScript chaincode (`fabric-contract-api`), contract `WethaqSupply` | `chaincode/shipment` |
| Ledger | Hyperledger Fabric 2.5, etcdraft orderer, LevelDB state, history database | `fabric/` |
| Database | PostgreSQL 16, 22 migrations | `wethaq-api/migrations` |
| Forecasting | Python 3, standard library + `psycopg` | `forecast-service` |
| Offline evaluation | Python (pandas, scikit-learn) with a checksum manifest | `analysis/` |
| Tests | Vitest, Playwright with axe-core, Python `unittest` | `wethaq-api/test`, `chaincode/shipment/test`, `tests`, `e2e*`, `forecast-service/tests` |

### 6.2 Writing to the ledger reliably
A user action is stored first as an *operation* in PostgreSQL with its idempotency key and frozen ledger arguments
(Figure 6, `diagrams/06-seq-approval.mmd`). The API then prepares a transaction with the role identity, collects
endorsements from both peers, submits it to the orderer and waits for its commit status within a configurable window.
If the status arrives, the operation is marked committed or rejected and the projector applies the block; if not, the
user receives "in progress" and a background Resumer follows the operation up. An MVCC conflict triggers a new attempt
with the same arguments and a new transaction id, up to a limit. Because the chaincode records each operation
identifier, a retried or replayed operation can never apply twice. Operations left without outcome (for example after
a crash) can be voided by management, and a reconciliation view shows anything still uncertain.

### 6.3 User interfaces
Each portal is a separate sign-in with its own role checks. Key screens: the unit's new-request form (only authorised
parts, reason codes, live character count) and request detail (status, requested/approved/reserved/received
quantities, expected date, history); management's review screen (quota, history, repeat warning, rule results);
warehouse inventory, receiving and dispatch; procurement needs and orders; supplier orders and shipments with serial
entry; carrier assignments; receipt confirmation with discrepancy capture; auditor verification and ledger history;
forecasts, runs, alerts and the manual-estimate panel; account administration. Screenshots for the final document
should be taken from the release build after the post-merge changes (Appendix E lists the screens).

### 6.4 Notable implementation decisions
- **FIFO by committed approval sequence (FDP-12).** Waiting requests are keyed by a fixed-width sequence assigned at
  approval, so allocation order cannot depend on clock skew between peers.
- **Capped allocation.** One transaction allocates at most a configured number of waiting requests; when more remain,
  the API queues a continuation, keeping transactions small and their read sets bounded.
- **Serials never on the ledger.** The ledger stores salted serial identifiers and hashes; the readable serial list
  stays off-chain.
- **Forecast run ownership.** Advisory-lock ownership with fencing by `claimed_by` and server-side keepalives
  (§5.4); runs claimed by workers older than migration 019 are left for an operator.
- **Manual estimates are append-only.** Revisions add rows; the latest applies; the history and the author remain.

---

## 7. Testing and Evaluation

### 7.1 Testing strategy
Testing is layered, and each layer answers a different question. *Unit and property tests* of the chaincode (186
tests, including seeded random sequences that check every invariant after each step) show that the rules hold in the
contract code. *API tests* (375 run without a Fabric network; 9 more need one and 2 a separate PostgreSQL server; in-process PostgreSQL with the same
chaincode run in-process as a local ledger) show that routes, roles, scope, idempotency and projections behave. *Forecasting tests* cover the model and, against a
real PostgreSQL, the ownership and crash-recovery protocol. *Browser tests* (Playwright): the GP1 dashboard at four screen
sizes and a small live set run in continuous integration; the broader portal suite (59 tests, with axe-core accessibility scans
in light and dark themes) runs against a prepared environment. From 1 January 2027, the eight guide-cycle browser tests and the separate A–Z acceptance scenario run on disposable Fabric runners when their respective workflow changes (and on manual dispatch). The rest of the portal suite is not automatically run on every PR. *Integration runs on Fabric* (a full
A-to-Z scenario, the ledger-history checks, performance runs) show that the same behaviour holds when every write is
endorsed, ordered and validated by a real Fabric network. Passing an inner layer is not evidence for an outer one:
a local-ledger API test does not show that Fabric validation succeeds, and none of the automated layers replaces
usability sessions with people.

### 7.2 Functional verification
| Evidence | Environment | Result |
|---|---|---|
| Chaincode tests | Node, source at `main` | 186/186 |
| API tests | PGlite + local ledger, 27 Dec 2026 | 375 passed, 11 skipped (9 need Fabric, see the next row; 2 need a separate PostgreSQL server) |
| Delivery date offered by the supplier and decided by Procurement (contract 1.3) | disposable Fabric 2.5.12, synthetic data, 27 Dec 2026 | 31/31 steps, including an old decision that names an earlier offer of the same date (refused) and a decision made at the same moment as the supplier's answer (exactly one recorded); 8/8 checks in the browser |
| API integration tests on Fabric | disposable Fabric 2.5.12, D3 (24 Dec 2026) | 9/9 |
| Forecast service tests | PostgreSQL 16 | 26 (model 14, recovery 12) |
| GP1 browser end-to-end (CI) | Chromium, four screen sizes | all jobs passed on the merged head |
| GP2 portal browser specs | scratch install with synthetic data, local ledger, 27 Dec 2026 | 55 of 59 passed. The other 4 need data that was not prepared (two stuck operations, a request with two linked orders, a request of a second unit). Two contrast scans failed twice when they ran during a page transition and passed with animations reduced; one test first failed because its account was missing from the test database |
| Ledger history (F-02) | disposable Fabric 2.5.12, D3, chaincode from `main` | 82/82 checks; 22/22 in the 24 Dec re-run |
| Separation of duties (F-03) | disposable Fabric 2.5.12, D3 (24 Dec 2026) | 9/9 |
| Ledger replay against PostgreSQL | disposable Fabric 2.5.12, D3 (24 Dec 2026) | 0 differences over 1,349 blocks |
| New objects after restoring an older PostgreSQL backup | disposable Fabric 2.5.12, D3 (24 Dec 2026) | defect found and fixed: 2 of 16 succeeded before, 16 of 16 after (all accounts existed in the backup) |
| Restoring a backup that lacks a later account | PGlite + local ledger; disposable Fabric 2.5.12; a copy of the recovered network's database, all 27 Dec 2026 | defect found and fixed: before, the unknown account stopped the projection (on the copy at block 78 of 344, while the readiness check said healthy); now it reaches the last block with a marked placeholder and the screens show "Unknown account" |
| Restoring a backup that lacks a later part | copies on the recovered network and on disposable Fabric 2.5.12, 27 Dec 2026 | not fixed, a known limit (§8.2): the projection stops at the first block that names the part. The stop is reported with 503, and after the parts are put back the projection reaches the last block with 0 differences |
| Going on after a stop, once its cause is gone | copies on the recovered network and on disposable Fabric 2.5.12, 27 Dec 2026 | defect found and fixed (WA-69): `2010bf5` had not gone on after two minutes in 2 of 4 runs, because the projector waited for a lock of its own; `207eb47` went on in 6 of 6 runs within 5 s, and on the recovered network without a restart |
| A-to-Z scenario on Fabric | disposable Fabric 2.5.12, D3, chaincode from `main` | see §7.3 |
| GP2 browser guide and offline repair (1 Jan 2027) | fresh Fabric, PostgreSQL 16, synthetic data; PR #97 checkout `61eeed8` | 8/8 browser tests; 46 blocks, 27 record checks, 0 violations; 0 ledger and typed-table differences; one stock row deliberately edited and repaired on a restored database copy, original unchanged |
| Full GP2 A–Z acceptance (1 Jan 2027) | separate fresh Fabric, PostgreSQL 16, Python 3.14.4, synthetic data; PR #98 checkout `726e1d1` | 112 checks passed, 0 failed; 85 blocks, 495 record checks, 0 violations; 0 ledger and typed-table differences; offline repair dry run passed |
| GP2 browser partial receipts (1 Jan 2027) | fresh isolated Fabric; PR #100 checkout `0946cc0` | 8/8 including two sequential receipts without reload; 47 blocks, 49 keys, zero differences; copy-only repair succeeded |
| GP2 A–Z plus private request commitments (1 Jan 2027) | fresh isolated Fabric; PR #101 checkout `052e96c` | 120 PASS, 0 FAIL (eight new privacy checks); 85 blocks, 205 keys, 0 ledger/typed differences; bounded nonce and request-plaintext checks |
| GP2 peer failure and recovery (1 Jan 2027) | fresh isolated Fabric; PR #102 checkout `dacc534` | 8/8 browser, 7/7 peer fault checks; 48 blocks, 53 keys, zero differences; one-row copy repair passed |
| Four isolated GP2 portal containers (1 Jan 2027) | fresh Docker Compose lab, Fabric, PostgreSQL; PR #104 checkout `311a7d3` | 44 PASS, 0 FAIL; 16 VALID committed attempts (blocks 9–24); separate identity mounts and JWTs; 4×4 boundary matrix and full procurement/fulfillment reconciliation; shared DB/gateway |
| Unauthorised calls (historical) | Fabric / API | 204/204 chaincode calls and 581/581 API calls refused |
| Tampering (historical) | Fabric + PostgreSQL | 7/7 tampering cases detected; 0 violations over 2,349 blocks |
| Tampering, every column of the twelve projected tables | versions `2010bf5` and `207eb47` against `b7d1fb6`, on databases filled from the blocks of a disposable Fabric 2.5.12 network and of the recovered network, 27 Dec 2026 | 189 columns edited one at a time: 189 found by the new versions, 94 by `b7d1fb6` |
| Tampering, invented and deleted rows | PGlite + local ledger, `2010bf5`, 27 Dec 2026 | found in each of the twelve tables |
| Tampering, other content with a value or hash on the ledger | disposable Fabric 2.5.12, `2010bf5`, 27 Dec 2026 | **not found**: serial movement history, readable serial numbers, texts of purchase needs and discrepancies; a forecast run only if its stored hash is left unchanged (§8.2) |

### 7.3 End-to-end scenario on Fabric
The A-to-Z script (`evaluation/gf/gf-az.mjs`) drives the scenario S0–S15 of the implementation plan through the API on
a Fabric network and checks every invariant after each step: request, separation of duties (including a direct
chaincode call with a forged actor, recorded as SOD_VIOLATION), approval with partial reservation, repeat warning,
dispatch and receipt by serial, need approval, purchase order, supplier shipment with damage and replacement,
FIFO allocation, discrepancy resolution, settlement, forecasting and alert conversion, and the auditor's ledger read.
On 23 December 2026 the script ran on a disposable Fabric 2.5.12 network (one orderer, peer0.org1 and peer0.org2,
LevelDB with history, D3 endorsement) with the chaincode built from `main` after the PR #53 merge: **111 PASS, 0 FAIL**
(`docs/gp2/evidence/postmerge-2026-12-23/nfr03/az-100ms.log`). An earlier run on the same day failed two checks
because the script still expected the pre-F-03 rule (a second manager approving a system need); the script was
updated to accept the DBC-33 outcome, and that failed run is kept as evidence. On 24 December the scenario passed again,
**111 PASS, 0 FAIL**, on a new disposable network with the final code (`docs/gp2/evidence/phase2-d3-20261224/`).

**1 January 2027 — independent automated revalidation.** The updated A–Z script completed S0–S15 with **112 PASS, 0 FAIL** on a fresh GitHub-hosted Fabric network, including the shortage-to-procurement-to-supplier-to-receipt loop, damage and replacement, a serial mismatch and reissue, final closure, forecast/alert conversion, and detection of a changed request reason in PostgreSQL. The independent browser guide completed 8/8 steps, including carrier transitions without reload and final receipt closure. Block and replay measurements are reported separately in §7.2. The recovery drill stopped the API/projector, restored a separate PostgreSQL copy and repaired one intentionally changed stock row; the original remained unchanged. Earlier harness failures (unsupported Playwright option and repair correctly refusing to run with an active projector) were retained and corrected. See the [dated technical evidence](../evidence/gp2-fabric-ci-20270101/README.md), which identifies both exact checkouts, runs and their limitations. Neither run uses the team network, establishes protection of every content type, measures human usability or proves organizational independence.

**Follow-up revalidations (1 January 2027).** PR #100 confirmed two sequential receipts without a page reload. PR #101 extended A–Z to S15b (120 PASS, 0 FAIL): two identical synthetic request reasons produced distinct commitments; both verified; all 12 sampled private nonce strings and the known reason plaintext were absent from an exact UTF-8 scan of 85 raw Fabric blocks, while both commitments were found. A wrong nonce was detected and its restoration recovered verification. Sampled DTOs omitted nonce values. This does not prove confidentiality for all content, encodings, historical hashes, or actors with access to PostgreSQL. PR #102 passed seven checks for explicit loss and restoration of peer0.org2, including retryable 503 before submission, replay of the same failure, readiness recovery to 200, and successful new request with a fresh key. The failed operation/request ID was absent from the raw blocks. Replay after recovery yielded 48 blocks, 53 keys and zero ledger/typed differences. The scenario does not establish post-submit uncertainty handling, high availability or production readiness. These separate automated runs used disposable synthetic networks; do not combine their test counts or treat them as user-study results. [Run-specific evidence](../evidence/gp2-fabric-ci-20270101/README.md).

**The team's original network.** It was deleted from its host on 24 December and recovered on 25 December from its backup of 23 December,
beside the network then running there. Before any change, both peers reported height 68 and the recorded last-block hash, blocks 0–67 were
byte for byte those of the backup, and the database agreed with the ledger (139 state records, 48 shipments, 0 differences). It was then
upgraded to the final code with migrations 018–020 and chaincode sequence 2 under the same endorsement policy. None of its 1,412 original
database rows is missing. On the upgraded network the A–Z workflow passed 16 of 16, F-02 6 of 6 on the original requests, F-03 8 of 8 and the
portals 21 of 21. The full acceptance scenario (111 of 111) and the load tests ran on a temporary clone of it, so that their records do not
fill the original ledger (`docs/gp2/evidence/original-network-recovery-20261224/`). On 28 December it was upgraded to contract 1.3
(sequence 3, same endorsement policy), after a synchronized backup: none of the 1,412 original rows is missing, a rebuild from blocks 0–347 gave 0 differences, and the portals passed 21 of 21. The installed contract's answers about delivery dates
were then checked by simulation only, so that no record was added (`docs/gp2/evidence/wa16-delivery-date-20261227/10-mac.txt`).

### 7.4 Performance (NFR-03)
**Target.** Write latency (from the request until the operation is committed on the ledger and applied to the
projection) p95 ≤ 2,000 ms, measured with at least 100 sequential operations per main write type and with 10
concurrent operations; read p95 ≤ 500 ms.

**Historical results (team-like environment, Docker test network, BatchTimeout 500 ms).** Sequential writes: p95
581–688 ms for submit, approve, dispatch and confirm receipt (receiving a supply was measured only under concurrency). Ten concurrent SubmitRequest (independent keys): p95 286 ms. Ten concurrent writes on one
stock key (ApproveRequest, DispatchShipment, ConfirmReceipt, ReceiveSupply): p95 5.16–5.28 s. Reads p95 ≤ 41 ms.

**Re-run on the final code (24 December 2026, disposable D3 network, BatchTimeout 500 ms, 100 committed operations per workload, none
failed).** Sequential writes: p95 578–597 ms. Ten concurrent SubmitRequest: p95 244 ms. Ten concurrent writes on one stock key: p95
5.19–5.26 s. Reads p95 ≤ 14 ms. The historical picture is unchanged.

**On a clone of the recovered team network (25 December 2026, the team's laptop on battery, BatchTimeout 500 ms, 100 committed operations per
workload, none failed).** Sequential writes: p95 593–641 ms, met. Reads p95 ≤ 16 ms, met. Ten concurrent SubmitRequest: p95 380 ms, met. Ten
concurrent writes on one stock key: ApproveRequest 5,640 ms, DispatchShipment 5,437 ms, ConfirmReceipt 5,457 ms, ReceiveSupply 5,648 ms,
**not met**. NFR-03 therefore remains partially met.

**Cause.** In the ReceiveSupply run, 100 operations needed 550 attempts, of which 450 failed the MVCC check, and the 100
valid writes landed in 100 different blocks. Every write that changes a part's stock reads and writes the same key;
when ten such transactions are endorsed against the same version, only the first one in a block can be valid, and the
others are retried against the next version. The k-th of ten concurrent writes therefore commits on its k-th attempt
(1 + 2 + … + 10 = 55 attempts per group of ten), and its latency is roughly k block intervals. With a single batch
timeout of 500 ms, ten intervals are about 5 s, which matches the measured p95.

**Controlled experiment.** To test this explanation and look for a remedy that keeps the design's guarantees, we ran
the same workload (30 sequential approvals, then 10 rounds of 10 concurrent approvals on one stock key) on a
disposable Fabric 2.5.12 network with the merged chaincode, the same D3 endorsement policy and a fresh channel for each
configuration, varying only the orderer's `BatchTimeout` (`evaluation/gf/nfr03-batch-experiment.mjs`;
two-CPU host, all components on one machine).

| BatchTimeout | Sequential p95 (n = 30) | Concurrent p50 / p95 / max (n = 100) | Throughput (tx/s) | Attempts / MVCC conflicts / blocks | Correct |
|---|---|---|---|---|---|
| 1,000 ms | 1,115 | 4,944 / 10,083 / 10,281 | 0.99 | 550 / 450 / 100 | yes |
| 500 ms (as the team network) | 602 | 2,845 / **5,522** / 5,652 | 1.81 | 550 / 450 / 100 | yes |
| 200 ms | 305 | 1,714 / 2,820 / 3,164 | 3.52 | 550 / 450 / 100 | yes |
| 100 ms (run 1) | 214 | 1,176 / **1,942** / 2,234 | 5.23 | 529 / 429 / 100 | yes |
| 100 ms (runs 2–4, one channel) | 190–196 | 1,006–1,129 / **1,686–1,819** / 1,835–2,046 | 5.49–5.95 | 532–543 / 432–443 / 100 | yes |

"Correct" means that after every run the reserved quantity equalled the approved quantity and never exceeded stock on
hand: no double allocation under any configuration.

The results confirm the explanation: the conflict pattern (≈ 450 MVCC conflicts and one valid write per block for
100 operations) does not change with the batch timeout, and latency scales with it. At 500 ms the concurrent p95
(5.5 s) reproduces the historical failure; at 100 ms it falls to 1.7–1.9 s in four runs, within the 2 s target, while
sequential writes drop to about 0.2 s and throughput rises about threefold. Nothing in the chaincode, the endorsement
policy or the consistency rules was changed.

Two limits apply. First, these runs measured one write type (ApproveRequest) on a two-CPU host with all components on
one machine; the other hot-key types share the same mechanism but were not re-measured at 100 ms. Second, a shorter
batch timeout creates more, smaller blocks (here one per write) and more orderer and peer work per transaction; at
higher load or on slower disks the margin below 2 s may disappear. Changing the team network's channel configuration
is a deployment decision that needs approval and a re-measurement on that network (runbook step 9). Until then NFR-03
is **partially met**, against the unchanged target: concurrent writes on one key meet it on a disposable network at BatchTimeout 100 ms
and do not at the 500 ms the project uses.

**Repetition on the team's network (26 December 2026).** The 100 ms setting was measured three times on a clone of the recovered team network,
for all main write types. Ten concurrent writes on one stock key had p95 1,787–2,461 ms. All 21 groups that were sequential or used
independent keys met the 2 s target, and 8 of the 15 groups with ten concurrent writes on one key; no run met it in all of them. Eight operations failed before ordering; at 500 ms none had. Their cause is not
established. There was no double allocation, and 4,582 replayed blocks showed no difference. The team had set stable achievement of the target
without lost transactions as the condition for adoption, so BatchTimeout stays at 500 ms.

### 7.5 Blockchain versus a centralized baseline (E-08)
Baseline C runs the same API and the same rules with the ledger kept as tables in the same PostgreSQL database
(no Fabric, no endorsement, no orderer). Under the same workload it is much faster (sequential write p95 61–71 ms
against 581–610 ms; concurrent approval on one key 334 ms against 5,284 ms). Under the insider threat model — an
administrator of the central database — both designs detect an edit of the projection alone, because both can rebuild
the projection from their block records. Only the Fabric design detects a *consistent* rewrite of history (blocks,
state and projection altered together), because the blocks also live on the peers of two organisations and any new
write needs both organisations' endorsement; in Baseline C the administrator controls every copy. This is the
benefit the ledger buys, and it holds only while the two organisations' peers are operated and keyed independently —
which, in this prototype on one host, they are not (§8.2).

### 7.6 Forecasting evaluation (FR-AI-06, NFR-05)
**Data.** The public dataset of 5,000 spare-parts demand series of the UK Royal Air Force (RAF; monthly, 1996–2002) [12] is
used as a proxy for intermittent spare-parts demand. It is real historical demand of a military organisation, but it is public,
and it is neither WETHAQ's demand nor current operational military data. Nothing here measures accuracy on WETHAQ's own data, which in the prototype has only synthetic history.

**Protocol.** Walk-forward evaluation at forecast origins 60, 66, 72 and 78 months with a six-month horizon; each
model sees only data up to its origin, all smoothing methods use a fixed α of 0.1 in the first table, a separate run
tunes α on the earlier windows and tests it on the last one (second table), and a leakage check confirms that changing
any month after an origin does not change that origin's forecast (4/4) while changing an earlier month does. Results and
scripts are covered by a checksum manifest that CI verifies, and a second run reproduces them byte for byte.
The settings of the gradient boosting comparison are the exception: they were chosen on months 73 to 78, so its first three
windows are not free of later data, and NFR-05 is therefore partially met.

**Results (mean over the four windows).**

<!-- generated by analysis/scripts/report_tables.py: forecast-rolling -->

| Method | MAE | MASE | RMSSE | Bias | Coverage % |
|---|---|---|---|---|---|
| Zero (always 0) | 1.244 | 0.637 | 0.504 | −1.244 | 55.2 |
| SES (α 0.1) | 2.333 | 1.052 | 0.594 | +0.058 | 66.6 |
| TSB (α 0.1) | 2.365 | 1.059 | 0.595 | +0.103 | 68.1 |
| **WETHAQ service model 1.3 (SBA on these series, α 0.1)** | 2.527 | 1.118 | 0.601 | +0.315 | 70.4 |
| Moving average 12 | 2.327 | 1.054 | 0.602 | +0.036 | 64.5 |
| SBA as in the study (α 0.1; equal to service model 1.2) | 2.754 | 1.200 | 0.620 | +0.578 | 73.0 |
| Naive | 2.250 | 1.024 | 0.626 | −0.154 | 58.1 |
| Croston (α 0.1) | 2.836 | 1.230 | 0.627 | +0.674 | 73.9 |
| Gradient boosting (Poisson) | 2.378 | 1.335 | 0.642 | +0.144 | 78.7 |

<!-- end of forecast-rolling -->

Coverage is the share of series whose total forecast over the horizon is at least their total demand.

**Tuned α (origin 78 only; α chosen on the three earlier windows).**

<!-- generated by analysis/scripts/report_tables.py: forecast-tuned -->

| Method | RMSSE, α 0.1 | RMSSE, tuned α | Bias, α 0.1 | Bias, tuned α |
|---|---|---|---|---|
| SES (tuned 0.05) | 0.547 | 0.550 | −0.084 | +0.029 |
| TSB (tuned 0.05) | 0.547 | 0.550 | −0.033 | +0.056 |
| SBA as in the study (tuned 0.3) | 0.579 | 0.548 | +0.458 | +0.095 |
| Croston (tuned 0.3) | 0.586 | 0.568 | +0.549 | +0.337 |

<!-- end of forecast-tuned -->

Service model 1.3 with its fixed α of 0.1 has RMSSE 0.561 and bias +0.233 in this window.

**Interpretation.** The forecast that always predicts zero has the best error scores, because most RAF months have no
demand, yet it would never trigger replenishment: it covers demand only where there was none. Error metrics alone
cannot choose an inventory policy [8], [9]. With the same fixed α of 0.1 for all methods, the deployed method (SBA,
because every RAF series is intermittent by the ADI ≥ 1.32 rule) is slightly better than naive on RMSSE (0.96 of it) and
level with the 12-month average, worse than SES and TSB on MAE, MASE and RMSSE, and biased upwards; its higher coverage
is the consequence of that bias. In the one window where α was tuned, SBA gained most and reached the same level as SES
and TSB (RMSSE 0.548 against 0.550), with a much smaller bias than with the fixed value. Error metrics per period are
known to be a weak basis for choosing a method for intermittent demand; Teunter and Duncan [12], who studied the same
series, judged methods by service and stock and found Croston-type methods better than a moving average and SES. We
therefore keep SBA, and list tuning of α and an evaluation by service level as the next steps.

**Model 1.3.** An audit on 26 December found that model 1.2 filled a part's history with zeros back to the oldest part's
first demand, so an old demand of another part pulled down the forecast of a newer one. Model 1.3 starts each series at
the part's own first demand and starts SBA from the part's own mean interval. The change was made to repair new parts;
the same RAF windows were used to check it, so its better row (MAE 2.754 to 2.527) is not an independent test.

A second check asked the question that the repair was made for. In each window a random half of the RAF parts was treated as
new: the models received only their last 6 to 24 months. The rules were written before the run. For these parts the
total forecast of model 1.2 is 0.26 of the demand, of model 1.3 it is 1.89, and of the plain mean of the part's own months 1.29. The
repair therefore removes a forecast that was far too low and replaces it with one that is too high, with larger errors (MAE 3.27
against 1.52; naive 2.40). The reason is that a series which begins at the first demand always begins with a demand, so a short
history looks busier than it is; the system does not store when a part was introduced. A part with demand in most months
is not affected. We keep model 1.3, because its result for a part does not depend on other parts, and report the bias as a known limit.

**Inventory simulation.** A separate simulation on a synthetic panel (60 parts at three locations, monthly review, z = 1.645, 2023
measured) compares five policies, and shows two extra rows. The first version deleted demand that it could not serve, while the system keeps it
waiting. We therefore ran it again with waiting demand (audit finding WA-31), with the rules written before the run. The run first had to give
every published figure of the first version again, and it did. Demand is synthetic, so the figures say nothing about real demand.

<!-- generated by analysis/scripts/report_tables.py: inventory -->

| Policy | Fill rate %, demand lost | Fill rate %, demand waits | 95% interval | Mean wait, months | Units waiting at the end | Average stock |
|---|---|---|---|---|---|---|
| Rule of our data generator (one open order, no forecast) | 82.57 | 29.13 | 20.44 to 40.72 | 2.21 | 1796 | 7.4 |
| Fixed reorder point with safety stock (no forecast) | 99.87 | 99.87 | 99.72 to 99.97 | 0.00 | 3 | 13.9 |
| Reorder point from the TSB forecast | 99.89 | 99.89 | 99.74 to 99.98 | 0.00 | 3 | 14.2 |
| Reorder point from the gradient-boosting forecast | 99.89 | 99.89 | 99.76 to 99.98 | 0.00 | 2 | 13.9 |
| Reference: the true mean is known | 99.87 | 99.87 | 99.73 to 99.97 | 0.00 | 3 | 13.8 |
| Extra: the generator's rule with overlapping orders | 82.57 | 78.89 | 75.50 to 82.74 | 0.23 | 158 | 8.4 |
| **Extra: the alert rule of the prototype, ordered exactly** | 71.49 | 64.13 | 61.82 to 66.40 | 0.40 | 304 | 4.3 |

<!-- end of inventory -->

Fill rate is the share of demand served from stock in its own month. The first five rows are the compared policies. The
sixth shows what the limit of one open order costs. The last one is what happens if a person orders exactly what the alert recommends.

<!-- generated by analysis/scripts/report_tables.py: inventory-value -->

| Minus the fixed reorder point without a forecast | Fill rate, points | 95% interval | Average stock | 95% interval |
|---|---|---|---|---|
| Reorder point from the TSB forecast | +0.014 | 0.000 to 0.049 | +0.26 | 0.07 to 0.46 |
| Reorder point from the gradient-boosting forecast | +0.014 | 0.000 to 0.050 | +0.03 | −0.12 to 0.19 |
| Extra: the alert rule of the prototype, ordered exactly | −35.745 | −38.035 to −33.463 | −9.64 | −11.81 to −7.59 |

<!-- end of inventory-value -->

Three results follow. **First,** the fill rates of 99.87% and 99.89% do not depend on whether unmet demand waits, because these policies almost
never run out. The generator's rule does depend on it: 82.57% becomes 29.13%, because with one open order of a fixed size the
backlog of fast-moving parts is never cleared. **Second,** we cannot show that the forecast raises the fill rate. The gain over the fixed reorder point
is 0.014 points with an interval that starts at zero, and with TSB it comes with more stock. The gain over the generator's rule
comes from safety stock and from allowing more than one open order. **Third,** the alert rule of the prototype is clearly weaker than every
policy with safety stock: 64.13% of the demand is served in its own month. It orders only the expected demand of the lead time,
so it holds about a third of the stock. The alert is a prompt for a person, not a stock policy; adding safety stock to it would change requirement
FR-AI-03 and is future work. The simulation is monthly, so it does not see waits shorter than a month, and it has no costs.
The simulation page of the prototype still shows the first version (demand lost).

**Cold start.** The group estimate and the documented manual estimate are implemented and tested, but their accuracy
is not evaluated: every RAF series has its own history at every origin, so there is no empirical cold-start test.

**Ranges.** The interface shows an estimated range (1.645 × spread). Its empirical coverage has not been measured;
it is not presented as a 90% prediction interval.

### 7.7 Usability and accessibility
Automated accessibility scans (axe-core, WCAG 2.2 AA rule set) passed on the pages covered by the browser specs, in
light and dark themes, including the new manual-estimate form; keyboard scrolling of wide tables at 320 px passed.
These are automated checks only. **[PENDING]** Human evaluation with 5–8 planned domain experts (E-04; the 29 December plan supersedes the earlier volunteer plan), NFR-04 core-task step counts with people, and manual keyboard and screen-reader checks (E-06) have not been carried out; the session kit
and checklist are in Appendix D. No usability result is reported.

---

## 8. Discussion

### 8.1 What the evaluation shows
The request loop works end to end on Fabric. The chaincode enforces roles, organisations, scope, state transitions,
idempotency, quantity limits and the separation-of-duties comparisons, and it records business rejections with their rule.
A few rules, such as the repeat-request warning and the minimum length of a reason, are enforced by the API, and requests
refused before submission appear in the API audit log, not on the ledger. Separation of duties compares employee
identifiers supplied by the gateway: a direct call that names the requester as approver is refused, but a direct call that
names an invented employee is accepted. The guarantee is that the identifiers differ, not that two different people acted. It
therefore protects against conflicting roles of authenticated users, not against a compromised gateway or one person with two accounts. One conflicting pair is not compared: a person who approved a request and later changes to
the warehouse role can dispatch it (§8.2).
The ledger earns its cost under one specific threat — an insider who controls the central database and wants to
rewrite history consistently — and only to the extent that the endorsing organisations are truly independent.
Forecasting is useful as a transparent trigger for human decisions, not as an accurate predictor: on real
intermittent data no method is accurate in absolute terms, the best error scores belong to a forecast that would
never reorder, and the deployed method trades accuracy for coverage.

### 8.2 Threats to validity and limitations
- **Organisational independence.** All peers, the orderer and the API run on one host operated by the team, and the
  API holds every role identity. The design separates organisations; the deployment does not. Independent operation
  requires separate hosts, administrators and key custody per organisation.
- **Employee attribution.** Employees do not sign transactions; the gateway's `actorId` is trusted for separation of
  duties within a role.
- **One conflicting pair.** The chaincode does not compare the approver of a request with the person who dispatches it.
  One account cannot hold both roles at the same time, but an administrator can change its role between the two steps. The
  check needs a chaincode upgrade and is future work. Two weaker cases also depend on such a role change: one person raises a
  need, issues its order and receives it; or dispatches a shipment and later decides its shortage.
- **One administrator.** The operator of the host can stop, replace or restore the whole network, and an application
  administrator can create accounts for others.
- **Requester, receiver and purchasing.** The baseline allows one account to request and to confirm the receipt of its own request, and
  allows the manager who approved a request to approve the purchase need that it creates. A manager may also raise a quota and then
  approve against it. These are accepted rules, not faults of the program; the ledger or the policy log shows who did it.
- **Detection on demand.** The comparison of PostgreSQL with the ledger runs when a person presses Verify on a request or an operator
  runs the consistency command, which also covers orders, shipments and receipts. Nothing runs it by itself, and between two checks an
  edited value is shown as it is.
- **Content that is hashed but not compared.** An edit of the following is not reported: the history of serial movements shown on the
  shipment page (event, origin, destination, or a removed serial), the readable serial numbers, and the texts of purchase needs and
  discrepancies. The current place and status of each serial are compared. A forecast run is checked against the hash stored in
  the same database, so somebody who changes both is not noticed, although the ledger holds the original hash of a run that led to a
  purchase need. The baseline requires these checks, so FR-BC-04 and NFR-02 are met in part and FR-AI-05 is not fully verified. The
  remedy is a program that recomputes these hashes against the ledger; it needs no chaincode change and is future work.
- **Automatic steps.** When the gateway continues an allocation by itself, the ledger names a warehouse employee and not the system.
- **Exceptions of the process.** An order that the supplier never answers cannot be cancelled, a carrier that accepted and never came
  cannot be replaced, and an opening stock cannot be corrected.
- **Priority.** "Urgent" is shown to the approver; it does not change the order in which stock is given out.
- **Certificate authorities.** The CAs of the prototype start with the default registrar secret of the Fabric samples;
  whoever reaches them can issue any role identity.
- **Restore.** PostgreSQL and the ledger must be restored from the same moment. If PostgreSQL is older, the projection
  continues past accounts and reason codes created after the backup and shows them as unknown until an administrator creates
  them again. A part or a location created after the backup **stops** it: on the recovered network the database backup of 23 December
  stopped at block 106 of 344, because block 107 names a part added later. The readiness check then answers 503 and names the block, and
  the projection continues once that part is entered again (§7.2). Texts, forecasts and audit rows written after the backup are lost. The bounded offline typed-projection repair added in PR #95 was exercised on a restored copy of a fresh Fabric-backed PostgreSQL database on 1 January 2027: it detected and corrected one altered stock row after confirming ledger/event agreement; it did not reconstruct missing private data or the original database. See §7.3.
- **Two generations.** The GP1 dashboard keeps its own stock table; GP2 figures come only from the portals.
- **Performance.** Measured on one host with synthetic load; NFR-03 under concurrency depends on the batch timeout and
  was re-measured at 500 ms on a clone of the recovered team network, with the same result. At 100 ms it was close to the target but not
  reliably within it, and eight operations failed (§7.4).
- **Original network.** The running copy of the team's original ledger (blocks 0–67, height 68) was deleted from its host on 24 December
  2026 when the network was recreated. The ledger was not permanently lost: it was recovered from its backup of 23 December, 05:26 Riyadh
  time, and upgraded (§7.3). A transaction written after that backup and before the deletion would not
  be in the recovered state; nothing indicates that there was one, but the files alone cannot rule it out.
- **Data.** RAF (public historical Royal Air Force demand) is a proxy; policies, quotas and approval levels are synthetic and not validated by a domain expert. **[PENDING]**
- **Forecast uncertainty.** Ranges are heuristic and uncalibrated; cold-start and warm-up accuracy are not evaluated. Model 1.3 forecasts
  too much for parts with a short, intermittent history (§7.6), and it keeps forecasting a part that nobody orders any more.
- **Forecast input.** Demand is the approved quantity, so earlier refusals and reductions lower the forecast. A manual run counts the
  current month as if it were complete.
- **Model comparison.** The settings of the gradient-boosting model were chosen on the window of origin 72, which is one of the four windows
  it is scored on. That favours it, by an amount that was not measured.
- **Alert timing.** We tested that an alert is raised when the inventory position falls below the expected demand during
  the lead time. We did not measure how many shortages it announces early enough to order in time. The alert uses no safety
  stock. In the simulation with waiting demand, ordering exactly what it recommends serves 64% of the demand in its own month (§7.6).
- **Human evaluation.** No usability or manual accessibility results yet.
- **Deferred scope.** Stock adjustments, internal returns and advanced audit reports are not implemented.

### 8.3 Lessons
Writing the rules into the contract made the application simpler to reason about but moved contention into the
ledger: a single stock key gives atomic reservations and costs one block per concurrent write. Measuring the cost of
the ledger against a centralized baseline with the same rules was more informative than arguing for blockchain in
general. Several defects were found only by running the real stack (an empty history range on Fabric, a forecast run
stranded by a killed worker, test scripts that encoded an old rule), which supports keeping integration runs on a
real network in the release gate.

---

## 9. Conclusion and Future Work
WETHAQ shows that the full request-to-receipt loop of a central supply organisation, including procurement and
demand anticipation, can be built on a permissioned ledger with the organisation's rules enforced at the point of
record, while keeping humans responsible for every decision. The evaluation is explicit about its costs and limits:
contention on shared stock costs block latency, tamper evidence depends on independent organisations, and the
forecasting method is a transparent baseline rather than a superior model.

Future work: deploy each organisation on its own infrastructure with its own keys and evaluate the trust properties
there; per-employee signing for non-repudiation; compare the approver with the dispatcher in the chaincode; tune the
smoothing constant of the deployed method, add a rule for parts without recent demand, calibrate the ranges, and evaluate
methods by service level and stock; compare the remaining hashed content with the ledger; evaluate cold start on real new parts; reduce contention on one stock
key (for example a queue per part in the API), since a shorter block time alone did not meet the target; implement the
deferred requirements; complete usability and accessibility studies and
domain validation.

---

## References
[1] E. Androulaki et al., "Hyperledger Fabric: A Distributed Operating System for Permissioned Blockchains," in *Proc.
13th EuroSys Conf.*, Porto, Portugal, 2018. doi:10.1145/3190508.3190538.
[2] Joint Task Force, *Security and Privacy Controls for Information Systems and Organizations*, NIST SP 800-53 Rev. 5,
2020, control AC-5 (Separation of Duties). doi:10.6028/NIST.SP.800-53r5.
[3] J. D. Croston, "Forecasting and stock control for intermittent demands," *Operational Research Quarterly*,
vol. 23, no. 3, pp. 289–303, 1972.
[4] A. A. Syntetos and J. E. Boylan, "The accuracy of intermittent demand estimates," *Int. J. Forecasting*, vol. 21,
no. 2, pp. 303–314, 2005. doi:10.1016/j.ijforecast.2004.10.001.
[5] R. H. Teunter, A. A. Syntetos and M. Z. Babai, "Intermittent demand: Linking forecasting to inventory
obsolescence," *Eur. J. Oper. Res.*, vol. 214, no. 3, pp. 606–615, 2011. doi:10.1016/j.ejor.2011.05.018.
[6] R. J. Hyndman and A. B. Koehler, "Another look at measures of forecast accuracy," *Int. J. Forecasting*, vol. 22,
no. 4, pp. 679–688, 2006. doi:10.1016/j.ijforecast.2006.03.001.
[7] S. Makridakis, E. Spiliotis and V. Assimakopoulos, "M5 accuracy competition: Results, findings, and conclusions,"
*Int. J. Forecasting*, vol. 38, no. 4, pp. 1346–1364, 2022.
[8] J. E. Boylan and A. A. Syntetos, "Accuracy and accuracy-implication metrics for intermittent demand," *Foresight:
Int. J. Applied Forecasting*, no. 4, pp. 39–42, 2006.
[9] A. A. Syntetos and J. E. Boylan, "On the stock control performance of intermittent demand estimators," *Int. J.
Production Economics*, vol. 103, no. 1, pp. 36–47, 2006. doi:10.1016/j.ijpe.2005.04.004.
[10] N. AlRossais, D. Alshaye, N. Alwohaibi, L. Alnahabi, R. AlKhaluqi and S. AlSalamah, "Farm-to-Fork: Blockchain and
IoT-Based Solution for Enhancing Food Supply Chain Safety and Transparency in Saudi Arabia," KSU, CCIS (paper and
release document 25, supplied to the team). Publication venue to be confirmed before citation.
[11] TrustDose project team, "TrustDose release document 29," KSU, CCIS, Spring 2026 (supplied to the team).
[12] R. H. Teunter and L. Duncan, "Forecasting intermittent demand: a comparative study," *J. Oper. Res. Soc.*, vol. 60,
no. 3, pp. 321–329, 2009. doi:10.1057/palgrave.jors.2602569 (source of the RAF dataset: 5,000 series, Jan 1996–Dec 2002).
[13] Hyperledger Fabric documentation, release 2.5, "Peers", "Endorsement policies", "Ordering service" (orderer
`BatchTimeout`), https://hyperledger-fabric.readthedocs.io/en/release-2.5/.

Before submission: add the supervisor's and any AlRossais publications cited in the requirements baseline only after
checking each against the publisher's record; do not cite from memory.

---

## Appendices
**A. Source version.** This report describes the program of `main` at `b53bf87` (tree `65bd2ae`, 28 December 2026, merge of PR #68). Later commits change
documents, analysis scripts and the recovery kit only. The
contract is version 1.3 since `b53bf87`: the supplier offers a delivery date and Procurement decides (FR-PR-05). It is the same in all
versions from `5b8ba41` to `207eb47`. The Fabric and performance results of §7 were measured on the versions
in this table:

| Version | What it is | Evidence |
|---|---|---|
| `436be86` (tree `542201a`) | merge of PR #53 | `docs/gp2/evidence/final-2026-12-23`, `postmerge-2026-12-23` |
| `5b8ba41` (tree `44cae0c`) | merge of PR #60 | `docs/gp2/evidence/phase2-d3-20261224`, `phase2-laptop-20261224` |
| `b7d1fb6` | code on the recovered team network until 27 December | `docs/gp2/evidence/original-network-recovery-20261224` |
| `2010bf5` (tree `782e121`) | merge of PR #65, fixes of 27 December | `docs/gp2/evidence/audit-fixes-20261227` |
| `207eb47` (tree `b3b9252`) | merge of PR #66, the projector's lock (WA-69); code on the recovered team network on 27 December | `docs/gp2/evidence/audit-closure-20261227` |
| `b53bf87` (tree `65bd2ae`) | merge of PR #68, delivery dates (WA-16), contract 1.3; code on the recovered team network since 28 December, and the version of the E-04 sessions | `docs/gp2/evidence/wa16-delivery-date-20261227` |
**B. Requirements traceability matrix.** `docs/gp2/handover/RTM_FINAL.md` and `.csv` (64 requirements, acceptance
criteria, implementation, evidence levels, status).
**C. Supervisor observations and audit.** `FINAL_AUDIT_REGISTER.md` §6 for the observations. The adversarial audit of 26 December has 69 findings:
66 found by the audit (WA-01 to WA-66) and three found while closing it, WA-67 (model 1.3 forecasts too much for parts with a short
history), WA-68 (content that is hashed on the ledger but not compared) and WA-69 (after a stop the projector could wait for its own lock and
not continue; fixed). The state and evidence of each are in
`AUDIT_CLOSURE_2026-12-27.md`. The audit is not closed.
**D. Evaluation instruments.** `E04_SESSION_KIT.md` (consent, tasks, forms, scoring), `E06_ACCESSIBILITY_CHECKLIST.md`,
`DOMAIN_VALIDATION_INSTRUMENT.md`.
**E. Diagrams (editable Mermaid sources).** `docs/gp2/report/diagrams/`: 01 context, 02 architecture, 03 Fabric
topology, 04 business process, 05 use cases, 06 approval sequence, 07 request states, 08 ERD, 09 forecasting
workflow, 10 deployment. Rendered PNGs are generated from these sources.
**F. Demonstration and defense.** `docs/gp2/handover/DEFENSE_PACK.md`.
**G. Team runbook.** `docs/gp2/handover/TEAM_EXECUTION_RUNBOOK.md`.
