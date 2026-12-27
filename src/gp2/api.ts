/**
 * GP2 portal API client (/api/v1). One token per portal in sessionStorage. Events come from GET /{portal}/events
 * read with fetch, so the token travels in the Authorization header and never in a URL.
 */
import { MIN_REASON_EVENT, minFromError } from './reasonRule';
import { clearNotices } from './notices';
import type { ApiErrorBody, OperationView, Portal } from './operation';

const API_BASE = String(import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');
export interface PortalUser { id: string; name: string; email: string; portal: Portal; roles: string[]; scope: Record<string, string> }

export type ListRows<T> = T[] & { truncated?: boolean };
export function listItems<T>(response: { items: T[]; truncated?: boolean }): ListRows<T> {
  return Object.assign(response.items, { truncated: response.truncated === true });
}
export interface PartyProfile { name: string; unitId?: string; locationName?: string; supplierId?: string; carrierId?: string; active?: boolean; warehouseId?: string | null }

const tokenKey = (p: Portal) => `wethaq.gp2.${p}`;
export const portalSession = {
  get(p: Portal): string | null { try { return sessionStorage.getItem(tokenKey(p)); } catch { return null; } },
  set(p: Portal, token: string) { try { sessionStorage.setItem(tokenKey(p), token); } catch { /* storage unavailable */ } },
  clear(p: Portal) { try { sessionStorage.removeItem(tokenKey(p)); clearNotices(sessionStorage, p); } catch { /* storage unavailable */ } }
};

export class PortalApiError extends Error {
  constructor(public readonly status: number, public readonly body: ApiErrorBody | undefined) { super(body?.message ?? `HTTP ${status}`); }
}
/** A network failure: the request may or may not have reached the server, so a write is retried with the same key. */
export class NetworkError extends Error {}

export interface Answer<T> { status: number; body: T; replayed: boolean; location: string | null }

export async function call<T>(portal: Portal | null, path: string, init: { method?: string; body?: unknown; idempotencyKey?: string; signal?: AbortSignal } = {}): Promise<Answer<T>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = portal ? portalSession.get(portal) : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;
  let res: Response; let text: string;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: init.signal });
    text = await res.text();                              // the connection can also drop while the answer arrives
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new NetworkError((err as Error).message);
  }
  let json;
  try { json = text ? JSON.parse(text) : undefined; } catch { if (res.status < 400) throw new NetworkError('The answer could not be read'); }   // for example a proxy's own error page
  if (res.status >= 400) {
    if (res.status === 401 && portal) portalSession.clear(portal);
    const min = minFromError(json?.error);
    if (min !== null && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(MIN_REASON_EVENT, { detail: min }));
    throw new PortalApiError(res.status, json?.error);
  }
  return { status: res.status, body: json as T, replayed: res.headers.get('Idempotent-Replayed') === 'true', location: res.headers.get('Location') };
}

export const portalApi = {
  async login(portal: Portal, email: string, password: string) {
    const r = await call<{ token: string; user: PortalUser }>(null, '/auth/login', { method: 'POST', body: { email, password, portal } });
    portalSession.set(portal, r.body.token);
    return r.body.user;
  },
  profile: (portal: Portal) => call<PartyProfile>(portal, `/${portal}/profile`).then(r => r.body),
  me: (portal: Portal) => call<{ user: PortalUser; rules?: { minReasonChars?: unknown } }>(portal, '/auth/me').then(r => ({
    user: r.body.user,
    minReasonChars: typeof r.body.rules?.minReasonChars === 'number' && r.body.rules.minReasonChars > 0 ? r.body.rules.minReasonChars : null
  })),
  async logout(portal: Portal) { try { await call(portal, '/auth/logout', { method: 'POST' }); } finally { portalSession.clear(portal); } },
  operations: (portal: Portal, state = 'open') => call<{ items: OperationView[] }>(portal, `/${portal}/operations?mine=true&state=${encodeURIComponent(state)}`).then(r => r.body.items),
  operation: (portal: Portal, id: string) => call<OperationView>(portal, `/${portal}/operations/${encodeURIComponent(id)}`).then(r => r.body),
  /** The operation this Idempotency-Key created, or null when the server never recorded one (WA-47). */
  operationByKey: (portal: Portal, key: string) => call<{ items: OperationView[] }>(portal, `/${portal}/operations?mine=true&idempotencyKey=${encodeURIComponent(key)}`).then(r => r.body.items[0] ?? null),
  reconciliation: () => call<{ items: (OperationView & { portal: Portal; userId: string; attempts: number })[] }>('ops', '/ops/reconciliation/operations').then(r => r.body.items),
  check: (id: string, key: string) => call<{ operationId: string; before: string; state: string; rule?: string; leaseHeldBy?: string }>('ops', `/ops/reconciliation/operations/${encodeURIComponent(id)}/check`, { method: 'POST', idempotencyKey: key }).then(r => r.body)
};

export interface PortalEvent { id: number; kind: string; operationId: string | null; state?: OperationView['state']; rule?: string; projectionStatus?: string; at?: string }

/**
 * Follows GET /{portal}/events. Reconnects after a drop with Last-Event-ID, so no notice is lost (API-AC-32).
 * Returns a stop function.
 */
export function subscribeEvents(portal: Portal, onEvent: (e: PortalEvent) => void, onStatus?: (connected: boolean) => void, initialLastId: number | null = null): () => void {
  const sessionToken = portalSession.get(portal);
  let stopped = false; let lastId: number | null = initialLastId; let ctrl: AbortController | null = null;
  const run = async () => {
    while (!stopped && sessionToken === portalSession.get(portal)) {
      ctrl = new AbortController();
      try {
        const headers: Record<string, string> = { Accept: 'text/event-stream', Authorization: `Bearer ${sessionToken ?? ''}` };
        if (lastId !== null) headers['Last-Event-ID'] = String(lastId);
        const res = await fetch(`${API_BASE}/api/v1/${portal}/events`, { headers, signal: ctrl.signal });
        if (res.status === 401 || res.status === 403) { onStatus?.(false); return; }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        onStatus?.(true);
        const reader = res.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut: number;
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            const chunk = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
            let id: number | null = null; let kind = 'message'; let data = '';
            for (const line of chunk.split('\n')) {
              if (line.startsWith('id: ')) id = Number(line.slice(4));
              else if (line.startsWith('event: ')) kind = line.slice(7);
              else if (line.startsWith('data: ')) data += line.slice(6);
            }
            if (stopped || sessionToken !== portalSession.get(portal)) return;
            if (id === null || !Number.isSafeInteger(id) || !data || (lastId !== null && id <= lastId)) continue;
            lastId = id;
            onEvent({ id, kind, ...JSON.parse(data) });
          }
        }
      } catch (err) { if (stopped || (err as Error).name === 'AbortError') return; }
      onStatus?.(false);
      if (!stopped) await new Promise(r => setTimeout(r, 3000));
    }
  };
  void run();
  return () => { stopped = true; ctrl?.abort(); };
}
