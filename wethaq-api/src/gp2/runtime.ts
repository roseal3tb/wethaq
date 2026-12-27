/**
 * Starts GP2 in an API process: the supply ledger (local or Fabric), the Resumer for this process's portals, and the
 * Projector in the process that serves ops (DBC-17; it holds an advisory lock, so a second copy waits).
 */
import path from 'node:path';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { Gp2AppOptions } from '../app.js';
import { readRoleIdentities, type RoleIdentity, type SupplyLedger } from './ledger.js';
import { localSupplyLedger } from './localSupplyLedger.js';
import { fabricSupplyLedger } from './fabricSupplyLedger.js';
import { startResumer } from './resumer.js';
import { enqueueContinueAllocation } from './phase02Routes.js';
import { evaluateForecastAlerts } from './forecasting.js';
import { logger } from '../logger.js';
import { startProjector } from './projector.js';
import { watchProjector } from './projectorHealth.js';
import { PORTALS } from './routes.js';
import type { Portal } from './operations.js';

const PORTAL_ORG: Record<Portal, number> = { ops: 1, unit: 2, supplier: 3, delivery: 4 };

export async function startGp2(config: Config, db: Db, env: NodeJS.ProcessEnv = process.env) {
  const all = readRoleIdentities(path.resolve(config.roleIdentities));
  const portals: Portal[] = config.portal === 'all' ? PORTALS : [config.portal];
  // A portal process holds only its organization's identities (Architecture V1.3 §6.2).
  const identities = new Map<string, RoleIdentity>([...all].filter(([, id]) => portals.some(p => PORTAL_ORG[p] === id.org)));
  let ledger: SupplyLedger;
  if (config.ledgerMode === 'local') ledger = await localSupplyLedger({ identities, db });
  else {
    ledger = await fabricSupplyLedger({
      testNetworkPath: path.resolve(env.FABRIC_TEST_NETWORK || '../fabric/fabric-samples/test-network'),
      identityDir: path.resolve(env.FABRIC_IDENTITY_DIR || '../fabric/identities'),
      identities, channel: env.FABRIC_CHANNEL || 'wethaq', chaincode: env.FABRIC_CHAINCODE || 'wethaq',
      endpoint: env.FABRIC_ORG1_ENDPOINT || 'localhost:7051'
    });
  }
  const settings = { commitWaitMs: config.commitWaitMs, mvccRetries: config.mvccRetries };
  // The ops process also runs the Alert Evaluator (FDP-10) before each pass; a failure there must not stop the Resumer.
  const beforePass = portals.includes('ops') ? async () => {
    await enqueueContinueAllocation(db, identities);
    try { await evaluateForecastAlerts(db); } catch (e) { logger.error('gp2_forecast_alerts_failed', { error: String(e) }); }
  } : undefined;
  const resumer = startResumer({ db, ledger, settings }, { portals, reconcileAlertMs: config.reconcileAlertMs, intervalMs: config.resumeIntervalMs, beforePass });
  const projector = portals.includes('ops') ? startProjector(db, ledger) : null;
  const health = projector ? watchProjector(db, ledger, projector.state) : null;
  const options: Gp2AppOptions = { ledger, identities: all, portals, settings, reconcileAlertMs: config.reconcileAlertMs, serialPepper: env.SERIAL_PEPPER || null, projectorHealth: health?.check };
  return {
    options, ledger, resumer, projector,
    async stop() { resumer.stop(); health?.stop(); projector?.stop(); await ledger.close(); }
  };
}
