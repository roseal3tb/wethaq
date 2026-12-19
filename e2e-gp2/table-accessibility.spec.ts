// Regression for the three existing GF mobile scrolling failures and their common TableRegion pattern.
// Uses the existing live API, a read-only auditor, and the ordinary seeded policy/forecast/settings data.
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PASSWORD = process.env.GP2_PASSWORD || 'demo';
test('Read-only wide tables scroll by keyboard at 320 px, in both themes', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.goto('/portal/ops/login');
  await page.getByLabel('Email').fill('auditor1@wethaq.demo');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  for (const [path, labels] of [
    ['forecasts', ['Forecast per part table']],
    ['policies', ['Policies by unit and part table']],
    ['settings', ['System settings table', 'Reason codes table']]
  ] as const) {
    await page.goto(`/portal/ops/${path}`);
    for (const label of labels) {
      const region = page.getByRole('region', { name: label, exact: true });
      await expect(region.getByRole('table')).toBeVisible();
      await expect(region).toHaveAttribute('tabindex', '0');
      const dimensions = await region.evaluate(e => ({ width: e.clientWidth, scroll: e.scrollWidth }));
      expect(dimensions.scroll, label).toBeGreaterThan(dimensions.width);
      await region.focus();
      await expect(region).toBeFocused();
      expect(await region.evaluate(e => getComputedStyle(e).outlineStyle)).not.toBe('none');
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => region.evaluate(e => e.scrollLeft), { message: label }).toBeGreaterThan(0);
      await page.keyboard.press('Shift+Tab');
      await expect(region).not.toBeFocused();
      await region.evaluate(e => { e.scrollLeft = 0; });
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(t => { localStorage.setItem('wethaq.theme', t); document.documentElement.dataset.theme = t; }, theme);
      const result = await new AxeBuilder({ page }).include('.gp2-root').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
      expect(result.violations.map(v => ({ id: v.id, target: v.nodes[0]?.target })), `${path} ${theme}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      const file = info.outputPath(`${path}-auditor-320-${theme}.png`);
      await page.screenshot({ path: file, fullPage: true });
      await info.attach(`${path}-auditor-320-${theme}`, {path: file, contentType:'image/png'});
    }
  }
});
