import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsBatchSchema, ANALYTICS_ENDPOINT } from '@/domain/analytics';
import {
  cleanMessage, createErrorGate, createEventQueue, createPageTracker, describeError, errorEvent, isStandalone, pageForLocation, referrerHost,
  rejectionReason, sendBatch, splitBatches, vitalEvent,
} from './analytics';

const ORIGIN = 'https://quasar.ziona.dev';

describe('pageForLocation', () => {
  it('maps paths to pages', () => {
    const page = (pathname: string, hash = '') => pageForLocation({ pathname, hash });
    expect(page('/')).toBe('home');
    expect(page('/today')).toBe('today');
    for (const view of ['schedule', 'tasks', 'classes', 'school', 'people', 'messages']) expect(page(`/${view}`)).toBe(view);
    for (const name of ['help', 'admin', 'offline', 'update', 'moved']) expect(page(`/${name}`)).toBe(name);
    expect(page('/schedule/')).toBe('schedule');
    expect(page('/nope')).toBe('other');
    expect(page('/schedule/extra')).toBe('other');
    expect(page('/Schedule')).toBe('other');
  });

  it('reads legacy #view bookmarks and ignores in-page anchors', () => {
    expect(pageForLocation({ pathname: '/', hash: '#schedule?class=1' })).toBe('schedule');
    expect(pageForLocation({ pathname: '/', hash: '#/tasks' })).toBe('tasks');
    expect(pageForLocation({ pathname: '/', hash: '#today' })).toBe('home');
    expect(pageForLocation({ pathname: '/', hash: '#main' })).toBe('home');
    expect(pageForLocation({ pathname: '/schedule', hash: '#conflicts' })).toBe('schedule');
    expect(pageForLocation({ pathname: '/help', hash: '#schedule' })).toBe('help');
    expect(pageForLocation({ pathname: '/nope', hash: '#schedule' })).toBe('other');
  });
});

describe('referrerHost', () => {
  it('returns another site hostname in lowercase without path or port', () => {
    expect(referrerHost('https://Www.Google.com/search?q=quasar', 'quasar.ziona.dev')).toBe('www.google.com');
    expect(referrerHost('http://example.org:8080/a#b', 'quasar.ziona.dev')).toBe('example.org');
  });
  it('omits empty, same-site, non-web and unusable referrers', () => {
    expect(referrerHost('', 'quasar.ziona.dev')).toBeUndefined();
    expect(referrerHost('https://quasar.ziona.dev/help', 'quasar.ziona.dev')).toBeUndefined();
    expect(referrerHost('https://QUASAR.ziona.dev./help', 'quasar.ziona.dev')).toBeUndefined();
    expect(referrerHost('android-app://com.google.android.gm', 'quasar.ziona.dev')).toBeUndefined();
    expect(referrerHost('https://[::1]/', 'quasar.ziona.dev')).toBeUndefined();
    expect(referrerHost('not a url', 'quasar.ziona.dev')).toBeUndefined();
  });
});

describe('isStandalone', () => {
  it('is true for the display mode or iOS navigator.standalone', () => {
    expect(isStandalone({ matchMedia: () => ({ matches: true }) })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), navigator: { standalone: true } })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), navigator: {} })).toBe(false);
    expect(isStandalone({})).toBe(false);
    expect(isStandalone({ matchMedia: () => { throw new Error('nope'); } })).toBe(false);
  });
});

describe('createPageTracker', () => {
  it('reports the first page as the entry, later changes as views, and repeats as nothing', () => {
    const tracker = createPageTracker();
    expect(tracker.current).toBeNull();
    expect(tracker.visit('home')).toBe('entry');
    expect(tracker.visit('home')).toBeNull();
    expect(tracker.visit('schedule')).toBe('view');
    expect(tracker.visit('schedule')).toBeNull();
    expect(tracker.visit('home')).toBe('view');
    expect(tracker.current).toBe('home');
  });
});

