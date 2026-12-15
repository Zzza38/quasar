'use client';

import { AttentionGap } from '../attention-videos';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { errorMessage } from '@/client/api';
import { cycleDaySlots, describeDayIssues, effectiveSchedule, nextClass, resolveDay, type ResolvedPeriod, type StudentClass } from '@/domain/schedule';
import { addDays, classColor, daysBetween, formatMinutes, formatMinutesInWords, formatRange, formatRoom, formatSeconds, formatTime, minutesLeft, minutesUntil, relativeDate, formatDate, weekdayOf } from '@/lib/format';
import { barTint, heroBase } from '@/lib/color';
import { nowSplit, type NowCardStyle, type NowSplit } from '@/lib/now-split';
import { nowCardStyle } from '../now-card-setting';
import { classmatesFor, DONE_FOR_TODAY, FREE_PERIOD, nextStops, type Classmate, type NextStop } from '@/lib/classmates';
import { cn } from '@/lib/utils';
import { taskLink } from '@/lib/task-link';
import type { AppState, TaskItem } from '../app-state';
import { clockTime, isOverdue, openBellTimes, sortByDue, taskItems } from '../app-state';
import { doNow } from '../focus-lists';
import { Beta, useBeta } from '../betas';
import { Icon } from '../icon';
import { AI_BETA } from '@/domain/ai';
import { PriorityLabel } from '../ai-tasks';
import { EstimateChip, PlanToday } from '../plan-week';
import { TaskWorkLabel } from '../task-work';
import { schoologyItemUrl, schoologyOpenUrl } from '@/domain/schoology';
import { StaffBadge } from '../staff-badge';
import { MemberAvatar } from '../member-avatar';
import { LunchDay } from '../lunch-menu';
import { DateAdjustmentSheet } from '../overrides';
import { FreePeriodPrompt } from '../free-period-prompt';
import { PeriodSheet } from '../period-sheet';
import { editSchedule } from '../schedule-lock';
import { Button, Chip, ColorDot, EmptyState, Eyebrow, Hint, Input, Section, Select, StatTile } from '../primitives';
import { buttonVariants } from '../ui/button';
import { SetupChecklist, coreSetupDone } from '../setup-checklist';
import { Card, CardContent } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Progress } from '../ui/progress';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';

function greeting(now: Date, timeZone: string): string {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: false }).format(now));
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

