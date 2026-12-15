import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { AppState } from './app-state';
import { BetaProvider } from './betas';
import { FeedStep } from './onboarding-feed';

function render(member: boolean, schoologyConnected = false) {
  const state = { context: { user: { id: 'student' }, subscriptions: [], schoologyConnected },
    params: new URLSearchParams(), online: true, timeZone: 'America/New_York' } as unknown as AppState;
  return renderToStaticMarkup(createElement(BetaProvider, {
    accountId: 'student', online: true, refresh: async () => {},
    betas: member ? [{ key: 'schoology-first', name: 'Schoology', description: '', public: false, joinedAt: '' }] : [],
    children: createElement(FeedStep, { state, onDone: () => {}, footer: null }),
  }));
}

it('offers Schoology before the optional iCal instructions', () => {
  const html = render(true);
  expect(html).toContain('IF IT STAYS WHITE FOR 5 SECONDS THEN GO BACK TO THIS PAGE');
  expect(html).toMatch(/Connect Schoology.*Use an iCal link instead/s);
  expect(html).not.toContain('setup-feed-url');
  expect(html).toContain('Skip for now');
});

it('lets a connected student finish without an iCal link', () => {
  const html = render(true, true);
  expect(html).toContain('Schoology connected');
  expect(html).toContain('Finish setup');
  expect(html).not.toContain('Connect Schoology');
});

it('keeps the calendar form open outside the beta', () => {
  const html = render(false);
  expect(html).toContain('setup-feed-url');
  expect(html).not.toContain('Use an iCal link instead');
});
