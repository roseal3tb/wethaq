/**
 * GP2 per-block invariant check (G2 item 2, P2-07): replays every block's VALID WethaqSupply write sets in memory,
 * in ledger order, and after EACH block checks every stock and request record and every shipment:
 *   - no negative quantity in stock~, req~ or shp~;
 *   - stock.reserved <= stock.onHand;
 *   - stock.reserved = Σ reserved of the requests of that part and warehouse;
 *   - a decided request's seven states sum to its approved quantity;
 *   - a shipment's accepted + rejected + shortDeclared + awaiting = shipped;
 *   - a purchase order's six buckets sum to ordered (PO-INV-1), a need's four to qty (PN-INV-1);
 *   - stock.onOrder = Σ open (unshipped + inTransit + disputed) of the part's orders at that warehouse (FDP-01).
 * It reads the chain itself (not PostgreSQL), so it also covers the blocks between two projector passes.
 * Usage: npx tsx src/cli/blockcheck.ts [--until <block>] [--part <partId>]... Exit code 1 on any violation.
 * --part also prints, for that part, the highest Σ reserved seen in any block (CT-X2a).
 */
import '../env.js';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { postgres } from '../db.js';
import { readRoleIdentities, type SupplyLedger } from '../gp2/ledger.js';
import { localSupplyLedger } from '../gp2/localSupplyLedger.js';
import { fabricSupplyLedger } from '../gp2/fabricSupplyLedger.js';
import { readCheckpoint } from '../gp2/projector.js';

type Rec = Record<string, unknown>;
const parts = (key: string) => key.split('\u0000').join('\u2400').split('\u2400').filter(Boolean);

export interface BlockViolation { block: number; key: string; problem: string }
export interface BlockCheckReport { blocks: number; untilBlock: number; violations: BlockViolation[]; maxReserved: Record<string, number>; checks: number }

/** Checks the in-memory state after one block. */
export function checkState(state: Map<string, Rec>, block: number, out: BlockViolation[]): number {
  let checks = 0;
  const reservedByStock = new Map<string, number>();
  const onOrderByStock = new Map<string, number>();
  const neg = (key: string, o: unknown, where: string) => {
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o as Rec)) {
      if (typeof v === 'number' && v < 0) out.push({ block, key, problem: `${where}${k} = ${v}` });
      else if (v && typeof v === 'object' && !Array.isArray(v)) neg(key, v, `${where}${k}.`);
    }
  };
  for (const [key, v] of state) {
    const [type, ...rest] = parts(key);
    if (type === 'req') {
      checks++;
      neg(key, v.qty, 'qty.');
      const q = v.qty as Record<string, number> | undefined;
      if (q && typeof v.approvedQty === 'number') {
        const sum = Object.values(q).reduce((a, b) => a + b, 0);
        if (sum !== v.approvedQty) out.push({ block, key, problem: `Σ states ${sum} ≠ approved ${v.approvedQty}` });
        const sk = `${v.partId}|${v.warehouseId}`;
        reservedByStock.set(sk, (reservedByStock.get(sk) ?? 0) + (q.reserved ?? 0));
      }
    } else if (type === 'stock') {
      checks++;
      neg(key, v, '');
      if ((v.reserved as number) > (v.onHand as number)) out.push({ block, key, problem: `reserved ${String(v.reserved)} > onHand ${String(v.onHand)}` });
    } else if (type === 'shp') {
      checks++;
      neg(key, v, '');
      const sum = (v.accepted as number) + (v.rejected as number) + (v.shortDeclared as number) + (v.awaiting as number);
      if (sum !== v.shipped) out.push({ block, key, problem: `accepted+rejected+short+awaiting ${sum} ≠ shipped ${String(v.shipped)}` });
    } else if (type === 'po') {
      checks++;
      neg(key, v, '');
      const open = (v.unshipped as number) + (v.inTransit as number) + (v.disputed as number);
      const sum = open + (v.accepted as number) + (v.shortClosed as number) + (v.declined as number) + ((v.withdrawn as number | undefined) ?? 0);
      if (sum !== v.ordered) out.push({ block, key, problem: `PO-INV-1: buckets ${sum} ≠ ordered ${String(v.ordered)}` });
      const sk = `${v.partId}|${v.loc}`;
      onOrderByStock.set(sk, (onOrderByStock.get(sk) ?? 0) + open);
    } else if (type === 'pn') {
      checks++;
      neg(key, v, '');
      const sum = (v.unordered as number) + (v.onOrder as number) + (v.delivered as number) + (v.closed as number);
      if (sum !== v.qty) out.push({ block, key, problem: `PN-INV-1: buckets ${sum} ≠ qty ${String(v.qty)}` });
    } else continue;
    void rest;
  }
  for (const [key, v] of state) {
    const [type, part, loc] = parts(key);
    if (type !== 'stock') continue;
    const sum = reservedByStock.get(`${part}|${loc}`) ?? 0;
    if (sum !== v.reserved) out.push({ block, key, problem: `stock.reserved ${String(v.reserved)} ≠ Σ request reserved ${sum}` });
    const ordered = onOrderByStock.get(`${part}|${loc}`) ?? 0;
    if (ordered !== (v.onOrder ?? 0)) out.push({ block, key, problem: `stock.onOrder ${String(v.onOrder)} ≠ Σ open order quantity ${ordered}` });
  }
  return checks;
}