export function TodayView({ state }: { state: AppState }) {
  const { schedule, personal, now, today, timeZone, context } = state;
  const next = useMemo(() => nextClass(schedule, now, personal), [schedule, now, personal]);
  // The period after `next`, whether `next` is on now or still ahead: it starts looking where `next` ends.
  const following = useMemo(() => next ? nextClass(schedule, next.endAt, personal) : null, [schedule, next, personal]);
  // The account's choice of line, block (the default) or split card (Account → Look).
  const cardStyle: NowCardStyle = nowCardStyle(context.user);
  const day = useMemo(() => { try { return resolveDay(schedule, today, personal); } catch { return null; } }, [schedule, today, personal]);
  // Between two of today's periods, the one that just ended: the split Now card measures the wait from its start.
  const previous = useMemo(() => {
    if (next?.status !== 'upcoming' || next.date !== today || !day || day.closed) return null;
    return [...day.periods].reverse().find((period) => new Date(period.endAt).getTime() <= now.getTime()) ?? null;
  }, [next, today, day, now]);
  // Once today's last period ends, the timeline and its lunch follow the same date as Up next.
  const displayDate = next && next.date > today ? next.date : today;
  const displayDay = useMemo(() => { try { return resolveDay(schedule, displayDate, personal); } catch { return null; } }, [schedule, displayDate, personal]);
  const tasks = useMemo(() => sortByDue(taskItems(state.snapshot.entities).filter((item) => !item.task.completed)), [state.snapshot.entities]);
  // Same rule as the task rows and the Tasks page groups: overdue is the more urgent number, so it wins the tile.
  const nowTime = clockTime(now, timeZone);
  // Do now (src/components/focus-lists.ts): overdue, due by the next school day, or high priority and due soon.
  // Tasks added here stay in the list for this visit, so an undated quick add doesn't vanish as it's saved.
  const [added, setAdded] = useState<string[]>([]);
  const urgent = doNow(tasks, { today, nowTime, schedule, personal });
  const shown = [...urgent, ...tasks.filter((item) => added.includes(item.id) && !urgent.some((entry) => entry.item.id === item.id)).map((item) => ({ item, reason: 'Added' }))];
  const rest = tasks.length - shown.length;
  const overdue = tasks.filter((item) => isOverdue(item.task, today, nowTime)).length;
  const dueToday = tasks.filter((item) => item.task.dueDate === today && !isOverdue(item.task, today, nowTime)).length;
  const periodsLeft = day && !day.closed ? day.periods.filter((period) => new Date(period.endAt).getTime() > now.getTime()).length : 0;
  const hasSetup = personal.classes.length > 0;
  // Until classes exist and sit on periods the countdown has nothing to show, so setup comes first.
  const setupFirst = !coreSetupDone(personal, schedule);
  // resolveDay follows the private schedule when there is one, so the rotation position must come from the same schedule.
  const effective = effectiveSchedule(schedule, personal);
  const cycleIndex = displayDay && !displayDay.closed ? effective.cycleDays.findIndex((entry) => entry.id === displayDay.cycleDayId) : -1;
  const cyclePosition = displayDay && !displayDay.closed && effective.cycleDays.length > 1 && cycleIndex >= 0 && !displayDay.cycleDayLabel.includes(String(cycleIndex + 1)) ? ` · ${cycleIndex + 1} of ${effective.cycleDays.length}` : '';
  // During school hours, quick add files new tasks under the class that is on now or just ended.
  const suggestedClassId = useMemo(() => {
    if (!day || day.closed || day.periods.length === 0) return null;
    const nowMs = now.getTime();
    if (nowMs < new Date(day.periods[0].startAt).getTime() || nowMs > new Date(day.periods[day.periods.length - 1].endAt).getTime() + 15 * 60_000) return null;
    const started = day.periods.filter((period) => period.class && new Date(period.startAt).getTime() <= nowMs);
    return started[started.length - 1]?.class?.id ?? null;
  }, [day, now]);
  const [changePeriod, setChangePeriod] = useState<ResolvedPeriod | null>(null);
  const [adjustDay, setAdjustDay] = useState(false);
  const { onComplete, undoBar } = useCompletionUndo(state);

  return <div className="grid grid-cols-[minmax(0,1fr)] gap-5 animate-in fade-in-0 duration-300">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="grid gap-1">
        <Eyebrow>{formatDate(today, { weekday: 'long', year: true })}</Eyebrow>
        <h1 className="text-[30px] lg:text-[36px]">{greeting(now, timeZone)}, {context.user.displayName}</h1>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {displayDay && !displayDay.closed && <Chip tone="accent" icon="layers">{displayDate !== today ? 'Next: ' : ''}{displayDay.cycleDayLabel}{cyclePosition}</Chip>}
        {day?.closed && <Chip icon="coffee">No school today</Chip>}
      </div>
    </header>

    {setupFirst && <SetupChecklist state={state} />}

    <NowCard cardStyle={cardStyle} next={next} following={following} previous={previous} now={now} today={today} onSetup={() => state.navigate('classes')} onFixSchedule={() => openBellTimes(state)} privateSchedule={personal.customSchedule !== null} hasSetup={hasSetup} noSchedule={effective.cycleDays.every((entry) => cycleDaySlots(entry, personal).length === 0)} />

    {!setupFirst && <SetupChecklist state={state} />}

    <div className="grid grid-cols-2 gap-3">
      {overdue > 0
        ? <StatTile icon="tasks" tone="danger" value={overdue} label="overdue" onClick={() => state.navigate('tasks')} />
        : <StatTile icon="tasks" tone={dueToday > 0 ? 'accent' : 'success'} value={dueToday} label="due today" onClick={() => state.navigate('tasks')} />}
      <StatTile icon="clock" tone="accent" value={periodsLeft} label={periodsLeft === 1 ? 'period left' : 'periods left'} onClick={() => state.navigate('schedule')} />
    </div>

    <PlanToday state={state} />

    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <Section title={displayDate === today ? 'Today' : `Next school day · ${relativeDate(displayDate, today, { weekday: 'long' })}`} id="today-timeline" description={displayDay && !displayDay.closed ? `${displayDay.periods.length} periods · ${displayDay.periods.length ? formatRange(displayDay.periods[0].start, displayDay.periods[displayDay.periods.length - 1].end) : ''}` : undefined} action={<div className="flex flex-wrap gap-1">{displayDay && !displayDay.closed && displayDay.periods.length > 0 && <Button size="sm" variant="ghost" onClick={() => openBellTimes(state)} title={personal.customSchedule ? 'Edit my private schedule' : 'Fix the shared bell schedule'}>Wrong time?</Button>}<Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => state.navigate('schedule', displayDate === today ? undefined : { date: displayDate })}>Full schedule</Button></div>}>
        {displayDay?.closed && <div className="grid justify-items-start gap-2 py-3">
          <p className="text-sm text-muted-foreground">No periods today. Enjoy the day off.</p>
        </div>}
        {displayDay && !displayDay.closed && displayDay.periods.length === 0 && <p className="py-4 text-sm text-muted-foreground">No periods on this day.</p>}
        {displayDay && displayDay.periods.length > 0 && <Timeline periods={displayDay.periods} now={now} timeZone={timeZone} onPeriodSelect={state.personalValid ? (period) => editSchedule(state, () => setChangePeriod(period)) : undefined} tag={(period) => classmatesTag(state, displayDate, period)} />}
        {displayDay && !displayDay.closed && <LunchDay state={state} date={displayDate} />}
        {displayDay && displayDay.issues.length > 0 && <Hint tone="danger">{describeDayIssues(displayDay.issues).join(' ')} Review your adjustments under Classes.</Hint>}
      </Section>

      <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] self-stretch">
      <Section data-attention-after="today-tasks" title={<>Do now{urgent.length > 0 && <Chip tone={urgent.some((entry) => entry.reason === 'Overdue') ? 'danger' : 'neutral'} className="ml-2 align-middle">{urgent.length}</Chip>}</>} id="today-tasks"
        description={urgent.length ? 'Overdue, due by the next school day, or high priority and due soon.' : undefined} action={<Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => state.navigate('tasks')}>All tasks</Button>}>
        <QuickAdd today={today} classes={personal.classes} suggestedClassId={suggestedClassId}
          onAdd={(title, extra) => { const id = crypto.randomUUID(); setAdded((current) => [...current, id]); return state.saveTask(id, { title, dueDate: extra.dueDate ?? null, dueTime: null, classId: extra.classId ?? null, notes: '', completed: false }); }} />
        {shown.length === 0 && <EmptyState icon="checkCircle" title="Nothing urgent right now">{tasks.length ? 'Nothing is overdue or due by the next school day.' : 'Add anything you need to get done. Homework, forms, practice.'}</EmptyState>}
        {shown.length > 0 && <ul className="grid gap-0.5">{shown.map(({ item, reason }) => <TaskRow key={item.id} item={item} state={state} onComplete={onComplete} showDate={reason === 'Added'}
          badge={{ label: reason, tone: reason === 'Overdue' ? 'danger' : reason === 'Due today' ? 'accent' : 'neutral' }} />)}</ul>}
        {undoBar}
        {rest > 0 && <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => state.navigate('tasks')}>{rest} more open {rest === 1 ? 'task' : 'tasks'}</Button>}
      </Section>
        <AttentionGap zone="today-tasks" top={12} />
      </div>
    </div>
    {state.personalValid && <PeriodSheet state={state} period={changePeriod} date={displayDate} onClose={() => setChangePeriod(null)} onAdjustDay={() => { setChangePeriod(null); setAdjustDay(true); }} />}
    <DateAdjustmentSheet open={adjustDay} onClose={() => setAdjustDay(false)} date={displayDate} school={schedule} personal={personal} save={state.savePersonal} />
    <FreePeriodPrompt state={state} paused={!!changePeriod || adjustDay} />
  </div>;
}

/** Slate for periods with no class colour; heroBase only darkens hex colours, and the muted-foreground variable is too light for white text in dark mode. */
const NEUTRAL_HERO = '#64748b';

