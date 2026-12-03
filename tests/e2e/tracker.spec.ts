import { test, expect, hydrating } from './fixtures';
import { type BrowserContext, type Locator, type Page } from '@playwright/test';
import { encode } from 'next-auth/jwt';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { openDatabase } from '../../src/server/db';
import { Service } from '../../src/server/service';
import { DirectoryService } from '../../src/server/directory';
import { CalendarService } from '../../src/server/calendar';
import { exampleSchedule } from '../../src/domain/example';
import { cycleDaySlots, emptyPersonalSchedule, personalScheduleSchema } from '../../src/domain/schedule';

function seed(email = `${randomUUID()}@example.com`, joined = true, schedule = exampleSchedule) {
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const id = randomUUID();
    db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, id, email, 'Browser Student', 'Browser Test Student', new Date().toISOString());
    const service = new Service(db, 'browser-owner@example.com');
    const school = service.createSchool(id, { name: `Browser High ${id.slice(0, 6)}`, location: 'Boston, MA', schedule });
    if (joined) service.join(id, { schoolId: school.id, choice: 'community' });
    // These scenarios exercise editing; default-lock coverage lives in schedule-following.spec.ts.
    const base = service.entity(id, 'personal');
    service.sync(id, { mutationId: randomUUID(), id: 'personal', kind: 'personal', base,
      data: { ...(base?.data ?? emptyPersonalSchedule()), scheduleLocked: false } });
    return { id, school };
  } finally { db.close(); }
}

async function authenticate(context: BrowserContext, id: string) {
  // Test fixture issues a normal encrypted session. The application has no test-auth endpoint.
  const token = await encode({ secret: process.env.E2E_AUTH_SECRET!, token: { userId: id, authAt: Date.now() }, maxAge: 3600 });
  await context.addCookies([{ name: 'next-auth.session-token', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax', expires: Date.now() / 1000 + 3600 }]);
}

const saved = (page: Page) => page.getByRole('status').filter({ hasText: /^Saved$/ }).first();
const dialog = (page: Page) => page.getByRole('dialog');
/** Pick an option from a shadcn/ui Select by its visible label. */
async function choose(select: Locator, option: string) {
  await select.click();
  await select.page().getByRole('option', { name: option, exact: true }).click();
}

async function savePersonalTimes(page: Page) {
  const choice = page.getByRole('dialog', { name: 'Change bell times', exact: true });
  await expect(choice).toContainText('Who needs this time change?');
  await choice.getByRole('button', { name: 'Only for me', exact: true }).click();
  await expect(choice).toHaveCount(0);
}

type Point = { x: number; y: number };
/** A point in a locator, in viewport coordinates. Stale after any scroll: read it again. */
async function pointIn(target: Locator, offset?: Point): Promise<Point> {
  const box = (await target.boundingBox())!;
  return offset ? { x: box.x + offset.x, y: box.y + offset.y } : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
/** A real mouse drag. Unlike `dragTo` it sends several moves, so the timetable's drop preview and auto-scroll take part. */
async function mouseDrag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 4, from.y + 4, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}
/** One finger pressing, holding, dragging and lifting, through CDP (Chromium only; needs hasTouch). Both points must be in the viewport. */
async function touchDrag(page: Page, from: Point, to: Point, { hold = 400, beforeRelease }: { hold?: number; beforeRelease?: () => Promise<void> } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(point => ({ x: Math.round(point.x), y: Math.round(point.y), id: 1 })) });
  try {
    await touch('touchStart', [from]);
    if (hold) await page.waitForTimeout(hold);
    for (let step = 1; step <= 10; step++) await touch('touchMove', [{ x: from.x + (to.x - from.x) * step / 10, y: from.y + (to.y - from.y) * step / 10 }]);
    await page.waitForTimeout(60);
    await beforeRelease?.();
    await touch('touchEnd', []);
  } finally { await cdp.detach().catch(() => {}); }
}

/** A countdown line is hidden by its clipping container, not by opacity. Wait for the slide to finish. */
const shown = (form: Locator) => form.evaluate((line) => {
  const bounds = line.getBoundingClientRect();
  const clip = line.parentElement!.getBoundingClientRect();
  const visibleHeight = Math.max(0, Math.min(bounds.bottom, clip.bottom) - Math.max(bounds.top, clip.top));
  if (visibleHeight < 0.5) return '0';
  if (visibleHeight >= bounds.height - 0.5) return '1';
  return 'sliding';
});

test('countdown reveals live seconds on hover and keyboard focus', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.clock.setFixedTime(new Date('2026-09-17T12:51:37Z'));
  await page.goto('/');
  const countdown = page.getByRole('button', { name: /^Ends in/ });
  const minutesForm = countdown.locator('[data-shown]').first();
  const secondsForm = countdown.locator('[data-shown]').last();
  await expect(countdown).toHaveAccessibleName('Ends in 9 min');
  await expect.poll(() => shown(secondsForm)).toBe('0');
  await countdown.hover();
  await expect(countdown).toHaveAccessibleName('Ends in 8:23 (minutes and seconds)');
  await expect.poll(() => shown(minutesForm)).toBe('0');
  await expect.poll(() => shown(secondsForm)).toBe('1');
  await page.clock.setFixedTime(new Date('2026-09-17T12:51:38Z'));
  await expect(countdown).toHaveAccessibleName('Ends in 8:22 (minutes and seconds)');
  await page.mouse.move(0, 0);
  await expect.poll(() => shown(secondsForm)).toBe('0');
  await page.keyboard.press('Tab');
  await countdown.focus();
  await expect(countdown).toHaveAccessibleName('Ends in 8:22 (minutes and seconds)');
  await page.keyboard.press('Tab');
  await expect.poll(() => shown(secondsForm)).toBe('0');
});

test('countdown stays revealed and keeps its width while hovered at the number\'s edge', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.clock.setFixedTime(new Date('2026-09-17T12:51:37Z'));
  await page.goto('/');
  const countdown = page.getByRole('button', { name: /^Ends in/ });
  await expect(countdown).toHaveAccessibleName('Ends in 9 min');
  const box = (await countdown.boundingBox())!;
  const number = (await countdown.locator('[data-shown]').first().boundingBox())!;
  // Where "9 min" starts: "8:23" is narrower, so a button that resized shrank out from under this point and flickered.
  await countdown.hover({ position: { x: number.x - box.x + 2, y: box.height / 2 } });
  await expect(countdown).toHaveAccessibleName('Ends in 8:23 (minutes and seconds)');
  // The flicker cycles every few frames, so sample often for a full second rather than once.
  for (let check = 0; check < 20; check++) {
    await page.waitForTimeout(50);
    expect(await countdown.getAttribute('aria-label')).toBe('Ends in 8:23 (minutes and seconds)');
  }
  // Both forms share one grid cell, so revealing the seconds never resizes the button.
  expect((await countdown.boundingBox())!.width).toBe(box.width);
  await page.mouse.move(0, 0);
  await expect(countdown).toHaveAccessibleName('Ends in 9 min');
});

test.describe('touch countdown', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('tapping toggles seconds and respects reduced motion', async ({ page, context }) => {
    const fixture = seed(); await authenticate(context, fixture.id);
    await page.clock.setFixedTime(new Date('2026-09-17T12:51:37Z'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const countdown = page.getByRole('button', { name: /^Ends in/ });
    await expect(countdown).toHaveAccessibleName('Ends in 9 min');
    await countdown.tap();
    await expect(countdown).toHaveAccessibleName('Ends in 8:23 (minutes and seconds)');
    await expect(countdown).toHaveAttribute('aria-pressed', 'true');
    await expect(countdown.locator('[data-shown]').first()).toHaveCSS('transition-duration', '0s');
    await countdown.tap();
    await expect(countdown).toHaveAccessibleName('Ends in 9 min');
    await expect(countdown).toHaveAttribute('aria-pressed', 'false');
  });
});

async function quickAdd(page: Page, title: string) {
  await page.getByLabel('New task').fill(title);
  await page.getByLabel('New task').press('Enter');
  await expect(page.getByLabel(`Mark ${title} complete`)).toBeVisible();
}

test('requires sign-in, denies anonymous APIs and rejects cross-origin mutations', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  const response = await request.get('/api/trpc/workspace');
  expect(response.status()).toBe(401);
  const cross = await request.post('/api/trpc/profile.save', { headers: { origin: 'https://elsewhere.example' }, data: { displayName: 'No', fullName: 'No' } });
  expect(cross.status()).toBe(403);
});

test('explicit community choice, class and task persistence, offline reload and upload', async ({ page, context }) => {
  const fixture = seed(undefined, false); await authenticate(context, fixture.id);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Find your school' })).toBeVisible();
  await page.getByLabel('School name or location').fill(fixture.school.name);
  await page.getByRole('button', { name: fixture.school.name }).click();
  await expect(page.getByRole('heading', { name: 'Which schedule should Quasar follow?' })).toBeVisible();
  const join = page.getByRole('button', { name: `Join ${fixture.school.name}` });
  await expect(join).toBeDisabled();
  await choose(page.getByLabel('Your grade', { exact: true }), 'Grade 9');
  // The unreviewed community schedule is not preselected, so Join stays disabled until it is picked.
  await expect(page.getByRole('radio', { name: /Use the community schedule/ })).toHaveAttribute('aria-checked', 'false');
  await expect(join).toBeDisabled();
  await page.getByRole('radio', { name: /Use the community schedule/ }).click();
  await join.click();
  // The wizard continues with the classes step; adding one here proves it lands in the synced personal schedule.
  await expect(page.getByRole('heading', { name: 'Add your classes' })).toBeVisible();
  await page.getByLabel('Class', { exact: true }).fill('Setup Chemistry');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Periods for Setup Chemistry' })).toBeVisible();
  await page.getByRole('button', { name: 'Next: homework' }).click();
  // The homework calendar step explains Schoology first and rejects links that are not real feeds.
  await expect(page.getByRole('heading', { name: 'Get homework in automatically' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Schoology' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(/Share Calendar/)).toBeVisible();
  await page.getByLabel('iCal link').fill('http://localhost/not-a-feed');
  await page.getByRole('button', { name: 'Connect calendar' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'HTTPS iCalendar feed' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByRole('heading', { name: /Browser Student/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Finish setting up' })).toBeVisible();
  await expect(page.getByText('Connect your homework calendar')).toBeVisible();
  await page.getByRole('button', { name: 'Hide setup checklist' }).click();
  await expect(page.getByRole('heading', { name: 'Finish setting up' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Classes' }).click();
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Biology');
  await dialog(page).getByRole('button', { name: 'Add class' }).click();
  await expect(page.getByRole('button', { name: 'Edit Biology' })).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await page.getByRole('link', { name: 'Tasks' }).click();
  await quickAdd(page, 'Read biology chapter');
  await expect(saved(page)).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('Mark Read biology chapter complete')).toBeVisible();
  await page.getByRole('link', { name: 'Classes' }).click();
  await expect(page.getByRole('button', { name: 'Edit Biology' })).toBeVisible();
  await page.waitForFunction(async () => {
    if (!navigator.serviceWorker.controller) return false;
    const names = await caches.keys();
    for (const name of names) if (name.startsWith('quasar-public-shell-') && await (await caches.open(name)).match('/offline')) return true;
    return false;
  });
  await context.setOffline(true);
  const offlineResponse = await page.goto('/tasks');
  expect(await offlineResponse?.text()).not.toContain('Continue with Google');
  await page.reload();
  await expect(page.locator('[aria-label="Offline · saved on this device"]:visible')).toBeVisible();
  // Completion moves the row into the collapsed completed section after IndexedDB commits.
  await page.getByLabel('Mark Read biology chapter complete').click();
  await expect(page.getByRole('button', { name: /Completed · 1/ })).toBeVisible();
  await quickAdd(page, 'Offline task');
  await page.reload();
  await expect(page.getByLabel('Mark Offline task complete')).toBeVisible();
  await page.getByRole('button', { name: /Completed · 1/ }).click();
  await expect(page.getByLabel('Mark Read biology chapter incomplete')).toBeChecked();
  await context.setOffline(false);
  await expect(saved(page)).toBeVisible({ timeout: 30000 });
  await page.reload();
  await expect(page.getByLabel('Mark Offline task complete')).toBeVisible();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const rows = new Service(db).workspace(fixture.id).entities.filter((e) => e.kind === 'task' && !e.deleted);
    expect(rows).toHaveLength(2);
    expect(rows.find((e) => e.data.title === 'Read biology chapter')?.data.completed).toBe(true);
    expect(new Service(db).workspace(fixture.id).entities.find((e) => e.kind === 'personal')?.data).toMatchObject({ classes: expect.arrayContaining([expect.objectContaining({ id: 'Biology', name: 'Biology' }), expect.objectContaining({ name: 'Setup Chemistry' })]) });
  } finally { db.close(); }
});

test('school switching requires confirmation and keeps saved classes and tasks', async ({ page, context }, testInfo) => {
  execFileSync('npm', ['run', 'beta', '--', 'create', 'school-switching', '--name', 'School switching', '--code', 'BROWSERFIXTURE'], {
    env: { ...process.env, DATABASE_PATH: process.env.E2E_DATABASE_PATH, BETAS_PATH: '' },
  });
  const fixture = seed();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(db, 'browser-owner@example.com');
    db.prepare('UPDATE schools SET name=? WHERE id=?').run('Cedar High', fixture.school.id);
    service.createSchool(fixture.id, { name: 'Maple High', location: 'Cambridge, MA', schedule: exampleSchedule });
    const base = service.entity(fixture.id, 'personal')!;
    service.sync(fixture.id, { mutationId: randomUUID(), id: 'personal', kind: 'personal', base,
      data: { ...base.data, grade: '9', classes: [{ id: 'Biology', name: 'Biology' }] } });
    service.sync(fixture.id, { mutationId: randomUUID(), id: 'lab', kind: 'task', base: null,
      data: { title: 'Finish lab report', dueDate: null, dueTime: null, classId: 'Biology', notes: '', completed: false } });
  } finally { db.close(); }
  await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/classes');
  const account = page.getByRole('dialog', { name: 'Account', exact: true });
  const desktopAccount = page.getByRole('button', { name: /^Browser Student/ });
  const switchSchool = account.getByRole('button', { name: 'Switch school', exact: true });
  await desktopAccount.click();
  await expect(switchSchool).toHaveCount(0);
  await account.getByRole('button', { name: /^Betas/ }).click();
  const betas = page.getByRole('dialog', { name: 'Betas', exact: true });
  await betas.getByLabel('Beta code').fill('BROWSERFIXTURE');
  await betas.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(betas.getByText('You’re in School switching.')).toBeVisible();
  await betas.getByRole('button', { name: 'Close', exact: true }).click();
  await switchSchool.click();
  const search = page.getByRole('textbox', { name: 'School name or location' });
  await expect(page.getByRole('heading', { name: 'Switch school', exact: true })).toBeVisible();
  await search.fill('Cedar High');
  await expect(page.getByText('No other schools match “Cedar High”.')).toBeVisible();
  await search.fill('Maple High');
  const destination = page.getByRole('button', { name: 'Choose Maple High', exact: true });
  await expect(destination).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('school-search.png'), animations: 'disabled' });
  await destination.click();
  await page.getByRole('button', { name: 'Cancel switch', exact: true }).click();
  await desktopAccount.click();
  await expect(account.getByText('Cedar High', { exact: true })).toBeVisible();
  await account.getByRole('button', { name: 'Close', exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await switchSchool.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('account-switch-school.png'), animations: 'disabled' });
  await switchSchool.click();
  await search.fill('Maple High');
  await destination.click();
  const confirm = page.getByRole('button', { name: 'Confirm school switch', exact: true });
  await expect(confirm).toBeDisabled();
  await choose(page.getByLabel('Your grade', { exact: true }), 'Grade 10');
  await page.getByRole('radio', { name: /Use the community schedule/ }).click();
  await expect(confirm).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('confirm-school-switch.png'), animations: 'disabled', fullPage: true });
  await confirm.click();
  await expect(page.getByRole('button', { name: 'Edit Biology', exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(account.getByText('Maple High', { exact: true })).toBeVisible();
  await account.getByRole('button', { name: 'Close', exact: true }).click();
  await page.goto('/tasks');
  await expect(page.getByText('Finish lab report', { exact: true })).toBeVisible();
});

test('recovers a suspended browser database and uploads each offline task once', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/tasks');
  await expect(saved(page)).toBeVisible();
  await context.setOffline(true);
  await quickAdd(page, 'Saved before suspension');
  await quickAdd(page, 'Also saved offline');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'workspaces') {
        IDBObjectStore.prototype.put = put;
        document.documentElement.dataset.storageFailureInjected = 'true';
        throw new DOMException('Attempt to delete range from database without an in-progress transaction', 'UnknownError');
      }
      return put.apply(this, args);
    };
  });
  await context.setOffline(false);
  await expect(page.locator('html')).toHaveAttribute('data-storage-failure-injected', 'true');
  await expect(saved(page)).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByLabel('Mark Saved before suspension complete')).toBeVisible();
  await expect(page.getByLabel('Mark Also saved offline complete')).toBeVisible();
  await expect(saved(page)).toBeVisible();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const tasks = new Service(db).workspace(fixture.id).entities.filter(entity => entity.kind === 'task');
    expect(tasks).toHaveLength(2);
    expect(tasks.every(entity => entity.version === 1)).toBe(true);
  } finally { db.close(); }
});

