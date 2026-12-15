'use client';

import { useEffect, useRef, useState } from 'react';
import { NowCard } from '@/components/views/today';
import type { toolbarSnapshot } from '@/server/toolbar';
import { todayIn } from '@/lib/format';

type Block = NonNullable<Extract<ReturnType<typeof toolbarSnapshot>, { status: 'ready' }>['block']>;

function notify(type: string, height?: number) {
  window.parent.postMessage({ type, height }, location.origin);
}

export function ToolbarBlock() {
  const container = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ block: Block; offset: number; now: number } | null>(null);
  useEffect(() => {
    if (window.parent === window) return;
    const receive = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'quasar:block-data') return;
      const block = event.data.block as Block | null;
      const now = Date.parse(block?.serverTime ?? '');
      setState(block && Number.isFinite(now) ? { block, offset: now - Date.now(), now } : null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') notify('quasar:block-close');
    };
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height > 0) notify('quasar:block-height', Math.ceil(entry.contentRect.height));
    });
    observer.observe(container.current!);
    window.addEventListener('message', receive);
    window.addEventListener('keydown', escape);
    const timer = window.setInterval(() => setState(old => old && { ...old, now: Date.now() + old.offset }), 1000);
    notify('quasar:block-ready');
    return () => {
      clearInterval(timer);
      observer.disconnect();
      window.removeEventListener('message', receive);
      window.removeEventListener('keydown', escape);
    };
  }, []);
  const now = new Date(state?.now ?? 0);
  const [first, following] = state?.block.periods.filter(period => Date.parse(period.endAt) > now.getTime()) ?? [];
  const open = () => notify('quasar:block-open');
  return <div id="toolbar-block" ref={container}>
    {state && <NowCard cardStyle="block" now={now} clockOffset={state.offset}
      today={todayIn(state.block.timeZone, now)} previous={null}
      next={first ? { ...first, status: Date.parse(first.startAt) <= now.getTime() ? 'current' : 'upcoming' } : null}
      following={following ?? null} hasSetup={state.block.hasSetup} privateSchedule={state.block.privateSchedule}
      noSchedule={state.block.noSchedule} onSetup={open} onFixSchedule={open} />}
  </div>;
}