/** The Now card's gradient base: the period's colour, darkened until white text reaches 4.5:1. CSS variables fall back to NEUTRAL_HERO. */
export function nowCardBase(dot: string): string {
  return heroBase(/^#[0-9a-fA-F]{6}$/.test(dot) ? dot : NEUTRAL_HERO);
}

export function NowCard({ clockOffset = 0, cardStyle, next, following, previous, now, today, onSetup, onFixSchedule, privateSchedule, hasSetup, noSchedule }: { clockOffset?: number; cardStyle: NowCardStyle; next: ReturnType<typeof nextClass>; following: ReturnType<typeof nextClass>; previous: ResolvedPeriod | null; now: Date; today: string; onSetup: () => void; onFixSchedule: () => void; privateSchedule: boolean; hasSetup: boolean; noSchedule: boolean }) {
  if (!next) return <Card role="region" aria-label="Next class"><CardContent className="grid gap-2 py-2">
    <Eyebrow>Up next</Eyebrow>
    <h2 className="text-xl">{noSchedule ? 'Your schedule has no periods yet' : 'No upcoming periods'}</h2>
    <p className="text-sm text-muted-foreground">{!noSchedule ? 'Nothing is scheduled for the next year.' : privateSchedule ? 'Add periods to your private schedule.' : 'Add periods to the school schedule or build a private one.'}</p>
    {noSchedule && <div><Button size="sm" onClick={onFixSchedule}>{privateSchedule ? 'Edit my private schedule' : 'Open the school schedule'}</Button></div>}
  </CardContent></Card>;
  const current = next.status === 'current';
  // Rounded up, like the seconds view, so a running period never reads "0 min"; elapsed is then whole minutes gone.
  const until = minutesLeft(current ? next.endAt : next.startAt, now);
  const total = current ? Math.max(1, minutesUntil(next.endAt, new Date(next.startAt))) : 0;
  const elapsed = current ? Math.min(total, Math.max(0, total - until)) : 0;
  const name = next.class?.name ?? next.label;
  const color = classColor(next.class?.id, next.kind, next.class?.color);
  const countdown = next.date === today && (current || until < 60 * 12);
  const when = next.date === today ? `Today at ${formatTime(next.start)}` : `${relativeDate(next.date, today, { weekday: 'long' })} at ${formatTime(next.start)}`;
  const meta = [next.class && next.class.name !== next.label ? next.label : null, next.class?.room ? formatRoom(next.class.room) || null : null, next.class?.teacher ?? null].filter(Boolean);
  // Light class colours (amber, lime, yellow) are darkened just enough for white text to reach 4.5:1.
  const base = nowCardBase(color.dot);
  const addClasses = !hasSetup && !next.class && next.kind === 'class';
  // The period after this one, named by the line at the foot of the card or by the block (FollowingBlock) in its place.
  const then = following;
  const block = cardStyle === 'block' ? following : null;
  const whole = <Card className={cn('hero-card rounded-3xl text-white shadow-float ring-0', block && 'pb-0')} style={{ background: heroGradient(base) }} role="region" aria-label="Next class">
    <CardContent className="grid gap-5 px-5 py-1 sm:px-7 sm:py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="grid min-w-0 gap-2">
          <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-white">
            {current ? 'Right now' : 'Up next'}
          </span>
          <h2 className="text-[34px] leading-[1.05] font-extrabold tracking-[-0.03em] text-white sm:text-[40px]">{name}</h2>
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[14px] font-medium text-white">
            <span className="tabular-nums">{formatRange(next.start, next.end)}</span>
            {meta.map((entry) => <span key={entry} className="inline-flex items-center gap-2.5"><span aria-hidden="true" className="size-1 rounded-full bg-white/50" />{entry}</span>)}
          </p>
        </div>
        <div className="grid justify-items-start gap-1 sm:justify-items-end">
          {countdown
            ? <Countdown clockOffset={clockOffset} label={current ? 'Ends in' : 'Starts in'} target={current ? next.endAt : next.startAt} now={now.getTime()} />
            : <span className="text-[15px] font-bold tabular-nums text-white sm:text-base">{when}</span>}
        </div>
      </div>
      {current && <Progress value={(elapsed / total) * 100} aria-label="Period progress" aria-valuetext={`${elapsed} of ${total} minutes`} className="h-2 bg-white/20 *:data-[slot=progress-indicator]:bg-white *:data-[slot=progress-indicator]:transition-[transform] *:data-[slot=progress-indicator]:duration-1000 *:data-[slot=progress-indicator]:ease-linear" />}
      {(!block || addClasses) && <div className="flex flex-wrap items-center justify-between gap-2 text-[16px] font-medium text-white sm:text-[18px]">
        {!block && <span className="inline-flex items-center gap-2">
          <Icon name="arrowRight" size={18} className="shrink-0 text-white/60" />
          {then ? <>Then <strong className="font-bold text-white">{then.class?.name ?? then.label}</strong> at <span className="tabular-nums">{formatTime(then.start)}</span>{then.date !== next.date ? ` ${relativeDate(then.date, today)}` : ''}</> : current ? 'Last period of the day' : `${next.cycleDayLabel}`}
        </span>}
        {addClasses && <button type="button" className="rounded-full bg-white/15 px-3 py-1 font-bold text-white ring-1 ring-inset ring-white/25 hover:bg-white/25" onClick={onSetup}>Add your classes</button>}
      </div>}
    </CardContent>
    {block && <FollowingBlock period={block} label={current ? 'Next' : 'Then'} sameDay={block.date === next.date} today={today} />}
  </Card>;
  // The split is the account's choice (Account → Look). The split needs two periods of the same day: the one that is on and the
  // one after it, or, between periods, the one that just ended and the one about to begin. Otherwise, and while the
  // card still asks for classes, it stays whole.
  if (cardStyle !== 'split') return whole;
  const from = current ? next : previous;
  const upcoming = current ? (following?.date === next.date ? following : null) : next;
  const split = from && upcoming && next.date === today && !addClasses
    ? nowSplit({ start: new Date(from.startAt).getTime(), end: new Date(from.endAt).getTime(), nextStart: new Date(upcoming.startAt).getTime(), now: now.getTime() })
    : null;
  if (!split || !upcoming) return whole;
  return <NowSplitCard split={split} current={current ? next : null} upcoming={upcoming} now={now} />;
}

const heroGradient = (base: string) => `linear-gradient(120deg, ${base} 0%, color-mix(in srgb, ${base} 78%, #0b1020) 100%)`;

/**
 * The block Now card's foot: the period after the card's one, in that period's own gradient, across the card's bottom
 * edge. The time gains a day word ("Tomorrow 10:00 AM") when the period falls on another date than the card's.
 */
export function FollowingBlock({ period, label, sameDay, today }: { period: NonNullable<ReturnType<typeof nextClass>>; label: string; sameDay: boolean; today: string }) {
  const name = period.class?.name ?? period.label;
  const base = nowCardBase(classColor(period.class?.id, period.kind, period.class?.color).dot);
  const time = sameDay ? formatTime(period.start) : `${relativeDate(period.date, today, { weekday: 'long' })} ${formatTime(period.start)}`;
  const room = period.class?.room ? formatRoom(period.class.room) : '';
  // Keyed by what each entry is: a room and a teacher can read the same.
  const details = [room ? { key: 'room', text: room } : null, period.class?.teacher ? { key: 'teacher', text: period.class.teacher } : null].filter((entry) => entry !== null);
  return <div role="group" aria-label={`${label}: ${name}`} className="grid gap-1 border-t border-white/20 px-5 pt-3 pb-3.5 text-white sm:px-7" style={{ background: heroGradient(base) }}>
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-white">{label}</span>
      <span className="min-w-0 text-[15.5px] font-extrabold tracking-[-0.01em] wrap-anywhere text-white">{name}</span>
      <span className="ml-auto text-[14px] font-bold tabular-nums text-white">{time}</span>
    </div>
    {details.length > 0 && <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] font-medium text-white">
      {details.map((entry, index) => <span key={entry.key} className="inline-flex items-center gap-2.5">{index > 0 && <span aria-hidden="true" className="size-1 rounded-full bg-white/50" />}{entry.text}</span>)}
    </p>}
  </div>;
}

