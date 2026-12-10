import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { openDatabase, type Db } from './db';
import { Service } from './service';
import { appRouter } from './router';
import { addDays } from '@/lib/format';
import type { AnalyticsEvent } from '@/domain/analytics';
import {
  ANALYTICS_RETENTION_DAYS, allowEvents, analyticsDay, buildReport, clientIp, errorFingerprint, optedOut, parseUserAgent,
  recordActive, recordBatch, recordProcedure, referrerHost, resetAnalyticsRateLimit, sanitizeErrorMessage, sanitizeErrorSource,
} from './analytics';

// Wednesday 2026-12-09, noon in New York.
const NOW = new Date('2026-12-09T17:00:00Z');
const TODAY = '2026-12-09';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const WINDOWS_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let db: Db;
beforeEach(() => { db = openDatabase(':memory:'); resetAnalyticsRateLimit(); });
afterEach(() => db.close());

function user(id: string, createdAt: string, schoolId: string | null = null): string {
  db.prepare('INSERT INTO users(id,google_sub,email,school_id,created_at) VALUES(?,?,?,?,?)').run(id, id, `${id}@example.com`, schoolId, createdAt);
  return id;
}
function school(id: string, name: string): string {
  db.prepare("INSERT INTO schools(id,name,location,schedule,created_at) VALUES(?,?,'Boston, MA','{}',?)").run(id, name, NOW.toISOString());
  return id;
}
const visitor = { userId: null, ip: '203.0.113.9', userAgent: IPHONE, optOut: false, host: 'getquasarapp.com' };
const count = (sql: string, ...params: unknown[]) => (db.prepare(sql).get(...params) as { n: number }).n;

