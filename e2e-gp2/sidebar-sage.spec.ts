// The approved light-sage sidebar in every GP2 portal and for all eight demo accounts, in light and dark.
// Run against a seeded GP2 test environment (DEMO_ROLE_SWITCH=false), GP2_PASSWORD set. Signs in 10 times in total:
// stay under the API's limit of 10 sign-ins a minute (run this file on its own, or wait a minute after other specs).
import { expect, test, type Locator, type Page } from '@playwright/test';
const PASSWORD = process.env.GP2_PASSWORD || 'demo';
const SAGE = 'rgb(201, 208, 188)';
const INK = 'rgb(52, 56, 47)';
const ACTIVE = 'rgb(99, 117, 69)';
const WHITE = 'rgb(255, 255, 255)';
const SAGE_RGB = [201, 208, 188];
/** Within 4 levels of sage per channel (scaled artwork anti-aliases its edge); a cream or white plate is 25+ away. */
const isSage = (px: number[]) => px.every((v, i) => Math.abs(v - SAGE_RGB[i]) <= 4);

const ACCOUNTS: [portal: string, email: string][] = [
  ['unit', 'unita@wethaq.demo'], ['ops', 'management@wethaq.demo'], ['ops', 'dispatcher@wethaq.demo'],
  ['ops', 'procurement@wethaq.demo'], ['ops', 'admin@wethaq.demo'], ['ops', 'auditor1@wethaq.demo'],
  ['supplier', 'supplier1@wethaq.demo'], ['delivery', 'carrier1@wethaq.demo'],
];

async function login(page: Page, portal: string, email: string) {
  await page.goto(`/portal/${portal}/login`);
  await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' }).first()).toBeVisible();
}
async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate(t => localStorage.setItem('wethaq.theme', t), theme);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.getByRole('heading', { name: 'Overview' }).first()).toBeVisible();
}
async function cornerPixels(page: Page, target: Locator) {
  const png = (await target.screenshot({ animations: 'disabled' })).toString('base64');
  return page.evaluate(async src => {
    const img = new Image(); img.src = `data:image/png;base64,${src}`; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext('2d')!; ctx.drawImage(img, 0, 0);
    const at = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
    return [at(1, 1), at(img.width - 2, 1), at(1, img.height - 2), at(img.width - 2, img.height - 2)];
  }, png);
}
async function colours(page: Page) {
  return page.evaluate(() => {
    const side = document.querySelector('#gp2-navigation')!;
    const s = (el: Element | null | undefined, p: string) => (el ? getComputedStyle(el).getPropertyValue(p) : '');
    const items = [...side.querySelectorAll('.nav-item')];
    const active = side.querySelector('.nav-item.active');
    return {
      sidebar: s(side, 'background-color'), image: s(side, 'background-image'),
      items: [...new Set(items.filter(i => i !== active).map(i => s(i, 'color')))],
      icons: [...new Set(items.filter(i => i !== active).map(i => s(i.querySelector('svg'), 'color')))],
      active: [s(active, 'background-color'), s(active, 'color'), s(active?.querySelector('svg'), 'color')],
      current: active?.getAttribute('aria-current') ?? null,
      links: items.map(i => i.textContent?.trim()),
      canvas: s(document.body, 'background-color'),
    };
  });
}

for (const [portal, email] of ACCOUNTS) {
  test(`${email}: sage sidebar in light and dark, role links unchanged`, async ({ page }) => {
    await login(page, portal, email);
    const logo = page.locator('#gp2-navigation .brand-expanded');
    const seen: Record<string, Awaited<ReturnType<typeof colours>>> = {};
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      const c = await colours(page);
      expect([c.sidebar, c.image], theme).toEqual([SAGE, 'none']);
      for (const v of [...c.items, ...c.icons]) expect(v, theme).toBe(INK);
      expect(c.active, theme).toEqual([ACTIVE, WHITE, WHITE]);
      expect(c.current, theme).toBe('page');
      await expect(logo).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(logo).toHaveCSS('box-shadow', 'none');
      for (const px of await cornerPixels(page, logo)) expect(isSage(px), `${theme} logo corner ${px}`).toBe(true);
      seen[theme] = c;
    }
    expect(seen.dark.canvas).not.toBe(seen.light.canvas);
    expect(seen.dark.links).toEqual(seen.light.links);
  });
}

test('portal drawer at 390 px: sage, modal, Escape closes and focus returns', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, 'ops', 'management@wethaq.demo');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    const trigger = page.getByRole('button', { name: 'Open menu' });
    await trigger.click();
    const drawer = page.getByRole('dialog', { name: 'Portal navigation' });
    await expect(drawer).toHaveCSS('background-color', SAGE);
    await expect(page.getByRole('button', { name: 'Close menu' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
    await expect(page.locator('#gp2-navigation .nav-item').first()).not.toBeInViewport();
  }
});

test('a request detail page keeps "My requests" current, and New request stays separate', async ({ page }) => {
  await login(page, 'unit', 'unita@wethaq.demo');
  await page.goto('/portal/unit/requests/new');
  await expect(page.locator('#gp2-navigation [aria-current="page"]')).toHaveText(['New request']);
  await page.goto('/portal/unit/requests');
  const detail = page.locator('main a[href^="/portal/unit/requests/"]:not([href$="/new"])').first();
  test.skip(await detail.count() === 0, 'needs at least one request of unita in the test data');
  await detail.click();
  await expect(page).toHaveURL(/\/portal\/unit\/requests\/[^/]+$/);
  await expect(page.locator('#gp2-navigation [aria-current="page"]')).toHaveText(['My requests']);
});
