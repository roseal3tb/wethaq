import type { PortalEvent, PortalUser } from './api';
import type { Portal } from './operation';

export interface Notice { id: number; message: string; href: string; at?: string; read: boolean }
export interface NoticeState { fingerprint: string; lastId: number | null; items: Notice[] }
type Store = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;
const prefix = (portal: Portal) => `gp2.notices.${portal}.`;
export const noticeKey = (user: PortalUser) => prefix(user.portal) + user.id;
const fingerprint = (u: PortalUser) => JSON.stringify([u.id, [...u.roles].sort(), Object.entries(u.scope).sort()]);
const empty = (u: PortalUser): NoticeState => ({ fingerprint: fingerprint(u), lastId: null, items: [] });

/** Erase all previously signed-in users for this portal before a new session is rendered. */
export function clearNotices(store: Store, portal: Portal, except?: string) {
  try {
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(prefix(portal)) && key !== except) store.removeItem(key);
    }
  } catch { /* storage may be unavailable */ }
}
export function loadNotices(store: Store, user: PortalUser): NoticeState {
  const key = noticeKey(user);
  clearNotices(store, user.portal, key);
  try {
    const text = store.getItem(key);
    if (text) {
      const state = JSON.parse(text) as NoticeState;
      if (state.fingerprint === fingerprint(user) && Array.isArray(state.items)) return state;
    }
    store.removeItem(key);
  } catch { /* start empty */ }
  return empty(user);
}
export function saveNotices(store: Store, user: PortalUser, state: NoticeState) {
  try { if (state.fingerprint === fingerprint(user)) store.setItem(noticeKey(user), JSON.stringify(state)); } catch { /* in-memory notices still work */ }
}
export function mapNotice(user: PortalUser, e: PortalEvent): Notice | null {
  if (!e.operationId) return null;
  const base = { id: e.id, at: e.at, read: false };
  if (e.kind === 'reconciliation' && user.portal === 'ops' && user.roles.some(r => ['Management','Auditor','Admin'].includes(r))) {
    return { ...base, message: 'An operation needs reconciliation', href: '/portal/ops/reconciliation' };
  }
  if (e.kind !== 'operation') return null;
  const messages = { committed: 'Your operation was committed', rejected: 'Your operation was rejected', failed: 'Your operation was not completed', voided: 'Your operation was voided' };
  if (!e.state || !Object.prototype.hasOwnProperty.call(messages, e.state)) return null;
  const message = messages[e.state as keyof typeof messages];
  return { ...base, message: message + (e.rule && (e.state === 'rejected' || e.state === 'failed') ? `: ${e.rule}` : ''), href: `/portal/${user.portal}/operations/${encodeURIComponent(e.operationId)}` };
}
export function receiveNotice(state: NoticeState, user: PortalUser, e: PortalEvent): NoticeState {
  if (state.fingerprint !== fingerprint(user) || !Number.isSafeInteger(e.id) || (state.lastId !== null && e.id <= state.lastId)) return state;
  const item = mapNotice(user, e);
  return { ...state, lastId: e.id, items: item ? [item, ...state.items].slice(0, 20) : state.items };
}
export const markNoticesRead = (state: NoticeState): NoticeState => ({ ...state, items: state.items.map(n => ({ ...n, read: true })) });
