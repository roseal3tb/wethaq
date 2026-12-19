import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast } from '../src/gp2/operation';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const brand = readFileSync(new URL('../src/theme/brand.css', import.meta.url), 'utf8');
const anchors = {
  charcoal: '#34382F',
  olive: '#637545',
  sage: '#929E7D',
  sand: '#D6C5A5',
  cream: '#EBEBD8',
};

describe('Wethaq approved identity', () => {
  it('retains all five approved design anchors', () => {
    for (const [name, color] of Object.entries(anchors)) expect(css).toContain(`--wethaq-${name}:${color}`);
    expect(css).toContain('--brand-charcoal:var(--wethaq-charcoal)');
  });
  it('gives the unchanged green logo a visible backing on dark surfaces', () => {
    for (const color of [anchors.charcoal, anchors.olive]) {
      expect(contrast(color, anchors.cream)).toBeGreaterThanOrEqual(3);
    }
    expect(brand).toContain('.gp2-entry-brand > img');
    expect(brand).toContain('background:var(--wethaq-cream)');
  });
});
