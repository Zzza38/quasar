import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const trpc = vi.hoisted(() => ({ fetchRequestHandler: vi.fn(async ({ req, endpoint }: { req: Request; endpoint: string }) => new Response(`${endpoint} ${await req.text()}`)) }));
vi.mock('@trpc/server/adapters/fetch', () => trpc);
vi.mock('@/server/router', () => ({ appRouter: {} }));
vi.mock('@/server/service', () => ({ Service: class {} }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
vi.mock('@/server/auth', () => ({ getAuth: async () => ({ userId: null, authAt: null }) }));
vi.mock('@/server/trpc-log', () => ({ logTrpcError: () => {} }));

const SECRET = 'c'.repeat(64);
const url = 'http://127.0.0.1:3013/tools/quasar/api/trpc/tasks.create';
const bridged = { 'x-webgfa-bridge': SECRET, 'x-webgfa-origin': 'https://webgfa.ziona.dev', origin: 'https://webgfa.ziona.dev', 'content-type': 'application/json' };
let POST: (req: Request) => Promise<Response>;

// The tool build inlines its base path; under test the same value comes from the environment before the import.
beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_QUASAR_BASE_PATH', '/tools/quasar');
  vi.stubEnv('WEBGFA_BRIDGE_SECRET', SECRET);
  vi.stubEnv('NEXTAUTH_URL', 'https://getquasarapp.com');
  vi.resetModules();
  ({ POST } = await import('./route'));
});
afterAll(() => vi.unstubAllEnvs());

describe('tRPC route in the WebGFA tool build', () => {
  it('accepts a mutation from WebGFA’s origin, with or without the base path in the address Next hands over', async () => {
    const res = await POST(new Request(url, { method: 'POST', headers: bridged, body: '{}' }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('/tools/quasar/api/trpc {}');
    const stripped = await POST(new Request('http://127.0.0.1:3013/api/trpc/tasks.create', { method: 'POST', headers: bridged, body: '{}' }));
    expect(await stripped.text()).toBe('/api/trpc {}');
  });

  it('refuses another origin, including the public site’s', async () => {
    for (const origin of ['https://evil.test', 'https://getquasarapp.com']) {
      expect((await POST(new Request(url, { method: 'POST', headers: { ...bridged, origin }, body: '{}' }))).status).toBe(403);
    }
  });

  it('believes x-webgfa-origin only when the bridge secret matched', async () => {
    const forged = { ...bridged, 'x-webgfa-bridge': 'wrong', 'x-webgfa-origin': 'https://evil.test', origin: 'https://evil.test' };
    expect((await POST(new Request(url, { method: 'POST', headers: forged, body: '{}' }))).status).toBe(403);
    const { 'x-webgfa-bridge': _, ...unbridged } = bridged;
    expect((await POST(new Request(url, { method: 'POST', headers: unbridged, body: '{}' }))).status).toBe(403);
  });
});
