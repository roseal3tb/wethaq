/**
 * WA-68: the stored content that rebuild.ts does not compare, checked against the ledger.
 *
 * rebuild.ts proves that ledger_state and the typed tables equal the blocks. Texts, readable serial numbers, the serial
 * movement history and forecast values are not copies of a ledger value, so it says nothing about them. This check
 * replays the blocks again and follows the commitment each of them has:
 *   op~ on the ledger holds SHA-256 of everything the API sent  ->  operations.ledger_args must give the same hash
 *   -> those arguments hold the hash of each text and of the forecast run, and the serial ids  ->  the stored content.
 * So a person who changes a text together with its stored hash, or forecast values together with the run's hash, is found.
 *
 * It states what it could not check, and never counts that as a match. It reads only, and prints ids, never a text or a
 * readable serial number. Content that never had a commitment stays outside it: see NEVER_ON_LEDGER.
 */
import { createHash } from 'node:crypto';
import type { Db, Queryable } from '../db.js';
import { canonicalRun, type RunRow, type ValueRow } from './forecasting.js';
import type { SupplyLedger } from './ledger.js';
import { ledgerPayloadHash } from './operations.js';
import { serialId } from './phase01Routes.js';
import { movementOf, type SerialState } from './projection.js';
import { readCheckpoint, supplyWrites } from './projector.js';
import { textCommitmentHash } from './textCommitment.js';

type Json = Record<string, unknown>;
export interface ContentDifference { object: string; key: string; detail: string }
export interface Coverage { object: string; table: string; checked: number; differences: number; notChecked: { count: number; why: string }[] }
export interface ContentReport { untilBlock: number; coverage: Coverage[]; differences: ContentDifference[] }

/** Each text kind: the argument that holds its hash, and the argument that names its object. null: no hash is sent for it. */
export const TEXTS: Record<string, { arg: string; id: (a: Json) => unknown } | null> = {
  'req.reason': { arg: 'reasonHash', id: a => a.requestId },
  'req.cancel_reason': { arg: 'reasonHash', id: a => a.requestId },
  'req.cancellation_reason': { arg: 'reasonHash', id: a => a.requestId },
  'req.cancellation_decision': { arg: 'decisionHash', id: a => a.requestId },
  'req.reduction_reason': { arg: 'reductionReasonHash', id: a => a.requestId },
  'req.repeat_warning_reason': { arg: 'repeatWarningReasonHash', id: a => a.requestId },
  'req.decision': { arg: 'decisionHash', id: a => a.requestId },
  'req.settlement_reason': { arg: 'reasonHash', id: a => a.requestId },
  'stock.opening_source': { arg: 'sourceHash', id: a => `${a.partId}/${a.locationId}` },
  'pn.reason': { arg: 'reasonHash', id: a => a.needId },
  'pn.decision': { arg: 'decisionHash', id: a => a.needId },
  'pn.purchase_rejection': { arg: 'decisionHash', id: a => a.needId },
  'po.decline_reason': { arg: 'declineReasonHash', id: a => a.poId },
  'po.date_reason': { arg: 'reasonHash', id: a => a.poId },
  'po.date_decision': { arg: 'decisionHash', id: a => a.poId },
  'po.withdrawal_reason': { arg: 'reasonHash', id: a => a.poId },
  'po.acceptance': null,
  'shp.carrier_decline': { arg: 'reasonHash', id: a => a.shipmentId },
  'shp.carrier_release': { arg: 'reasonHash', id: a => a.shipmentId },
  'shp.transport_note': { arg: 'noteHash', id: a => a.shipmentId },
  'rcv.note': null,
  'dsc.reason': null,
  'dsc.decision': { arg: 'decisionHash', id: a => a.discrepancyId },
  'dsc.disposition': { arg: 'dispositionHash', id: a => a.discrepancyId },
  'operation.void_reason': { arg: 'reasonHash', id: a => a.targetOperationId }
};
const TEXT_ARGS = [...new Set(Object.values(TEXTS).flatMap(t => (t ? [t.arg] : [])))];

