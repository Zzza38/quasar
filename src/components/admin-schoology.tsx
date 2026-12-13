'use client';

import { useEffect, useState } from 'react';
import { api, errorMessage } from '@/client/api';
import type { School } from '@/client/api';
import { Button, Callout, Field, Hint, Input, Modal } from './primitives';

export function AdminSchoology({ school, accountId, onClose }: { school: School; accountId: string; onClose: () => void }) {
  const [saved, setSaved] = useState<{ host: string; hasCredentials: boolean } | null>(null);
  const [host, setHost] = useState('');
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.admin.schoologySchool.query({ schoolId: school.id }).then(next => {
      if (active) { setSaved(next); setHost(next.host); }
    }, failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [school.id]);

  const dirty = !!saved && (host !== saved.host || !!key || !!secret || remove);
  const save = async () => {
    setBusy(true); setError('');
    try {
      await api.admin.saveSchoologySchool.mutate({ accountId, schoolId: school.id, host,
        credentials: remove ? 'remove' : key && secret ? { key, secret } : 'keep' });
      onClose();
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  };

  return <Modal open title={`Schoology for ${school.name}`} onClose={onClose} busy={busy} dirty={dirty}
    footer={<>
      <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" form="schoology-school-settings" variant="primary" busy={busy}
        disabled={!dirty || !host.trim() || (!remove && Boolean(key.trim()) !== Boolean(secret.trim()))}>Save settings</Button>
    </>}>
    {error && <Callout tone="danger" role="alert">{error}</Callout>}
    {saved ? <form id="schoology-school-settings" className="grid gap-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <Field label="Schoology hostname" htmlFor="schoology-school-host" hint="Members use this address for Schoology sign-in and links.">
        <Input id="schoology-school-host" value={host} onChange={event => setHost(event.target.value)} placeholder="fa.schoology.com" required disabled={busy} />
      </Field>
      <Hint>{saved.hasCredentials ? 'This school has its own API credentials.' : 'This school uses the server’s default API credentials when available.'}</Hint>
      {!remove && <>
        <Field label="Consumer key" htmlFor="schoology-school-key">
          <Input id="schoology-school-key" value={key} onChange={event => setKey(event.target.value)} type="password" autoComplete="off" disabled={busy} />
        </Field>
        <Field label="Consumer secret" htmlFor="schoology-school-secret">
          <Input id="schoology-school-secret" value={secret} onChange={event => setSecret(event.target.value)} type="password" autoComplete="off" disabled={busy} />
        </Field>
      </>}
      {saved.hasCredentials && <Button size="sm" variant="ghost" onClick={() => setRemove(!remove)} disabled={busy}>{remove ? 'Keep school credentials' : 'Remove school credentials'}</Button>}
      {saved.hasCredentials && (remove || (!!key && !!secret)) && <Callout tone="warning">Members connected with these school credentials will need to reconnect.</Callout>}
    </form> : !error && <Hint>Loading Schoology settings…</Hint>}
  </Modal>;
}
