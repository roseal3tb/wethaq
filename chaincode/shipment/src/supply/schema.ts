/**
 * Input schema for GP2 write functions (Chaincode Design V1.2 §2.3 step 1). Every function takes one JSON envelope.
 * A field that is missing, of the wrong type, out of range or not in the schema is INVALID_INPUT: thrown before
 * anything is written, so nothing reaches the ledger.
 */
import { WqError } from './errors';

export type Field =
  | { type: 'id'; optional?: boolean }                     // identifier: letters, digits, '-', '_' (1-64)
  | { type: 'hash'; optional?: boolean }                   // SHA-256, 64 lowercase hex
  | { type: 'int'; min?: number; max?: number; optional?: boolean }
  | { type: 'instant'; optional?: boolean }                // ISO-8601 with an explicit offset
  | { type: 'date'; optional?: boolean }                   // calendar date YYYY-MM-DD
  | { type: 'bool'; optional?: boolean }
  | { type: 'scalar'; optional?: boolean }                 // a short identifier or a whole number (checked by the function)
  | { type: 'enum'; values: readonly string[]; optional?: boolean }
  | { type: 'object'; fields: Schema; optional?: boolean }
  | { type: 'list'; of: Field; maxItems: number; unique?: boolean; optional?: boolean };
export type Schema = Record<string, Field>;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** True for a well-formed identifier (the format every actorId, operationId and object id has). */
export const isIdentifier = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const HASH = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date (rejects 2026-02-30 and 2026-13-01). */
const isCalendarDate = (v: string) => { const ms = Date.parse(`${v}T00:00:00Z`); return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v; };
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

/** Fields every envelope carries: the stable operation id and the employee account that acts. */
export const ENVELOPE: Schema = { operationId: { type: 'id' }, actorId: { type: 'id' } };

function check(path: string, f: Field, v: unknown): void {
  const bad = (why: string) => { throw new WqError('INVALID_INPUT', `${path} ${why}`); };
  switch (f.type) {
    case 'id': if (typeof v !== 'string' || !ID.test(v)) bad('must be an identifier'); break;
    case 'hash': if (typeof v !== 'string' || !HASH.test(v)) bad('must be a SHA-256 hex digest'); break;
    case 'instant': if (typeof v !== 'string' || !INSTANT.test(v) || !Number.isFinite(Date.parse(v))) bad('must be an ISO-8601 instant with an offset'); break;
    case 'date': if (typeof v !== 'string' || !DATE.test(v) || !isCalendarDate(v)) bad('must be a date YYYY-MM-DD'); break;
    case 'scalar': if (!((typeof v === 'string' && ID.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v)))) bad('must be an identifier or a whole number'); break;
    case 'bool': if (typeof v !== 'boolean') bad('must be true or false'); break;
    case 'int':
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) bad('must be a whole number');
      if (f.min !== undefined && (v as number) < f.min) bad(`must be at least ${f.min}`);
      if (f.max !== undefined && (v as number) > f.max) bad(`must be at most ${f.max}`);
      break;
    case 'enum': if (typeof v !== 'string' || !f.values.includes(v)) bad(`must be one of ${f.values.join(', ')}`); break;
    case 'object': validateObject(path, f.fields, v); break;
    case 'list':
      if (!Array.isArray(v)) bad('must be a list');
      if ((v as unknown[]).length > f.maxItems) bad(`must have at most ${f.maxItems} items`);
      (v as unknown[]).forEach((x, i) => check(`${path}[${i}]`, f.of, x));
      if (f.unique && new Set((v as unknown[]).map(x => JSON.stringify(x))).size !== (v as unknown[]).length) bad('must not repeat an item');
      break;
  }
}

function validateObject(path: string, schema: Schema, value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new WqError('INVALID_INPUT', `${path || 'input'} must be an object`);
  const o = value as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!(k in schema)) throw new WqError('INVALID_INPUT', `${path ? path + '.' : ''}${k} is not an accepted field`);
  for (const [k, f] of Object.entries(schema)) {
    const p = path ? `${path}.${k}` : k;
    if (o[k] === undefined || o[k] === null) { if (!f.optional) throw new WqError('INVALID_INPUT', `${p} is required`); continue; }
    check(p, f, o[k]);
  }
}

/** Parses the envelope and checks it against the envelope fields plus the function's own schema. */
export function parseEnvelope<T>(raw: string, schema: Schema): T & { operationId: string; actorId: string } {
  if (typeof raw !== 'string' || raw.length > 64 * 1024) throw new WqError('INVALID_INPUT', 'envelope must be a JSON string of at most 64 KiB');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new WqError('INVALID_INPUT', 'envelope is not valid JSON'); }
  validateObject('', { ...ENVELOPE, ...schema }, value);
  return value as T & { operationId: string; actorId: string };
}