/** Kept in PostgreSQL only. Nothing on the ledger can say whether these were changed. */
export const NEVER_ON_LEDGER = [
  'accounts, roles and scopes', 'names and descriptions of parts, locations, units, suppliers and carriers', 'reference lists and settings (lead times, delivery times, service level)',
  'alerts, notifications and manual estimates', 'the monthly demand series and forecast runs that no purchase need was made from', 'the audit log and integrity findings', 'the GP1 tables'
];

interface LedgerOp { opType: string; actorId?: string; payloadHash: string; outcome: string }
interface ExpectedMovement { part: string; from: string | null; to: string | null; block: number; txIndex: number }
interface Replay { operations: Map<string, LedgerOp>; forecastNeeds: Map<string, string>; serials: Set<string>; movements: Map<string, ExpectedMovement> }

async function replay(ledger: Pick<SupplyLedger, 'blocks'>, untilBlock: number): Promise<Replay> {
  const out: Replay = { operations: new Map(), forecastNeeds: new Map(), serials: new Set(), movements: new Map() };
  const state = new Map<string, SerialState>(); const destination = new Map<string, string | null>(); const last = new Map<string, string>();
  if (untilBlock < 0) return out;
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const finish = (err?: unknown) => { if (done) return; done = true; if (err) reject(err as Error); else resolve(); };
    const stop = ledger.blocks(0, async (block, txs) => {
      if (done || block > untilBlock) return;
      try {
        for (const tx of txs) if (tx.code === 'VALID') for (const w of supplyWrites(tx.writes)) {
          if (w.value === null) continue;
          const v = JSON.parse(w.value) as Json;
          if (w.type === 'op') out.operations.set(w.attributes[0], v as unknown as LedgerOp);
          else if (w.type === 'pn' && typeof v.forecastHash === 'string') out.forecastNeeds.set(w.attributes[0], v.forecastHash);
          else if (w.type === 'shp') destination.set(w.attributes[0], (v.to as string) ?? null);
          else if (w.type === 'ser') {
            const [part, sid] = w.attributes;
            const m = await movementOf(state.get(sid), v as unknown as SerialState, { lastShipment: async () => last.get(sid), destination: async id => destination.get(id) ?? null });
            const key = m && `${m.shipmentId}/${sid}/${m.event}`;
            if (m && key && !out.movements.has(key)) { out.movements.set(key, { part, from: m.from, to: m.to, block, txIndex: tx.txIndex }); last.set(sid, m.shipmentId); }
            state.set(sid, v as unknown as SerialState); out.serials.add(`${part}/${sid}`);
          }
        }
        if (block >= untilBlock) { stop(); finish(); }
      } catch (err) { stop(); finish(err); }
    }, finish);
  });
  // ser~ is written before shp~ in the same transaction, so a listed serial's destination is known only now (as in the projector).
  for (const [key, m] of out.movements) if (key.endsWith('/Listed')) m.to ??= destination.get(key.split('/')[0]) ?? null;
  return out;
}

export async function contentCheck(db: Db, ledger: Pick<SupplyLedger, 'blocks'>, opts: { serialPepper: string | null }): Promise<ContentReport> {
  const cp = await readCheckpoint(db);
  const untilBlock = cp ? (cp.complete ? cp.block : cp.block - 1) : -1;
  const chain = await replay(ledger, untilBlock);
  const differences: ContentDifference[] = []; const coverage: Coverage[] = [];
  const section = (object: string, table: string) => {
    const c: Coverage = { object, table, checked: 0, differences: 0, notChecked: [] }; coverage.push(c);
    return {
      checked: () => { c.checked++; },
      differs: (key: string, detail: string) => { c.differences++; differences.push({ object, key, detail }); },
      skip: (why: string, count = 1) => { const n = c.notChecked.find(x => x.why === why); if (n) n.count += count; else if (count) c.notChecked.push({ count, why }); }
    };
  };

  await db.transaction(async q => {
    const args = await operations(q, chain, untilBlock, section('operation', 'operations'));
    await texts(q, chain, args, section('text', 'gp2_content'));
    await serialNumbers(q, chain, opts.serialPepper, section('serial number', 'serial_numbers'));
    await movements(q, chain, untilBlock, section('serial movement', 'serial_movements'));
    await forecasts(q, chain, args, section('forecast run', 'forecast_runs, forecast_values'));
  });
  return { untilBlock, coverage, differences };
}

