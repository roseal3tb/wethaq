// P0-19: GP2 operation texts, Idempotency-Key policy (FDP-09) and colour contrast of the GP2 tokens (UI-AC-14).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TONES, afterLostReply, contrast, errorText, keyForRequest, nextKey, outcomeUnknown, signInErrorText, statusView, type OperationView } from '../src/gp2/operation';

const op = (state: OperationView['state'], extra: Partial<OperationView> = {}): OperationView => ({ operationId: '01M9VFWXCW8J2MD8Z9J6B6KAG0', state, ...extra });

describe('operation status texts (UI/UX §4.1, UI-AC-01/02)', () => {
  it('never shows success before committed; 202 states wait', () => {
    for (const s of ['pending', 'in_flight'] as const) expect(statusView(op(s)).title).toBe('Waiting for ledger confirmation');
    expect(statusView(null, true).title).toBe('Submitting…');
    expect(statusView(op('unknown'), false, { canCheck: true })).toMatchObject({ title: 'Outcome not yet known — under reconciliation', action: 'check', final: false });
    expect(statusView(op('needs_reconciliation')).action).toBe('none');
  });
  it('committed with the projection pending says the view is updating', () => {
    expect(statusView(op('committed', { projectionStatus: 'pending' }))).toMatchObject({ title: 'Confirmed on ledger — updating view', recordedOnLedger: true });
    expect(statusView(op('committed', { projectionStatus: 'applied' })).title).toBe('Confirmed on ledger');
  });
  it('rejected carries the rule and Recorded on ledger; failed and voided say nothing changed', () => {
    expect(statusView(op('rejected', { rule: 'OperationAlreadyResolved' }))).toMatchObject({ recordedOnLedger: true, action: 'edit-new' });
    expect(statusView(op('rejected', { rule: 'BR-02', result: { remaining: 5 } })).detail).toBe('Rule BR-02. Remaining: 5. Recorded on ledger.');
    expect(statusView(op('failed', { rule: 'LEDGER_UNAVAILABLE' }))).toMatchObject({ detail: 'Ledger unavailable. Nothing was sent.', recordedOnLedger: false, action: 'try-again-new' });
    expect(statusView(op('voided')).title).toBe('Cancelled by reconciliation. Nothing changed.');
  });
  it('OFF operations show Saved, not Confirmed on ledger (UI-AC-18)', () => {
    expect(statusView(op('committed', { ledgerStatus: 'not_applicable' })).title).toBe('Saved');
  });
});

