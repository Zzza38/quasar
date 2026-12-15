import { beforeEach, afterEach, it, expect } from 'vitest';
import { openDatabase, type Db } from './db';
import { Service } from './service';
import { authFromSession } from './auth';
import { issueGoogleCode } from './account-links';
import { mergeVerifiedGoogle } from './account-merge';
import { webgfaState } from './webgfa';

let db: Db;
const web = { id: 'web', username: 'Student', email: 'one@example.org', emailVerified: true, session: 'verified', signedAt: 1 };
beforeEach(() => {
  db = openDatabase(':memory:');
  for (const id of ['one', 'two']) {
    db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, id, id + '@example.org', 'Student', 'Student Name', new Date().toISOString());
  }
  db.prepare("INSERT INTO webgfa_accounts VALUES('web','one','Student',?,'today')").run(web.email);
});
afterEach(() => db.close());

function merge() {
  const proof = issueGoogleCode(db, 'two', Date.now());
  mergeVerifiedGoogle(db, 'one', web, proof.code, proof.email);
}

it('preserves an immutable school join audit and retires its actor without transferring the old session', () => {
  const service = new Service(db);
  const school = service.createSchool('two', { name: 'Test High', location: 'Boston, MA', schedule: {
    version: 1, timeZone: 'UTC', periods: [{ id: 'A', label: 'A', kind: 'class' }],
    cycleDays: [{ id: 'day', label: 'Day', slots: [{ id: 'a', periodId: 'A', start: '08:00', end: '09:00' }] }],
    anchorDate: '2026-09-08', anchorCycleDayId: 'day', schoolWeekdays: [1,2,3,4,5], advanceWeekdays: [1,2,3,4,5], exceptions: [],
  } });
  service.join('one', { schoolId: school.id, choice: 'community' });
  const history = db.prepare('SELECT * FROM audit_log ORDER BY id');
  const before = history.all();
  expect(before).toContainEqual(expect.objectContaining({ actor_id: 'one', action: 'school.join' }));
  const old = { user: { id: 'one' }, epoch: 0 };
  expect(authFromSession(db, old).userId).toBe('one');
  merge();
  expect(history.all()).toEqual(before);
  expect(() => db.exec("UPDATE audit_log SET actor_id='two'")).toThrow(/append-only/);
  expect(() => db.exec("DELETE FROM audit_log")).toThrow(/append-only/);
  expect(authFromSession(db, old).userId).toBeNull();
  expect(db.prepare("SELECT * FROM users WHERE id='one'").get()).toMatchObject({
    email: '', display_name: '', google_sub: expect.stringMatching(/^retired:/), school_id: null,
    suspended_at: expect.any(String), session_epoch: 1,
  });
  expect(db.prepare("SELECT user_id FROM google_logins WHERE google_sub='one'").pluck().get()).toBe('two');
  expect(webgfaState(db, { trusted: true, user: web, origin: null })).toMatchObject({ kind: 'linked', userId: 'two' });
  expect(service.user('two').schoolId).toBe(school.id);
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('keeps direct message media, moderation records, replies and reactions when converting to saved messages', () => {
  db.exec(`
    INSERT INTO chat_threads VALUES('dm','one','two',2,'today','today');
    INSERT INTO chat_messages(seq,id,thread_id,sender_id,body,image,created_at,revision,reply_to_seq,original,deleted_at,deleted_by,deleted_rank)
      VALUES(9,'x','dm','one','','photo','today',1,NULL,NULL,NULL,NULL,NULL),
      (13,'y','dm','two','filtered','image','today',2,9,'original','today','support','admin');
    INSERT INTO chat_reactions VALUES(9,'two','👍');
    INSERT INTO reports(id,reporter_id,reported_id,reason,created_at,thread_id,evidence)
      VALUES('report','one','two','test','today','dm','[{"seq":1,"body":"pruned"},{"seq":13,"body":"original"}]');
  `);
  merge();
  expect(db.prepare('SELECT * FROM chat_group_messages ORDER BY seq').all()).toMatchObject([
    { seq: 1, image: 'photo', sender_id: 'two', group_id: 'dm' },
    { seq: 2, image: 'image', reply_to_seq: 1, original: 'original', deleted_by: 'support', deleted_rank: 'admin' },
  ]);
  expect(db.prepare('SELECT * FROM chat_group_reactions').all()).toEqual([{ message_seq: 1, user_id: 'two', emoji: '👍' }]);
  const report = db.prepare('SELECT * FROM reports').get() as { evidence: string };
  expect(report).toMatchObject({ thread_id: null, group_id: 'dm' });
  const [pruned, present] = JSON.parse(report.evidence);
  expect(pruned.seq).toBeGreaterThan(2);
  expect(present).toEqual({ seq: 2, body: 'original' });
  expect(db.pragma('foreign_key_check')).toEqual([]);
});
