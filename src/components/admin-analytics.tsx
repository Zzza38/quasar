'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, errorMessage } from '@/client/api';
import { ANALYTICS_RANGES, VITAL_THRESHOLDS, type AnalyticsRange, type AnalyticsReport, type StoredAnalyticsPage, type VitalName } from '@/domain/analytics';
import { addDays, formatDate, instantParts, pluralize } from '@/lib/format';
import { cn } from '@/lib/utils';
import { BarList, Delta, Figure, formatCount, formatShare, HATCH, Legend, SegmentBar, TrendChart, VIZ_VARS, type BarItem } from './admin-charts';
import { Icon } from './icon';
import { Button, Callout, Chip, EmptyState, Hint, Section, Segmented } from './primitives';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

/**
 * The one request this dashboard makes: `admin.analytics.report` (owner only, src/server/analytics.ts). The return
 * type pins it to the shared contract, so a report that drifts from AnalyticsReport fails the build here.
 */
export function fetchAnalyticsReport(days: AnalyticsRange): Promise<AnalyticsReport> {
  return api.admin.analytics.report.query({ days });
}

/**
 * /admin → Analytics (owner only, behind the `site-analytics` beta): who uses Quasar, what they do, what breaks and how
 * fast it is. Loads the report for the chosen range and hands refusals back to the page like the other owner tabs.
 */