test('admin UI enforces owner authorization and publishes locked approved revisions', async ({ page, context }) => {
  const student = seed(); await authenticate(context, student.id);
  await page.goto('/admin');
  await expect(page.getByText('This page is available to Quasar staff.')).toBeVisible();
  const owner = seed('browser-owner@example.com'); await authenticate(context, owner.id);
  await page.reload();
  await page.getByRole('tab', { name: 'Schools' }).click();
  const schoolRow = page.getByRole('row').filter({ hasText: owner.school.name });
  await schoolRow.getByRole('button', { name: `Review ${owner.school.name}` }).click();
  const approved = dialog(page).getByRole('switch', { name: 'Approved default schedule' });
  const locked = dialog(page).getByRole('switch', { name: 'Lock shared edits to support' });
  await approved.click(); await expect(approved).toHaveAttribute('aria-checked', 'true');
  await locked.click(); await expect(locked).toHaveAttribute('aria-checked', 'true');
  await dialog(page).getByRole('button', { name: 'Save school revision' }).click();
  await expect(dialog(page).getByText('Published')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(schoolRow).toContainText('Support locked');
  await expect(schoolRow).toContainText('Approved');
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try { expect(new Service(db).school(owner.school.id)).toMatchObject({ approved: true, supportLocked: true, version: 2 }); }
  finally { db.close(); }
});

test('the owner console opens a member with a reason, edits their classes and tasks, and logs it', async ({ page, context }, testInfo) => {
  const student = seed();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(db, 'browser-owner@example.com');
    const personal = service.entity(student.id, 'personal')!;
    service.sync(student.id, { mutationId: randomUUID(), id: 'personal', kind: 'personal', base: personal, data: { ...personal.data, classes: [{ id: 'bio', name: 'Biology' }] } });
    service.sync(student.id, { mutationId: randomUUID(), id: 'lab', kind: 'task', base: null, data: { title: 'Lab report', dueDate: null, dueTime: null, classId: null, notes: '', completed: false } });
  } finally { db.close(); }
  const owner = seed('browser-owner@example.com');
  // A session whose Google sign-in is older than two hours must sign in again before the tools open.
  const stale = await encode({ secret: process.env.E2E_AUTH_SECRET!, token: { userId: owner.id, authAt: Date.now() - 3 * 3_600_000 }, maxAge: 3600 });
  await context.addCookies([{ name: 'next-auth.session-token', value: stale, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax', expires: Date.now() / 1000 + 3600 }]);
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Confirm it’s you' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in again with Google' })).toBeVisible();
  await authenticate(context, owner.id);
  await page.reload();

  await page.getByRole('tab', { name: 'People' }).click();
  await page.getByRole('textbox', { name: 'Search members' }).fill(student.id);
  await page.getByRole('row').filter({ hasText: student.school.name }).getByRole('button', { name: 'Open Browser Student' }).click();
  await expect(dialog(page)).toContainText('Opening it is written to the audit log');
  await dialog(page).getByRole('button', { name: 'Reviewing a report' }).click();
  const record = page.getByRole('dialog', { name: 'Browser Student' });
  await expect(record.getByRole('tab', { name: 'Classes · 1' })).toBeVisible();
  await expect(record.getByRole('button', { name: 'Suspend account' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('admin-member-account.png') });
  await record.getByRole('tab', { name: 'Friends & chats' }).click();
  await expect(record.getByText('Message text stays private')).toBeVisible();

  await record.getByRole('tab', { name: 'Classes · 1' }).click();
  await record.getByRole('textbox', { name: 'Name' }).fill('AP Biology');
  await page.screenshot({ path: testInfo.outputPath('admin-member-classes.png') });
  await record.getByRole('button', { name: 'Save classes' }).click();
  await expect(record.getByRole('button', { name: 'Save classes' })).toBeDisabled();
  await record.getByRole('tab', { name: 'Tasks · 1' }).click();
  await record.getByRole('button', { name: 'Edit Lab report' }).click();
  const taskDialog = page.getByRole('dialog', { name: 'Edit task' });
  await taskDialog.getByRole('textbox', { name: 'Title' }).fill('Lab report (final)');
  await taskDialog.getByRole('button', { name: 'Save task' }).click();
  await expect(record.getByRole('button', { name: 'Edit Lab report (final)' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('admin-member.png') });
  await record.getByRole('tab', { name: 'Activity' }).click();
  await expect(record.getByText('Edited classes')).toBeVisible();
  await expect(record.getByText('“Reviewing a report”')).toBeVisible();
  await record.getByRole('button', { name: 'Done', exact: true }).click();

  const check = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(check);
    expect(service.entity(student.id, 'personal')!.data).toMatchObject({ classes: [{ id: 'bio', name: 'AP Biology' }] });
    expect(service.entity(student.id, 'lab')!.data).toMatchObject({ title: 'Lab report (final)' });
  } finally { check.close(); }
  await page.getByRole('tab', { name: 'Audit log' }).click();
  const edited = page.getByRole('row').filter({ hasText: 'Edited a task' }).first();
  await expect(edited).toContainText('about Browser Student');
  // The name is a link back to the member's record; a member opened once this session needs no second reason.
  await edited.getByRole('button', { name: 'Browser Student' }).click();
  await expect(page.getByRole('dialog', { name: 'Browser Student' }).getByRole('tab', { name: 'Activity' })).toBeVisible();
});

test('competing device edits require a visible choice and sign-out clears the account cache', async ({ page, context, browser }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/tasks');
  await quickAdd(page, 'Original task');
  await expect(saved(page)).toBeVisible();
  const laptop = await browser.newContext(); await authenticate(laptop, fixture.id);
  try {
    const other = hydrating(await laptop.newPage()); await other.goto('http://localhost:3100/tasks');
    await expect(other.getByRole('button', { name: 'Edit Original task' })).toBeVisible();
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Edit Original task' }).click();
    await dialog(page).getByLabel('Task', { exact: true }).fill('Phone title');
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit Phone title' })).toBeVisible();
    await other.getByRole('button', { name: 'Edit Original task' }).click();
    await dialog(other).getByLabel('Task', { exact: true }).fill('Laptop title');
    await dialog(other).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(saved(other)).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByRole('heading', { name: 'Choose which changes to keep' })).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('cell', { name: 'Phone title' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Laptop title' })).toBeVisible();
    await page.getByRole('button', { name: 'Keep my changes', exact: true }).click();
    await expect(saved(page)).toBeVisible();
    const db = openDatabase(process.env.E2E_DATABASE_PATH!);
    try { expect(new Service(db).workspace(fixture.id).entities.find((e) => e.kind === 'task')?.data.title).toBe('Phone title'); }
    finally { db.close(); }
    // A per-device setup flag keyed by the account id, as the setup checklist writes it.
    await page.evaluate((accountId) => localStorage.setItem(`quasar.setup.tick-verify.${accountId}`, '1'), fixture.id);
    await page.getByRole('button', { name: /Browser Student/ }).click();
    await dialog(page).getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    // Nothing in localStorage reveals which account used this browser.
    const storedKeys = await page.evaluate(() => Object.keys(localStorage));
    expect(storedKeys.filter((name) => name.includes(fixture.id))).toEqual([]);
    const cached = await page.evaluate(async (accountId) => {
      return await new Promise<boolean>((resolve, reject) => {
        const request = indexedDB.open('whatsnext-offline-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db.transaction('workspaces').objectStore('workspaces').get(accountId);
          get.onsuccess = () => { db.close(); resolve(Boolean(get.result)); };
          get.onerror = () => { db.close(); reject(get.error); };
        };
      });
    }, fixture.id);
    expect(cached).toBe(false);
    expect((await context.cookies()).some((cookie) => cookie.name === 'next-auth.session-token')).toBe(false);
  } finally { await laptop.close(); }
});

test('shared schedule edits use the structured editor and appear as a reviewable correction', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /^Periods/ }).click();
  await dialog(page).getByLabel('Period 1 name').fill('Advisory');
  await dialog(page).getByRole('button', { name: 'Publish revision' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('Revision 2')).toBeVisible();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try { expect(new Service(db).school(fixture.school.id).schedule.gradeSchedules?.['9']?.periods[0].label).toBe('Advisory'); }
  finally { db.close(); }
});

