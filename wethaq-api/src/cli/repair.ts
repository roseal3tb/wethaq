/** Offline operator tool. Never run apply against the original database. */
import '../env.js';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { postgres } from '../db.js';
import { readRoleIdentities } from '../gp2/ledger.js';
import { fabricSupplyLedger } from '../gp2/fabricSupplyLedger.js';
import { repairProjection } from '../gp2/repair.js';

const args = process.argv.slice(2);
const apply = args[0] === '--apply';
const confirmed = apply && args.length === 3 && args[1] === '--confirm-copy' ? args[2] : undefined;
if (args.length && !confirmed) throw new Error('Usage: npm run gp2:repair [-- --apply --confirm-copy <database_name_ending_in__repair>]');
const config = loadConfig();
if (config.ledgerMode !== 'fabric') throw new Error('Repair CLI requires a Fabric read-only auditor connection; local ledger is not recovery evidence');
const db = postgres(config.databaseUrl);
try {
  if (apply) {
    const name = (await db.query<{ name: string }>('SELECT current_database() AS name')).rows[0].name;
    if (name !== confirmed || !name.endsWith('_repair')) throw new Error('Apply refused: restore a backup into a separate database ending in _repair and confirm its exact name');
  }
  const all = readRoleIdentities(path.resolve(config.roleIdentities));
  const reader = new Map([...all].filter(([, id]) => id.name === 'wq-auditor'));
  const ledger = await fabricSupplyLedger({
    testNetworkPath: path.resolve(process.env.FABRIC_TEST_NETWORK || '../fabric/fabric-samples/test-network'),
    identityDir: path.resolve(process.env.FABRIC_IDENTITY_DIR || '../fabric/identities'),
    identities: reader, channel: process.env.FABRIC_CHANNEL || 'wethaq', chaincode: process.env.FABRIC_CHAINCODE || 'wethaq',
    endpoint: process.env.FABRIC_ORG1_ENDPOINT || 'localhost:7051'
  });
  try {
    const report = await repairProjection(db, ledger, { apply });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = !report.repairable || (!apply && report.typedDifferences.length) ? 1 : 0;
  } finally { await ledger.close(); }
} finally { await db.close(); }
