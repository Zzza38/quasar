import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '@/server/db';
import { GET, POST } from './route';

const requestHeaders = vi.hoisted(() => new Headers());
vi.mock('next/headers', () => ({ headers: async () => requestHeaders }));
vi.mock('@/lib/base-path', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/base-path')>(), IN_WEBGFA: true,
}));
let db: Db;
vi.mock('@/server/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/server/db')>(), getDb: () => db,
}));

const origin = 'https://webgfa.example.org';
const url = origin + '/tools/quasar/api/webgfa';
const member = { id: '750b05e1-2473-4dc4-ac54-4734b6acf706', username: 'Student', email: 'Student@example.org' };
const post = (from = origin) => POST(new Request(url, {
  method: 'POST', headers: { origin: from, 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'create', email: 'other@example.org' }),
}));

beforeEach(() => {
  db = openDatabase(':memory:');
  vi.stubEnv('WEBGFA_BRIDGE_SECRET', 'a'.repeat(64));
  requestHeaders.set('x-webgfa-bridge', 'a'.repeat(64));
  requestHeaders.set('x-webgfa-origin', origin);
  requestHeaders.set('x-webgfa-user', Buffer.from(JSON.stringify(member)).toString('base64url'));
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

it('creates only on a same-origin POST and takes the signup email from WebGFA', async () => {
  expect(await (await GET(new Request(url))).json()).toMatchObject({ status: 'new' });
  expect((await post('https://other.example.org')).status).toBe(403);
  expect(db.prepare('SELECT id FROM users').all()).toEqual([]);
  const responses = await Promise.all([post(), post()]);
  for (const response of responses) expect(await response.json()).toEqual({ status: 'linked' });
  expect(db.prepare('SELECT signup_email FROM webgfa_accounts').all()).toEqual([{ signup_email: 'student@example.org' }]);
  expect(db.prepare('SELECT id FROM users').all()).toHaveLength(1);
});

it('refuses missing sessions and invalid bridge credentials', async () => {
  requestHeaders.delete('x-webgfa-user');
  expect((await post()).status).toBe(401);
  requestHeaders.delete('x-webgfa-bridge');
  expect((await post()).status).toBe(403);
  expect(db.prepare('SELECT id FROM users').all()).toEqual([]);
});
