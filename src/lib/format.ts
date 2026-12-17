import { Temporal } from '@js-temporal/polyfill';
import { formatTime } from './period-format';
export * from './period-format';

/** YYYY-MM-DD for the given instant in a specific IANA time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return Temporal.Instant.from(now.toISOString()).toZonedDateTimeISO(timeZone).toPlainDate().toString();
}

export function addDays(date: string, days: number): string {
  return Temporal.PlainDate.from(date).add({ days }).toString();
}

/** ISO weekday (Monday=1 … Sunday=7). */
export function weekdayOf(date: string): number {
  return Temporal.PlainDate.from(date).dayOfWeek;
}

/** Monday through Sunday containing the date. */
export function weekOf(date: string): string[] {
  const start = Temporal.PlainDate.from(date).subtract({ days: weekdayOf(date) - 1 });
  return Array.from({ length: 7 }, (_, index) => start.add({ days: index }).toString());
}

/** The month containing the date: its first day, length and "October 2026". */
export function monthOf(date: string): { start: string; days: number; label: string } {
  const first = Temporal.PlainDate.from(date).with({ day: 1 });
  return { start: first.toString(), days: first.daysInMonth, label: first.toLocaleString('en-US', { month: 'long', year: 'numeric' }) };
}

/** Six Sunday-to-Saturday weeks (42 dates) covering the month, starting on the Sunday on or before the 1st (US calendars). */
export function monthGrid(date: string): string[] {
  const start = Temporal.PlainDate.from(monthOf(date).start);
  const sunday = start.subtract({ days: start.dayOfWeek % 7 });
  return Array.from({ length: 42 }, (_, index) => sunday.add({ days: index }).toString());
}

/** Same month and year. */
export function sameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

export function daysBetween(from: string, to: string): number {
  return Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(to)).days;
}

export function formatDate(date: string, options: { weekday?: 'short' | 'long'; year?: boolean } = {}): string {
  return Temporal.PlainDate.from(date).toLocaleString('en-US', {
    ...(options.weekday ? { weekday: options.weekday } : {}),
    month: 'short',
    day: 'numeric',
    ...(options.year ? { year: 'numeric' } : {}),
  });
}

export function formatDateTime(date: string, time: string | null): string {
  return time ? `${formatDate(date, { weekday: 'short' })} · ${formatTime(time)}` : formatDate(date, { weekday: 'short' });
}

/** Today / Tomorrow / Yesterday, else a formatted date. */
export function relativeDate(date: string, today: string, options: { weekday?: 'short' | 'long' } = { weekday: 'short' }): string {
  const delta = daysBetween(today, date);
  if (delta === 0) return 'Today';
  if (delta === 1) return 'Tomorrow';
  if (delta === -1) return 'Yesterday';
  return formatDate(date, options);
}

/**
 * The local date ("YYYY-MM-DD") and 24-hour time ("HH:MM") of an instant in a time zone. Pass the
 * pieces to formatDate / formatTime / relativeDate; never round-trip them through `new Date(date)`.
 */
export function instantParts(iso: string, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '00';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}

/**
 * Chat list time: "now", "5m", "4:12 PM" earlier today, "Yesterday", "Mon" within the last 6 days,
 * otherwise "Sep 3". Days are counted in the student's time zone.
 */
export function chatTime(iso: string, timeZone: string, now: Date): string {
  const elapsed = now.getTime() - new Date(iso).getTime();
  if (elapsed < 60_000) return 'now'; // Includes small clock differences that put the message in the future.
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`;
  const { date, time } = instantParts(iso, timeZone);
  const days = daysBetween(date, todayIn(timeZone, now));
  if (days <= 0) return formatTime(time);
  if (days === 1) return 'Yesterday';
  if (days <= 6) return WEEKDAYS[weekdayOf(date) - 1].short;
  return formatDate(date);
}

export function minutesUntil(instant: string, now: Date): number {
  return Math.round((new Date(instant).getTime() - now.getTime()) / 60_000);
}

/**
 * Whole minutes left on a countdown, rounded up so the time left is never understated: 8:23 left is
 * "9 min", and any time left under a minute is 1, never 0. Already reached or past is 0.
 */
export function minutesLeft(instant: string, now: Date | number): number {
  const ms = new Date(instant).getTime() - (typeof now === 'number' ? now : now.getTime());
  return ms > 0 ? Math.ceil(ms / 60_000) : 0;
}

/** "Eastern Time" for "America/New_York"; the ID itself if the runtime cannot name the zone. */
export function formatTimeZone(id: string): string {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: id, timeZoneName: 'longGeneric' })
      .formatToParts(new Date())
      .find((part) => part.type === 'timeZoneName')?.value;
    return name || id;
  } catch {
    return id;
  }
}

const ID_PATTERN = /[^A-Za-z0-9_-]+/g;
/** Stable ID from a label; guaranteed unique among `taken`. Generated once and kept afterwards. */
export function slugId(label: string, taken: Iterable<string>, fallback = 'item'): string {
  const used = new Set(taken);
  let base = label.trim().replace(ID_PATTERN, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!base || !/^[A-Za-z0-9]/.test(base)) base = `${fallback}${base ? `-${base}` : ''}`;
  let candidate = base;
  let counter = 2;
  while (used.has(candidate)) candidate = `${base}-${counter++}`;
  return candidate;
}

export function randomId(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 12);
}

export const WEEKDAYS = [
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
  { value: 7, short: 'Sun', long: 'Sunday' },
] as const;

export function timeZones(): string[] {
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone');
    if (supported?.length) return supported;
  } catch { /* Older browsers */ }
  return ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'UTC'];
}

export function browserTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * How a task reminder's lead time reads everywhere it is shown: the task editor's choices ("1 hour before",
 * "1 day before") and the conflict tables, so both describe the same saved value the same way.
 */
export function reminderLabel(minutesBefore: number): string {
  if (minutesBefore === 0) return 'At due time';
  if (minutesBefore % 1440 === 0) return `${pluralize(minutesBefore / 1440, 'day')} before`;
  if (minutesBefore % 60 === 0) return `${pluralize(minutesBefore / 60, 'hour')} before`;
  return `${pluralize(minutesBefore, 'minute')} before`;
}
