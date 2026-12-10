'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, type RouterOutput } from '@/client/api';
import { browserTimeZone, formatDate, instantParts, pluralize } from '@/lib/format';
import { Icon } from './icon';
import { Button, Callout, Chip, Hint, Section } from './primitives';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

type InstanceList = RouterOutput['admin']['instances'];
const formatDay = (iso: string) => formatDate(instantParts(iso, browserTimeZone()).date, { weekday: 'short', year: true });
const LINK = 'break-all font-semibold text-foreground underline decoration-foreground/20 underline-offset-2 hover:decoration-foreground/60';

/** A repository address without the scheme, for a shorter cell. */
const shortRepo = (repo: string) => repo.replace(/^https?:\/\//, '');

/**
 * /admin → Copies (src/server/instances.ts): every Quasar server that announced itself on startup, copies that aren't
 * ours first. The list is read-only.
 */
export function InstanceAdmin({ onAccessLost, initial }: { onAccessLost: (error: unknown) => Promise<boolean>; initial?: InstanceList }) {
  const [list, setList] = useState<InstanceList | null>(initial ?? null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setList(await api.admin.instances.query()); setError(''); }
    catch (err) { if (!(await onAccessLost(err))) setError(errorMessage(err)); }
  }, [onAccessLost]);
  useEffect(() => { if (!initial) void load(); }, [load, initial]);
  const others = list?.filter((row) => !row.ours).length ?? 0;
  return <Section id="copies-title" title="Copies" icon="layers" className="min-w-0" contentClassName="min-w-0"
    description={list ? `${pluralize(others, 'copy', 'copies')} besides ours. Production servers send their public address, repository, commit and version when they start. No member data is sent.` : 'Production servers send their public address, repository, commit and version when they start. No member data is sent.'}
    action={<Button size="sm" variant="ghost" icon="refresh" onClick={() => void load()}>Refresh</Button>}>
    {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
    {list && list.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="info" size={14} />No servers have checked in yet.</Hint>}
    {list && list.length > 0 && <div className="min-w-0 overflow-hidden rounded-2xl ring-1 ring-foreground/[0.06]"><Table className="min-w-[760px]">
      <TableHeader className="bg-muted/70"><TableRow>
        <TableHead>Address</TableHead><TableHead>Repository</TableHead><TableHead>Commit</TableHead><TableHead>Version</TableHead>
        <TableHead>First seen</TableHead><TableHead>Last seen</TableHead><TableHead className="text-right">Pings</TableHead>
      </TableRow></TableHeader>
      <TableBody>{list.map((row) => <TableRow key={row.key}>
        <TableCell className="whitespace-normal"><div className="flex flex-wrap items-center gap-1.5">
          {row.address
            ? <a href={row.address} target="_blank" rel="noopener noreferrer" className={LINK}>{row.address.replace(/^https:\/\//, '')}</a>
            : <span className="font-semibold text-muted-foreground">Address unknown</span>}
          {row.ours && <Chip tone="outline">Ours</Chip>}
        </div>{row.ip && <Hint className="font-mono">{`IP ${row.ip}`}</Hint>}</TableCell>
        <TableCell className="whitespace-normal">{row.repo ? <a href={row.repo} target="_blank" rel="noopener noreferrer" className={LINK}>{shortRepo(row.repo)}</a> : <Hint>Unknown</Hint>}</TableCell>
        <TableCell>{row.commit ? <code className="font-mono text-[12px]" title={row.commit}>{row.commit.slice(0, 7)}</code> : <Hint>-</Hint>}</TableCell>
        <TableCell>{row.version ? <span className="font-mono text-[12px]">{row.version}</span> : <Hint>-</Hint>}</TableCell>
        <TableCell className="text-muted-foreground">{formatDay(row.firstSeen)}</TableCell>
        <TableCell className="text-muted-foreground">{formatDay(row.lastSeen)}</TableCell>
        <TableCell className="text-right tabular-nums">{row.pings}</TableCell>
      </TableRow>)}</TableBody>
    </Table></div>}
  </Section>;
}
