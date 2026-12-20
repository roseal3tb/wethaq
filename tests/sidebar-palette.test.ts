import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast } from '../src/gp2/operation';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const dark = readFileSync(new URL('../src/theme/dark.css', import.meta.url), 'utf8');
const token = (name: string) => css.match(new RegExp(`--side-${name}:(#[0-9A-Fa-f]{6})`))?.[1];

describe('approved sage sidebar', () => {
  it('uses the approved sidebar colours', () => {
    expect(token('bg')).toBe('#C9D0BC');
    expect(token('ink')).toBe('#34382F');
    expect(token('muted')).toBe('#515B45');
    expect(token('active-bg')).toBe('#637545');
    expect(token('active-ink')).toBe('#FFFFFF');
  });
  it('meets WCAG contrast for its text, the current item and the focus ring', () => {
    const bg = token('bg')!;
    expect(contrast(token('ink')!, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('muted')!, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('ink')!, token('hover')!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('active-ink')!, token('active-bg')!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('active-bg')!, bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(token('focus')!, bg)).toBeGreaterThanOrEqual(3);
  });
  it('is not repainted by the dark theme', () => {
    expect(dark).not.toMatch(/\.sidebar[^{]*\{[^}]*background/);
  });
});