describe('describeError', () => {
  it('keeps the message and a same-origin source path without the query', () => {
    expect(describeError({ kind: 'error', message: 'Uncaught TypeError: x is undefined', filename: `${ORIGIN}/_next/static/chunks/app.js?v=3`, line: 12, column: 34 }, ORIGIN))
      .toEqual({ message: 'TypeError: x is undefined', source: '/_next/static/chunks/app.js:12:34' });
  });
  it('leaves the source out for a cross-origin or missing script', () => {
    expect(describeError({ kind: 'error', message: 'boom', filename: 'https://cdn.example.com/a.js', line: 1, column: 2 }, ORIGIN)).toEqual({ message: 'boom' });
    expect(describeError({ kind: 'error', message: 'boom', filename: '' }, ORIGIN)).toEqual({ message: 'boom' });
  });
  it('drops cross-origin "Script error.", extension errors and ResizeObserver noise', () => {
    expect(describeError({ kind: 'error', message: 'Script error.', filename: '' }, ORIGIN)).toBeNull();
    for (const scheme of ['chrome-extension', 'moz-extension', 'safari-web-extension']) {
      expect(describeError({ kind: 'error', message: 'boom', filename: `${scheme}://abc/content.js`, line: 1, column: 1 }, ORIGIN)).toBeNull();
    }
    expect(describeError({ kind: 'error', message: 'ResizeObserver loop completed with undelivered notifications.' }, ORIGIN)).toBeNull();
    expect(describeError({ kind: 'error', message: 'ResizeObserver loop limit exceeded' }, ORIGIN)).toBeNull();
    expect(describeError({ kind: 'error', message: '   ' }, ORIGIN)).toBeNull();
  });
  it('finds a rejection source in the first stack frame and skips extension frames', () => {
    const stack = `Error: nope\n    at load (${ORIGIN}/_next/static/chunks/page.js?x=1:10:20)\n    at run (${ORIGIN}/_next/static/chunks/main.js:1:2)`;
    expect(describeError({ kind: 'rejection', message: 'nope', stack }, ORIGIN)).toEqual({ message: 'nope', source: '/_next/static/chunks/page.js:10:20' });
    expect(describeError({ kind: 'rejection', message: 'nope', stack: 'Error: nope\n    at x (chrome-extension://abc/inject.js:1:1)' }, ORIGIN)).toBeNull();
  });
  it('trims messages to 300 characters and strips query strings from links in them', () => {
    expect(describeError({ kind: 'error', message: 'x'.repeat(500) }, ORIGIN)?.message).toHaveLength(300);
    expect(cleanMessage('Failed to fetch https://quasar.ziona.dev/api/trpc/a.b?batch=1&input=%7Bsecret%7D today')).toBe('Failed to fetch https://quasar.ziona.dev/api/trpc/a.b today');
    expect(cleanMessage('a\n  b\t c')).toBe('a b c');
  });
});

describe('error gate and errorEvent', () => {
  const raw = (message: string) => ({ kind: 'error' as const, message });
  it('sends an identical error once', () => {
    const gate = createErrorGate();
    expect(errorEvent(raw('same'), 'home', ORIGIN, gate)).toEqual({ t: 'error', page: 'home', kind: 'error', message: 'same' });
    expect(errorEvent(raw('same'), 'tasks', ORIGIN, gate)).toBeNull();
    expect(errorEvent({ kind: 'rejection', message: 'same' }, 'home', ORIGIN, gate)).not.toBeNull();
  });
  it('lets at most 10 different errors through per page load', () => {
    const gate = createErrorGate();
    const sent = Array.from({ length: 15 }, (_, index) => errorEvent(raw(`error ${index}`), 'home', ORIGIN, gate)).filter(Boolean);
    expect(sent).toHaveLength(10);
  });
  it('does not spend the cap on filtered errors', () => {
    const gate = createErrorGate(1);
    expect(errorEvent(raw('Script error.'), 'home', ORIGIN, gate)).toBeNull();
    expect(errorEvent(raw('real'), 'home', ORIGIN, gate)).not.toBeNull();
  });
  it('includes the source when there is one', () => {
    const event = errorEvent({ kind: 'error', message: 'bad', filename: `${ORIGIN}/a.js`, line: 3, column: 4 }, 'tasks', ORIGIN, createErrorGate());
    expect(event).toEqual({ t: 'error', page: 'tasks', kind: 'error', message: 'bad', source: '/a.js:3:4' });
  });
});

describe('rejectionReason', () => {
  it('reads Errors and strings, and is generic for anything else', () => {
    expect(rejectionReason(new Error('late')).message).toBe('late');
    expect(rejectionReason('plain').message).toBe('plain');
    expect(rejectionReason({ secret: 1 }).message).toBe('Unhandled promise rejection');
    expect(rejectionReason(undefined).message).toBe('Unhandled promise rejection');
  });
});

describe('vitalEvent', () => {
  it('keeps the five vitals and drops other metrics', () => {
    expect(vitalEvent('home', 'LCP', 1234.56)).toEqual({ t: 'vital', page: 'home', name: 'LCP', value: 1235 });
    expect(vitalEvent('tasks', 'CLS', 0.123456)).toEqual({ t: 'vital', page: 'tasks', name: 'CLS', value: 0.1235 });
    for (const name of ['INP', 'FCP', 'TTFB']) expect(vitalEvent('home', name, 10)).toMatchObject({ t: 'vital', name });
    expect(vitalEvent('home', 'FID', 10)).toBeNull();
    expect(vitalEvent('home', 'Next.js-hydration', 10)).toBeNull();
    expect(vitalEvent('home', 'LCP', Number.NaN)).toBeNull();
  });
});

