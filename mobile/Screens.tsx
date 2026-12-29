import { useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { Action, Card, Choices, Field, Row, s } from './ui';
import type { Client, Entity, Task, Workspace } from './api';
import type { PersonalSchedule, StudentClass, ScheduleSlot } from './generated/schedule';
import { Timeline, type Selection } from './Periods';
import { Social } from './Social';
import { Settings } from './Settings';

export type Screen = 'Today' | 'Schedule' | 'Classes' | 'Tasks' | 'People' | 'Messages' | 'Account' | 'School' | 'Sign in' | 'Grades' | 'Calendars' | 'Betas' | 'Rotation' | 'Announcements' | 'Study tools';
export type Props = {
  w: Workspace; api: Client; screen: Screen; busy: boolean;
  run: (job: () => Promise<unknown>, refresh?: boolean) => Promise<void>;
  open: (screen: Screen) => void; selectDay: (date: string) => void; logout: () => void;
  selectPeriod: (selection: Selection) => void; adjustDate?: string;
};
export function Screens(p: Props) {
  return <>
    <Text style={s.heading}>{p.screen}</Text>
    {p.screen === 'Tasks' ? <Tasks {...p} /> : p.screen === 'Schedule' ? <Schedule {...p} /> :
      p.screen === 'Classes' ? <Classes {...p} /> : p.screen === 'People' || p.screen === 'Messages' ?
      <Social {...p} /> : <Settings {...p} />}
  </>;
}

function Tasks({ w, api, run, busy }: Props) {
  const [editor, edit] = useState<{ base: Entity<Task> | null; task: Task; id: string }>();
  const [filter, setFilter] = useState('Open');
  const [search, setSearch] = useState('');
  const [remove, confirm] = useState(false);
  const [item, setItem] = useState('');
  const [selected, select] = useState('');
  if (editor) {
    const { base, task, id } = editor;
    const patch = (changes: Partial<Task>) => edit({ ...editor, task: { ...task, ...changes } });
    const close = () => { edit(undefined); confirm(false); setItem(''); };
    return <>
      <Field label="Title" value={task.title} change={title => patch({ title })} />
      <Field label="Notes" value={task.notes} change={notes => patch({ notes })} multiline />
      <Field label="Due date (YYYY-MM-DD)" value={task.dueDate ?? ''} change={date => patch({ dueDate: date || null })} />
      <Row><Action onPress={() => patch({ dueDate: w.today.date })}>Today</Action>
        <Action onPress={() => patch({ dueDate: null, dueTime: null, recurrence: null, reminder: null })}>No due date</Action></Row>
      <Field label="Time (HH:mm)" value={task.dueTime ?? ''} change={time => patch({ dueTime: time || null })} />
      <Text style={s.bold}>Class</Text>
      <Row><Action active={!task.classId} onPress={() => patch({ classId: null })}>None</Action>
        {w.personal.classes.map(c => <Action key={c.id} active={task.classId === c.id} onPress={() => patch({ classId: c.id })}>{c.name}</Action>)}</Row>
      <Text style={s.bold}>Priority</Text>
      <Choices options={['low', 'normal', 'high']} value={task.priority ?? 'normal'} change={v => patch({ priority: v as Task['priority'] })} />
      <Choices options={['in-class', 'out-of-class']} value={task.workLocation} change={v => patch({ workLocation: v as Task['workLocation'], workLocationSource: 'manual' })} />
      {task.dueDate && !task.imported && <>
        <Text style={s.bold}>Repeat</Text>
        <Choices options={['Never', 'daily', 'weekly', 'monthly']} value={task.recurrence?.frequency ?? 'Never'}
          change={v => patch({ recurrence: v === 'Never' ? null : { frequency: v as 'daily' | 'weekly' | 'monthly', interval: 1, until: null } })} />
        {task.recurrence && <Field label="Repeat until (YYYY-MM-DD)" value={task.recurrence.until ?? ''} change={until => patch({ recurrence: { ...task.recurrence!, until: until || null } })} />}
      </>}
      {task.dueDate && <>
        <Text style={s.bold}>Remind me this many minutes before</Text>
        <Choices options={['Off', '0', '15', '30', '60', '1440']} value={task.reminder ? String(task.reminder.minutesBefore) : 'Off'}
          change={v => patch({ reminder: v === 'Off' ? null : { minutesBefore: Number(v), timeZone: w.timeZone } })} />
      </>}
      {task.imported?.url && <Action onPress={() => Linking.openURL(task.imported!.url!)}>Open source</Action>}
      <Card>
        {task.subtasks?.map(t => <Row key={t.id}>
          <Action onPress={() => patch({ subtasks: task.subtasks?.map(x => x.id === t.id ? { ...x, completed: !x.completed } : x) })}>{t.completed ? '✓ ' : '○ '}{t.title}</Action>
          <Action danger onPress={() => patch({ subtasks: task.subtasks?.filter(x => x.id !== t.id) })}>Remove</Action>
        </Row>)}
        {w.betas.some(b => b.key === 'ai-tools') && <Action disabled={!task.title} onPress={() => run(async () => {
          const { steps } = await api.send<{ steps: string[] }>('ai.breakdown', task);
          patch({ subtasks: [...task.subtasks ?? [], ...steps.map(title => ({ id: randomUUID(), title, completed: false }))] });
        }, false)}>Generate checklist with AI</Action>}
        <Field label="Checklist item"  value={item} change={setItem} />
        <Action disabled={!item.trim()} onPress={() => { patch({ subtasks: [...task.subtasks ?? [], { title: item, completed: false, id: randomUUID() }] }); setItem(''); }}>Add item</Action>
      </Card>
      <Row><Action active disabled={busy || !task.title.trim()} onPress={() => run(async () => { await api.save(base, task, id); close(); })}>Save task</Action>
        <Action onPress={close}>Cancel</Action>
        {base && <Action danger disabled={busy} onPress={() => remove ? run(async () => { await api.save(base, null); close(); }) : confirm(true)}>{remove ? 'Confirm delete' : 'Delete'}</Action>}</Row>
    </>;
  }
  const list = w.tasks.filter(({ data: t }) => (!selected || selected === t.classId) && (filter === 'All' || t.completed === (filter === 'Done'))
    && (t.title + ' ' + t.notes).toLowerCase().includes(search.toLowerCase())).sort((a,b) =>
    ((a.data.dueDate ?? 'z') + (a.data.dueTime ?? 'z')).localeCompare((b.data.dueDate ?? 'z') + (b.data.dueTime ?? 'z')));
  return <>
    <Action active onPress={() => edit({ base: null, id: randomUUID(), task: { title: '', notes: '', classId: selected || null, completed: false, dueDate: null, dueTime: null } })}>Add task</Action>
    <Choices options={['Open', 'Done', 'All']} value={filter} change={setFilter} />
    <Field label="Search tasks" value={search} change={setSearch} />
    <Row>{w.personal.classes.map(c => <Action key={c.id} active={selected === c.id} onPress={() => select(selected === c.id ? '' : c.id)}>{c.name}</Action>)}</Row>
    {!list.length && <Text style={s.meta}>No tasks here.</Text>}
    {list.map(e => <Card key={e.id}>
      <Pressable accessibilityRole="button" onPress={() => edit({ base: e, task: e.data, id: e.id })}>
        <Text style={s.bold}>{e.data.title}</Text>
        <Text style={s.small}>{[w.personal.classes.find(c => c.id === e.data.classId)?.name, e.data.dueDate, e.data.dueTime, e.data.priority].filter(Boolean).join(' · ') || 'No due date'}</Text>
      </Pressable>
      <Row><Action disabled={busy} onPress={() => run(() => api.save(e, { ...e.data, completed: !e.data.completed }))}>{e.data.completed ? 'Reopen' : 'Complete'}</Action>
        <Action onPress={() => edit({ base: e, task: e.data, id: e.id })}>Edit</Action></Row>
    </Card>)}
  </>;
}

function Lock({ w, run, api, busy }: Props) {
  const locked = w.personal.scheduleLocked ?? true;
  return <Action disabled={busy} onPress={() => run(() => api.save(w.base, { ...w.personal, scheduleLocked: !locked }, 'personal'))}>{locked ? 'Unlock schedule to edit' : 'Lock schedule'}</Action>;
}

function Classes(p: Props) {
  const { w, api, run, busy, open } = p;
  const [draft, edit] = useState<{ original: Workspace; cls: StudentClass; periods: string[] }>();
  const [remove, confirm] = useState(false);
  if (draft) {
    const { original, cls, periods } = draft;
    const personal = original.personal;
    const existing = personal.classes.some(c => c.id === cls.id);
    const close = () => { edit(undefined); confirm(false); };
    const save = (deleting: boolean) => run(async () => {
      const assignments = Object.fromEntries(Object.entries(personal.assignments).filter(([, id]) => id !== cls.id));
      const classes = personal.classes.filter(c => c.id !== cls.id);
      if (!deleting) {
        for (const id of periods) assignments[id] = cls.id;
        classes.push(cls);
      }
      await api.save(original.base, { ...personal, assignments, classes, freePeriods: personal.freePeriods?.filter(id => !assignments[id]) }, 'personal');
      close();
    });
    return <>
      {(['name', 'teacher', 'room', 'color'] as const).map(key => <Field key={key} label={key === 'color' ? 'Color (#RRGGBB)' : key[0].toUpperCase() + key.slice(1)}
        value={cls[key] ?? ''} change={v => edit({ ...draft, cls: { ...cls, [key]: v || (key === 'name' ? '' : undefined) } })} />)}
      <Text style={s.bold}>Assigned periods</Text>
      <Row>{original.periods.map(period => {
        const previous = personal.classes.find(c => c.id === personal.assignments[period.id] && c.id !== cls.id);
        return <Action key={period.id} active={periods.includes(period.id)} onPress={() => edit({ ...draft, periods: periods.includes(period.id) ? periods.filter(id => id !== period.id) : [...periods, period.id] })}>
          {period.label}{previous ? ' · replaces ' + previous.name : ''}
        </Action>;
      })}</Row>
      <Row><Action active disabled={busy || !cls.name.trim()} onPress={() => save(false)}>Save class</Action>
        <Action onPress={close}>Cancel</Action>
        {existing && <Action disabled={busy} danger onPress={() => remove ? save(true) : confirm(true)}>{remove ? 'Confirm delete' : 'Delete'}</Action>}</Row>
    </>;
  }
  const locked = w.personal.scheduleLocked ?? true;
  return <>
    <Row><Action onPress={() => open('Grades')}>Grades</Action><Action onPress={() => open('School')}>School</Action></Row>
    <Lock {...p} />
    {!locked && <Action active onPress={() => edit({ original: w, cls: { name: '', id: randomUUID() }, periods: [] })}>Add class</Action>}
    {w.personal.classes.map(cls => {
      const assigned = w.periods.filter(period => w.personal.assignments[period.id] === cls.id);
      return <Card key={cls.id}>
        <Text style={[s.value, cls.color ? { color: cls.color } : {}]}>{cls.name}</Text>
        <Text style={s.meta}>{[cls.teacher, cls.room, ...assigned.map(a => a.label)].filter(Boolean).join(' · ') || 'Unassigned'}</Text>
        {!locked && <Action onPress={() => edit({ original: w, cls, periods: assigned.map(a => a.id) })}>Edit class</Action>}
      </Card>;
    })}
    {!locked && w.periods.filter(t => !w.personal.assignments[t.id] && t.kind === 'class').map(t => {
      const free = w.personal.freePeriods ?? [];
      const marked = free.includes(t.id);
      return <Action key={t.id} active={marked} onPress={() => run(() => api.save(w.base, { ...w.personal, freePeriods: marked ? free.filter(id => id !== t.id) : [...free, t.id] }, 'personal'))}>{t.label} · {marked ? 'Marked free' : 'Mark free'}</Action>;
    })}
  </>;
}

function Schedule(p: Props) {
  const { w, api, run, selectDay, busy, open } = p;
  const day = w.selected ?? w.today;
  const [date, setDate] = useState('');
  const dayDraft = () => ({
    original: w,
    date: day.date,
    slots: day.periods.map(t => ({ id: t.slotId, periodId: t.periodId, start: t.start, end: t.end })),
  });
  const [draft, edit] = useState<{ date: string; slots: ScheduleSlot[]; original: Workspace } | undefined>(() =>
    p.adjustDate === day.date && w.personal.scheduleLocked === false && !day.issues.length ? dayDraft() : undefined);
  const move = (n: number) => selectDay(new Date(Date.parse(day.date + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10));
  const change = (original: Workspace, override?: PersonalSchedule['dateOverrides'][number]) => run(async () => {
    const dateOverrides = original.personal.dateOverrides.filter(d => d.date !== (override?.date ?? day.date));
    if (override) dateOverrides.push(override);
    await api.save(original.base, { ...original.personal, dateOverrides }, 'personal');
    edit(undefined);
  });
  if (draft) {
    const update = (slot: ScheduleSlot, patch: Partial<ScheduleSlot>) => edit({ ...draft, slots: draft.slots.map(s => s.id === slot.id ? { ...s, ...patch } : s) });
    return <>
      <Text style={s.bold}>{(draft.original.selected ?? draft.original.today).dateLabel} · only this date</Text>
      {draft.slots.map(slot => <Card key={slot.id}>
        <Row>{w.periods.map(t => <Action key={t.id} active={slot.periodId === t.id} onPress={() => update(slot, { periodId: t.id })}>{t.label}</Action>)}</Row>
        <Field label="Start (HH:mm)" value={slot.start} change={start => update(slot, { start })} />
        <Field label="End (HH:mm)" value={slot.end} change={end => update(slot, { end })} />
        <Action danger onPress={() => edit({ ...draft, slots: draft.slots.filter(s => s.id !== slot.id) })}>Remove period</Action>
      </Card>)}
      <Action disabled={!w.periods.length} onPress={() => edit({ ...draft, slots: [...draft.slots, { id: randomUUID(), periodId: w.periods[0].id, start: '', end: '' }] })}>Add period</Action>
      <Row><Action active disabled={busy} onPress={() => change(draft.original, { date: draft.date, slots: [...draft.slots].sort((a,b) => a.start.localeCompare(b.start)) })}>Save day</Action>
        <Action onPress={() => edit(undefined)}>Cancel</Action></Row>
    </>;
  }
  return <>
    <Row><Action onPress={() => move(-1)}>Previous</Action><Action onPress={() => selectDay('')}>Today</Action><Action onPress={() => move(1)}>Next</Action></Row>
    <Text style={s.value}>{day.dateLabel}</Text>
    <Text style={s.meta}>{day.closed ? 'No school' : day.cycleDayLabel}</Text>
    {!!day.periods.length && <Card><Timeline day={day} now={Date.now()} select={p.selectPeriod} /></Card>}
    {!!day.issues.length && <Text style={s.meta}>Some periods have invalid or overlapping times.</Text>}
    <Field label="Go to date (YYYY-MM-DD)" value={date} change={setDate} />
    <Action disabled={!date} onPress={() => selectDay(date)}>Go to date</Action>
    <Lock {...p} />
    {w.personal.scheduleLocked === false && <>
      <Action disabled={!!day.issues.length} onPress={() => edit(dayDraft())}>Edit this day</Action>
      {!day.closed && <Action onPress={() => change(w, { date: day.date, closed: true })}>Mark as no school</Action>}
      {w.personal.dateOverrides.some(d => d.date === day.date) && <Action onPress={() => change(w)}>Restore regular day</Action>}
    </>}
    <Action onPress={() => open('Classes')}>Classes and assignments</Action>
    <Action onPress={() => open('School')}>School schedule</Action>
  </>;
}
