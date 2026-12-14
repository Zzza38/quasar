import { withBase, withoutBase } from '@/lib/base-path';
import { ANALYTICS_ENDPOINT, ANALYTICS_PAGES, VITAL_NAMES, analyticsEventSchema, type AnalyticsEvent, type AnalyticsPage, type VitalName } from '@/domain/analytics';
import { routeFromLocation, viewFromSegment } from '@/lib/routes';

/**
 * The browser half of site analytics (README "Analytics"). Everything here is plain functions so it can be tested
 * without a DOM; src/components/analytics-beacon.tsx wires it to the page. Nothing is stored in the browser: no cookie,
 * no id, no localStorage. Events wait in memory, go out in small batches, and are dropped if they fail.
 */

export const FLUSH_INTERVAL_MS = 10_000;
export const MAX_BATCH = 25;
/** Safety net only: the queue empties on every flush, so it never grows when sending fails. */
const MAX_QUEUED = 100;
export const MAX_ERRORS_PER_LOAD = 10;
const MESSAGE_LIMIT = 300;
const SOURCE_LIMIT = 200;

const OTHER_PAGES = new Set<string>(['help', 'admin', 'offline', 'update', 'moved']);
const PAGES = new Set<string>(ANALYTICS_PAGES);
const VITALS = new Set<string>(VITAL_NAMES);

/**
 * The page a browser address shows. `/` is `home`; the app views live at `/<view>`; an old `#view` bookmark on `/` or a
 * view path counts as that view (the app rewrites it to its path a moment later, which is then the same page). Anything
 * else, including a path with more than one segment, is `other`.
 */
export function pageForLocation(location: { pathname: string; hash?: string }): AnalyticsPage {
  const segments = withoutBase(location.pathname).split('/').filter(Boolean);
  if (segments.length > 1) return 'other';
  const [segment] = segments;
  if (segment && OTHER_PAGES.has(segment)) return segment as AnalyticsPage;
  const view = segment ? viewFromSegment(segment) : 'today';
  if (!view) return 'other';
  const route = routeFromLocation({ pathname: '/', search: '', hash: location.hash ?? '' });
  const named = route.legacyHash ? route.view : view;
  // Today lives at "/", so a bare "/" and "#today" are the home page; "/today" is an alias the server also serves.
  const page = named === 'today' && (!segment || route.legacyHash) ? 'home' : named;
  return PAGES.has(page) ? page as AnalyticsPage : 'other';
}

/** The other site's hostname (lowercase, no port or path) when a visit came from one, otherwise undefined. */
export function referrerHost(referrer: string, ownHostname: string): string | undefined {
  if (!referrer) return undefined;
  try {
    const url = new URL(referrer);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!/^[a-z0-9.-]{1,253}$/.test(host) || host === ownHostname.toLowerCase().replace(/\.$/, '')) return undefined;
    return host;
  } catch { return undefined; }
}

interface StandaloneEnv { matchMedia?: (query: string) => { matches: boolean }; navigator?: { standalone?: boolean } }
/** True when Quasar runs as an installed app (home-screen icon) instead of a browser tab. */
export function isStandalone(env: StandaloneEnv): boolean {
  try { if (env.matchMedia?.('(display-mode: standalone)').matches) return true; } catch { /* old browsers */ }
  return env.navigator?.standalone === true;
}

/** Remembers the page last shown, so a view is sent when the page changes and not for a query-only change. */
export function createPageTracker() {
  let current: AnalyticsPage | null = null;
  return {
    get current(): AnalyticsPage | null { return current; },
    /** 'entry' for the first page of a load, 'view' when the page changed, null when it is still the same page. */
    visit(page: AnalyticsPage): 'entry' | 'view' | null {
      if (page === current) return null;
      const first = current === null;
      current = page;
      return first ? 'entry' : 'view';
    },
  };
}

/* ---------- Errors ---------- */

export interface RawError {
  kind: 'error' | 'rejection';
  message: string;
  /** Script address from an error event, or empty. */
  filename?: string;
  line?: number;
  column?: number;
  /** Stack text of a rejection's Error, used to find where it came from when there is no filename. */
  stack?: string;
}

const EXTENSION_URL = /(?:chrome|moz|safari-web|safari|ms-browser)-extension:/i;
const NOISE = /^script error\.?$|ResizeObserver loop/i;
const STACK_FRAME = /([a-z][a-z0-9+.-]*:\/\/[^\s()]+?):(\d+):(\d+)/i;

/** Keeps a message short and drops the query string or hash from any link in it, which can carry private values. */
export function cleanMessage(message: string): string {
  return message.replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, '$1').replace(/\s+/g, ' ').trim().slice(0, MESSAGE_LIMIT).trim();
}

function sourceFrom(filename: string, line: number | undefined, column: number | undefined, origin: string): string | undefined {
  if (!filename) return undefined;
  try {
    const url = new URL(filename, origin);
    if (url.origin !== origin) return undefined;
    const where = line ? `:${line}${column ? `:${column}` : ''}` : '';
    return `${url.pathname}${where}`.slice(0, SOURCE_LIMIT);
  } catch { return undefined; }
}

