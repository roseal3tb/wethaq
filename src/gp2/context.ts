/** The signed-in portal session shared by every GP2 page (user, roles, one event stream). */
import { createContext, useContext } from 'react';
import type { PortalEvent, PortalUser } from './api';
import type { Portal } from './operation';

export interface PortalEvents { subscribe(fn: (e: PortalEvent) => void): () => void }
export interface PortalCtx { portal: Portal; user: PortalUser; events: PortalEvents; connected: boolean; signOut(): Promise<void> }
export const Ctx = createContext<PortalCtx | null>(null);
export const usePortal = () => useContext(Ctx)!;
export const hasRole = (user: PortalUser, ...roles: string[]) => user.roles.some(r => roles.includes(r));
