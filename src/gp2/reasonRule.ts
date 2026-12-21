/**
 * F-11: the minimum length of a reason, decision or note (min_reason_chars). Management changes it in M-07; the portal
 * gets it with the session (/auth/me), asks again every RULES_REFRESH_MS and on page focus, and takes the value any
 * REASON_TOO_SHORT or REPEAT_WARNING_NOT_ACKNOWLEDGED answer carries, so an open form follows a raised or lowered minimum. null = not known: the form only refuses an empty text and says the server checks the length.
 * The server always checks the length again.
 */
export type MinChars = number | null;
export const MIN_REASON_EVENT = 'wethaq:min-reason-chars';

/** True when the text is shorter than the known minimum (or empty when the minimum is not known). */
export const tooShort = (text: string, min: MinChars) => text.trim().length < (min ?? 1);
/** "of at least 15 characters", or honest wording when the minimum is not known. */
export const ofAtLeast = (min: MinChars) => (min === null ? 'of the length the server requires' : `of at least ${min} characters`);
/** "(at least 15 characters)" for the end of a message. */
export const atLeastNote = (min: MinChars) => (min === null ? '(the server checks the length)' : `(at least ${min} characters)`);
/** Character counter text under a field. */
export const counterText = (length: number, min: MinChars, optional = false) =>
  `${length} characters${optional ? '' : min === null ? ', minimum checked by the server' : `, at least ${min}`}`;
/** Answers that carry the server's current minimum: a short reason, or a repeat warning refused for its reason. */
const CARRIES_MIN = ['REASON_TOO_SHORT', 'REPEAT_WARNING_NOT_ACKNOWLEDGED'];
/** The minimum such an answer carries, if any. */
export function minFromError(body: { code?: string; min?: unknown } | undefined): number | null {
  return !!body?.code && CARRIES_MIN.includes(body.code) && typeof body.min === 'number' && Number.isSafeInteger(body.min) && body.min > 0 ? body.min : null;
}

/** How often an open portal asks the server for the current rules, so a lowered minimum never blocks a form for long. */
export const RULES_REFRESH_MS = 30_000;
/**
 * Keeps the minimum current in an open session, in both directions and without a new sign-in: asks the server every
 * intervalMs and whenever the page comes back into view, and takes any value a refused answer carries at once.
 * fetchMin resolves to the server's value (null if it did not say). Returns the stop function.
 */
export function startRulesRefresh(fetchMin: () => Promise<number | null>, onValue: (v: number) => void,
  env: { intervalMs?: number; setInterval: typeof setInterval; clearInterval: typeof clearInterval; doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>; win?: Pick<Window, 'addEventListener' | 'removeEventListener'> }) {
  let stopped = false;
  const ask = () => { fetchMin().then(v => { if (!stopped && v !== null) onValue(v); }).catch(() => undefined); };
  const timer = env.setInterval(ask, env.intervalMs ?? RULES_REFRESH_MS);
  const onVisible = () => { if (env.doc?.visibilityState === 'visible') ask(); };
  const fromAnswer = (e: Event) => { const v = (e as CustomEvent<number>).detail; if (typeof v === 'number' && v > 0) onValue(v); };
  env.doc?.addEventListener('visibilitychange', onVisible); env.win?.addEventListener(MIN_REASON_EVENT, fromAnswer);
  return () => { stopped = true; env.clearInterval(timer); env.doc?.removeEventListener('visibilitychange', onVisible); env.win?.removeEventListener(MIN_REASON_EVENT, fromAnswer); };
}