export async function blockcheck(ledger: SupplyLedger, untilBlock: number, watch: string[] = []): Promise<BlockCheckReport> {
  const state = new Map<string, Rec>();
  const violations: BlockViolation[] = [];
  const maxReserved: Record<string, number> = Object.fromEntries(watch.map(p => [p, 0]));
  let blocks = 0; let checks = 0;
  if (untilBlock >= 0) {
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const stop = ledger.blocks(0, async (block, txs) => {
        if (done || block > untilBlock) return;
        for (const tx of txs) {
          if (tx.code !== 'VALID') continue;
          for (const w of tx.writes) {
            if (w.value === null) state.delete(w.key);
            else { try { state.set(w.key, JSON.parse(w.value) as Rec); } catch { /* not a JSON record */ } }
          }
        }
        blocks++;
        checks += checkState(state, block, violations);
        for (const p of watch) for (const [key, v] of state) {
          const [type, part] = parts(key);
          if (type === 'stock' && part === p) maxReserved[p] = Math.max(maxReserved[p], v.reserved as number);
        }
        if (block >= untilBlock) { done = true; stop(); resolve(); }
      }, err => { done = true; reject(err); });
    });
  }
  return { blocks, untilBlock, violations, maxReserved, checks };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  const db = postgres(config.databaseUrl);
  const at = process.argv.indexOf('--until');
  const watch = process.argv.flatMap((a, i) => (a === '--part' ? [process.argv[i + 1]] : []));
  const all = readRoleIdentities(path.resolve(config.roleIdentities));
  const reader = new Map([...all].filter(([, id]) => id.name === 'wq-auditor'));
  const ledger = config.ledgerMode === 'local' ? await localSupplyLedger({ identities: reader, db }) : await fabricSupplyLedger({
    testNetworkPath: path.resolve(process.env.FABRIC_TEST_NETWORK || '../fabric/fabric-samples/test-network'),
    identityDir: path.resolve(process.env.FABRIC_IDENTITY_DIR || '../fabric/identities'),
    identities: reader, channel: process.env.FABRIC_CHANNEL || 'wethaq', chaincode: process.env.FABRIC_CHAINCODE || 'wethaq',
    endpoint: process.env.FABRIC_ORG1_ENDPOINT || 'localhost:7051'
  });
  try {
    const cp = await readCheckpoint(db);
    const until = at > 0 ? Number(process.argv[at + 1]) : (cp ? (cp.complete ? cp.block : cp.block - 1) : -1);
    const r = await blockcheck(ledger, until, watch);
    console.log(`Checked blocks 0..${r.untilBlock} (${r.blocks} blocks, ${r.checks} record checks): ${r.violations.length} violations`);
    for (const p of watch) console.log(`max Σ reserved in any block for ${p}: ${r.maxReserved[p]}`);
    for (const v of r.violations.slice(0, 50)) console.log(JSON.stringify(v));
    process.exitCode = r.violations.length ? 1 : 0;
  } finally { await ledger.close(); await db.close(); }
}