describe('recording and the report', () => {
  it('round-trips views, traffic, actions, errors and schools', () => {
    const hill = school(randomUUID(), 'Hill School');
    const alice = user(randomUUID(), '2026-12-08T15:00:00.000Z', hill);
    const bob = user(randomUUID(), '2026-11-01T15:00:00.000Z');
    recordBatch(db, [
      { t: 'view', page: 'home', entry: true, standalone: true, referrer: 'www.google.com' },
      { t: 'view', page: 'schedule', entry: false, standalone: true },
      { t: 'install' },
    ], { userId: alice, ip: '198.51.100.1', userAgent: WINDOWS_CHROME, optOut: false, host: 'getquasarapp.com' }, NOW);
    recordBatch(db, [{ t: 'view', page: 'home', entry: true, standalone: false, referrer: 'getquasarapp.com' }], visitor, NOW);
    recordProcedure(db, { userId: bob, path: 'tasks.save', type: 'mutation', ok: true }, NOW);
    recordProcedure(db, { userId: bob, path: 'chat.read', type: 'mutation', ok: true }, NOW);
    recordProcedure(db, { userId: bob, path: 'notifications.status', type: 'mutation', ok: true }, NOW);
    recordProcedure(db, { userId: bob, path: 'sync', type: 'mutation', ok: true, syncKind: 'task' }, NOW);
    recordProcedure(db, { userId: bob, path: 'workspace', type: 'query', ok: true }, NOW);

    const report = buildReport(db, 7, NOW);
    expect(report.range).toEqual({ days: 7, from: '2026-12-03', to: TODAY, timeZone: 'America/New_York' });
    expect(report.collectingSince).toBe(TODAY);
    expect(report.overview).toEqual({ dau: 2, wau: 2, mau: 2, accounts: 2, signups: 1, signupsPrevious: 0, active: 2, activePrevious: 0 });
    expect(report.daily).toHaveLength(7);
    expect(report.daily[0]).toEqual({ date: '2026-12-03', active: 0, signups: 0, visitors: 0, views: 0, errors: 0 });
    expect(report.daily.at(-2)).toMatchObject({ date: '2026-12-08', signups: 1 });
    expect(report.daily.at(-1)).toEqual({ date: TODAY, active: 2, signups: 0, visitors: 2, views: 3, errors: 0 });
    // `home` is Today for a session and the landing page without one.
    expect(report.pages).toEqual([
      { page: 'landing', views: 1, signedOut: 1 },
      { page: 'schedule', views: 1, signedOut: 0 },
      { page: 'today', views: 1, signedOut: 0 },
    ]);
    expect(report.actions).toEqual([{ key: 'sync.task', count: 1 }, { key: 'tasks.save', count: 1 }]);
    expect(report.traffic).toMatchObject({
      visitors: 2, views: 3, standalone: 1, browser: 1, installs: 1,
      referrers: [{ key: 'google.com', count: 1 }],
      devices: [{ key: 'desktop', count: 1 }, { key: 'mobile', count: 1 }],
      browsers: [{ key: 'Chrome', count: 1 }, { key: 'Safari', count: 1 }],
      os: [{ key: 'iOS', count: 1 }, { key: 'Windows', count: 1 }],
    });
    expect(report.schools).toEqual([
      { schoolId: hill, name: 'Hill School', accounts: 1, active: 1, signups: 1, views: 2 },
      { schoolId: null, name: 'No school', accounts: 1, active: 1, signups: 0, views: 0 },
    ]);
    expect(report.speed.map(vital => vital.name)).toEqual(['LCP', 'INP', 'CLS', 'FCP', 'TTFB']);
    expect(report.speed[0]).toEqual({ name: 'LCP', p75: null, samples: 0, good: 0, poor: 0, pages: [] });
  });

  it('never stores an address, a user agent or a referrer path', () => {
    recordBatch(db, [{ t: 'view', page: 'home', entry: true, standalone: false, referrer: 'news.example.org' }], visitor, NOW);
    const everything = JSON.stringify(['analytics_counts', 'analytics_visitors', 'analytics_active', 'analytics_errors'].map(table => db.prepare(`SELECT * FROM ${table}`).all()));
    expect(everything).not.toContain('203.0.113.9');
    expect(everything).not.toContain('iPhone OS');
    expect(count('SELECT count(*) n FROM analytics_visitors')).toBe(1);
  });

  it('counts the view but no visitor under Global Privacy Control or Do Not Track, or without an address', () => {
    recordBatch(db, [{ t: 'view', page: 'help', entry: true, standalone: false }], { ...visitor, optOut: true }, NOW);
    recordBatch(db, [{ t: 'view', page: 'help', entry: true, standalone: false }], { ...visitor, ip: null }, NOW);
    expect(count("SELECT sum(count) n FROM analytics_counts WHERE kind='view'")).toBe(2);
    expect(count('SELECT count(*) n FROM analytics_visitors')).toBe(0);
    expect(optedOut(new Headers({ 'sec-gpc': '1' }))).toBe(true);
    expect(optedOut(new Headers({ dnt: '1' }))).toBe(true);
    expect(optedOut(new Headers({ dnt: '0' }))).toBe(false);
  });

  it('hashes a signed-in visitor by account, once per day, with a salt that changes daily', () => {
    const alice = user(randomUUID(), NOW.toISOString());
    const view: AnalyticsEvent[] = [{ t: 'view', page: 'tasks', entry: true, standalone: false }];
    recordBatch(db, view, { ...visitor, userId: alice }, NOW);
    recordBatch(db, view, { ...visitor, userId: alice, ip: '192.0.2.44', userAgent: WINDOWS_CHROME }, NOW);
    expect(count('SELECT count(*) n FROM analytics_visitors')).toBe(1);
    const salt = db.prepare('SELECT salt FROM analytics_salt').get() as { salt: string };
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    recordBatch(db, view, { ...visitor, userId: alice }, tomorrow);
    const salts = db.prepare('SELECT day, salt FROM analytics_salt').all() as { day: string; salt: string }[];
    expect(salts).toHaveLength(1);
    expect(salts[0].day).toBe('2026-12-10');
    expect(salts[0].salt).not.toBe(salt.salt);
    const hashes = db.prepare('SELECT hash FROM analytics_visitors ORDER BY day').all() as { hash: string }[];
    expect(hashes[0].hash).not.toBe(hashes[1].hash);
  });

  it('marks an account active once per day and records its school', () => {
    const hill = school(randomUUID(), 'Hill School');
    const alice = user(randomUUID(), NOW.toISOString(), hill);
    recordActive(db, alice, NOW);
    db.prepare('DELETE FROM analytics_active').run();
    recordActive(db, alice, NOW); // remembered in memory: no second write today
    expect(count('SELECT count(*) n FROM analytics_active')).toBe(0);
    recordActive(db, alice, new Date(NOW.getTime() + 86_400_000));
    expect(db.prepare('SELECT day, school_id FROM analytics_active').all()).toEqual([{ day: '2026-12-10', school_id: hill }]);
    recordActive(db, 'no-such-account', NOW);
    expect(count('SELECT count(*) n FROM analytics_active')).toBe(1);
  });

  it('uses the calendar day in New York', () => {
    expect(analyticsDay(new Date('2026-12-10T04:30:00Z'))).toBe('2026-12-09');
    expect(analyticsDay(new Date('2026-12-10T05:30:00Z'))).toBe('2026-12-10');
    expect(analyticsDay(new Date('2026-07-01T03:30:00Z'))).toBe('2026-06-30');
  });

  it('never throws into the caller', () => {
    db.exec('DROP TABLE analytics_counts');
    expect(() => recordBatch(db, [{ t: 'view', page: 'help', entry: true, standalone: false }], visitor, NOW)).not.toThrow();
    expect(() => recordProcedure(db, { userId: null, path: 'tasks.save', type: 'mutation', ok: true }, NOW)).not.toThrow();
  });
});

