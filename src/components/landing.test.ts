import { describe, expect, it } from 'vitest';
import { sampleDay } from './landing-schedule';
import { signInErrorMessage, signInReturnPath } from './landing';

describe('signInErrorMessage', () => {
  it('says nothing when the address carries no sign-in error', () => {
    expect(signInErrorMessage(null)).toBeNull();
    expect(signInErrorMessage('')).toBeNull();
  });

  it('explains a Google account refused for an unverified email', () => {
    expect(signInErrorMessage('AccessDenied')).toMatch(/verified the email address/);
  });

  it('asks the student to try again after a cancelled or failed Google round trip', () => {
    for (const code of ['OAuthCallback', 'Callback', 'OAuthSignin', 'Something new']) expect(signInErrorMessage(code)).toMatch(/Sign-in didn’t finish/);
  });

  it('does not blame the student for a server setup fault', () => {
    expect(signInErrorMessage('Configuration')).toMatch(/try again later/);
  });
});

describe('signInReturnPath', () => {
  const origin = 'https://quasar.example';

  it('sends a retry back to the owner console when an /admin sign-in failed', () => {
    // NextAuth hands the callback back as an absolute URL on this origin.
    expect(signInReturnPath('https://quasar.example/admin', origin)).toBe('/admin');
    expect(signInReturnPath('/admin?tab=schools#top', origin)).toBe('/admin?tab=schools#top');
  });

  it('falls back to the home page when there is no callback', () => {
    expect(signInReturnPath(null, origin)).toBe('/');
    expect(signInReturnPath('', origin)).toBe('/');
    expect(signInReturnPath('https://quasar.example', origin)).toBe('/');
  });

  it('never sends a retry to another site', () => {
    for (const value of ['https://evil.example/admin', '//evil.example/admin', '/\\evil.example', 'javascript:alert(1)', 'http://quasar.example/admin']) {
      expect(signInReturnPath(value, origin)).toBe('/');
    }
  });
});

describe('landing schedule demo', () => {
  const minute = 60_000;
  const now = Date.UTC(2026, 11, 15, 9);
  it('advances through passing time and catches up after a suspended tab', () => {
    const biology = sampleDay(0, false, 36 * minute, now);
    expect(biology.next).toMatchObject({ status: 'current', class: { name: 'Biology' } });
    expect(Date.parse(biology.next!.endAt) - now).toBe(14 * minute);
    const passing = sampleDay(0, false, 51 * minute, now);
    expect(passing.next).toMatchObject({ status: 'upcoming', class: { name: 'English' } });
    expect(Date.parse(passing.next!.startAt) - now).toBe(4 * minute);
    expect(sampleDay(0, false, 110 * minute, now).next?.class?.name).toBe('Algebra');
    expect(sampleDay(0, false, 270 * minute, now).finished).toBe(true);
  });

  it('shifts bell times for a delay and holds the rotation over a snow day', () => {
    expect(sampleDay(1, false, 0, now).next?.start).toBe('10:30');
    const snow = sampleDay(2, false, 500 * minute, now);
    expect(snow.closed).toBe(true);
    expect(snow.next).toMatchObject({ date: '2026-12-16', status: 'upcoming', cycleDayLabel: 'Day 4' });
    expect(sampleDay(2, true, 0, now).next).toMatchObject({ date: '2026-12-16', status: 'current' });
  });
});
