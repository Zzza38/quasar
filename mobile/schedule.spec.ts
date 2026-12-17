import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test.beforeEach(async ({ page }) => {
  const root = resolve('dist/web');
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const path = resolve(root, url.pathname.slice(1) || 'index.html');
    if (url.origin !== 'https://preview.test' || !path.startsWith(root + sep)) return route.abort();
    return route.fulfill({ path });
  });
  await page.clock.install();
});

test('Today still opens when fonts never resolve', async ({ page }) => {
  await page.addInitScript(() => {
    document.fonts.load = () => new Promise(() => {});
  });
  await page.goto('https://preview.test/');
  await expect(page.getByText('Quasar', { exact: true })).toBeVisible();
  await page.clock.fastForward(2500);
  await expect(page.getByText('37 min')).toBeVisible();
});

test('sample schedule follows the clock, period jumps and reset', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('https://preview.test/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(page.getByText('37 min')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('today.png') });
  await button('Toggle countdown precision').tap();
  await expect(page.getByText(/^3[67]:\d\d$/)).toBeVisible();
  await button('Toggle countdown precision').tap();
  await page.clock.fastForward(37 * 60000);
  await expect(page.getByText('STARTS IN')).toBeVisible();
  await expect(page.getByText('10 min')).toBeVisible();
  await page.clock.fastForward(10 * 60000);
  await expect(page.getByText('1 h', { exact: true })).toBeVisible();
  await button('Schedule').tap();
  await button('Jump to Lunch').tap();
  await expect(page.getByText('30 min')).toBeVisible();
  await button('Jump to Biology').tap();
  await expect(page.getByText('1 h', { exact: true })).toBeVisible();
  await page.clock.fastForward(60 * 60000);
  await expect(page.getByText("School's out")).toBeVisible();
  await button('Reset demo').tap();
  await expect(page.getByText('37 min')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a schedule initialization error leaves a readable screen', async ({ page }) => {
  await page.addInitScript(() => {
    Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
      construct() { throw new Error('Date formatting unavailable'); },
    });
  });
  await page.goto('https://preview.test/');
  await expect(page.getByText("Quasar couldn't start")).toBeVisible();
});
