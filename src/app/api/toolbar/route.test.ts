import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '@/server/db';
import { Service } from '@/server/service';
import { createWebgfaAccount } from '@/server/webgfa';
import { emptyPersonalSchedule } from '@/domain/schedule';
import { toolbarSnapshot } from '@/server/toolbar';
import { GET, POST } from './route';

const headers = vi.hoisted(() => new Headers());
vi.mock('next/headers', () => ({ headers: async () => headers }));
vi.mock('@/lib/base-path', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/base-path')>(), IN_WEBGFA: true,
}));
let db: Db;
vi.mock('@/server/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/db')>(), getDb: () => db,
}));
const web = { id: randomUUID(), username: 'student', email: 'student@example.org', emailVerified: true, session: 'a'.repeat(64), signedAt: 10 };
const origin = 'https://example.org';
const url = origin + '/tools/quasar/api/toolbar';
const get = (suffix = '') => GET(new Request(url + suffix, { headers }));
const post = (data: object, from = origin) => POST(new Request(url, {
  method: 'POST', headers: new Headers([...headers, ['origin', from], ['content-type', 'application/json']]), body: JSON.stringify(data),
}));
beforeEach(() => {
  db = openDatabase(':memory:');
  vi.stubEnv('WEBGFA_BRIDGE_SECRET', 'a'.repeat(64));
  headers.set('x-webgfa-bridge', 'a'.repeat(64));
  headers.set('x-webgfa-origin', origin);
  headers.set('x-webgfa-user', Buffer.from(JSON.stringify(web)).toString('base64url'));
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

function fixture() {
  const service = new Service(db);
  const { userId: accountId } = createWebgfaAccount(db, web);
  db.prepare("UPDATE users SET display_name='Student',full_name='Test Student' WHERE id=?").run(accountId);
  const school = service.createSchool(accountId, { name: 'Test High', location: 'Boston, MA', schedule: {
    version: 1, timeZone: 'America/New_York', periods: [{ id: 'A', label: 'A', kind: 'class' }],
    cycleDays: [{ id: 'day', label: 'Day', slots: [{ id: 'a', periodId: 'A', start: '08:00', end: '09:00' }] }],
    anchorDate: '2026-09-08', anchorCycleDayId: 'day', schoolWeekdays: [1,2,3,4,5], advanceWeekdays: [1,2,3,4,5],
    exceptions: [{ kind: 'closure', date: '2026-09-09', advanceCycle: false }],
  } });
  service.join(accountId, { schoolId: school.id, choice: 'community' });
  service.sync(accountId, { id: 'personal', kind: 'personal', mutationId: randomUUID(), base: service.entity(accountId, 'personal'),
    data: { ...emptyPersonalSchedule(), classes: [{ id: 'math', name: 'Math', room: '102', teacher: 'Ms. Brown', color: '#123456' }], assignments: { A: 'math' } } });
  return { service, accountId };
}

it('never provisions on read, refuses untrusted requests and hides suspended accounts', async () => {
  const first = await get();
  expect(first.headers.get('cache-control')).toBe('private, no-store');
  expect(await first.json()).toEqual({ status: 'setup', webgfaUsername: web.username });
  expect(db.prepare('SELECT count(*) FROM users').pluck().get()).toBe(0);
  const { accountId } = fixture();
  db.prepare("UPDATE users SET suspended_at='now' WHERE id=?").run(accountId);
  expect(await (await get()).json()).toMatchObject({ status: 'suspended' });
  headers.delete('x-webgfa-user');
  expect(await (await get()).json()).toEqual({ status: 'guest' });
  headers.delete('x-webgfa-bridge');
  expect((await get()).status).toBe(403);
});

it('uses the school clock, skips closures, and keeps notes and private account fields out of summary polls', async () => {
  const { service, accountId } = fixture();
  service.sync(accountId, { id: 'hw', mutationId: randomUUID(), base: null, kind: 'task', data: {
    title: 'Read', notes: 'private', classId: 'math', dueDate: '2026-09-08', dueTime: null, completed: false,
    reminder: { minutesBefore: 15, timeZone: 'America/New_York' },
  } });
  const before = db.prepare('SELECT total_changes()').pluck().get();
  const result = toolbarSnapshot(service, accountId, web.username, undefined, new Date('2026-09-08T12:30:00Z'));
  expect(result).toMatchObject({ status: 'ready', today: '2026-09-08', periods: [{ name: 'Math', room: '102', startAt: '2026-09-08T12:00:00Z' }],
    nextPeriod: { date: '2026-09-10' }, tasks: [{ title: 'Read', className: 'Math', reminderAt: '2026-09-08T12:45:00Z' }] });
  const summary = await (await get('?summary=1')).json();
  expect(summary).not.toHaveProperty('block');
  expect(result).toMatchObject({ block: { hasSetup: true, noSchedule: false, privateSchedule: false,
    periods: [{ status: 'current', class: { name: 'Math', room: '102', teacher: 'Ms. Brown', color: '#123456' } },
      { status: 'upcoming', date: '2026-09-10' }, { status: 'upcoming', date: '2026-09-11' }] } });
  for (const instant of ['2026-09-08T13:00:00Z', '2026-09-09T12:30:00Z']) {
    const later = toolbarSnapshot(service, accountId, web.username, undefined, new Date(instant));
    expect(later.status === 'ready' && later.block?.periods[0]).toMatchObject({ date: '2026-09-10', status: 'upcoming' });
  }
  expect(summary.tasks).toHaveLength(1);
  expect(summary).toMatchObject({ periods: [], classes: [], nextPeriod: null });
  expect(summary.tasks[0]).not.toHaveProperty('notes');
  expect(JSON.stringify(summary)).not.toContain(web.email);
  expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(before);
});

it('saves through sync, checks versions and account changes, and replays retries once', async () => {
  const { service, accountId } = fixture();
  const add = { accountId, mutationId: randomUUID(), action: 'add', title: 'Read', classId: 'math', dueDate: '2026-09-10' };
  expect((await post(add, 'https://other.example.org')).status).toBe(403);
  expect((await post({ ...add, accountId: randomUUID() })).status).toBe(409);
  expect((await post({ ...add, classId: 'other' })).status).toBe(409);
  expect((await post(add)).status).toBe(200);
  expect((await (await post(add)).json()).tasks).toMatchObject([{ title: 'Read', version: 1 }]);
  const edit = { accountId, id: add.mutationId, version: 1, mutationId: randomUUID(), action: 'edit', title: 'Edited' };
  expect((await post(edit)).status).toBe(200);
  expect((await post(edit)).status).toBe(200);
  expect((await post({ ...edit, mutationId: randomUUID() })).status).toBe(409);
  const done = { accountId, id: add.mutationId, action: 'complete', version: 2, mutationId: randomUUID() };
  expect((await post(done)).status).toBe(200);
  expect(service.entity(accountId, add.mutationId)).toMatchObject({ version: 3, data: { completed: true, completedAt: expect.any(String), title: 'Edited' } });
});
