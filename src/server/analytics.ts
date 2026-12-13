import { createHash, randomBytes } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import {
  ANALYTICS_TIME_ZONE, VITAL_NAMES, VITAL_THRESHOLDS,
  type AnalyticsEvent, type AnalyticsRange, type AnalyticsReport, type Breakdown, type StoredAnalyticsPage, type VitalName,
} from '@/domain/analytics';
import { addDays, weekdayOf } from '@/lib/format';
import type { Db } from './db';
import { siteOrigin } from './site';

/**
 * Site analytics: recording (from POST /api/analytics and the tRPC middleware) and the owner's report
 * (admin.analytics.report). Tables and privacy rules are described at analyticsTables in src/server/db.ts.
 * Recording never throws into its caller: a failure is logged once per kind and dropped.
 */

/** How long rows are kept, in days. The help page promises these numbers. Aggregate counts are kept for good. */
export const ANALYTICS_RETENTION_DAYS = {
  /** "Account was active that day" rows (active-user counts and retention). */
  active: 400,
  /** Daily visitor hashes. */
  visitors: 90,
  /** Grouped error reports. */
  errors: 180,
  /** Core Web Vitals histograms. */
  vitals: 180,
} as const;
/** Events one visitor or session may send per minute; the rest are dropped silently. */
export const ANALYTICS_RATE_LIMIT = { events: 120, windowMs: 60_000 } as const;
/**
 * Mutations that clients send on their own (read receipts, typing indicators, the reminders status check, and the
 * background publish of new class names to the school directory in src/components/directory-links.ts), so they say
 * nothing about what people do. Any path whose last segment is listed counts as automatic, in every chat.
 */
export const AUTOMATIC_ACTION_SEGMENTS = ['read', 'typing'] as const;
export const AUTOMATIC_ACTIONS = ['notifications.status', 'directory.publish'] as const;
/** tRPC codes that mean the server failed. Everything else (UNAUTHORIZED, BAD_REQUEST, CONFLICT, …) is the client's. */
export const SERVER_FAULT_CODES = ['INTERNAL_SERVER_ERROR', 'NOT_IMPLEMENTED', 'BAD_GATEWAY', 'SERVICE_UNAVAILABLE', 'GATEWAY_TIMEOUT'] as const;
/** analytics_counts.school_id on a view from an account without a school. */
const NO_SCHOOL = 'none';
/** Hosts that are this site, so they never show up as referrers. */
const OWN_HOSTS = ['getquasarapp.com', 'quasar.ziona.dev', 'localhost', '127.0.0.1'];
/** Vital histogram bucket b ≥ 1 covers [R^(b-1), R^b) in stored units; bucket 0 covers [0, 1). */
const BUCKET_RATIO = 1.1;
const MAX_BUCKET = 250;
/** CLS is stored ×1000 so the histogram has resolution below 1. */
const CLS_SCALE = 1000;
const TOP_ERRORS = 25;
const TOP_REFERRERS = 50;
const RETENTION_COHORTS = 8;
const RETENTION_WEEKS = 8;

// ---------------------------------------------------------------------------------------------------------------
// Time

