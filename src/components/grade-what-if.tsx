'use client';

import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage } from '@/client/api';
import { LETTER_CUTOFFS, affectsGrade, calibrate, classGrade, scoreNeeded, type ClassGrades, type NeedTarget, type Scenario } from '@/domain/grade-math';
import { Callout, Field, Hint, Input, Select } from './primitives';

/**
 * Grade what-ifs for one class (Quasar AI Plus, schoology-grades beta): made-up scores on ungraded work with the
 * class average updating live, and "What do I need?" for a target on one assignment or the final. The math is
 * src/domain/grade-math.ts and runs in the browser; the server only reads the gradebook.
 */

const pct = (value: number | null) => value === null ? '—' : `${Math.round(value * 100) / 100}%`;
const points = (value: number) => `${Math.round(value * 100) / 100}`;
const parseScore = (text: string) => { const value = Number(text); return text.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : null; };

export function GradeWhatIf({ accountId, sectionId, online }: { accountId: string; sectionId: string; online: boolean }) {
  const [detail, setDetail] = useState<ClassGrades | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    api.schoology.gradeDetail.mutate({ accountId, sectionId }).then(next => { if (!cancelled) setDetail(next); }, err => { if (!cancelled) setError(errorMessage(err)); });
    return () => { cancelled = true; };
  }, [accountId, sectionId]);
  if (error) return <Callout tone="danger" icon="alert" role="alert">{error}</Callout>;
  if (!detail) return <Hint role="status">{online ? 'Reading this class from Schoology…' : 'Go online to load this class.'}</Hint>;
  return <WhatIf detail={detail} />;
}

