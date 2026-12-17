import { useState } from 'react';
import { Text } from 'react-native';
import { randomUUID } from 'expo-crypto';
import type { Schedule, ScheduleSlot } from './generated/schedule';
import type { Props } from './Screens';
import { Action, Card, Choices, Field, Row, s } from './ui';

type School = { id: string; name: string; schedule: Schedule; version: number; memberLocked: boolean; supportLocked: boolean };
type Proposal = { id: string; proposerId: string; summary: string; status: string; votesFor: number; votesAgainst: number; schedule: Schedule };
type Mode = 'private' | 'school' | 'create' | 'proposal';
const weekdays = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];

export function Rotation({ w, api, run, open, busy }: Props) {
  const [draft, edit] = useState<{ schedule: Schedule; mode: Mode; version: number; original: typeof w }>();
  const [index, select] = useState(0);
  const [name, rename] = useState('');
  const [location, locate] = useState('');
  const [summary, describe] = useState('');
  const [exception, setDate] = useState('');
  const [proposals, list] = useState<{ proposals: Proposal[]; canVote: boolean; canPropose: boolean }>();
  const [confirm, ask] = useState(false);
  const load = async () => list(await api.read('proposals.list'));
  const start = (mode: Mode) => run(async () => {
    const school = w.school && mode !== 'create' ? await api.read<School>('school.get', { id: w.school.id }) : null;
    if (mode === 'school' && (school?.memberLocked || school?.supportLocked)) throw new Error('This schedule is locked. Request a correction or propose a change.');
    const schedule: Schedule = school?.schedule ?? {
      version: 1, timeZone: w.timeZone, periods: [{ id: 'A', label: 'A', kind: 'class' }],
      cycleDays: [{ id: 'day1', label: 'Day 1', slots: [] }], anchorDate: w.today.date, anchorCycleDayId: 'day1',
      schoolWeekdays: [1,2,3,4,5], advanceWeekdays: [1,2,3,4,5], exceptions: [],
    };
    select(0); ask(false);
    edit({ mode, original: w, version: school?.version ?? 0, schedule: mode === 'private' ?
      w.personal.customSchedule ?? (w.personal.grade && schedule.gradeSchedules?.[w.personal.grade]) ?? schedule : schedule });
  }, false);
  if (!draft) return <>
    {w.school && <>
      <Action disabled={w.personal.scheduleLocked !== false} onPress={() => start('private')}>{w.personal.scheduleLocked !== false ? 'Unlock in Schedule to edit your rotation' : 'Edit my private rotation'}</Action>
      {w.personal.customSchedule && w.personal.scheduleLocked === false && <Action danger onPress={() => run(() => api.save(w.base, { ...w.personal, customSchedule: null }, 'personal'))}>Return to school rotation</Action>}
      <Action onPress={() => start('school')}>Edit shared bell times</Action>
      <Action onPress={() => run(load, false)}>View proposals</Action>
      {proposals?.canPropose && <Action onPress={() => start('proposal')}>Propose schedule changes</Action>}
      {proposals?.proposals.map(p => <Card key={p.id}>
        <Text style={s.bold}>{p.summary}</Text><Text style={s.meta}>{p.status} · {p.votesFor} for · {p.votesAgainst} against</Text>
        {p.schedule.cycleDays.map(d => <Text key={d.id} style={s.small}>{d.label} · {d.slots.map(t => t.start + '–' + t.end).join(', ')}</Text>)}
        {p.status === 'open' && <Row>{proposals.canVote && ['for','against'].map(vote => <Action key={vote} onPress={() => run(async () => {
          await api.send('proposals.vote', { proposalId: p.id, vote }); await load();
        })}>Vote {vote}</Action>)}
        {p.proposerId === w.user.id && <Action danger onPress={() => run(async () => { await api.send('proposals.withdraw', { proposalId: p.id }); await load(); })}>Withdraw</Action>}</Row>}
      </Card>)}
    </>}
    <Action onPress={() => start('create')}>Create a school</Action>
  </>;
  const { schedule, mode, version, original } = draft;
  const day = schedule.cycleDays[index];
  const update = (changes: Partial<Schedule>) => { edit({ ...draft, schedule: { ...schedule, ...changes } }); ask(false); };
  const changeDay = (patch: Partial<typeof day>) => update({ cycleDays: schedule.cycleDays.map(d => d === day ? { ...d, ...patch } : d) });
  const slot = (t: ScheduleSlot, fields: Partial<ScheduleSlot>) => changeDay({ slots: day.slots.map(x => t === x ? { ...t, ...fields } : x) });
  const save = () => run(async () => {
    const schoolId = original.school?.id;
    if (mode === 'private') await api.save(original.base, { ...original.personal, customSchedule: schedule }, 'personal');
    if (mode === 'school') await api.send('school.update', { schoolId, schedule, expectedVersion: version });
    if (mode === 'proposal') await api.send('proposals.create', { schoolId, schedule, baseVersion: version, summary });
    if (mode === 'create') {
      const result = await api.send<School>('school.create', { name, location, schedule });
      await api.send('school.join', { schoolId: result.id, choice: 'community', expectedSchoolId: schoolId });
    }
    open('Schedule');
  });
  return <>
    <Text style={s.meta}>{mode === 'private' ? 'Only your schedule will change.' : mode === 'proposal' ? 'Members will vote on this change.' : 'This schedule is shared with the school.'}</Text>
    {mode === 'create' && <><Field label="School name" value={name} change={rename} /><Field label="Location" value={location} change={locate} /></>}
    {mode === 'proposal' && <Field label="Proposed changes" value={summary} change={describe} multiline />}
    <Field label="Time zone" value={schedule.timeZone} change={timeZone => update({ timeZone })} />
    <Field label="Anchor date (YYYY-MM-DD)" value={schedule.anchorDate} change={anchorDate => update({ anchorDate })} />
    {(['schoolWeekdays','advanceWeekdays'] as const).map(key => <Card key={key}>
      <Text style={s.bold}>{key === 'schoolWeekdays' ? 'School days' : 'Advance rotation on'}</Text>
      <Row>{weekdays.map((label,i) => <Action key={label} active={schedule[key].includes(i+1)} onPress={() => update({
        [key]: schedule[key].includes(i+1) ? schedule[key].filter(n => n !== i+1) : [...schedule[key], i+1],
      })}>{label}</Action>)}</Row>
    </Card>)}
    <Text style={s.value}>Periods</Text>
    {schedule.periods.map(t => <Card key={t.id}>
      <Field label="Period name" value={t.label} change={label => update({ periods: schedule.periods.map(x => t === x ? { ...t, label } : x) })} />
      <Choices options={['class','lunch','other']} value={t.kind} change={kind => update({ periods: schedule.periods.map(x => t === x ? { ...t, kind: kind as typeof t.kind } : x) })} />
    </Card>)}
    <Action onPress={() => update({ periods: [...schedule.periods, { id: randomUUID(), label: '', kind: 'class' }] })}>Add period</Action>
    <Row>{schedule.cycleDays.map((d,i) => <Action key={d.id} active={i === index} onPress={() => select(i)}>{d.label}</Action>)}
      <Action onPress={() => { update({ cycleDays: [...schedule.cycleDays, { id: randomUUID(), label: 'Day ' + (schedule.cycleDays.length+1), slots: [] }] }); select(schedule.cycleDays.length); }}>Add rotation day</Action></Row>
    <Field label="Day name" value={day.label} change={label => changeDay({ label })} />
    <Action active={schedule.anchorCycleDayId === day.id} onPress={() => update({ anchorCycleDayId: day.id })}>Use this day on the anchor date</Action>
    {day.slots.map(t => <Card key={t.id}>
      <Row>{schedule.periods.map(period => <Action key={period.id} active={t.periodId === period.id} onPress={() => slot(t, { periodId: period.id })}>{period.label}</Action>)}</Row>
      <Field label="Start (HH:mm)" value={t.start} change={start => slot(t, { start })} />
      <Field label="End (HH:mm)" value={t.end} change={end => slot(t, { end })} />
      <Action danger onPress={() => changeDay({ slots: day.slots.filter(x => x !== t) })}>Remove time</Action>
    </Card>)}
    <Action onPress={() => changeDay({ slots: [...day.slots, { id: randomUUID(), periodId: schedule.periods[0].id, start: '', end: '' }] })}>Add time</Action>
    <Card><Text style={s.bold}>Calendar exceptions</Text>
      {schedule.exceptions.map(e => <Action key={e.date} onPress={() => update({ exceptions: schedule.exceptions.filter(x => x !== e) })}>Remove {e.date} · {e.kind}</Action>)}
      <Field label="Date (YYYY-MM-DD)" value={exception} change={setDate} />
      <Action disabled={!exception} onPress={() => update({ exceptions: [...schedule.exceptions, { kind: 'closure', date: exception, advanceCycle: false }] })}>Close school and pause rotation</Action>
      <Action disabled={!exception} onPress={() => update({ exceptions: [...schedule.exceptions, { kind: 'reset', date: exception, cycleDayId: day.id, advanceCycle: true }] })}>Reset to {day.label}</Action>
    </Card>
    <Action active disabled={busy} onPress={() => confirm || mode === 'private' ? save() : ask(true)}>{confirm ? mode === 'create' ? 'Confirm creation and switch schools' : 'Confirm shared change' : 'Save rotation'}</Action>
    <Action onPress={() => edit(undefined)}>Cancel</Action>
  </>;
}