/**
 * The Now card as a share of time (lib/now-split.ts): the current class keeps what is left of its period, a grey part
 * is the time between the two, and the next class grows from the far edge until it has the card. One progress bar
 * crosses all three, and its fill takes a tint of the part it is over. Layout and how much each part says are CSS
 * (`.ns-*` in globals.css).
 */
function NowSplitCard({ split, current, upcoming, now }: { split: NowSplit; current: ResolvedPeriod | null; upcoming: ResolvedPeriod; now: Date }) {
  const baseOf = (period: ResolvedPeriod) => nowCardBase(classColor(period.class?.id, period.kind, period.class?.color).dot);
  const currentBase = current ? baseOf(current) : null;
  const upcomingBase = baseOf(upcoming);
  const total = current ? Math.max(1, minutesUntil(current.endAt, new Date(current.startAt))) : 0;
  const elapsed = current ? Math.min(total, Math.max(0, total - minutesLeft(current.endAt, now))) : 0;
  const style = {
    '--ns-gap': `${split.gap}%`, '--ns-next': `${split.next}%`, '--ns-progress': `${split.progress}%`,
    '--ns-fill-now': currentBase ? barTint(currentBase) : '#fff', '--ns-fill-next': barTint(upcomingBase),
  } as CSSProperties;
  // A long name is set smaller, and then so is the other one: both classes are written at one size.
  const long = [current, upcoming].some((period) => period && (period.class?.name ?? period.label).length > 14);
  return <div className="ns-wrap">
    <div className="ns-card shadow-float" role="region" aria-label="Next class" data-phase={split.phase} data-long={long ? '' : undefined} style={style}>
      {current && currentBase && <div className="ns-part ns-seg ns-now" style={{ background: heroGradient(currentBase) }}><SplitPart kind="now" period={current} now={now} /></div>}
      {split.gap > 0 && <div className="ns-part ns-seg ns-gap"><div className="ns-box">
        <span className="ns-gap-label"><span className="ns-gap-word">{split.gapMinutes > 10 ? 'Break' : 'Passing'}</span><b>{formatMinutesInWords(split.gapMinutes)}</b></span>
      </div></div>}
      <div className="ns-part ns-seg ns-next" style={{ background: heroGradient(upcomingBase) }}><SplitPart kind={current ? 'next' : 'only'} period={upcoming} now={now} /></div>
      {current && <div className="ns-bar" role="progressbar" aria-label="Period progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split.progress)} aria-valuetext={`${elapsed} of ${total} minutes`}>
        <div className="ns-fill"><div className="ns-paint" aria-hidden="true"><span className="ns-part ns-now" />{split.gap > 0 && <span className="ns-part ns-gap" />}<span className="ns-part ns-next" /></div></div>
      </div>}
    </div>
  </div>;
}

/** One class's part of the split card. `only` is the next class between periods, when it is the card's one class. */
function SplitPart({ kind, period, now }: { kind: 'now' | 'next' | 'only'; period: ResolvedPeriod; now: Date }) {
  const name = period.class?.name ?? period.label;
  const room = period.class?.room ? formatRoom(period.class.room) || null : null;
  const label = period.class && period.class.name !== period.label ? period.label : null;
  const teacher = period.class?.teacher ?? null;
  const ahead = kind !== 'now';
  const Name = kind === 'next' ? 'h3' : 'h2';
  return <div className="ns-box">
    {/* A part too small for its text still tells a screen reader what is next. */}
    {ahead && <p className="ns-sr">Then {name} at {formatTime(period.start)}{room ? `, ${room}` : ''}</p>}
    <div className="ns-in">
      <span className="ns-eyebrow">{kind === 'now' ? 'Right now' : kind === 'next' ? 'Next' : 'Up next'}{ahead && <span className="ns-when"> · {formatTime(period.start)}</span>}{ahead && room && <span className="ns-eroom"> · {room}</span>}</span>
      <Name className="ns-name">{name}</Name>
      <p className="ns-meta">
        {ahead && room && <span className="ns-room ns-pill"><Icon name="pin" size={14} />{room}</span>}
        <span className="ns-m ns-m-range">{formatRange(period.start, period.end)}</span>
        {label && <span className="ns-m ns-m-label">{label}</span>}
        {!ahead && room && <span className="ns-m ns-room">{room}</span>}
        {teacher && <span className="ns-m ns-m-teacher">{teacher}</span>}
      </p>
      <Countdown split label={ahead ? 'Starts in' : 'Ends in'} shortLabel={ahead ? 'in' : undefined} target={ahead ? period.startAt : period.endAt} now={now.getTime()} />
    </div>
  </div>;
}

/**
 * "Ends in 9 min" that reveals seconds ("Ends in 8:23") while hovered, focused or
 * tapped. Minutes round up in both modes (see minutesLeft). Both forms share one grid
 * cell, so the button is always as wide as the wider form and nothing under the pointer
 * changes size; the hover can't end and restart itself. Complete lines slide together,
 * and each changed digit rolls inside its own clipped cell as the seconds tick.
 */
