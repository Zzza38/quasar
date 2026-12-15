import { describe, expect, it } from 'vitest';
import { examplePersonalSchedule, exampleSchedule } from './example';
import { markFreePeriod } from './period-status';
import { resolveDay, scheduleSchema, type PersonalSchedule } from './schedule';
import { autoStatus, defaultRule, durationEnd, locationSchema, manualActive, resolveStatus, ruleTargets, statusRulesSchema, statusText, visibleToFriends, type StatusSettings } from './status';

// 2026-09-08 is a Tuesday and Day 1 in America/New_York (UTC-4): A 08:00-09:00, B 09:10-10:10, lunch 10:15-10:45, C 10:50-11:50.
const DATE = '2026-09-08';
const at = (time: string, date = DATE) => new Date(`${date}T${time}:00-04:00`);
const room = (value: string) => /^\d+$/.test(value) ? `Room ${value}` : value;
// B (English) is marked free.
const { B: _english, ...assignments } = examplePersonalSchedule.assignments;
const personal: PersonalSchedule = markFreePeriod({ ...examplePersonalSchedule, assignments }, 'B');
const day = resolveDay(exampleSchedule, DATE, personal);
const auto: StatusSettings = { auto: true, rules: {}, manual: null };

describe('automatic status', () => {
  it('reads Busy in a class, with the class name and room', () => {
    expect(resolveStatus(auto, day, at('08:30'), room)).toEqual({ availability: 'busy', location: 'In Algebra, Room 101', source: 'class', until: day.periods[0]!.endAt });
    expect(statusText(resolveStatus(auto, day, at('11:00'), room)!)).toBe('Busy · In Biology, Lab 2');
  });

  it('uses the default for a free block and lunch, or the student’s rule for that period', () => {
    expect(resolveStatus(auto, day, at('09:30'))).toMatchObject({ availability: 'available', location: 'Free period', source: 'free' });
    expect(resolveStatus(auto, day, at('10:20'))).toMatchObject({ availability: 'available', location: 'At lunch', source: 'lunch' });
    const rules = { B: { availability: 'busy' as const, location: 'Library' }, lunch: { availability: 'available' as const, location: 'Cafeteria' } };
    expect(statusText(resolveStatus({ ...auto, rules }, day, at('09:30'))!)).toBe('Busy · Library');
    expect(statusText(resolveStatus({ ...auto, rules }, day, at('10:20'))!)).toBe('Available · Cafeteria');
  });

  it('is Available between periods and nothing outside the school day or on a day off', () => {
    expect(resolveStatus(auto, day, at('09:05'))).toMatchObject({ availability: 'available', location: 'Between classes', source: 'between', until: day.periods[1]!.startAt });
    expect(resolveStatus(auto, day, at('07:59'))).toBeNull();
    expect(resolveStatus(auto, day, at('11:50'))).toBeNull();
    expect(resolveStatus(auto, resolveDay(exampleSchedule, '2026-09-12', personal), at('10:00', '2026-09-12'))).toBeNull();
    expect(autoStatus(null, {}, at('08:30'))).toBeNull();
  });

  it('reads an unfilled class block as In class, and other periods by their label', () => {
    const empty = resolveDay(exampleSchedule, DATE, { ...personal, assignments: {}, freePeriods: undefined });
    expect(resolveStatus(auto, empty, at('08:30'))).toMatchObject({ availability: 'busy', location: 'In class' });
    expect(defaultRule('other', 'Advisory')).toEqual({ availability: 'busy', location: 'In Advisory' });
    expect(defaultRule('other', 'Morning break')).toEqual({ availability: 'available', location: 'Morning break' });
  });

  it('shows nothing automatic while the switch is off', () => {
    expect(resolveStatus({ ...auto, auto: false }, day, at('08:30'))).toBeNull();
  });
});

describe('manual status', () => {
  const manual = (until: string | null) => ({ ...auto, manual: { availability: 'away' as const, location: 'Gym', until } });

  it('beats the automatic status while it lasts, then automatic takes over again', () => {
    const settings = manual(at('09:00').toISOString());
    expect(resolveStatus(settings, day, at('08:30'))).toMatchObject({ availability: 'away', location: 'Gym', source: 'manual' });
    expect(manualActive(settings.manual, at('09:00'))).toBe(false);
    expect(resolveStatus(settings, day, at('09:30'))).toMatchObject({ availability: 'available', location: 'Free period', source: 'free' });
  });

  it('lasts until changed when it has no end, even with the automatic status off', () => {
    expect(resolveStatus({ ...manual(null), auto: false }, day, at('23:00'))).toMatchObject({ availability: 'away', source: 'manual', until: null });
  });

  it('is the only status for a friend at another school, whose timetable the viewer does not have', () => {
    expect(resolveStatus(manual(null), null, at('08:30'))).toMatchObject({ availability: 'away', location: 'Gym' });
    expect(resolveStatus(auto, null, at('08:30'))).toBeNull();
  });
});

