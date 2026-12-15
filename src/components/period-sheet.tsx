'use client';

import { useRef, useState } from 'react';
import { errorMessage } from '@/client/api';
import { cycleDaysWithPeriod, effectiveSchedule, type ResolvedPeriod } from '@/domain/schedule';
import { formatDate, formatRange } from '@/lib/format';
import { openBellTimes, taskItems, type AppState } from './app-state';
import { Button, Field, Hint, Modal, Select } from './primitives';
import { useBeta } from './betas';
import { AI_BETA } from '@/domain/ai';
import { taskClassPeriods } from '@/domain/task-work';

/** The picker's value for a period marked free; class IDs never start with an underscore. */
const FREE = '_free';

/**
 * Opened from a Timeline row on Today or Schedule: pick which class sits in this period, mark it a free period, or
 * jump to a one-day adjustment. Assignments are keyed by period, so the choice applies on every rotation day
 * that has the period; the hint says which days those are.
 */
export function PeriodSheet({ state, period, date, onClose, onAdjustDay }: { state: AppState; period: ResolvedPeriod | null; date: string; onClose: () => void; onAdjustDay: () => void }) {
  return period ? <PeriodSheetBody key={`${period.slotId}:${date}`} state={state} period={period} date={date} onClose={onClose} onAdjustDay={onAdjustDay} /> : null;
}

function PeriodSheetBody({ state, period, date, onClose, onAdjustDay }: { state: AppState; period: ResolvedPeriod; date: string; onClose: () => void; onAdjustDay: () => void }) {
  const workBeta = useBeta(AI_BETA);
  const tasks = workBeta ? taskItems(state.snapshot.entities).filter(({ task }) => !task.completed && task.dueDate === date && taskClassPeriods(task, state.schedule, state.personal).some(slot => slot.slotId === period.slotId)) : [];
  const { personal } = state;
  const [pending, setPending] = useState(false);
  // Controls stay enabled while saving (disabling the picker would drop its focus); this ref blocks
  // a second save and any close until the first save finishes. `busy` on the Modal covers Escape and X.
  const pendingRef = useRef(false);
  const whenIdle = (action: () => void) => () => { if (!pendingRef.current) action(); };
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const free = !personal.assignments[period.periodId] && !!personal.freePeriods?.includes(period.periodId);
  const assigned = personal.assignments[period.periodId] ?? (free ? FREE : '');
  const current = personal.classes.find((cls) => cls.id === assigned);
  // Rotation days as this student has them: their cycle-day adjustments move a period on or off a day.
  const days = cycleDaysWithPeriod(effectiveSchedule(state.schedule, personal), personal, period.periodId);
  const scope = days.length > 1 ? `Applies on every day with ${period.label}: ${days.join(', ')}.` : days.length === 1 ? `Applies on ${days[0]}.` : `Applies wherever ${period.label} meets.`;

  const assign = async (classId: string) => {
    if (classId === assigned || pendingRef.current) return;
    const assignments = { ...personal.assignments };
    if (classId && classId !== FREE) assignments[period.periodId] = classId;
    else delete assignments[period.periodId];
    const others = (personal.freePeriods ?? []).filter(id => id !== period.periodId);
    const freePeriods = classId === FREE ? [...others, period.periodId] : others;
    pendingRef.current = true; setPending(true); setError(''); setSaved(false);
    try { await state.savePersonal({ ...personal, assignments, freePeriods }); setSaved(true); } catch (err) { setError(errorMessage(err)); } finally { pendingRef.current = false; setPending(false); }
  };

  return <Modal open onClose={onClose} busy={pending} title={current?.name ?? (free ? `${period.label} · Free` : period.label)}
    description={`${period.label} · ${formatRange(period.start, period.end)} · ${formatDate(date, { weekday: 'long' })}`}
    footer={<Button variant="primary" onClick={whenIdle(onClose)}>Done</Button>}>
    {/* The error is a failed save, not a bad choice: the picker still shows the valid saved class. */}
    <Field label={`Class in ${period.label}`} htmlFor="period-class" hint={scope} error={error} invalid={false}>
      <Select id="period-class" value={assigned} onChange={(event) => void assign(event.target.value)}>
        <option value="">Not set</option>
        <option value={FREE}>Free period</option>
        {personal.classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
      </Select>
    </Field>
    {!state.context.limitedOwner && personal.classes.length === 0 && <div className="flex flex-wrap items-center gap-2"><Hint>You have not added any classes yet.</Hint><Button size="sm" onClick={() => { onClose(); state.navigate('classes'); }}>Add a class</Button></div>}
    {saved && <Hint role="status">{assigned === FREE ? 'Marked as a free period.' : 'Class updated.'}</Hint>}
    {tasks.length > 0 && <section className="grid gap-2" aria-label="In-class tasks">
      <h3 className="text-sm font-bold">In-class tasks</h3>
      {tasks.map(({ id, task }) => <Button key={id} variant="link" className="h-auto justify-start whitespace-normal px-0 text-left" onClick={() => { onClose(); state.navigate('tasks', { edit: id }); }}>{task.title}</Button>)}
    </section>}
    <div className="grid gap-1.5">
      <div><Button icon="calendar" onClick={whenIdle(onAdjustDay)}>Adjust this day</Button></div>
      <Hint>Close, reopen or move periods on {formatDate(date, { weekday: 'long' })} only.</Hint>
    </div>
    {!state.context.limitedOwner && <div><Button variant="link" className="h-auto px-0" onClick={whenIdle(() => { onClose(); openBellTimes(state); })}>{personal.customSchedule ? 'Bell time wrong? Edit my private schedule' : 'Bell time wrong? Change bell times'}</Button></div>}
  </Modal>;
}