describe('splitBatches', () => {
  it('splits into groups of at most 25 in order', () => {
    const items = Array.from({ length: 60 }, (_, index) => index);
    const batches = splitBatches(items);
    expect(batches.map((batch) => batch.length)).toEqual([25, 25, 10]);
    expect(batches.flat()).toEqual(items);
    expect(splitBatches([])).toEqual([]);
  });
});

describe('createEventQueue', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const view = (page: 'home' | 'tasks' = 'home') => ({ t: 'view', page, entry: false, standalone: false });

  it('flushes 10 seconds after the first event and not at all while empty', () => {
    const deliver = vi.fn();
    const queue = createEventQueue({ deliver });
    vi.advanceTimersByTime(60_000);
    expect(deliver).not.toHaveBeenCalled();
    expect(queue.add(view())).toBe(true);
    vi.advanceTimersByTime(9_999);
    expect(deliver).not.toHaveBeenCalled();
    queue.add(view('tasks'));
    vi.advanceTimersByTime(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(JSON.parse(deliver.mock.calls[0][0]).events).toHaveLength(2);
    expect(queue.size).toBe(0);
    // Nothing left, so no further sends; the next event starts a new 10 second wait.
    vi.advanceTimersByTime(60_000);
    expect(deliver).toHaveBeenCalledTimes(1);
    queue.add(view());
    vi.advanceTimersByTime(10_000);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it('flushes immediately on request and cancels the timer', () => {
    const deliver = vi.fn();
    const queue = createEventQueue({ deliver });
    queue.add(view());
    queue.flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(deliver).toHaveBeenCalledTimes(1);
    queue.flush();
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('sends more than 25 events as several valid bodies', () => {
    const deliver = vi.fn();
    const queue = createEventQueue({ deliver });
    for (let index = 0; index < 60; index += 1) queue.add(view());
    queue.flush();
    const bodies = deliver.mock.calls.map(([json]) => JSON.parse(json as string));
    expect(bodies.map((body) => body.events.length)).toEqual([25, 25, 10]);
    for (const body of bodies) expect(analyticsBatchSchema.safeParse(body).success).toBe(true);
  });

  it('drops events that do not fit the contract', () => {
    const deliver = vi.fn();
    const queue = createEventQueue({ deliver });
    expect(queue.add({ t: 'view', page: 'nowhere', entry: true, standalone: false })).toBe(false);
    expect(queue.add({ t: 'view', page: 'home', entry: true, standalone: false, userAgent: 'x' })).toBe(false);
    expect(queue.add({ t: 'vital', page: 'home', name: 'FID', value: 1 })).toBe(false);
    expect(queue.add({ t: 'error', page: 'home', kind: 'error', message: '' })).toBe(false);
    expect(queue.add(null)).toBe(false);
    expect(queue.size).toBe(0);
    queue.flush();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('survives a failing sender without keeping events for a retry', () => {
    const deliver = vi.fn(() => { throw new Error('offline'); });
    const queue = createEventQueue({ deliver });
    queue.add(view());
    expect(() => queue.flush()).not.toThrow();
    expect(queue.size).toBe(0);
  });

  it('never queues more than its safety limit', () => {
    const queue = createEventQueue({ deliver: vi.fn() });
    for (let index = 0; index < 150; index += 1) queue.add(view());
    expect(queue.size).toBe(100);
  });
});

describe('sendBatch', () => {
  const json = JSON.stringify({ events: [{ t: 'install' }] });
  it('uses sendBeacon with a text/plain blob', async () => {
    const sendBeacon = vi.fn(() => true);
    const fetchMock = vi.fn();
    sendBatch(json, { sendBeacon, fetch: fetchMock as unknown as typeof fetch });
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, blob] = sendBeacon.mock.calls[0] as unknown as [string, Blob];
    expect(url).toBe(ANALYTICS_ENDPOINT);
    expect(blob.type).toBe('text/plain');
    expect(await blob.text()).toBe(json);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('falls back to a keepalive fetch when there is no beacon, it refuses, or it throws', () => {
    for (const sendBeacon of [undefined, () => false, () => { throw new Error('x'); }]) {
      const fetchMock = vi.fn(() => Promise.resolve(new Response(null)));
      sendBatch(json, { sendBeacon, fetch: fetchMock as unknown as typeof fetch });
      expect(fetchMock).toHaveBeenCalledWith(ANALYTICS_ENDPOINT, { method: 'POST', body: json, keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'text/plain' } });
    }
  });
  it('swallows failures and sends nothing while offline', () => {
    expect(() => sendBatch(json, { fetch: (() => Promise.reject(new Error('down'))) as unknown as typeof fetch })).not.toThrow();
    expect(() => sendBatch(json, { fetch: (() => { throw new Error('sync'); }) as unknown as typeof fetch })).not.toThrow();
    expect(() => sendBatch(json, {})).not.toThrow();
    const sendBeacon = vi.fn(() => true);
    sendBatch(json, { sendBeacon, onLine: false });
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});