describe('invisible', () => {
  it('drops the location and shows friends nothing at all', () => {
    const settings: StatusSettings = { ...auto, manual: { availability: 'invisible', location: 'Library', until: null } };
    const own = resolveStatus(settings, day, at('08:30'));
    expect(own).toMatchObject({ availability: 'invisible', location: '' });
    expect(statusText(own!)).toBe('Invisible');
    expect(visibleToFriends(own)).toBeNull();
  });

  it('applies per period through a rule', () => {
    const rules = { lunch: { availability: 'invisible' as const, location: 'Cafeteria' } };
    expect(visibleToFriends(resolveStatus({ ...auto, rules }, day, at('10:20')))).toBeNull();
    expect(visibleToFriends(resolveStatus({ ...auto, rules }, day, at('09:30')))).toMatchObject({ location: 'Free period' });
  });
});

describe('rule targets', () => {
  it('lists the free blocks, then lunch, then other non-class periods, with the rotation days they meet', () => {
    const withAdvisory = scheduleSchema.parse({
      ...exampleSchedule,
      periods: [...exampleSchedule.periods, { id: 'adv', label: 'Advisory', kind: 'other' }],
      cycleDays: exampleSchedule.cycleDays.map((entry, index) => index === 0 ? { ...entry, slots: [...entry.slots, { id: 'adv-slot', periodId: 'adv', start: '12:00', end: '12:30' }] } : entry),
    });
    const targets = ruleTargets(withAdvisory, personal);
    expect(targets.map(target => [target.periodId, target.kind])).toEqual([['B', 'free'], ['lunch', 'lunch'], ['adv', 'other']]);
    expect(targets[2]!.days).toEqual(['Day 1']);
    expect(targets[1]!.days).toHaveLength(10);
  });

  it('treats a class placed on an other period as a class, with no rule', () => {
    const withPe = scheduleSchema.parse({
      ...exampleSchedule,
      periods: [...exampleSchedule.periods, { id: 'pe', label: 'Physical Education / Study Hall', kind: 'other' }],
      cycleDays: exampleSchedule.cycleDays.map((entry, index) => index === 0 ? { ...entry, slots: [...entry.slots, { id: 'pe-slot', periodId: 'pe', start: '12:00', end: '12:45' }] } : entry),
    });
    const cardio = { ...personal, classes: [...personal.classes, { id: 'cardio', name: 'Cardio' }], assignments: { ...personal.assignments, pe: 'cardio' } };
    expect(resolveStatus(auto, resolveDay(withPe, DATE, cardio), at('12:10'))).toMatchObject({ availability: 'busy', location: 'In Cardio', source: 'class' });
    expect(resolveStatus(auto, resolveDay(withPe, DATE, personal), at('12:10'))).toMatchObject({ availability: 'available', location: 'Physical Education / Study Hall', source: 'other' });
    expect(ruleTargets(withPe, cardio).map(target => target.periodId)).not.toContain('pe');
    expect(ruleTargets(withPe, personal).map(target => target.periodId)).toContain('pe');
  });

  it('leaves out a block with a class and one that is merely empty', () => {
    expect(ruleTargets(exampleSchedule, examplePersonalSchedule).map(target => target.periodId)).toEqual(['lunch']);
    expect(ruleTargets(exampleSchedule, { ...personal, freePeriods: undefined }).map(target => target.periodId)).toEqual(['lunch']);
  });
});

describe('location text', () => {
  it('tidies whitespace and invisible characters and refuses more than 40 characters', () => {
    expect(locationSchema.parse('  Back​   of the   library ')).toBe('Back of the library');
    expect(locationSchema.safeParse('x'.repeat(41)).success).toBe(false);
    expect(statusRulesSchema.safeParse({ 'bad id!': { availability: 'busy', location: '' } }).success).toBe(false);
  });
});

describe('durations', () => {
  it('ends with the current period, an hour from now, at midnight, or never', () => {
    expect(durationEnd('period', at('08:30'), exampleSchedule.timeZone, day)).toBe(day.periods[0]!.endAt);
    expect(durationEnd('period', at('09:05'), exampleSchedule.timeZone, day)).toBe(day.periods[1]!.startAt);
    expect(durationEnd('period', at('07:00'), exampleSchedule.timeZone, day)).toBeUndefined();
    expect(durationEnd('period', at('12:00'), exampleSchedule.timeZone, day)).toBeUndefined();
    expect(durationEnd('hour', at('08:30'), exampleSchedule.timeZone, day)).toBe(at('09:30').toISOString());
    expect(durationEnd('tomorrow', at('23:30'), exampleSchedule.timeZone, day)).toBe(new Date('2026-09-09T00:00:00-04:00').toISOString());
    expect(durationEnd('forever', at('08:30'), exampleSchedule.timeZone, day)).toBeNull();
  });
});
