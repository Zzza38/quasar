import { Temporal } from '@js-temporal/polyfill';
import { z } from 'zod';
import { cycleDaySlots, cycleDaysWithPeriod, effectiveSchedule, type PersonalSchedule, type ResolvedDay, type ResolvedPeriod, type Schedule } from './schedule';

/**
 * Status indicators (beta `status-indicators`): a dot on a friend's picture that says whether they can be bothered,
 * and a few words about where they are. Friends only (src/server/status.ts enforces it), text only, never GPS.
 *
 * A status comes from one of two places:
 * - Manual: availability and location the student set by hand, until a time or until they change it.
 * - Automatic ("Automatically set per class", on by default): follows the student's own resolved timetable. A class
 *   reads Busy, "In Chemistry"; a free block, lunch or another non-class period uses the student's rule for that
 *   period, or a sensible default. Outside the school day, on days off or with no timetable there is no automatic status.
 * A manual status beats the automatic one while it lasts. Both are resolved on the viewer's device, from the friend's
 * timetable the workspace already holds, so the dot follows the clock without asking the server.
 */

export { STATUS_BETA } from './betas';

export const AVAILABILITIES = ['available', 'busy', 'away', 'invisible'] as const;
export type Availability = typeof AVAILABILITIES[number];
export const availabilitySchema = z.enum(AVAILABILITIES);
export const AVAILABILITY_LABELS: Record<Availability, string> = { available: 'Available', busy: 'Busy', away: 'Away', invisible: 'Invisible' };
export const AVAILABILITY_HINTS: Record<Availability, string> = {
  available: 'Friends can come find you or message you.',
  busy: 'Asks friends not to bother you. Notifications still arrive as usual.',
  away: 'You’re not around right now.',
  invisible: 'You appear offline. Friends see no dot and no location.',
};

/** Quick picks for where you are. Anything else is custom text, up to STATUS_LOCATION_MAX characters. */
export const LOCATION_PRESETS = ['Library', 'Cafeteria', 'Commons', 'Gym', 'Outside', 'Off campus'] as const;
export const STATUS_LOCATION_MAX = 40;

/** Control and format characters (zero-width joiners, direction overrides) never show in a status. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
/** Location text as stored: invisible characters out, runs of whitespace as one space, trimmed. Filtering slurs is the server's job. */
export function tidyLocation(text: string): string {
  return text.replace(INVISIBLE, '').replace(/\s+/gu, ' ').trim();
}
/** A location as typed: tidied, then at most STATUS_LOCATION_MAX characters. Longer text is refused rather than cut. */
export const locationSchema = z.string().max(STATUS_LOCATION_MAX * 4).transform(tidyLocation)
  .pipe(z.string().max(STATUS_LOCATION_MAX, `Keep the location to ${STATUS_LOCATION_MAX} characters.`));

const periodIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/);
/** What the student is, and where, during one free, lunch or other period of their rotation. */
export const statusRuleSchema = z.strictObject({ availability: availabilitySchema, location: locationSchema });
export type StatusRule = z.infer<typeof statusRuleSchema>;
export const STATUS_RULE_LIMIT = 60;
export const statusRulesSchema = z.record(periodIdSchema, statusRuleSchema)
  .refine(rules => Object.keys(rules).length <= STATUS_RULE_LIMIT, `Up to ${STATUS_RULE_LIMIT} period rules.`);
export type StatusRules = z.infer<typeof statusRulesSchema>;

/** A status set by hand. `until` null lasts until the student changes it. */
export type ManualStatus = { availability: Availability; location: string; until: string | null };
/** The student's own status settings, as stored on the server and sent back in their workspace. */
export type StatusSettings = { auto: boolean; rules: StatusRules; manual: ManualStatus | null };
export const DEFAULT_STATUS_SETTINGS: StatusSettings = { auto: true, rules: {}, manual: null };