/** The what-if tools for a gradebook already loaded (GradeWhatIf loads it). */
export function WhatIf({ detail }: { detail: ClassGrades }) {
  const calibration = useMemo(() => calibrate(detail), [detail]);
  const open = useMemo(() => [
    ...detail.items.filter(item => item.earned === null && item.exception === null && !item.pending).map(item => ({ id: item.id, title: item.title, due: item.due, max: item.max })),
    ...detail.exams.filter(exam => exam.earned === null).map(exam => ({ id: exam.id, title: `${exam.title} (${exam.weight}% of the course)`, due: null, max: exam.max })),
  ].filter(entry => affectsGrade(detail, calibration, entry.id)), [detail, calibration]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const scenario: Scenario = useMemo(() => ({ scores: Object.fromEntries(Object.entries(typed).flatMap(([id, text]) => {
    const value = parseScore(text); return value === null ? [] : [[id, value]];
  })) }), [typed]);
  const now = classGrade(detail, calibration);
  const projected = classGrade(detail, calibration, scenario);
  const trying = Object.keys(scenario.scores ?? {}).length > 0;

  return <div className="grid gap-4 rounded-lg bg-card px-3 py-3 text-sm">
    <div className="grid gap-1">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><span>Now <strong className="tabular-nums">{pct(now)}</strong></span>
        {trying && <span>With your scores <strong className="tabular-nums">{pct(projected)}</strong></span>}</div>
      {calibration.approximate && <Hint>Schoology weighs this class in a way it doesn’t share, so what-ifs here are close estimates.</Hint>}
    </div>
    {open.length > 0 && <div className="grid gap-2">
      <strong>Try scores</strong>
      <ul className="grid gap-1.5" aria-label="Ungraded work">
        {open.map(entry => <li key={entry.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
          <span className="min-w-0"><span className="block truncate">{entry.title}</span>{entry.due && <span className="text-xs text-muted-foreground">Due {entry.due}</span>}</span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Input small type="number" inputMode="decimal" min={0} step="any" className="w-20" aria-label={`Score for ${entry.title}`} placeholder="—"
              value={typed[entry.id] ?? ''} onChange={(event) => setTyped(current => ({ ...current, [entry.id]: event.target.value }))} />/ {points(entry.max)}
          </span>
        </li>)}
      </ul>
    </div>}
    <NeedFinder detail={detail} calibration={calibration} scenario={scenario} open={open} />
  </div>;
}

function NeedFinder({ detail, calibration, scenario, open }: { detail: ClassGrades; calibration: ReturnType<typeof calibrate>; scenario: Scenario; open: { id: string; title: string; max: number }[] }) {
  const [goal, setGoal] = useState('90');
  const [custom, setCustom] = useState('');
  const [on, setOn] = useState(open.find(entry => !(entry.id in (scenario.scores ?? {})))?.id ?? (open[0]?.id ?? 'new'));
  const weighted = detail.categories.filter(category => category.weight > 0);
  const [category, setCategory] = useState((weighted[0] ?? detail.categories[0])?.id ?? '');
  const [newMax, setNewMax] = useState('100');
  const [finalWeight, setFinalWeight] = useState('20');
  const goalPercent = goal === 'custom' ? parseScore(custom) : Number(goal);
  const target: NeedTarget | null = on === 'new' ? (parseScore(newMax) ? { kind: 'extra', categoryId: category, max: parseScore(newMax)! } : null)
    : on === 'final' ? (parseScore(finalWeight) ? { kind: 'newExam', weight: parseScore(finalWeight)! } : null)
    : { kind: 'item', id: on };
  // Solving for an assignment ignores the score typed into that same assignment above.
  const others: Scenario = target?.kind === 'item' ? { scores: Object.fromEntries(Object.entries(scenario.scores ?? {}).filter(([id]) => id !== target.id)) } : scenario;
  const result = target && goalPercent !== null ? scoreNeeded(detail, calibration, others, target, goalPercent) : null;
  const unit = target?.kind === 'newExam' ? '%' : ' points';

  return <div className="grid gap-2">
    <strong>What do I need?</strong>
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label="To end with" htmlFor={`goal-${detail.sectionId}`}>
        <Select id={`goal-${detail.sectionId}`} small value={goal} onChange={(event) => setGoal(event.target.value)}>
          {LETTER_CUTOFFS.map(entry => <option key={entry.letter} value={String(entry.percent)}>{entry.letter} ({entry.percent}%)</option>)}
          <option value="custom">Another percent</option>
        </Select>
      </Field>
      {goal === 'custom' && <Field label="Percent" htmlFor={`custom-${detail.sectionId}`}>
        <Input id={`custom-${detail.sectionId}`} small type="number" inputMode="decimal" min={0} max={100} step="any" value={custom} onChange={(event) => setCustom(event.target.value)} />
      </Field>}
      <Field label="On" htmlFor={`on-${detail.sectionId}`}>
        <Select id={`on-${detail.sectionId}`} small value={on} onChange={(event) => setOn(event.target.value)}>
          {open.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
          <option value="new">A new assignment</option>
          {detail.exams.length === 0 && <option value="final">The final exam</option>}
        </Select>
      </Field>
      {on === 'new' && <>
        {detail.categories.length > 0 && <Field label="Category" htmlFor={`category-${detail.sectionId}`}>
          <Select id={`category-${detail.sectionId}`} small value={category} onChange={(event) => setCategory(event.target.value)}>
            {detail.categories.map(entry => <option key={entry.id} value={entry.id}>{entry.title}{entry.weight > 0 ? ` (${entry.weight}%)` : ''}</option>)}
          </Select>
        </Field>}
        <Field label="Worth (points)" htmlFor={`max-${detail.sectionId}`}>
          <Input id={`max-${detail.sectionId}`} small type="number" inputMode="decimal" min={0} step="any" value={newMax} onChange={(event) => setNewMax(event.target.value)} />
        </Field>
      </>}
      {on === 'final' && <Field label="Final is worth (% of the course)" htmlFor={`weight-${detail.sectionId}`}>
        <Input id={`weight-${detail.sectionId}`} small type="number" inputMode="decimal" min={0} max={100} step="any" value={finalWeight} onChange={(event) => setFinalWeight(event.target.value)} />
      </Field>}
    </div>
    {goal !== 'custom' && <Hint>Letters use common cutoffs. If your school’s differ, pick Another percent.</Hint>}
    {result && <p role="status" className="text-sm">{
      result.status === 'reachable' ? <>You need at least <strong className="tabular-nums">{points(result.needed)}{unit}</strong>{target?.kind !== 'newExam' && <> out of {points(result.max)} ({pct(result.percent)})</>}.</>
      : result.status === 'locked' ? <>You’ve got it locked in: even a zero leaves you at {pct(result.worst)}.</>
      : result.status === 'out-of-reach' ? <>Out of reach on this one alone: a perfect score gets you to {pct(result.best)}.</>
      : <>This doesn’t change your grade{result.grade !== null ? ` (${pct(result.grade)})` : ''}. Its category may not count.</>
    }</p>}
  </div>;
}