describe('errors', () => {
  it('sanitizes messages and sources', () => {
    expect(sanitizeErrorMessage('Failed to fetch https://getquasarapp.com/api/x?token=abc#frag for jane.doe+1@school.org'))
      .toBe('Failed to fetch https://getquasarapp.com/api/x for <email>');
    expect(sanitizeErrorMessage('Task 3f2b8c1e-1d2a-4b3c-9d4e-5f6a7b8c9d0e   missing at /tasks?id=12&x=y, order 1234567'))
      .toBe('Task <id> missing at /tasks, order <n>');
    expect(sanitizeErrorMessage('Line 12 of 3')).toBe('Line 12 of 3');
    expect(sanitizeErrorSource('https://getquasarapp.com/_next/static/chunks/app.js?dpl=abc:10:5')).toBe('/_next/static/chunks/app.js:10:5');
    expect(sanitizeErrorSource('/_next/static/chunks/app.js#x:3')).toBe('/_next/static/chunks/app.js:3');
    expect(sanitizeErrorSource(undefined)).toBeNull();
  });

  it('groups by side, kind, message and file, keeping the latest source and every page', () => {
    const error = (message: string, source: string, page: 'tasks' | 'home', at: Date) =>
      recordBatch(db, [{ t: 'error', page, kind: 'error', message, source }], visitor, at);
    error('Cannot read properties of undefined (reading 3f2b8c1e-1d2a-4b3c-9d4e-5f6a7b8c9d0e)', '/_next/static/chunks/app.js:10:5', 'tasks', NOW);
    error('Cannot read properties of undefined (reading 11111111-2222-4333-8444-555555555555)', '/_next/static/chunks/app.js?v=2:12:7', 'home', new Date(NOW.getTime() + 60_000));
    error('Cannot read properties of undefined (reading x)', '/_next/static/chunks/other.js:1:1', 'tasks', NOW);
    recordBatch(db, [{ t: 'error', page: 'tasks', kind: 'rejection', message: 'Cannot read properties of undefined (reading x)', source: '/_next/static/chunks/other.js:1:1' }], visitor, NOW);
    const report = buildReport(db, 7, NOW);
    expect(report.errors).toMatchObject({ total: 4, client: 4, server: 0 });
    expect(report.errors.top).toHaveLength(3);
    expect(report.errors.top[0]).toMatchObject({
      side: 'client', kind: 'error', message: 'Cannot read properties of undefined (reading <id>)', count: 2,
      source: '/_next/static/chunks/app.js:12:7', pages: ['landing', 'tasks'],
      firstSeen: NOW.toISOString(), lastSeen: new Date(NOW.getTime() + 60_000).toISOString(),
    });
    expect(report.errors.top[0].fingerprint).toBe(errorFingerprint('client', 'error', 'Cannot read properties of undefined (reading <id>)', '/_next/static/chunks/app.js:1:1'));
    expect(report.daily.at(-1)?.errors).toBe(4);
  });

  it('records server faults as `path: CODE` and skips client error codes', () => {
    for (const code of ['UNAUTHORIZED', 'FORBIDDEN', 'BAD_REQUEST', 'NOT_FOUND', 'TOO_MANY_REQUESTS', 'CONFLICT', 'PRECONDITION_FAILED']) {
      recordProcedure(db, { userId: null, path: 'tasks.save', type: 'mutation', ok: false, code }, NOW);
    }
    expect(count('SELECT count(*) n FROM analytics_errors')).toBe(0);
    recordProcedure(db, { userId: null, path: 'tasks.save', type: 'mutation', ok: false, code: 'INTERNAL_SERVER_ERROR' }, NOW);
    recordProcedure(db, { userId: null, path: 'tasks.save', type: 'mutation', ok: false, code: 'INTERNAL_SERVER_ERROR' }, NOW);
    recordProcedure(db, { userId: null, path: 'workspace', type: 'query', ok: false, code: 'SERVICE_UNAVAILABLE' }, NOW);
    const report = buildReport(db, 7, NOW);
    expect(report.errors).toMatchObject({ total: 3, client: 0, server: 3 });
    expect(report.errors.top[0]).toMatchObject({ side: 'server', kind: 'trpc', message: 'tasks.save: INTERNAL_SERVER_ERROR', count: 2, source: null, pages: [] });
    expect(report.actions).toEqual([]);
  });
});

