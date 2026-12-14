import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '@/server/db';
import { createWebgfaAccount } from '@/server/webgfa';
import { issueGoogleCode } from '@/server/account-links';
import { POST } from './route';

const headers = vi.hoisted(() => new Headers());
vi.mock('next/headers', () => ({ headers: async () => headers }));
vi.mock('@/lib/base-path', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/base-path')>(), IN_WEBGFA: true,
}));
let db: Db;
vi.mock('@/server/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/db')>(), getDb: () => db,
}));

const origin = 'https://webgfa.example.org';
const member = { id: '750b05e1-2473-4dc4-ac54-4734b6acf706', username: 'Student', email: 'student@example.org',
  session: 'b'.repeat(64), signedAt: Date.now() };
const post = (data: object, from = origin) => POST(new Request(origin + '/tools/quasar/api/account-link', {
  method: 'POST', headers: new Headers([...headers, ['origin', from], ['content-type', 'application/json']]),
  body: JSON.stringify(data),
}));

beforeEach(() => {
  db = openDatabase(':memory:');
  vi.stubEnv('WEBGFA_BRIDGE_SECRET', 'a'.repeat(64));
  headers.set('x-webgfa-bridge', 'a'.repeat(64));
  headers.set('x-webgfa-origin', origin);
  headers.set('x-webgfa-user', Buffer.from(JSON.stringify(member)).toString('base64url'));
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

it('accepts proof only through the bridge and only for the displayed account', async () => {
  const { userId } = createWebgfaAccount(db, member);
  db.exec("INSERT INTO users(id,google_sub,email,created_at) VALUES('second','123','other@example.org','today')");
  const proof = issueGoogleCode(db, 'second', Date.now());
  const data = { action: 'connect', current: userId, emailVerified: true, ...proof };
  expect((await post(data)).status).toBe(403);
  headers.set('x-webgfa-user', Buffer.from(JSON.stringify({ ...member, emailVerified: true })).toString('base64url'));
  expect((await post(data, 'https://other.example.org')).status).toBe(403);
  expect((await post({ ...data, current: 'second' })).status).toBe(409);
  expect((await post({ action: 'issue' })).ok).toBe(false);
  expect((await post(data)).status).toBe(200);
  expect((await post(data)).status).toBe(409);
  expect((await (await post({ action: 'status' })).json()).choices).toHaveLength(2);
  expect((await post({ action: 'switch', current: userId, target: 'second' })).status).toBe(200);
  expect((await (await post({ action: 'status' })).json()).current).toBe('second');
});

it('requires a current preview for the selected workspace and rejects replay', async () => {
  const { userId: current } = createWebgfaAccount(db, member);
  headers.set('x-webgfa-user', Buffer.from(JSON.stringify({ ...member, emailVerified: true })).toString('base64url'));
  db.exec("INSERT INTO users(id,google_sub,email,created_at) VALUES('second','123','other@example.org','today')");
  const proof = issueGoogleCode(db, 'second', Date.now());
  expect((await post({ action: 'connect', current, ...proof })).ok).toBe(true);
  db.prepare("INSERT INTO entities VALUES('second','task','task',1,?,0)").run(JSON.stringify({
    title: 'Read', completed: false, classId: null, notes: '', dueDate: null, dueTime: null,
  }));
  const plan = await (await post({ action: 'preview', current })).json();
  expect(plan).toMatchObject({ tasks: 1, from: proof.email, into: member.email });
  const data = { action: 'merge', current };
  expect((await post(data)).status).toBe(400);
  expect((await post({ ...data, token: 'wrong' })).status).toBe(409);
  expect((await post({ ...data, token: plan.token })).ok).toBe(true);
  expect((await post({ ...data, token: plan.token })).status).toBe(409);
  expect(await (await post({ action: 'status' })).json()).toMatchObject({ current, paired: false, choices: [], logins: [proof.email] });
});

it('resolves both verified Google subjects and WebGFA to one profile after merging', async () => {
  db.exec(`INSERT INTO users(id,google_sub,email,created_at) VALUES
    ('main','100','student@example.org','today'),('second','200','other@example.org','today')`);
  const verified = { ...member, emailVerified: true };
  createWebgfaAccount(db, verified);
  headers.set('x-webgfa-user', Buffer.from(JSON.stringify(verified)).toString('base64url'));
  const proof = issueGoogleCode(db, 'second', Date.now());
  await post({ action: 'connect', current: 'main', ...proof });
  await post({ action: 'switch', current: 'main', target: 'second' });
  const { token } = await (await post({ action: 'preview', current: 'second' })).json();
  expect((await post({ action: 'merge', current: 'second', token })).ok).toBe(true);
  const { authOptions } = await import('@/server/auth');
  const jwt = authOptions.callbacks!.jwt!;
  for (const [sub,email] of [['100',member.email],['200',proof.email]]) {
    const result = await jwt({ token: {}, account: { provider: 'google', type: 'oauth', providerAccountId: sub },
      user: { id: sub }, profile: { sub, email, email_verified: true } } as Parameters<typeof jwt>[0]);
    expect(result.userId).toBe('second');
  }
  expect(db.prepare('SELECT id,email FROM users').all()).toEqual([{ id: 'second', email: proof.email }]);
  expect(await (await post({ action: 'status' })).json()).toMatchObject({ current: 'second', paired: false, choices: [] });
});

it('remembers a verified WebGFA address when its first Google sign-in follows the merge', async () => {
  const verified = { ...member, emailVerified: true };
  const { userId: current } = createWebgfaAccount(db, verified);
  headers.set('x-webgfa-user', Buffer.from(JSON.stringify(verified)).toString('base64url'));
  db.exec("INSERT INTO users(id,google_sub,email,created_at) VALUES('second','200','other@example.org','today')");
  const proof = issueGoogleCode(db, 'second', Date.now());
  await post({ action: 'connect', current, ...proof });
  await post({ action: 'switch', current, target: 'second' });
  const { token } = await (await post({ action: 'preview', current: 'second' })).json();
  expect((await post({ action: 'merge', current: 'second', token })).ok).toBe(true);
  const { authOptions } = await import('@/server/auth');
  const jwt = authOptions.callbacks!.jwt!;
  const result = await jwt({ token: {}, account: { provider: 'google', type: 'oauth', providerAccountId: '100' },
    user: { id: '100' }, profile: { sub: '100', email: member.email, email_verified: true } } as Parameters<typeof jwt>[0]);
  expect(result.userId).toBe('second');
  expect(db.prepare('SELECT id FROM users').all()).toEqual([{ id: 'second' }]);
});