test('planner navigation, date browsing and mobile layout remain usable', async ({ page, context }, testInfo) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/classes');
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Biology');
  await dialog(page).getByLabel('Room').fill('Lab 2');
  await dialog(page).getByRole('button', { name: 'Add class' }).click();
  await page.getByRole('button', { name: 'Place Biology', exact: true }).click();
  await page.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: A', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await page.getByRole('link', { name: 'Today' }).click();
  await quickAdd(page, 'Read the next chapter');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('today-desktop.png'), fullPage: true });
  await page.getByRole('link', { name: 'Schedule' }).click();
  const date = page.getByLabel('Go to date');
  await expect(date).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('schedule-desktop.png'), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await date.fill('2026-09-12');
  await expect(page.getByText('No periods on this date.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(date).not.toHaveValue('2026-09-12');
  await page.getByRole('link', { name: 'Tasks' }).click();
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeInViewport();
  await page.getByLabel('Mark Read the next chapter complete').click();
  await expect(page.getByRole('button', { name: /Completed · 1/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Today' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('today-mobile.png'), fullPage: true });
  await page.getByRole('link', { name: 'Schedule' }).click();
  await page.screenshot({ path: testInfo.outputPath('schedule-mobile.png'), fullPage: true });
});

test('collapsed navigation centers icons and retains accessible links', async ({ page, context }, testInfo) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.goto('/classes');
  await page.getByRole('button', { name: 'Collapse navigation sidebar' }).click();
  const sidebar = page.locator('.app-sidebar');
  const verify = async () => {
    const rail = (await sidebar.boundingBox())!;
    expect(rail.width).toBe(56);
    for (const name of ['Today', 'Schedule', 'Tasks', 'Classes', 'School']) {
      const link = sidebar.getByRole('link', { name, exact: true });
      await expect(link).toBeVisible();
      await expect(link.locator('span')).toBeHidden();
      const icon = (await link.locator('svg').boundingBox())!;
      expect(Math.abs(icon.x + icon.width / 2 - (rail.x + rail.width / 2))).toBeLessThanOrEqual(1);
    }
  };
  await verify();
  await sidebar.getByRole('link', { name: 'School', exact: true }).click();
  await expect(page.getByRole('heading', { name: fixture.school.name })).toBeVisible();
  await page.reload();
  const openSidebar = page.getByRole('button', { name: 'Open sidebar', exact: true });
  await expect(openSidebar).toBeVisible();
  await verify();
  await page.mouse.move(600, 400);
  await page.screenshot({ path: testInfo.outputPath('collapsed-sidebar.png') });
  await expect(openSidebar.locator('[data-slot="sidebar-logo"]')).toBeVisible();
  await expect(openSidebar.locator('[data-slot="sidebar-open-icon"]')).toBeHidden();
  await expect(sidebar.locator('[data-slot="sidebar-header"] button')).toHaveCount(1);
  await openSidebar.hover();
  await expect(openSidebar.locator('[data-slot="sidebar-logo"]')).toBeHidden();
  await expect(openSidebar.locator('[data-slot="sidebar-open-icon"]')).toBeVisible();
  await expect(page.getByRole('tooltip', { name: 'Open sidebar' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('collapsed-sidebar-hover.png') });
  await openSidebar.click();
  await expect(sidebar.getByRole('link', { name: 'Classes', exact: true }).locator('span')).toBeVisible();
});

test('sidebar closes without an empty intermediate rail', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/classes');
  await expect(page.getByRole('button', { name: 'Collapse navigation sidebar' })).toBeVisible();
  await expect(page.locator('.app-sidebar').getByRole('button', { name: 'Saved. Dismiss notification', exact: true })).toBeVisible();

  const frame = await page.evaluate(async () => {
    const sidebar = document.querySelector('.app-sidebar')!;
    const center = (selector: string) => {
      const rect = sidebar.querySelector(selector)!.getBoundingClientRect();
      return rect.left + rect.width / 2;
    };
    (sidebar.querySelector('[data-slot="sidebar-trigger"]') as HTMLButtonElement).click();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return {
      width: sidebar.getBoundingClientRect().width,
      nav: center('[data-slot="sidebar-content"] a svg'),
      logo: center('[data-slot="sidebar-header"] button svg'),
      status: center('[data-slot="sidebar-footer"] [aria-label="Saved. Dismiss notification"] svg'),
    };
  });
  expect(frame.width).toBe(56);
  expect(Math.abs(frame.logo - frame.nav)).toBeLessThanOrEqual(1);
  expect(Math.abs(frame.status - frame.nav)).toBeLessThanOrEqual(1);
});

test('empty tasks fill the available width with one responsive navigation shell', async ({ page, context }, testInfo) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { name: 'All clear', exact: true })).toBeVisible();
  for (const width of [2048, 1280, 1024, 1023, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const desktop = width >= 1024;
    await expect(page.locator('.app-sidebar')).toBeVisible({ visible: desktop });
    await expect(page.locator('.app-topbar')).toBeVisible({ visible: !desktop });
    await expect(page.locator('.tabbar')).toBeVisible({ visible: !desktop });
    await expect(page.getByRole('link', { name: 'Quasar home' })).toHaveCount(1);
    const main = await page.locator('.app-main').boundingBox();
    expect(main!.width).toBe(Math.min(1120, width - (desktop ? 240 : 0)));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`tasks-${width}.png`), fullPage: true });
  }
});

test('remaining screens render without horizontal overflow on desktop and mobile', async ({ page, context }, testInfo) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  for (const [name, width] of [['desktop', 1280], ['mobile', 390]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/classes');
    await expect(page.getByRole('heading', { name: 'Classes', exact: true })).toBeVisible();
    await fits();
    await page.screenshot({ path: testInfo.outputPath(`classes-${name}.png`), fullPage: true });
    // Desktop has a School sidebar link; phones reach School through the Classes tab's My classes / School switch.
    if (name === 'desktop') await page.getByRole('link', { name: 'School' }).click();
    else await page.getByRole('radiogroup', { name: 'Your classes or your school' }).getByRole('radio', { name: 'School' }).click();
    await expect(page.getByRole('heading', { name: fixture.school.name })).toBeVisible();
    await fits();
    await page.screenshot({ path: testInfo.outputPath(`school-${name}.png`), fullPage: true });
    // A phone shows the list of sections alone; the shared schedule is in the Rotation section.
    if (name === 'mobile') {
      await page.getByRole('navigation', { name: 'School sections' }).getByRole('button', { name: /^(Rotation|Bell schedule)/ }).click();
      await fits();
    }
    await page.getByRole('button', { name: 'Edit shared schedule' }).click();
    await dialog(page).getByRole('tab', { name: /^Days/ }).click();
    await page.screenshot({ path: testInfo.outputPath(`editor-${name}.png`) });
    await page.keyboard.press('Escape');
  }
  // Theme preferences: chosen in the account sheet, applied immediately, and persisted across reloads.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Browser Student/ })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'ocean');
  await page.getByRole('button', { name: /Browser Student/ }).click();
  await dialog(page).getByRole('radio', { name: 'Indigo' }).click();
  await dialog(page).getByRole('radio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'indigo');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
  await page.screenshot({ path: testInfo.outputPath('theme-picker.png') });
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByRole('heading', { name: /Browser Student/ })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'indigo');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
  await page.screenshot({ path: testInfo.outputPath('today-dark-indigo.png') });
  await page.evaluate(() => { localStorage.removeItem('quasar.accent'); localStorage.removeItem('quasar.appearance'); });

  const newcomer = seed(undefined, false); await authenticate(context, newcomer.id);
  await page.goto('/');
  await page.getByLabel('School name or location').fill(newcomer.school.name);
  await page.getByRole('button', { name: newcomer.school.name }).click();
  await expect(page.getByRole('heading', { name: 'Which schedule should Quasar follow?' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('onboarding-choice.png'), fullPage: true });
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('button', { name: 'Add a school' }).click();
  await page.getByLabel('School name').fill('Screenshot High');
  await page.getByLabel('City and state').fill('Austin, TX');
  await page.getByRole('button', { name: 'Set up the schedule' }).click();
  await expect(page.getByRole('heading', { name: 'What are the periods called?' })).toBeVisible();
  await fits();
  await page.screenshot({ path: testInfo.outputPath('onboarding-create-periods.png'), fullPage: true });
  await page.getByRole('button', { name: 'Next: bell times' }).click();
  await expect(page.getByRole('heading', { name: 'Bell times on a normal day' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next: rotation days' })).toBeDisabled();
  await fits();
  await page.screenshot({ path: testInfo.outputPath('onboarding-create-times.png'), fullPage: true });

  const owner = seed('browser-owner@example.com'); await authenticate(context, owner.id);
  await page.goto('/admin');
  await page.getByRole('tab', { name: 'Schools' }).click();
  await page.getByRole('button', { name: `Review ${owner.school.name}` }).click();
  await expect(dialog(page)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('admin-review.png') });
});

test('custom accent controls persist, follow appearance and restore presets', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const sparkle = page.getByRole('link', { name: 'Quasar home', exact: true }).locator('svg > path');
  await expect(sparkle).toHaveCSS('fill', 'rgb(79, 70, 229)');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  const hex = dialog(page).getByRole('textbox', { name: 'Custom accent hex color' });
  await hex.fill('#facc15');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom');
  const primary = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--primary'));
  const light = await primary();
  await dialog(page).getByRole('radio', { name: 'Dark', exact: true }).click();
  expect(await primary()).not.toBe(light);
  await page.keyboard.press('Escape');
  await expect(sparkle).toHaveCSS('fill', 'rgb(79, 70, 229)');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(hex).toHaveValue('#facc15');
  await hex.fill('#zzzzzz');
  await hex.blur();
  await expect(hex).toHaveValue('#facc15');
  await dialog(page).getByRole('group', { name: 'Saturation and brightness', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(hex).not.toHaveValue('#facc15');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog(page).getByRole('radio', { name: 'Indigo', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'indigo');
  expect(await primary()).toBe('');
  await hex.fill('#123456');
  await dialog(page).getByRole('button', { name: 'Reset accent', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'ocean');
  expect(await primary()).toBe('');
});

test('accent drags keep the picker still, save on release and preserve hue at black', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: width === 390 ? 'Account' : /Browser Student/, exact: width === 390 }).click();
    await dialog(page).getByRole('radio', { name: 'Ocean', exact: true }).click();
    const area = dialog(page).getByRole('group', { name: 'Saturation and brightness', exact: true });
    const hex = dialog(page).getByRole('textbox', { name: 'Custom accent hex color' });
    await area.scrollIntoViewIfNeeded();
    const box = (await area.boundingBox())!;
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      (window as unknown as { accentWrites: number }).accentWrites = 0;
      Storage.prototype.setItem = function(key, value) {
        if (key === 'quasar.accent') (window as unknown as { accentWrites: number }).accentWrites++;
        return original.call(this, key, value);
      };
    });
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.6, { steps: 20 });
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom');
    const during = (await area.boundingBox())!;
    expect(during.y).toBeCloseTo(box.y, 1);
    expect(await page.evaluate(() => (window as unknown as { accentWrites: number }).accentWrites)).toBe(0);
    const marker = await area.locator('span').evaluate(el => ({ left: el.style.left, top: el.style.top }));
    expect(parseFloat(marker.left)).toBeCloseTo(80, 0);
    expect(parseFloat(marker.top)).toBeCloseTo(60, 0);
    await page.mouse.up();
    expect(await page.evaluate(() => (window as unknown as { accentWrites: number }).accentWrites)).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem('quasar.accent'))).toBe(await hex.inputValue());
    await hex.fill('#000000');
    const hue = dialog(page).getByRole('slider', { name: 'Hue', exact: true });
    await hue.press('Home');
    await hue.press('ArrowRight');
    await hue.press('ArrowRight');
    await expect(hue).toHaveAttribute('aria-valuenow', '2');
    await expect(hex).toHaveValue('#000000');
    await area.focus();
    await area.press('Shift+ArrowUp');
    await expect(hex).not.toHaveValue('#000000');
    await expect(hue).toHaveAttribute('aria-valuenow', '2');
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog(page)).toBeHidden();
  }
});

test('sign-in page fits desktop and mobile screens', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`sign-in-${width}.png`), fullPage: true });
  }
});


test('rich tasks persist and completing a recurring checklist creates one fresh occurrence', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/tasks');
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  await dialog(page).getByLabel('Task', { exact: true }).fill('Weekly lab preparation');
  await dialog(page).getByLabel('Due date', { exact: true }).fill('2026-09-14');
  await dialog(page).getByLabel('Due time', { exact: true }).fill('15:00');
  await choose(dialog(page).getByLabel('Priority', { exact: true }), 'High');
  await dialog(page).getByRole('button', { name: 'Add checklist item', exact: true }).click();
  await dialog(page).getByLabel('Checklist item 1', { exact: true }).fill('Read the safety notes');
  await dialog(page).getByLabel('Complete checklist item 1', { exact: true }).check();
  await dialog(page).getByRole('button', { name: 'Add checklist item', exact: true }).click();
  await dialog(page).getByLabel('Checklist item 2', { exact: true }).fill('Pack the notebook');
  await choose(dialog(page).getByLabel('Repeat', { exact: true }), 'Weekly');
  await choose(dialog(page).getByLabel('Reminder', { exact: true }), '30 minutes before');
  await dialog(page).getByRole('button', { name: 'Add task', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await page.reload();
  const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Edit Weekly lab preparation', exact: true }) });
  await expect(row).toContainText('High priority');
  await expect(row).toContainText('1/2 checklist');
  await expect(row).toContainText('Repeats weekly');
  await choose(page.getByLabel('Priority', { exact: true }), 'Low');
  await expect(page.getByRole('button', { name: 'Edit Weekly lab preparation', exact: true })).toBeHidden();
  await choose(page.getByLabel('Priority', { exact: true }), 'High');
  // Completing replaces this checkbox with the fresh successor, which is intentionally unchecked.
  await page.getByLabel('Mark Weekly lab preparation complete', { exact: true }).click();
  await expect(page.getByRole('button', { name: /Completed · 1/ })).toBeVisible();
  // The server-generated successor must arrive through sync without a page reload.
  await expect(page.getByLabel('Mark Weekly lab preparation complete', { exact: true })).toBeVisible({ timeout: 30000 });
  await expect(saved(page)).toBeVisible();
  await expect(row).toContainText('0/2 checklist');
  await page.getByRole('button', { name: 'Edit Weekly lab preparation', exact: true }).click();
  await expect(dialog(page).getByLabel('Due date', { exact: true })).toHaveValue('2026-09-21');
  await expect(dialog(page).getByLabel('Reminder', { exact: true })).toHaveText('30 minutes before');
  await expect(dialog(page).getByLabel('Complete checklist item 1', { exact: true })).not.toBeChecked();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.getByLabel('Mark Weekly lab preparation complete', { exact: true })).toHaveCount(1);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const tasks = new Service(db).workspace(fixture.id).entities.filter(e => e.kind === 'task' && !e.deleted);
    expect(tasks).toHaveLength(2);
    expect(tasks.filter(e => e.data.completed)).toHaveLength(1);
    expect(tasks.find(e => !e.data.completed)?.data).toMatchObject({ dueDate: '2026-09-21', priority: 'high', subtasks: [{ completed: false }, { completed: false }], reminder: { minutesBefore: 30 } });
  } finally { db.close(); }
});

