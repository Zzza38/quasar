import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from './db';
import { requestEmailCode, verifyEmailCode } from './email-signup';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('nodemailer', () => ({ createTransport: () => ({ sendMail }) }));
let db: Db;
const email = 'student@example.com';
beforeEach(() => {
  db = openDatabase(':memory:');
  vi.useFakeTimers();
  vi.stubEnv('NEXTAUTH_SECRET', 'test');
  vi.stubEnv('GMAIL_USER', 'test@example.com');
  vi.stubEnv('GMAIL_FROM', 'alias@example.com');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'test');
  vi.stubEnv('OWNER_EMAIL', 'owner@example.com');
  sendMail.mockReset();
});
afterEach(() => { db.close(); vi.useRealTimers(); vi.unstubAllEnvs(); });

async function request(input = { email }) {
  const response = await requestEmailCode(db, input);
  expect(response.status).toBe(200);
  const { text, to } = sendMail.mock.lastCall![0];
  expect(sendMail.mock.lastCall![0].from).toEqual({ name: "Quasar", address: "alias@example.com" });
  expect(to).toBe(input.email.trim().toLowerCase());
  return { ...input, challenge: response.challenge, code: text.match(/\d{6}/)[0] };
}

it('creates one account only after verification and allows repeat login without beta membership', async () => {
  const answer = await request({ email: ' Student@Example.com ' });
  expect(db.prepare('SELECT * FROM users').all()).toHaveLength(0);
  expect(verifyEmailCode(db, { ...answer, email: 'another@example.com' })).toBeNull();
  const user = verifyEmailCode(db, answer);
  expect(db.prepare('SELECT * FROM beta_members').all()).toHaveLength(0);
  expect(user).toMatchObject({ email, epoch: 0 });
  expect(verifyEmailCode(db, answer)).toBeNull();
  expect((await requestEmailCode(db, { email })).status).toBe(429);
  vi.advanceTimersByTime(61_000);
  expect(verifyEmailCode(db, await request({ email }))).toEqual(user);
  expect(db.prepare('SELECT * FROM users').all()).toHaveLength(1);
  db.prepare("UPDATE users SET suspended_at='now'").run();
  vi.advanceTimersByTime(61_000);
  expect(verifyEmailCode(db, await request())).toBe('Suspended');
});

it('invalidates replaced, exhausted and expired codes', async () => {
  const old = await request();
  vi.advanceTimersByTime(61_000);
  const answer = await request();
  expect(verifyEmailCode(db, old)).toBeNull();
  const wrong = answer.code === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i++) expect(verifyEmailCode(db, { ...answer, code: wrong })).toBeNull();
  expect(verifyEmailCode(db, answer)).toBeNull();
  vi.advanceTimersByTime(61_000);
  const expired = await request();
  vi.advanceTimersByTime(600_000);
  expect(verifyEmailCode(db, expired)).toBeNull();
});

it('reserves secondary Google addresses after a permanent merge', async () => {
  db.prepare("INSERT INTO users(id,google_sub,email,created_at) VALUES('one','google','primary@example.org','now')").run();
  db.prepare("INSERT INTO google_logins VALUES('second','one',?)").run(email);
  expect(verifyEmailCode(db, await request())).toBe('GoogleAccount');
  expect(db.prepare('SELECT * FROM users').all()).toHaveLength(1);
});

it('never converts Google accounts or admits the owner', async () => {
  db.prepare("INSERT INTO users(id,google_sub,email,created_at) VALUES('one','google',?,'now')").run(email);
  expect(verifyEmailCode(db, await request())).toBe('GoogleAccount');
  expect(verifyEmailCode(db, await request({ email: 'owner@example.com' }))).toBe('GoogleAccount');
  expect(db.prepare('SELECT * FROM beta_members').all()).toHaveLength(0);
});

it('rejects invalid addresses and allows retry after a delivery failure', async () => {
  expect((await requestEmailCode(db, { email: 'invalid' })).status).toBe(400);
  expect(sendMail).not.toHaveBeenCalled();
  sendMail.mockRejectedValueOnce(new Error('SMTP unavailable'));
  expect((await requestEmailCode(db, { email })).status).toBe(503);
  expect(verifyEmailCode(db, await request())).toMatchObject({ email });
});
