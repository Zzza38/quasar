import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ANALYTICS_BETA, type AnalyticsRange, type AnalyticsReport } from '@/domain/analytics';
import { staffAccess } from '@/domain/staff';
import { Admin, type AdminBoot } from './admin';
import { AnalyticsDashboard, formatVital, humanizeAction, rateVital } from './admin-analytics';
import { analyticsFixture, emptyAnalyticsReport } from './admin-analytics.fixture';
import { formatCount, niceTicks } from './admin-charts';

const render = (report: AnalyticsReport | null, days: AnalyticsRange = 30, extra: { loading?: boolean; error?: string } = {}) =>
  renderToStaticMarkup(createElement(AnalyticsDashboard, { report, days, onDaysChange: () => {}, onRefresh: () => {}, ...extra }));

describe('analytics dashboard', () => {
  it('renders every section for a realistic report', () => {
    const html = render(analyticsFixture());
    for (const heading of ['Analytics', 'Activity', 'Retention', 'Schools', 'Pages and features', 'Traffic', 'Errors', 'Speed']) expect(html).toContain(`>${heading}</h2>`);
    expect(html).toContain('Collecting since Nov 27, 2026');
    // The range control is the shadcn Segmented (a Radix toggle group), with 30 days chosen.
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="Date range"|aria-label="Date range"[^>]*role="radiogroup"/);
    expect(html).toMatch(/aria-checked="true"[^>]*>30 days</);
    // Days before collecting started are hatched, not plotted as zero.
    expect(html).toContain('No data yet');
    expect(html).toContain('No data before Nov 27.');
    // The previous 30 days were never recorded, so there's no delta for active accounts; sign-ups come from accounts.
    expect(html).toContain('No earlier data to compare');
    expect(html).toContain('vs 44 in the previous 30 days');
    // Schools, including the row for accounts without one.
    expect(html).toContain('Harbor High School');
    expect(html).toContain('No school yet');
    // Actions are readable, with the raw procedure path kept beside them.
    expect(html).toContain('Schedule › Save override');
    expect(html).toContain('>schedule.saveOverride</code>');
    expect(html).toContain('Show 1 more');
    // Retention: future and pre-collection weeks are empty cells, not 0%.
    expect(html).toContain('<span class="sr-only">No data</span>');
    expect(html).not.toMatch(/>0%<\/td>/);
    // Errors keep the full long message available.
    expect(html).toContain('while rendering the timetable block for a day the school marked as closed after the schedule had already synced to this device');
    expect(html).toContain('Unhandled promise');
    // Speed: rated vitals with units, and too-few-samples vitals and cells called out.
    expect(html).toContain('2.1 s');
    expect(html).toContain('236 ms');
    expect(html).toContain('>0.04<');
    expect(html).toContain('Needs improvement');
    expect(html).toContain('Not enough data');
    expect(html).toContain('only 14 samples');
    // Charts carry text alternatives and table views.
    expect(html).toContain('aria-label="Daily active accounts and sign-ups, Nov 27 to Dec 9.');
    expect(html).toContain('Show as a table');
  });

  it('compares with a partly recorded previous range', () => {
    const html = render(analyticsFixture(7), 7);
    expect(html).toContain('vs 104 in the previous 7 days');
    expect(html).toContain('Earlier period only partly recorded');
    expect(html).not.toContain('No data yet');
  });

  it('renders an empty report calmly', () => {
    const html = render(emptyAnalyticsReport());
    expect(html).toContain('No page views in this range.');
    expect(html).toContain('No errors in this range.');
    expect(html).toContain('No sign-up weeks in the last eight weeks yet.');
    expect(html).toContain('Not enough data');
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Infinity');
  });

  it('explains that nothing is recorded before the first visit', () => {
    const html = render(emptyAnalyticsReport(null));
    expect(html).toContain('No visits recorded yet');
    expect(html).toContain('Numbers show up here after the first visits once analytics is deployed.');
    expect(html).toContain('>Accounts<');
    expect(html).not.toContain('>Activity</h2>');
    expect(html).not.toContain('NaN');
  });

  it('shows a load error and keeps the previous numbers faded while reloading', () => {
    expect(render(null, 30, { error: 'You need to sign in again.' })).toContain('You need to sign in again.');
    expect(render(analyticsFixture(), 30, { loading: true })).toContain('opacity-60');
  });
});

describe('analytics formatting', () => {
  it('humanizes procedure paths', () => {
    expect(humanizeAction('tasks.save')).toBe('Tasks › Save');
    expect(humanizeAction('chat.sendMessage')).toBe('Chat › Send message');
  });

  it('formats and rates vitals against the shared thresholds', () => {
    expect(formatVital('LCP', 2140)).toBe('2.1 s');
    expect(formatVital('INP', 236.4)).toBe('236 ms');
    expect(formatVital('CLS', 0.1)).toBe('0.10');
    expect(rateVital('LCP', 2500)).toBe('good');
    expect(rateVital('INP', 300)).toBe('needs');
    expect(rateVital('CLS', 0.3)).toBe('poor');
  });

  it('picks round axis ticks and compact counts', () => {
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(3)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(97)).toEqual([0, 25, 50, 75, 100]);
    expect(formatCount(1284)).toBe('1,284');
    expect(formatCount(12_900)).toBe('12.9K');
  });
});

describe('analytics tab', () => {
  const owner = staffAccess('owner')!;
  const boot = (betas: AdminBoot['betas']): AdminBoot => ({ accountId: 'owner', isAdmin: true, staff: owner, betas, adminReady: true });

  it('shows only for the owner in the analytics beta', () => {
    const beta = { key: ANALYTICS_BETA, name: 'Site analytics' } as AdminBoot['betas'][number];
    expect(renderToStaticMarkup(createElement(Admin, { initial: boot([beta]) }))).toContain('>Analytics</button>');
    expect(renderToStaticMarkup(createElement(Admin, { initial: boot([]) }))).not.toContain('>Analytics</button>');
    const manager: AdminBoot = { accountId: 'manager', isAdmin: false, staff: { ...staffAccess('school-manager')!, schoolId: 's', schoolName: 'Harbor High' }, betas: [beta], adminReady: true };
    expect(renderToStaticMarkup(createElement(Admin, { initial: manager }))).not.toContain('>Analytics</button>');
  });
});
