import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from './db';
import { issueGoogleCode, LinkIssue } from './account-links';
import { mergeVerifiedGoogle } from './account-merge';
import { attachGoogleLogin, authFromBridge, createWebgfaAccount } from './webgfa';
import { authFromSession } from './auth';

let db: Db;
const web = { id: randomUUID(), username: 'student', email: 'school@example.org', emailVerified: true, session: 'a'.repeat(64) };
const google = 'second@example.org';
let first: string;
const code = () => issueGoogleCode(db, 'second', Date.now()).code;
const merge = (proof: string) => mergeVerifiedGoogle(db, first, web, proof, google);
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

beforeEach(() => {
  db = openDatabase(':memory:');
  first = createWebgfaAccount(db, web).userId;
  db.prepare("INSERT INTO users(id,google_sub,email,created_at) VALUES('second','222',?,'today')").run(google);
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

it('preserves a populated WebGFA profile and an additional verified sign-in when Google has no setup', () => {
  db.prepare("UPDATE users SET display_name='Name', full_name='Full name', now_card=1, chat_push=0 WHERE id=?").run(first);
  const proof = code();
  merge(proof);
  expect(db.prepare('SELECT id,google_sub,display_name,full_name,now_card,chat_push,avatar_version FROM users').all())
    .toEqual([{ id: 'second', google_sub: '222', display_name: 'Name', full_name: 'Full name', now_card: 1, chat_push: 0, avatar_version: 0 }]);
  expect(authFromBridge(db, { trusted: true, origin: null, user: web }).userId).toBe('second');
  attachGoogleLogin(db, '111', web.email);
  expect(db.prepare('SELECT * FROM google_logins').all()).toEqual([{ google_sub: '111', user_id: 'second', email: web.email }]);
  expect(db.prepare('SELECT * FROM account_pairs').all()).toHaveLength(0);
  expect(db.prepare('SELECT * FROM workspace_choices').all()).toHaveLength(0);
  expect(db.prepare('SELECT * FROM google_pair_codes').all()).toHaveLength(0);
  expect(() => merge(proof)).toThrow(LinkIssue);
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('keeps Google defaults when both are populated, carries prior aliases, and refuses elevated aliases', () => {
  attachGoogleLogin(db, '111', web.email);
  db.prepare("INSERT INTO google_logins VALUES('333',?,'third@example.org')").run(first);
  db.prepare("UPDATE users SET display_name='First',now_card=1 WHERE id=?").run(first);
  db.prepare("UPDATE users SET display_name='Second' WHERE id='second'").run();
  merge(code());
  expect(db.prepare('SELECT id,display_name,now_card FROM users').all()).toEqual([{ id: 'second', display_name: 'Second', now_card: 2 }]);
  expect(db.prepare('SELECT google_sub FROM google_logins WHERE user_id=? ORDER BY google_sub').pluck().all('second')).toEqual(['111','333']);
  const login = (sub: string) => authFromSession(db, { user: { id: 'second' }, epoch: 1, googleProof: hash(sub) });
  expect(login('111').userId).toBe('second');
  db.exec("INSERT INTO staff_roles(user_id,role,granted_at) VALUES('second','support','today')");
  expect(login('111').userId).toBeNull();
  expect(login('222').userId).toBe('second');
});

it('rejects legacy pairing codes, changed signup mailboxes and stale or unverified WebGFA sessions', () => {
  db.prepare("INSERT INTO google_pair_codes VALUES(?,'second',0,?)").run(hash('legacy'), Date.now()+600000);
  expect(() => merge('legacy')).toThrow(/old connection flow/);
  const proof = code();
  for (const change of [{ id: randomUUID() }, { email: 'changed@example.org' }, { emailVerified: false }])
    expect(() => mergeVerifiedGoogle(db, first, { ...web, ...change }, proof, google)).toThrow(LinkIssue);
  db.exec("UPDATE verified_webgfa_signups SET email='prior@example.org'");
  expect(() => merge(proof)).toThrow(LinkIssue);
  expect(db.prepare('SELECT count(*) FROM users').pluck().get()).toBe(2);
});

it.each(['incompatible integrations', 'protected alias', 'late failure'])('rolls back the entire merge on %s', reason => {
  const proof = code();
  if (reason === 'incompatible integrations')
    db.prepare("INSERT INTO billing_customers VALUES(?,'one','today'),('second','two','today')").run(first);
  if (reason === 'protected alias') {
    db.prepare("INSERT INTO google_logins VALUES('333',?,'third@example.org')").run(first);
    vi.stubEnv('OWNER_GOOGLE_SUB', '333');
  }
  if (reason === 'late failure') db.exec("CREATE TRIGGER stop BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT,'stop'); END");
  const before = db.prepare('SELECT * FROM users ORDER BY id').all();
  expect(() => merge(proof)).toThrow(LinkIssue);
  expect(db.prepare('SELECT * FROM users ORDER BY id').all()).toEqual(before);
  expect(db.prepare('SELECT user_id FROM webgfa_accounts').pluck().get()).toBe(first);
  expect(db.prepare('SELECT count(*) FROM account_pairs').pluck().get()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM workspace_choices').pluck().get()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM google_pair_codes').pluck().get()).toBe(1);
});
