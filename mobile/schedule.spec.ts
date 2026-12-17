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

test('the sample schedule starts without a device date formatter', async ({ page }) => {
  await page.addInitScript(() => {
    Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
      construct() { throw new Error('Date formatting unavailable'); },
    });
  });
  await page.goto('https://preview.test/');
  await expect(page.getByText('37 min')).toBeVisible();
});

test('connect, create, edit, complete and delete a task, then sign out', async ({ page }) => {
  const user = { id: '77c3f05d-424c-4f49-adab-78f8c6729534', displayName: 'Casey', fullName: 'Casey Smith', email: 'test@example.org' };
  const day = { date: '2026-09-08', dateLabel: 'Tuesday, September 8', closed: true, periods: [], issues: [] };
  const tasks: { id: string; data: object; version: number }[] = [];
  const writes: number[] = [];
  await page.route('https://getquasarapp.com/**', async route => {
    const req = route.request();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = req.postDataJSON();
    const reply = (json: object) => route.fulfill({ json, headers });
    if (body.action === 'redeem') return reply({ token: 'fixture' });
    expect(req.headers().authorization).toBe('Bearer fixture');
    if (body.action === 'logout') return reply({ ok: true });
    if (body.action === 'workspace') return reply({ user, today: day, localTime: '08:45', personal: { classes: [], assignments: {}, dateOverrides: [] },
      tasks, periods: [], betas: [], school: { name: 'Test High' }, status: { auto: true, manual: null }, unread: 0 });
    expect(req.url()).toContain('/trpc/sync');
    expect(body.accountId).toBe(user.id);
    expect(body.base).toEqual(tasks[0] ?? null);
    writes.push(body.base?.version ?? 0);
    tasks.length = 0;
    if (body.data) tasks.push({ id: body.id, data: body.data, version: writes.length });
    return reply({ result: { data: { status: 'applied' } } });
  });
  await page.goto('https://preview.test/');
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
  await tap('Sign in');
  await page.getByLabel('Sign-in code').fill('fixture-only');
  await tap('Connect account');
  await expect(page.getByText('Good morning, Casey')).toBeVisible();
  await tap('Tasks');
  await tap('Add task');
  await page.getByLabel('Title', { exact: true }).fill('Read');
  await tap('Save task');
  await tap('Edit');
  await page.getByLabel('Title', { exact: true }).fill('Read chapter two');
  await tap('Save task');
  await expect(page.getByText('Read chapter two')).toBeVisible();
  await tap('Complete');
  await tap('Done');
  await tap('Edit');
  await tap('Delete');
  await tap('Confirm delete');
  await expect(page.getByText('No tasks here.')).toBeVisible();
  expect(writes).toEqual([0, 1, 2, 3]);
  await tap('Account');
  await tap('Sign out');
  await expect(page.getByText('Sign in to Quasar')).toBeVisible();
  await tap('Back to sample');
  await expect(page.getByText('37 min')).toBeVisible();
});

test('class assignment and no-school override preserve each other across refreshes', async ({ page }) => {
  const day = { date: '2026-09-08', dateLabel: 'Tuesday, September 8', cycleDayLabel: 'Day 1', closed: false, periods: [], issues: [] };
  const personal = { classes: [], assignments: {}, scheduleLocked: false, dateOverrides: [], cycleDayOverrides: [] };
  let base = { id: 'personal', kind: 'personal', version: 1, deleted: false, data: personal };
  await page.route('https://getquasarapp.com/**', async route => {
    const req = route.request();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = req.postDataJSON();
    const reply = (json: object) => route.fulfill({ json, headers });
    if (body.action === 'redeem') return reply({ token: 'fixture' });
    if (body.action === 'workspace') return reply({ user: { id: 'test', displayName: 'Alex' }, today: { ...day, closed: !!base.data.dateOverrides.length },
      localTime: '08:45', personal: base.data, base, tasks: [], periods: [{ id: 'p', label: 'Period A', kind: 'class' }], school: { name: 'Test High' } });
    expect(body.base).toEqual(base);
    expect(body.id).toBe('personal');
    base = { ...base, version: base.version + 1, data: body.data };
    return reply({ result: { data: { status: 'applied' } } });
  });
  await page.goto('https://preview.test/');
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
  await tap('Sign in');
  await page.getByLabel('Sign-in code').fill('fixture-only');
  await tap('Connect account');
  await expect(page.getByRole('button', { name: 'Account' })).toBeVisible();
  await tap('Classes');
  await tap('Add class');
  await page.getByLabel('Name', { exact: true }).fill('Calculus');
  await tap('Period A');
  await tap('Save class');
  await expect(page.getByText('Calculus')).toBeVisible();
  await tap('Schedule');
  await tap('Mark as no school');
  await expect(page.getByText('No school', { exact: true })).toBeVisible();
  expect(base.data).toMatchObject({ assignments: { p: expect.any(String) }, classes: [{ name: 'Calculus' }], dateOverrides: [{ date: day.date, closed: true }] });
  await tap('Restore regular day');
  await expect(page.getByText('Day 1')).toBeVisible();
  expect(base.data.dateOverrides).toHaveLength(0);
});
