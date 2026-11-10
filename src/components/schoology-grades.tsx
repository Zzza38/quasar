'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, type RouterOutput } from '@/client/api';
import { SCHOOLOGY_BETA, SCHOOLOGY_RETURN_PARAM } from '@/domain/schoology';
import type { AppState } from './app-state';
import { useBeta } from './betas';
import { Icon } from './icon';
import { Button, Callout, Chip, Hint, Panel, Select, Toggle } from './primitives';
import { GradeWhatIf } from './grade-what-if';

/**
 * "Connect Schoology" in Classes, behind the `schoology-grades` beta (src/server/schoology.ts). The button sends the
 * member to Schoology to approve Quasar; Schoology sends them back to /classes?schoology=return&oauth_token=…, where
 * the server finishes the handshake. Grades are read live each time the panel loads.
 */

type Status = RouterOutput['schoology']['status'];
type Grades = RouterOutput['schoology']['grades'];
type Sections = RouterOutput['schoology']['sections'];

/** How often an open app asks the server to sync Schoology; the server reads Schoology at most every 15 minutes. */
const SYNC_EVERY_MS = 5 * 60_000;

/**
 * Keeps Schoology tasks up to date while the app is open (SchoologyService.sync: new assignments, turn-ins, classes),
 * then syncs the workspace when something changed. Mounted once in the app for members of the beta; renders nothing.
 */
