import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { sortByDue, taskItems } from '@/components/app-state';
import { cycleDaySlots, effectiveSchedule, emptyPersonalSchedule, nextClass, normalizePersonalSchedule, personalScheduleSchema, resolveDay, type NextClass, type ResolvedPeriod } from '@/domain/schedule';
import type { Entity } from '@/domain/sync';
import { dateSchema, taskSchema, timeSchema } from '@/domain/task';
import { todayIn } from '@/lib/format';
import { reminderInstant } from './notifications';
import { Service } from './service';

const mutation = { accountId: z.uuid(), mutationId: z.uuid() };
const target = { id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), version: z.number().int().positive() };
const title = z.string().trim().min(1).max(300);
const fields = {
  dueDate: dateSchema.nullable().optional(), dueTime: timeSchema.nullable().optional(),
  classId: z.string().min(1).max(100).nullable().optional(), notes: z.string().max(10_000).optional(),
  completed: z.boolean().optional(),
};
export const toolbarChange = z.discriminatedUnion('action', [
  z.strictObject({ ...mutation, action: z.literal('add'), title, ...fields }),
  z.strictObject({ ...mutation, action: z.literal('edit'), ...target, title: title.optional(), ...fields }),
  z.strictObject({ ...mutation, action: z.literal('complete'), ...target, completed: z.boolean().optional() }),
]);
type Change = z.infer<typeof toolbarChange>;

function conflict(message = 'This task changed in Quasar. Refresh and try again.'): never {
  throw new TRPCError({ code: 'CONFLICT', message });
}

function save(service: Service, accountId: string, classIds: Set<string>, change: Change) {
  const { mutationId, action } = change;
  const id = change.action === 'add' ? mutationId : change.id;
  let base: Entity | null = null;
  if (change.action !== 'add') {
    base = service.entity(accountId, id);
    if (!base || base.kind !== 'task' || base.deleted) conflict();
    if (base.version !== change.version) {
      // Only reconstruct an old revision for a genuine retry. Service.sync checks
      // the original request fingerprint before returning its recorded result.
      const prior = service.db.prepare(`SELECT h.entity FROM entity_history h JOIN mutation_receipts r
        ON r.owner_id=h.owner_id WHERE h.owner_id=? AND h.id=? AND h.version=? AND r.mutation_id=?`)
        .pluck().get(accountId, id, change.version, mutationId);
      if (typeof prior !== 'string') conflict();
      base = JSON.parse(prior) as Entity;
    }
  }
  const previous = base ? taskSchema.parse(base.data) : null;
  const data = previous ? { ...previous } : { title: '', notes: '', classId: null, dueDate: null, dueTime: null, completed: false };
  if (change.action !== 'complete') {
    if (change.classId && change.classId !== previous?.classId && !classIds.has(change.classId))
      conflict('This class changed. Refresh and choose a class again.');
    for (const key of ['title', 'notes', 'dueDate', 'dueTime', 'classId'] as const)
      if (change[key] !== undefined) Object.assign(data, { [key]: change[key] });
    if (change.dueDate === null && previous?.dueDate) {
      if (previous.recurrence) conflict('Keep a date for repeating tasks or turn off repeat in Quasar.');
      Object.assign(data, { dueTime: null, reminder: null });
    } else if (previous?.recurrence && change.dueDate && change.dueDate !== previous.dueDate) {
      data.recurrence = { ...previous.recurrence, anchorDate: change.dueDate };
    }
  }
  data.completed = change.completed ?? (action === 'complete' || data.completed);
  const parsed = taskSchema.safeParse(data);
  if (!parsed.success) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Check the task title, date and time in Quasar.' });
  if (service.sync(accountId, { mutationId, id, kind: 'task', base, data: parsed.data }).status !== 'applied') conflict();
}

function periodView(period: ResolvedPeriod) {
  const { label, kind, startAt, endAt } = period;
  return { label, kind, startAt, endAt, name: period.class?.name || (period.free ? 'Free period' : label),
    room: period.class?.room || null, classId: period.class?.id ?? null };
}