export function AnalyticsAdmin({ onAccessLost }: { onAccessLost: (error: unknown) => Promise<boolean> }) {
  const [days, setDays] = useState<AnalyticsRange>(30);
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);
  const load = useCallback(async (range: AnalyticsRange) => {
    const request = ++latest.current;
    setLoading(true);
    try {
      const next = await fetchAnalyticsReport(range);
      if (request === latest.current) { setReport(next); setError(''); }
    } catch (err) {
      if (request === latest.current && !(await onAccessLost(err))) setError(errorMessage(err));
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [onAccessLost]);
  useEffect(() => { void load(days); }, [load, days]);
  return <AnalyticsDashboard report={report} days={days} onDaysChange={setDays} onRefresh={() => void load(days)} loading={loading} error={error} />;
}

const RANGE_OPTIONS = ANALYTICS_RANGES.map((value) => ({ value: String(value) as `${AnalyticsRange}`, label: `${value} days` }));

export const PAGE_LABELS: Record<StoredAnalyticsPage, string> = {
  today: 'Today', landing: 'Landing page', schedule: 'Schedule', tasks: 'Tasks', classes: 'Classes', school: 'School', people: 'People',
  messages: 'Messages', help: 'Help', admin: 'Support tools', offline: 'Offline page', update: 'Update page', moved: 'Moved page', other: 'Other pages',
};

const words = (part: string) => part.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').toLowerCase();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** `tasks.save` → "Tasks › Save", `chat.sendMessage` → "Chat › Send message". */
export function humanizeAction(path: string): string {
  return path.split('.').filter(Boolean).map((part) => capital(words(part))).join(' › ') || path;
}

const VITAL_INFO: Record<VitalName, { title: string; unit: 'ms' | '' }> = {
  LCP: { title: 'Largest contentful paint', unit: 'ms' }, INP: { title: 'Interaction to next paint', unit: 'ms' }, CLS: { title: 'Cumulative layout shift', unit: '' },
  FCP: { title: 'First contentful paint', unit: 'ms' }, TTFB: { title: 'Time to first byte', unit: 'ms' },
};
/** Below this many samples a 75th percentile says little. */
export const MIN_VITAL_SAMPLES = 20;

export function formatVital(name: VitalName, value: number): string {
  if (name === 'CLS') return value.toFixed(2);
  return value >= 1000 ? `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)} s` : `${Math.round(value)} ms`;
}

type Rating = 'good' | 'needs' | 'poor';
export function rateVital(name: VitalName, value: number): Rating {
  const { good, poor } = VITAL_THRESHOLDS[name];
  return value <= good ? 'good' : value > poor ? 'poor' : 'needs';
}
const RATINGS: Record<Rating, { label: string; color: string; icon: 'checkCircle' | 'alert'; chip: 'success' | 'warning' | 'danger' }> = {
  good: { label: 'Good', color: 'var(--viz-good)', icon: 'checkCircle', chip: 'success' },
  needs: { label: 'Needs improvement', color: 'var(--viz-warn)', icon: 'alert', chip: 'warning' },
  poor: { label: 'Poor', color: 'var(--viz-poor)', icon: 'alert', chip: 'danger' },
};

/** A date the report gives as `YYYY-MM-DD`, or an instant, as the day it fell on in the report's time zone. */
function dayOf(value: string, timeZone: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : instantParts(value, timeZone).date;
}

export function AnalyticsDashboard({ report, days, onDaysChange, onRefresh, loading = false, error = '' }: { report: AnalyticsReport | null; days: AnalyticsRange; onDaysChange: (days: AnalyticsRange) => void; onRefresh: () => void; loading?: boolean; error?: string }) {
  const since = report?.collectingSince ?? null;
  const description = !report ? 'Visits, sign-ups, errors and speed across Quasar.' : since
    ? `Collecting since ${formatDate(since, { year: true })}. Days are counted in ${report.range.timeZone.replace(/_/g, ' ')} time; nothing here identifies a person.`
    : 'Nothing recorded yet.';
  return <div className={cn('grid min-w-0 gap-5', VIZ_VARS)}>
    <Section id="analytics-title" title="Analytics" icon="sparkle" description={description}
      action={<>
        <Segmented label="Date range" size="sm" value={String(days) as `${AnalyticsRange}`} options={RANGE_OPTIONS} onChange={(value) => onDaysChange(Number(value) as AnalyticsRange)} />
        <Button size="sm" variant="ghost" icon="refresh" busy={loading} onClick={onRefresh}>Refresh</Button>
      </>}>
      {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
      {!report && !error && <Hint>Loading…</Hint>}
      {report && <div className={cn('grid gap-3 transition-opacity', loading && 'opacity-60')}>
        {!since && <EmptyState icon="sparkle" title="No visits recorded yet">Numbers show up here after the first visits once analytics is deployed. Account totals below come from the database and are already real.</EmptyState>}
        <Overview report={report} />
      </div>}
    </Section>
    {report && since && <div className={cn('grid min-w-0 gap-5 transition-opacity', loading && 'opacity-60')} aria-busy={loading}>
      <Activity report={report} />
      <Retention report={report} />
      <Schools report={report} />
      <PagesAndActions report={report} />
      <Traffic report={report} />
      <Errors report={report} />
      <Speed report={report} />
    </div>}
  </div>;
}

function rangeCoverage(report: AnalyticsReport) {
  const since = report.collectingSince;
  const { from, days } = report.range;
  const previousFrom = addDays(from, -days);
  return {
    /** Collection started inside the range, so "active in range" covers only part of it. */
    partial: !!since && since > from,
    /** Nothing was recorded before the range: there is no previous period to compare with. */
    noPrevious: !since || since >= from,
    /** Collection started inside the previous period, so the comparison is against part of it. */
    partialPrevious: !!since && since > previousFrom && since < from,
  };
}

function Overview({ report }: { report: AnalyticsReport }) {
  const { overview, range } = report;
  const period = `previous ${range.days} days`;
  const coverage = rangeCoverage(report);
  const known = !!report.collectingSince;
  return <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
    <Figure label="Active today" value={known ? formatCount(overview.dau) : '—'} />
    <Figure label="Active, last 7 days" value={known ? formatCount(overview.wau) : '—'} />
    <Figure label="Active, last 30 days" value={known ? formatCount(overview.mau) : '—'} />
    <Figure label={`Active in ${range.days} days`} value={known ? formatCount(overview.active) : '—'}>
      {known && (coverage.noPrevious
        ? <span className="text-xs text-muted-foreground">No earlier data to compare{coverage.partial ? `; counted since ${formatDate(report.collectingSince!)}` : ''}</span>
        : <><Delta current={overview.active} previous={overview.activePrevious} period={period} />{coverage.partialPrevious && <span className="text-[11px] text-muted-foreground">Earlier period only partly recorded</span>}</>)}
    </Figure>
    <Figure label={`Sign-ups in ${range.days} days`} value={formatCount(overview.signups)}><Delta current={overview.signups} previous={overview.signupsPrevious} period={period} /></Figure>
    <Figure label="Accounts" value={formatCount(overview.accounts)}><span className="text-xs text-muted-foreground">All time</span></Figure>
  </div>;
}

function knownIndex(report: AnalyticsReport): number {
  const since = report.collectingSince;
  if (!since) return report.daily.length;
  const index = report.daily.findIndex((day) => day.date >= since);
  return index === -1 ? report.daily.length : index;
}

function Activity({ report }: { report: AnalyticsReport }) {
  const dates = report.daily.map((day) => day.date);
  const known = knownIndex(report);
  return <Section id="analytics-activity" title="Activity" icon="users" description="Accounts that opened Quasar each day, and new sign-ups.">
    <TrendChart label="Daily active accounts and sign-ups" dates={dates} knownFrom={known} height={190} series={[
      { key: 'active', label: 'Active accounts', color: 'var(--viz-1)', values: report.daily.map((day) => day.active), area: true },
      { key: 'signups', label: 'Sign-ups', color: 'var(--viz-2)', values: report.daily.map((day) => day.signups) },
    ]} />
    <div className="grid gap-2 border-t border-border pt-4">
      <h3 className="text-[13px] font-bold">Visitors and page views</h3>
      <TrendChart label="Daily visitors and page views" dates={dates} knownFrom={known} height={110} series={[
        { key: 'views', label: 'Page views', color: 'var(--viz-1)', values: report.daily.map((day) => day.views) },
        { key: 'visitors', label: 'Visitors', color: 'var(--viz-2)', values: report.daily.map((day) => day.visitors) },
      ]} />
    </div>
  </Section>;
}

/** Retention cell fill: the card mixed toward one blue, deeper for a larger share. */
function heat(share: number): string {
  return `color-mix(in oklab, var(--viz-heat) ${Math.round(8 + share * 84)}%, var(--card))`;
}

function Retention({ report }: { report: AnalyticsReport }) {
  const cohorts = report.retention;
  const columns = Math.max(8, ...cohorts.map((cohort) => cohort.weeks.length));
  return <Section id="analytics-retention" title="Retention" icon="calendar" description="Each row is the accounts that signed up in one week (weeks start Monday). Each cell is the share of them active that many weeks later.">
    {cohorts.length === 0 ? <Hint>No sign-up weeks in the last eight weeks yet.</Hint> : <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">0%<span aria-hidden="true" className="h-2 w-20 rounded-full" style={{ background: `linear-gradient(90deg, ${heat(0)}, ${heat(1)})` }} />100%</span>
        <span className="flex items-center gap-1.5"><span aria-hidden="true" className="size-3 rounded-[3px] ring-1 ring-inset ring-border" style={HATCH} />Not yet, or before collecting</span>
      </div>
      <div className="relative min-w-0 overflow-x-auto rounded-xl ring-1 ring-foreground/[0.06]">
        <table className="w-full border-separate border-spacing-[2px] text-xs">
          <caption className="sr-only">Weekly retention by sign-up week</caption>
          <thead><tr>
            <th scope="col" className="sticky left-0 z-[1] bg-card px-2 py-1.5 text-left font-semibold whitespace-nowrap text-muted-foreground">Week of</th>
            <th scope="col" className="px-2 py-1.5 text-right font-semibold text-muted-foreground">Size</th>
            {Array.from({ length: columns }, (_, index) => <th key={index} scope="col" className="px-1 py-1.5 text-center font-semibold whitespace-nowrap text-muted-foreground"><span className="sr-only">Week </span><span aria-hidden="true">Wk </span>{index + 1}</th>)}
          </tr></thead>
          <tbody>{cohorts.map((cohort) => <tr key={cohort.week}>
            <th scope="row" className="sticky left-0 z-[1] bg-card px-2 py-1 text-left font-semibold whitespace-nowrap">{formatDate(cohort.week)}</th>
            <td className="px-2 py-1 text-right tabular-nums text-muted-foreground">{formatCount(cohort.size)}</td>
            {Array.from({ length: columns }, (_, index) => {
              const share = cohort.weeks[index] ?? null;
              if (share === null) return <td key={index} className="h-8 min-w-11 rounded-[4px]" style={HATCH}><span className="sr-only">No data</span></td>;
              return <td key={index} className={cn('h-8 min-w-11 rounded-[4px] px-1 text-center font-semibold tabular-nums', share >= 0.55 ? 'text-white dark:text-foreground' : 'text-foreground')} style={{ background: heat(share) }} title={`${formatShare(share)} of ${pluralize(cohort.size, 'account')} from the week of ${formatDate(cohort.week)} were active in week ${index + 1}`}>{formatShare(share)}</td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </Section>;
}

function Num({ children }: { children: ReactNode }) {
  return <TableCell className="text-right tabular-nums">{children}</TableCell>;
}

function Schools({ report }: { report: AnalyticsReport }) {
  return <Section id="analytics-schools" title="Schools" icon="school" description={`Accounts per school, and what they did in the last ${report.range.days} days.`}>
    {report.schools.length === 0 ? <Hint>No accounts yet.</Hint> : <div className="min-w-0 overflow-hidden rounded-2xl ring-1 ring-foreground/[0.06]"><Table>
      <TableHeader className="bg-muted"><TableRow><TableHead className="sticky left-0 z-[1] bg-muted">School</TableHead><TableHead className="text-right">Accounts</TableHead><TableHead className="text-right">Active</TableHead><TableHead className="text-right">Sign-ups</TableHead><TableHead className="text-right">Views</TableHead></TableRow></TableHeader>
      <TableBody>{report.schools.map((school) => <TableRow key={school.schoolId ?? 'none'}>
        <TableCell className="sticky left-0 z-[1] max-w-[200px] truncate bg-card font-semibold sm:max-w-[320px]" title={school.name}>{school.schoolId === null ? <span className="text-muted-foreground">{school.name || 'No school'}</span> : school.name}</TableCell>
        <Num>{formatCount(school.accounts)}</Num><Num>{formatCount(school.active)}</Num><Num>{formatCount(school.signups)}</Num><Num>{formatCount(school.views)}</Num>
      </TableRow>)}</TableBody>
    </Table></div>}
  </Section>;
}

function SubHeading({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return <div className="flex flex-wrap items-baseline justify-between gap-x-3"><h3 className="text-[13px] font-bold">{children}</h3>{note && <span className="text-xs text-muted-foreground">{note}</span>}</div>;
}

function PagesAndActions({ report }: { report: AnalyticsReport }) {
  const totalViews = report.pages.reduce((sum, page) => sum + page.views, 0);
  const pages: BarItem[] = report.pages.map((page) => ({
    key: page.page, label: PAGE_LABELS[page.page] ?? page.page, text: PAGE_LABELS[page.page] ?? page.page, value: page.views,
    parts: [{ value: page.views - page.signedOut, color: 'var(--viz-1)', label: 'signed in' }, { value: page.signedOut, color: 'var(--viz-2)', label: 'signed out' }],
  }));
  const totalActions = report.actions.reduce((sum, action) => sum + action.count, 0);
  const actions: BarItem[] = report.actions.map((action) => ({
    key: action.key, text: humanizeAction(action.key), value: action.count,
    label: <span className="flex min-w-0 items-baseline gap-2"><span className="truncate">{humanizeAction(action.key)}</span><code className="truncate font-mono text-[11px] text-muted-foreground" title={action.key}>{action.key}</code></span>,
  }));
  return <Section id="analytics-pages" title="Pages and features" icon="layers" description="Where people go, and what they save, send and change.">
    <div className="grid min-w-0 gap-6 lg:grid-cols-2">
      <div className="grid min-w-0 content-start gap-3">
        <SubHeading note={`${formatCount(totalViews)} views`}>Page views</SubHeading>
        <BarList label="Page views by page" items={pages} empty="No page views in this range." legend={[{ label: 'Signed in', color: 'var(--viz-1)' }, { label: 'Signed out', color: 'var(--viz-2)' }]} limit={10} />
      </div>
      <div className="grid min-w-0 content-start gap-3">
        <SubHeading note={`${formatCount(totalActions)} ${totalActions === 1 ? 'action' : 'actions'}`}>Actions</SubHeading>
        <BarList label="Actions by kind" items={actions} empty="No saved changes in this range." limit={10} />
      </div>
    </div>
  </Section>;
}

const DEVICE_LABELS: Record<string, string> = { mobile: 'Phone', phone: 'Phone', tablet: 'Tablet', desktop: 'Computer' };
function breakdownItems(entries: Array<{ key: string; count: number }>, label: (key: string) => string = (key) => key): BarItem[] {
  return entries.map((entry) => ({ key: entry.key || '(none)', label: label(entry.key), text: label(entry.key), value: entry.count }));
}

function Traffic({ report }: { report: AnalyticsReport }) {
  const { traffic } = report;
  const loads = traffic.standalone + traffic.browser;
  return <Section id="analytics-traffic" title="Traffic" icon="externalLink" description="Visitors are counted once a day each, signed in or not.">
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      <Figure label="Visitors" value={formatCount(traffic.visitors)}><span className="text-xs text-muted-foreground">Daily, added up</span></Figure>
      <Figure label="Page views" value={formatCount(traffic.views)} />
      <Figure label="Opened as the app" value={loads ? formatShare(traffic.standalone / loads) : '—'}><span className="text-xs text-muted-foreground">{formatCount(traffic.standalone)} of {formatCount(loads)} loads</span></Figure>
      <Figure label="Installs" value={formatCount(traffic.installs)}><span className="text-xs text-muted-foreground">Added to a home screen</span></Figure>
    </div>
    <div className="grid gap-2 rounded-xl bg-muted/70 px-3.5 py-3 ring-1 ring-inset ring-foreground/[0.04]">
      <SubHeading note={`${formatCount(loads)} ${loads === 1 ? 'page load' : 'page loads'}`}>Installed app vs browser</SubHeading>
      <SegmentBar label="Page loads" parts={[{ value: traffic.standalone, color: 'var(--viz-1)', label: 'installed app' }, { value: traffic.browser, color: 'var(--viz-2)', label: 'browser tab' }]} />
      <Legend items={[
        { label: <>Installed app <strong className="font-semibold text-foreground tabular-nums">{loads ? formatShare(traffic.standalone / loads) : '—'}</strong></>, color: 'var(--viz-1)', shape: 'square' },
        { label: <>Browser tab <strong className="font-semibold text-foreground tabular-nums">{loads ? formatShare(traffic.browser / loads) : '—'}</strong></>, color: 'var(--viz-2)', shape: 'square' },
      ]} />
    </div>
    <div className="grid min-w-0 gap-6 sm:grid-cols-2">
      <div className="grid min-w-0 content-start gap-3"><SubHeading>Referrers</SubHeading><BarList label="Referrers" items={breakdownItems(traffic.referrers, (key) => key || 'Direct')} empty="No visits from other sites yet." limit={6} /></div>
      <div className="grid min-w-0 content-start gap-3"><SubHeading>Devices</SubHeading><BarList label="Devices" items={breakdownItems(traffic.devices, (key) => DEVICE_LABELS[key.toLowerCase()] ?? (capital(key) || 'Unknown'))} limit={6} /></div>
      <div className="grid min-w-0 content-start gap-3"><SubHeading>Browsers</SubHeading><BarList label="Browsers" items={breakdownItems(traffic.browsers, (key) => key || 'Unknown')} limit={6} /></div>
      <div className="grid min-w-0 content-start gap-3"><SubHeading>Operating systems</SubHeading><BarList label="Operating systems" items={breakdownItems(traffic.os, (key) => key || 'Unknown')} limit={6} /></div>
    </div>
  </Section>;
}

function Errors({ report }: { report: AnalyticsReport }) {
  const { errors } = report;
  const zone = report.range.timeZone;
  return <Section id="analytics-errors" title="Errors" icon="alert" description="Uncaught errors in browsers, and failed requests on the server.">
    <div className="grid grid-cols-3 gap-2.5">
      <Figure label="All errors" value={formatCount(errors.total)} />
      <Figure label="In browsers" value={formatCount(errors.client)} />
      <Figure label="On the server" value={formatCount(errors.server)} />
    </div>
    {errors.top.length === 0 ? <Hint className="flex items-center gap-1.5"><Icon name="checkCircle" size={14} />No errors in this range.</Hint> : <div className="min-w-0 overflow-hidden rounded-2xl ring-1 ring-foreground/[0.06]"><Table className="text-[13px]">
      <TableHeader className="bg-muted/70"><TableRow><TableHead>Error</TableHead><TableHead>Where</TableHead><TableHead>Pages</TableHead><TableHead className="text-right">Count</TableHead><TableHead>First seen</TableHead><TableHead>Last seen</TableHead></TableRow></TableHeader>
      <TableBody>{errors.top.map((entry) => <TableRow key={entry.fingerprint} className="align-top">
        <TableCell className="w-[44%] max-w-[340px] min-w-[200px] whitespace-normal">
          <details className="group min-w-0">
            <summary className="cursor-pointer list-none truncate font-mono text-[12px] font-semibold group-open:whitespace-normal group-open:break-words [&::-webkit-details-marker]:hidden" title={entry.message}>{entry.message}</summary>
          </details>
          {entry.source && <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={entry.source}>{entry.source}</p>}
        </TableCell>
        <TableCell><Chip tone={entry.side === 'server' ? 'warning' : 'neutral'}>{entry.side === 'server' ? 'Server' : 'Browser'}</Chip>{entry.kind && entry.kind !== 'error' && entry.side === 'client' && <Hint className="mt-1">{entry.kind === 'rejection' ? 'Unhandled promise' : entry.kind}</Hint>}</TableCell>
        <TableCell className="max-w-[180px] whitespace-normal text-muted-foreground">{entry.pages.length ? entry.pages.map((page) => PAGE_LABELS[page] ?? page).join(', ') : '—'}</TableCell>
        <Num>{formatCount(entry.count)}</Num>
        <TableCell className="whitespace-nowrap text-muted-foreground">{formatDate(dayOf(entry.firstSeen, zone))}</TableCell>
        <TableCell className="whitespace-nowrap text-muted-foreground">{formatDate(dayOf(entry.lastSeen, zone))}</TableCell>
      </TableRow>)}</TableBody>
    </Table></div>}
  </Section>;
}

function RatingLabel({ rating }: { rating: Rating }) {
  const info = RATINGS[rating];
  return <Chip tone={info.chip} icon={info.icon}>{info.label}</Chip>;
}

function Speed({ report }: { report: AnalyticsReport }) {
  const pages = [...new Set(report.speed.flatMap((vital) => vital.pages.map((page) => page.page)))];
  const lookup = new Map(report.speed.map((vital) => [vital.name, new Map(vital.pages.map((page) => [page.page, page]))]));
  const order = (page: StoredAnalyticsPage) => -Math.max(0, ...report.speed.map((vital) => lookup.get(vital.name)?.get(page)?.samples ?? 0));
  pages.sort((a, b) => order(a) - order(b));
  return <Section id="analytics-speed" title="Speed" icon="clock" description={`Core Web Vitals at the 75th percentile: three in four page loads were at least this fast. Ratings use web.dev’s thresholds; under ${MIN_VITAL_SAMPLES} samples there isn’t enough data to rate.`}>
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-5">
      {report.speed.map((vital) => {
        const enough = vital.p75 !== null && vital.samples >= MIN_VITAL_SAMPLES;
        const needs = Math.max(0, 1 - vital.good - vital.poor);
        return <div key={vital.name} className="grid min-w-0 content-start gap-2 rounded-xl bg-muted/70 px-3.5 py-3 ring-1 ring-inset ring-foreground/[0.04]">
          <div className="grid gap-0">
            <span className="text-xs font-bold">{vital.name}</span>
            <span className="truncate text-[11px] text-muted-foreground" title={VITAL_INFO[vital.name].title}>{VITAL_INFO[vital.name].title}</span>
          </div>
          {enough ? <>
            <strong className="text-[22px] font-extrabold leading-tight tracking-tight">{formatVital(vital.name, vital.p75!)}</strong>
            <div><RatingLabel rating={rateVital(vital.name, vital.p75!)} /></div>
            <SegmentBar label={`${vital.name} samples`} parts={[{ value: vital.good, color: RATINGS.good.color, label: 'good' }, { value: needs, color: RATINGS.needs.color, label: 'needs improvement' }, { value: vital.poor, color: RATINGS.poor.color, label: 'poor' }]} />
            <span className="text-[11px] text-muted-foreground tabular-nums">{formatShare(vital.good)} good · {formatShare(needs)} needs · {formatShare(vital.poor)} poor</span>
          </> : <>
            <strong className="text-[15px] font-bold leading-tight text-muted-foreground">Not enough data</strong>
            {vital.p75 !== null && <span className="text-[11px] text-muted-foreground">So far {formatVital(vital.name, vital.p75)}</span>}
          </>}
          <span className="text-[11px] text-muted-foreground">{pluralize(vital.samples, 'sample')}</span>
        </div>;
      })}
    </div>
    <Legend items={(['good', 'needs', 'poor'] as const).map((rating) => ({ label: RATINGS[rating].label, color: RATINGS[rating].color, shape: 'square' as const }))} />
    {pages.length > 0 && <div className="grid gap-2">
      <SubHeading note={`Faded values have fewer than ${MIN_VITAL_SAMPLES} samples`}>By page</SubHeading>
      <div className="min-w-0 overflow-hidden rounded-2xl ring-1 ring-foreground/[0.06]"><Table className="text-[13px]">
        <TableHeader className="bg-muted"><TableRow><TableHead className="sticky left-0 z-[1] bg-muted">Page</TableHead>{report.speed.map((vital) => <TableHead key={vital.name} className="text-right">{vital.name}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{pages.map((page) => <TableRow key={page}>
          <TableCell className="sticky left-0 z-[1] bg-card font-semibold">{PAGE_LABELS[page] ?? page}</TableCell>
          {report.speed.map((vital) => {
            const entry = lookup.get(vital.name)?.get(page);
            if (!entry) return <TableCell key={vital.name} className="text-right text-muted-foreground"><span aria-hidden="true">—</span><span className="sr-only">No samples</span></TableCell>;
            const enough = entry.samples >= MIN_VITAL_SAMPLES;
            const rating = rateVital(vital.name, entry.p75);
            return <TableCell key={vital.name} className={cn('text-right tabular-nums', !enough && 'text-muted-foreground/70')} title={`${formatVital(vital.name, entry.p75)} from ${pluralize(entry.samples, 'sample')}${enough ? `: ${RATINGS[rating].label}` : ''}`}>
              <span className="inline-flex items-center justify-end gap-1.5">
                {enough && <span aria-hidden="true" className="size-2 rounded-full" style={{ background: RATINGS[rating].color }} />}
                {formatVital(vital.name, entry.p75)}
                <span className="sr-only">{enough ? `, ${RATINGS[rating].label}` : `, only ${pluralize(entry.samples, 'sample')}`}</span>
              </span>
            </TableCell>;
          })}
        </TableRow>)}</TableBody>
      </Table></div>
    </div>}
  </Section>;
}
