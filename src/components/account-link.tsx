'use client';

import { useEffect, useState } from 'react';
import { signIn } from 'next-auth/react';
import { IN_WEBGFA, withBase } from '@/lib/base-path';
import { Button, Hint, Input, Eyebrow } from './primitives';
import { Button as LinkButton } from './ui/button';
import { CenteredNotice } from './shell';

type Preview = {
  token: string; from: string; into: string; classes: number; periods: number;
  school: string | null; tasks: number;
};
type Status = { logins: string[]; current: string; choices: { id: string; label: string }[]; verifyUrl: string; verified: boolean; paired: boolean };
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
    {email ? <>Only enter this code in your own WebGFA account. It allows permanent merging of all data, including private messages, for <strong>{email}</strong> and expires in 10 minutes. Never send it to anyone.</> : 'Sign in to the Google account you want to add.'}
  </CenteredNotice>;
}

export function EmailProof({ onVerified }: { onVerified: () => void }) {
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [recipient, setRecipient] = useState('');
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
      if (body.sent) { setRecipient(body.email || ''); setSent(true); setCode(''); }
      else if (body.verified) onVerified();
    } catch (err) { setError(message(err)); }
    finally { setPending(false); }
  }
  return <div className="grid gap-3">
    {!sent && <Hint>Tap <strong>Send code</strong>. WebGFA will email a 6-digit code to the address you use for WebGFA.</Hint>}
    {sent && <>
      <ol className="list-decimal space-y-2 pl-5 text-left text-sm [overflow-wrap:anywhere]" aria-live="polite">
        <li>Keep this tab open. In another tab, open {recipient ? <strong>{recipient}</strong> : 'the inbox for your WebGFA email'}.</li>
        <li>Find the newest email from <strong>WebGFA</strong> called <strong>“Verify your email for Quasar”</strong>.</li>
        <li>Come back here, enter the 6 digits from that email and tap <strong>Verify email</strong>. The code expires in 15 minutes.</li>
      </ol>
      <Hint>Can’t find it? In Gmail, tap <strong>More</strong> in the left menu, then <strong>Spam</strong>. Open the WebGFA email you requested and tap <strong>Report not spam</strong>. It will move to your inbox.</Hint>
      <Input aria-label="Verification code" placeholder="6-digit code from WebGFA" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
      <Button variant="primary" busy={pending} disabled={code.length !== 6} onClick={() => void check('verify')}>Verify email</Button>
    </>}
    <Button busy={pending} onClick={() => void check('send')}>{sent ? 'Send another code' : 'Send code'}</Button>
    {error && <Hint tone="danger" role="alert">{error}</Hint>}
  </div>;
}

export function AccountLinks({ accountId }: { accountId: string }) {
  const [preview, setPreview] = useState<Preview>();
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
      const result = await request<Preview>({ ...data, current: accountId });
      if (data.action === 'preview') {
        setPreview(result);
        setBusy(false);
        return;
      }
      window.location.reload();
    } catch (err) { setPreview(undefined); setError(message(err)); setBusy(false); }
  }
  if (!status) return error ? <Hint tone="danger">{error}</Hint> : null;
  if (!IN_WEBGFA && !status.paired && !status.logins.length) return null;
  return <div className="grid min-w-0 gap-3">
    <Eyebrow>{status.paired ? 'Workspaces' : 'Google sign-in'}</Eyebrow>
    {status.paired ? <>
      {!status.choices.length && <Hint>Sign in again to open your connected workspaces.</Hint>}
      {preview ? <div className="grid min-w-0 gap-3 text-sm [overflow-wrap:anywhere]">
        <p>Permanently merge <strong>{preview.from}</strong> into <strong>{preview.into}</strong>?</p>
        <p>Both logins will open one account. This includes private messages, friends, calendars, connected services and all saved work.</p>
        <p>Classes to add: {preview.classes}. Tasks to add: {preview.tasks}.</p>
        <Hint>Keep the profile and settings of {preview.into}. {preview.school && <>Active school: {preview.school}. </>}Its schedule wins where periods conflict.</Hint>
        <Hint>Sync both accounts first. This cannot be undone. Existing parent links will stop working and you may need to sign in again.</Hint>
        <Button variant="primary" busy={busy} onClick={() => void submit({ action: 'merge', token: preview.token })}>Confirm permanent merge</Button>
        <Button disabled={busy} onClick={() => setPreview(undefined)}>Keep separate</Button>
      </div> : <>
      {status.choices.map(row => <Button key={row.id} disabled={busy || row.id === accountId}
        onClick={() => void submit({ action: 'switch', target: row.id })}>
        <span className="truncate">{row.id === accountId ? 'Current · ' : 'Switch to '}{row.label}</span>
      </Button>)}
      {status.choices.length === 2 && <>
        <Hint>To merge permanently, switch to the account whose profile and settings you want to keep.</Hint>
        <Button busy={busy} onClick={() => void submit({ action: 'preview' })}>Preview merge</Button>
      </>}
      </>}
    </> : status.logins.length ? <Hint>One account. Additional Google sign-in: {status.logins.join(', ')}</Hint>
    : !open ? <Button onClick={() => setOpen(true)}>Connect another Google account</Button>
      : !status.verified ? <>
        <Hint>First, verify your WebGFA email. Then you can connect your other Google account.</Hint>
        <EmailProof onVerified={() => setStatus({ ...status, verified: true })} />
      </> : <>
        <Hint>Tap Verify with Google and choose the other Google account. Tap Get one-time code, copy it, then come back here. Enter that Google email and paste the new code below. Both logins will have access to both workspaces and can permanently merge them.</Hint>
        <LinkButton asChild variant="secondary"><a href={status.verifyUrl} target="_blank" rel="noopener noreferrer">Verify with Google</a></LinkButton>
        <Input type="email" aria-label="Google email" placeholder="Google email" value={email} onChange={event => setEmail(event.target.value)} />
        <Input aria-label="One-time connection code" autoComplete="off" placeholder="One-time connection code" value={code} onChange={event => setCode(event.target.value)} />
        <Button variant="primary" disabled={!email.trim() || !code.trim()} busy={busy} onClick={() => void submit({ action: 'connect', code, email })}>Connect accounts</Button>
      </>}
    {error && <Hint role="alert" tone="danger">{error}</Hint>}
  </div>;
}
