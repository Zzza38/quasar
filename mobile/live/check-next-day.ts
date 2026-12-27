import assert from 'node:assert/strict';
import { emptyPersonalSchedule, resolveDay, scheduleSchema } from '../generated/schedule';
import { nextSchoolDay } from '../nextSchoolDay';

const friday = '2026-03-06';
const school = scheduleSchema.parse({
  version: 1, timeZone: 'America/New_York',
  periods: [{ id: 'A', label: 'A', kind: 'class' }],
  cycleDays: [{ id: 'one', label: 'Day 1', slots: [{ id: 'first', periodId: 'A', start: '08:00', end: '09:00' }] }],
  anchorDate: friday, anchorCycleDayId: 'one', schoolWeekdays: [1, 2, 3, 4, 5], advanceWeekdays: [1, 2, 3, 4, 5],
  exceptions: [],
});
const personal = emptyPersonalSchedule();
personal.classes.push({ id: 'physics', name: 'Physics', room: '303' });
personal.assignments.A = 'physics';
const today = { ...resolveDay(school, friday, personal), dateLabel: 'Friday' };
const monday = nextSchoolDay(school, personal, today);
assert.equal(monday?.dateLabel, 'Monday, Mar 9');
assert.equal(monday?.first.class?.name, 'Physics');
assert.equal(monday?.first.startAt, '2026-03-09T12:00:00Z'); // After the DST change.

school.exceptions = [{ kind: 'closure', date: '2026-03-09', advanceCycle: false }];
personal.dateOverrides = [{ date: '2026-03-10', closed: true }, { date: '2026-03-11', shiftMinutes: 30 }];
const next = nextSchoolDay(school, personal, today);
assert.equal(next?.dateLabel, 'Wednesday, Mar 11');
assert.equal(next?.first.start, '08:30');
assert.equal(next?.first.class?.room, '303');
assert.equal(nextSchoolDay(school, personal, { ...today, periods: [] }), undefined);
console.log('Verified next school day across a weekend, DST, closures and personal changes.');
