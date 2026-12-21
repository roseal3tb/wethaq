import { test, expect, type Page, type Locator } from '@playwright/test';

/**
 * The approved sidebar stays light sage (#C9D0BC) in both themes while the content keeps following the theme.
 * Computed colours alone can be satisfied by a stray rule, so the logo check also reads the rendered pixels:
 * the corners of the logo link must show the sage sidebar, not a cream or white backing plate.
 */
const SAGE = 'rgb(201, 208, 188)';
const INK = 'rgb(52, 56, 47)';
const ACTIVE = 'rgb(99, 117, 69)';
const WHITE = 'rgb(255, 255, 255)';
const SAGE_RGB = [201, 208, 188];
/** Within 4 levels of sage per channel (scaled artwork anti-aliases its edge); a cream or white plate is 25+ away. */
const isSage = (px: number[]) => px.every((v, i) => Math.abs(v - SAGE_RGB[i]) <= 4);

async function setTheme(page: Page, target: 'light' | 'dark') {
  if (await page.locator('html').getAttribute('data-theme') !== target) {
    await page.getByRole('button', { name: `Switch to ${target} mode` }).click();
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', target);
  // The dataset changes before CSS transitions have painted. Wait for the actual canvas, not a fixed sleep.
  await expect(page.locator('body')).toHaveCSS('background-color', target === 'light' ? 'rgb(248, 248, 241)' : 'rgb(36, 39, 31)');
  const topbar = page.locator('.topbar');
  if (await topbar.count()) await expect(topbar).toHaveCSS('background-color', target === 'light' ? 'rgba(255, 255, 255, 0.97)' : 'rgba(29, 32, 25, 0.96)');
}

/** Rendered colour of a few pixels just inside the corners of an element, read back from a screenshot. */
async function cornerPixels(page: Page, target: Locator) {
  const png = (await target.screenshot({ animations: 'disabled' })).toString('base64');
  return page.evaluate(async src => {
    const img = new Image();
    img.src = `data:image/png;base64,${src}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const at = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
    const w = img.width - 1, h = img.height - 1;
    return [at(1, 1), at(w - 1, 1), at(1, h - 1), at(w - 1, h - 1)];
  }, png);
}

async function sidebarColours(page: Page) {
  return page.evaluate(() => {
    const side = document.querySelector('#workspace-navigation')!;
    const style = (el: Element | null, prop: string) => (el ? getComputedStyle(el).getPropertyValue(prop) : '');
    const item = side.querySelector('.nav-item:not(.active)');
    const active = side.querySelector('.nav-item.active');
    return {
      sidebar: style(side, 'background-color'), sidebarImage: style(side, 'background-image'),
      item: style(item, 'color'), itemIcon: style(item?.querySelector('svg') ?? null, 'color'),
      active: style(active, 'background-color'), activeText: style(active, 'color'),
      activeIcon: style(active?.querySelector('svg') ?? null, 'color'),
      current: active?.getAttribute('aria-current') ?? null,
      canvas: style(document.body, 'background-color'), topbar: style(document.querySelector('.topbar'), 'background-color'),
    };
  });
}

test('GP1 sidebar stays sage in light and dark while the content follows the theme', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1440', 'desktop layout');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login');
  await page.evaluate(() => localStorage.setItem('wethaq.sidebarCollapsed', '0'));
  await page.getByRole('button', { name: /Sign in to Wethaq/i }).click();
  await expect(page).toHaveURL(/\/overview(?:\?|$)/);
  const logo = page.locator('#workspace-navigation .brand-expanded');
  await expect(logo).toBeVisible();

  const seen: Record<string, Awaited<ReturnType<typeof sidebarColours>>> = {};
  for (const theme of ['light', 'dark', 'light'] as const) {
    await setTheme(page, theme);
    const c = await sidebarColours(page);
    expect(c.sidebar, theme).toBe(SAGE);
    expect(c.sidebarImage, theme).toBe('none');
    expect([c.item, c.itemIcon], theme).toEqual([INK, INK]);
    expect([c.active, c.activeText, c.activeIcon], theme).toEqual([ACTIVE, WHITE, WHITE]);
    expect(c.current, theme).toBe('page');
    await expect(logo).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(logo).toHaveCSS('box-shadow', 'none');
    for (const px of await cornerPixels(page, logo)) expect(isSage(px), `${theme} logo corner ${px}`).toBe(true);
    seen[theme] = c;
  }
  // The theme still reaches the content: canvas and top bar differ between light and dark.
  expect(seen.dark.canvas).not.toBe(seen.light.canvas);
  expect(seen.dark.topbar).not.toBe(seen.light.topbar);

  // The choice survives a reload, and the sidebar is still sage afterwards.
  await setTheme(page, 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect((await sidebarColours(page)).sidebar).toBe(SAGE);

  // Compact sidebar: the icon logo keeps its accessible name and has no backing plate either.
  await page.locator('#workspace-navigation .side-collapse').click();
  const compact = page.locator('#workspace-navigation .brand-collapsed');
  await expect(compact).toBeVisible();
  await expect(compact).toHaveAccessibleName('Wethaq home');
  await expect(compact).toHaveCSS('box-shadow', 'none');
  for (const px of await cornerPixels(page, compact)) expect(isSage(px), `compact logo corner ${px}`).toBe(true);
  await page.locator('#workspace-navigation .side-collapse').click();

  // Keyboard focus on a sidebar link uses the dark sidebar ring, not the pale content ring.
  await page.locator('#workspace-navigation .nav-item').first().focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('#workspace-navigation .nav-item').first()).toBeFocused();
  await expect(page.locator('#workspace-navigation .nav-item').first()).toHaveCSS('outline-color', INK);
});

test('GP1 mobile drawer is sage, modal and closes with Escape', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile-390', 'narrow layout');
  await page.goto('/login');
  await page.getByRole('button', { name: /Sign in to Wethaq/i }).click();
  await expect(page).toHaveURL(/\/overview(?:\?|$)/);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    const trigger = page.getByRole('button', { name: 'Open menu' });
    await trigger.click();
    const drawer = page.getByRole('dialog', { name: 'Workspace navigation' });
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveCSS('background-color', SAGE);
    await expect(page.getByRole('button', { name: 'Close menu' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
  }
});
