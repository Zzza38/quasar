'use client';

import { createContext, useContext, useEffect, useId, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { api, errorMessage } from '@/client/api';
import { resolveDay, type PersonalSchedule, type ResolvedDay, type Schedule } from '@/domain/schedule';
import {
  AVAILABILITIES, AVAILABILITY_HINTS, AVAILABILITY_LABELS, DEFAULT_STATUS_SETTINGS, DURATIONS, DURATION_LABELS, LOCATION_PRESETS, STATUS_BETA, STATUS_LOCATION_MAX,
  defaultRule, durationEnd, manualActive, resolveStatus, ruleTargets, statusText, tidyLocation, visibleToFriends,
  type Availability, type ResolvedStatus, type RuleTarget, type StatusDuration, type StatusRule, type StatusRules, type StatusSettings,
} from '@/domain/status';
import { addDays, formatDate, formatRoom, formatTime, instantParts } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { AppState } from './app-state';
import { useBeta } from './betas';
import { Icon } from './icon';
import { MemberAvatar, StatusDot, type AvatarStatus } from './member-avatar';
import { Button, ChoiceGroup, ChoiceItem, ErrorText, Eyebrow, Field, Hint, Input, Modal, Select, Spacer, Toggle } from './primitives';

/**
 * Status indicators on the client (src/domain/status.ts; beta `status-indicators`). StatusProvider resolves the
 * student's own status and every friend's once per clock tick, from timetables the workspace already holds
 * (community.classmates) and the settings the server shared (community.statuses). Outside the beta it provides
 * nothing, so every hook returns null and no dot shows anywhere.
 */

type StatusModel = {
  /** The student's own status right now, invisible included (they see a hollow grey dot). */
  own: ResolvedStatus | null;
  settings: StatusSettings;
  /** Friends' statuses as friends may see them: invisible ones are left out. */
  friends: Map<string, ResolvedStatus>;
  /** The student's own day today, for "Until this period ends". */
  day: ResolvedDay | null;
  targets: RuleTarget[];
  cycleDayCount: number;
  accountId: string;
  online: boolean;
  timeZone: string;
  today: string;
  now: Date;
  save: (settings: Pick<StatusSettings, 'auto' | 'rules'>) => Promise<void>;
  setManual: (availability: Availability, location: string, until: string | null) => Promise<void>;
  clear: () => Promise<void>;
};

const StatusContext = createContext<StatusModel | null>(null);

function dayOf(schedule: Schedule, date: string, personal: PersonalSchedule): ResolvedDay | null {
  try { return resolveDay(schedule, date, personal); } catch { return null; }
}

/** Wrap the signed-in app (inside BetaProvider). Provides nothing for accounts outside the beta. */
export function StatusProvider({ state, children }: { state: AppState; children: ReactNode }) {
  const on = useBeta(STATUS_BETA);
  return on ? <StatusModelProvider state={state}>{children}</StatusModelProvider> : <>{children}</>;
}

function StatusModelProvider({ state, children }: { state: AppState; children: ReactNode }) {
  const { context, personal, today, now, online, timeZone } = state;
  const accountId = context.user.id;
  const schoolSchedule = context.school.schedule;
  // The answer of the last change shows at once and stays until the workspace catches up with it.
  const [local, setLocal] = useState<StatusSettings | null>(null);
  // A context saved before status indicators has no `status`.
  const settings = local ?? context.status ?? DEFAULT_STATUS_SETTINGS;
  const classmates = context.community?.classmates;
  const shared = context.community?.statuses;
  const day = useMemo(() => dayOf(schoolSchedule, today, personal), [schoolSchedule, today, personal]);
  const targets = useMemo(() => ruleTargets(schoolSchedule, personal), [schoolSchedule, personal]);
  const own = useMemo(() => resolveStatus(settings, day, now, formatRoom), [settings, day, now]);
  const friends = useMemo(() => {
    const days = new Map((classmates ?? []).map(friend => [friend.id, friend.personal]));
    const map = new Map<string, ResolvedStatus>();
    for (const friend of shared ?? []) {
      // Only a friend at the viewer's school has a timetable here; anyone else can only have a manual status.
      const theirs = days.get(friend.id);
      const status = visibleToFriends(resolveStatus(friend, theirs ? dayOf(schoolSchedule, today, theirs) : null, now, formatRoom));
      if (status) map.set(friend.id, status);
    }
    return map;
  }, [classmates, shared, schoolSchedule, today, now]);
  const apply = async (change: Promise<StatusSettings>) => {
    const next = await change;
    setLocal(next);
    if (await state.refresh()) setLocal(null);
  };
  const model: StatusModel = {
    own, settings, friends, day, targets, cycleDayCount: schoolSchedule.cycleDays.length, accountId, online, timeZone, today, now,
    save: (next) => apply(api.status.settings.mutate({ accountId, auto: next.auto, rules: next.rules })),
    setManual: (availability, location, until) => apply(api.status.set.mutate({ accountId, availability, location, until })),
    clear: () => apply(api.status.clear.mutate({ accountId })),
  };
  return <StatusContext.Provider value={model}>{children}</StatusContext.Provider>;
}

/** A friend's status right now; null outside the beta, for non-friends, and while they share nothing or are invisible. */
export function useFriendStatus(userId: string | null | undefined): ResolvedStatus | null {
  const model = useContext(StatusContext);
  return userId ? model?.friends.get(userId) ?? null : null;
}
/** The signed-in student's own status right now; null outside the beta or when there is none. */
export function useOwnStatus(): ResolvedStatus | null {
  return useContext(StatusContext)?.own ?? null;
}
/** What MemberAvatar takes for its dot. */
export function avatarStatus(status: ResolvedStatus | null): AvatarStatus | null {
  return status ? { availability: status.availability, text: statusText(status) } : null;
}

/** MemberAvatar for someone who may be a friend: with their status dot when they share one with the viewer. */
export function FriendAvatar({ userId, ...props }: Omit<ComponentProps<typeof MemberAvatar>, 'status'> & { userId: string }) {
  return <MemberAvatar {...props} status={avatarStatus(useFriendStatus(userId))} />;
}

/** "until 10:10 AM", "until tomorrow", "until Fri, Dec 11 3:00 PM". */
function untilText(iso: string, timeZone: string, today: string): string {
  const { date, time } = instantParts(iso, timeZone);
  if (date === today) return `until ${formatTime(time)}`;
  if (date === addDays(today, 1)) return time === '00:00' ? 'until tomorrow' : `until tomorrow ${formatTime(time)}`;
  return `until ${formatDate(date)} ${formatTime(time)}`;
}

/** The second line under a status: where it came from and how long it lasts. */
function statusSource(status: ResolvedStatus, model: Pick<StatusModel, 'timeZone' | 'today'>): string {
  const until = status.until ? untilText(status.until, model.timeZone, model.today) : '';
  if (status.source === 'manual') return status.until ? `Set by you, ${until}` : 'Set by you, until you change it';
  return `Automatic${until ? `, ${until}` : ''}`;
}

/** The status text a friend card or profile shows, with its dot. Renders nothing when there is no status. */
export function StatusLine({ status, className }: { status: ResolvedStatus | null; className?: string }) {
  if (!status) return null;
  return <span className={cn('flex min-w-0 items-center gap-1.5', className)}>
    <StatusDot availability={status.availability} size="xs" inline />
    <span className="truncate">{statusText(status)}</span>
  </span>;
}

/* ---------- Your own status: the row in Account and its picker ---------- */

/**
 * Account → your status, under your name like Discord's status under your avatar. A tap opens the picker; Clear ends
 * a manual status at once.
 */
export function OwnStatusRow() {
  const model = useContext(StatusContext);
  const [open, setOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  if (!model) return null;
  const { own } = model;
  const manual = manualActive(model.settings.manual, model.now);
  const clear = async () => {
    setClearing(true); setError('');
    try { await model.clear(); } catch (err) { setError(errorMessage(err)); } finally { setClearing(false); }
  };
  return <div className="grid gap-1.5">
    <div className="flex items-center gap-2">
      <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl bg-muted/80 px-4 py-3 text-left ring-1 ring-inset ring-foreground/[0.04] outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
        {own ? <StatusDot availability={own.availability} size="md" inline /> : <span aria-hidden="true" className="size-3 shrink-0 rounded-full ring-2 ring-inset ring-muted-foreground/40" />}
        <span className="grid min-w-0 flex-1 gap-0.5">
          <strong className="truncate text-sm font-semibold">{own ? statusText(own) : 'No status right now'}</strong>
          <Hint className="truncate">{own ? statusSource(own, model) : 'Set one, or turn on automatic status below'}</Hint>
        </span>
        <span className="shrink-0 text-xs font-semibold text-muted-foreground">Change</span>
      </button>
      {manual && <Button size="sm" variant="ghost" aria-label="Clear your status" busy={clearing} disabled={!model.online || clearing} onClick={() => void clear()}>Clear</Button>}
    </div>
    {error && <Hint tone="danger" role="alert">{error}</Hint>}
    {open && <StatusPicker model={model} onClose={() => setOpen(false)} />}
  </div>;
}

const CUSTOM = 'custom';
const NONE = 'none';
type LocationChoice = typeof NONE | typeof CUSTOM | typeof LOCATION_PRESETS[number];
const isPreset = (text: string): text is typeof LOCATION_PRESETS[number] => (LOCATION_PRESETS as readonly string[]).includes(text);

function StatusPicker({ model, onClose }: { model: StatusModel; onClose: () => void }) {
  const current = manualActive(model.settings.manual, model.now) ? model.settings.manual : null;
  const [availability, setAvailability] = useState<Availability>(current?.availability ?? model.own?.availability ?? 'available');
  const startLocation = current?.location ?? '';
  const [place, setPlace] = useState<LocationChoice>(!startLocation ? NONE : isPreset(startLocation) ? startLocation : CUSTOM);
  const [custom, setCustom] = useState(isPreset(startLocation) ? '' : startLocation);
  const periodEnd = durationEnd('period', model.now, model.timeZone, model.day);
  const [duration, setDuration] = useState<StatusDuration>(periodEnd ? 'period' : 'hour');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const ids = useId();
  const location = availability === 'invisible' || place === NONE ? '' : place === CUSTOM ? tidyLocation(custom) : place;
  const tooLong = location.length > STATUS_LOCATION_MAX;
  const save = async () => {
    // The end is worked out when Save is pressed, so a picker left open a while doesn't send a time already past.
    const until = durationEnd(duration, new Date(), model.timeZone, model.day);
    if (until === undefined) { setError('There’s no period to end right now. Pick another duration.'); return; }
    setPending(true); setError('');
    try { await model.setManual(availability, location, until); onClose(); }
    catch (err) { setError(errorMessage(err)); }
    finally { setPending(false); }
  };
  const clear = async () => {
    setPending(true); setError('');
    try { await model.clear(); onClose(); } catch (err) { setError(errorMessage(err)); } finally { setPending(false); }
  };
  return <Modal open onClose={onClose} busy={pending} title="Set your status" description="Only your friends see it. It’s text you choose, never your phone’s location."
    footer={<>
      {current && <Button variant="ghost" disabled={pending || !model.online} onClick={() => void clear()}>Clear status</Button>}
      <Spacer />
      <Button variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
      <Button variant="primary" busy={pending} disabled={!model.online || tooLong || (place === CUSTOM && availability !== 'invisible' && !location)} onClick={() => void save()}>Set status</Button>
    </>}>
    <div className="grid gap-5">
      <section className="grid gap-2" aria-labelledby={`${ids}-availability`}>
        <Eyebrow><span id={`${ids}-availability`}>Availability</span></Eyebrow>
        <ChoiceGroup<Availability> value={availability} onChange={setAvailability} label="Availability" className="grid gap-1.5">
          {AVAILABILITIES.map(option => <ChoiceItem key={option} value={option}
            className="flex items-center gap-3 rounded-xl bg-card px-3 py-2.5 text-left ring-1 ring-inset ring-foreground/[0.08] outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[state=on]:bg-primary-soft data-[state=on]:ring-2 data-[state=on]:ring-primary">
            <StatusDot availability={option} size="md" inline />
            <span className="grid min-w-0 gap-0.5"><strong className="text-sm font-semibold">{AVAILABILITY_LABELS[option]}</strong><Hint>{AVAILABILITY_HINTS[option]}</Hint></span>
          </ChoiceItem>)}
        </ChoiceGroup>
      </section>
      {availability !== 'invisible' && <section className="grid gap-2" aria-labelledby={`${ids}-where`}>
        <Eyebrow><span id={`${ids}-where`}>Where you are</span></Eyebrow>
        <ChoiceGroup<LocationChoice> value={place} onChange={setPlace} label="Where you are" className="flex flex-wrap gap-1.5">
          {([NONE, ...LOCATION_PRESETS, CUSTOM] as LocationChoice[]).map(option => <ChoiceItem key={option} value={option}
            className="flex h-8 items-center gap-1 rounded-full bg-card px-3 text-[13px] font-semibold text-muted-foreground ring-1 ring-inset ring-foreground/[0.1] outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=on]:bg-primary-soft data-[state=on]:text-primary-soft-foreground data-[state=on]:ring-primary">
            {option === NONE ? 'Don’t say' : option === CUSTOM ? <><Icon name="edit" size={12} />Custom</> : option}
          </ChoiceItem>)}
        </ChoiceGroup>
        {place === CUSTOM && <Field label="Custom location" htmlFor={`${ids}-custom`} hint={`Up to ${STATUS_LOCATION_MAX} characters, like “Art room” or “Bleachers”.`} error={tooLong ? `Keep it to ${STATUS_LOCATION_MAX} characters.` : undefined}>
          <Input id={`${ids}-custom`} autoFocus maxLength={STATUS_LOCATION_MAX} value={custom} onChange={event => setCustom(event.target.value)} placeholder="Where are you?" />
        </Field>}
      </section>}
      <Field label="For how long" htmlFor={`${ids}-duration`} hint={duration === 'forever' && model.settings.auto ? 'Your automatic status comes back when you clear this.' : 'After that, your automatic status takes over again.'}>
        <Select id={`${ids}-duration`} value={duration} onChange={event => setDuration(event.target.value as StatusDuration)}>
          {DURATIONS.map(option => <option key={option} value={option} disabled={option === 'period' && !periodEnd}>{DURATION_LABELS[option]}</option>)}
        </Select>
      </Field>
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  </Modal>;
}

/* ---------- Account → Status: automatic status and per-period rules ---------- */

const KIND_LABEL: Record<RuleTarget['kind'], string> = { free: 'Free', lunch: 'Lunch', other: 'Other period' };
const sameRule = (a: StatusRule, b: StatusRule) => a.availability === b.availability && tidyLocation(a.location) === tidyLocation(b.location);

/** Rules as saved: a rule that matches its period's default is left out, so a later default change still reaches it. */
function savedRules(targets: RuleTarget[], draft: StatusRules): StatusRules {
  const rules: StatusRules = {};
  for (const target of targets) {
    const rule = draft[target.periodId];
    if (rule && !sameRule(rule, defaultRule(target.kind, target.label))) rules[target.periodId] = { availability: rule.availability, location: rule.availability === 'invisible' ? '' : tidyLocation(rule.location) };
  }
  return rules;
}

function daysText(target: RuleTarget, cycleDayCount: number): string {
  if (target.days.length >= cycleDayCount) return 'Every day';
  return target.days.length > 3 ? `${target.days.slice(0, 3).join(', ')} +${target.days.length - 3}` : target.days.join(', ');
}

/** The Status block in Account: the automatic switch, then one row per free, lunch and other period of the rotation. */
export function StatusSettingsPanel() {
  const model = useContext(StatusContext);
  const [draft, setDraft] = useState<StatusRules | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  // A rules change saved from another device replaces the draft. Only a change in the saved rules does this, so a
  // failed save keeps what the student was editing.
  const savedText = JSON.stringify(model?.settings.rules ?? {});
  useEffect(() => { setDraft(null); }, [savedText]);
  if (!model) return null;
  const { settings, targets } = model;
  const rules = draft ?? settings.rules;
  const dirty = draft !== null && JSON.stringify(savedRules(targets, draft)) !== JSON.stringify(savedRules(targets, settings.rules));
  const tooLong = Object.values(rules).some(rule => tidyLocation(rule.location).length > STATUS_LOCATION_MAX);
  const run = async (change: () => Promise<void>) => {
    setPending(true); setError(''); setSaved(false);
    try { await change(); setSaved(true); } catch (err) { setError(errorMessage(err)); } finally { setPending(false); }
  };
  const setRule = (target: RuleTarget, rule: StatusRule) => { setSaved(false); setDraft({ ...rules, [target.periodId]: rule }); };
  return <div className="grid gap-3">
    <Toggle checked={settings.auto} disabled={!model.online || pending} onChange={auto => void run(() => model.save({ auto, rules: savedRules(targets, settings.rules) }))}
      label="Automatically set per class"
      description="Busy during your classes. During free periods and lunch, your status follows what you pick below." />
    {settings.auto && <>
      {targets.length === 0 && <Hint>No free periods or lunch in your rotation yet. Mark a block as free on the Classes page and it shows up here.</Hint>}
      {targets.length > 0 && <ul className="grid gap-2" aria-label="Status during free periods and lunch">
        {targets.map(target => <RuleRow key={target.periodId} target={target} days={daysText(target, model.cycleDayCount)} rule={rules[target.periodId] ?? defaultRule(target.kind, target.label)}
          disabled={!model.online || pending} onChange={rule => setRule(target, rule)} />)}
      </ul>}
      {targets.length > 0 && <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" busy={pending} disabled={!model.online || !dirty || tooLong} onClick={() => void run(async () => { await model.save({ auto: true, rules: savedRules(targets, rules) }); setDraft(null); })}>Save period rules</Button>
        {dirty && <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDraft(null)}>Undo changes</Button>}
        {saved && !dirty && <Hint role="status">Saved</Hint>}
      </div>}
    </>}
    <Hint>{model.online ? 'Only your friends see your status. Choose Invisible to hide it, location included.' : 'Connect to the internet to change your status settings.'}</Hint>
    {error && <ErrorText>{error}</ErrorText>}
  </div>;
}

function RuleRow({ target, days, rule, disabled, onChange }: { target: RuleTarget; days: string; rule: StatusRule; disabled: boolean; onChange: (rule: StatusRule) => void }) {
  const id = useId();
  const fallback = defaultRule(target.kind, target.label).location;
  const choices = [...new Set([fallback, ...LOCATION_PRESETS])];
  const [custom, setCustom] = useState(() => !!rule.location && !choices.includes(rule.location));
  const title = target.kind === 'free' ? `${target.label} · Free` : target.label;
  const place = !rule.location && !custom ? NONE : custom ? CUSTOM : rule.location;
  return <li className="grid gap-2 rounded-2xl bg-muted/70 p-3 ring-1 ring-inset ring-foreground/[0.04]">
    <div className="flex min-w-0 items-baseline justify-between gap-2">
      <strong className="truncate text-sm font-bold" id={`${id}-title`}>{title}</strong>
      <Hint className="shrink-0 text-[12px]">{target.kind === 'other' ? `${KIND_LABEL.other} · ` : ''}{days}</Hint>
    </div>
    <div className="grid grid-cols-2 gap-2">
      <Select small aria-label={`Availability during ${title}`} value={rule.availability} disabled={disabled}
        onChange={event => onChange({ availability: event.target.value as Availability, location: event.target.value === 'invisible' ? '' : rule.location })}>
        {AVAILABILITIES.map(option => <option key={option} value={option}>{AVAILABILITY_LABELS[option]}</option>)}
      </Select>
      <Select small aria-label={`Where you are during ${title}`} value={rule.availability === 'invisible' ? NONE : place} disabled={disabled || rule.availability === 'invisible'}
        onChange={event => {
          const next = event.target.value;
          setCustom(next === CUSTOM);
          onChange({ ...rule, location: next === NONE ? '' : next === CUSTOM ? (choices.includes(rule.location) ? '' : rule.location) : next });
        }}>
        <option value={NONE}>Don’t say</option>
        {choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
        <option value={CUSTOM}>Custom…</option>
      </Select>
    </div>
    {custom && rule.availability !== 'invisible' && <Input small aria-label={`Custom location during ${title}`} maxLength={STATUS_LOCATION_MAX} placeholder="Where are you?" value={rule.location} disabled={disabled}
      onChange={event => onChange({ ...rule, location: event.target.value })} />}
  </li>;
}

