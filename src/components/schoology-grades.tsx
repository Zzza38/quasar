'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, type RouterOutput } from '@/client/api';
import { SCHOOLOGY_BETA, SCHOOLOGY_RETURN_PARAM } from '@/domain/schoology';
import type { AppState } from './app-state';
import { useBeta } from './betas';
import { Icon } from './icon';
import { Button, Callout, Hint, Panel, Select } from './primitives';

/**
 * "Connect Schoology" in Classes, behind the `schoology-grades` beta (src/server/schoology.ts). The button sends the
 * member to Schoology to approve Quasar; Schoology sends them back to /classes?schoology=return&oauth_token=…, where
 * the server finishes the handshake. Grades are read live each time the panel loads.
 */

type Status = RouterOutput['schoology']['status'];
type Grades = RouterOutput['schoology']['grades'];
type Sections = RouterOutput['schoology']['sections'];

/** How often an open app asks the server to tag new Schoology imports (the server rebuilds its index far less often). */
const TAG_EVERY_MS = 10 * 60_000;

/**
 * Puts classes on imported Schoology tasks while the app is open (SchoologyService.tagClasses), then syncs so the
 * tags show. Mounted once in the app for members of the beta; it renders nothing.
 */
export function SchoologyClassTagger({ accountId, online, synchronize }: { accountId: string; online: boolean; synchronize: () => Promise<unknown> }) {
  const beta = useBeta(SCHOOLOGY_BETA);
  // The session hands a new synchronize on each render; keep the latest without restarting the timer.
  const synchronizeRef = useRef(synchronize);
  useEffect(() => { synchronizeRef.current = synchronize; });
  useEffect(() => {
    if (!beta || !online) return;
    let cancelled = false;
    const run = () => api.schoology.tagClasses.mutate({ accountId })
      .then(({ tagged }) => { if (tagged > 0 && !cancelled) return synchronizeRef.current(); }, () => undefined);
    void run();
    const timer = window.setInterval(() => void run(), TAG_EVERY_MS);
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
  const [pending, setPending] = useState<'connect' | 'finish' | 'grades' | 'disconnect' | null>(null);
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

  useEffect(() => {
    if (!beta || returned) return;
    void api.schoology.status.query().then((next) => { setStatus(next); if (next.beta && next.connected) void loadGrades(); }, () => setStatus(null));
  }, [beta, returned, loadGrades]);

  // Back from Schoology: finish once, and clean the address so a reload doesn't try again.
  useEffect(() => {
    if (!beta || !returned || handled.current) return;
    handled.current = true;
    state.navigate('classes', undefined, { replace: true });
    setPending('finish'); setError('');
    api.schoology.finish.mutate({ accountId, oauthToken: returnedToken })
      .then((next) => setGrades(next), (err) => setError(errorMessage(err)))
      .then(() => api.schoology.status.query().then(setStatus, () => undefined))
      // Tag the student's existing imports right away instead of waiting for the next pass.
      .then(() => api.schoology.tagClasses.mutate({ accountId }).then(({ tagged }) => tagged > 0 && state.refresh(), () => undefined))
      .then(() => loadSections())
      .finally(() => setPending(null));
  }, [beta, returned, returnedToken, accountId, state, loadSections]);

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
          <Button size="sm" icon="refresh" busy={pending === 'grades'} disabled={!state.online || pending !== null} onClick={() => void loadGrades()}>Refresh</Button>
          <Button size="sm" variant="ghost" busy={pending === 'disconnect'} disabled={!state.online || pending !== null} onClick={() => void disconnect()}>Disconnect</Button>
        </> : <Button size="sm" variant="primary" busy={pending === 'connect' || pending === 'finish'} disabled={!state.online || pending !== null || (status?.beta === true && !status.available)} onClick={() => void connect()}>Connect Schoology</Button>}
      </div>
    </div>
    {status?.beta && !status.available && <Hint>Connecting Schoology isn’t set up on this server yet.</Hint>}
    {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
    {grades && (grades.classes.length === 0
      ? <Hint>Schoology didn’t list any graded classes yet.</Hint>
      : <ul className="grid gap-1.5 text-sm" aria-label="Grades from Schoology">
        {grades.classes.map((entry, index) => <li key={`${entry.title}-${index}`} className="flex items-baseline justify-between gap-3 rounded-lg bg-card px-3 py-2">
          <span className="min-w-0 truncate">{entry.title}</span>
          <span className="shrink-0 text-right"><strong className="tabular-nums">{entry.grade ?? 'No grade yet'}</strong>
            <span className="ml-2 text-xs text-muted-foreground">{entry.graded} graded</span></span>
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