describe('speed', () => {
  it('reports p75 from the histogram and good / poor shares', () => {
    const vitals: AnalyticsEvent[] = [1000, 2000, 3000, 5000].map(value => ({ t: 'vital', page: 'tasks', name: 'LCP', value }));
    vitals.push({ t: 'vital', page: 'home', name: 'LCP', value: 1200 });
    vitals.push(...[0.02, 0.05, 0.3].map(value => ({ t: 'vital', page: 'schedule', name: 'CLS', value }) as AnalyticsEvent));
    recordBatch(db, vitals, visitor, NOW);
    const speed = buildReport(db, 7, NOW).speed;
    const lcp = speed.find(vital => vital.name === 'LCP')!;
    expect(lcp.samples).toBe(5);
    expect(lcp.good).toBeCloseTo(3 / 5);
    expect(lcp.poor).toBeCloseTo(1 / 5);
    // p75 of 1000, 1200, 2000, 3000, 5000 is the 4th sample (3000), within the bucket's 10%.
    expect(lcp.p75! / 3000).toBeGreaterThan(0.95);
    expect(lcp.p75! / 3000).toBeLessThan(1.05);
    expect(lcp.pages.map(page => [page.page, page.samples])).toEqual([['tasks', 4], ['landing', 1]]);
    expect(lcp.pages[0].p75 / 3000).toBeGreaterThan(0.95);
    const cls = speed.find(vital => vital.name === 'CLS')!;
    expect(cls).toMatchObject({ samples: 3 });
    expect(cls.good).toBeCloseTo(2 / 3);
    expect(cls.poor).toBeCloseTo(1 / 3);
    expect(cls.p75!).toBeGreaterThan(0.28);
    expect(cls.p75!).toBeLessThan(0.32);
    expect(speed.find(vital => vital.name === 'INP')).toEqual({ name: 'INP', p75: null, samples: 0, good: 0, poor: 0, pages: [] });
  });
});

describe('retention', () => {
  it('shares active per week after sign-up, null before collecting started and until a week ends', () => {
    // Cohort weeks start Monday. NOW is Wednesday 2026-12-09, so the week of 2026-11-30 is the last complete one.
    const early = ['2026-11-02T15:00:00.000Z', '2026-11-03T15:00:00.000Z'].map(at => user(randomUUID(), at));
    const late = user(randomUUID(), '2026-11-17T15:00:00.000Z');
    // Signed up 00:30 Monday New York time, which is still Sunday in UTC: it belongs to the week of 2026-11-23.
    const edge = user(randomUUID(), '2026-11-23T05:30:00.000Z');
    db.prepare("INSERT INTO analytics_meta(key, value) VALUES('collecting_since', '2026-11-12')").run();
    const active = (userId: string, day: string) => db.prepare('INSERT INTO analytics_active(day, user_id) VALUES(?,?)').run(day, userId);
    active(early[0], '2026-11-11'); // week 1 (Nov 9-15) starts before collecting: unknown
    active(early[0], '2026-11-18'); active(early[1], '2026-11-19'); // week 2: both
    active(early[1], '2026-11-25'); // week 3: one
    active(late, '2026-11-25'); active(late, '2026-12-02');
    active(edge, '2026-12-08'); // current week: not reported yet
    const retention = buildReport(db, 30, NOW).retention;
    expect(retention.map(cohort => [cohort.week, cohort.size])).toEqual([['2026-11-02', 2], ['2026-11-16', 1], ['2026-11-23', 1]]);
    expect(retention[0].weeks).toEqual([null, 1, 0.5, 0, null, null, null, null]);
    expect(retention[1].weeks).toEqual([1, 1, null, null, null, null, null, null]);
    expect(retention[2].weeks).toEqual([0, null, null, null, null, null, null, null]);
  });

  it('keeps the last 8 cohorts that have an account', () => {
    for (let week = 0; week < 10; week++) user(randomUUID(), `${addDays('2026-09-28', week * 7)}T15:00:00.000Z`);
    const retention = buildReport(db, 7, NOW).retention;
    expect(retention).toHaveLength(8);
    expect(retention[0].week).toBe('2026-10-12');
    expect(retention.at(-1)?.week).toBe('2026-11-30');
    expect(retention[0].weeks.every(value => value === null)).toBe(true); // nothing collected yet
  });
});