/** A friend's status settings as the server shares them (src/server/status.ts): only what the viewer may see. */
export type FriendStatus = { id: string } & StatusSettings;

/** Where a resolved status came from. `between` is the gap between two periods of the school day. */
export type StatusSource = 'manual' | 'class' | 'free' | 'lunch' | 'other' | 'between';
export type ResolvedStatus = { availability: Availability; location: string; source: StatusSource; until: string | null };

/** Manual durations offered in the picker. */
export const DURATIONS = ['period', 'hour', 'tomorrow', 'forever'] as const;
export type StatusDuration = typeof DURATIONS[number];
export const DURATION_LABELS: Record<StatusDuration, string> = { period: 'Until this period ends', hour: '1 hour', tomorrow: 'Until tomorrow', forever: 'Until I change it' };

/* ---------- Periods a rule can apply to ---------- */

/** Periods that are not lessons but not free time either keep the default Busy unless their label says break. */
const BREAK_LABEL = /\b(break|recess|snack|passing|free|flex|lunch|study hall|open time|unstructured|activity period)\b/i;

export type RuleKind = 'free' | 'lunch' | 'other';
/** A period in the student's rotation that takes a rule: a block they marked free, a lunch, or another non-class period. */
export type RuleTarget = { periodId: string; label: string; kind: RuleKind; days: string[] };

/** The rule used when the student never set one for this period. */
export function defaultRule(kind: RuleKind, label: string): StatusRule {
  if (kind === 'free') return { availability: 'available', location: 'Free period' };
  if (kind === 'lunch') return { availability: 'available', location: 'At lunch' };
  return BREAK_LABEL.test(label) ? { availability: 'available', location: label } : { availability: 'busy', location: `In ${label}` };
}

/**
 * Free blocks, lunches and other non-class periods (with no class placed on them) that meet in the student's rotation, free blocks first, then lunch,
 * then the rest, each in the order the school lists its periods. `school` is the school's schedule (grade and private
 * schedules are applied here, as resolveDay does).
 */
export function ruleTargets(school: Schedule, personal: PersonalSchedule): RuleTarget[] {
  const schedule = effectiveSchedule(school, personal);
  const meets = new Set(schedule.cycleDays.flatMap(day => cycleDaySlots(day, personal).map(slot => slot.periodId)));
  const classIds = new Set(personal.classes.map(cls => cls.id));
  const targets: RuleTarget[] = [];
  for (const period of schedule.periods) {
    if (!meets.has(period.id)) continue;
    const hasClass = classIds.has(personal.assignments[period.id]);
    const kind: RuleKind | null = period.kind === 'lunch' ? 'lunch' : hasClass ? null : period.kind === 'other' ? 'other'
      : personal.freePeriods?.includes(period.id) ? 'free' : null;
    if (!kind) continue;
    targets.push({ periodId: period.id, label: period.label, kind, days: cycleDaysWithPeriod(schedule, personal, period.id) });
  }
  const order: Record<RuleKind, number> = { free: 0, lunch: 1, other: 2 };
  return targets.sort((a, b) => order[a.kind] - order[b.kind]);
}

/* ---------- Resolving ---------- */

const ms = (iso: string) => new Date(iso).getTime();

/** True while a manual status lasts. */
export function manualActive(manual: ManualStatus | null | undefined, now: Date): manual is ManualStatus {
  return !!manual && (manual.until === null || ms(manual.until) > now.getTime());
}

/** "In Chemistry, Room 204": the class's name and, when the timetable has one, its room. */
function classLocation(period: ResolvedPeriod, formatRoom: (room: string) => string): string {
  const room = period.class?.room?.trim();
  return `In ${period.class!.name}${room ? `, ${formatRoom(room)}` : ''}`;
}

