# WETHAQ: A Permissioned-Blockchain Platform for Traceable Spare-Parts Requests, Procurement and Demand Forecasting

**Graduation Project II — Release document (complete draft)**
King Saud University, College of Computer and Information Sciences, Department of Information Technology

> Draft status. The scientific and technical content is complete and reconciled with the implementation on `main`
> (see Appendix A for the exact source version). University formatting (cover page, declarations, page numbering,
> table of figures) waits for the official template. Sections marked **[PENDING]** depend on activities that have
> not happened yet (volunteer usability sessions, manual screen-reader checks, domain-specialist validation, the
> upgrade of the team's Fabric network) and must be completed with real results only.

---

## Abstract

Central supply organisations that serve many operational units often run requests through telephone calls, paper and
spreadsheets. Units cannot see the status of their requests, approvers do not see eligibility, quota or history in one
place, shortages are discovered late, and whoever administers the central database can change the record of what
happened. WETHAQ is a web platform that turns the full loop — from a unit's request, through management approval,
stock reservation, procurement, supplier fulfilment and delivery, to receipt confirmed by the receiving unit — into a
sequence of transactions on a permissioned Hyperledger Fabric network whose endorsement policy requires two
organisations. Business rules (roles, separation of duties, quotas, atomic reservation, first-in-first-out
allocation, quantity invariants, serial matching) are enforced by the smart contract, and business rejections are
committed with the rule that failed. A forecasting service estimates approved demand per part from the platform's own
history and raises shortage alerts with a recommended quantity; a person always converts, approves and orders.

The prototype implements 56 of 59 functional requirements (three low-priority requirements are deferred by
documented scope) across four portals and nine roles. Evaluation on a local Fabric network shows sequential write
latency at the 95th percentile of about 0.6 s (target ≤ 2 s) and read latency below 50 ms, but ten concurrent writes
on the same stock record reach 5 s because each block can validate only one of them; we explain this cost and report
it as unmet rather than relax the consistency guarantees. Against a centralized baseline with identical rules, the
Fabric design detected a consistent rewrite of history by a database administrator that the baseline could not
detect, at the cost of roughly tenfold write latency. On 5,000 intermittent spare-parts series (RAF dataset),
walk-forward evaluation shows the deployed method on par with naive forecasting on RMSSE and worse on MASE; we argue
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
algorithm?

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
Out of scope: payments and contracts, IoT sensing, integration with external ERP systems, real military or
operational data, and production deployment. Three low-priority (Could) requirements are deferred: stock-count
adjustments (FR-IN-08), internal returns (FR-DL-11) and advanced audit reports (FR-AU-02).

### 1.5 Contributions
- A working multi-portal prototype in which every state change of a supply request is a Fabric transaction endorsed by
  two organisations, with business rules enforced by the chaincode and rejections committed with their rule.
- A design that separates decision support (forecasting, alerts, recommended quantities) from authorisation
  (management decides needs; procurement issues orders), enforced by database privileges and tested.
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
restore, Docker builds, browser end-to-end tests on three viewports, dependency audits, secret scanning) had to pass.

### 4.2 Sources of requirements
Requirements come from (a) the supervisor's review meeting (explicit questions and concerns, Appendix C), (b) the
GP1 proposal and its stakeholder analysis, (c) design decisions taken by the team and recorded with their rationale
(DD), and (d) research evidence for forecasting and security (SR). The team did not have access to a domain
specialist during GP2; policy values such as quotas, repeat-request windows and approval levels are therefore
synthetic and are listed as assumptions to validate (Appendix D, domain-validation instrument).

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
5. The supplier accepts (with an expected date that becomes visible on the linked requests) or declines with a reason,
   then ships, listing serial numbers for serialised parts.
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
Admin (operations portal); Supplier (supplier portal); Delivery (carrier portal). Each role sees only what it needs:
a unit sees its own requests; a supplier sees its own orders and shipments, not the requests behind them; a carrier
sees destinations and quantities, not requests, serials or reasons; the auditor reads everything and writes nothing;
the admin manages accounts and roles but cannot change its own roles, quotas or operational data.

