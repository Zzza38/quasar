import type { AnalyticsRange, AnalyticsReport } from '@/domain/analytics';
import { addDays, weekdayOf } from '@/lib/format';

/**
 * A believable report for tests and screenshots of /admin → Analytics: about 140 accounts at two schools plus a few
 * without one, collection started 12 days before `to`, retention with weeks still to come, a handful of errors (one
 * with a very long message) and vitals where some pages have under 20 samples.
 */
export function analyticsFixture(days: AnalyticsRange = 30, to = '2026-12-09'): AnalyticsReport {
  const from = addDays(to, -(days - 1));
  const collectingSince = addDays(to, -12);
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const daily = Array.from({ length: days }, (_, index) => {
    const date = addDays(from, index);
    if (date < collectingSince) return { date, active: 0, signups: 0, visitors: 0, views: 0, errors: 0 };
    const weekend = weekdayOf(date) >= 6;
    const active = Math.round((weekend ? 34 : 78) + random() * 14 + index * 0.4);
    const signups = Math.round(random() * (weekend ? 2 : 6));
    const visitors = active + Math.round(10 + random() * 18);
    return { date, active, signups, visitors, views: Math.round(visitors * (3.2 + random() * 1.4)), errors: Math.round(random() * 4) };
  });
  const sum = (key: 'visitors' | 'views' | 'errors') => daily.reduce((total, day) => total + day[key], 0);
  const views = sum('views');
  const week = (offset: number) => { const monday = addDays(to, -(weekdayOf(to) - 1)); return addDays(monday, -7 * offset); };
  const sinceWeek = 2; // Collecting started inside the week two weeks before this one.
  const retention = Array.from({ length: 8 }, (_, row) => {
    const offset = 7 - row;
    const size = [9, 14, 11, 22, 18, 31, 16, 6][row];
    return {
      week: week(offset), size,
      weeks: Array.from({ length: 8 }, (_, k) => {
        const weekIndex = offset - (k + 1); // Weeks ago that cohort week k+1 was.
        if (weekIndex < 0 || weekIndex > sinceWeek) return null;
        return Math.max(0.08, Math.round((0.72 - k * 0.07 - random() * 0.12) * 100) / 100);
      }),
    };
  });
  return {
    range: { days, from, to, timeZone: 'America/New_York' },
    collectingSince,
    overview: { dau: daily[days - 1].active, wau: 118, mau: 131, accounts: 143, signups: days === 7 ? 21 : 38, signupsPrevious: days === 7 ? 17 : 44, active: 129, activePrevious: days === 7 ? 104 : 0 },
    daily,
    retention,
    schools: [
      { schoolId: 'fa', name: 'Friends Academy', accounts: 96, active: 88, signups: 24, views: Math.round(views * 0.66) },
      { schoolId: 'hhs', name: 'Harbor High School', accounts: 37, active: 33, signups: 11, views: Math.round(views * 0.27) },
      { schoolId: 'wms', name: 'Westbury Middle School of the Arts and Sciences', accounts: 4, active: 2, signups: 1, views: Math.round(views * 0.02) },
      { schoolId: null, name: 'No school yet', accounts: 6, active: 6, signups: 2, views: Math.round(views * 0.05) },
    ],
    pages: [
      { page: 'today', views: Math.round(views * 0.46), signedOut: 0 },
      { page: 'schedule', views: Math.round(views * 0.17), signedOut: 0 },
      { page: 'tasks', views: Math.round(views * 0.14), signedOut: 0 },
      { page: 'landing', views: Math.round(views * 0.09), signedOut: Math.round(views * 0.09) },
      { page: 'classes', views: Math.round(views * 0.05), signedOut: 0 },
      { page: 'messages', views: Math.round(views * 0.04), signedOut: 0 },
      { page: 'school', views: Math.round(views * 0.03), signedOut: 0 },
      { page: 'help', views: Math.round(views * 0.012), signedOut: Math.round(views * 0.006) },
      { page: 'people', views: Math.round(views * 0.008), signedOut: 0 },
    ],
    actions: [
      { key: 'tasks.save', count: 612 }, { key: 'tasks.toggle', count: 498 }, { key: 'chat.send', count: 341 }, { key: 'settings.update', count: 87 },
      { key: 'schedule.saveOverride', count: 54 }, { key: 'classes.join', count: 41 }, { key: 'tasks.delete', count: 33 }, { key: 'school.requestCorrection', count: 9 },
      { key: 'beta.join', count: 6 }, { key: 'account.deleteAccount', count: 1 }, { key: 'chat.react', count: 1 },
    ],
    traffic: {
      visitors: sum('visitors'), views,
      referrers: [{ key: 'google.com', count: 41 }, { key: 'friendsacademy.schoology.com', count: 23 }, { key: 'instagram.com', count: 12 }, { key: 'bing.com', count: 3 }],
      devices: [{ key: 'mobile', count: 1104 }, { key: 'desktop', count: 412 }, { key: 'tablet', count: 37 }],
      browsers: [{ key: 'Safari', count: 912 }, { key: 'Chrome', count: 561 }, { key: 'Edge', count: 48 }, { key: 'Firefox', count: 21 }, { key: 'Samsung Internet', count: 11 }],
      os: [{ key: 'iOS', count: 1003 }, { key: 'macOS', count: 251 }, { key: 'Windows', count: 168 }, { key: 'Android', count: 98 }, { key: 'ChromeOS', count: 33 }],
      standalone: 642, browser: 911, installs: 14,
    },
    errors: {
      total: sum('errors'), client: sum('errors') - 6, server: 6,
      top: [
        { fingerprint: 'e1', side: 'client', kind: 'error', message: "TypeError: Cannot read properties of undefined (reading 'periods') while rendering the timetable block for a day the school marked as closed after the schedule had already synced to this device", source: '/_next/static/chunks/app/page-4f2a9c.js:1:48211', pages: ['today', 'schedule'], count: 9, firstSeen: addDays(to, -11), lastSeen: to },
        { fingerprint: 'e2', side: 'client', kind: 'rejection', message: 'Failed to fetch', source: null, pages: ['tasks'], count: 5, firstSeen: addDays(to, -9), lastSeen: addDays(to, -1) },
        { fingerprint: 'e3', side: 'server', kind: 'server', message: 'chat.send: TOO_MANY_REQUESTS', source: null, pages: ['messages'], count: 4, firstSeen: addDays(to, -6), lastSeen: addDays(to, -2) },
        { fingerprint: 'e4', side: 'server', kind: 'server', message: 'scan.schedule: INTERNAL_SERVER_ERROR', source: null, pages: [], count: 2, firstSeen: addDays(to, -4), lastSeen: addDays(to, -4) },
        { fingerprint: 'e5', side: 'client', kind: 'error', message: 'ResizeObserver loop completed with undelivered notifications.', source: '/_next/static/chunks/2117-a1b2c3.js:2:991', pages: ['classes'], count: 1, firstSeen: addDays(to, -3), lastSeen: addDays(to, -3) },
      ],
    },
    speed: [
      { name: 'LCP', p75: 2140, samples: 812, good: 0.81, poor: 0.04, pages: [{ page: 'today', p75: 1980, samples: 402 }, { page: 'schedule', p75: 2310, samples: 151 }, { page: 'tasks', p75: 2050, samples: 122 }, { page: 'landing', p75: 3120, samples: 61 }, { page: 'messages', p75: 4410, samples: 14 }, { page: 'help', p75: 1640, samples: 6 }] },
      { name: 'INP', p75: 236, samples: 604, good: 0.68, poor: 0.07, pages: [{ page: 'today', p75: 180, samples: 300 }, { page: 'schedule', p75: 290, samples: 120 }, { page: 'tasks', p75: 340, samples: 140 }, { page: 'messages', p75: 520, samples: 12 }] },
      { name: 'CLS', p75: 0.04, samples: 790, good: 0.92, poor: 0.02, pages: [{ page: 'today', p75: 0.03, samples: 398 }, { page: 'schedule', p75: 0.12, samples: 149 }, { page: 'tasks', p75: 0.02, samples: 120 }, { page: 'landing', p75: 0.31, samples: 58 }] },
      { name: 'FCP', p75: 1420, samples: 830, good: 0.86, poor: 0.03, pages: [{ page: 'today', p75: 1300, samples: 410 }, { page: 'landing', p75: 1880, samples: 64 }] },
      { name: 'TTFB', p75: 410, samples: 14, good: 0.9, poor: 0, pages: [{ page: 'today', p75: 380, samples: 9 }, { page: 'landing', p75: 520, samples: 5 }] },
    ],
  };
}

/** A report for a range with no activity at all, after collection started. */
export function emptyAnalyticsReport(collectingSince: string | null = '2026-12-09', days: AnalyticsRange = 30, to = '2026-12-09'): AnalyticsReport {
  const from = addDays(to, -(days - 1));
  return {
    range: { days, from, to, timeZone: 'America/New_York' }, collectingSince,
    overview: { dau: 0, wau: 0, mau: 0, accounts: collectingSince ? 0 : 12, signups: 0, signupsPrevious: 0, active: 0, activePrevious: 0 },
    daily: Array.from({ length: days }, (_, index) => ({ date: addDays(from, index), active: 0, signups: 0, visitors: 0, views: 0, errors: 0 })),
    retention: [], schools: [], pages: [], actions: [],
    traffic: { visitors: 0, views: 0, referrers: [], devices: [], browsers: [], os: [], standalone: 0, browser: 0, installs: 0 },
    errors: { total: 0, client: 0, server: 0, top: [] },
    speed: (['LCP', 'INP', 'CLS', 'FCP', 'TTFB'] as const).map((name) => ({ name, p75: null, samples: 0, good: 0, poor: 0, pages: [] })),
  };
}