const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: ANALYTICS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
/** YYYY-MM-DD of an instant in ANALYTICS_TIME_ZONE. */
export function analyticsDay(now: Date = new Date()): string {
  const parts = Object.fromEntries(dayFormat.formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
/** The instant a zone day starts, as `toISOString()` text so it compares with users.created_at. */
function dayStartIso(day: string): string {
  const ms = Temporal.PlainDate.from(day).toZonedDateTime({ timeZone: ANALYTICS_TIME_ZONE }).epochMilliseconds;
  return new Date(ms).toISOString();
}
/** The zone day of a `YYYY-MM-DDTHH` hour prefix (zone offsets are whole hours, so the hour decides the day). */
function hourDay(hour: string): string | null {
  const ms = Date.parse(`${hour.replace(' ', 'T')}:00:00Z`);
  return Number.isFinite(ms) ? analyticsDay(new Date(ms)) : null;
}
const mondayOf = (day: string) => addDays(day, 1 - weekdayOf(day));

// ---------------------------------------------------------------------------------------------------------------
// Per-process state: the accounts already marked active today, the daily purge, today's salt.

interface State { day: string; active: Set<string>; purged: string | null; salt: { day: string; value: string } | null }
const states = new WeakMap<Db, State>();
function state(db: Db, day: string): State {
  let current = states.get(db);
  if (!current) { current = { day, active: new Set(), purged: null, salt: null }; states.set(db, current); }
  if (current.day !== day) { current.day = day; current.active = new Set(); }
  return current;
}
const logged = new Set<string>();
function fail(where: string, error: unknown): void {
  if (logged.has(where)) return;
  logged.add(where);
  console.error(`analytics: ${where} failed (further failures there are not logged): ${error instanceof Error ? error.message : String(error)}`);
}

/** Runs once per process and day before the first write: records when collecting started and deletes expired rows. */
function maintain(db: Db, day: string): void {
  const current = state(db, day);
  if (current.purged === day) return;
  current.purged = day;
  try {
    db.transaction(() => {
      db.prepare("INSERT OR IGNORE INTO analytics_meta(key, value) VALUES('collecting_since', ?)").run(day);
      db.prepare('DELETE FROM analytics_active WHERE day < ?').run(addDays(day, -ANALYTICS_RETENTION_DAYS.active));
      db.prepare('DELETE FROM analytics_visitors WHERE day < ?').run(addDays(day, -ANALYTICS_RETENTION_DAYS.visitors));
      db.prepare('DELETE FROM analytics_errors WHERE day < ?').run(addDays(day, -ANALYTICS_RETENTION_DAYS.errors));
      db.prepare('DELETE FROM analytics_vitals WHERE day < ?').run(addDays(day, -ANALYTICS_RETENTION_DAYS.vitals));
      db.prepare('DELETE FROM analytics_salt WHERE day <> ?').run(day);
    }).immediate();
  } catch (error) { fail('purge', error); }
}
/** Today's salt. Yesterday's is deleted, so today's hashes cannot be matched with any other day's. */
function saltFor(db: Db, day: string): string {
  const current = state(db, day);
  if (current.salt?.day === day) return current.salt.value;
  db.prepare('INSERT OR IGNORE INTO analytics_salt(day, salt) VALUES(?, ?)').run(day, randomBytes(32).toString('hex'));
  db.prepare('DELETE FROM analytics_salt WHERE day <> ?').run(day);
  const value = (db.prepare('SELECT salt FROM analytics_salt WHERE day=?').get(day) as { salt: string }).salt;
  current.salt = { day, value };
  return value;
}

// ---------------------------------------------------------------------------------------------------------------
// Request details

/** The visitor's address: Cloudflare's CF-Connecting-IP, else the first X-Forwarded-For entry. Used for hashing only. */
export function clientIp(headers: Headers): string | null {
  const ip = headers.get('cf-connecting-ip')?.trim() || headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return ip ? ip.slice(0, 64) : null;
}
/** True when the browser asks not to be tracked (Global Privacy Control or Do Not Track). */
export function optedOut(headers: Headers): boolean {
  return headers.get('sec-gpc')?.trim() === '1' || headers.get('dnt')?.trim() === '1';
}
export interface UserAgentInfo { device: 'mobile' | 'tablet' | 'desktop'; browser: string; os: string }
/** A deliberately small user-agent reader: the device class, browser family and OS family, nothing finer. */
export function parseUserAgent(userAgent: string | null): UserAgentInfo {
  const ua = userAgent ?? '';
  let os = 'Other';
  if (/iPad/.test(ua)) os = 'iPadOS';
  else if (/iPhone|iPod/.test(ua)) os = 'iOS';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/.test(ua)) os = 'macOS';
  else if (/Linux|X11/.test(ua)) os = 'Linux';
  let browser = 'Other';
  if (/SamsungBrowser\//.test(ua)) browser = 'Samsung Internet';
  else if (/Edg(e|A|iOS)?\//.test(ua)) browser = 'Edge';
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = 'Firefox';
  else if (/OPR\/|Opera|YaBrowser\/|HeadlessChrome/.test(ua)) browser = 'Other';
  else if (/CriOS\/|Chrome\/|Chromium\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = 'Safari';
  else if ((os === 'iOS' || os === 'iPadOS') && /AppleWebKit/.test(ua) && !/GSA\/|FBAN|FBAV|Instagram/.test(ua)) browser = 'Safari';
  const device = os === 'iPadOS' || (os === 'Android' && !/Mobile/.test(ua)) || /Tablet/.test(ua) ? 'tablet'
    : os === 'iOS' || os === 'Android' || /Mobi/.test(ua) ? 'mobile' : 'desktop';
  return { device, browser, os };
}
/** The referrer to count: a lowercase hostname without `www.`, or null for this site's own hosts. */
export function referrerHost(referrer: string | undefined, requestHost?: string | null): string | null {
  if (!referrer) return null;
  const host = referrer.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!host) return null;
  const own = new Set(OWN_HOSTS);
  try { own.add(new URL(siteOrigin()).hostname.replace(/^www\./, '')); } catch { /* siteOrigin always parses */ }
  if (requestHost) own.add(requestHost.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, ''));
  return own.has(host) ? null : host;
}

// ---------------------------------------------------------------------------------------------------------------
// Errors

const URL_PATTERN = /\b(?:https?|wss?|blob|file|webpack|chrome-extension|moz-extension|safari-web-extension):\/\/[^\s'"<>(),;]+/gi;
/**
 * An error message safe to store: query strings and fragments are cut from URLs and paths, and emails, UUIDs and runs
 * of 5 or more digits become placeholders. Whitespace is collapsed and the result capped at 300 characters.
 */
export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(URL_PATTERN, url => url.replace(/[?#].*$/, ''))
    .replace(/(\/[\w.~%@+-]*)[?#][^\s'"<>(),;]*/g, '$1')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\d{5,}/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}
/** A script source safe to store: a path (origin, query and fragment removed) with its line and column. */
export function sanitizeErrorSource(source: string | undefined): string | null {
  if (!source) return null;
  const trimmed = source.trim().replace(/\s+/g, '');
  const position = trimmed.match(/(:\d+){1,2}$/)?.[0] ?? '';
  let path = trimmed.slice(0, trimmed.length - position.length);
  try { if (/^[a-z][\w+.-]*:\/\//i.test(path)) path = new URL(path).pathname; } catch { /* keep as given */ }
  path = path.replace(/[?#].*$/, '');
  return path ? (path + position).slice(0, 200) : null;
}
/** Groups reports of the same error: side, kind, sanitized message and source file (without line and column). */
export function errorFingerprint(side: 'client' | 'server', kind: string, message: string, source: string | null): string {
  const file = source ? source.replace(/(:\d+){1,2}$/, '') : '';
  return createHash('sha256').update([side, kind, sanitizeErrorMessage(message), file].join('\u0000')).digest('hex').slice(0, 16);
}
function storeError(db: Db, day: string, at: string, page: string, side: 'client' | 'server', kind: string, message: string, source: string | null): void {
  const clean = sanitizeErrorMessage(message) || '(no message)';
  db.prepare(`INSERT INTO analytics_errors(day, fingerprint, page, side, kind, message, source, count, first_at, last_at) VALUES(?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(day, fingerprint, page) DO UPDATE SET count=count+1, last_at=excluded.last_at, source=coalesce(excluded.source, source)`)
    .run(day, errorFingerprint(side, kind, clean, source), page, side, kind, clean, source, at, at);
}

// ---------------------------------------------------------------------------------------------------------------
// Vitals

function vitalBucket(stored: number): number {
  if (!(stored >= 1)) return 0;
  return Math.min(MAX_BUCKET, Math.floor(Math.log(stored) / Math.log(BUCKET_RATIO) + 1e-9) + 1);
}
/** A bucket's middle in stored units (geometric, as buckets grow by a ratio). */
function bucketValue(bucket: number): number {
  return bucket <= 0 ? 0 : BUCKET_RATIO ** (bucket - 0.5);
}
function vitalRating(name: VitalName, value: number): 'good' | 'needs' | 'poor' {
  const { good, poor } = VITAL_THRESHOLDS[name];
  return value <= good ? 'good' : value > poor ? 'poor' : 'needs';
}

// ---------------------------------------------------------------------------------------------------------------
// Recording

/** Marks an account active today. Repeat calls in the same process and day do not touch the database. */
export function recordActive(db: Db, userId: string, now: Date = new Date()): void {
  try {
    const day = analyticsDay(now);
    const current = state(db, day);
    if (current.active.has(userId)) return;
    maintain(db, day);
    const user = db.prepare('SELECT school_id FROM users WHERE id=?').get(userId) as { school_id: string | null } | undefined;
    current.active.add(userId);
    if (!user) return;
    db.prepare('INSERT OR IGNORE INTO analytics_active(day, user_id, school_id) VALUES(?,?,?)').run(day, userId, user.school_id);
  } catch (error) { fail('active', error); }
}
/** False for mutations clients send on their own (AUTOMATIC_ACTIONS, AUTOMATIC_ACTION_SEGMENTS). */
export function countsAsAction(path: string): boolean {
  const last = path.split('.').pop() ?? '';
  return !(AUTOMATIC_ACTIONS as readonly string[]).includes(path) && !(AUTOMATIC_ACTION_SEGMENTS as readonly string[]).includes(last);
}
export const isServerFault = (code: string) => (SERVER_FAULT_CODES as readonly string[]).includes(code);
/** What the tRPC middleware saw: who called which procedure and how it ended. */
export interface ProcedureOutcome { userId: string | null; path: string; type: string; ok: boolean; code?: string; syncKind?: string }
/**
 * Records one tRPC call: the account as active, a successful mutation as an action (`sync` by what it saved, e.g.
 * `sync.task`), and a server fault as a server error `path: CODE`. Inputs and error text are never recorded.
 */
export function recordProcedure(db: Db, outcome: ProcedureOutcome, now: Date = new Date()): void {
  if (outcome.userId) recordActive(db, outcome.userId, now);
  try {
    const day = analyticsDay(now);
    if (outcome.ok && outcome.type === 'mutation' && countsAsAction(outcome.path)) {
      maintain(db, day);
      const key = outcome.path === 'sync' && (outcome.syncKind === 'task' || outcome.syncKind === 'personal') ? `sync.${outcome.syncKind}` : outcome.path;
      bump(db, day, 'action', key.slice(0, 120), '', 1);
    } else if (!outcome.ok && outcome.code && isServerFault(outcome.code)) {
      maintain(db, day);
      storeError(db, day, now.toISOString(), '', 'server', 'trpc', `${outcome.path}: ${outcome.code}`, null);
    }
  } catch (error) { fail('procedure', error); }
}
function bump(db: Db, day: string, kind: string, key: string, schoolId: string, count: number): void {
  db.prepare(`INSERT INTO analytics_counts(day, kind, key, school_id, count) VALUES(?,?,?,?,?)
    ON CONFLICT(day, kind, key, school_id) DO UPDATE SET count=count+excluded.count`).run(day, kind, key, schoolId, count);
}
/** Who sent a beacon. Only `userId` and derived, unstored facts (a hash, a device class) come out of it. */
export interface BeaconContext { userId: string | null; ip: string | null; userAgent: string | null; optOut: boolean; host?: string | null }
/** Records one validated batch from the browser in a single transaction. */
export function recordBatch(db: Db, events: AnalyticsEvent[], context: BeaconContext, now: Date = new Date()): void {
  try {
    const day = analyticsDay(now);
    maintain(db, day);
    const at = now.toISOString();
    const signedIn = !!context.userId;
    const user = context.userId ? db.prepare('SELECT school_id FROM users WHERE id=?').get(context.userId) as { school_id: string | null } | undefined : undefined;
    const school = signedIn ? (user?.school_id ?? NO_SCHOOL) : '';
    const stored = (page: string): StoredAnalyticsPage => (page === 'home' ? (signedIn ? 'today' : 'landing') : page) as StoredAnalyticsPage;
    const counts = new Map<string, number>();
    const add = (kind: string, key: string, schoolId = '') => { const id = `${kind}\u0000${key}\u0000${schoolId}`; counts.set(id, (counts.get(id) ?? 0) + 1); };
    let viewed = false;
    let agent: UserAgentInfo | null = null;
    db.transaction(() => {
      for (const event of events) {
        if (event.t === 'view') {
          const page = stored(event.page);
          viewed = true;
          add('view', page, school);
          if (!signedIn) add('signed-out-view', page);
          if (!event.entry) continue;
          agent ??= parseUserAgent(context.userAgent);
          add('display', event.standalone ? 'standalone' : 'browser');
          add('device', agent.device); add('browser', agent.browser); add('os', agent.os);
          const host = referrerHost(event.referrer, context.host);
          if (host) add('referrer', host);
        } else if (event.t === 'install') {
          add('install', '');
        } else if (event.t === 'error') {
          storeError(db, day, at, stored(event.page), 'client', event.kind, event.message, sanitizeErrorSource(event.source));
        } else {
          const scaled = event.name === 'CLS' ? Math.round(event.value * CLS_SCALE) : Math.round(event.value);
          const rating = vitalRating(event.name, event.value);
          db.prepare(`INSERT INTO analytics_vitals(day, name, page, bucket, count, good, needs, poor) VALUES(?,?,?,?,1,?,?,?)
            ON CONFLICT(day, name, page, bucket) DO UPDATE SET count=count+1, good=good+excluded.good, needs=needs+excluded.needs, poor=poor+excluded.poor`)
            .run(day, event.name, stored(event.page), vitalBucket(scaled), rating === 'good' ? 1 : 0, rating === 'needs' ? 1 : 0, rating === 'poor' ? 1 : 0);
        }
      }
      for (const [id, count] of counts) { const [kind, key, schoolId] = id.split('\u0000'); bump(db, day, kind, key, schoolId, count); }
      if (viewed && !context.optOut && (context.userId || context.ip)) {
        const hash = createHash('sha256').update(saltFor(db, day)).update('\u0000');
        if (context.userId) hash.update(`account:${context.userId}`);
        else hash.update(`ip:${context.ip}`).update('\u0000').update(context.userAgent ?? '');
        db.prepare('INSERT OR IGNORE INTO analytics_visitors(day, hash) VALUES(?,?)').run(day, hash.digest('hex').slice(0, 20));
      }
    }).immediate();
  } catch (error) { fail('batch', error); }
  if (context.userId) recordActive(db, context.userId, now);
}

// ---------------------------------------------------------------------------------------------------------------
// Rate limit (in memory: the key is never stored)

const windows = new Map<string, { start: number; used: number }>();
/** How many of `count` events this key may still send in the current minute; the rest are dropped. */
export function allowEvents(key: string, count: number, now: number = Date.now()): number {
  if (windows.size > 20_000) for (const [id, window] of windows) if (now - window.start >= ANALYTICS_RATE_LIMIT.windowMs) windows.delete(id);
  let window = windows.get(key);
  if (!window || now - window.start >= ANALYTICS_RATE_LIMIT.windowMs) { window = { start: now, used: 0 }; windows.set(key, window); }
  const allowed = Math.max(0, Math.min(count, ANALYTICS_RATE_LIMIT.events - window.used));
  window.used += allowed;
  return allowed;
}
/** Tests only: forget every rate-limit window. */
export function resetAnalyticsRateLimit(): void { windows.clear(); }

// ---------------------------------------------------------------------------------------------------------------
// Report

const sortBreakdown = (rows: Breakdown) => rows.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

/** The owner's report for the last `days` days, ending today in ANALYTICS_TIME_ZONE. Aggregated in SQL. */
export function buildReport(db: Db, days: AnalyticsRange, now: Date = new Date()): AnalyticsReport {
  const today = analyticsDay(now);
  const from = addDays(today, -(days - 1));
  const previousFrom = addDays(from, -days), previousTo = addDays(from, -1);
  const dates = Array.from({ length: days }, (_, index) => addDays(from, index));
  const collectingSince = (db.prepare("SELECT value FROM analytics_meta WHERE key='collecting_since'").get() as { value: string } | undefined)?.value ?? null;

  const distinctActive = (start: string, end: string) =>
    (db.prepare('SELECT count(DISTINCT user_id) n FROM analytics_active WHERE day BETWEEN ? AND ?').get(start, end) as { n: number }).n;
  const signupsBetween = (start: string, end: string) =>
    (db.prepare('SELECT count(*) n FROM users WHERE created_at >= ? AND created_at < ?').get(dayStartIso(start), dayStartIso(addDays(end, 1))) as { n: number }).n;

  // Daily series.
  const perDay = (sql: string) => new Map((db.prepare(sql).all(from, today) as { day: string; n: number }[]).map(row => [row.day, row.n]));
  const activeByDay = perDay('SELECT day, count(*) n FROM analytics_active WHERE day BETWEEN ? AND ? GROUP BY day');
  const visitorsByDay = perDay('SELECT day, count(*) n FROM analytics_visitors WHERE day BETWEEN ? AND ? GROUP BY day');
  const viewsByDay = perDay("SELECT day, sum(count) n FROM analytics_counts WHERE kind='view' AND day BETWEEN ? AND ? GROUP BY day");
  const errorsByDay = perDay('SELECT day, sum(count) n FROM analytics_errors WHERE day BETWEEN ? AND ? GROUP BY day');
  const signupsByDay = new Map<string, number>();
  const signupHours = db.prepare('SELECT substr(created_at, 1, 13) hour, count(*) n FROM users WHERE created_at >= ? AND created_at < ? GROUP BY hour')
    .all(dayStartIso(from), dayStartIso(addDays(today, 1))) as { hour: string; n: number }[];
  for (const row of signupHours) { const day = hourDay(row.hour); if (day) signupsByDay.set(day, (signupsByDay.get(day) ?? 0) + row.n); }
  const daily = dates.map(date => ({ date, active: activeByDay.get(date) ?? 0, signups: signupsByDay.get(date) ?? 0, visitors: visitorsByDay.get(date) ?? 0, views: viewsByDay.get(date) ?? 0, errors: errorsByDay.get(date) ?? 0 }));

  const overview = {
    dau: distinctActive(today, today), wau: distinctActive(addDays(today, -6), today), mau: distinctActive(addDays(today, -29), today),
    accounts: (db.prepare('SELECT count(*) n FROM users').get() as { n: number }).n,
    signups: signupsBetween(from, today), signupsPrevious: signupsBetween(previousFrom, previousTo),
    active: distinctActive(from, today), activePrevious: distinctActive(previousFrom, previousTo),
  };

  // Counters in the range.
  const counted = (kind: string) => db.prepare('SELECT key, sum(count) count FROM analytics_counts WHERE kind=? AND day BETWEEN ? AND ? GROUP BY key').all(kind, from, today) as Breakdown;
  const signedOut = new Map(counted('signed-out-view').map(row => [row.key, row.count]));
  const pages = counted('view').map(row => ({ page: row.key as StoredAnalyticsPage, views: row.count, signedOut: signedOut.get(row.key) ?? 0 }))
    .sort((a, b) => b.views - a.views || a.page.localeCompare(b.page));
  const display = new Map(counted('display').map(row => [row.key, row.count]));
  const traffic = {
    visitors: (db.prepare('SELECT count(*) n FROM analytics_visitors WHERE day BETWEEN ? AND ?').get(from, today) as { n: number }).n,
    views: pages.reduce((sum, page) => sum + page.views, 0),
    referrers: sortBreakdown(counted('referrer')).slice(0, TOP_REFERRERS),
    devices: sortBreakdown(counted('device')), browsers: sortBreakdown(counted('browser')), os: sortBreakdown(counted('os')),
    standalone: display.get('standalone') ?? 0, browser: display.get('browser') ?? 0,
    installs: counted('install').reduce((sum, row) => sum + row.count, 0),
  };

  // Schools: accounts now, accounts active and created in the range, views in the range.
  const schoolRows = new Map<string, { accounts: number; active: number; signups: number; views: number }>();
  const school = (id: string | null) => {
    const key = id ?? '';
    let row = schoolRows.get(key);
    if (!row) { row = { accounts: 0, active: 0, signups: 0, views: 0 }; schoolRows.set(key, row); }
    return row;
  };
  for (const row of db.prepare('SELECT school_id id, count(*) n FROM users GROUP BY school_id').all() as { id: string | null; n: number }[]) school(row.id).accounts = row.n;
  for (const row of db.prepare('SELECT school_id id, count(DISTINCT user_id) n FROM analytics_active WHERE day BETWEEN ? AND ? GROUP BY school_id').all(from, today) as { id: string | null; n: number }[]) school(row.id).active = row.n;
  for (const row of db.prepare('SELECT school_id id, count(*) n FROM users WHERE created_at >= ? AND created_at < ? GROUP BY school_id').all(dayStartIso(from), dayStartIso(addDays(today, 1))) as { id: string | null; n: number }[]) school(row.id).signups = row.n;
  for (const row of db.prepare("SELECT school_id id, sum(count) n FROM analytics_counts WHERE kind='view' AND school_id <> '' AND day BETWEEN ? AND ? GROUP BY school_id").all(from, today) as { id: string; n: number }[]) school(row.id === NO_SCHOOL ? null : row.id).views += row.n;
  const schoolName = db.prepare('SELECT name FROM schools WHERE id=?');
  const schools = [...schoolRows].map(([key, row]) => {
    const schoolId = key || null;
    const name = schoolId ? (schoolName.get(schoolId) as { name: string } | undefined)?.name ?? 'Deleted school' : 'No school';
    return { schoolId, name, ...row };
  }).sort((a, b) => b.active - a.active || b.accounts - a.accounts || a.name.localeCompare(b.name));

  // Errors.
  const sides = new Map((db.prepare('SELECT side, sum(count) n FROM analytics_errors WHERE day BETWEEN ? AND ? GROUP BY side').all(from, today) as { side: string; n: number }[]).map(row => [row.side, row.n]));
  const top = (db.prepare(`SELECT e.fingerprint, max(e.side) side, max(e.kind) kind, max(e.message) message, sum(e.count) count,
      min(e.first_at) first_seen, max(e.last_at) last_seen, group_concat(DISTINCT e.page) pages,
      (SELECT x.source FROM analytics_errors x WHERE x.fingerprint=e.fingerprint AND x.day BETWEEN @from AND @to AND x.source IS NOT NULL ORDER BY x.last_at DESC LIMIT 1) source
    FROM analytics_errors e WHERE e.day BETWEEN @from AND @to GROUP BY e.fingerprint ORDER BY count DESC, last_seen DESC LIMIT @limit`)
    .all({ from, to: today, limit: TOP_ERRORS }) as { fingerprint: string; side: 'client' | 'server'; kind: string; message: string; count: number; first_seen: string; last_seen: string; pages: string | null; source: string | null }[])
    .map(row => ({
      fingerprint: row.fingerprint, side: row.side, kind: row.kind, message: row.message, source: row.source,
      pages: (row.pages ?? '').split(',').filter(Boolean).sort() as StoredAnalyticsPage[],
      count: row.count, firstSeen: row.first_seen, lastSeen: row.last_seen,
    }));
  const errors = { total: (sides.get('client') ?? 0) + (sides.get('server') ?? 0), client: sides.get('client') ?? 0, server: sides.get('server') ?? 0, top };

  return {
    range: { days, from, to: today, timeZone: ANALYTICS_TIME_ZONE },
    collectingSince, overview, daily,
    retention: retention(db, today, collectingSince),
    schools, pages, actions: sortBreakdown(counted('action')), traffic, errors,
    speed: speed(db, from, today),
  };
}

/** Monday-start sign-up-week cohorts, the last RETENTION_COHORTS that have an account, newest last. */
function retention(db: Db, today: string, collectingSince: string | null): AnalyticsReport['retention'] {
  const cohorts = new Map<string, number>();
  for (const row of db.prepare('SELECT substr(created_at, 1, 13) hour, count(*) n FROM users GROUP BY hour ORDER BY hour DESC').iterate() as Iterable<{ hour: string; n: number }>) {
    const day = hourDay(row.hour);
    if (!day) continue;
    const week = mondayOf(day);
    if (!cohorts.has(week) && cohorts.size === RETENTION_COHORTS) break;
    cohorts.set(week, (cohorts.get(week) ?? 0) + row.n);
  }
  const activeByWeek = db.prepare(`SELECT CAST((julianday(a.day) - julianday(@week)) / 7 AS INTEGER) k, count(DISTINCT a.user_id) n
    FROM analytics_active a JOIN users u ON u.id = a.user_id
    WHERE u.created_at >= @createdFrom AND u.created_at < @createdTo AND a.day >= @from AND a.day < @to GROUP BY k`);
  return [...cohorts].sort(([a], [b]) => a.localeCompare(b)).map(([week, size]) => {
    const next = addDays(week, 7);
    const active = new Map((activeByWeek.all({ week, createdFrom: dayStartIso(week), createdTo: dayStartIso(next), from: next, to: addDays(week, 7 * (RETENTION_WEEKS + 1)) }) as { k: number; n: number }[]).map(row => [row.k, row.n]));
    const weeks = Array.from({ length: RETENTION_WEEKS }, (_, index) => {
      const start = addDays(week, 7 * (index + 1)), end = addDays(start, 6);
      if (end >= today || !collectingSince || start < collectingSince) return null;
      return size ? (active.get(index + 1) ?? 0) / size : 0;
    });
    return { week, size, weeks };
  });
}

/** Core Web Vitals from the histograms: p75, samples and good / poor shares, overall and per page. */
function speed(db: Db, from: string, to: string): AnalyticsReport['speed'] {
  const rows = db.prepare('SELECT name, page, bucket, sum(count) n, sum(good) good, sum(poor) poor FROM analytics_vitals WHERE day BETWEEN ? AND ? GROUP BY name, page, bucket ORDER BY bucket')
    .all(from, to) as { name: VitalName; page: StoredAnalyticsPage; bucket: number; n: number; good: number; poor: number }[];
  const p75 = (name: VitalName, buckets: Map<number, number>, samples: number): number | null => {
    if (!samples) return null;
    const target = Math.ceil(samples * 0.75);
    let seen = 0;
    for (const [bucket, n] of [...buckets].sort(([a], [b]) => a - b)) {
      seen += n;
      if (seen >= target) {
        const value = bucketValue(bucket);
        return name === 'CLS' ? Math.round((value / CLS_SCALE) * 1000) / 1000 : Math.round(value);
      }
    }
    return null;
  };
  return VITAL_NAMES.map(name => {
    const overall = new Map<number, number>();
    const byPage = new Map<StoredAnalyticsPage, { buckets: Map<number, number>; samples: number }>();
    let samples = 0, good = 0, poor = 0;
    for (const row of rows) {
      if (row.name !== name) continue;
      samples += row.n; good += row.good; poor += row.poor;
      overall.set(row.bucket, (overall.get(row.bucket) ?? 0) + row.n);
      const page = byPage.get(row.page) ?? { buckets: new Map(), samples: 0 };
      page.buckets.set(row.bucket, (page.buckets.get(row.bucket) ?? 0) + row.n);
      page.samples += row.n;
      byPage.set(row.page, page);
    }
    const pages = [...byPage].map(([page, data]) => ({ page, p75: p75(name, data.buckets, data.samples) ?? 0, samples: data.samples }))
      .sort((a, b) => b.samples - a.samples || a.page.localeCompare(b.page));
    return { name, p75: p75(name, overall, samples), samples, good: samples ? good / samples : 0, poor: samples ? poor / samples : 0, pages };
  });
}
