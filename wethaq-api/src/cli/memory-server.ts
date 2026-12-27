/**
 * Self-contained API for quick demonstrations and the live-mode browser tests: an in-memory
 * PostgreSQL (PGlite), the local development ledger and freshly seeded data. Nothing is saved.
 * Needs no Docker. Run with: npm run dev:memory
 */
import '../env.js';
import { createApp } from '../app.js';
import { localLedger } from '../ledger/local.js';
import { seed } from '../seed.js';
import { testDb } from '../../test/helpers.js';
import { fileURLToPath } from 'node:url';
import { readRoleIdentities } from '../gp2/ledger.js';
import { localSupplyLedger } from '../gp2/localSupplyLedger.js';
import { startProjector } from '../gp2/projector.js';
import { watchProjector } from '../gp2/projectorHealth.js';
import { startResumer } from '../gp2/resumer.js';
import { PORTALS } from '../gp2/routes.js';

const port = Number(process.env.PORT || 4000);
const db = await testDb();
const ledger = localLedger(db);
await seed(db, ledger, { password: process.env.DEMO_PASSWORD || 'demo' });
// GP2: the local supply ledger runs the real WethaqSupply code in-process (not Fabric evidence).
const identities = readRoleIdentities(fileURLToPath(new URL('../../../fabric/role-identities.conf', import.meta.url)));
const supply = await localSupplyLedger({ identities, db });
startResumer({ db, ledger: supply }, { portals: PORTALS, reconcileAlertMs: 15 * 60_000, intervalMs: 10_000 });
const projector = startProjector(db, supply, { useLock: false });
createApp({ db, ledger, config: { jwtSecret: process.env.JWT_SECRET || 'wethaq-memory-secret', jwtTtl: '8h', demoRoleSwitch: true },
  gp2: { ledger: supply, identities, portals: PORTALS, projectorHealth: watchProjector(db, supply, projector.state).check } })
  .listen(port, '127.0.0.1', () => console.log(`Wethaq API (in-memory database, local development ledger) on http://127.0.0.1:${port}/api`));
