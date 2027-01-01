import '../env.js';
import { loadConfig } from '../config.js';
import { postgres } from '../db.js';
import { startGp2 } from '../gp2/runtime.js';
import { createPortalApp } from '../gp2/portalApp.js';

const config = loadConfig();
// Local supply ledger is not a multiprocess Fabric substitute.
if (config.portal === 'all' || config.ledgerMode !== 'fabric') throw new Error('Isolated portal requires a single PORTAL and LEDGER_MODE=fabric');
const db = postgres(config.databaseUrl);
const gp2 = await startGp2(config, db);
const app = createPortalApp(db, config, gp2.options);
const server = app.listen(config.port, () => console.log(`Wethaq GP2 isolated portal: ${config.portal} on port ${config.port}`));
let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  server.close(async () => { await gp2.stop(); await db.close(); process.exit(0); });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
