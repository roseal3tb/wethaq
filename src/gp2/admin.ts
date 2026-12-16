/** Closure patch API client and helpers for A-01 Users (Admin) and AU Audit (Auditor). */
import { call } from './api';

export type Portal = 'ops' | 'unit' | 'supplier' | 'delivery';
export interface Scope { unitId?: string; supplierId?: string; carrierId?: string }
export interface Account { id: string; name: string; email: string; portal: Portal | null; roles: string[]; active: boolean; scope: Scope; mustChangePassword: boolean; version: number; gp1Role: string | null; lastSeen: string; createdAt: string }
export interface Ref { id: string; name: string }
export interface Scopes { roles: Record<Portal, string[]>; units: Ref[]; suppliers: Ref[]; carriers: Ref[] }
export interface Change { id: number; at: string; actorId: string; actorName: string | null; targetId: string; targetName: string | null; action: string; before: Access | null; after: Access & { mustChangePassword?: boolean } }
export interface Access { portal?: Portal | null; roles?: string[]; active?: boolean; scope?: Scope }
export interface LogEntry { id: number; at: string; userId: string | null; action: string; target: string | null; outcome: string; detail: Record<string, unknown> }
export interface Finding { findingId: string; refType: string; refId: string; field: string; kind: string; onchainHash: string | null; offchainHash: string | null; detectedAt: string; detectedBy: string; status: string; note: string | null }
export interface LedgerRecord { operationId: string; actorId: string; actorName: string | null; portal: string; kind: string; refType: string; refId: string; outcome: string; rule: string | null; createdAt: string }

const get = <T,>(path: string) => call<T>('ops', path).then(r => r.body);
export const adminApi = {
  users: () => get<{ items: Account[] }>('/ops/admin/users').then(r => r.items),
  scopes: () => get<Scopes>('/ops/admin/scopes'),
  create: (b: Record<string, unknown>) => call<{ user: Account; temporaryPassword: string }>('ops', '/ops/admin/users', { method: 'POST', body: b }).then(r => r.body),
  update: (id: string, b: Record<string, unknown>) => call<{ user: Account }>('ops', `/ops/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: b }).then(r => r.body),
  reset: (id: string) => call<{ user: Account; temporaryPassword: string }>('ops', `/ops/admin/users/${encodeURIComponent(id)}/reset-password`, { method: 'POST', body: {} }).then(r => r.body),
  changes: (userId?: string) => get<{ items: Change[] }>(`/ops/audit/permission-changes${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`).then(r => r.items),
  log: (action?: string) => get<{ items: LogEntry[] }>(`/ops/audit/log${action ? `?action=${encodeURIComponent(action)}` : ''}`).then(r => r.items),
  records: (outcome?: string) => get<{ items: LedgerRecord[] }>(`/ops/audit/ledger-records${outcome ? `?outcome=${outcome}` : ''}`).then(r => r.items),
  findings: (all: boolean) => get<{ items: Finding[] }>(`/ops/audit/integrity-findings${all ? '?status=all' : ''}`).then(r => r.items)
};

/** The role sets the compatibility matrix allows (FDP-08 §3): one role, or Requester + Receiver. */
export function roleChoices(roles: Record<Portal, string[]>) {
  const out: { portal: Portal; roles: string[]; label: string }[] = [];
  for (const p of Object.keys(roles) as Portal[]) for (const r of roles[p]) out.push({ portal: p, roles: [r], label: r });
  out.push({ portal: 'unit', roles: ['Receiver', 'Requester'], label: 'Requester + Receiver' });
  return out;
}
export const PORTAL_LABEL: Record<Portal, string> = { ops: 'Operations', unit: 'Unit', supplier: 'Supplier', delivery: 'Delivery' };