describe('purge', () => {
  it('deletes rows past each window once a day and keeps aggregate counts', () => {
    const day = (offset: number) => addDays(TODAY, offset);
    const { active, visitors, errors, vitals } = ANALYTICS_RETENTION_DAYS;
    expect({ active, visitors, errors, vitals }).toEqual({ active: 400, visitors: 90, errors: 180, vitals: 180 });
    for (const offset of [-active - 1, -active]) db.prepare('INSERT INTO analytics_active(day, user_id) VALUES(?, ?)').run(day(offset), `u${offset}`);
    for (const offset of [-visitors - 1, -visitors]) db.prepare('INSERT INTO analytics_visitors(day, hash) VALUES(?, ?)').run(day(offset), `h${offset}`);
    for (const offset of [-errors - 1, -errors]) db.prepare("INSERT INTO analytics_errors(day, fingerprint, page, side, kind, message, count, first_at, last_at) VALUES(?, 'f', '', 'server', 'trpc', 'x', 1, '', '')").run(day(offset));
    for (const offset of [-vitals - 1, -vitals]) db.prepare("INSERT INTO analytics_vitals(day, name, page, bucket, count) VALUES(?, 'LCP', 'tasks', 1, 1)").run(day(offset));
    db.prepare("INSERT INTO analytics_counts(day, kind, key, count) VALUES(?, 'view', 'tasks', 5)").run(day(-1000));
    db.prepare("INSERT INTO analytics_salt(day, salt) VALUES(?, 'old')").run(day(-1));
    recordProcedure(db, { userId: null, path: 'tasks.save', type: 'mutation', ok: true }, NOW);
    expect(db.prepare('SELECT day FROM analytics_active').all()).toEqual([{ day: day(-active) }]);
    expect(db.prepare('SELECT day FROM analytics_visitors').all()).toEqual([{ day: day(-visitors) }]);
    expect(db.prepare('SELECT day FROM analytics_errors').all()).toEqual([{ day: day(-errors) }]);
    expect(db.prepare('SELECT day FROM analytics_vitals').all()).toEqual([{ day: day(-vitals) }]);
    expect(count("SELECT count(*) n FROM analytics_counts WHERE kind='view'")).toBe(1);
    expect(count('SELECT count(*) n FROM analytics_salt')).toBe(0);
    // Once a day: rows inserted later today stay until tomorrow's first write.
    db.prepare('INSERT INTO analytics_visitors(day, hash) VALUES(?, ?)').run(day(-200), 'late');
    recordProcedure(db, { userId: null, path: 'tasks.save', type: 'mutation', ok: true }, NOW);
    expect(count("SELECT count(*) n FROM analytics_visitors WHERE hash='late'")).toBe(1);
    recordProcedure(db, { userId: null, path: 'tasks.save', type: 'mutation', ok: true }, new Date(NOW.getTime() + 86_400_000));
    expect(count("SELECT count(*) n FROM analytics_visitors WHERE hash='late'")).toBe(0);
  });
});

