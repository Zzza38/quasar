'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage, type RouterOutput } from '@/client/api';
import { SCHOOLOGY_BETA, SCHOOLOGY_RETURN_PARAM } from '@/domain/schoology';
import type { AppState } from './app-state';
import { useBeta } from './betas';
import { Icon } from './icon';
import { Button, Callout, Hint, Panel } from './primitives';

/**
 * "Connect Schoology" in Classes, behind the `schoology-grades` beta (src/server/schoology.ts). The button sends the
 * member to Schoology to approve Quasar; Schoology sends them back to /classes?schoology=return&oauth_token=…, where
 * the server finishes the handshake. Grades are read live each time the panel loads.
 */

type Status = RouterOutput['schoology']['status'];
type Grades = RouterOutput['schoology']['grades'];

export function SchoologyGradesPanel({ state }: { state: AppState }) {
  const beta = useBeta(SCHOOLOGY_BETA);
  const accountId = state.context.user.id;
  const [status, setStatus] = useState<Status | null>(null);
  const [grades, setGrades] = useState<Grades | null>(null);
  const [pending, setPending] = useState<'connect' | 'finish' | 'grades' | 'disconnect' | null>(null);
  const [error, setError] = useState('');
  // Schoology may or may not add oauth_token to the return address; the server knows which handshake this account started.
  const returned = state.params.get(SCHOOLOGY_RETURN_PARAM) === 'return';
  const returnedToken = state.params.get('oauth_token') ?? undefined;
  const handled = useRef(false);

  const loadGrades = useCallback(async () => {
    setPending('grades'); setError('');
    try { setGrades(await api.schoology.grades.mutate({ accountId })); }
    catch (err) { setError(errorMessage(err)); setStatus(await api.schoology.status.query().catch(() => null)); }
    setPending(null);
  }, [accountId]);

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
      .finally(() => setPending(null));
  }, [beta, returned, returnedToken, accountId, state]);

  if (!beta) return null;
  const connect = async () => {
    setPending('connect'); setError('');
    try { window.location.assign((await api.schoology.start.mutate({ accountId })).url); }
    catch (err) { setError(errorMessage(err)); setPending(null); }
  };
  const disconnect = async () => {
    setPending('disconnect'); setError('');
    try { setStatus(await api.schoology.disconnect.mutate({ accountId })); setGrades(null); }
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
  </Panel>;
}