export function SchoologySync({ accountId, online, synchronize }: { accountId: string; online: boolean; synchronize: () => Promise<unknown> }) {
  const beta = useBeta(SCHOOLOGY_BETA);
  // The session hands a new synchronize on each render; keep the latest without restarting the timer.
  const synchronizeRef = useRef(synchronize);
  useEffect(() => { synchronizeRef.current = synchronize; });
  useEffect(() => {
    if (!beta || !online) return;
    let cancelled = false;
    const run = () => api.schoology.sync.mutate({ accountId })
      .then(({ changed }) => { if (changed > 0 && !cancelled) return synchronizeRef.current(); }, () => undefined);
    void run();
    const timer = window.setInterval(() => void run(), SYNC_EVERY_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [beta, online, accountId]);
  return null;
}

export function SchoologyGradesPanel({ state }: { state: AppState }) {
  const beta = useBeta(SCHOOLOGY_BETA);
  const accountId = state.context.user.id;
  const [status, setStatus] = useState<Status | null>(null);
  const [grades, setGrades] = useState<Grades | null>(null);
  const [sections, setSections] = useState<Sections | null>(null);
  const [whatIf, setWhatIf] = useState<string | null>(null);
  const [pending, setPending] = useState<'connect' | 'finish' | 'grades' | 'disconnect' | 'settings' | null>(null);
  const [error, setError] = useState('');
  // Schoology may or may not add oauth_token to the return address; the server knows which handshake this account started.
  const returned = state.params.get(SCHOOLOGY_RETURN_PARAM) === 'return';
  const returnedToken = state.params.get('oauth_token') ?? undefined;
  const handled = useRef(false);

  const loadSections = useCallback(() => api.schoology.sections.query().then(setSections, () => undefined), []);
  const loadGrades = useCallback(async () => {
    setPending('grades'); setError('');
    try { setGrades(await api.schoology.grades.mutate({ accountId })); }
    catch (err) { setError(errorMessage(err)); setStatus(await api.schoology.status.query().catch(() => null)); }
    void loadSections();
    setPending(null);
  }, [accountId, loadSections]);
  // The Refresh button also reads assignments and turn-ins now (the server allows it a minute apart).
  const refreshAll = async () => {
    await loadGrades();
    try { if ((await api.schoology.sync.mutate({ accountId, force: true })).changed > 0) await state.refresh(); } catch { /* the grades error, if any, is shown */ }
    void loadSections();
    setStatus(await api.schoology.status.query().catch(() => null));
  };

  const finish = useCallback(async (oauthToken?: string) => {
    setPending('finish'); setError('');
    try {
      setGrades(await api.schoology.finish.mutate({ accountId, oauthToken }));
      // Bring in assignments and classes right away instead of waiting for the next pass.
      await api.schoology.sync.mutate({ accountId, force: true })
        .then(({ changed }) => changed > 0 && state.refresh(), () => undefined);
      await loadSections();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setStatus(await api.schoology.status.query().catch(() => null));
      setPending(null);
    }
  }, [accountId, state, loadSections]);

  useEffect(() => {
    if (!beta || returned) return;
    void api.schoology.status.query().then((next) => { setStatus(next); if (next.beta && next.connected) void loadGrades(); }, () => setStatus(null));
  }, [beta, returned, loadGrades]);

  // Back from Schoology: finish once, and clean the address so a reload doesn't try again.
  useEffect(() => {
    if (!beta || !returned || handled.current) return;
    handled.current = true;
    state.navigate('classes', undefined, { replace: true });
    void finish(returnedToken);
  }, [beta, returned, returnedToken, state, finish]);

  if (!beta) return null;
  const connect = async () => {
    setPending('connect'); setError('');
    try { window.location.assign((await api.schoology.start.mutate({ accountId })).url); }
    catch (err) { setError(errorMessage(err)); setPending(null); }
  };
  const disconnect = async () => {
    setPending('disconnect'); setError('');
    try { setStatus(await api.schoology.disconnect.mutate({ accountId })); setGrades(null); setSections(null); }
    catch (err) { setError(errorMessage(err)); }
    setPending(null);
  };
  const connected = status?.beta ? status.connected : null;
  const setting = async (change: { importAssignments?: boolean; autoComplete?: boolean }) => {
    setPending('settings'); setError('');
    try {
      setStatus(await api.schoology.setSettings.mutate({ accountId, ...change }));
      if ((await api.schoology.sync.mutate({ accountId, force: true })).changed > 0) await state.refresh();
    } catch (err) { setError(errorMessage(err)); }
    setPending(null);
  };

  return <Panel className="grid gap-3" aria-label="Schoology grades">
    <div className="flex flex-wrap items-start gap-3">
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-soft-foreground"><Icon name="book" size={16} /></span>
      <div className="grid min-w-0 flex-1 basis-[220px] gap-1 text-sm">
        <strong>Schoology grades</strong>
        <Hint>{pending === 'finish' ? 'Connecting to Schoology…'
          : connected ? `Connected as ${connected.name}. Quasar reads your grades from Schoology and doesn’t save them.`
          : 'Connect your Schoology account to see your grades here. Schoology asks you to approve it first.'}</Hint>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {connected ? <>
          <Button size="sm" icon="refresh" busy={pending === 'grades'} disabled={!state.online || pending !== null} onClick={() => void refreshAll()}>Refresh</Button>
          <Button size="sm" variant="ghost" busy={pending === 'disconnect'} disabled={!state.online || pending !== null} onClick={() => void disconnect()}>Disconnect</Button>
        </> : <Button size="sm" variant="primary" busy={pending === 'connect' || pending === 'finish'} disabled={!state.online || pending !== null || (status?.beta === true && !status.available)} onClick={() => void connect()}>Connect Schoology</Button>}
      </div>
    </div>
    {status?.beta && !status.available && <Hint>Connecting Schoology isn’t set up on this server yet.</Hint>}
    {status?.beta && status.pendingConnection && <div className="grid gap-2 rounded-lg bg-card px-3 py-3">
      <Hint>If you approved Quasar but Schoology stayed blank, finish connecting here. Approval expires 15 minutes after you start.</Hint>
      <Button size="sm" busy={pending === 'finish'} disabled={!state.online || pending !== null} onClick={() => void finish()}>Finish connecting</Button>
    </div>}
    {connected && <div className="grid gap-3 rounded-lg bg-card px-3 py-3">
      <Toggle checked={connected.importAssignments} disabled={!state.online || pending !== null} onChange={(value) => void setting({ importAssignments: value })}
        label="Add Schoology assignments to Tasks" description="Assignments due from two weeks ago on, plus ones with no due date. Anything your calendar link already brings in isn’t added twice." />
      <Toggle checked={connected.autoComplete} disabled={!state.online || pending !== null} onChange={(value) => void setting({ autoComplete: value })}
        label="Check off tasks you turn in on Schoology" description="Once per assignment, so a task you reopen stays open." />
      {connected.syncedAt && <Hint>Checked Schoology {new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' }).format(new Date(connected.syncedAt))}</Hint>}
    </div>}
    {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
    {grades && (grades.classes.length === 0
      ? <Hint>Schoology didn’t list any graded classes yet.</Hint>
      : <ul className="grid gap-1.5 text-sm" aria-label="Grades from Schoology">
        {grades.classes.map((entry, index) => <li key={`${entry.sectionId}-${index}`} className="grid gap-2 rounded-lg bg-card px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="min-w-0 truncate">{entry.title}</span>
            <span className="flex shrink-0 items-baseline gap-2 text-right"><strong className="tabular-nums">{entry.grade ?? 'No grade yet'}</strong>
              <span className="text-xs text-muted-foreground">{entry.graded} graded</span>
              {/* Grade what-ifs are Quasar AI Plus; locked only while billing is on and the member isn't Plus. */}
              {status?.beta && status.plusLocked
                ? <Chip tone="neutral">Plus</Chip>
                : <Button size="sm" variant="ghost" aria-expanded={whatIf === entry.sectionId} onClick={() => setWhatIf(current => current === entry.sectionId ? null : entry.sectionId)}>What if…</Button>}
            </span>
          </div>
          {whatIf === entry.sectionId && !(status?.beta && status.plusLocked) && <GradeWhatIf accountId={accountId} sectionId={entry.sectionId} online={state.online} />}
        </li>)}
      </ul>)}
    {connected && sections && sections.sections.length > 0 && <SectionClasses state={state} sections={sections} onChange={setSections} />}
  </Panel>;
}

/**
 * "Tasks from Schoology go to": where each Schoology class's imported tasks land. Quasar matches by name and leaves
 * a task without a class when it can't tell; the student can pick the class, or turn tagging off, per section.
 */
function SectionClasses({ state, sections, onChange }: { state: AppState; sections: Sections; onChange: (next: Sections) => void }) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState('');
  const names = new Map(sections.classes.map(entry => [entry.id, entry.name]));
  const choose = async (sectionId: string, value: string) => {
    setSaving(sectionId); setError('');
    try {
      onChange(await api.schoology.setSectionClass.mutate({ accountId: state.context.user.id, sectionId, classId: value === 'auto' ? 'auto' : value === 'none' ? null : value }));
      await state.refresh();
    } catch (err) { setError(errorMessage(err)); }
    setSaving(null);
  };
  return <div className="grid gap-2">
    <strong className="text-sm">Tasks from Schoology go to</strong>
    <Hint>Quasar puts each imported assignment in the class it matches by name, and leaves it blank when it can’t tell. Fix a match here; tasks you changed yourself stay as they are.</Hint>
    <ul className="grid gap-1.5 text-sm" aria-label="Where Schoology tasks go">
      {sections.sections.map(section => <li key={section.sectionId} className="grid gap-1.5 rounded-lg bg-card px-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)] sm:items-center">
        <span className="min-w-0 truncate">{section.title}</span>
        <Select small aria-label={`Class for ${section.title}`} disabled={!state.online || saving !== null}
          value={section.chosen ? section.classId ?? 'none' : 'auto'} onChange={(event) => void choose(section.sectionId, event.target.value)}>
          <option value="auto">{section.auto ? `Match by name: ${names.get(section.auto) ?? 'a class'}` : 'Match by name: no match'}</option>
          {sections.classes.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          <option value="none">Don’t add a class</option>
        </Select>
      </li>)}
    </ul>
    {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
  </div>;
}
