import { z } from 'zod';

/**
 * Site analytics (README "Analytics"): what the browser may report to POST /api/analytics and what /admin → Analytics
 * reads back. Everything is counted per day in ANALYTICS_TIME_ZONE. Nothing here identifies a person: accounts are only
 * remembered as "active on this day" (for active-user counts and retention), signed-out visitors as a hash that changes
 * every day, and IP addresses and user agents are never stored.
 */
export const ANALYTICS_TIME_ZONE = 'America/New_York';

/**
 * Where a view or error happened. `home` is `/` as the browser sees it; the server records it as `today` for a signed-in
 * account and `landing` for a signed-out visitor.
 */
export const ANALYTICS_PAGES = ['home', 'today', 'landing', 'schedule', 'tasks', 'classes', 'school', 'people', 'messages', 'help', 'admin', 'offline', 'update', 'moved', 'other'] as const;
export type AnalyticsPage = typeof ANALYTICS_PAGES[number];
/** Pages as stored and reported (`home` is resolved before storage). */
export type StoredAnalyticsPage = Exclude<AnalyticsPage, 'home'>;

export const VITAL_NAMES = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB'] as const;
export type VitalName = typeof VITAL_NAMES[number];
/** Web.dev "good" and "poor" thresholds (CLS is unitless, the rest milliseconds). */
export const VITAL_THRESHOLDS: Record<VitalName, { good: number; poor: number }> = {
  LCP: { good: 2500, poor: 4000 }, INP: { good: 200, poor: 500 }, CLS: { good: 0.1, poor: 0.25 }, FCP: { good: 1800, poor: 3000 }, TTFB: { good: 800, poor: 1800 },
};

const page = z.enum(ANALYTICS_PAGES);
/** One thing the browser reports. Device, browser and OS are read from the request on the server, never sent. */
export const analyticsEventSchema = z.discriminatedUnion('t', [
  /** A page view. `entry` is the first view of a page load; only an entry view carries `referrer` (another site's hostname, lowercased, no path). */
  z.object({ t: z.literal('view'), page, entry: z.boolean(), standalone: z.boolean(), referrer: z.string().trim().toLowerCase().regex(/^[a-z0-9.-]{1,253}$/).optional() }).strict(),
  /** The browser's `appinstalled` event: Quasar was installed as an app. */
  z.object({ t: z.literal('install') }).strict(),
  /** An uncaught error or unhandled promise rejection. `source` is a same-origin script path with line and column, no query. */
  z.object({ t: z.literal('error'), page, kind: z.enum(['error', 'rejection']), message: z.string().trim().min(1).max(300), source: z.string().max(200).optional() }).strict(),
  /** One Core Web Vitals measurement for the page it was taken on. */
  z.object({ t: z.literal('vital'), page, name: z.enum(VITAL_NAMES), value: z.number().finite().min(0).max(600_000) }).strict(),
]);
export type AnalyticsEvent = z.infer<typeof analyticsEventSchema>;
/** One POST body. The client batches events and sends them with navigator.sendBeacon (text/plain JSON) or fetch keepalive. */
export const analyticsBatchSchema = z.object({ events: z.array(analyticsEventSchema).min(1).max(25) }).strict();
export const ANALYTICS_ENDPOINT = '/api/analytics';

export const ANALYTICS_RANGES = [7, 30, 90] as const;
export type AnalyticsRange = typeof ANALYTICS_RANGES[number];
export const analyticsReportInputSchema = z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]) });

export type Breakdown = Array<{ key: string; count: number }>;

/** What /admin → Analytics shows (owner only). Dates are `YYYY-MM-DD` in ANALYTICS_TIME_ZONE; every daily series has one entry per day of the range, oldest first, zeros included. */
export interface AnalyticsReport {
  range: { days: AnalyticsRange; from: string; to: string; timeZone: string };
  /** The first day anything was recorded, or null before the first event. Data before this day is unknown, not zero. */
  collectingSince: string | null;
  overview: {
    /** Accounts active today, in the last 7 days, and in the last 30 days (ending today, regardless of range). */
    dau: number; wau: number; mau: number;
    /** All accounts, and accounts created in the range and in the range before it. */
    accounts: number; signups: number; signupsPrevious: number;
    /** Distinct accounts active in the range and in the range before it. */
    active: number; activePrevious: number;
  };
  daily: Array<{ date: string; active: number; signups: number; visitors: number; views: number; errors: number }>;
  /** Weekly cohorts by sign-up week (weeks start Monday), newest last, at most 8. `weeks[k]` is the share (0-1) of the cohort active in week k+1 after it signed up, or null when that week is in the future or before collecting started. */
  retention: Array<{ week: string; size: number; weeks: Array<number | null> }>;
  /** Per school (null school = accounts without one), sorted by active desc. */
  schools: Array<{ schoolId: string | null; name: string; accounts: number; active: number; signups: number; views: number }>;
  /** Page views in the range by page, sorted desc. `signedOut` counts views without a session. */
  pages: Array<{ page: StoredAnalyticsPage; views: number; signedOut: number }>;
  /** Successful tRPC mutations in the range by procedure path (e.g. `tasks.save`), sorted desc: what people actually do. */
  actions: Breakdown;
  traffic: {
    /** Distinct daily visitors summed over the range (signed in or not), and all page views. */
    visitors: number; views: number;
    referrers: Breakdown; devices: Breakdown; browsers: Breakdown; os: Breakdown;
    /** Page loads opened as an installed app vs in a browser tab, and `appinstalled` events. */
    standalone: number; browser: number; installs: number;
  };
  errors: {
    /** Client and server errors in the range. */
    total: number; client: number; server: number;
    /** Grouped by fingerprint, most frequent first, at most 25. `server` messages are `procedure: CODE`. */
    top: Array<{ fingerprint: string; side: 'client' | 'server'; kind: string; message: string; source: string | null; pages: StoredAnalyticsPage[]; count: number; /** ISO instants. */ firstSeen: string; lastSeen: string }>;
  };
  /** Core Web Vitals in the range: 75th percentile, sample count and share rated good / poor, overall and per page (pages with samples only). */
  speed: Array<{ name: VitalName; p75: number | null; samples: number; good: number; poor: number; pages: Array<{ page: StoredAnalyticsPage; p75: number; samples: number }> }>;
}

/** The private beta that shows /admin → Analytics while it is tested (AGENTS.md "Betas"). Collection runs for everyone. */
export const ANALYTICS_BETA = 'site-analytics';
