import { afterEach, beforeEach, expect, it } from 'vitest';
import { emptyPersonalSchedule } from '@/domain/schedule';
import { openDatabase, type Db } from './db';
import { issueGoogleCode, pairGoogle, selectWorkspace } from './account-links';
import { mergeWorkspace } from './account-merge';
import { Service, SYNC_LIMITS } from './service';

let db: Db;
const login = { id: 'one', session: 'current', signedAt: 1 };
const task = { title: 'Read', completed: false, classId: null, notes: '', dueDate: '2026-12-01', dueTime: null };
function add(owner: string, id: string, data: object) {
  db.prepare('INSERT INTO entities VALUES(?,?,?,1,?,0)').run(owner, id, id === 'personal' ? 'personal' : 'task', JSON.stringify(data));
}
function tasks(owner: string) {
  return db.prepare("SELECT id,data FROM entities WHERE owner_id=? AND kind='task'").all(owner) as { id: string; data: string }[];
}
const merge = (token?: string) => mergeWorkspace(db, login, 'one', token);
beforeEach(() => {
  db = openDatabase(':memory:');
  for (const id of ['one', 'two']) db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)')
    .run(id, id, id + '@example.org', 'Student', 'Student Name', new Date().toISOString());
  const proof = issueGoogleCode(db, 'two', Date.now());
  pairGoogle(db, 'one', proof.code, proof.email, login.session);
});
afterEach(() => { db.close(); });

it('moves every task with its ID, reminder and calendar metadata', () => {
  const directoryId = crypto.randomUUID();
  add('two', 'personal', { ...emptyPersonalSchedule(), classes: [{ id: 'math', name: 'Math', directoryId }], assignments: { A: 'math' } });
  add('two', 'event', { ...task, classId: 'math', reminder: { minutesBefore: 10, timeZone: 'UTC' },
    imported: { subscriptionId: 'calendar', uid: 'item', recurrenceId: null, startDate: task.dueDate, startTime: null,
      endDate: null, endTime: null, timeZone: 'UTC', allDay: true, sourceRemoved: false, sourceUpdatedAt: new Date().toISOString() } });
  add('one', 'read', task);
  add('two', 'read1', task);
  add('two', 'read2', task);

  const preview = merge();
  expect(preview).toMatchObject({ classes: 1, periods: 1, tasks: 3 });
  expect(tasks('one')).toHaveLength(1);
  merge(preview.token);
  expect(tasks('two')).toEqual([]);
  const schedule = new Service(db).entity('one', 'personal')!.data;
  expect(schedule.classes).toEqual([{ id: 'math', name: 'Math', directoryId }]);
  const copied = tasks('one').map(row => JSON.parse(row.data)).find(t => t.reminder);
  expect(copied.classId).toEqual((schedule.classes as { id: string }[])[0].id);
  expect(copied.imported.subscriptionId).toBe('calendar');
  expect(tasks('one')).toHaveLength(4);
  expect(() => merge(preview.token)).toThrow(/Sign in/);
});

it('fills compatible empty periods at the same school and respects free and occupied periods', () => {
  const service = new Service(db);
  const school = service.createSchool('one', { name: 'Test High', location: 'Boston, MA', schedule: {
    version: 1, timeZone: 'UTC', periods: ['A','B','C'].map(id => ({ id, label: id, kind: 'class' as const })),
    cycleDays: [{ id: 'day', label: 'Day', slots: [{ id: 'a', periodId: 'A', start: '08:00', end: '09:00' }] }],
    anchorDate: '2026-09-08', anchorCycleDayId: 'day', schoolWeekdays: [1,2,3,4,5], advanceWeekdays: [1,2,3,4,5], exceptions: [],
  } });
  db.prepare("UPDATE users SET school_id=? WHERE id IN ('one','two')").run(school.id);
  add('one', 'personal', { ...emptyPersonalSchedule(), classes: [{ id: 'old', name: 'Math' }], assignments: { B: 'old' }, freePeriods: ['C'] });
  add('two', 'personal', { ...emptyPersonalSchedule(), classes: [{ id: 'new', name: 'Math' }], assignments: { A: 'new', B: 'new', C: 'new' } });
  add('two', 'assignment', { ...task, classId: 'new' });
  expect(merge(merge().token)).toMatchObject({ classes: 0, periods: 1 });
  expect(JSON.parse(tasks('one')[0].data).classId).toBe('old');
  expect(service.entity('one', 'personal')!.data.assignments).toEqual({ A: 'old', B: 'old' });
});

