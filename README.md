# WETHAQ

![Wethaq](public/brand/wethaq-logo-dark.png)

**A blockchain-enabled spare parts management and demand forecasting system for military logistics.** WETHAQ follows a
spare part from the unit's request to its receipt: approval, stock, purchase, supply, transport and receipt. A smart
contract on Hyperledger Fabric applies the business rules, and a forecast service gives early warning of shortages.

Graduation project, Information Technology, King Saud University. It is an academic reference implementation. It runs
on one computer and is not deployed on a public server. The public Vercel site shows only the first-version dashboard in
demo mode and is not connected to the API or to a blockchain network.

## Parts

| Part | Folder | Technology |
|---|---|---|
| Four portals: Unit, Operations, Supplier, Delivery | `src/gp2/` | React 18, TypeScript, Vite |
| Application service | `wethaq-api/` | Node.js 22, Express, PostgreSQL 16 |
| Smart contract `WethaqSupply` | `chaincode/shipment/src/supply/` | TypeScript on Hyperledger Fabric 2.5 |
| Network scripts | `fabric/` | Fabric test network, four organizations, two endorsing peers |
| Forecast service | `forecast-service/` | Python 3.13 |
| Offline forecasting study | `analysis/` | pandas, NumPy, scikit-learn |
| First-version dashboard (GP481) | the rest of `src/` | demo mode in the browser, or live mode with the API |

Nine roles work in the portals: Requester and Receiver (Unit), Management, Warehouse, Procurement, Auditor and Admin
(Operations), Supplier (Supplier) and Delivery (Delivery).

## Run the complete system from zero

You need Docker with Compose, **Node.js 22**, Python 3.13, git, `jq` and `openssl`, on macOS, Linux or WSL2.

> **Warning.** This creates a new network with an empty ledger. Do not run `fabric/up.sh --recreate` where a network
> already exists: it deletes that network and its ledger without asking. To restart a network use `fabric/start.sh`.

```bash
git clone https://github.com/roseal3tb/wethaq.git && cd wethaq
npm ci && (cd wethaq-api && npm ci)
python3 -m venv .venv && . .venv/bin/activate
pip install -r forecast-service/requirements.txt
./fabric/install.sh                       # Fabric programs and images, once
./fabric/up.sh                            # new network, channel, contract, identities

cd wethaq-api
cp .env.example .env
```

In `.env` set `LEDGER_MODE=fabric`, `DEMO_ROLE_SWITCH=false`, your own `DEMO_PASSWORD`, and two different random values
for `JWT_SECRET` and `SERIAL_PEPPER` (for example from `openssl rand -hex 32`). Never commit `.env`. Then:

```bash
npm run db:up && npm run migrate && npm run seed      # new database: no --reset
docker exec -i wethaq-api-db psql -v ON_ERROR_STOP=1 -U wethaq -d wethaq < ../evaluation/demo/gp2-demo-reference.sql
docker exec -i wethaq-api-db psql -v ON_ERROR_STOP=1 -U wethaq -d wethaq < ../evaluation/gf/gf-demo.sql
npm start                                             # API on port 4000

# second terminal, main folder
npm run dev:live                                      # portals on http://localhost:5173/portal

# third terminal, forecast-service/, with the virtual environment active
DATABASE_URL=<the value in wethaq-api/.env> python3 -m wethaq_forecast.service
```

**First set-up, in the Operations portal:** set the warehouse (Settings), add a policy for each unit and part (Policies),
and register the opening stock (Inventory). Until then requests are refused.

Check the result with `http://localhost:4000/api/health/ready`, and in `wethaq-api` (with the values of `.env` loaded:
`set -a; . ./.env; set +a`) with `npx tsx src/cli/blockcheck.ts` and `npx tsx src/cli/rebuild.ts`. The second one compares
the PostgreSQL copy with the ledger. It does not repair it. For bounded offline correction of existing derived fields on an isolated database copy, see [Projection repair](docs/gp2/handover/PROJECTION_REPAIR.md).

Stop with `fabric/stop.sh`, start again with `fabric/start.sh`. The full guide is in the
[runbook](docs/gp2/handover/RUNBOOK.md), and problems are listed in the
[knowledge base](docs/knowledge-base/10-setup-troubleshooting.md).

## Work on the code without Fabric

`LEDGER_MODE=local` runs the same contract code on a development ledger in PostgreSQL. It is not a blockchain and is
never evidence of one. The first-version dashboard alone needs no server: `npm run dev`.

| Command | Folder | Purpose |
|---|---|---|
| `npm run check`, `npm test`, `npm run build` | main folder | types, tests and build of the web application |
| `npm run check`, `npm test` | `wethaq-api` | types and tests of the API |
| `npm test` | `chaincode/shipment` | build and tests of the contract |
| `python3 -m unittest discover -s tests` | `forecast-service` | tests of the model |

Every pull request to `main` runs the [checks](.github/workflows/checks.yml) and the
[browser tests](.github/workflows/browser-qa.yml). The [Fabric tests](.github/workflows/fabric.yml) are started by hand,
so a green pull request does not mean that Fabric was tested again. The separate [GP2 Fabric guide cycle](.github/workflows/gp2-fabric.yml) runs on a disposable GitHub-hosted runner, manually or when its workflow changes, and checks the eight browser steps, ledger invariants, projection replay and a read-only repair dry run. Its results must be checked separately; a local-ledger pass is not Fabric evidence. The guide also exercises offline repair on a restored copy only. The separate [full A–Z acceptance workflow](.github/workflows/gp2-fabric-az.yml) checks S0–S15, including procurement, supplier delivery, discrepancies, forecast and verification. Neither workflow deploys to or modifies the team network. See the [1 January 2027 evidence](docs/gp2/evidence/gp2-fabric-ci-20270101/README.md).

## Documentation

* [Knowledge base](docs/knowledge-base/README.md) (Arabic): business logic, architecture, decisions, tests, known issues.
* [GP2 documents](docs/gp2/INDEX.md): requirements, design, evaluation evidence and handover.
* [Datasets and licenses](docs/DATASETS.md), [forecasting study](analysis/README.md), [forecast service](forecast-service/README.md).
* [Fabric network](fabric/README.md) and the [team's daily environment](fabric/recovered/README.md).
* API description: `wethaq-api/openapi.json`.
* First version (GP481 and early GP482): [walkthrough](docs/DEMO_WALKTHROUGH.md), [design system](docs/DESIGN_SYSTEM.md),
  [completion report](docs/gp482/FINAL_COMPLETION_REPORT.md), [test report](docs/gp482/FINAL_TEST_REPORT.md).

## Limits

* System data is synthetic or entered for demonstration. The offline study is the exception: it uses public historical
  demand of the UK Royal Air Force (5,000 parts, 1996-2002). No classified or current operational military data is present.
* All organizations run on one computer, so their separation is logical and not physical.
* Ten simultaneous writes on one part are slower than the 2-second target (NFR-03 is partially satisfied).
* A forecast only advises. Its accuracy on real WETHAQ demand is not known.
* A ledger record does not prove a physical delivery by itself.
* The portal theme uses local system fonts, avoiding the previous Google Fonts dependency.
* The full list is in [known issues](docs/knowledge-base/09-known-issues.md).