// workspace() also writes reconciled schedules and loads integrations and friends.
// The toolbar must be a passive read. Normalize the personal copy in memory only.
export function toolbarSnapshot(service: Service, accountId: string, webgfaUsername: string, change?: Change, now = new Date(), summary = false) {
  if (change && change.accountId !== accountId) conflict('Account changed. Reopen Quasar before saving.');
  const member = service.user(accountId);
  if (!member.schoolId || !member.displayName || !member.fullName) {
    if (change) conflict('Finish setting up your account in Quasar first.');
    return { status: 'setup' as const, webgfaUsername };
  }
  const school = service.school(member.schoolId);
  const raw = service.entity(accountId, 'personal');
  const personal = normalizePersonalSchedule(school.schedule, raw && !raw.deleted
    ? personalScheduleSchema.parse(raw.data) : emptyPersonalSchedule(), service.personalComparisonSchedule(accountId, school));
  const effective = effectiveSchedule(school.schedule, personal);
  const { timeZone } = effective;
  const today = todayIn(timeZone, now);
  const periods = summary ? [] : resolveDay(school.schedule, today, personal).periods;
  // The client advances through today's periods locally. Include the first slot
  // after the last bell so it can also cross that boundary without a new request.
  const lastBell = Date.parse(periods.at(-1)?.endAt ?? '');
  const next = summary ? null : nextClass(school.schedule, lastBell > now.getTime() ? new Date(lastBell) : now, personal);
  // Use the Today view's resolver, including private schedules, weekends and closures.
  // One extra period keeps the next block populated as the bell rings between polls.
  const upcoming: NextClass[] = [];
  if (!summary) {
    let cursor = now.toISOString();
    while (upcoming.length < 3) {
      const period = nextClass(school.schedule, cursor, personal);
      if (!period) break;
      const subject = period.class;
      upcoming.push({ ...period, class: subject && {
        id: subject.id, name: subject.name, color: subject.color, room: subject.room, teacher: subject.teacher,
      } });
      cursor = period.endAt;
    }
  }
  const classes = personal.classes.map(({ id, name }) => ({ id, name }));
  const names = new Map(classes.map(item => [item.id, item.name]));
  if (change) save(service, accountId, new Set(names.keys()), change);
  const rows = (summary
    ? service.db.prepare(`SELECT id,version,json_set(json_remove(data,'$.subtasks'),'$.notes','') AS data FROM entities
        WHERE owner_id=? AND kind='task' AND deleted=0 AND json_type(data,'$.reminder')='object'
        AND json_extract(data,'$.completed')=0`).all(accountId)
    : service.db.prepare(`SELECT id, version, data FROM entities WHERE owner_id=? AND kind='task' AND deleted=0
    AND (json_extract(data,'$.completed')=0 OR id IN (
      SELECT id FROM entities WHERE owner_id=? AND kind='task' AND deleted=0 AND json_extract(data,'$.completed')=1
      ORDER BY json_extract(data,'$.completedAt') DESC LIMIT 30
    ))`).all(accountId, accountId)) as { id: string; version: number; data: string }[];
  const items = taskItems(rows.map(row => ({ ...row, kind: 'task', deleted: false, data: JSON.parse(row.data) })));
  const tasks = sortByDue(items).map(({ id, task, entity }) => ({
    id, title: task.title, completed: task.completed,
    ...(summary ? {} : { version: entity.version, notes: task.notes, dueDate: task.dueDate, dueTime: task.dueTime, classId: task.classId }),
    className: task.classId ? names.get(task.classId) ?? null : null, reminderAt: reminderInstant(task),
  }));
  return { status: 'ready' as const, accountId, webgfaUsername, serverTime: now.toISOString(), timeZone, today,
    ...(summary ? {} : { block: { today, timeZone, serverTime: now.toISOString(), periods: upcoming,
      privateSchedule: personal.customSchedule !== null, hasSetup: personal.classes.length > 0,
      noSchedule: effective.cycleDays.every(day => cycleDaySlots(day, personal).length === 0) } }),
    classes: summary ? [] : classes, periods: periods.map(periodView), nextPeriod: next ? { ...periodView(next), date: next.date } : null, tasks };
}
