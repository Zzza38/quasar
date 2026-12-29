'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import { Button, Hint } from '@/components/primitives';
import { CenteredNotice } from '@/components/shell';

type Props = {
  provider: 'apple' | 'google'; challenge: string; state: string; returned: boolean;
  account: { id: string; email: string; member: boolean } | null;
};

export function Connect({ provider, challenge, state, account, returned }: Props) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const name = provider === 'apple' ? 'Apple' : 'Google';
  const callback = 'com.getquasarapp.preview://sign-in?state=' + state;
  const start = useCallback(async () => {
    setError('');
    try {
      const params = new URLSearchParams({ provider, challenge, state, done: '1' });
      await signIn(provider, { callbackUrl: '/mobile/connect?' + params });
    } catch { setError('Could not open sign-in. Try again.'); }
  }, [provider, challenge, state]);
  useEffect(() => {
    if (returned || started.current) return;
    started.current = true;
    void start();
  }, [returned, start]);

  // Only an explicit confirmation can issue a code. The browser never receives
  // a device session and the return URL cannot be supplied by a caller.
  async function confirm() {
    if (!account?.member || busy) return;
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/mobile', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'issue', accountId: account.id, challenge }) });
      const data = await res.json();
      if (!res.ok || !data.code) throw new Error();
      location.replace(callback + '&code=' + encodeURIComponent(data.code));
    } catch { setError('Could not connect this device. Close this window and try signing in again.'); }
    finally { setBusy(false); }
  }

  return <CenteredNotice title={account ? 'Connect Quasar on this device?' : 'Sign in with ' + name}
    action={<div className="grid gap-3">
      {account?.member && <Button busy={busy} variant="primary" onClick={confirm}>Continue to the app</Button>}
      {account && !account.member && <Button variant="primary" onClick={() => location.assign('/')}>Open Quasar on the web</Button>}
      {(account || returned || error) && <Button disabled={busy} onClick={start}>{account ? 'Choose another account' : 'Try again'}</Button>}
      <Button disabled={busy} onClick={() => location.replace(callback + '&cancel=1')}>Cancel</Button>
      {error && <Hint tone="danger" role="alert">{error}</Hint>}
    </div>}>
    {account ? account.member
      ? <>Give this device access to view and edit your Quasar workspace for <strong>{account.email}</strong>. Only continue if you started sign-in in the app.</>
      : <>Join the mobile beta under Account → Betas for <strong>{account.email}</strong>, then return to the app and sign in again.</>
      : returned ? 'Your session expired. Please sign in again.' : 'Opening ' + name + '…'}
  </CenteredNotice>;
}
