/**
 * GP2 content check (WA-68): replays the blocks and compares the texts, readable serial numbers, serial movements and
 * forecast runs with the commitments on the ledger. It reads only, and says what it could not check. Exit code 1 if
 * something differs. Usage: npm run gp2:content. An operator tool, not an API route; run it next to gp2:rebuild.
 */
import '../env.js';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { postgres } from '../db.js';
import { contentCheck, NEVER_ON_LEDGER } from '../gp2/contentCheck.js';
import { fabricSupplyLedger } from '../gp2/fabricSupplyLedger.js';
import { readRoleIdentities } from '../gp2/ledger.js';
import { localSupplyLedger } from '../gp2/localSupplyLedger.js';

const config = loadConfig();
const db = postgres(config.databaseUrl);
const reader = new Map([...readRoleIdentities(path.resolve(config.roleIdentities))].filter(([, id]) => id.name === 'wq-auditor'));   // reads only (DBC-34)
const ledger = config.ledgerMode === 'local' ? await localSupplyLedger({ identities: reader, db }) : await fabricSupplyLedger({
  testNetworkPath: path.resolve(process.env.FABRIC_TEST_NETWORK || '../fabric/fabric-samples/test-network'),
  identityDir: path.resolve(process.env.FABRIC_IDENTITY_DIR || '../fabric/identities'),
  identities: reader, channel: process.env.FABRIC_CHANNEL || 'wethaq', chaincode: process.env.FABRIC_CHAINCODE || 'wethaq',
  endpoint: process.env.FABRIC_ORG1_ENDPOINT || 'localhost:7051'
});
try {
  const report = await contentCheck(db, ledger, { serialPepper: process.env.SERIAL_PEPPER || null });
  console.log(`Content check, blocks 0..${report.untilBlock}, ledger ${ledger.kind}: ${report.differences.length} differences`);
  for (const c of report.coverage) {
    console.log(`  ${c.object} (${c.table}): ${c.checked} checked, ${c.differences} differ`);
    for (const n of c.notChecked) console.log(`    NOT CHECKED ${n.count}: ${n.why}`);
  }
  console.log(`  NOT CHECKED, never on the ledger: ${NEVER_ON_LEDGER.join('; ')}`);
  for (const d of report.differences.slice(0, 50)) console.log(JSON.stringify(d));
  process.exitCode = report.differences.length ? 1 : 0;
} finally { await ledger.close(); await db.close(); }
