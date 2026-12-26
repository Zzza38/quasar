import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appleLogin, appleProvider } from './apple-login';
import { openDatabase, type Db } from './db';

let db: Db;
vi.mock('./db', async load => ({ ...await load<typeof import('./db')>(), getDb: () => db }));
const profile = { sub: 'apple-stable-subject', email: 'Student@example.org', email_verified: true };
beforeEach(() => {
  db = openDatabase(':memory:');
  vi.stubEnv('OWNER_EMAIL', 'owner@example.org');
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

it('requires both server credentials to offer Apple authorization', () => {
  vi.stubEnv('APPLE_CLIENT_ID', 'test');
  vi.stubEnv('APPLE_CLIENT_SECRET', '');
  expect(appleProvider()).toBeNull();
  vi.stubEnv('APPLE_CLIENT_SECRET', 'test');
  expect(appleProvider()?.id).toBe('apple');
});
it('keeps the same Apple subject on a restricted email account and respects suspension and revocation', () => {
  const first = appleLogin(db, profile);
  expect(first?.id).toBeTruthy();
  expect(db.prepare('SELECT google_sub FROM users').pluck().get()).toBe('email:apple:apple-stable-subject');
  db.exec('UPDATE users SET session_epoch=2');
  expect(appleLogin(db, { ...profile, email_verified: 'true' })).toEqual({ id: first?.id, epoch: 2 });
  expect(appleLogin(db, { ...profile, sub: 'another' })).toBeNull();
  expect(appleLogin(db, { ...profile, email: 'another@example.org' })).toBeNull();
  db.exec("UPDATE users SET suspended_at='today'");
  expect(appleLogin(db, profile)).toBeNull();
});
it('does not take over unverified, existing, owner or secondary accounts', () => {
  db.exec("INSERT INTO users(id,google_sub,email,created_at) VALUES('one','123','student@example.org','now'); INSERT INTO google_logins VALUES('456','one','other@example.org')");
  expect(appleLogin(db, { ...profile, email_verified: false, email: 'new@example.org' })).toBeNull();
  expect(appleLogin(db, { ...profile, email: 'Owner@example.org' })).toBeNull();
  expect(appleLogin(db, { ...profile, email: 'other@example.org' })).toBeNull();
  expect(appleLogin(db, profile)).toBeNull();
  expect(db.prepare('SELECT count(*) FROM users').pluck().get()).toBe(1);
});

it('maps Apple sign-in to the local user and never grants recent Google authentication', async () => {
  vi.stubEnv('APPLE_CLIENT_ID', 'test');
  vi.stubEnv('APPLE_CLIENT_SECRET', 'test');
  const { authOptions, authFromSession } = await import('./auth');
  const callbacks = authOptions.callbacks!;
  const user = { id: profile.sub, email: profile.email };
  const account = { provider: 'apple', type: 'oauth' as const, providerAccountId: profile.sub };
  expect(await callbacks.signIn!({ user, account, profile })).toBe(true);
  expect(user.id).toBe(db.prepare('SELECT id FROM users').pluck().get());
  const token = await callbacks.jwt!({ token: { authAt: Date.now() }, user, profile, account });
  expect(token).toMatchObject({ userId: user.id, epoch: 0, emailAuthAt: expect.any(Number) });
  expect(token.authAt).toBeUndefined();
  expect(authFromSession(db, { user, epoch: 0, authAt: null })).toEqual({ userId: user.id, authAt: null });
  db.exec('UPDATE users SET session_epoch = 1');
  expect(authFromSession(db, { user, epoch: 0, authAt: null }).userId).toBeNull();
});
