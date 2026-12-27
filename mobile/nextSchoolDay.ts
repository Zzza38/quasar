import type { Day } from './api';
import { formatDate } from './generated/format';
import { nextClass, type PersonalSchedule, type Schedule } from './generated/schedule';

// Resolve from the last bell in the school's time zone. Adding 24 hours
// would miss rotation changes, closures and the student's own adjustments.
export function nextSchoolDay(schedule: Schedule, personal: PersonalSchedule, today: Day) {
  const end = today.periods.at(-1)?.endAt;
  if (!end) return;
  const first = nextClass(schedule, end, personal);
  if (!first || first.date <= today.date) return;
  return { first, dateLabel: formatDate(first.date, { weekday: 'long' }) };
}
