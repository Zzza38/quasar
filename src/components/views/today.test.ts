import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NextClass, StudentClass } from '@/domain/schedule';
import { contrastWithWhite } from '@/lib/color';
import { classColor } from '@/lib/format';
import { FollowingBlock, nowCardBase } from './today';

describe('Now card colour', () => {
  it('gives an unassigned period a concrete base that keeps white text at 4.5:1', () => {
    const dot = classColor(undefined, 'other').dot;
    expect(dot.startsWith('var(')).toBe(true);
    const base = nowCardBase(dot);
    expect(base).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastWithWhite(base)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps class and lunch colours, darkened only as far as white text needs', () => {
    for (const dot of [classColor('algebra').dot, classColor(undefined, 'lunch').dot, '#facc15'])
      expect(contrastWithWhite(nowCardBase(dot)), dot).toBeGreaterThanOrEqual(4.5);
    expect(nowCardBase('#1e3a8a')).toBe('#1e3a8a');
  });
});

describe('FollowingBlock', () => {
  const chemistry: StudentClass = { id: 'chem', name: 'Chemistry', color: '#1e3a8a', room: '204', teacher: 'Ms. Okafor' };
  const period = (fields: Partial<NextClass>): NextClass => ({
    slotId: 'slot-3', periodId: 'p3', label: 'Period 3', kind: 'class', start: '10:00', end: '10:50',
    startAt: '2026-12-09T15:00:00Z', endAt: '2026-12-09T15:50:00Z', date: '2026-12-09', cycleDayId: 'a', cycleDayLabel: 'Day A', status: 'upcoming', ...fields,
  });
  const render = (props: Parameters<typeof FollowingBlock>[0]) => renderToStaticMarkup(createElement(FollowingBlock, props));

  it('names a class later the same day with its time, room, teacher and colour', () => {
    const html = render({ period: period({ class: chemistry }), label: 'Next', sameDay: true, today: '2026-12-09' });
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Next: Chemistry"');
    expect(html).toContain('>Chemistry<');
    expect(html).toContain('10:00 AM');
    expect(html).not.toContain('Today');
    expect(html).toContain('Room 204');
    expect(html).toContain('Ms. Okafor');
    expect(html).toContain('#1e3a8a');
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(1);
  });

  it('names a classless period on another day by its label and a day word, with no detail row', () => {
    const lunch = period({ label: 'Lunch', kind: 'lunch', start: '12:15', end: '12:55', date: '2026-12-10', startAt: '2026-12-10T17:15:00Z', endAt: '2026-12-10T17:55:00Z' });
    const html = render({ period: lunch, label: 'Then', sameDay: false, today: '2026-12-09' });
    expect(html).toContain('aria-label="Then: Lunch"');
    expect(html).toContain('Tomorrow 12:15 PM');
    expect(html).not.toContain('<p');
  });

  it('shows a lone teacher without a separator dot', () => {
    const html = render({ period: period({ class: { id: 'art', name: 'Studio Art', teacher: 'Mr. Reyes' } }), label: 'Next', sameDay: true, today: '2026-12-09' });
    expect(html).toContain('Mr. Reyes');
    expect(html).toContain('<p');
    expect(html).not.toContain('aria-hidden');
  });

  it('keeps a room and teacher with the same text as two entries', () => {
    const html = render({ period: period({ class: { id: 'gym', name: 'PE', room: 'Gym', teacher: 'Gym' } }), label: 'Next', sameDay: true, today: '2026-12-09' });
    expect(html.match(/>Gym</g)).toHaveLength(2);
  });
});
