'use client';

import { useEffect, useState } from 'react';
import { Button, Modal } from './primitives';

async function request(body: object) {
  const response = await fetch('/api/mobile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error();
  return response.json();
}

export function MobileCode({ accountId }: { accountId: string }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(() => { setCode(''); setMessage('Code expired.'); }, 120000);
    return () => clearTimeout(timer);
  }, [code]);
  async function issue() {
    setBusy(true);
    setMessage('');
    try { setCode((await request({ action: 'issue', accountId })).code); }
    catch { setMessage('Sign in to your primary account and try again.'); }
    finally { setBusy(false); }
  }
  return <>
    <Button onClick={() => setOpen(true)}>Connect mobile app</Button>
    <Modal title="Connect mobile app" open={open} busy={busy} onClose={() => { setOpen(false); setCode(''); setMessage(''); }}
      description="This code gives read and write access to your workspace. Only paste it into your own Quasar app. Never share it.">
      <div className="grid gap-3">
        {code ? <>
          <p>Use once within two minutes.</p>
          <code className="select-all break-all">{code}</code>
          <Button onClick={async () => {
            try { await navigator.clipboard.writeText(code); setMessage('Copied'); }
            catch { setMessage('Select the code above and copy it.'); }
          }}>Copy code</Button>
        </> : <Button busy={busy} onClick={issue}>Create sign-in code</Button>}
        <Button disabled={busy} variant="danger" onClick={async () => {
          setBusy(true);
          try {
            await request({ action: 'revoke', accountId });
            setCode('');
            setMessage('All mobile apps disconnected.');
          } catch { setMessage('Could not disconnect devices. Try again.'); }
          finally { setBusy(false); }
        }}>Disconnect all mobile apps</Button>
        <p role="status">{message}</p>
      </div>
    </Modal>
  </>;
}