/** What to report for an error, or null for the ones that say nothing about Quasar (cross-origin, extensions, ResizeObserver). */
export function describeError(raw: RawError, origin: string): { message: string; source?: string } | null {
  const frame = raw.filename ? undefined : raw.stack?.match(STACK_FRAME);
  const filename = raw.filename || frame?.[1] || '';
  const line = raw.filename ? raw.line : frame ? Number(frame[2]) : undefined;
  const column = raw.filename ? raw.column : frame ? Number(frame[3]) : undefined;
  if (EXTENSION_URL.test(filename) || EXTENSION_URL.test(raw.message)) return null;
  const message = cleanMessage(raw.message.replace(/^Uncaught /, ''));
  if (!message || NOISE.test(message)) return null;
  const source = sourceFrom(filename, line, column, origin);
  return source ? { message, source } : { message };
}

/** Lets at most `limit` different errors through per page load and never the same one twice. */
export function createErrorGate(limit = MAX_ERRORS_PER_LOAD) {
  const seen = new Set<string>();
  return {
    accept(kind: string, message: string, source?: string): boolean {
      const key = `${kind}\n${message}\n${source ?? ''}`;
      if (seen.has(key) || seen.size >= limit) return false;
      seen.add(key);
      return true;
    },
  };
}

/** The error event to queue, or null when it is filtered, repeated or over the cap. */
export function errorEvent(raw: RawError, page: AnalyticsPage, origin: string, gate: ReturnType<typeof createErrorGate>): AnalyticsEvent | null {
  const described = describeError(raw, origin);
  if (!described || !gate.accept(raw.kind, described.message, described.source)) return null;
  return { t: 'error', page, kind: raw.kind, message: described.message, ...(described.source ? { source: described.source } : {}) };
}

/** A promise rejection's reason as a message and stack. Anything that is not an Error or a string gets a generic message. */
export function rejectionReason(reason: unknown): { message: string; stack?: string } {
  if (reason instanceof Error) return { message: reason.message || reason.name, stack: reason.stack };
  if (typeof reason === 'string' && reason.trim()) return { message: reason };
  return { message: 'Unhandled promise rejection' };
}

/* ---------- Speed ---------- */

/** One Core Web Vitals reading for the page it was measured on, or null for any other metric Next reports. */
export function vitalEvent(page: AnalyticsPage, name: string, value: number): AnalyticsEvent | null {
  if (!VITALS.has(name) || !Number.isFinite(value)) return null;
  return { t: 'vital', page, name: name as VitalName, value: name === 'CLS' ? Math.round(value * 10_000) / 10_000 : Math.round(value) };
}

/* ---------- Queue and sending ---------- */

/** Splits events into POST bodies of at most `size` events, keeping order. */
export function splitBatches<T>(events: readonly T[], size = MAX_BATCH): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < events.length; start += size) batches.push(events.slice(start, start + size));
  return batches;
}

interface QueueOptions {
  /** Sends one JSON body. Failures are the sender's to swallow; the queue never retries. */
  deliver: (json: string) => void;
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  delayMs?: number;
}

/**
 * Events wait here until the timer fires (10 s after the first one arrives) or `flush()` is called (page hidden or
 * closing). Each event is checked against the shared contract first; one that does not fit is dropped.
 */
export function createEventQueue(options: QueueOptions) {
  const schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
  const cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let events: AnalyticsEvent[] = [];
  let timer: unknown = null;
  function flush(): void {
    if (timer !== null) { cancel(timer); timer = null; }
    const waiting = events;
    events = [];
    for (const batch of splitBatches(waiting)) {
      try { options.deliver(JSON.stringify({ events: batch })); } catch { /* dropped on purpose */ }
    }
  }
  return {
    add(event: unknown): boolean {
      const parsed = analyticsEventSchema.safeParse(event);
      if (!parsed.success || events.length >= MAX_QUEUED) return false;
      events.push(parsed.data);
      if (timer === null) timer = schedule(flush, options.delayMs ?? FLUSH_INTERVAL_MS);
      return true;
    },
    flush,
    get size(): number { return events.length; },
  };
}

interface SendEnv {
  sendBeacon?: (url: string, data: Blob) => boolean;
  onLine?: boolean;
  fetch?: typeof fetch;
}

/** POSTs one batch with sendBeacon, or fetch keepalive when the beacon is missing or refuses. Never throws, never retries. */
export function sendBatch(json: string, env: SendEnv = browserSendEnv()): void {
  if (env.onLine === false) return;
  try {
    if (env.sendBeacon?.(withBase(ANALYTICS_ENDPOINT), new Blob([json], { type: 'text/plain' }))) return;
  } catch { /* fall through to fetch */ }
  try {
    void env.fetch?.(withBase(ANALYTICS_ENDPOINT), { method: 'POST', body: json, keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'text/plain' } }).catch(() => undefined);
  } catch { /* dropped on purpose */ }
}

function browserSendEnv(): SendEnv {
  if (typeof navigator === 'undefined') return {};
  return {
    sendBeacon: typeof navigator.sendBeacon === 'function' ? navigator.sendBeacon.bind(navigator) : undefined,
    onLine: navigator.onLine,
    fetch: typeof fetch === 'function' ? fetch.bind(globalThis) : undefined,
  };
}
