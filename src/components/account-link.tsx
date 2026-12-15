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
type Status = {
  logins: string[]; current: string; choices: { id: string; label: string; owner?: boolean }[];
  verifyUrl: string; verified: boolean; paired: boolean; webgfaUsername?: string; webgfaEmail?: string;
  ownerMerged?: boolean; ownerCandidate?: boolean; ownerTarget?: string; protectedPair?: boolean; limitedOwner?: boolean; expiresAt?: number;
};
async function request<T>(data: Record<string, string>): Promise<T> {
  const res = await fetch(withBase('/api/account-link'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || 'Try again.');
  return body;
}
const message = (err: unknown) => err instanceof Error ? err.message : 'Try again.';

function MergeWarning() {
  return <>
    <strong>Submitting the code in WebGFA permanently merges both Quasar accounts. This cannot be undone.</strong>{' '}
    If only one account has finished setup, Quasar keeps its profile and settings. Otherwise, it keeps the profile and settings of the Google account you’re adding. Different schools block the merge.
    {' '}Both logins will share tasks, calendars, private messages and connected services. Sync first. Parent links expire.
  </>;
}

export function VerifyGoogle({ email, owner, ownerTarget, ownerMerged }: { email: string | null; owner?: boolean; ownerTarget?: string; ownerMerged?: boolean }) {
  const [protectedCode, setProtectedCode] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function issue() {
    setBusy(true); setError('');
    try {
      const proof = await request<{ code: string; email: string; protected?: boolean }>({ action: owner ? 'issue' : 'issue-merge' });
      if (proof.email !== email) throw new Error('Google account changed. Reload this page.');
      setProtectedCode(!!proof.protected);
      setCode(proof.code);
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  if (ownerMerged) return <CenteredNotice title="Accounts already merged" action={
    <LinkButton asChild><a href="/">Open Quasar</a></LinkButton>
  }>
    Google and WebGFA open the same Quasar account. You don’t need a code. Admin tools are available only on the Quasar site.
  </CenteredNotice>;
  return <CenteredNotice title={owner || protectedCode ? 'Connect Google to WebGFA' : 'Merge Quasar accounts'} action={<div className="grid gap-3">
    {code ? <Input aria-label="One-time connection code" readOnly value={code} onFocus={e => e.target.select()} /> : <>
      {email && <Button variant="primary" busy={busy} onClick={() => void issue()}>Get one-time code</Button>}
      <Button onClick={() => void signIn('google', { callbackUrl: '/verify-google' }, { prompt: 'select_account', max_age: '0' })}>
        {email ? 'Choose another Google account' : 'Verify with Google'}
      </Button>
    </>}
    {error && <Hint tone="danger" role="alert">{error}</Hint>}
  </div>}>
    {owner || protectedCode ? !email ? 'Sign in to the Google account you want to add.' : <>
      {code ? 'Copy this code and return to Quasar in WebGFA.' : 'Get a code to open your Quasar workspace in WebGFA.'}{' '}
      Only enter it while signed in to {ownerTarget ? <strong className="[overflow-wrap:anywhere]">{ownerTarget}</strong> : 'your own account'} on WebGFA, with the Google email <strong className="[overflow-wrap:anywhere]">{email}</strong>.
      {' '}WebGFA can access your schedule and tasks for up to 30 days. Owner tools stay on the Quasar site. The code expires in 10 minutes. Never share it.
    </> : <>
      {email ? <span className="block mb-2 [overflow-wrap:anywhere]">Google account: <strong>{email}</strong></span>
        : <span className="block mb-2">Choose your other Google account.</span>}
      <MergeWarning />
      {email && <span className="block mt-2">{code ? 'Copy the code into Quasar on your own WebGFA account.' : 'Get a code and enter it only in your own WebGFA account.'} It expires in 10 minutes. Never share it.</span>}
    </>}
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
  const [disconnecting, setDisconnecting] = useState(false);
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
  if (status.ownerMerged) return <div className="grid min-w-0 gap-3">
    <Eyebrow>Google sign-in</Eyebrow>
    <Hint>Google and WebGFA open the same Quasar account. Admin tools are available only on the Quasar site.</Hint>
  </div>;
  if (!IN_WEBGFA && !status.paired && !status.logins.length) return null;
  return <div className="grid min-w-0 gap-3">
    <Eyebrow>{status.paired ? 'Workspaces' : 'Google sign-in'}</Eyebrow>
    {status.paired ? <>
      {status.protectedPair && <Hint className="[overflow-wrap:anywhere]">
        Your workspaces stay separate. {status.ownerTarget && <>Connected to <strong>{status.ownerTarget}</strong> on WebGFA. {status.expiresAt ? <>Access expires {new Date(status.expiresAt).toLocaleString()}.</> : "Access lasts up to 30 days."} </>}
        {IN_WEBGFA ? <>{status.limitedOwner ? 'Switch to WebGFA to return to your original workspace.' : 'Switch to Quasar to open your schedule and tasks.'} Owner tools stay on the Quasar site.</>
          : 'You can switch workspaces inside WebGFA. Owner tools stay on the Quasar site.'}
      </Hint>}
      {!status.choices.length && !status.protectedPair && <Hint>Sign in again to open your connected workspaces.</Hint>}
      {status.protectedPair && disconnecting ? <>
        <Hint>Disconnect WebGFA from Quasar? You’ll keep the data in both workspaces. You’ll need a new Google code to reconnect.</Hint>
        <Button variant="danger" busy={busy} onClick={() => void submit({ action: 'disconnect' })}>Confirm disconnect</Button>
        <Button disabled={busy} onClick={() => { setDisconnecting(false); setError(''); }}>Cancel</Button>
      </> : preview && !status.protectedPair ? <div className="grid min-w-0 gap-3 text-sm [overflow-wrap:anywhere]">
        <p>Permanently merge <strong>{preview.from}</strong> into <strong>{preview.into}</strong>?</p>
        <p>Both logins will open one account. This includes private messages, friends, calendars, connected services and all saved work.</p>
        <p>Classes to add: {preview.classes}. Tasks to add: {preview.tasks}.</p>
        <Hint>Keep the profile and settings of {preview.into}. {preview.school && <>Active school: {preview.school}. </>}Its schedule wins where periods conflict.</Hint>
        <Hint>Sync both accounts first. This cannot be undone. Existing parent links will stop working and you may need to sign in again.</Hint>
        <Button variant="primary" busy={busy} onClick={() => void submit({ action: 'merge', token: preview.token })}>Confirm permanent merge</Button>
        <Button disabled={busy} onClick={() => setPreview(undefined)}>Keep separate</Button>
      </div> : <>
      {(!status.protectedPair || IN_WEBGFA) && status.choices.map(row => <Button key={row.id} disabled={busy || row.id === accountId}
        onClick={() => void submit({ action: 'switch', target: row.id })}>
        <span className="truncate">{row.id === accountId ? 'Current · ' : 'Switch to '}{status.protectedPair && (row.owner ? 'Quasar · ' : 'WebGFA · ')}{row.label}</span>
      </Button>)}
      {status.protectedPair ? <Button disabled={busy} onClick={() => setDisconnecting(true)}>Disconnect accounts</Button> : status.choices.length === 2 && <>
        <Hint>To merge permanently, switch to the account whose profile and settings you want to keep.</Hint>
        <Button busy={busy} onClick={() => void submit({ action: 'preview' })}>Preview merge</Button>
      </>}
      </>}
    </> : <>
      {status.logins.length > 0 && !status.ownerCandidate && <Hint className="[overflow-wrap:anywhere]">One account. Additional Google sign-in: {status.logins.join(', ')}</Hint>}
      {IN_WEBGFA && (!open ? <Button onClick={() => setOpen(true)}>{status.ownerCandidate ? 'Connect your Google account' : 'Connect another Google account'}</Button>
      : !status.verified ? <>
        <Hint>First, verify your WebGFA email. {status.ownerCandidate ? 'Then you can connect your Google account.' : 'This step alone won’t merge your accounts.'}</Hint>
        <EmailProof onVerified={() => setStatus({ ...status, verified: true })} />
      </> : <>
        {status.ownerCandidate ? <Hint className="[overflow-wrap:anywhere]">
          Tap <strong>Verify with Google</strong> and choose your Quasar Google account. Check that the WebGFA name is <strong>{status.ownerTarget || 'your username'}</strong>.
          {' '}Tap <strong>Get one-time code</strong>. Copy it, come back here and enter the Google email and code below. Access lasts up to 30 days. Owner tools stay on the Quasar site.
        </Hint> : <>
          <Hint className="[overflow-wrap:anywhere]">Check your WebGFA account: <strong>{status.webgfaUsername}</strong> {status.webgfaEmail}</Hint>
          <Hint><MergeWarning /></Hint>
          <Hint>Tap <strong>Verify with Google</strong>. Choose the other Google account and tap <strong>Get one-time code</strong>. Come back here, enter that Google email and paste the code within 10 minutes. Only use accounts you own.</Hint>
        </>}
        <LinkButton asChild variant="secondary"><a href={status.verifyUrl} target="_blank" rel="noopener noreferrer">Verify with Google</a></LinkButton>
        <Input type="email" aria-label="Google email" placeholder="Google email" value={email} onChange={event => setEmail(event.target.value)} />
        <Input aria-label="One-time connection code" autoComplete="off" placeholder="One-time connection code" value={code} onChange={event => setCode(event.target.value)} />
        <Button variant="primary" disabled={!email.trim() || !code.trim()} busy={busy} onClick={() => void submit({ action: status.ownerCandidate ? 'connect' : 'connect-merge', code, email })}>
          {status.ownerCandidate ? 'Connect accounts' : 'Verify and merge permanently'}
        </Button>
      </>)}
    </>}
    {error && <Hint role="alert" tone="danger">{error}</Hint>}
  </div>;
}
