'use client';

import { useEffect, useState } from 'react';
import { signIn } from 'next-auth/react';
import { Button, Field, Input, Modal } from './primitives';

export function EmailSignup({ callbackPath }: { callbackPath: string }) {
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [invite, setInvite] = useState('');
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('beta') === 'email-signup' || params.get('error') === 'EmailAccount') setVisible(true);
    try { if (localStorage.getItem('quasar:email-signup')) setVisible(true); } catch {}
  }, []);

  if (!visible) return null;

  function edit() {
    setChallenge('');
    setCode('');
    setError('');
  }

  async function submit() {
    setBusy(true);
    setError('');
    try {
      if (!challenge) {
        const response = await fetch('/api/email-code', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, invite }),
        });
        const data = await response.json();
        if (!response.ok) return setError(data.error || 'Couldn’t send a code. Try again.');
        setChallenge(data.challenge);
        return;
      }
      const result = await signIn('email-code', { email, invite, challenge, code, redirect: false, callbackUrl: callbackPath });
      if (result?.ok && !result.error && result.url) {
        try { localStorage.setItem('quasar:email-signup', '1'); } catch {}
        location.assign(result.url);
      } else if (result?.error === 'GoogleAccount') {
        setError('This address uses Google. Close this window and continue with Google.');
      } else if (result?.error === 'Suspended') {
        setError('Support suspended this account. Contact support if you think this is a mistake.');
      } else {
        setError('That code is incorrect or expired. Try again or request a new one.');
      }
    } catch {
      setError('Couldn’t connect to Quasar. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="mt-3"><Button onClick={() => setOpen(true)}>Continue with email</Button></div>
    <Modal open={open} onClose={() => setOpen(false)} busy={busy} title={challenge ? 'Check your inbox' : 'Continue with email'}
      description={challenge ? `If ${email} is eligible, you’ll receive a six-digit code. It expires in 10 minutes.` : 'Sign in or create an account. New accounts need a private beta invite.'}>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (!busy) void submit(); }}>
        {challenge ? <Field label="Verification code">
          <Input autoFocus required inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" value={code} onChange={e => setCode(e.target.value)} />
        </Field> : <>
          <Field label="Email address"><Input autoFocus type="email" autoComplete="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} /></Field>
          <Field label="Beta invite code" hint="Leave blank if you already signed up with email."><Input autoComplete="off" maxLength={64} value={invite} onChange={e => setInvite(e.target.value)} /></Field>
        </>}
        {error && <p role="alert">{error}</p>}
        <Button type="submit" busy={busy} variant="primary">{challenge ? 'Verify and continue' : 'Send code'}</Button>
        {challenge && <Button disabled={busy} onClick={edit}>Change email or request another code</Button>}
      </form>
    </Modal>
  </>;
}
