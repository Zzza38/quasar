import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { openDatabase, type Db } from './db';
import { alertOwner, INSTANCE_ROW_LIMIT, instanceAlertPayload, instancesHandler, isOurOrigin, listInstances, recordInstance, WindowLimiter } from './instances';
import { NotificationService } from './notifications';
import { isRealSite, REAL_SITE_HOST } from './real-site';
import { appRouter } from './router';
import { Service } from './service';

const route = vi.hoisted(() => ({ db: undefined as Db | undefined }));
vi.mock('@/server/db', async importOriginal => ({ ...await importOriginal<typeof import('./db')>(), getDb: () => route.db! }));

const databases: Db[] = [];
const database = () => { const db = openDatabase(':memory:'); databases.push(db); return db; };
afterEach(() => { for (const db of databases.splice(0)) db.close(); vi.unstubAllEnvs(); route.db = undefined; });

const SITE = 'https://getquasarapp.com';
const ping = (body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  new Request('https://getquasarapp.com/api/instances', { method, headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.5', ...headers }, body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
const valid = { url: 'https://copy.example.com', repo: 'https://github.com/someone/quasar', commit: 'a'.repeat(40), version: '0.1.0' };
function fixture(options: { now?: () => Date } = {}) {
  const db = database();
  const alert = vi.fn(async () => undefined);
  const POST = instancesHandler({ db: () => db, site: () => SITE, alert, now: options.now });
  return { db, alert, POST };
}
const rows = (db: Db) => db.prepare('SELECT origin, repo, commit_sha, version, pings, last_ip FROM instances ORDER BY origin').all();

describe('POST /api/instances', () => {
  it('stores a valid ping and answers 204', async () => {
    const f = fixture();
    const response = await f.POST(ping(valid));
    expect(response.status).toBe(204);
    expect(rows(f.db)).toEqual([{ origin: 'https://copy.example.com', repo: 'https://github.com/someone/quasar', commit_sha: 'a'.repeat(40), version: '0.1.0', pings: 1, last_ip: '203.0.113.5' }]);
  });

  it('accepts a ping with only a url, and falls back to X-Forwarded-For', async () => {
    const f = fixture();
    const request = new Request('https://getquasarapp.com/api/instances', { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }, body: JSON.stringify({ url: 'http://copy.example.net:8080' }) });
    expect((await f.POST(request)).status).toBe(204);
    expect(rows(f.db)).toEqual([expect.objectContaining({ origin: 'http://copy.example.net:8080', repo: null, commit_sha: null, last_ip: '198.51.100.7' })]);
  });

  it('refuses invalid pings with 400', async () => {
    const f = fixture();
    for (const body of [
      'not json', '', '[]', 'null', { url: 42 }, { url: 'ftp://copy.example.com' }, { url: 'https://copy.example.com/path' }, { url: 'https://copy.example.com/' }, { url: 'copy.example.com' },
      { url: `https://${'a'.repeat(300)}.com` }, { ...valid, repo: 'git@github.com:a/b.git' }, { ...valid, repo: 'https://user:token@github.com/a/b' },
      { ...valid, repo: 'https://github.com/a/b?token=x' }, { ...valid, commit: 'xyz' }, { ...valid, commit: 'a'.repeat(41) }, { ...valid, version: 'v'.repeat(41) },
    ]) {
      expect((await f.POST(ping(body))).status, JSON.stringify(body)).toBe(400);
    }
    expect((await f.POST(ping({ ...valid, filler: 'x'.repeat(5000) }))).status).toBe(400);
    expect(rows(f.db)).toEqual([]);
  });

  it('accepts a ping without a url, keyed by its repository or else its address', async () => {
    const f = fixture();
    expect((await f.POST(ping({ repo: valid.repo, commit: valid.commit }))).status).toBe(204);
    expect((await f.POST(ping({ url: null, version: '0.1.0' }, { 'cf-connecting-ip': '198.51.100.20' }))).status).toBe(204);
    expect(rows(f.db).map(row => (row as { origin: string }).origin)).toEqual(['unknown:198.51.100.20', 'unknown:https://github.com/someone/quasar']);
    const listed = listInstances(f.db, SITE);
    expect(listed.every(row => row.address === null && !row.ours)).toBe(true);
    expect(listed.find(row => row.key === 'unknown:198.51.100.20')).toMatchObject({ ip: '198.51.100.20', repo: null, version: '0.1.0' });
    await vi.waitFor(() => expect(f.alert).toHaveBeenCalledTimes(2));
    expect(f.alert).toHaveBeenCalledWith(f.db, { key: 'unknown:https://github.com/someone/quasar', address: null, repo: 'https://github.com/someone/quasar', ip: '203.0.113.5' });
    // A second url-less ping from the same repository counts on the same row and does not alert again.
    await f.POST(ping({ repo: valid.repo }, { 'cf-connecting-ip': '203.0.113.77' }));
    expect(listInstances(f.db, SITE).find(row => row.key === 'unknown:https://github.com/someone/quasar')).toMatchObject({ pings: 2, ip: '203.0.113.77' });
    expect(f.alert).toHaveBeenCalledTimes(2);
  });

  it('answers 405 to other methods on the real site', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://getquasarapp.com');
    const route = await import('@/app/api/instances/route');
    for (const handler of [route.GET, route.PUT, route.PATCH, route.DELETE]) {
      const response = await handler();
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
  });

  it('counts repeat pings on one row and keeps the newest details', async () => {
    let now = new Date('2026-12-01T10:00:00Z');
    const f = fixture({ now: () => now });
    await f.POST(ping(valid));
    now = new Date('2026-12-02T10:00:00Z');
    await f.POST(ping({ ...valid, commit: 'b'.repeat(40), version: '0.2.0' }, { 'cf-connecting-ip': '203.0.113.9' }));
    expect(rows(f.db)).toEqual([expect.objectContaining({ commit_sha: 'b'.repeat(40), version: '0.2.0', pings: 2, last_ip: '203.0.113.9' })]);
    expect(listInstances(f.db, SITE)).toEqual([expect.objectContaining({ firstSeen: '2026-12-01T10:00:00.000Z', lastSeen: '2026-12-02T10:00:00.000Z', pings: 2, ours: false })]);
  });

  it('rate-limits each address: extra pings still get 204 but are not stored', async () => {
    const f = fixture();
    for (let index = 0; index < 12; index++) expect((await f.POST(ping({ url: `https://copy${index}.example.com` }))).status).toBe(204);
    expect(rows(f.db)).toHaveLength(10);
    // Another address has its own allowance.
    await f.POST(ping({ url: 'https://other.example.com' }, { 'cf-connecting-ip': '203.0.113.6' }));
    expect(rows(f.db)).toHaveLength(11);
  });

  it('alerts once for a new origin that is not ours, and never for ours', async () => {
    const f = fixture();
    await f.POST(ping(valid));
    await f.POST(ping(valid));
    await f.POST(ping({ url: SITE }));
    await f.POST(ping({ url: 'https://www.getquasarapp.com' }));
    await f.POST(ping({ url: 'https://quasar.ziona.dev' }));
    await vi.waitFor(() => expect(f.alert).toHaveBeenCalledTimes(1));
    expect(f.alert).toHaveBeenCalledWith(f.db, { key: 'https://copy.example.com', address: 'https://copy.example.com', repo: 'https://github.com/someone/quasar', ip: '203.0.113.5' });
  });

  it('answers before the alert finishes', async () => {
    const db = database();
    let finish!: () => void;
    const alert = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const POST = instancesHandler({ db: () => db, site: () => SITE, alert });
    expect((await POST(ping(valid))).status).toBe(204);
    await vi.waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
    finish();
  });

  it('survives an alert that throws', async () => {
    const db = database();
    const POST = instancesHandler({ db: () => db, site: () => SITE, alert: () => { throw new Error('push down'); } });
    expect((await POST(ping(valid))).status).toBe(204);
  });
});

describe('storage', () => {
  it('keeps only the most recently seen origins', () => {
    const db = database();
    const start = Date.parse('2026-01-01T00:00:00Z');
    for (let index = 0; index < INSTANCE_ROW_LIMIT + 5; index++) recordInstance(db, { url: `https://copy${index}.example.com` }, { ip: null, now: new Date(start + index * 1000) });
    expect((db.prepare('SELECT count(*) AS n FROM instances').get() as { n: number }).n).toBe(INSTANCE_ROW_LIMIT);
    expect(db.prepare("SELECT 1 FROM instances WHERE origin='https://copy0.example.com'").get()).toBeUndefined();
    expect(db.prepare(`SELECT 1 FROM instances WHERE origin='https://copy${INSTANCE_ROW_LIMIT + 4}.example.com'`).get()).toBeTruthy();
    // A row seen again moves to the front and survives the next trim.
    recordInstance(db, { url: 'https://copy5.example.com' }, { ip: null, now: new Date(start + 10_000_000) });
    recordInstance(db, { url: 'https://new.example.com' }, { ip: null, now: new Date(start + 10_000_001) });
    expect(db.prepare("SELECT 1 FROM instances WHERE origin='https://copy5.example.com'").get()).toBeTruthy();
  });

  it('reports a first sighting as new and a repeat as not', () => {
    const db = database();
    expect(recordInstance(db, { url: 'https://copy.example.com' }, { ip: null }).isNew).toBe(true);
    expect(recordInstance(db, { url: 'https://copy.example.com' }, { ip: null }).isNew).toBe(false);
  });

  it('lists copies first, newest first, with ours marked last', () => {
    const db = database();
    recordInstance(db, { url: SITE }, { ip: null, now: new Date('2026-12-03T00:00:00Z') });
    recordInstance(db, { url: 'https://old.example.com' }, { ip: null, now: new Date('2026-12-01T00:00:00Z') });
    recordInstance(db, { url: 'https://new.example.com' }, { ip: null, now: new Date('2026-12-02T00:00:00Z') });
    expect(listInstances(db, SITE).map(row => [row.key, row.ours])).toEqual([['https://new.example.com', false], ['https://old.example.com', false], [SITE, true]]);
  });
});

describe('ours', () => {
  it('recognizes the live domain, www, the old domain and the server’s own NEXTAUTH_URL', () => {
    expect(isOurOrigin('https://getquasarapp.com', 'http://localhost:3000')).toBe(true);
    expect(isOurOrigin('https://www.getquasarapp.com', 'http://localhost:3000')).toBe(true);
    expect(isOurOrigin('https://quasar.ziona.dev', 'http://localhost:3000')).toBe(true);
    expect(isOurOrigin('https://staging.example.org', 'https://staging.example.org')).toBe(true);
    expect(isOurOrigin('https://getquasarapp.com.evil.example', SITE)).toBe(false);
    expect(isOurOrigin('https://copy.example.com', SITE)).toBe(false);
    expect(isOurOrigin('http://localhost:3000', 'http://localhost:3000')).toBe(false);
  });
});

describe('owner alert', () => {
  const vapid = { ...generateVAPIDKeys(), subject: 'mailto:owner@example.com' };
  const subscribe = (db: Db, id: string, email: string, sub = id) => {
    db.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?)').run(id, sub, email, new Date().toISOString());
    db.prepare('INSERT INTO push_subscriptions(id,owner_id,endpoint,p256dh,auth,created_at) VALUES(?,?,?,?,?,?)')
      .run(`sub-${id}`, id, `https://fcm.googleapis.com/fcm/send/${id}`, vapid.publicKey, Buffer.alloc(16, 1).toString('base64url'), new Date().toISOString());
  };

  const copy = { key: 'https://copy.example.com', address: 'https://copy.example.com', repo: null, ip: null };

  it('pushes the origin and repository to the owner’s browsers only', async () => {
    const db = database();
    subscribe(db, 'owner', 'Owner@Example.com');
    subscribe(db, 'member', 'member@example.com');
    const sendPush = vi.fn(async () => ({}));
    const sent = await alertOwner(db, { key: 'https://copy.example.com', address: 'https://copy.example.com', repo: 'https://github.com/someone/quasar', ip: null }, { notifications: new NotificationService(db, { vapid, sendPush }), ownerEmail: 'owner@example.com', ownerSub: '' });
    expect(sent).toBe(1);
    expect(sendPush).toHaveBeenCalledTimes(1);
    const [subscription, payload] = sendPush.mock.calls[0] as unknown as [{ endpoint: string }, string];
    expect(subscription.endpoint).toContain('/owner');
    expect(JSON.parse(payload)).toEqual({ kind: 'instance', tag: 'quasar-instance-https://copy.example.com', url: '/admin', body: 'https://copy.example.com · https://github.com/someone/quasar' });
  });

  it('requires the pinned Google ID when OWNER_GOOGLE_SUB is set', async () => {
    const db = database();
    subscribe(db, 'owner', 'owner@example.com', 'real-sub');
    const sendPush = vi.fn(async () => ({}));
    const notifications = new NotificationService(db, { vapid, sendPush });
    expect(await alertOwner(db, copy, { notifications, ownerEmail: 'owner@example.com', ownerSub: 'other-sub' })).toBe(0);
    expect(await alertOwner(db, copy, { notifications, ownerEmail: 'owner@example.com', ownerSub: 'real-sub' })).toBe(1);
  });

  it('skips quietly without VAPID, an owner, or an enrolled browser', async () => {
    const db = database();
    subscribe(db, 'owner', 'owner@example.com');
    const sendPush = vi.fn(async () => ({}));
    expect(await alertOwner(db, copy, { notifications: new NotificationService(db, { vapid: null, sendPush }), ownerEmail: 'owner@example.com' })).toBe(0);
    expect(await alertOwner(db, copy, { notifications: new NotificationService(db, { vapid, sendPush }), ownerEmail: '' })).toBe(0);
    db.prepare('DELETE FROM push_subscriptions').run();
    expect(await alertOwner(db, copy, { notifications: new NotificationService(db, { vapid, sendPush }), ownerEmail: 'owner@example.com' })).toBe(0);
    expect(sendPush).not.toHaveBeenCalled();
    // The default path reads VAPID from the environment; with none set it does nothing.
    vi.stubEnv('VAPID_PUBLIC_KEY', ''); vi.stubEnv('OWNER_EMAIL', 'owner@example.com');
    subscribe(db, 'owner2', 'owner@example.com');
    await expect(alertOwner(db, copy)).resolves.toBe(0);
  });

  it('removes a browser the push provider says is gone', async () => {
    const db = database();
    subscribe(db, 'owner', 'owner@example.com');
    const sendPush = vi.fn(async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); });
    expect(await alertOwner(db, copy, { notifications: new NotificationService(db, { vapid, sendPush }), ownerEmail: 'owner@example.com' })).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM push_subscriptions').get()).toEqual({ n: 0 });
  });

  it('caps alerts across all senders', () => {
    const limiter = new WindowLimiter(2, 1000);
    expect([limiter.allow('owner', 0), limiter.allow('owner', 1), limiter.allow('owner', 2), limiter.allow('owner', 1000)]).toEqual([true, true, false, true]);
  });

  it('keeps the payload to the address, repository or IP', () => {
    expect(JSON.parse(instanceAlertPayload(copy))).toEqual({ kind: 'instance', tag: 'quasar-instance-https://copy.example.com', url: '/admin', body: 'https://copy.example.com' });
    expect(JSON.parse(instanceAlertPayload({ key: 'unknown:https://github.com/a/b', address: null, repo: 'https://github.com/a/b', ip: '203.0.113.5' })).body).toBe('Address unknown · https://github.com/a/b');
    expect(JSON.parse(instanceAlertPayload({ key: 'unknown:203.0.113.5', address: null, repo: null, ip: '203.0.113.5' })).body).toBe('Address unknown · 203.0.113.5');
  });
});

