/**
 * F-11: the minimum length of a reason, decision or note (min_reason_chars). Management changes it in M-07; the portal
 * gets it with the session (/auth/me) and again from any REASON_TOO_SHORT answer, so an open form is corrected after one
 * refused send. null = not known: the form only refuses an empty text and says the server checks the length.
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
/** The minimum a REASON_TOO_SHORT answer carries, if any. */
export function minFromError(body: { code?: string; min?: unknown } | undefined): number | null {
  return body?.code === 'REASON_TOO_SHORT' && typeof body.min === 'number' && Number.isSafeInteger(body.min) && body.min > 0 ? body.min : null;
}
