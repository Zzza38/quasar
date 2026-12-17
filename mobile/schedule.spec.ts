import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('sample schedule follows the clock, period jumps and reset', async ({ page, viewport }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const root = resolve('dist/web');
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const path = resolve(root, url.pathname.slice(1) || 'index.html');
    if (url.origin !== 'https://preview.test' || !path.startsWith(root + sep)) return route.abort();
    return route.fulfill({ path });
  });
  await page.clock.install();
  await page.goto('https://preview.test/');
  await expect(page.getByText(/Room 101.*37 min left/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport?.width);
  await expect.poll(() => page.evaluate(() => Array.from(document.images).some(img => img.naturalWidth > 0))).toBe(true);
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: info.outputPath('today.png') });
  await page.clock.fastForward(37 * 60000);
  await expect(page.getByText(/Room 204.*10 min until start/)).toBeVisible();
  await page.clock.fastForward(10 * 60000);
  await expect(page.getByText(/Room 204.*60 min left/)).toBeVisible();
  await page.getByRole('button', { name: /Lunch/ }).tap();
  await expect(page.getByText('30 min left')).toBeVisible();
  await page.getByRole('button', { name: /Biology/ }).tap();
  await expect(page.getByText(/Lab 2.*60 min left/)).toBeVisible();
  await page.clock.fastForward(60 * 60000);
  await expect(page.getByText("School's out")).toBeVisible();
  await page.getByText('Reset demo').tap();
  await expect(page.getByText(/Room 101.*37 min left/)).toBeVisible();
  expect(errors).toEqual([]);
});
