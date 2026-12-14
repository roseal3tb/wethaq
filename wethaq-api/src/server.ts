import './env.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { postgres } from './db.js';
import { createLedger } from './ledger/index.js';
import { startGp2 } from './gp2/runtime.js';

const config = loadConfig();
const db = postgres(config.databaseUrl);
const ledger = await createLedger(config, db);
const gp2 = await startGp2(config, db);
const app = createApp({ db, ledger, config, gp2: gp2.options });
const server = app.listen(config.port, () => {
  console.log(`Wethaq API listening on http://127.0.0.1:${config.port}/api (ledger: ${ledger.kind}; GP2 portals: ${gp2.options.portals.join(', ')}, supply ledger: ${gp2.ledger.kind})`);
  if (ledger.kind === 'local') console.log('Note: the local development ledger is in use; records are not written to Hyperledger Fabric.');
});
const shutdown = () => server.close(async () => { await app.sync.stop(); await gp2.stop(); await ledger.close(); await db.close(); process.exit(0); });
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