function Countdown({ label, shortLabel, target, now, split, clockOffset = 0 }: { clockOffset?: number; label: string; shortLabel?: string; target: string; now: number; split?: boolean }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [tick, setTick] = useState(now);
  const precise = hover || focus || pinned;
  // The hidden seconds form keeps time too, so revealing it moves only the characters it already shows.
  useEffect(() => {
    const refresh = () => setTick(Date.now() + clockOffset);
    refresh();
    const timer = setInterval(refresh, 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [clockOffset]);
  const seconds = Math.max(0, Math.round((new Date(target).getTime() - tick) / 1000));
  // The split card spells hours out: at its sizes "1 h" reads as a typo.
  const compact = (split ? formatMinutesInWords : formatMinutes)(Math.ceil(seconds / 60));
  const exact = formatSeconds(seconds);
  // Refresh the clock in the same event as the state change so the first precise frame is current.
  const show = (set: (value: boolean) => void, value: boolean) => () => { if (value) setTick(Date.now() + clockOffset); set(value); };
  return <button type="button" className={cn('display-number cursor-pointer whitespace-pre rounded-xl font-extrabold leading-none text-white outline-none focus-visible:ring-2 focus-visible:ring-white/60', split ? 'ns-count' : 'inline-flex items-baseline text-[30px] sm:text-[38px]')}
    aria-label={precise ? `${label} ${exact} (${seconds >= 3600 ? 'hours, minutes and seconds' : 'minutes and seconds'})` : `${label} ${compact}`} aria-pressed={pinned} title={pinned ? 'Hide seconds' : 'Show seconds'}
    onPointerEnter={(event) => { if (event.pointerType === 'touch') return; setTick(Date.now() + clockOffset); setHover(true); }} onPointerLeave={() => setHover(false)}
    onFocus={(event) => show(setFocus, event.currentTarget.matches(':focus-visible'))()} onBlur={show(setFocus, false)} onClick={show(setPinned, !pinned)}>
    <small aria-hidden="true" className={split ? 'ns-count-label' : 'mr-2 text-[13px] font-bold uppercase tracking-[0.12em] text-white'}>{shortLabel ? <><span className="ns-count-long">{label}</span><span className="ns-count-short">{shortLabel}</span></> : label}</small>
    {/* Adjacent lines travel the same distance at the same time, so no blank gap opens between them. */}
    <span aria-hidden="true" className="pointer-events-none inline-grid justify-items-start overflow-hidden leading-[1.2] [clip-path:inset(0)]">
      <Cascade text={compact} shown={!precise} away="-translate-y-full" />
      <Cascade text={exact} shown={precise} away="translate-y-full" />
    </span>
  </button>;
}

/**
 * One complete line of the countdown. Characters are keyed from the end, so
 * "10:00" turning into "9:59" rolls each digit in its own clipped cell.
 */
function Cascade({ text, shown, away }: { text: string; shown: boolean; away: string }) {
  const chars = [...text];
  return <span className={cn('col-start-1 row-start-1 h-[1.2em] whitespace-pre transition-[translate] duration-[240ms] ease-[cubic-bezier(0.2,0.8,0.2,1)]', !shown && away)} data-shown={shown}>
    {chars.map((char, index) => <span key={chars.length - index}
      className="inline-block h-[1.2em] overflow-hidden align-top [clip-path:inset(0)]"><Roll char={char} still={!shown} /></span>)}
  </span>;
}

/**
 * A character that rolls up like an odometer when it changes: the old one leaves upward as the new one rises in.
 * A `still` character (the hidden form keeps time too) just changes, and the old one goes once the roll ends.
 */
function Roll({ char, still }: { char: string; still: boolean }) {
  const [state, setState] = useState({ char, previous: char, turns: 0, rolling: false });
  if (state.char !== char) setState({ char, previous: state.char, turns: state.turns + 1, rolling: !still });
  return <span key={state.turns} className={cn('relative inline-block h-[1.2em] align-top', state.rolling && 'countdown-roll')} onAnimationEnd={() => setState((current) => ({ ...current, rolling: false }))}>
    {state.rolling && <span className="absolute bottom-full left-0">{state.previous}</span>}
    {char}
  </span>;
}

/**
 * A day's periods in order. `onPeriodSelect` (Today and Schedule, never someone else's day) turns class
 * and lunch rows into buttons named "Change {label}". `tag` may return plain text, shown as a chip, or
 * its own element (for example a button), which stays clickable above the row button.
 */
export function Timeline({ periods, now, compact, timeZone, tag, onPeriodSelect, periodAction }: { periods: ResolvedPeriod[]; now: Date; compact?: boolean; timeZone?: string; tag?: (period: ResolvedPeriod) => ReactNode; onPeriodSelect?: (period: ResolvedPeriod) => void; periodAction?: (period: ResolvedPeriod) => string }) {
  const nowMs = now.getTime();
  const nowLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(now);
  // Where the "now" marker sits when the current moment falls between periods.
  const markerBefore = periods.findIndex((period, index) => new Date(period.startAt).getTime() > nowMs && (index === 0 || new Date(periods[index - 1].endAt).getTime() <= nowMs));
  // Only mark the gap on the day being shown, and no earlier than three hours before the first period.
  const sameDay = periods.length > 0 && nowMs >= new Date(periods[0].startAt).getTime() - 3 * 3600_000 && nowMs < new Date(periods[periods.length - 1].endAt).getTime();
  return <ol className="grid gap-1">
    {periods.map((period, index) => {
      const start = new Date(period.startAt).getTime();
      const end = new Date(period.endAt).getTime();
      const status = nowMs >= end ? 'past' : nowMs >= start ? 'now' : 'future';
      // Fade finished periods only while the day is under way, and fade the colour bar rather than the text so room and teacher stay readable.
      const dim = sameDay && status === 'past';
      const color = classColor(period.class?.id, period.kind, period.class?.color);
      const detail = [period.class && period.class.name !== period.label ? period.label : null, period.class?.room ? formatRoom(period.class.room) : null, period.class?.teacher].filter(Boolean).join(' · ');
      const selectable = onPeriodSelect && (period.kind === 'class' || period.kind === 'lunch');
      const tagged = tag?.(period);
      return <li key={period.slotId} className="contents">
        {sameDay && index === markerBefore && <div aria-hidden="true" className="flex items-center gap-2 px-2 py-0.5 text-[11px] font-bold text-now-foreground">
          <span className="size-2 rounded-full bg-now animate-now-pulse" /><span className="h-px flex-1 bg-now/50" /><span>Now · {nowLabel}</span>
        </div>}
        <div className={cn('relative grid grid-cols-[64px_1fr] items-stretch gap-3 rounded-2xl px-2.5 py-2.5 transition-colors', status === 'now' && 'bg-now-soft ring-1 ring-inset ring-now/30', status !== 'now' && (selectable || status === 'future') && 'hover:bg-muted/70')}>
          {/* Stretched over the row; the tag sits above it so both stay clickable without nesting buttons. */}
          {selectable && <button type="button" aria-label={periodAction?.(period) ?? `Change ${period.label}`} title={periodAction?.(period) ?? `Change ${period.label}`} className="absolute inset-0 cursor-pointer rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background" onClick={() => onPeriodSelect(period)} />}
          <div className="grid content-start text-[12.5px] tabular-nums text-muted-foreground"><strong className={cn('text-[13.5px] font-bold', status === 'now' ? 'text-now-foreground' : dim ? 'text-muted-foreground' : 'text-foreground')}>{formatTime(period.start)}</strong>{!compact && <span>{formatTime(period.end)}</span>}</div>
          <div className="flex min-w-0 items-start gap-3">
            <span className={cn('w-1.5 min-h-[36px] shrink-0 self-stretch rounded-full', dim && 'opacity-40')} style={{ background: color.dot }} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <strong className={cn('text-[15px] font-bold tracking-tight', dim && 'text-muted-foreground')}>{period.class?.name ?? period.label}</strong>
                {dim && <span className="sr-only">(ended)</span>}
                {status === 'now' && <Chip tone="now">Now</Chip>}
                {tagged !== null && tagged !== undefined && tagged !== false && tagged !== '' && (typeof tagged === 'string' ? <Chip tone="accent" icon="users">{tagged}</Chip> : <span className="relative z-10 inline-flex">{tagged}</span>)}
                {period.kind === 'lunch' && !period.class && <Icon name="coffee" size={14} className="text-muted-foreground" />}
              </div>
              <Hint className={cn(!detail && period.kind === 'class' && !period.class && !period.free && 'italic')}>{detail || (period.free ? 'Free period' : period.kind === 'class' && !period.class ? 'No class assigned' : ' ')}</Hint>
            </div>
          </div>
        </div>
      </li>;
    })}
  </ol>;
}

/**
 * Friends' faces on a timeline row; opens ClassmatesPopup with every friend in the class and where each goes next.
 * A plain function, not a component, so rows without classmates get null and no empty wrapper.
 */
export function classmatesTag(state: AppState, date: string, period: ResolvedPeriod): ReactNode {
  const mates = classmatesFor(state.context, state.schedule, date, period);
  if (!mates.length) return null;
  return <ClassmatesPopup state={state} date={date} period={period} mates={mates} />;
}

const TAG_BUTTON = 'rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

/** Up to three overlapping faces, ringed in the colour behind them. */
function FaceStack({ mates, className, ring = 'ring-background' }: { mates: Classmate[]; className?: string; ring?: string }) {
  return <span aria-hidden="true" className={cn('flex shrink-0 -space-x-1', className)}>
    {mates.slice(0, 3).map((mate) => <MemberAvatar key={mate.id} name={mate.displayName} src={mate.avatar} size="xs" className={cn('size-5 text-[9px] ring-2', ring)} />)}
  </span>;
}

/** "Next: Chemistry · STU 2", "Free next", "Done for today" for one NextStop. */
function nextStopText(stop: NextStop): string {
  if (stop.title === DONE_FOR_TODAY) return DONE_FOR_TODAY;
  if (stop.title === FREE_PERIOD) return 'Free next';
  return [`Next: ${stop.title}`, stop.room && formatRoom(stop.room)].filter(Boolean).join(' · ');
}

const firstName = (mate: Classmate) => mate.displayName.split(/\s+/)[0];
const POPUP_ROW = 'rounded-xl outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

/**
 * The chip shows friends' faces and opens a popover with every friend in the class, then
 * where each of them goes next ("Chemistry · Liam, Sofia · STU 2") so you can walk over together. With one friend
 * it is a single row: their face, name and next stop.
 */
function ClassmatesPopup({ state, date, period, mates }: { state: AppState; date: string; period: ResolvedPeriod; mates: Classmate[] }) {
  const [open, setOpen] = useState(false);
  const stops = useMemo(() => open ? nextStops(state.context, state.schedule, date, period, mates) : [], [open, state.context, state.schedule, date, period, mates]);
  const names = mates.map((mate) => mate.displayName);
  const only = mates.length === 1 ? mates[0] : null;
  const go = (member?: string) => { setOpen(false); state.navigate('people', member ? { member } : undefined); };
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button type="button" className={cn('group', TAG_BUTTON)} aria-label={`In this class with ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}`}>
        <Chip tone="accent" className="gap-1.5 py-0.5 pl-0.5 transition-colors hover:bg-primary/20 group-data-[state=open]:ring-1 group-data-[state=open]:ring-primary/50">
          <FaceStack mates={mates} ring="ring-primary-soft" />
          {only ? <>With {only.displayName}<StaffBadge rank={only.staff} /></> : `${mates.length} friends`}
        </Chip>
      </button>
    </PopoverTrigger>
    {only
      ? <PopoverContent align="start" sideOffset={8} collisionPadding={12} className="w-[min(18rem,calc(100vw-1.5rem))] rounded-2xl p-1.5 shadow-pop">
        <button type="button" title={`See ${only.displayName}’s day`} onClick={() => go(only.id)} className={cn('flex w-full items-center gap-3 p-2 text-left', POPUP_ROW)}>
          <MemberAvatar name={only.displayName} src={only.avatar} />
          <span className="min-w-0 flex-1">
            <strong className="flex flex-wrap items-center gap-1.5 text-sm"><span className="truncate">{only.displayName}</span>{only.staff && <StaffBadge rank={only.staff} />}</strong>
            {stops[0] && <span className="line-clamp-2 text-xs text-muted-foreground">{nextStopText(stops[0])}</span>}
          </span>
          <Icon name="chevronRight" size={16} className="shrink-0 text-muted-foreground" />
        </button>
      </PopoverContent>
      : <PopoverContent align="start" sideOffset={8} collisionPadding={12} className="w-[min(20rem,calc(100vw-1.5rem))] rounded-2xl p-0 shadow-pop">
        <ul className="flex gap-1 overflow-x-auto px-2 pt-3 pb-2 [scrollbar-width:none]" aria-label="Friends in this class">
          {mates.map((mate) => <li key={mate.id} className="shrink-0">
            <button type="button" title={`See ${mate.displayName}’s day`} onClick={() => go(mate.id)} className={cn('grid min-w-16 justify-items-center gap-1.5 px-0.5 py-1.5', POPUP_ROW)}>
              <MemberAvatar name={mate.displayName} src={mate.avatar} />
              <span className="flex items-center text-xs font-bold"><span className="max-w-16 truncate">{firstName(mate)}</span><StaffBadge rank={mate.staff} /></span>
            </button>
          </li>)}
        </ul>
        <section className="border-t px-2 pt-2.5 pb-1" aria-labelledby={`after-${period.slotId}`}>
          <Eyebrow className="block px-2 pb-1"><span id={`after-${period.slotId}`}>After class</span></Eyebrow>
          <ul className="grid">
            {stops.map((stop) => <li key={`${stop.title}|${stop.room ?? ''}`} className="flex items-center gap-3 px-2 py-1.5">
              <div className="min-w-0 flex-1">
                <strong className="line-clamp-2 text-[13.5px] leading-snug">{stop.title}</strong>
                <Hint className="truncate">{[stop.classmates.map(firstName).join(', '), stop.room && formatRoom(stop.room)].filter(Boolean).join(' · ')}</Hint>
              </div>
              <FaceStack mates={stop.classmates} ring="ring-popover" />
            </li>)}
          </ul>
        </section>
        <div className="p-2 pt-1">
          <Button size="sm" icon="users" className="w-full" onClick={() => go()}>Open People</Button>
        </div>
      </PopoverContent>}
  </Popover>;
}

export type QuickAddExtra = { dueDate?: string | null; classId?: string | null };

/** The first Monday–Friday after tomorrow, for the third due chip. */
function nextWeekday(today: string): string {
  let date = addDays(today, 2);
  while (weekdayOf(date) > 5) date = addDays(date, 1);
  return date;
}

/**
 * One-line task entry. Once there is text, a row of due chips (Today / Tomorrow / next weekday) and a
 * class picker appear when `today` and `classes` are given; `suggestedClassId` preselects the class.
 * Enter still submits straight away. The field stays focused (read-only while saving) so the phone
 * keyboard stays open between tasks.
 */
export function QuickAdd({ onAdd, placeholder = 'Add a task…', today, classes = [], suggestedClassId = null }: { onAdd: (title: string, extra: QuickAddExtra) => Promise<void>; placeholder?: string; today?: string; classes?: StudentClass[]; suggestedClassId?: string | null }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  // null follows the suggestion; '' means the student picked "No class".
  const [classId, setClassId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState('');
  // An object so adding the same title twice still restarts the timer and re-announces.
  const [added, setAdded] = useState<{ title: string } | null>(null);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(null), 3000);
    return () => clearTimeout(timer);
  }, [added]);
  const chosenClass = classId ?? (suggestedClassId && classes.some((cls) => cls.id === suggestedClassId) ? suggestedClassId : '');
  const weekday = today ? nextWeekday(today) : null;
  const dueOptions = today && weekday ? [
    { value: today, label: 'Today', name: 'Due today' },
    { value: addDays(today, 1), label: 'Tomorrow', name: 'Due tomorrow' },
    { value: weekday, label: formatDate(weekday, { weekday: 'short' }).split(',')[0], name: `Due ${formatDate(weekday, { weekday: 'long' }).split(',')[0]}` },
  ] : [];
  const showExtras = title.trim() !== '' && (dueOptions.length > 0 || classes.length > 0);
  return <form className="grid gap-1.5" onSubmit={async (event) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || pendingRef.current) return;
    pendingRef.current = true; setPending(true); setError('');
    try {
      await onAdd(trimmed, { dueDate: due || null, classId: chosenClass || null });
      setTitle(''); setDue(''); setClassId(null); setAdded({ title: trimmed });
    } catch (err) { setError(errorMessage(err)); } finally { pendingRef.current = false; setPending(false); }
  }}>
    <div className="relative">
      <Icon name="plus" size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
      <Input aria-label="New task" enterKeyHint="done" placeholder={placeholder} maxLength={300} value={title} readOnly={pending} aria-busy={pending || undefined} onChange={(event) => setTitle(event.target.value)} className="h-11 rounded-full bg-muted/70 pl-10 pr-20 shadow-none focus-visible:bg-card dark:bg-input/20" />
      <Button type="submit" variant="primary" size="sm" aria-label="Add task" busy={pending} disabled={!title.trim()} className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full px-3.5 pointer-coarse:h-9 pointer-coarse:min-h-0 disabled:opacity-0">Add</Button>
    </div>
    {showExtras && <div className="flex flex-wrap items-center gap-1.5 animate-in fade-in-0 duration-200">
      {dueOptions.length > 0 && <ToggleGroup type="single" value={due} onValueChange={setDue} aria-label="Quick add due date" variant="outline" size="sm" spacing={1} className="flex-wrap">
        {dueOptions.map((option) => <ToggleGroupItem key={option.value} value={option.value} aria-label={option.name} className="h-7 pointer-coarse:h-9 rounded-full bg-card px-3 text-xs font-semibold data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">{option.label}</ToggleGroupItem>)}
      </ToggleGroup>}
      {classes.length > 0 && <Select small aria-label="Quick add class" value={chosenClass} onChange={(event) => setClassId(event.target.value)} className="w-auto max-w-[12rem] data-[size=sm]:h-7 data-[size=sm]:rounded-full pointer-coarse:data-[size=sm]:h-9">
        <option value="">No class</option>
        {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
      </Select>}
    </div>}
    {error && <Hint tone="danger" role="alert">{error}</Hint>}
    {!error && added && <Hint role="status">Added: {added.title}</Hint>}
  </form>;
}

