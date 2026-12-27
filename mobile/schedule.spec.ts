import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { resolve, sep } from 'node:path';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const root = resolve(url.origin === 'https://sample.test' ? 'dist/sample' : 'dist/web');
    const path = resolve(root, url.pathname.slice(1) || 'index.html');
    if (!['https://sample.test', 'https://preview.test'].includes(url.origin) || !path.startsWith(root + sep)) return route.abort();
    return route.fulfill({ path });
  });
  await page.clock.install();
});

test('Today still opens when fonts never resolve', async ({ page }) => {
  await page.addInitScript(() => {
    document.fonts.load = () => new Promise(() => {});
  });
  await page.goto('https://sample.test/');
  await expect(page.getByText('Quasar', { exact: true })).toBeVisible();
  await page.clock.fastForward(2500);
  await expect(page.getByText('37 min')).toBeVisible();
});

test('sample schedule follows the clock, period jumps and reset', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('https://sample.test/');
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
  await page.goto('https://sample.test/');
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
  await tap('Use a sign-in code');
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
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect(page.getByText(/sample|Casey|37 min/i)).toHaveCount(0);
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
  await tap('Use a sign-in code');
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

async function connectSchoolDay(page: Page, future = false) {
  await page.clock.setSystemTime(new Date(future ? '2026-09-06T12:30:00Z' : '2026-09-08T12:30:00Z'));
  const user = { id: 'user', displayName: 'Casey', fullName: 'Casey Smith', email: 'test@example.org', nowCard: 'split' };
  const classes = [
    { id: 'math', name: 'Algebra', room: '101', teacher: 'Ms. Lee', color: '#0891b2' },
    { id: 'english', name: 'English', room: '204', teacher: 'Mr. Ray', color: '#4f46e5' },
    { id: 'science', name: 'Environmental Science and Sustainability', room: 'Lab 3', color: '#059669' },
  ];
  const personal = {
    classes, assignments: { a: 'math', b: 'english' } as Record<string, string>, freePeriods: ['c'],
    scheduleLocked: true, dateOverrides: [], cycleDayOverrides: [],
  };
  const base = { id: 'personal', kind: 'personal', version: 3, deleted: false, data: personal };
  const slots = [
    { periodId: 'a', slotId: 'one', label: 'Period A', start: '08:00', end: '09:00' },
    { periodId: 'b', slotId: 'two', label: 'Period B', start: '09:10', end: '10:10' },
  ];
  const day = (date = '2026-09-08') => ({
    date, dateLabel: date === '2026-09-08' ? 'Tuesday, Sep 8, 2026' : 'Wednesday, Sep 9, 2026', cycleDayLabel: 'Day 1', issues: [], closed: false,
    periods: slots.map(s => ({
      ...s, kind: 'class', startAt: date + 'T' + s.start + ':00-04:00', endAt: date + 'T' + s.end + ':00-04:00',
      class: classes.find(c => c.id === base.data.assignments[s.periodId]), free: base.data.freePeriods.includes(s.periodId),
    })),
  });
  let failNext = false;
  let afterBell = false;
  await page.route('https://getquasarapp.com/**', async route => {
    const req = route.request();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = req.postDataJSON();
    const reply = (json: object) => route.fulfill({ json, headers });
    if (body.action === 'redeem') return reply({ token: 'fixture' });
    expect(req.headers().authorization).toBe('Bearer fixture');
    if (body.action === 'workspace') return reply({
      user, today: future ? { ...day(), date: '2026-09-06', dateLabel: 'Sunday, Sep 6, 2026', closed: true, periods: [] } : day(),
      selected: body.date === '2026-09-08' ? day() : null, upcoming: future ? day() : afterBell ? day('2026-09-09') : null,
      periods: slots.map(s => ({ id: s.periodId, label: s.label, kind: 'class' })),
      school: { name: 'Test High' }, localTime: '08:30', personal: base.data, base, tasks: [], betas: [],
      status: { auto: true, manual: null, rules: {} }, unread: 0,
    });
    expect(body.accountId).toBe('user');
    if (req.url().endsWith('/profile.nowCard')) {
      user.nowCard = body.style;
      return reply({ result: { data: user } });
    }
    expect(req.url()).toContain('/trpc/sync');
    expect(body.base).toEqual(base);
    expect(body.kind).toBe('personal');
    if (failNext) {
      failNext = false;
      return reply({ result: { data: { status: 'conflict' } } });
    }
    base.data = body.data;
    base.version++;
    return reply({ result: { data: { status: 'applied' } } });
  });
  await page.goto('https://preview.test/');
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
  await tap('Use a sign-in code');
  await page.getByLabel('Sign-in code').fill('fixture-only');
  await tap('Connect account');
  await expect(page.getByText('Good morning, Casey')).toBeVisible();
  return { tap, base, user, conflict: () => { failNext = true; }, endDay: () => { afterBell = true; } };
}

test('the last bell loads the next school day without waiting for the minute refresh', async ({ page }) => {
  const { endDay } = await connectSchoolDay(page);
  await page.clock.setSystemTime(new Date('2026-09-08T14:09:55Z'));
  await page.clock.fastForward(1000);
  await expect(page.getByText('Last period of the day')).toBeVisible();
  endDay();
  await page.clock.fastForward(5000);
  await expect(page.getByText('Wednesday, Sep 9, 2026 at 8:00 AM')).toBeVisible();
  await expect(page.getByText("School's out")).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Toggle countdown precision' })).toHaveCount(0);
});

test('Now card follows the account style, tap precision and passing time', async ({ page }, info) => {
  const { tap, user } = await connectSchoolDay(page);
  await expect(page.getByRole('progressbar', { name: 'Period progress' })).toHaveAttribute('aria-valuenow', '50');
  await expect(page.getByText('10 min passing')).toBeVisible();
  await page.screenshot({ path: info.outputPath('split.png') });
  await page.getByRole('button', { name: /^Right now, Algebra, Room 101, Ends in/ }).tap();
  await expect(page.getByText(/^29:\d\d$|^30:00$/)).toBeVisible();
  for (const [label, style] of [['Line', 'classic'], ['Block', 'block'], ['Split', 'split']]) {
    await tap('Account');
    await tap(label);
    await expect.poll(() => user.nowCard).toBe(style);
    await tap('Today');
    if (style === 'classic') await expect(page.getByText(/Then English at 9:10 AM/)).toBeVisible();
    if (style === 'block') await expect(page.getByText('Room 204 · Mr. Ray', { exact: true })).toBeVisible();
  }
  await expect(page.getByText('10 min passing')).toBeVisible();
  await page.clock.fastForward(30 * 60000);
  await expect(page.getByRole('button', { name: /^Up next, English, Room 204, Starts in/ })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Period progress' })).toHaveCount(0);
  await page.clock.fastForward(10 * 60000);
  await expect(page.getByText('Last period of the day')).toBeVisible();
});

test('Today and Schedule edit a single period and preserve other assignments', async ({ page }, info) => {
  const { tap, base, conflict } = await connectSchoolDay(page);
  await tap('View Algebra');
  await expect(page.getByRole('radio')).toHaveCount(0);
  await tap('Unlock schedule to edit');
  const option = (name: string) => page.getByRole('radio', { name, exact: true });
  await expect(option('Algebra')).toBeChecked();
  await page.screenshot({ path: info.outputPath('period.png') });
  conflict();
  await option('Free period').tap();
  await expect(page.getByRole('alert')).toContainText('changed on another device');
  await expect(option('Algebra')).toBeChecked();
  await option('Free period').tap();
  await expect(option('Free period')).toBeChecked();
  expect(base.data.assignments).toEqual({ b: 'english' });
  expect(base.data.freePeriods).toEqual(['c', 'a']);
  await tap('Done');
  await tap('Full schedule');
  await tap('View Free period');
  await option('Not set').tap();
  await expect(option('Not set')).toBeChecked();
  expect(base.data.freePeriods).toEqual(['c']);
  await option('Environmental Science and Sustainability').tap();
  await expect(option('Environmental Science and Sustainability')).toBeChecked();
  expect(base.data.assignments).toEqual({ a: 'science', b: 'english' });
  await tap('Adjust this day');
  await expect(page.getByText('Tuesday, Sep 8, 2026 · only this date')).toBeVisible();
  await tap('Cancel');
  await tap('Quasar');
  await expect(page.getByRole('button', { name: /^Right now, Environmental Science/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('long-title.png') });
});

test('a weekend points to the next school day without counting its periods as today', async ({ page }) => {
  const { tap } = await connectSchoolDay(page, true);
  await expect(page.getByText('Tuesday, Sep 8, 2026 at 8:00 AM')).toBeVisible();
  await expect(page.getByText('periods left')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Toggle countdown precision' })).toHaveCount(0);
  await tap('Full schedule');
  await expect(page.getByText('Tuesday, Sep 8, 2026', { exact: true })).toBeVisible();
  await tap('View English');
  await page.getByRole('dialog').getByRole('button', { name: 'Unlock schedule to edit' }).tap();
  await tap('Adjust this day');
  await expect(page.getByText('Tuesday, Sep 8, 2026 · only this date')).toBeVisible();
});

test('production opens on sign-in without sample data or tabs', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('https://preview.test/');
  for (const provider of ['Google', 'Apple', 'email']) {
    await expect(page.getByRole('button', { name: 'Continue with ' + provider })).toBeVisible();
  }
  await expect(page.getByText(/sample|algebra|english|today|alex/i)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('login.png') });
  await page.getByRole('button', { name: 'Continue with email' }).tap();
  await expect(page.getByLabel('Email address')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Send code' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('email.png') });
  await page.getByRole('button', { name: 'Back to sign in' }).tap();
  await expect(page.getByRole('button', { name: 'Continue with Apple' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the camera cutout stays clear throughout sign-in', async ({ page }, info) => {
  await page.setViewportSize({ width: 402, height: 874 });
  await page.route('https://getquasarapp.com/api/**', route => route.fulfill({
    json: { challenge: 'inbox' },
    headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' },
  }));
  await page.goto('https://preview.test/');
  const viewport = page.getByTestId('sign-in-viewport');
  const art = page.getByTestId('sign-in-artwork');
  const back = page.getByRole('button', { name: 'Back to sign in' });
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
  await expect(art).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => Promise.all([...document.images].map(image => image.decode())));
  // Supply the same insets a native device reports to the safe-area provider.
  // Only its hidden measurement element gets the simulated padding.
  async function setInsets(top: number, side: number, bottom: number) {
    await page.addStyleTag({ content: `div[style*="safe-area-inset-top"] {
      padding: ${top}px ${side}px ${bottom}px !important; transition: none !important;
    }` });
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    // A focused field may scroll its contents on rotation. The viewport
    // itself must always stay inside the cutout and both side insets.
    await expect.poll(() => viewport.boundingBox()).toMatchObject({
      x: side, y: top, width: page.viewportSize()!.width - 2 * side,
    });
  }
  async function checkScreen(name: string) {
    expect((await art.boundingBox())!.y).toBeGreaterThanOrEqual(62);
    if (name !== 'login') expect((await back.boundingBox())!.y).toBeGreaterThanOrEqual(62);
    await page.screenshot({ path: info.outputPath(name + '.png') });
  }
  await setInsets(47, 0, 34);
  await setInsets(62, 0, 34);
  await checkScreen('login');
  await tap('Continue with email');
  await expect(page.getByLabel('Email address')).toBeFocused();
  await checkScreen('email');
  await page.getByLabel('Email address').fill('student@example.org');
  await tap('Send code');
  await expect(page.getByLabel('Verification code')).toBeFocused();
  await checkScreen('verification');
  await back.tap();
  await tap('Use a sign-in code');
  await checkScreen('pair');
  await page.setViewportSize({ width: 874, height: 402 });
  await setInsets(0, 62, 21);
  await expect.poll(async () => (await back.boundingBox())!.x).toBeGreaterThanOrEqual(62);
  await page.screenshot({ path: info.outputPath('landscape.png') });
  await back.tap();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
});

test('email, verification and connection errors stay on the signed-out screen', async ({ page }, info) => {
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,authorization' };
  const email = 'student@example.org';
  await page.route('https://getquasarapp.com/api/**', async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = req.postDataJSON();
    if (body.action === 'providers') return route.fulfill({ json: { apple: false }, headers });
    if (req.url().endsWith('/email-code')) {
      expect(body).toEqual({ email });
      return route.fulfill({ json: { challenge: 'challenge' }, headers });
    }
    expect(body).toEqual({ action: 'email', email, challenge: 'challenge', code: '123456' });
    return route.fulfill({ status: 401, json: { error: 'Code expired' }, headers });
  });
  await page.goto('https://preview.test/');
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
  await tap('Continue with Apple');
  await expect(page.getByRole('alert')).toContainText('Apple sign-in isn’t available');
  await tap('Continue with email');
  await page.getByLabel('Email address').fill(email);
  await tap('Send code');
  await expect(page.getByLabel('Verification code')).toBeFocused();
  await page.screenshot({ path: info.outputPath('verification.png') });
  await page.getByLabel('Verification code').fill('123 456');
  await tap('Verify and continue');
  await expect(page.getByRole('alert')).toHaveText('Code expired');
  await tap('Change email or request another code');
  await expect(page.getByLabel('Email address')).toHaveValue(email);
  await expect(page.getByText(/sample|algebra|english|today|alex/i)).toHaveCount(0);
});

for (const method of ['Google', 'Apple', 'email']) {
  test(method + ' sign-in opens the authorized workspace on a small phone', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,authorization' };
    const email = 'student@example.org';
    const code = 'x'.repeat(32);
    let challenge: string | null = null;
    let redemptions = 0;
    await page.route('https://getquasarapp.com/api/**', async route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const body = req.postDataJSON();
      const reply = (json: object) => route.fulfill({ json, headers });
      if (body.action === 'providers') return reply({ apple: true });
      if (req.url().endsWith('/email-code')) {
        expect(body).toEqual({ email });
        return reply({ challenge: 'inbox' });
      }
      if (body.action === 'workspace') {
        expect(req.headers().authorization).toBe('Bearer device');
        return reply({
          user: { id: 'user', displayName: 'Casey', email }, localTime: '08:45', tasks: [],
          today: { date: '2026-09-08', dateLabel: 'Tuesday, Sep 8', closed: true, periods: [] },
        });
      }
      if (method === 'email') {
        expect(body).toEqual({ action: 'email', email, challenge: 'inbox', code: '012345' });
      } else {
        expect(body).toEqual({ action: 'redeem', code, verifier: expect.stringMatching(/^[a-f0-9]{64}$/) });
        expect(createHash('sha256').update(body.verifier).digest('hex')).toBe(challenge);
      }
      redemptions++;
      return reply({ token: 'device' });
    });
    // Exercise the Expo browser handoff without opening a real account or
    // sending a code. Only the external identity provider is simulated.
    await page.addInitScript(() => {
      window.open = url => {
        sessionStorage.setItem('sign-in-url', String(url));
        return { closed: false, focus() {}, close() {} } as Window;
      };
    });
    await page.goto('https://preview.test/');
    const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
    await tap('Continue with ' + method);
    if (method === 'email') {
      await page.getByLabel('Email address').fill(email);
      await tap('Send code');
      await page.getByLabel('Verification code').fill('012 345');
      await tap('Verify and continue');
    } else {
      for (const mismatch of [true, false]) {
        await page.waitForFunction(() => !!localStorage.getItem('ExpoWebBrowserRedirectHandle'));
        const url = new URL(await page.evaluate(() => sessionStorage.getItem('sign-in-url')!));
        expect(url.origin + url.pathname).toBe('https://getquasarapp.com/mobile/connect');
        expect(url.searchParams.get('provider')).toBe(method.toLowerCase());
        expect(url.searchParams.has('verifier')).toBe(false);
        challenge = url.searchParams.get('challenge');
        const state = url.searchParams.get('state')!;
        await page.evaluate(({ state, mismatch, code }) => {
          const url = 'com.getquasarapp.preview://sign-in?state=' + (mismatch ? 'other' : state) + '&code=' + code;
          window.postMessage({ expoSender: state, url }, location.origin);
        }, { state, mismatch, code });
        if (mismatch) {
          await expect(page.getByRole('alert')).toContainText('didn’t match this device');
          expect(redemptions).toBe(0);
          await tap('Continue with ' + method);
        }
      }
    }
    await expect(page.getByText('Good morning, Casey')).toBeVisible();
    expect(redemptions).toBe(1);
    await expect(page.getByText(/sample|algebra|alex/i)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
