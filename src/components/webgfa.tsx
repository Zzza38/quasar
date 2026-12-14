'use client';

/**
 * The WebGFA tool build's own screens (docs/WEBGFA.md). WebGFA signs people in, so instead of the Google landing page
 * the tool shows one of three short screens.
 */

import { useEffect, useRef, useState } from 'react';
import { EmailProof } from './account-link';
import { errorMessage } from '@/client/api';
import { withBase } from '@/lib/base-path';
import { signInErrorMessage } from '@/lib/sign-in';
import { Icon } from './icon';
import { Button, Callout, Hint } from './primitives';
import { CenteredNotice } from './shell';
import { Button as ShadButton } from './ui/button';
import type { WebgfaScreen } from './use-workspace';

/** WebGFA's login page. A top-level WebGFA address, so it has no base path. */
const WEBGFA_LOGIN = '/login';

type GateState = { screen: WebgfaScreen; username: string | null } | { screen: 'loading' } | { screen: 'error'; message: string };

async function readState(): Promise<GateState> {
  const response = await fetch(withBase('/api/webgfa'), { cache: 'no-store', headers: { accept: 'application/json' } });
  const body = await response.json().catch(() => null) as { status?: string; username?: string } | null;
  const status = body?.status;
  if (status === 'new' || status === 'suspended') return { screen: status, username: typeof body?.username === 'string' ? body.username : null };
  if (status === 'guest' || response.status === 403) return { screen: 'guest', username: null };
  // 'linked': the session check that sent us here raced a sign-in; the parent reloads the workspace.
  if (status === 'linked') return { screen: 'loading' };
  throw new Error('Quasar couldn’t check your WebGFA account. Try again.');
}

/**
 * Shown in place of the landing page when nobody is signed in to the tool. `initial` is the server's answer for this
 * page load; without it (the session ended while the app was open) the screen asks the server itself.
 * `onSignedIn` reloads the workspace once an account exists, which continues into Quasar's normal onboarding.
 */
export function WebgfaGate({ initial, message, onSignedIn }: { initial?: { screen: WebgfaScreen; username: string | null }; message?: string; onSignedIn: () => Promise<unknown> }) {
  const [state, setState] = useState<GateState>(() => initial ?? { screen: 'loading' });
  const [verify, setVerify] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (initial) return;
    let alive = true;
    readState().then((next) => {
      if (!alive) return;
      if (next.screen === 'loading') void onSignedIn(); else setState(next);
    }, (err: unknown) => { if (alive) setState({ screen: 'error', message: errorMessage(err) }); });
    return () => { alive = false; };
  }, [initial, onSignedIn]);

  async function create() {
    setPending(true); setError('');
    try {
      const response = await fetch(withBase('/api/webgfa'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create' }) });
      const body = await response.json().catch(() => null) as { status?: string; username?: string } | null;
      if (body?.status === 'verify') { setVerify(true); return; }
      if (body && 'error' in body && typeof body.error === 'string') { setError(body.error); return; }
      if (body?.status === 'linked') { await onSignedIn(); return; }
      if (body?.status === 'suspended') { setState({ screen: 'suspended', username: body.username ?? null }); return; }
      if (body?.status === 'guest') { setState({ screen: 'guest', username: null }); return; }
      setError('Quasar couldn’t create your account. Try again.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  // A catalog prefetch or hidden prerender must never sign someone up.
  const started = useRef(false);
  useEffect(() => {
    if (state.screen !== 'new') return;
    const start = () => {
      if (started.current || document.visibilityState !== 'visible') return;
      started.current = true;
      void create();
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => document.removeEventListener('visibilitychange', start);
  }, [state.screen]);

  if (state.screen === 'loading') return <div className="min-h-dvh" aria-busy="true" />;
  const note = message ? <Callout tone="neutral" icon="info" className="text-left">{message}</Callout> : null;

  if (state.screen === 'error') {
    return <CenteredNotice title="Quasar couldn’t load" action={<Button variant="primary" onClick={() => window.location.reload()}>Try again</Button>}>{state.message}</CenteredNotice>;
  }
  if (state.screen === 'suspended') {
    return <CenteredNotice title="This account is suspended">{signInErrorMessage('Suspended')}</CenteredNotice>;
  }
  if (state.screen === 'guest') {
    return <CenteredNotice title="Log in to WebGFA to use Quasar"
      action={<div className="grid w-full justify-items-center gap-3">
        <ShadButton asChild size="lg" className="font-semibold shadow-[0_1px_2px_rgb(0_0_0/0.12),inset_0_1px_0_rgb(255_255_255/0.18)]"><a href={WEBGFA_LOGIN}><Icon name="lock" />Log in to WebGFA</a></ShadButton>
        {note}
      </div>}>
      Quasar keeps your schedule and homework on your WebGFA account. Log in, then open Quasar from Tools again.
    </CenteredNotice>;
  }
  if (verify) return <CenteredNotice title="Verify your email"
    action={<EmailProof onVerified={() => { setVerify(false); void create(); }} />}>
    Confirm your WebGFA email to open your existing Quasar workspace.
  </CenteredNotice>;
  return <CenteredNotice title={error ? 'Quasar couldn’t open' : 'Setting up Quasar'}
    action={error ? <Button variant="primary" busy={pending} onClick={() => void create()}>Try again</Button> : undefined}>
    {error || 'Creating your account with your WebGFA email…'}
  </CenteredNotice>;
}

/** Replaces Sign out inside WebGFA, where the WebGFA session is the only session. */
export function WebgfaSignOutHint({ className }: { className?: string }) {
  return <Hint className={className}>You’re signed in through your WebGFA account. Logging out of WebGFA signs you out here.</Hint>;
}