describe('error texts (UI/UX §4.5, UI-AC-05/06)', () => {
  it('404 has one text for missing and out of scope', () => {
    expect(errorText(404, { code: 'NOT_FOUND' }).title).toBe(errorText(404, { code: 'NOT_FOUND', message: 'other' }).title);
    expect(errorText(404, { code: 'NOT_FOUND' }).title).toBe('Not found or not available to you.');
  });
  it('a recorded rejection shows the rule and the badge; a pre-send refusal does not', () => {
    expect(errorText(409, { code: 'INVALID_STATE', rule: 'OperationAlreadyResolved', recordedOnLedger: true })).toMatchObject({ recordedOnLedger: true });
    expect(errorText(409, { code: 'INVALID_STATE' })).toMatchObject({ recordedOnLedger: false, refresh: true });
    expect(errorText(403, { code: 'FORBIDDEN_ROLE' }).title).toBe('Your role cannot perform this action.');
    expect(errorText(503, { code: 'LEDGER_UNAVAILABLE' }).title).toBe('Ledger unavailable. Nothing was sent.');
  });
  it('a temporary password points to the password change, not to a generic failure', () => {
    const e = errorText(403, { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change your temporary password before signing in to a portal' });
    expect(e.title).toBe('Choose your own password first.');
    expect(e.detail).toContain('Wethaq sign-in page');
    expect(e.refresh).toBe(false);
  });
});

describe('sign-in form texts (WA-48)', () => {
  it('says what the server said for a wrong or an expired password, not that a session ended', () => {
    expect(signInErrorText(401, { code: 'UNAUTHENTICATED', message: 'Incorrect email or password' }).title).toBe('Incorrect email or password');
    expect(signInErrorText(401, { code: 'UNAUTHENTICATED', message: 'Your temporary password has expired. Ask an administrator to issue a new one.' }).title).toMatch(/^Your temporary password has expired/);
    expect(signInErrorText(401, undefined).title).toBe('Incorrect email or password');
    expect(errorText(401, { code: 'TOKEN_REVOKED' }).title).toBe('Your session has ended. Sign in again.');       // on every other page
  });
  it('names too many attempts, and keeps the other answers', () => {
    expect(signInErrorText(429, { code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Wait a minute and try again.' }).title).toMatch(/^Too many sign-in attempts/);
    expect(errorText(429, undefined).title).toBe('Too many attempts. Wait a minute and try again.');
    expect(signInErrorText(403, { code: 'PASSWORD_CHANGE_REQUIRED' }).title).toBe('Choose your own password first.');
    expect(signInErrorText(403, { code: 'WRONG_PORTAL' }).title).toBe('This page belongs to another portal.');
    expect(signInErrorText(0, undefined).title).toMatch(/could not be reached/);
  });
});

describe('a write whose reply was lost (WA-47)', () => {
  it('shows the recorded operation when the server has it', async () => {
    expect(await afterLostReply(async () => op('committed'))).toEqual({ operation: op('committed') });
  });
  it('says nothing was recorded only when the server answered that it has no record', async () => {
    expect(await afterLostReply(async () => null)).toMatchObject({ error: { status: 0, body: { code: 'NOT_RECEIVED', message: expect.stringMatching(/Nothing was recorded/) } } });
    const lost = await afterLostReply(async () => { throw new Error('offline'); }) as { error: { body: { code: string; message: string } } };
    expect(lost.error.body.code).toBe('OUTCOME_UNKNOWN');
    expect(lost.error.body.message).toMatch(/could not confirm the result/);
    expect(lost.error.body.message).not.toMatch(/nothing/i);
  });
  it('looks up the outcome after a server or proxy failure too, but not after a clear answer', () => {
    expect([[0], [500], [502], [504]].map(([s]) => outcomeUnknown(s, undefined))).toEqual([true, true, true, true]);
    expect(outcomeUnknown(500, { code: 'INTERNAL' })).toBe(true);
    expect(outcomeUnknown(503, { code: 'LEDGER_UNAVAILABLE' })).toBe(false);
    expect(outcomeUnknown(500, { code: 'INTERNAL', operationId: 'x', state: 'failed' })).toBe(false);
    expect(outcomeUnknown(422, { code: 'QuotaExceeded' })).toBe(false);
    expect(errorText(500, { code: 'INTERNAL' }).title + errorText(500, { code: 'INTERNAL' }).detail).not.toMatch(/nothing/i);
  });
});

describe('Idempotency-Key policy (FDP-09, UI-AC-03/17)', () => {
  let n = 0; const fresh = () => `k${++n}`;
  it('keeps the key for a double submit, a network retry and an open outcome', () => {
    expect(nextKey('k0', 'double-submit', null, fresh)).toBe('k0');
    expect(nextKey('k0', 'network-retry', null, fresh)).toBe('k0');
    for (const s of ['pending', 'in_flight', 'unknown', 'needs_reconciliation', 'committed'] as const) expect(nextKey('k0', 'outcome', s, fresh)).toBe('k0');
  });
  it('uses a new key after rejected, failed or voided, and after an input change', () => {
    for (const s of ['rejected', 'failed', 'voided'] as const) expect(nextKey('k0', 'outcome', s, fresh)).not.toBe('k0');
    expect(nextKey('k0', 'input-changed', null, fresh)).not.toBe('k0');
  });
});

describe('GP2 colour contrast (UI-AC-14: text >= 4.5:1, both themes)', () => {
  const css = readFileSync(new URL('../src/gp2/gp2.css', import.meta.url), 'utf8');
  const vars = (selector: string) => {
    const start = css.indexOf(selector); const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    return Object.fromEntries([...body.matchAll(/--([\w-]+):(#[0-9A-Fa-f]{6})/g)].map(m => [m[1], m[2].toUpperCase()]));
  };
  const themes = { light: vars('.gp2-root{'), dark: vars('html[data-theme="dark"] .gp2-root{') };
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: status tones match the CSS and pass 4.5:1`, () => {
      for (const [tone, { fg, bg }] of Object.entries(TONES[theme])) {
        expect(themes[theme][`t-${tone}-fg`]).toBe(fg.toUpperCase()); expect(themes[theme][`t-${tone}-bg`]).toBe(bg.toUpperCase());
        expect(contrast(fg, bg), `${theme} ${tone}`).toBeGreaterThanOrEqual(4.5);
      }
    });
    it(`${theme}: ink, muted, primary and danger text pass 4.5:1 on the surfaces`, () => {
      const v = themes[theme];
      for (const [fg, bg] of [['g-ink', 'g-bg'], ['g-ink', 'g-surface'], ['g-muted', 'g-bg'], ['g-muted', 'g-surface'], ['g-primary-ink', 'g-primary'], ['g-primary', 'g-surface'], ['g-primary', 'g-bg'], ['g-danger', 'g-surface']]) {
        expect(contrast(v[fg], v[bg]), `${theme} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});

describe('one key per request (KB-16)', () => {
  const make = () => 'new';
  const picked = 'POST /delivery/assignments/SH-1/transport {"event":"PickedUp"}';
  const transit = 'POST /delivery/assignments/SH-1/transport {"event":"InTransit"}';
  it('keeps the key for the first send and for the same request again', () => {
    expect(keyForRequest('k1', null, picked, make)).toBe('k1');
    expect(keyForRequest('k1', { key: 'k1', request: picked }, picked, make)).toBe('k1');
  });
  it('takes a new key when an open panel sends its next step', () => {
    expect(keyForRequest('k1', { key: 'k1', request: picked }, transit, make)).toBe('new');
  });
  it('keeps a key that was already renewed', () => {
    expect(keyForRequest('k2', { key: 'k1', request: picked }, transit, make)).toBe('k2');
  });
});