/**
 * Keeps the last completed task for five seconds with an Undo bar floating above the tab bar, so it is
 * seen wherever the row was. The timer pauses while the bar is hovered or focused. Completing from the
 * keyboard moves focus to Undo, since the finished row leaves the list. Repeating tasks are left out:
 * completing one makes the server create the next occurrence, which un-completing does not remove.
 */
export function useCompletionUndo(state: AppState): { onComplete: (item: TaskItem, options?: { focus?: boolean }) => void; undoBar: ReactNode } {
  const [recent, setRecent] = useState<TaskItem | null>(null);
  const [error, setError] = useState('');
  // The id being restored, so a newer completion's Undo is not shown as busy.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [focusUndo, setFocusUndo] = useState(false);
  const undoRef = useRef<HTMLButtonElement>(null);
  const pending = !!recent && pendingId === recent.id;
  useEffect(() => {
    if (!recent || pending || error || hovered || focused) return;
    const timer = setTimeout(() => setRecent(null), 5000);
    return () => clearTimeout(timer);
  }, [recent, pending, error, hovered, focused]);
  useEffect(() => {
    if (!focusUndo || !recent) return;
    setFocusUndo(false);
    undoRef.current?.focus();
  }, [focusUndo, recent]);
  // When the bar goes away its hover and focus go with it.
  useEffect(() => { if (!recent) { setHovered(false); setFocused(false); } }, [recent]);
  const onComplete = useCallback((item: TaskItem, options?: { focus?: boolean }) => {
    if (item.task.recurrence) return;
    setError(''); setRecent(item);
    if (options?.focus) setFocusUndo(true);
  }, []);
  const undoBar = recent && <div role="status" className="fixed inset-x-4 bottom-[calc(var(--nav-h)+12px)] z-30 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-2xl bg-card px-3 py-1.5 text-sm shadow-float ring-1 ring-foreground/[0.08] animate-in fade-in-0 slide-in-from-bottom-2 duration-200 lg:bottom-6"
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}>
    <Icon name="checkCircle" size={15} className="shrink-0 text-success" />
    <span className="min-w-0 flex-1 truncate">Completed: {recent.task.title}</span>
    <Button ref={undoRef} size="sm" variant="ghost" busy={pending} onClick={async () => {
      const target = recent;
      if (pendingId === target.id) return;
      setPendingId(target.id); setError('');
      try {
        await state.saveTask(target.id, { ...target.task, completed: false });
        // A task completed while this one was restoring keeps its own bar.
        setRecent((current) => current === target ? null : current);
        // Put focus back on the restored row's checkbox once it is back in the list.
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-task-check="${CSS.escape(target.id)}"]`)?.focus());
      } catch (err) { setError(errorMessage(err)); } finally { setPendingId((current) => current === target.id ? null : current); }
    }}>Undo<span className="sr-only">: {recent.task.title}</span></Button>
    {error && <Hint tone="danger" role="alert" className="basis-full">{error}</Hint>}
  </div>;
  return { onComplete, undoBar };
}

export function TaskRow({ item, state, showDate = true, centered = false, onComplete, badge }: { item: TaskItem; state: AppState; showDate?: boolean;
  /** A short note first in the details line, such as why a task is in Do now. */ badge?: { label: string; tone?: 'danger' | 'accent' | 'neutral' };
  /** Centers the checkbox on the title and details instead of the title's first line. */ centered?: boolean; onComplete?: (item: TaskItem, options?: { focus?: boolean }) => void }) {
  const [error, setError] = useState('');
  // Checkbox change events carry no pointer type, so remember whether the last press was a key.
  const keyboardRef = useRef(false);
  const metaId = useId();
  const { task } = item;
  const schoologyUrl = schoologyItemUrl(task, item.id);
  const sourceUrl = schoologyUrl ? schoologyOpenUrl(schoologyUrl) : taskLink(task);
  const cls = state.personal.classes.find((entry) => entry.id === task.classId);
  const overdue = isOverdue(task, state.today, clockTime(state.now, state.timeZone));
  const dueToday = task.dueDate === state.today && !overdue;
  // The ai-tasks beta sets a priority on every task, so it shows all three as a meter (normal included).
  const showBars = useBeta(AI_BETA);
  const hasMeta = badge || task.dueDate || cls || task.notes || task.priority || task.workLocation || task.subtasks?.length || task.recurrence || task.imported || task.reminder;
  return <li className={cn('group/task flex gap-3 rounded-2xl px-2.5 py-2.5 transition-colors hover:bg-muted/70', centered ? 'items-center' : 'items-start')}>
    <Checkbox className="size-[22px] rounded-full border-2 border-control-border shadow-none transition-colors hover:border-primary data-checked:border-primary [&_svg]:size-3.5" checked={task.completed} aria-label={`Mark ${task.title} ${task.completed ? 'incomplete' : 'complete'}`} data-task-check={item.id}
      onKeyDown={() => { keyboardRef.current = true; }} onPointerDown={() => { keyboardRef.current = false; }} onCheckedChange={async (checked) => {
      setError('');
      const keyboard = keyboardRef.current;
      try { await state.saveTask(item.id, { ...task, completed: checked === true }); if (checked === true) onComplete?.(item, { focus: keyboard }); } catch (err) { setError(errorMessage(err)); }
    }} />
    <div className="grid min-w-0 flex-1 gap-1">
      {/* The name stays "Edit {title}"; the due date, class and priority are read as its description. */}
      <button type="button" className="grid w-full min-w-0 gap-1 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background" onClick={() => state.navigate('tasks', { edit: item.id })} aria-label={`Edit ${task.title}`} aria-describedby={hasMeta ? metaId : undefined}>
        <span className={cn('text-[15px] font-semibold leading-snug', task.completed && 'line-through text-muted-foreground')}>{task.title}</span>
        {hasMeta && <span id={metaId} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium text-muted-foreground">
          {badge && <span className={cn('inline-flex items-center rounded-md px-1.5 py-0.5 font-bold', badge.tone === 'danger' ? 'bg-destructive/10 text-destructive' : badge.tone === 'accent' ? 'bg-primary-soft text-primary-soft-foreground' : 'bg-muted text-foreground/80')}>{badge.label}</span>}
          {showDate && task.dueDate && <span className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5', overdue ? 'bg-destructive/10 font-bold text-destructive' : dueToday ? 'bg-primary-soft font-bold text-primary-soft-foreground' : 'bg-secondary')}><Icon name="calendar" size={11} strokeWidth={2.4} />{overdue ? 'Overdue · ' : ''}{relativeDate(task.dueDate, state.today)}{task.dueTime ? ` · ${formatTime(task.dueTime)}` : ''}</span>}
          {!showDate && task.dueTime && <span className="inline-flex items-center gap-1"><Icon name="clock" size={11} strokeWidth={2.4} />{formatTime(task.dueTime)}</span>}
          {cls && <span className="inline-flex items-center gap-1.5"><ColorDot color={classColor(cls.id, 'class', cls.color).dot} size={8} />{cls.name}</span>}
          {task.priority && showBars && <PriorityLabel priority={task.priority} />}
          {showBars && <EstimateChip item={item} />}
          {showBars && <TaskWorkLabel task={task} state={state} />}
          {task.priority && !showBars && task.priority !== 'normal' && <span className={cn('inline-flex items-center gap-1', task.priority === 'high' && 'font-bold text-destructive')}><Icon name={task.priority === 'high' ? 'arrowUp' : 'arrowDown'} size={11} strokeWidth={2.6} />{task.priority === 'high' ? 'High priority' : 'Low priority'}</span>}
          {!!task.subtasks?.length && <span className="inline-flex items-center gap-1"><Icon name="tasks" size={11} strokeWidth={2.4} />{task.subtasks.filter(entry => entry.completed).length}/{task.subtasks.length} checklist</span>}
          {task.recurrence && <span className="inline-flex items-center gap-1"><Icon name="refresh" size={11} strokeWidth={2.4} />Repeats {task.recurrence.frequency}</span>}
          {task.reminder && <span className="inline-flex items-center gap-1"><Icon name="bell" size={11} strokeWidth={2.4} />Reminder</span>}
          {task.imported && <span className="inline-flex items-center gap-1"><Icon name="calendar" size={11} strokeWidth={2.4} />{task.imported.sourceRemoved ? 'Calendar · source removed' : 'Calendar'}</span>}
          {task.notes && <span className="inline-flex"><Icon name="edit" size={12} aria-hidden="true" /><span className="sr-only">Has notes</span></span>}
        </span>}
      </button>
      {error && <Hint tone="danger" role="alert">{error}</Hint>}
    </div>
    {sourceUrl && <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'shrink-0 text-muted-foreground')} aria-label={schoologyUrl ? `Open in Schoology: ${task.title}` : `Open link for ${task.title}`} title={schoologyUrl ? 'Open in Schoology' : 'Open link'}><Icon name="externalLink" /></a>}
  </li>;
}