/** A class placed on any period but lunch makes it a class (schools put PE or a lab on an "other" period). */
function ruleKindOf(period: ResolvedPeriod): RuleKind | 'class' {
  if (period.kind === 'lunch') return 'lunch';
  if (period.class) return 'class';
  if (period.kind === 'other') return 'other';
  return period.free ? 'free' : 'class';
}

/**
 * The automatic status at `now` from a resolved school day: null outside it (before the first period, after the
 * last, a closed day, no periods). A class block with nothing set and not marked free reads Busy, "In class".
 */
export function autoStatus(day: ResolvedDay | null, rules: StatusRules, now: Date, formatRoom: (room: string) => string = room => room): ResolvedStatus | null {
  if (!day || day.closed || !day.periods.length) return null;
  const at = now.getTime();
  const first = day.periods[0]!, last = day.periods[day.periods.length - 1]!;
  if (at < ms(first.startAt) || at >= ms(last.endAt)) return null;
  const current = day.periods.find(period => ms(period.startAt) <= at && at < ms(period.endAt));
  if (!current) {
    const next = day.periods.find(period => ms(period.startAt) > at);
    return { availability: 'available', location: 'Between classes', source: 'between', until: next?.startAt ?? null };
  }
  const kind = ruleKindOf(current);
  if (kind === 'class') return { availability: 'busy', location: current.class ? classLocation(current, formatRoom) : 'In class', source: 'class', until: current.endAt };
  const rule = rules[current.periodId] ?? defaultRule(kind, current.label);
  return { availability: rule.availability, location: rule.availability === 'invisible' ? '' : rule.location, source: kind, until: current.endAt };
}

/**
 * What to show for a student right now: their manual status while it lasts, else the automatic one when it is on and
 * a timetable day is known (`day`; null for a friend at another school), else nothing.
 */
export function resolveStatus(settings: StatusSettings | null | undefined, day: ResolvedDay | null, now: Date, formatRoom?: (room: string) => string): ResolvedStatus | null {
  if (!settings) return null;
  if (manualActive(settings.manual, now)) {
    const { availability, location, until } = settings.manual;
    return { availability, location: availability === 'invisible' ? '' : location, source: 'manual', until };
  }
  return settings.auto ? autoStatus(day, settings.rules, now, formatRoom) : null;
}

/** "Busy · In Chemistry", "Available", "Invisible". */
export function statusText(status: Pick<ResolvedStatus, 'availability' | 'location'>): string {
  const label = AVAILABILITY_LABELS[status.availability];
  return status.location && status.availability !== 'invisible' ? `${label} · ${status.location}` : label;
}

/** What a friend sees: invisible is no status at all, so it looks the same as someone who set nothing. */
export function visibleToFriends(status: ResolvedStatus | null): ResolvedStatus | null {
  return status && status.availability !== 'invisible' ? status : null;
}

/* ---------- Manual durations ---------- */

/**
 * When a manual status set at `now` ends, or null for "Until I change it". "Until this period ends" ends with the
 * current period, or at the start of the next one between periods; undefined outside the school day (the picker
 * disables it then). "Until tomorrow" ends at midnight in `timeZone`.
 */
export function durationEnd(duration: StatusDuration, now: Date, timeZone: string, day: ResolvedDay | null): string | null | undefined {
  if (duration === 'forever') return null;
  if (duration === 'hour') return new Date(now.getTime() + 3_600_000).toISOString();
  if (duration === 'tomorrow') {
    const today = Temporal.Instant.from(now.toISOString()).toZonedDateTimeISO(timeZone).toPlainDate();
    return new Date(today.add({ days: 1 }).toZonedDateTime({ timeZone }).epochMilliseconds).toISOString();
  }
  const at = now.getTime();
  if (!day || day.closed || !day.periods.length || at < ms(day.periods[0]!.startAt)) return undefined;
  const period = day.periods.find(entry => at < ms(entry.endAt));
  if (!period) return undefined;
  return ms(period.startAt) <= at ? period.endAt : period.startAt;
}