it('keeps the successor of a repeating task and retains both Google identities after session revocation', () => {
  const completed = { ...task, completed: true, recurrence: { frequency: 'daily', interval: 1, until: null } };
  add('one', 'first', completed);
  const service = new Service(db);
  service.addSuccessor('one', 'first', completed);
  selectWorkspace(db, 'one', login.session, 1, 'two');
  const plan = mergeWorkspace(db, login, 'two');
  mergeWorkspace(db, login, 'two', plan.token);
  const parent = tasks('two').find(row => JSON.parse(row.data).completed)!;
  service.addSuccessor('two', parent.id, completed);
  expect(tasks('two')).toHaveLength(2);
  db.exec("UPDATE users SET session_epoch=session_epoch+1 WHERE id='two'");
  expect(db.prepare('SELECT id FROM users').all()).toEqual([{ id: 'two' }]);
  expect(db.prepare('SELECT google_sub,user_id FROM google_logins').all()).toEqual([{ google_sub: 'one', user_id: 'two' }]);
  expect(db.prepare('SELECT * FROM account_pairs').all()).toEqual([]);
});

it('rejects stale, unauthorized and over-quota copies and rolls back every write on failure', () => {
  add('two', 'read', task);
  const stale = merge();
  add('two', 'next', task);
  expect(() => merge(stale.token)).toThrow(/changed/);
  expect(() => mergeWorkspace(db, { ...login, session: 'old' }, 'one')).toThrow(/Sign in/);
  expect(() => mergeWorkspace(db, login, 'two')).toThrow(/Sign in/);
  const plan = merge();
  const limits = { ...SYNC_LIMITS };
  try {
    Object.assign(SYNC_LIMITS, { liveTasks: 1 });
    expect(() => merge()).toThrow(/too large/);
  } finally { Object.assign(SYNC_LIMITS, limits); }
  db.exec("CREATE TRIGGER abort_merge BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT,'rollback'); END");
  expect(() => merge(plan.token)).toThrow(/conflict|rollback/);
  expect(tasks('one')).toEqual([]);
  expect(db.prepare('SELECT * FROM mutation_receipts').all()).toEqual([]);
  expect(db.prepare('SELECT * FROM entity_history').all()).toEqual([]);
});

it('unifies shared friends and their DMs, saves self messages, and transfers memberships and subscriptions', () => {
  db.exec(`
    INSERT INTO users(id,google_sub,email,created_at) VALUES('sam','sam','sam@example.org','today');
    INSERT INTO friendships VALUES('one','sam','one','pending','today',NULL),('sam','two','sam','accepted','today','today');
    INSERT INTO chat_threads VALUES('a','one','sam',1,'today','today'),('b','sam','two',1,'today','today'),('c','one','two',1,'today','today');
    INSERT INTO chat_members(thread_id,user_id) VALUES('a','one'),('a','sam'),('b','sam'),('b','two'),('c','one'),('c','two');
    INSERT INTO chat_messages(id,thread_id,sender_id,body,created_at,revision)
      VALUES('x','a','sam','First','today',1),('y','b','two','Second','today',1),('z','c','two','Private','today',1);
    INSERT INTO chat_reactions VALUES(3,'two','👍');
    INSERT INTO chat_groups VALUES('group','Friends','two',1,NULL,'today');
    INSERT INTO chat_group_members(group_id,user_id,role,joined_at) VALUES('group','one','member','today'),('group','two','admin','today');
    INSERT INTO calendar_subscriptions(id,owner_id,name,url_encrypted,url_hash,time_zone,next_refresh_at)
      VALUES('feed','two','Calendar','encrypted','hash','UTC','today');
    INSERT INTO push_subscriptions VALUES('push','two','endpoint','key','auth','today');
    INSERT INTO billing_customers VALUES('two','customer','today');
    INSERT INTO analytics_active VALUES('today','one',NULL),('today','two',NULL);
  `);
  merge(merge().token);
  expect(db.prepare('SELECT * FROM friendships').all()).toMatchObject([{ user_low: 'one', user_high: 'sam', status: 'accepted' }]);
  expect(db.prepare('SELECT thread_id,sender_id FROM chat_messages ORDER BY seq').all()).toEqual([
    { thread_id: 'a', sender_id: 'sam' }, { thread_id: 'a', sender_id: 'one' },
  ]);
  expect(db.prepare('SELECT body,sender_id FROM chat_group_messages').get()).toEqual({ body: 'Private', sender_id: 'one' });
  expect(db.prepare('SELECT user_id FROM chat_group_reactions').pluck().get()).toBe('one');
  expect(db.prepare("SELECT user_id,role FROM chat_group_members WHERE group_id='group'").all()).toEqual([{ user_id: 'one', role: 'admin' }]);
  for (const table of ['calendar_subscriptions','push_subscriptions'])
    expect(db.prepare(`SELECT owner_id FROM ${table}`).pluck().get()).toBe('one');
  expect(db.prepare('SELECT user_id FROM billing_customers').pluck().get()).toBe('one');
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('preserves both accounts if their billing profiles conflict', () => {
  db.exec("INSERT INTO billing_customers VALUES('one','first','today'),('two','second','today')");
  expect(() => merge()).toThrow(/billing/);
  expect(db.prepare('SELECT id FROM users').all()).toHaveLength(2);
});
