/** The signed-in portal session shared by every GP2 page (user, roles, one event stream). */
import { createContext, useContext } from 'react';
import type { PortalEvent, PortalUser } from './api';
import type { Portal } from './operation';
import type { MinChars } from './reasonRule';

export interface PortalEvents { subscribe(fn: (e: PortalEvent) => void): () => void }
export interface PortalCtx { portal: Portal; user: PortalUser; events: PortalEvents; connected: boolean; signOut(): Promise<void>; minReasonChars: MinChars }
export const Ctx = createContext<PortalCtx | null>(null);
export const usePortal = () => useContext(Ctx)!;
export const hasRole = (user: PortalUser, ...roles: string[]) => user.roles.some(r => roles.includes(r));
/** The minimum reason length for this session's forms (F-11); null when not known. */
export const useMinChars = () => useContext(Ctx)?.minReasonChars ?? null;