test('closing a dialog with unsaved changes asks inside the dialog before discarding', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/tasks');
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const title = dialog(page).getByLabel('Task', { exact: true });
  await title.fill('Draft that should survive');
  await title.press('Escape');
  const prompt = dialog(page).getByRole('alert').filter({ hasText: 'Discard your changes?' });
  await expect(prompt).toBeVisible();
  // Keeping the draft closes the prompt and returns focus to the field, not to the dialog container.
  await prompt.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(prompt).toBeHidden();
  await expect(title).toHaveValue('Draft that should survive');
  await expect(title).toBeFocused();
  // The header X asks too, and Discard closes the dialog without saving.
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
  await prompt.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Edit Draft that should survive', exact: true })).toHaveCount(0);
});

test('holiday deadlines appear before the next school day on desktop and mobile', async ({ page, context }, testInfo) => {
  const schedule = structuredClone(exampleSchedule);
  schedule.exceptions.push({ date: '2026-10-12', kind: 'closure', advanceCycle: false });
  const fixture = seed(undefined, true, schedule);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(db);
    for (const [title, dueDate] of [
      ['Tuesday homework', '2026-10-13'],
      ['Monday video', '2026-10-12'],
      ['Wednesday quiz', '2026-10-14'],
    ]) {
      service.sync(fixture.id, { mutationId: randomUUID(), id: randomUUID(), kind: 'task', base: null,
        data: { title, dueDate, dueTime: '23:59', classId: null, notes: '', completed: false } });
    }
  } finally { db.close(); }
  await authenticate(context, fixture.id);
  await page.clock.setFixedTime(new Date('2026-10-10T16:00:00Z'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/tasks');
  const before = page.getByRole('region', { name: /^Before school resumes/ });
  const school = page.getByRole('region', { name: /^Tuesday ·/ });
  const second = page.getByRole('region', { name: /^Wednesday ·/ });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(before).toContainText('Monday video');
    await expect(before.getByRole('heading', { name: 'Monday, Oct 12' })).toBeVisible();
    await expect(before).toContainText('11:59 PM');
    await expect(school).toContainText('Tuesday homework');
    await expect(school).toContainText('Next school day');
    await expect(second).toContainText('Wednesday quiz');
    await expect(page.locator('[id^="group-"]')).toHaveText([
      /Before school resumes · 1/, /Tuesday · 1Next school day/, /Wednesday · 1/,
    ]);
    expect((await before.boundingBox())!.y).toBeLessThan((await school.boundingBox())!.y);
    expect((await school.boundingBox())!.y).toBeLessThan((await second.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`holiday-deadlines-${width}.png`), fullPage: true });
  }
  await before.getByLabel('Mark Monday video complete', { exact: true }).click();
  await expect(before).toHaveCount(0);
  await expect(school).toContainText('Tuesday homework');
  await expect(second).toContainText('Wednesday quiz');
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await expect(before).toHaveCount(0);
  await expect(school).toContainText('Tuesday homework');
  await expect(second).toContainText('Wednesday quiz');
});

test('second school day separates its tasks without a pill on desktop and mobile', async ({ page, context }, testInfo) => {
  const schedule = structuredClone(exampleSchedule);
  schedule.exceptions.push({ date: '2026-11-11', kind: 'closure', advanceCycle: false });
  const fixture = seed(undefined, true, schedule);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(db);
    for (const [title, dueDate] of [
      ['Individual research planner', '2026-11-12'], ['Computer science test', '2026-11-12'],
      ['Finish lab notebook', '2026-11-13'], ['AMC 10B competition', '2026-11-13'], ['Chemistry test', '2026-11-16'],
    ]) service.sync(fixture.id, { mutationId: randomUUID(), id: randomUUID(), kind: 'task', base: null,
      data: { title, dueDate, dueTime: '23:59', classId: null, notes: '', completed: false } });
  } finally { db.close(); }
  await authenticate(context, fixture.id);
  await page.clock.setFixedTime(new Date('2026-11-10T17:00:00Z'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/tasks');
  const second = page.getByRole('region', { name: /^Friday ·/ });
  const week = page.getByRole('region', { name: /^Next 7 days/ });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(second).toContainText('Finish lab notebook');
    await expect(second).toContainText('AMC 10B competition');
    await expect(second).not.toContainText('Next school day');
    await expect(second.getByRole('heading', { level: 2 })).toHaveText('Friday · 2');
    await expect(week).toContainText('Chemistry test');
    await expect(week).not.toContainText('Finish lab notebook');
    await expect(page.locator('[id^="group-"]')).toHaveText([/Thursday · 2Next school day/, /Friday · 2/, /Next 7 days · 1/]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`second-school-day-${width}.png`), fullPage: true });
  }
  await second.getByLabel('Mark Finish lab notebook complete', { exact: true }).click();
  await expect(second.getByRole('heading', { level: 2 })).toHaveText('Friday · 1');
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await expect(second).not.toContainText('Finish lab notebook');
});

test('Next 7 days gives each due date its own date column', async ({ page, context }, testInfo) => {
  const fixture = seed();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(db);
    for (const [title, dueDate] of [['Unit 2 test', '2026-10-23'], ['Project 1', '2026-10-22'], ['Mongols debate', '2026-10-22']]) {
      service.sync(fixture.id, { mutationId: randomUUID(), id: randomUUID(), kind: 'task', base: null,
        data: { title, dueDate, dueTime: '23:59', classId: null, notes: '', completed: false } });
    }
  } finally { db.close(); }
  await authenticate(context, fixture.id);
  // Tuesday 2026-10-20: Thursday is the second school day, and Friday stays in Next 7 days.
  await page.clock.setFixedTime(new Date('2026-10-20T16:00:00Z'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/tasks');
  const week = page.getByRole('region', { name: /^Next 7 days/ });
  const second = page.getByRole('region', { name: /^Thursday ·/ });
  const thursday = second.getByRole('region', { name: /^Thursday, Oct 22/ });
  const friday = week.getByRole('region', { name: /^Friday, Oct 23/ });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(thursday.getByRole('heading')).toHaveAccessibleName('Thursday, Oct 22');
    await expect(thursday).toContainText('Project 1');
    await expect(thursday).toContainText('Mongols debate');
    await expect(thursday).not.toContainText('Unit 2 test');
    await expect(friday).toContainText('Unit 2 test');
    // The day heading says when, so the rows keep only the time.
    await expect(friday).toContainText('11:59 PM');
    await expect(friday).not.toContainText('Fri, Oct 23');
    expect((await thursday.boundingBox())!.y).toBeLessThan((await friday.boundingBox())!.y);
    if (width === 1440) {
      // The date block and the first checkbox both center on the day's first task.
      const middle = (box: { y: number; height: number } | null) => box!.y + box!.height / 2;
      for (const day of [thursday, friday]) {
        const first = middle(await day.getByRole('listitem').first().boundingBox());
        expect(Math.abs(middle(await day.getByRole('heading').boundingBox()) - first)).toBeLessThan(2);
        expect(Math.abs(middle(await day.getByRole('checkbox').first().boundingBox()) - first)).toBeLessThan(2);
      }
      // ...without running into the group's title above it.
      const title = (await second.getByRole('heading', { level: 2 }).boundingBox())!;
      expect((await thursday.getByRole('heading').boundingBox())!.y).toBeGreaterThan(title.y + title.height + 4);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`week-days-${width}.png`), fullPage: true });
  }
});

test('imported homework stays visible and grayed in the calendar after completion and refresh', async ({ page, context }) => {
  const fixture = seed();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  let now = new Date('2026-09-11T12:00:00Z');
  const calendars = new CalendarService(db, {
    secret: process.env.E2E_AUTH_SECRET!, now: () => now,
    fetcher: async () => ({ status: 200, text: [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Quasar//Browser fixture//EN',
      'BEGIN:VEVENT', 'UID:browser-homework', 'DTSTAMP:20260911T120000Z',
      'DTSTART;VALUE=DATE:20260914', 'DTEND;VALUE=DATE:20260915',
      'SUMMARY:Imported biology worksheet', 'END:VEVENT', 'END:VCALENDAR', '',
    ].join('\r\n') }),
  });
  try {
    const feed = await calendars.subscribe(fixture.id, { name: 'Biology calendar', url: 'https://calendar.example.com/private-test-feed.ics', timeZone: 'America/New_York' });
    expect(feed.lastError).toBeNull();
    await authenticate(context, fixture.id);
    await page.goto('/schedule');
    await page.getByLabel('Go to date').fill('2026-09-14');
    const entry = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Imported biology worksheet', exact: true }) });
    await expect(entry).toContainText('Biology calendar');
    await expect(entry).toContainText('All day');
    await page.getByLabel('Complete: Imported biology worksheet', { exact: true }).click();
    await expect(entry).toContainText('Completed');
    await expect(entry.getByRole('button', { name: 'Imported biology worksheet', exact: true })).toHaveCSS('text-decoration-line', 'line-through');
    await expect(entry).toHaveCSS('opacity', '0.6');
    await expect(saved(page)).toBeVisible();
    now = new Date('2026-09-11T13:00:00Z');
    await calendars.refresh(fixture.id, feed.id);
    await page.reload();
    await page.getByLabel('Go to date').fill('2026-09-14');
    await expect(page.getByLabel('Mark incomplete: Imported biology worksheet', { exact: true })).toBeChecked();
    await expect(entry).toHaveCSS('opacity', '0.6');
    await page.getByRole('link', { name: 'Tasks', exact: true }).click();
    await page.getByRole('button', { name: /Completed · 1/ }).click();
    await expect(page.getByLabel('Mark Imported biology worksheet incomplete', { exact: true })).toBeChecked();
    expect(new Service(db).workspace(fixture.id).entities.filter(e => e.kind === 'task' && !e.deleted)).toHaveLength(1);
  } finally { db.close(); }
});

