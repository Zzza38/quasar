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