interface Section { checked(): void; differs(key: string, detail: string): void; skip(why: string, count?: number): void }

/** The stored arguments of every operation on the ledger. Returns only those that give the ledger's own hash. */
async function operations(q: Queryable, chain: Replay, untilBlock: number, s: Section): Promise<Map<string, Json>> {
  const rows = (await q.query<{ operation_id: string; user_id: string; kind: string; state: string; ledger_args: Json; later: boolean; applied: boolean }>(`SELECT o.operation_id, o.user_id, o.kind, o.state, o.ledger_args,
      o.projection_status = 'applied' AS applied, EXISTS (SELECT 1 FROM ledger_state l WHERE l.object_type = 'op' AND l.attributes = ARRAY[o.operation_id] AND l.ledger_block > $1) AS later FROM operations o`, [untilBlock])).rows;
  const trusted = new Map<string, Json>(); const stored = new Set<string>();
  const expected: Record<string, string> = { Committed: 'committed', Rejected: 'rejected', Voided: 'voided' };
  for (const r of rows) {
    stored.add(r.operation_id);
    const on = chain.operations.get(r.operation_id);
    if (!on) {
      if (['committed', 'rejected', 'voided'].includes(r.state) && r.applied && !r.later) { s.checked(); s.differs(r.operation_id, `stored as ${r.state}, but the ledger has no such operation`); }
      else s.skip('not on the ledger: waiting, failed, or newer than the last block compared');
      continue;
    }
    s.checked();
    const wrong: string[] = [];
    if (ledgerPayloadHash(r.kind, r.ledger_args) !== on.payloadHash) wrong.push('the stored arguments do not give the hash on the ledger');
    if (r.kind !== on.opType) wrong.push('another operation type');
    if (on.actorId !== undefined && (r.user_id !== on.actorId || r.ledger_args.actorId !== on.actorId)) wrong.push('another person');
    if (['committed', 'rejected', 'voided'].includes(r.state) && r.state !== expected[on.outcome]) wrong.push(`stored as ${r.state}, on the ledger ${on.outcome}`);
    if (wrong.length) s.differs(r.operation_id, wrong.join('; '));
    if (!wrong.length) trusted.set(r.operation_id, r.ledger_args);
  }
  for (const id of chain.operations.keys()) if (!stored.has(id)) { s.checked(); s.differs(id, 'on the ledger, but not stored here: made without the API, or removed'); }
  return trusted;
}

async function texts(q: Queryable, chain: Replay, args: Map<string, Json>, s: Section) {
  const rows = (await q.query<{ ref_type: string; ref_id: string; field: string; operation_id: string; text: string; text_hash: string; commitment_nonce: string | null }>(
    'SELECT ref_type, ref_id, field, operation_id, text, text_hash, commitment_nonce FROM gp2_content')).rows;
  const present = new Set<string>();
  for (const r of rows) {
    const kind = `${r.ref_type}.${r.field}`; const key = `${kind} ${r.ref_id}`; const rule = TEXTS[kind];
    if (rule === undefined) { s.checked(); s.differs(key, 'a kind of text this check does not know'); continue; }
    if (rule === null) { s.skip('no hash of this text is sent to the ledger (receipt note, reason of a discrepancy, comment of an acceptance)'); continue; }
    if (!chain.operations.has(r.operation_id)) { s.skip('its operation is not on the ledger'); continue; }
    const a = args.get(r.operation_id);
    if (!a) { s.skip('its operation already differs, so its hash cannot be trusted'); continue; }
    s.checked(); present.add(`${r.operation_id}/${rule.arg}`);
    const onLedger = a[rule.arg];
    if (rule.id(a) !== r.ref_id) s.differs(key, 'stored under another object than the one its operation names');
    else if (textCommitmentHash(r.text, r.commitment_nonce) !== onLedger || r.text_hash !== onLedger) s.differs(key, 'the text does not give the hash on the ledger');
  }
  for (const [id, a] of args) for (const arg of TEXT_ARGS) if (typeof a[arg] === 'string' && !present.has(`${id}/${arg}`)) { s.checked(); s.differs(`${id} ${arg}`, 'the ledger has the hash of a text that is missing here'); }
}