test('edits one high-school grade and copies its schedule to other grades', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  const grades = dialog(page).getByRole('radiogroup', { name: 'Grade to edit', exact: true });
  await expect(grades.getByRole('radio', { name: 'Grade 9', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(grades.getByRole('radio')).toHaveText(['Grade 9', 'Grade 10', 'Grade 11', 'Grade 12']);
  await expect(dialog(page).getByRole('group', { name: 'Copy to', exact: true }).getByRole('button', { name: 'Grade 9', exact: true })).toHaveCount(0);
  await dialog(page).getByRole('group', { name: 'Copy to', exact: true }).getByRole('button', { name: 'Grade 10', exact: true }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await dialog(page).getByLabel('Day 1 name', { exact: true }).fill('Junior day');
  await grades.getByRole('radio', { name: 'Grade 11', exact: true }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await expect(dialog(page).getByLabel('Day 1 name', { exact: true })).toHaveValue(fixture.school.schedule.cycleDays[0].label);
  await grades.getByRole('radio', { name: 'Grade 9 (edited)', exact: true }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await expect(dialog(page).getByLabel('Day 1 name', { exact: true })).toHaveValue('Junior day');
  await dialog(page).getByRole('group', { name: 'Copy to', exact: true }).getByRole('button', { name: 'Grade 10', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Publish revision' }).click();
  await expect(dialog(page)).toHaveCount(0);
  // The grade is in Your setup; the shared schedule is with the rotation.
  await page.goto('/school?section=setup');
  await page.getByRole('radiogroup', { name: 'Your grade', exact: true }).getByRole('radio', { name: 'Grade 9', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: 'Your grade', exact: true }).getByRole('radio', { name: 'Grade 9', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await expect(dialog(page).getByLabel('Day 1 name', { exact: true })).toHaveValue('Junior day');
  await grades.getByRole('radio', { name: 'Grade 10', exact: true }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await expect(dialog(page).getByLabel('Day 1 name', { exact: true })).toHaveValue('Junior day');
  await grades.getByRole('radio', { name: 'Grade 12', exact: true }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await expect(dialog(page).getByLabel('Day 1 name', { exact: true })).toHaveValue(fixture.school.schedule.cycleDays[0].label);
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.goto('/school?section=setup');
  await page.getByRole('radiogroup', { name: 'Your grade', exact: true }).getByRole('radio', { name: 'Grade 11', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await expect(dialog(page).getByLabel('Day 1 name', { exact: true })).toHaveValue(fixture.school.schedule.cycleDays[0].label);
  await dialog(page).getByRole('group', { name: 'Copy from', exact: true }).getByRole('button', { name: 'Grade 9', exact: true }).click();
  await expect(dialog(page).getByLabel('Day 1 name', { exact: true })).toHaveValue('Junior day');
  await dialog(page).getByRole('button', { name: 'Publish revision' }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test('schedule times infer AM and PM while typing and allow manual overrides', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await dialog(page).getByRole('button', { name: `Edit times for ${fixture.school.schedule.cycleDays[0].label}`, exact: true }).click();
  const end = dialog(page).getByLabel('Slot 4 end', { exact: true });
  const meridiem = dialog(page).getByRole('button', { name: 'Slot 4 end AM/PM', exact: true });
  await end.fill('12:15');
  await expect(meridiem).toHaveText('PM');
  await end.fill('11:55');
  await expect(meridiem).toHaveText('AM');
  await end.fill('11:55 PM');
  await end.fill('');
  await end.pressSequentially('12:15');
  await expect(meridiem).toHaveText('AM');
  await end.fill('');
  await end.pressSequentially('11:55');
  await expect(meridiem).toHaveText('PM');
  await end.fill('9:15');
  await expect(meridiem).toHaveText('AM');
  await end.fill('1:30');
  await expect(meridiem).toHaveText('PM');
  await meridiem.click();
  await expect(meridiem).toHaveText('AM');
  await end.fill('1:45');
  await expect(meridiem).toHaveText('AM');
  await end.fill('1:45 PM');
  await expect(meridiem).toHaveText('PM');
  await end.fill('1:');
  await expect(dialog(page).getByRole('button', { name: 'Publish revision' })).toBeDisabled();
  await end.fill('1:30');
  await dialog(page).getByRole('button', { name: 'Publish revision' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await dialog(page).getByRole('button', { name: `Edit times for ${fixture.school.schedule.cycleDays[0].label}`, exact: true }).click();
  await expect(end).toHaveValue('1:30');
  await expect(meridiem).toHaveText('PM');
});

test('exception stays open while its date is typed and rejects a duplicate date', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Exceptions ·/ }).click();
  await dialog(page).getByRole('button', { name: 'Add exception' }).click();
  const date = dialog(page).getByLabel('Date', { exact: true });
  await expect(date).toBeVisible();
  // Keyboard entry passes through intermediate dates; the row must stay open and focused throughout.
  await date.focus();
  await date.pressSequentially('03152031');
  await expect(date).toBeFocused();
  await expect(date).toHaveValue('2031-03-15');
  await dialog(page).getByRole('radio', { name: 'Restart rotation' }).click();
  await expect(date).toHaveValue('2031-03-15');
  await expect(dialog(page).getByRole('button', { name: 'Remove exception on 2031-03-15' })).toBeVisible();
  await expect(dialog(page).getByLabel('Rotation day on this date')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Add exception' }).click();
  await expect(date).toHaveCount(1);
  await date.fill('2031-03-15');
  await expect(dialog(page).getByRole('alert').filter({ hasText: 'Another exception already uses this date.' })).toBeVisible();
  await date.blur();
  await expect(dialog(page).getByRole('button', { name: 'Remove exception on 2031-03-15' })).toHaveCount(1);
  await expect(date).not.toHaveValue('2031-03-15');
});

test('time canvas fits desktop, groups weeks, and drags and resizes freely timed blocks', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('group', { name: 'School days', exact: true }).getByRole('button', { name: 'Sat', exact: true }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await dialog(page).getByRole('button', { name: 'Add rotation day' }).click();
  await dialog(page).getByRole('button', { name: 'Add rotation day' }).click();
  await expect(dialog(page).getByRole('region', { name: /Rotation week/ })).toHaveCount(2);
  expect(await dialog(page).locator('.time-canvas-scroll').first().evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const day = dialog(page).getByRole('group', { name: 'Day 1 time canvas', exact: true });
  // Escape during a drag ends the drag, not the dialog around it.
  const lift = await pointIn(dialog(page).getByRole('button', { name: 'Place D', exact: true }));
  await page.mouse.move(lift.x, lift.y);
  await page.mouse.down();
  await page.mouse.move(lift.x + 60, lift.y + 30, { steps: 3 });
  await expect(page.locator('.time-drag-ghost')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.time-drag-ghost')).toHaveCount(0);
  await page.mouse.up();
  await expect(dialog(page)).toHaveCount(1);
  await dialog(page).getByRole('button', { name: 'Place D', exact: true }).dragTo(day.getByRole('button', { name: 'Place in Day 1 at 2:00 PM', exact: true }), { targetPosition: { x: 40, y: 1 } });
  await expect(day.getByRole('button', { name: 'Day 1, 2:00–2:45 PM: D', exact: true })).toBeVisible();
  const edge = day.getByRole('button', { name: 'Resize Day 1 D end', exact: true });
  await edge.scrollIntoViewIfNeeded();
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 19.5, { steps: 5 });
  await page.mouse.up();
  await expect(day.getByRole('button', { name: 'Day 1, 2:00–3:00 PM: D', exact: true })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Publish revision' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  await expect(day.getByRole('button', { name: 'Day 1, 2:00–3:00 PM: D', exact: true })).toHaveCount(1);
});

test('custom class color persists and appears on the class card', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/classes');
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Biology');
  await dialog(page).getByLabel('Class color', { exact: true }).fill('#ff0088');
  await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await page.reload();
  const card = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Edit Biology' }) });
  await expect(card).toHaveCSS('border-top-color', 'rgb(255, 0, 136)');
  await page.getByRole('button', { name: 'Edit Biology' }).click();
  await expect(dialog(page).getByLabel('Class color', { exact: true })).toHaveValue('#ff0088');
  await dialog(page).getByRole('button', { name: 'Use automatic color' }).click();
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await expect(card).not.toHaveCSS('border-top-color', 'rgb(255, 0, 136)');
});

test.describe('class color bar', () => {
  test.use({ hasTouch: true });

  test('hover, keyboard and touch expose persistent color controls', async ({ page, context }, testInfo) => {
    const fixture = seed(); await authenticate(context, fixture.id);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/classes');
    await page.getByRole('button', { name: 'Add class', exact: true }).click();
    await dialog(page).getByLabel('Class name').fill('Spanish 2H');
    await dialog(page).getByLabel('Room (optional)').fill('214');
    await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
    const bar = page.getByRole('button', { name: 'Change color for Spanish 2H' });
    const picker = page.getByRole('dialog', { name: 'Color for Spanish 2H' });
    const card = page.getByRole('listitem').filter({ has: bar });
    const surface = card.locator('[data-slot="class-color-expansion"]');
    // The colored top strip is the mouse hover shortcut; the palette button is the visible trigger.
    const strip = card.locator('[data-slot="class-color-strip"]');
    await expect(surface).toHaveCSS('visibility', 'hidden');
    await card.screenshot({ path: testInfo.outputPath('color-edge-idle.png') });
    const before = (await card.boundingBox())!;
    // Slow the actual CSS transition so the intermediate state is observable.
    await page.addStyleTag({ content: '[data-slot="class-color-expansion"] { transition-duration: 1s; }' });
    await strip.hover();
    await expect(picker).toBeVisible();
    const controls = card.locator('[data-slot="class-color-controls"]');
    await expect(controls).toHaveCSS('visibility', 'hidden');
    await expect(picker.getByRole('group', { name: 'Saturation and brightness' })).toBeVisible();
    expect(await picker.evaluate((element) => element.getAnimations().filter((animation) => animation.playState === 'running').length)).toBe(0);
    await expect(picker.getByRole('slider', { name: 'Hue' })).toBeVisible();
    await expect(card).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await expect(page.locator('input[type=color]')).toHaveCount(0);
    await expect.poll(async () => (await picker.boundingBox())!.y).toBeLessThan(before.y);
    expect(await card.boundingBox()).toEqual(before);
    expect((await picker.boundingBox())!.width).toBe(before.width);
    await picker.hover();
    await page.screenshot({ path: testInfo.outputPath('class-color-picker.png') });
    const spectrum = picker.getByRole('group', { name: 'Saturation and brightness' });
    const hex = picker.getByLabel('Custom color for Spanish 2H');
    // A focused input must not keep a mouse-hover panel pinned open.
    await hex.focus();
    await page.mouse.move(1250, 650);
    await expect(bar).toHaveAttribute('aria-expanded', 'false');
    await expect(controls).toHaveCSS('visibility', 'hidden');
    await expect(surface).toHaveCSS('visibility', 'hidden');
    await card.screenshot({ path: testInfo.outputPath('color-edge-collapsed.png') });
    await strip.hover();
    await expect(controls).toHaveCSS('visibility', 'visible');
    await spectrum.click({ position: { x: 70, y: 35 } });
    const selected = await hex.inputValue();
    await spectrum.press('ArrowLeft');
    await expect(hex).not.toHaveValue(selected);
    const beforeHue = await hex.inputValue();
    await picker.getByRole('slider', { name: 'Hue' }).press('Shift+ArrowRight');
    await expect(hex).not.toHaveValue(beforeHue);
    await picker.getByRole('button', { name: 'Use Pink' }).click();
    await picker.getByRole('button', { name: 'Save color' }).click();
    await expect(picker).toBeHidden();
    await expect(card).toHaveCSS('border-top-color', 'rgb(190, 24, 93)');
    await expect(saved(page)).toBeVisible();
    await page.reload();
    await expect(card).toHaveCSS('border-top-color', 'rgb(190, 24, 93)');
    await bar.focus();
    await page.keyboard.press('Enter');
    await expect(picker).toBeVisible();
    await picker.getByLabel('Custom color for Spanish 2H').fill('#123456');
    await picker.getByRole('button', { name: 'Save color' }).click();
    await expect(card).toHaveCSS('border-top-color', 'rgb(18, 52, 86)');
    await expect(saved(page)).toBeVisible();
    await page.getByRole('button', { name: 'Edit Spanish 2H' }).click();
    await expect(dialog(page).getByLabel('Class color', { exact: true })).toHaveValue('#123456');
    await expect(dialog(page).getByLabel('Room (optional)')).toHaveValue('214');
    await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await bar.tap();
    await expect(picker).toBeVisible();
    await expect(picker).toBeInViewport({ ratio: 1 });
    await picker.getByRole('button', { name: 'Use automatic color' }).tap();
    await expect(card).not.toHaveCSS('border-top-color', 'rgb(18, 52, 86)');
    await expect(saved(page)).toBeVisible();
    await page.reload();
    await expect(card).not.toHaveCSS('border-top-color', 'rgb(18, 52, 86)');
  });
});

test('Classes page drops and resizes actual classes with persistence and touch alternative', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/classes');
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Spanish 2H');
  await dialog(page).getByLabel('Class color', { exact: true }).fill('#cc3366');
  await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  const palette = page.getByRole('button', { name: 'Place Spanish 2H', exact: true });
  const day = page.getByRole('group', { name: 'Day 1 time canvas', exact: true });
  await palette.dragTo(day, { targetPosition: { x: 35, y: 40 } });
  const block = day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: Spanish 2H', exact: true });
  await expect(block).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await day.getByRole('button', { name: 'Resize Day 1 A end', exact: true }).press('ArrowUp');
  await savePersonalTimes(page);
  await expect(day.getByRole('button', { name: 'Day 1, 8:00–8:55 AM: Spanish 2H', exact: true })).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await expect(day.getByRole('button', { name: 'Day 1, 8:00–8:55 AM: Spanish 2H', exact: true })).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await palette.click();
  await page.getByRole('button', { name: 'Place in Day 1 at 1:00 PM', exact: true }).click();
  await savePersonalTimes(page);
  await expect(day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: Spanish 2H', exact: true })).toHaveCount(1);
  await expect(saved(page)).toBeVisible();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const personal = personalScheduleSchema.parse(new Service(db).workspace(fixture.id).entities.find(entry => entry.kind === 'personal')!.data);
    expect(personal.customSchedule).toBeNull();
    expect(personal.assignments).toMatchObject({ A: 'Spanish-2H' });
    expect(personal.cycleDayOverrides).toHaveLength(1);
    expect(personal.cycleDayOverrides[0].slots).toBeUndefined();
    expect(personal.cycleDayOverrides[0].slotChanges?.first).toMatchObject({ end: '08:55' });
    expect(cycleDaySlots(fixture.school.schedule.cycleDays[0], personal)).toMatchObject([
      { start: '08:00', end: '08:55' }, {}, {}, {}, { start: '13:00', end: '13:45' },
    ]);
    expect(new Service(db).school(fixture.school.id).schedule.cycleDays[0].slots[0].end).toBe('09:00');
  } finally { db.close(); }
  await day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: Spanish 2H', exact: true }).click();
  await day.getByRole('button', { name: 'Day 1, 9:10–10:10 AM: B', exact: true }).click();
  await expect(day.getByRole('button', { name: 'Day 1, 9:10–10:10 AM: Spanish 2H', exact: true })).toHaveCount(1);
  await expect(day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: Spanish 2H', exact: true })).toHaveCount(0);
  await expect(saved(page)).toBeVisible();
  // The class moved into period B; both of its old A blocks are still there, empty.
  await expect(day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: A', exact: true })).toHaveCount(1);
  await expect(day.getByRole('button', { name: 'Day 1, 8:00–8:55 AM: A', exact: true })).toHaveCount(1);
});

test('class and time block removals confirm, and reverting restores school times', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/classes');
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Biology');
  await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
  const day = page.getByRole('group', { name: 'Day 1 time canvas', exact: true });
  const schoolBlock = day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: A', exact: true });
  await page.getByRole('button', { name: 'Place Biology', exact: true }).click();
  await schoolBlock.click();
  await expect(day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: Biology', exact: true })).toBeVisible();
  await day.getByRole('button', { name: 'Remove class from Day 1 8:00–9:00 AM' }).click();
  const assignmentPrompt = page.getByRole('dialog', { name: 'Remove Biology from this block?' });
  await expect(assignmentPrompt).toBeVisible();
  await assignmentPrompt.getByRole('button', { name: 'Cancel' }).click();
  await expect(day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: Biology', exact: true })).toBeVisible();
  await day.getByRole('button', { name: 'Remove class from Day 1 8:00–9:00 AM' }).click();
  await assignmentPrompt.getByRole('button', { name: 'Remove class' }).click();
  await expect(schoolBlock).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Biology' })).toBeVisible();
  await page.getByRole('button', { name: 'Place Biology', exact: true }).click();
  await schoolBlock.click();
  await expect(day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: Biology', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit Biology' }).click();
  await page.getByRole('dialog', { name: 'Edit class' }).getByRole('button', { name: 'Remove', exact: true }).click();
  const classPrompt = page.getByRole('dialog', { name: 'Remove Biology?' });
  await expect(classPrompt).toBeVisible();
  await classPrompt.getByRole('button', { name: 'Keep class' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit class' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Edit class' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await classPrompt.getByRole('button', { name: 'Remove class' }).click();
  await expect(page.getByRole('button', { name: 'Edit Biology' })).toHaveCount(0);
  await expect(schoolBlock).toBeVisible();
  await day.getByRole('button', { name: 'Remove time block from Day 1 8:00–9:00 AM' }).click();
  const blockPrompt = page.getByRole('dialog', { name: 'Remove A?' });
  await expect(blockPrompt).toBeVisible();
  await blockPrompt.getByRole('button', { name: 'Cancel' }).click();
  await expect(schoolBlock).toBeVisible();
  await day.getByRole('button', { name: 'Remove time block from Day 1 8:00–9:00 AM' }).click();
  await blockPrompt.getByRole('button', { name: 'Remove time block' }).click();
  await savePersonalTimes(page);
  await expect(schoolBlock).toHaveCount(0);
  await page.getByRole('button', { name: 'Advanced schedule settings', exact: true }).click();
  await page.getByRole('button', { name: 'Revert to school timetable' }).click();
  await page.getByRole('dialog', { name: 'Revert to the school timetable?' }).getByRole('button', { name: 'Revert timetable' }).click();
  await expect(schoolBlock).toBeVisible();
});

test('removing a class from a private time block keeps the block until it is removed separately', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/classes');
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Wellness');
  await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
  await page.getByRole('button', { name: 'Advanced schedule settings', exact: true }).click();
  await page.getByRole('button', { name: 'Build a private schedule', exact: true }).click();
  await page.getByRole('dialog', { name: 'Build a private schedule?', exact: true }).getByRole('button', { name: 'Continue to private schedule', exact: true }).click();
  await page.getByRole('dialog', { name: 'Build a private schedule', exact: true }).getByRole('button', { name: 'Save private schedule', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Place Wellness', exact: true }).click();
  await page.getByRole('button', { name: 'Place in Day 1 at 1:00 PM', exact: true }).click();
  const day = page.getByRole('group', { name: 'Day 1 time canvas', exact: true });
  await expect(day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: Wellness', exact: true })).toBeVisible();
  await day.getByRole('button', { name: 'Remove class from Day 1 1:00–1:45 PM' }).click();
  await page.getByRole('dialog', { name: 'Remove Wellness from this block?' }).getByRole('button', { name: 'Remove class' }).click();
  await expect(day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: Unassigned block', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Wellness' })).toBeVisible();
  await page.reload();
  await expect(day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: Unassigned block', exact: true })).toBeVisible();
  await day.getByRole('button', { name: 'Remove time block from Day 1 1:00–1:45 PM' }).click();
  await page.getByRole('dialog', { name: 'Remove Unassigned block?' }).getByRole('button', { name: 'Remove time block' }).click();
  await expect(day.getByRole('button', { name: 'Day 1, 1:00–1:45 PM: Unassigned block', exact: true })).toHaveCount(0);
});

test('a class moves between blocks, swaps with another class, and no time block disappears', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/classes');
  for (const name of ['Biology', 'Chemistry']) {
    await page.getByRole('button', { name: 'Add class', exact: true }).click();
    await dialog(page).getByLabel('Class name').fill(name);
    await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
  }
  const day = page.getByRole('group', { name: 'Day 1 time canvas', exact: true });
  const block = (name: string, scope = day, label = 'Day 1') => scope.getByRole('button', { name: `${label}, ${name}`, exact: true });
  const status = page.locator('.timetable-status').getByRole('status');
  const assignments = () => { const db = openDatabase(process.env.E2E_DATABASE_PATH!); try { const personal = new Service(db).workspace(fixture.id).entities.find(entry => entry.kind === 'personal')!.data; return { assignments: personal.assignments, overrides: personal.cycleDayOverrides, custom: personal.customSchedule }; } finally { db.close(); } };
  await page.locator('.timetable-workspace').scrollIntoViewIfNeeded();

  // From the palette into an empty block: the drop preview is on the block, and the class fills it.
  const palette = await pointIn(page.getByRole('button', { name: 'Place Biology', exact: true }));
  const first = await pointIn(block('8:00–9:00 AM: A'));
  await page.mouse.move(palette.x, palette.y);
  await page.mouse.down();
  await page.mouse.move(first.x, first.y, { steps: 6 });
  await expect(page.locator('.time-drag-ghost')).toContainText('Biology');
  await expect(day.locator('.time-drop-preview')).toHaveText('8:00–9:00 AM');
  await page.mouse.up();
  await expect(block('8:00–9:00 AM: Biology')).toBeVisible();
  await expect(page.locator('.time-drag-ghost')).toHaveCount(0);
  await expect(status).toHaveText('Placed Biology in A.');
  // The drag did not also select the class: nothing is pinned, and the next tap on a block selects that block.
  await expect(page.getByRole('button', { name: 'Cancel selection' })).toHaveCount(0);

  // From one block to an empty one: the class moves, on every day those periods meet, and both time blocks stay.
  await mouseDrag(page, await pointIn(block('8:00–9:00 AM: Biology')), await pointIn(block('9:10–10:10 AM: B')));
  await expect(block('9:10–10:10 AM: Biology')).toBeVisible();
  await expect(block('8:00–9:00 AM: A')).toBeVisible();
  await expect(status).toHaveText('Moved Biology to B. Its 7 old blocks stay empty.');
  const dayTwo = page.getByRole('group', { name: 'Day 2 time canvas', exact: true });
  await expect(block('8:00–9:00 AM: Biology', dayTwo, 'Day 2')).toBeVisible();
  await expect.poll(assignments).toEqual({ assignments: { B: 'Biology' }, overrides: [], custom: null });

  // Onto a block that has a class: from the palette it replaces, from another block the two trade places.
  await mouseDrag(page, await pointIn(page.getByRole('button', { name: 'Place Chemistry', exact: true })), await pointIn(block('8:00–9:00 AM: A')));
  await expect(block('8:00–9:00 AM: Chemistry')).toBeVisible();
  await mouseDrag(page, await pointIn(block('8:00–9:00 AM: Chemistry')), await pointIn(block('9:10–10:10 AM: Biology')));
  await expect(block('8:00–9:00 AM: Biology')).toBeVisible();
  await expect(block('9:10–10:10 AM: Chemistry')).toBeVisible();
  await expect(status).toHaveText('Swapped Chemistry and Biology.');
  await expect.poll(assignments).toEqual({ assignments: { A: 'Biology', B: 'Chemistry' }, overrides: [], custom: null });
  await page.locator('.timetable-status').getByRole('button', { name: 'Undo' }).click();
  await expect(block('8:00–9:00 AM: Chemistry')).toBeVisible();
  await expect(block('9:10–10:10 AM: Biology')).toBeVisible();

  // A near miss still fills the block: dropped in the gap above C, the class goes into C instead of making a new block over it.
  const third = (await block('10:50–11:50 AM: C').boundingBox())!;
  await mouseDrag(page, await pointIn(page.getByRole('button', { name: 'Place Chemistry', exact: true })), { x: third.x + 30, y: third.y - 3 });
  await expect(block('10:50–11:50 AM: Chemistry')).toBeVisible();

  // A time that overlaps another block is refused, and says so; nothing is removed to make room.
  let from = await pointIn(block('10:50–11:50 AM: Chemistry'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y - 50, { steps: 4 });
  await expect(day.locator('.time-drop-preview')).toHaveAttribute('data-invalid', '');
  await page.mouse.up();
  await expect(status).toHaveText('That block overlaps another class or has invalid times. Choose a free time.');
  await expect(page.locator('.timetable-status').getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(block('10:50–11:50 AM: Chemistry')).toBeVisible();
  await expect(block('10:15–10:45 AM: Lunch')).toBeVisible();
  // Picked up and put back where it was: nothing is saved and the message stays. (The message row changed height, so aim again.)
  from = await pointIn(block('10:50–11:50 AM: Chemistry'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y, { steps: 3 });
  await page.mouse.up();
  await expect(status).toHaveText('That block overlaps another class or has invalid times. Choose a free time.');

  // Escape abandons a drag.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(first.x, first.y, { steps: 4 });
  await expect(page.locator('.time-drag-ghost')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.time-drag-ghost')).toHaveCount(0);
  await page.mouse.move(from.x, from.y);
  await page.mouse.up();
  await expect(block('10:50–11:50 AM: Chemistry')).toBeVisible();
  // Letting go after Escape is not a click on the block the drag started on.
  await expect(page.getByRole('button', { name: 'Cancel selection' })).toHaveCount(0);
  await expect.poll(assignments).toEqual({ assignments: { A: 'Chemistry', B: 'Biology', C: 'Chemistry' }, overrides: [], custom: null });
});

test('a period that is not a class fills an empty block by drag and by tap, keeping the block time', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/classes');
  const day = page.getByRole('group', { name: 'Day 1 time canvas', exact: true });
  const block = (name: string) => day.getByRole('button', { name: `Day 1, ${name}`, exact: true });
  const status = page.locator('.timetable-status').getByRole('status');
  const prompt = page.locator('.timetable-pin').getByRole('status');
  const personal = () => { const db = openDatabase(process.env.E2E_DATABASE_PATH!); try { const data = new Service(db).workspace(fixture.id).entities.find(entry => entry.kind === 'personal')!.data; return { overrides: data.cycleDayOverrides, custom: data.customSchedule }; } finally { db.close(); } };
  const [first, second, , third] = exampleSchedule.cycleDays[0].slots;
  await page.locator('.timetable-workspace').scrollIntoViewIfNeeded();

  // From the palette onto an empty block: Lunch takes the block's time instead of being refused for overlapping it.
  const palette = await pointIn(page.getByRole('button', { name: 'Place Lunch', exact: true }));
  const target = await pointIn(block('9:10–10:10 AM: B'));
  await page.mouse.move(palette.x, palette.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await expect(day.locator('.time-drop-preview')).toHaveText('9:10–10:10 AM');
  await page.mouse.up();
  await savePersonalTimes(page);
  await expect(block('9:10–10:10 AM: Lunch')).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await expect.poll(personal).toEqual({ overrides: [{ cycleDayId: 'day-1', slotChanges: { second: { periodId: 'lunch', base: second } } }], custom: null });

  // By tap, in the class order: the period, then the empty block, which says it can take it.
  await page.getByRole('button', { name: 'Place Lunch', exact: true }).click();
  await expect(prompt).toHaveText('Lunch selected. Tap an empty block to put it there, or tap an empty time.');
  await expect(block('10:50–11:50 AM: C')).toContainText('Tap to place here');
  await block('10:50–11:50 AM: C').click();
  await savePersonalTimes(page);
  await expect(block('10:50–11:50 AM: Lunch')).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await expect.poll(personal).toMatchObject({ overrides: [{ cycleDayId: 'day-1', slotChanges: { third: { periodId: 'lunch' } } }] });
  await expect(page.getByRole('button', { name: 'Cancel selection' })).toHaveCount(0);

  // A period's own block dragged onto an empty block moves into it, and its old block goes.
  await mouseDrag(page, await pointIn(block('10:15–10:45 AM: Lunch')), await pointIn(block('8:00–9:00 AM: A')));
  await savePersonalTimes(page);
  await expect(block('8:00–9:00 AM: Lunch')).toBeVisible();
  await expect(block('10:15–10:45 AM: Lunch')).toHaveCount(0);
  await expect(saved(page)).toBeVisible();
  await expect.poll(personal).toEqual({ overrides: [{ cycleDayId: 'day-1', slotChanges: {
    first: { periodId: 'lunch', base: first }, second: { periodId: 'lunch', base: second },
    'lunch-slot': null, third: { periodId: 'lunch', base: third },
  } }], custom: null });
  // Other days keep the school's timetable: only this day was overridden.
  const day2 = page.getByRole('group', { name: 'Day 2 time canvas', exact: true });
  const block2 = (name: string) => day2.getByRole('button', { name: `Day 2, ${name}`, exact: true });
  await expect(block2('9:10–10:10 AM: C')).toBeVisible();

  // Block first: an empty block, then the period.
  await block2('8:00–9:00 AM: B').click();
  await expect(prompt).toHaveText('Empty block selected. Tap a class or period to put it here, or tap an empty time to move the block.');
  await page.getByRole('button', { name: 'Place Lunch', exact: true }).click();
  await savePersonalTimes(page);
  await expect(block2('8:00–9:00 AM: Lunch')).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await expect.poll(personal).toMatchObject({ overrides: [{}, { cycleDayId: 'day-2', slotChanges: { first: { periodId: 'lunch' } } }] });
  // A period's own block, by tap: it moves into the empty block it is tapped onto.
  await block2('8:00–9:00 AM: Lunch').click();
  await expect(prompt).toHaveText('Lunch selected. Tap an empty block to move it there, or tap an empty time.');
  await block2('9:10–10:10 AM: C').click();
  await savePersonalTimes(page);
  await expect(block2('9:10–10:10 AM: Lunch')).toBeVisible();
  await expect(block2('8:00–9:00 AM: Lunch')).toHaveCount(0);
  await expect(saved(page)).toBeVisible();
  await expect.poll(personal).toMatchObject({ overrides: [{}, { cycleDayId: 'day-2', slotChanges: { first: null, second: { periodId: 'lunch' } } }] });

  // A block that holds a class is not taken over: the drop is refused where it would have landed.
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Biology');
  await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  const biologyPalette = page.getByRole('button', { name: 'Place Biology', exact: true });
  const emptyBiologyBlock = block2('10:50–11:50 AM: D');
  await emptyBiologyBlock.scrollIntoViewIfNeeded();
  await expect(biologyPalette).toBeInViewport();
  await mouseDrag(page, await pointIn(biologyPalette), await pointIn(emptyBiologyBlock));
  await expect(block2('10:50–11:50 AM: Biology')).toBeVisible();
  await block2('10:50–11:50 AM: Biology').scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Place Lunch', exact: true })).toBeInViewport();
  const lunchChip = await pointIn(page.getByRole('button', { name: 'Place Lunch', exact: true }));
  const biology = await pointIn(block2('10:50–11:50 AM: Biology'));
  await page.mouse.move(lunchChip.x, lunchChip.y);
  await page.mouse.down();
  await page.mouse.move(lunchChip.x + 4, lunchChip.y + 4, { steps: 2 });
  await page.mouse.move(biology.x, biology.y, { steps: 8 });
  await expect(day2.locator('.time-drop-preview[data-invalid]')).toContainText('Not here');
  await page.mouse.up();
  await expect(status).toHaveText('That block overlaps another class or has invalid times. Choose a free time.');
  await expect(block2('10:50–11:50 AM: Biology')).toBeVisible();
});

test('tapping works in either order, and the selection bar stays in view with a way out', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 820, height: 700 });
  await page.goto('/classes');
  for (const name of ['Biology', 'Chemistry']) {
    await page.getByRole('button', { name: 'Add class', exact: true }).click();
    await dialog(page).getByLabel('Class name').fill(name);
    await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
  }
  const day = page.getByRole('group', { name: 'Day 6 time canvas', exact: true });
  const status = page.locator('.timetable-status').getByRole('status');
  const prompt = page.locator('.timetable-pin').getByRole('status');
  const cancel = page.getByRole('button', { name: 'Cancel selection' });
  // Class first: the bar follows down to the second week, where the block is.
  await page.getByRole('button', { name: 'Place Biology', exact: true }).click();
  await expect(prompt).toHaveText('Biology selected. Tap a block to put it there, or tap an empty time.');
  const empty = day.getByRole('button', { name: 'Day 6, 8:00–9:00 AM: B', exact: true });
  await expect(empty).toContainText('Tap to place here');
  await empty.scrollIntoViewIfNeeded();
  await expect(prompt).toBeInViewport();
  const appBar = (await page.locator('.app-topbar').boundingBox())!;
  expect((await cancel.boundingBox())!.y).toBeGreaterThanOrEqual(appBar.y + appBar.height);
  await empty.click();
  await expect(day.getByRole('button', { name: 'Day 6, 8:00–9:00 AM: Biology', exact: true })).toBeVisible();
  await expect(status).toHaveText('Placed Biology in B.');
  await expect(cancel).toHaveCount(0);
  // Block first: tap an empty block, then the class.
  const next = day.getByRole('button', { name: 'Day 6, 9:10–10:10 AM: C', exact: true });
  // Selecting takes no room in the flow, so the block stays under the pointer for the next tap.
  const before = (await next.boundingBox())!.y;
  await next.click();
  await expect(next).toHaveAttribute('aria-pressed', 'true');
  await expect(prompt).toHaveText('Empty block selected. Tap a class or period to put it here, or tap an empty time to move the block.');
  expect((await next.boundingBox())!.y).toBe(before);
  await page.getByRole('button', { name: 'Place Chemistry', exact: true }).click();
  await expect(day.getByRole('button', { name: 'Day 6, 9:10–10:10 AM: Chemistry', exact: true })).toBeVisible();
  // Block to block: tap a class's block, then another block, and they trade places.
  await day.getByRole('button', { name: 'Day 6, 9:10–10:10 AM: Chemistry', exact: true }).click();
  await day.getByRole('button', { name: 'Day 6, 8:00–9:00 AM: Biology', exact: true }).click();
  await expect(day.getByRole('button', { name: 'Day 6, 8:00–9:00 AM: Chemistry', exact: true })).toBeVisible();
  await expect(day.getByRole('button', { name: 'Day 6, 9:10–10:10 AM: Biology', exact: true })).toBeVisible();
  // Tapping the selected thing again, or Cancel selection, lets go of it.
  const chemistry = day.getByRole('button', { name: 'Day 6, 8:00–9:00 AM: Chemistry', exact: true });
  await chemistry.click();
  await expect(chemistry).toHaveAttribute('aria-pressed', 'true');
  await chemistry.click();
  await expect(chemistry).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Place Biology', exact: true }).click();
  await cancel.click();
  await expect(page.getByRole('button', { name: 'Place Biology', exact: true })).toHaveAttribute('aria-pressed', 'false');
  // Removing the class from a block can be undone.
  await day.getByRole('button', { name: 'Remove class from Day 6 8:00–9:00 AM' }).click();
  await page.getByRole('dialog', { name: 'Remove Chemistry from this block?' }).getByRole('button', { name: 'Remove class' }).click();
  await expect(day.getByRole('button', { name: 'Day 6, 8:00–9:00 AM: B', exact: true })).toBeVisible();
  await page.locator('.timetable-status').getByRole('button', { name: 'Undo' }).click();
  await expect(chemistry).toBeVisible();
});

test('a drag held at the bottom edge scrolls the page to blocks below the fold', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto('/classes');
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await dialog(page).getByLabel('Class name').fill('Biology');
  await dialog(page).getByRole('button', { name: 'Add class', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.locator('.timetable-workspace').evaluate(element => element.scrollIntoView({ block: 'start' }));
  const palette = page.getByRole('button', { name: 'Place Biology', exact: true });
  await expect(page.getByRole('group', { name: 'Day 6 time canvas', exact: true })).not.toBeInViewport();
  const from = await pointIn(palette);
  const column = (await page.getByRole('group', { name: 'Day 1 time canvas', exact: true }).boundingBox())!;
  const scrollY = () => page.evaluate(() => window.scrollY);
  const startY = await scrollY();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(column.x + 40, 300, { steps: 4 });
  // Away from the edges nothing scrolls; parked at the bottom edge the page scrolls on its own, with no further moves.
  await page.waitForTimeout(400);
  expect(await scrollY()).toBe(startY);
  await page.mouse.move(column.x + 40, 514, { steps: 4 });
  await expect.poll(scrollY, { timeout: 20_000 }).toBeGreaterThan(startY + 300);
  // It stops by itself where the timetable ends, instead of running on down the page.
  await expect.poll(async () => { const at = await scrollY(); await page.waitForTimeout(250); return await scrollY() - at; }, { timeout: 20_000 }).toBe(0);
  const end = await page.locator('.timetable-workspace').evaluate(element => element.getBoundingClientRect().bottom);
  expect(end).toBeGreaterThan(520 - 24 - 60);
  expect(end).toBeLessThanOrEqual(520);
  // The palette is sticky, so it is still on screen this far down, and never past the bottom edge.
  await expect(palette).toBeInViewport();
  const paletteBox = (await page.locator('.timetable-palette').boundingBox())!;
  expect(paletteBox.y + paletteBox.height).toBeLessThanOrEqual(520);
  const target = page.getByRole('group', { name: 'Day 6 time canvas', exact: true }).getByRole('button', { name: 'Day 6, 10:50–11:50 AM: D', exact: true });
  await expect(target).toBeInViewport();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 30, { steps: 3 });
  await page.mouse.up();
  await expect(page.getByRole('group', { name: 'Day 6 time canvas', exact: true }).getByRole('button', { name: 'Day 6, 10:50–11:50 AM: Biology', exact: true })).toBeVisible();
});

test.describe('timetable touch', () => {
  test.use({ hasTouch: true, viewport: { width: 820, height: 1180 } });

  test('a finger holds to drag a class into a block, a swipe still scrolls, and taps place without a hover card', async ({ page, context }) => {
    const fixture = seed(); await authenticate(context, fixture.id);
    await page.goto('/classes');
    for (const name of ['Biology', 'Chemistry']) {
      await page.getByRole('button', { name: 'Add class', exact: true }).tap();
      await dialog(page).getByLabel('Class name').fill(name);
      await dialog(page).getByRole('button', { name: 'Add class', exact: true }).tap();
      await expect(dialog(page)).toHaveCount(0);
    }
    const day = page.getByRole('group', { name: 'Day 1 time canvas', exact: true });
    const palette = page.getByRole('button', { name: 'Place Biology', exact: true });
    const empty = day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: A', exact: true });
    await palette.evaluate(element => element.scrollIntoView({ block: 'center' }));
    const scrollY = () => page.evaluate(() => window.scrollY);
    // A swipe that starts on a class scrolls the page and places nothing.
    let before = await scrollY();
    const start = await pointIn(palette);
    await touchDrag(page, start, { x: start.x, y: start.y - 150 }, { hold: 0 });
    await expect.poll(scrollY).toBeGreaterThan(before + 50);
    await expect(empty).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel selection' })).toHaveCount(0);
    // Native swipe momentum must stop before positioning the next touch.
    await expect.poll(async () => {
      const y = await scrollY();
      await page.waitForTimeout(100);
      return Math.abs(await scrollY() - y);
    }).toBe(0);
    // Held first, the class lifts and follows the finger; the page stays put and the class lands in the block.
    await palette.evaluate(element => element.scrollIntoView({ block: 'center' }));
    before = await scrollY();
    await touchDrag(page, await pointIn(palette), await pointIn(empty), { beforeRelease: async () => {
      await expect(page.locator('.time-drag-ghost')).toContainText('Biology');
      await expect(day.locator('.time-drop-preview')).toBeVisible();
    } });
    await expect(day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: Biology', exact: true })).toBeVisible();
    expect(await scrollY()).toBe(before);
    await expect(page.getByRole('button', { name: 'Cancel selection' })).toHaveCount(0);
    // A press held long enough to lift the class but never moved is still a tap: it selects.
    const chemistry = page.getByRole('button', { name: 'Place Chemistry', exact: true });
    const held = await pointIn(chemistry);
    await touchDrag(page, held, held, { hold: 350 });
    await expect(chemistry).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Cancel selection' }).tap();
    // Tap the class, tap the block. A tap shows no hover card over the timetable, and the first tap on the block places.
    await page.getByRole('button', { name: 'Place Chemistry', exact: true }).tap();
    const second = day.getByRole('button', { name: 'Day 1, 9:10–10:10 AM: B', exact: true });
    await second.tap();
    await expect(day.getByRole('button', { name: 'Day 1, 9:10–10:10 AM: Chemistry', exact: true })).toBeVisible();
    await expect(page.locator('.time-block-detail:visible')).toHaveCount(0);
    await expect.poll(() => { const db = openDatabase(process.env.E2E_DATABASE_PATH!); try { return new Service(db).workspace(fixture.id).entities.find(entry => entry.kind === 'personal')!.data.assignments; } finally { db.close(); } }).toEqual({ A: 'Biology', B: 'Chemistry' });
  });
});


test('large period palette stays beside the canvas on desktop', async ({ page, context }, testInfo) => {
  const schedule = structuredClone(exampleSchedule);
  schedule.periods.push(...Array.from({ length: 22 }, (_, index) => ({ id: `extra-${index}`, label: `Long class name ${index + 1} / Study Hall`, kind: 'class' as const })));
  const fixture = seed(undefined, true, schedule); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  const palette = dialog(page).locator('.timetable-palette');
  const canvas = dialog(page).locator('.time-canvas-scroll').first();
  const paletteBox = (await palette.boundingBox())!;
  const canvasBox = (await canvas.boundingBox())!;
  expect(paletteBox.x + paletteBox.width).toBeLessThan(canvasBox.x);
  expect(paletteBox.height).toBeLessThan(600);
  expect(await canvas.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('time-canvas-desktop.png') });
});


test('short adjacent blocks have readable compact labels and full details', async ({ page, context }, testInfo) => {
  const schedule = structuredClone(exampleSchedule);
  schedule.periods[0].label = 'Morning advisory and announcements';
  schedule.cycleDays[0].slots[0].end = '08:05';
  schedule.cycleDays[0].slots[1].start = '08:05';
  schedule.cycleDays[0].slots[1].end = '08:10';
  const fixture = seed(undefined, true, schedule); await authenticate(context, fixture.id);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/school');
  await page.getByRole('button', { name: 'Edit shared schedule' }).click();
  await dialog(page).getByRole('tab', { name: /Days ·/ }).click();
  const day = dialog(page).getByRole('group', { name: 'Day 1 time canvas', exact: true });
  const first = day.getByRole('button', { name: 'Day 1, 8:00–8:05 AM: Morning advisory and announcements', exact: true });
  const second = day.getByRole('button', { name: 'Day 1, 8:05–8:10 AM: B', exact: true });
  await first.scrollIntoViewIfNeeded();
  const one = (await first.boundingBox())!;
  const two = (await second.boundingBox())!;
  expect(one.height).toBeGreaterThanOrEqual(22);
  expect(two.y).toBeGreaterThanOrEqual(one.y + one.height);
  await expect(first.locator('strong')).toHaveCSS('white-space', 'nowrap');
  await first.focus();
  await expect(day.locator('.time-block-detail').filter({ hasText: 'Morning advisory and announcements' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('short-blocks.png') });
});


test('school directory selection, personal edits, shared edits and period placement', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  let directoryId: string;
  try {
    const directory = new DirectoryService(new Service(db, 'browser-owner@example.com'));
    directoryId = directory.save(fixture.id, { schoolId: fixture.school.id, details: { name: 'Directory Biology', teacher: 'Dr Example', room: '204', grades: ['9'] } }).id;
  } finally { db.close(); }
  await page.goto('/classes');
  await choose(page.getByLabel('Your grade', { exact: true }), 'Grade 9');
  await expect(saved(page)).toBeVisible();
  await page.getByRole('button', { name: 'Browse school classes' }).click();
  await dialog(page).getByLabel('Search classes').fill('Dr Example');
  await dialog(page).getByRole('checkbox', { name: 'Select Directory Biology' }).check();
  await dialog(page).getByRole('button', { name: 'Add selected classes (1)' }).click();
  await expect(page.getByRole('button', { name: 'Edit Directory Biology' })).toBeVisible();
  await expect(saved(page)).toBeVisible();
  const day = page.getByRole('group', { name: 'Day 1 time canvas', exact: true });
  await page.getByRole('button', { name: 'Place Directory Biology', exact: true }).dragTo(day, { targetPosition: { x: 35, y: 40 } });
  await expect(day.getByRole('button', { name: 'Day 1, 8:00–9:00 AM: Directory Biology', exact: true })).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await page.getByRole('button', { name: 'Edit Directory Biology' }).click();
  await dialog(page).getByLabel('Room (optional)').fill('My room');
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await page.getByRole('button', { name: 'Browse school classes' }).click();
  await expect(dialog(page).getByRole('checkbox', { name: 'Select Directory Biology' })).toBeDisabled();
  await expect(dialog(page).getByText('Room 204 · Dr Example')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Edit shared' }).click();
  await dialog(page).getByLabel('Room', { exact: true }).fill('305');
  await dialog(page).getByRole('button', { name: 'Save shared class' }).click();
  await expect(dialog(page).getByText('Shared class saved.')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click();
  await page.reload();
  await expect(page.getByText('My room · Dr Example', { exact: true })).toBeVisible();
  const check = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(check, 'browser-owner@example.com');
    expect(new DirectoryService(service).list(fixture.id, fixture.school.id).classes[0].room).toBe('305');
    expect((service.entity(fixture.id, 'personal')!.data.classes as {directoryId:string}[])[0].directoryId).toBe(directoryId!);
  } finally { check.close(); }
});

test('existing students choose their grade and see lunch throughout the second rotation week', async ({ page, context }) => {
  const defaultSchedule = { ...exampleSchedule, cycleDays: exampleSchedule.cycleDays.map(day => ({ ...day, slots: day.slots.filter(slot => slot.periodId !== 'lunch') })) };
  const ninthGrade = { ...exampleSchedule, cycleDays: exampleSchedule.cycleDays.map(day => ({ ...day, slots: day.slots.map(slot => slot.periodId === 'lunch' ? { ...slot, start: '12:00', end: '12:40' } : slot).sort((a,b) => a.start.localeCompare(b.start)) })) };
  const fixture = seed(undefined, true, { ...defaultSchedule, gradeSchedules: { '9': ninthGrade, '10': exampleSchedule } });
  await authenticate(context, fixture.id);
  await page.goto('/classes');
  await choose(page.getByLabel('Your grade', { exact: true }), 'Grade 9');
  await expect(saved(page)).toBeVisible();
  for (let day = 6; day <= 10; day++) {
    await expect(page.getByRole('group', { name: `Day ${day} time canvas`, exact: true }).getByRole('button', { name: `Day ${day}, 12:00–12:40 PM: Lunch`, exact: true })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByRole('group', { name: 'Day 10 time canvas', exact: true }).getByRole('button', { name: 'Day 10, 12:00–12:40 PM: Lunch', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await choose(dialog(page).getByLabel('Your grade', { exact: true }), 'Grade 10');
  await expect(dialog(page).getByLabel('Your grade', { exact: true })).toHaveText('Grade 10');
  // Close the sheet explicitly rather than racing Escape against the select's dismissal.
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole('group', { name: 'Day 10 time canvas', exact: true }).getByRole('button', { name: 'Day 10, 10:15–10:45 AM: Lunch', exact: true })).toBeVisible();
});

test('guided school creation asks one question at a time and never saves example bell times', async ({ page, context }) => {
  const fixture = seed(undefined, false); await authenticate(context, fixture.id);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Find your school' })).toBeVisible();
  await page.getByRole('button', { name: 'Add a school' }).click();
  const name = `Guided Academy ${randomUUID().slice(0, 6)}`;
  await page.getByLabel('School name').fill(name);
  await page.getByLabel('City and state').fill('Denver, CO');
  await page.getByRole('radio', { name: /A \/ B days/ }).click();
  await page.getByRole('button', { name: 'Set up the schedule' }).click();

  // Periods: rename the first one, drop the last, keep lunch.
  await expect(page.getByRole('heading', { name: 'What are the periods called?' })).toBeVisible();
  await page.getByLabel('Period 1 name').fill('Block A');
  await page.getByRole('button', { name: 'Remove period Period 7' }).click();
  await page.getByRole('button', { name: 'Next: bell times' }).click();

  // Times start blank, so Continue stays disabled until every slot is filled in.
  await expect(page.getByRole('heading', { name: 'Bell times on a normal day' })).toBeVisible();
  const next = page.getByRole('button', { name: 'Next: rotation days' });
  await expect(next).toBeDisabled();
  const times = [['7:30 am', '8:15 am'], ['8:20 am', '9:05 am'], ['9:10 am', '9:55 am'], ['10:00 am', '10:45 am'], ['10:50 am', '11:20 am'], ['11:25 am', '12:10 pm'], ['12:15 pm', '1:00 pm']];
  for (const [index, [start, end]] of times.entries()) {
    await page.getByLabel(`Slot ${index + 1} start`, { exact: true }).fill(start);
    await page.getByLabel(`Slot ${index + 1} end`, { exact: true }).fill(end);
  }
  await expect(next).toBeEnabled();
  await next.click();

  await expect(page.getByRole('heading', { name: 'Do the days differ?' })).toBeVisible();
  await page.getByRole('radio', { name: /Same order and times every day/ }).click();
  await page.getByRole('button', { name: 'Next: today’s day' }).click();

  await expect(page.getByRole('heading', { name: 'Which rotation day is it?' })).toBeVisible();
  await choose(page.getByLabel('…the school is on'), 'B day');
  await page.getByRole('button', { name: 'Next: check it' }).click();

  await expect(page.getByRole('heading', { name: 'Does this look right?' })).toBeVisible();
  await expect(page.getByText('2-day rotation')).toBeVisible();
  await page.getByRole('button', { name: 'Create school' }).click();

  await expect(page.getByRole('heading', { name: 'Which schedule should Quasar follow?' })).toBeVisible();
  // A new school's schedule is unreviewed, so it is never preselected: Join waits for an explicit choice.
  const community = page.getByRole('radio', { name: /Use the community schedule/ });
  await expect(community).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('Choose your grade to continue.')).toBeVisible();
  await choose(page.getByLabel('Your grade', { exact: true }), 'Grade 10');
  await expect(page.getByText('Choose which schedule to follow.')).toBeVisible();
  await expect(page.getByRole('button', { name: `Join ${name}` })).toBeDisabled();
  await community.click();
  await expect(community).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: `Join ${name}` }).click();
  await expect(page.getByRole('heading', { name: 'Add your classes' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByRole('heading', { name: 'Get homework in automatically' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByRole('heading', { name: /Browser Student/ })).toBeVisible();

  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const school = new Service(db).workspace(fixture.id).school!;
    expect(school.name).toBe(name);
    expect(school.schedule.cycleDays.map((day) => day.slots.map((slot) => `${slot.periodId} ${slot.start}-${slot.end}`))).toEqual([
      ['p1 07:30-08:15', 'p2 08:20-09:05', 'p3 09:10-09:55', 'p4 10:00-10:45', 'lunch 10:50-11:20', 'p5 11:25-12:10', 'p6 12:15-13:00'],
      ['p1 07:30-08:15', 'p2 08:20-09:05', 'p3 09:10-09:55', 'p4 10:00-10:45', 'lunch 10:50-11:20', 'p5 11:25-12:10', 'p6 12:15-13:00'],
    ]);
    expect(school.schedule.periods[0]).toMatchObject({ id: 'p1', label: 'Block A' });
    expect(school.schedule.anchorCycleDayId).toBe('b');
  } finally { db.close(); }
});

test('help page answers questions and sends feedback to the support inbox before a school is chosen', async ({ page, context }) => {
  const fixture = seed(undefined, false); await authenticate(context, fixture.id);
  await page.goto('/help');
  await expect(page.getByRole('heading', { name: 'Help' })).toBeVisible();
  await page.getByText('My school is not in the list. What do I do?').click();
  await expect(page.getByText(/Tap “Add a school” on the school step/)).toBeVisible();
  await page.getByLabel('Your message').fill('I cannot tell which rotation day today is.');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sent.' })).toBeVisible();
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const requests = new Service(db, 'browser-owner@example.com').requests(seedOwnerId(db));
    expect(requests.some((request) => request.message.includes('rotation day today') && request.schoolId === null)).toBe(true);
  } finally { db.close(); }
});

function seedOwnerId(db: ReturnType<typeof openDatabase>): string {
  const row = db.prepare('SELECT id FROM users WHERE email=?').get('browser-owner@example.com') as { id: string } | undefined;
  if (row) return row.id;
  const id = randomUUID();
  db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(id, id, 'browser-owner@example.com', 'Owner', 'Owner Person', new Date().toISOString());
  return id;
}

test('schedule lock persists and requires approval before editing', async ({ page, context }) => {
  const fixture = seed(); await authenticate(context, fixture.id);
  await page.goto('/schedule');
  await page.getByRole('button', { name: 'Lock schedule', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unlock schedule', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Unlock schedule', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Adjust this day', exact: true }).click();
  const unlock = page.getByRole('dialog', { name: 'Unlock schedule?' });
  await expect(unlock).toBeVisible();
  await unlock.getByRole('button', { name: 'Keep locked' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Unlock schedule', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Adjust this day', exact: true }).click();
  await unlock.getByRole('button', { name: 'Unlock schedule', exact: true }).click();
  await expect(unlock).not.toBeVisible();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Lock schedule', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Lock schedule', exact: true }).click();
  await page.getByRole('link', { name: 'Classes', exact: true }).click();
  await page.getByRole('button', { name: 'Add class', exact: true }).click();
  await expect(unlock).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Unlock schedule', exact: true }).click();
  await unlock.getByRole('button', { name: 'Unlock schedule', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Lock schedule', exact: true })).toBeVisible();
});
