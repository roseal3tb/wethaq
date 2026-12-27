/**
 * GP2 ledger rebuild check (P0-17, DBC-18): replays every block from 0 into ledger_state_rebuild with the
 * Projector's applyWriteSet and compares the result with ledger_state. Exit code 1 if they differ.
 * Usage: npm run gp2:rebuild [-- --until <block>]. An operator tool, not an API route (API Design §6).
 */
import '../env.js';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { postgres } from '../db.js';
import { readRoleIdentities } from '../gp2/ledger.js';
import { localSupplyLedger } from '../gp2/localSupplyLedger.js';
import { fabricSupplyLedger } from '../gp2/fabricSupplyLedger.js';
import { rebuild } from '../gp2/rebuild.js';

const config = loadConfig();
const db = postgres(config.databaseUrl);
const at = process.argv.indexOf('--until');
const untilBlock = at > 0 ? Number(process.argv[at + 1]) : undefined;
const all = readRoleIdentities(path.resolve(config.roleIdentities));
const reader = new Map([...all].filter(([, id]) => id.name === 'wq-auditor'));   // reads only (DBC-34)
const ledger = config.ledgerMode === 'local' ? await localSupplyLedger({ identities: reader, db }) : await fabricSupplyLedger({
  testNetworkPath: path.resolve(process.env.FABRIC_TEST_NETWORK || '../fabric/fabric-samples/test-network'),
  identityDir: path.resolve(process.env.FABRIC_IDENTITY_DIR || '../fabric/identities'),
  identities: reader, channel: process.env.FABRIC_CHANNEL || 'wethaq', chaincode: process.env.FABRIC_CHAINCODE || 'wethaq',
  endpoint: process.env.FABRIC_ORG1_ENDPOINT || 'localhost:7051'
});
try {
  const report = await rebuild(db, ledger, { untilBlock });
  console.log(`Rebuilt blocks 0..${report.untilBlock} (${report.blocks} blocks): ${report.keys} keys, ${report.differences.length} differences, ${report.typedDifferences.length} typed-table differences`);
  if (report.demoRows) console.log(`${report.demoRows} rows are synthetic demonstration history (requests RQ-HX-..., policies at block 0): written straight into PostgreSQL, never on the ledger, not compared`);
  for (const d of [...report.differences, ...report.typedDifferences].slice(0, 50)) console.log(JSON.stringify(d));
  process.exitCode = report.differences.length || report.typedDifferences.length ? 1 : 0;
} finally { await ledger.close(); await db.close(); }
