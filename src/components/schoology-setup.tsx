'use client';

import { useState, type ReactNode } from 'react';
import type { AppState } from './app-state';
import { Button, Callout, Chip, Hint, Panel } from './primitives';
import { SchoologyConnect, useSchoologyConnection } from './schoology-grades';

export function SchoologySetup({ state, children }: { state: AppState; children?: ReactNode }) {
  const [showCalendar, setShowCalendar] = useState(false);
  const connection = useSchoologyConnection(state, () => {});
  const connected = connection.status ? !!connection.connected : state.context.schoologyConnected;
  if (!connected && !connection.connecting && connection.status?.available === false) return children;
  return <>
    <Panel className="grid justify-items-center gap-3 text-center">
      {connected ? <Chip tone="success" icon="checkCircle">Schoology connected</Chip> : <>
        <strong>Use your Schoology account</strong>
        <Hint>Sign in to Schoology and approve Quasar to sync assignments and grades. You don’t need a calendar link.</Hint>
        <SchoologyConnect state={state} connection={connection} />
        {connection.error && <Callout tone="danger" role="alert">{connection.error}</Callout>}
      </>}
      {children && <Button variant="ghost" aria-expanded={showCalendar} onClick={() => setShowCalendar(!showCalendar)}>
        {showCalendar ? 'Hide iCal instructions' : connected ? 'Add an iCal calendar' : 'Use an iCal link instead'}
      </Button>}
    </Panel>
    {showCalendar && children}
  </>;
}