async function serialNumbers(q: Queryable, chain: Replay, pepper: string | null, s: Section) {
  const rows = (await q.query<{ sid: string; part_id: string; serial_no: string }>('SELECT sid, part_id, serial_no FROM serial_numbers')).rows;
  const named = new Set(rows.map(r => `${r.part_id}/${r.sid}`));
  if (pepper === null) s.skip('SERIAL_PEPPER is not set for this command', rows.length);
  else for (const r of rows) {
    if (!chain.serials.has(`${r.part_id}/${r.sid}`)) { s.skip('its serial id is not on the ledger'); continue; }
    s.checked();
    if (serialId(pepper, r.part_id, r.serial_no) !== r.sid) s.differs(`${r.part_id}/${r.sid}`, 'the readable number does not give the serial id on the ledger');
  }
  for (const k of chain.serials) if (!named.has(k)) { s.checked(); s.differs(k, 'a serial on the ledger without its readable number'); }
}

async function movements(q: Queryable, chain: Replay, untilBlock: number, s: Section) {
  const rows = (await q.query<{ key: string; part_id: string; from_ref: string | null; to_ref: string | null; ledger_block: string; ledger_tx_index: number }>(
    `SELECT shipment_id || '/' || sid || '/' || event AS key, part_id, from_ref, to_ref, ledger_block, ledger_tx_index FROM serial_movements WHERE ledger_block <= $1`, [untilBlock])).rows;
  const seen = new Set<string>();
  for (const r of rows) {
    s.checked(); seen.add(r.key);
    const e = chain.movements.get(r.key);
    if (!e) { s.differs(r.key, 'a movement the ledger does not explain'); continue; }
    const wrong = [['part', r.part_id, e.part], ['from', r.from_ref, e.from], ['to', r.to_ref, e.to], ['position', `${r.ledger_block}:${r.ledger_tx_index}`, `${e.block}:${e.txIndex}`]].filter(([, a, b]) => a !== b).map(([n]) => n);
    if (wrong.length) s.differs(r.key, `differs in ${wrong.join(', ')}`);
  }
  for (const k of chain.movements.keys()) if (!seen.has(k)) { s.checked(); s.differs(k, 'a movement on the ledger that is missing here'); }
}

/** The runs a purchase need was made from: their hash is on the ledger twice, in the need and in its operation. */
async function forecasts(q: Queryable, chain: Replay, args: Map<string, Json>, s: Section) {
  const runs = new Map((await q.query<RunRow>("SELECT * FROM forecast_runs WHERE state = 'succeeded'")).rows.map(r => [r.run_id, r]));
  const used = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const a of args.values()) if (typeof a.forecastHash === 'string' && chain.forecastNeeds.get(String(a.needId)) === a.forecastHash) {
    const id = String(a.forecastRunId); used.set(id, (used.get(id) ?? new Set()).add(a.forecastHash)); seen.add(String(a.needId));
  }
  for (const [id, hashes] of used) {
    s.checked();
    const run = runs.get(id);
    if (!run) { s.differs(id, 'a purchase need on the ledger names this run, and it is missing here'); continue; }
    const values = (await q.query<ValueRow>('SELECT * FROM forecast_values WHERE run_id = $1', [id])).rows;
    const now = createHash('sha256').update(canonicalRun(run, values)).digest('hex');
    if ([...hashes].some(h => h !== now || h !== run.sha256)) s.differs(id, 'the stored forecast does not give the hash on the ledger');
  }
  s.skip('no purchase need was made from the run, so its hash is not on the ledger', [...runs.keys()].filter(id => !used.has(id)).length);
  s.skip('the operation of the need already differs, so the run it names cannot be trusted', [...chain.forecastNeeds.keys()].filter(n => !seen.has(n)).length);
}
