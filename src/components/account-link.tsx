'use client';

import { useEffect, useState } from 'react';
import { signIn } from 'next-auth/react';
import { IN_WEBGFA, withBase } from '@/lib/base-path';
import { Button, Hint, Input, Eyebrow } from './primitives';
import { Button as LinkButton } from './ui/button';
import { CenteredNotice } from './shell';

type Status = { current: string; choices: { id: string; label: string }[]; verifyUrl: string; verified: boolean; paired: boolean };
async function request<T>(data: Record<string, string>): Promise<T> {
  const res = await fetch(withBase('/api/account-link'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || 'Try again.');
  return body;
}
const message = (err: unknown) => err instanceof Error ? err.message : 'Try again.';

export function VerifyGoogle({ email }: { email: string | null }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function issue() {
    setBusy(true);
    try {
      const proof = await request<{ code: string; email: string }>({ action: 'issue' });
      if (proof.email !== email) throw new Error('Google account changed. Reload this page.');
      setCode(proof.code);
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  return <CenteredNotice title="Connect Google to WebGFA" action={<div className="grid gap-3">
    {code ? <Input aria-label="One-time connection code" readOnly value={code} onFocus={e => e.target.select()} /> : <>
      {email && <Button variant="primary" busy={busy} onClick={() => void issue()}>Get one-time code</Button>}
      <Button onClick={() => void signIn('google', { callbackUrl: '/verify-google' }, { prompt: 'select_account', max_age: '0' })}>
        {email ? 'Choose another Google account' : 'Verify with Google'}
      </Button>
    </>}
    {error && <Hint tone="danger" role="alert">{error}</Hint>}
  </div>}>
    {email ? <>Only enter this code in your own WebGFA account. It grants access to the Quasar workspace for <strong>{email}</strong> and expires in 10 minutes. Never send it to anyone.</> : 'Sign in to the Google account you want to add.'}
  </CenteredNotice>;
}

export function EmailProof({ onVerified }: { onVerified: () => void }) {
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function check(action: 'send' | 'verify') {
    setPending(true); setError('');
    try {
      const response = await fetch('/api/verify-quasar-email', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, code }),
      });
      if (!response.ok) throw new Error(await response.text());
      const body = await response.json();
      if (body.sent) { setSent(true); setCode(''); }
      else if (body.verified) onVerified();
    } catch (err) { setError(message(err)); }
    finally { setPending(false); }
  }
  return <div className="grid gap-3">
    {sent && <>
      <Input aria-label="Verification code" placeholder="Six-digit email code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => setCode(event.target.value)} />
      <Button variant="primary" busy={pending} disabled={code.length !== 6} onClick={() => void check('verify')}>Verify email</Button>
    </>}
    <Button busy={pending} onClick={() => void check('send')}>{sent ? 'Send another code' : 'Send code'}</Button>
    {error && <Hint tone="danger" role="alert">{error}</Hint>}
  </div>;
}

export function AccountLinks({ accountId }: { accountId: string }) {
  const [status, setStatus] = useState<Status>();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    request<Status>({ action: 'status' }).then(value => {
      if (active && value.current === accountId) setStatus(value);
    }).catch(() => { if (active && IN_WEBGFA) setError('Could not load sign-in options.'); });
    return () => { active = false; };
  }, [accountId]);
  async function submit(data: Record<string, string>) {
    setBusy(true); setError('');
    try {
      await request({ ...data, current: accountId });
      window.location.reload();
    } catch (err) { setError(message(err)); setBusy(false); }
  }
  if (!status) return error ? <Hint tone="danger">{error}</Hint> : null;
  if (!IN_WEBGFA && !status.paired) return null;
  return <div className="grid min-w-0 gap-3">
    <Eyebrow>{status.paired ? 'Workspaces' : 'Google sign-in'}</Eyebrow>
    {status.paired ? <>
      {!status.choices.length && <Hint>Sign in again to open your connected workspaces.</Hint>}
      {status.choices.map(row => <Button key={row.id} disabled={busy || row.id === accountId}
        onClick={() => void submit({ action: 'switch', target: row.id })}>
        <span className="truncate">{row.id === accountId ? 'Current · ' : 'Switch to '}{row.label}</span>
      </Button>)}
    </> : !open ? <Button onClick={() => setOpen(true)}>Connect another Google account</Button>
      : !status.verified ? <>
        <Hint>Confirm your WebGFA email first.</Hint>
        <EmailProof onVerified={() => setStatus({ ...status, verified: true })} />
      </> : <>
        <Hint>Verify the other Google account in Quasar, then enter its email and one-time code here. Both logins will have access to both workspaces.</Hint>
        <LinkButton asChild variant="secondary"><a href={status.verifyUrl} target="_blank" rel="noopener noreferrer">Verify with Google</a></LinkButton>
        <Input type="email" aria-label="Google email" placeholder="Google email" value={email} onChange={event => setEmail(event.target.value)} />
        <Input aria-label="One-time connection code" autoComplete="off" placeholder="One-time connection code" value={code} onChange={event => setCode(event.target.value)} />
        <Button variant="primary" disabled={!email.trim() || !code.trim()} busy={busy} onClick={() => void submit({ action: 'connect', code, email })}>Connect accounts</Button>
      </>}
    {error && <Hint role="alert" tone="danger">{error}</Hint>}
  </div>;
}