describe('request details', () => {
  it('limits each key to 120 events a minute', () => {
    const start = 1_000_000;
    expect(allowEvents('a', 100, start)).toBe(100);
    expect(allowEvents('a', 25, start + 1000)).toBe(20);
    expect(allowEvents('a', 5, start + 2000)).toBe(0);
    expect(allowEvents('b', 25, start + 2000)).toBe(25);
    expect(allowEvents('a', 25, start + 60_000)).toBe(25);
  });

  it('reads the device, browser and OS family from the user agent', () => {
    expect(parseUserAgent(IPHONE)).toEqual({ device: 'mobile', browser: 'Safari', os: 'iOS' });
    expect(parseUserAgent(WINDOWS_CHROME)).toEqual({ device: 'desktop', browser: 'Chrome', os: 'Windows' });
    expect(parseUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1')).toEqual({ device: 'tablet', browser: 'Chrome', os: 'iPadOS' });
    expect(parseUserAgent('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0 Mobile Safari/537.36')).toEqual({ device: 'mobile', browser: 'Samsung Internet', os: 'Android' });
    expect(parseUserAgent('Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36')).toEqual({ device: 'tablet', browser: 'Chrome', os: 'Android' });
    expect(parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0')).toEqual({ device: 'desktop', browser: 'Edge', os: 'Windows' });
    expect(parseUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:132.0) Gecko/20100101 Firefox/132.0')).toEqual({ device: 'desktop', browser: 'Firefox', os: 'macOS' });
    expect(parseUserAgent('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36')).toEqual({ device: 'desktop', browser: 'Chrome', os: 'ChromeOS' });
    expect(parseUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0')).toEqual({ device: 'desktop', browser: 'Firefox', os: 'Linux' });
    expect(parseUserAgent(null)).toEqual({ device: 'desktop', browser: 'Other', os: 'Other' });
  });

  it('ignores the site’s own hosts as referrers', () => {
    expect(referrerHost('www.google.com')).toBe('google.com');
    expect(referrerHost('getquasarapp.com')).toBeNull();
    expect(referrerHost('www.getquasarapp.com')).toBeNull();
    expect(referrerHost('quasar.ziona.dev')).toBeNull();
    expect(referrerHost('preview.example.net', 'preview.example.net:3003')).toBeNull();
    expect(referrerHost(undefined)).toBeNull();
  });

  it('reads the client address from Cloudflare, then the first forwarded entry', () => {
    expect(clientIp(new Headers({ 'cf-connecting-ip': '203.0.113.1', 'x-forwarded-for': '198.51.100.2' }))).toBe('203.0.113.1');
    expect(clientIp(new Headers({ 'x-forwarded-for': ' 198.51.100.2, 10.0.0.1' }))).toBe('198.51.100.2');
    expect(clientIp(new Headers())).toBeNull();
  });
});

describe('tRPC', () => {
  it('records activity, actions and server faults through the middleware, and serves the owner the report', async () => {
    const service = new Service(db, 'owner@example.com');
    const owner = randomUUID(), alice = randomUUID();
    db.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?)').run(owner, owner, 'owner@example.com', new Date().toISOString());
    user(alice, new Date().toISOString());
    const caller = appRouter.createCaller({ service, userId: alice });
    await caller.profile.nowCard({ accountId: alice, style: 'block' });
    await expect(caller.profile.nowCard({ accountId: owner, style: 'block' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    db.exec('ALTER TABLE users DROP COLUMN now_card');
    await expect(caller.profile.nowCard({ accountId: alice, style: 'block' })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    await expect(caller.admin.analytics.report({ days: 7 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const ownerCaller = appRouter.createCaller({ service, userId: owner, authAt: Date.now() });
    expect((await ownerCaller.admin.analytics.report({ days: 7 })).overview).toMatchObject({ dau: 1, accounts: 2 });
    // The owner counts as active once their first call has finished.
    const report = await ownerCaller.admin.analytics.report({ days: 7 });
    expect(report.overview).toMatchObject({ dau: 2, accounts: 2 });
    expect(report.actions).toEqual([{ key: 'profile.nowCard', count: 1 }]);
    expect(report.errors.top.map(error => error.message)).toEqual(['profile.nowCard: INTERNAL_SERVER_ERROR']);
    await expect(appRouter.createCaller({ service, userId: owner, authAt: Date.now() }).admin.analytics.report({ days: 14 as 7 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
