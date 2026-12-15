import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ user: vi.fn(), open: vi.fn() }));
vi.mock('@/server/auth', () => ({ getUserId: mocks.user }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
vi.mock('@/server/service', () => ({ Service: class {} }));
vi.mock('@/server/schoology', () => ({ SchoologyService: class { openItem = mocks.open; } }));
import { GET } from './route';

beforeEach(() => { vi.clearAllMocks(); mocks.user.mockResolvedValue('account'); mocks.open.mockResolvedValue('https://fa.schoology.com/event/123'); });
it('redirects the signed-in account without caching its school', async () => {
  const response = await GET(new Request('https://quasar.example/api/schoology/open?item=%2Fevent%2F123&host=app.schoology.com'));
  expect(mocks.open).toHaveBeenCalledWith('account', '/event/123', 'app.schoology.com');
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('https://fa.schoology.com/event/123');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
});
it('requires a session and rejects cross-site navigation', async () => {
  mocks.user.mockResolvedValue(null);
  expect((await GET(new Request('https://quasar.example/api/schoology/open'))).status).toBe(401);
  expect((await GET(new Request('https://quasar.example/api/schoology/open', { headers: { 'sec-fetch-site': 'cross-site' } }))).status).toBe(403);
  expect(mocks.open).not.toHaveBeenCalled();
});
it('does not redirect rejected destinations', async () => {
  mocks.open.mockRejectedValue(new Error('Invalid item'));
  const response = await GET(new Request('https://quasar.example/api/schoology/open?item=invalid'));
  expect(response.status).toBe(400);
  expect(response.headers.has('location')).toBe(false);
});