describe('real site only', () => {
  const owner = (db: Db) => {
    const id = randomUUID();
    db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(id, id, 'owner@example.com', 'Owner', 'Owner Name', new Date().toISOString());
    return { id, caller: appRouter.createCaller({ service: new Service(db, 'owner@example.com'), userId: id, authAt: Date.now() }) };
  };

  it('knows the real site by its https origin on the one host', () => {
    expect(REAL_SITE_HOST).toBe('getquasarapp.com');
    expect(isRealSite('https://getquasarapp.com')).toBe(true);
    for (const origin of ['http://getquasarapp.com', 'https://www.getquasarapp.com', 'https://getquasarapp.com.evil.example', 'https://copy.example.com', 'http://localhost:3000', 'not a url']) expect(isRealSite(origin), origin).toBe(false);
  });

  it('answers 404 for every method on a copy and stores nothing', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://copy.example.com');
    route.db = database();
    const { GET, POST, PUT, PATCH, DELETE } = await import('@/app/api/instances/route');
    const notFound = expect.objectContaining({ digest: expect.stringMatching(/;404$/) });
    await expect(Promise.resolve().then(() => POST(ping(valid)))).rejects.toEqual(notFound);
    for (const handler of [GET, PUT, PATCH, DELETE]) expect(() => handler()).toThrow(expect.objectContaining({ digest: expect.stringMatching(/;404$/) }));
    expect(rows(route.db)).toEqual([]);
  });

  it('stores pings on the real site', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://getquasarapp.com');
    vi.stubEnv('VAPID_PUBLIC_KEY', '');
    route.db = database();
    const { POST } = await import('@/app/api/instances/route');
    expect((await POST(ping({ ...valid, url: 'https://route-test.example.com' }, { 'cf-connecting-ip': '203.0.113.200' }))).status).toBe(204);
    expect(rows(route.db)).toEqual([expect.objectContaining({ origin: 'https://route-test.example.com' })]);
  });

  it('refuses the owner’s list on a copy and serves it on the real site', async () => {
    const db = database();
    recordInstance(db, valid, { ip: '203.0.113.5' });
    const { caller } = owner(db);
    vi.stubEnv('NEXTAUTH_URL', 'https://copy.example.com');
    await expect(caller.admin.instances()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await caller.session())?.instanceWatch).toBe(false);
    vi.stubEnv('NEXTAUTH_URL', 'https://getquasarapp.com');
    expect(await caller.admin.instances()).toEqual([expect.objectContaining({ key: 'https://copy.example.com', address: 'https://copy.example.com', ip: '203.0.113.5', ours: false })]);
    expect((await caller.session())?.instanceWatch).toBe(true);
  });

  it('keeps the list owner-only and the tab flag off for everyone else', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://getquasarapp.com');
    const db = database();
    const id = randomUUID();
    db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(id, id, 'member@example.com', 'M', 'Member', new Date().toISOString());
    const caller = appRouter.createCaller({ service: new Service(db, 'owner@example.com'), userId: id, authAt: Date.now() });
    await expect(caller.admin.instances()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await caller.session())?.instanceWatch).toBe(false);
  });
});
