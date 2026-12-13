import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Session } from 'next-auth';
import { openDatabase, type Db } from '@/server/db';
const auth = vi.hoisted(() => ({ session: null as Session | null, db: undefined as Db | undefined }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => auth.session) }));
vi.mock('@/server/db', async importOriginal => ({ ...await importOriginal<typeof import('@/server/db')>(), getDb: () => auth.db! }));
import { GET, POST } from './route';
import { resetAnalyticsRateLimit } from '@/server/analytics';

beforeEach(() => {
  auth.db = openDatabase(':memory:');
  auth.db.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?)').run('alice', 'alice', 'alice@example.com', new Date().toISOString());
  auth.session = null;
  resetAnalyticsRateLimit();
});
afterEach(() => { auth.db?.close(); vi.restoreAllMocks(); });

const view = { t: 'view', page: 'home', entry: true, standalone: false };
const post = (body: unknown, headers: Record<string, string> = {}) => POST(new Request('http://localhost/api/analytics', {
  method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { 'content-type': 'text/plain;charset=UTF-8', 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36', ...headers },
}));
const views = () => auth.db!.prepare("SELECT key, sum(count) n FROM analytics_counts WHERE kind='view' GROUP BY key").all();

it('records a valid batch and answers 204', async () => {
  const response = await post({ events: [view] }, { origin: 'http://localhost' });
  expect(response.status).toBe(204);
  expect(views()).toEqual([{ key: 'landing', n: 1 }]);
  expect(auth.db!.prepare('SELECT count(*) n FROM analytics_visitors').get()).toEqual({ n: 1 });
});

it('records `home` as Today for a session and marks the account active', async () => {
  auth.session = { user: { id: 'alice' }, epoch: 0, authAt: Date.now(), expires: new Date(Date.now() + 86_400_000).toISOString() } as Session;
  expect((await post({ events: [view] })).status).toBe(204);
  expect(views()).toEqual([{ key: 'today', n: 1 }]);
  expect(auth.db!.prepare('SELECT user_id FROM analytics_active').all()).toEqual([{ user_id: 'alice' }]);
});

it('refuses another origin, cross-site requests and other methods', async () => {
  expect((await post({ events: [view] }, { origin: 'https://evil.example' })).status).toBe(403);
  expect((await post({ events: [view] }, { origin: 'null' })).status).toBe(403);
  expect((await post({ events: [view] }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  const response = GET();
  expect(response.status).toBe(405);
  expect(response.headers.get('allow')).toBe('POST');
  expect(views()).toEqual([]);
});

it('answers 400 for invalid input and 413 for an oversized body', async () => {
  expect((await post('not json')).status).toBe(400);
  expect((await post({ events: [] })).status).toBe(400);
  expect((await post({ events: [{ ...view, page: 'secret' }] })).status).toBe(400);
  expect((await post({ events: [{ ...view, url: 'https://getquasarapp.com/?q=1' }] })).status).toBe(400);
  expect((await post({ events: [view], padding: 'x'.repeat(17_000) })).status).toBe(413);
  expect(views()).toEqual([]);
});

it('drops events past the rate limit silently', async () => {
  const batch = { events: Array.from({ length: 25 }, () => view) };
  for (let index = 0; index < 5; index++) expect((await post(batch)).status).toBe(204);
  expect(views()).toEqual([{ key: 'landing', n: 120 }]);
  // Another visitor has their own allowance.
  expect((await post({ events: [view] }, { 'cf-connecting-ip': '198.51.100.3' })).status).toBe(204);
  expect(views()).toEqual([{ key: 'landing', n: 121 }]);
});