---

## 5. System Design

### 5.1 Architecture
WETHAQ has five components (Figure 2, `diagrams/02-architecture.mmd`): React portals; an API server (Node.js,
Express) that authenticates users, checks roles and scope, prepares ledger operations and projects committed blocks
into PostgreSQL; a PostgreSQL database holding the queryable projection of ledger state and off-chain content
(reason texts, serial lists, forecast records); a Hyperledger Fabric network running the `WethaqSupply` chaincode; and
a forecasting service in Python with its own restricted database role.

The ledger is the system of record for state transitions; PostgreSQL is a projection that can be rebuilt from the
blocks and is checked against them (a "blockcheck" replays every block and verifies invariants; an integrity screen
reports any field edited by hand). Off-chain texts are stored in PostgreSQL and their SHA-256 hashes on the ledger, so
an edit is detectable without putting free text on the chain.

### 5.2 Blockchain design
**Organisations and identities** (Figure 3). Org1 is the central organisation (management, warehouse, procurement,
reconciler and auditor identities); Org2 represents the units (a requester and a receiver identity per unit, with a
`wq.unit` attribute); Org3 the suppliers and Org4 the carriers (client identities only). Org1 and Org2 run endorsing
peers; the endorsement and lifecycle-endorsement policies are `AND('Org1MSP.peer','Org2MSP.peer')`.

**Trust boundary.** The Fabric identities are role identities held by the WETHAQ API gateway, not personal keys of
employees. The gateway authenticates the employee and passes an `actorId` that the chaincode uses for
separation-of-duties checks. The chaincode independently enforces the organisation, role attribute and scope of the
signing identity, so a compromised gateway cannot, for example, issue a purchase order with a unit identity; but it
could attribute an action to the wrong employee within a role. Per-employee non-repudiation is therefore not claimed.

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
manual-estimate history are append-only by trigger; check constraints bound quantities; dedicated roles separate the
API (`wq_app`), the projector (`wq_projector`) and the forecast service (`wq_forecast`, which can read its inputs and
write only its two tables). Twenty ordered migrations create the schema; each runs in its own transaction.

### 5.4 Forecasting design
The service forecasts approved quantity per part per month (not deliveries), from the platform's own records. For
each in-scope part it chooses a regime (Figure 9): *established* (six or more months of own history: SES, or SBA
when the average inter-demand interval is at least 1.32); *warm-up* (one to five months: a blend of the part's own
estimate and its group's mean with weight α = min(1, k/N)^γ); *cold start* (no history: the mean of parts with the
same demand class and criticality); and, when no such group exists, a *documented manual estimate* entered by the
warehouse or procurement with a lowest and highest likely value and a written basis. A part with none of these gets no
forecast — never a zero. Ranges are a heuristic band (1.645 × residual or group spread); their empirical coverage has
not been measured, so they are labelled "estimated range", not a 90% prediction interval. Each run's values are hashed
(SHA-256 over a canonical text) so that the API can verify a stored run and the ledger can carry the hash when an
alert becomes a purchase need.

Runs are owned by the worker that claims them through a session-level PostgreSQL advisory lock, released by the server
when the worker's connection ends; a run whose owner has gone is marked failed on the next pass, and only the owning
session can write a run's values and final state.

### 5.5 Security design
Authentication uses bcrypt password hashes (new passwords limited to bcrypt's 72-byte input) and signed tokens bound
to a portal and to the account's session version; any change of roles, scope, portal or status increments the session
version in the database, which ends existing tokens. Every route checks the role and the scope (another unit's request
returns "not found", so its existence is not disclosed). Sign-in is rate-limited. Separation of duties is checked in
both the API and the chaincode. The Admin role cannot grant itself roles or act operationally.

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
| Database | PostgreSQL 16, 20 migrations | `wethaq-api/migrations` |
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
