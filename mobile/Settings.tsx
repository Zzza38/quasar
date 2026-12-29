import { Announcements, Tools } from './Tools';
import { Rotation } from './Rotation';
import { useEffect, useState } from 'react';
import { Linking, Text } from 'react-native';
import { Action, Card, Choices, Field, Row, s } from './ui';
import type { Props } from './Screens';

export function Settings(p: Props) {
  const { screen, w, api, run, open, logout, busy } = p;
  const [displayName, display] = useState(w.user.displayName);
  const [fullName, full] = useState(w.user.fullName);
  const [location, locate] = useState(w.status.manual?.location ?? '');
  const [availability, choose] = useState(w.status.manual?.availability ?? 'available');
  const [message, write] = useState('');
  if (screen === 'Rotation') return <Rotation {...p} />;
  if (screen === 'Announcements') return <Announcements {...p} />;
  if (screen === 'Study tools') return <Tools {...p} />;
  if (screen === 'School') return <School {...p} />;
  if (screen === 'Grades') return <Grades {...p} />;
  if (screen === 'Calendars') return <Calendars {...p} />;
  if (screen === 'Betas') return <Betas {...p} />;
  return <>
    <Text style={s.meta}>{w.user.email}</Text>
    <Row>{(['School','Grades','Messages','Calendars','Betas','Announcements'] as const).map(t => <Action key={t} onPress={() => open(t)}>{t}</Action>)}</Row>
    {w.betas.some(b => b.key === 'ai-tools') && <Action onPress={() => open('Study tools')}>Study tools</Action>}
    <Card>
      <Field label="Display name"  value={displayName} change={display} />
      <Field label="Full name" value={fullName} change={full} />
      <Action disabled={busy} onPress={() => run(() => api.send('profile.save', { displayName, fullName }))}>Save profile</Action>
    </Card>
    <Card>
      <Text style={s.bold}>Next class on the Now card</Text>
      <Row>{(['classic', 'block', 'split'] as const).map(style =>
        <Action key={style} active={style === (w.user.nowCard ?? (w.user.nowSplit ? 'split' : 'block'))} disabled={busy}
          onPress={() => run(() => api.send('profile.nowCard', { style }))}>
          {{ classic: 'Line', block: 'Block', split: 'Split' }[style]}
        </Action>)}</Row>
      <Text style={s.small}>This also changes the card on the web.</Text>
    </Card>
    <Card>
      <Text style={s.value}>Status</Text>
      <Choices options={['available','busy','away','invisible']} value={availability} change={choose} />
      <Field label="Location" value={location} change={locate} />
      <Row><Action onPress={() => run(() => api.send('status.set', { availability, location, until: null }))}>Set status</Action>
        <Action onPress={() => run(() => api.send('status.clear'))}>Clear</Action></Row>
      <Action active={w.status.auto} onPress={() => run(() => api.send('status.settings', { auto: !w.status.auto, rules: w.status.rules }))}>Automatic status · {w.status.auto ? 'on' : 'off'}</Action>
    </Card>
    <Card><Field label="Feedback" value={message} change={write} multiline />
      <Action disabled={message.trim().length < 10} onPress={() => run(async () => { await api.send('school.feedback', { message }); write(''); })}>Send feedback</Action>
    </Card>
    <Action danger disabled={busy} onPress={logout}>Sign out</Action>
  </>;
}

function Betas({ w, api, run }: Props) {
  const [code, set] = useState('');
  const [available, show] = useState<{ name: string; key: string }[]>([]);
  const load = async () => show(await api.read('beta.available'));
  useEffect(() => { void run(load, false); }, []);
  const change = (action: string, input: object) => run(async () => { await api.send('beta.' + action, input); set(''); await load(); });
  return <>
    <Field label="Join code" value={code} change={set} />
    <Action onPress={() => change('join', { code })}>Join beta</Action>
    {available.map(b => <Action key={b.key} onPress={() => change('enroll', { key: b.key })}>Join {b.name}</Action>)}
    {w.betas.map(b => <Card key={b.key}><Text style={s.bold}>{b.name}</Text>
      <Action danger onPress={() => change('leave', { key: b.key })}>{b.key === 'mobile-app' ? 'Leave and disconnect all mobile devices' : 'Leave beta'}</Action></Card>)}
  </>;
}

type SchoolChoice = { id: string; name: string; location: string; approved: boolean };
function School({ w, api, run, open }: Props) {
  const [query, search] = useState('');
  const [options, show] = useState<SchoolChoice[]>([]);
  const [chosen, choose] = useState<SchoolChoice>();
  const [grade, setGrade] = useState<string>(w.personal.grade ?? '');
  const [message, write] = useState('');
  const [menu, setMenu] = useState<{ date: string; sections: { title: string; items: string[] }[] }[]>();
  const [directory, setDirectory] = useState<{ id: string; name: string; teacher?: string; room?: string }[]>();
  return <>
    <Text style={s.value}>{w.school?.name ?? 'Choose a school'}</Text>
    <Action onPress={() => open('Rotation')}>Rotation and bell times</Action>
    <Choices options={['9','10','11','12']} value={grade} change={setGrade} />
    {w.school && <>
      <Action disabled={!grade || grade === w.personal.grade} onPress={() => run(() => api.save(w.base, { ...w.personal, grade: grade as '9'|'10'|'11'|'12' }, 'personal'))}>Save grade</Action>
      <Row><Action onPress={() => open('Schedule')}>Schedule</Action>
        <Action onPress={() => run(async () => setMenu((await api.read<{ days?: typeof menu }>('school.menu', { date: w.today.date })).days ?? []), false)}>Lunch menu</Action>
        <Action onPress={() => run(async () => setDirectory((await api.read<{ classes: typeof directory }>('directory.list', { schoolId: w.school!.id })).classes), false)}>Class directory</Action></Row>
      {menu && !menu.length && <Text style={s.meta}>No menu available.</Text>}
      {menu?.map(d => <Card key={d.date}><Text style={s.bold}>{d.date}</Text>{d.sections.map((section,i) => <Text key={i} style={s.meta}>{section.title} · {section.items.join(', ')}</Text>)}</Card>)}
      {directory?.map(c => <Text key={c.id} style={s.meta}>{[c.name,c.teacher,c.room].filter(Boolean).join(' · ')}</Text>)}
      {w.review && <Action onPress={() => run(() => api.send('school.acknowledge', { version: w.school!.version }))}>Acknowledge schedule changes</Action>}
      <Field label="Request a schedule correction" value={message} change={write} multiline />
      <Action disabled={message.trim().length < 10} onPress={() => run(async () => { await api.send('school.requestCorrection', { message }); write(''); })}>Send request</Action>
    </>}
    <Field label="Find a school" value={query} change={search} />
    <Action onPress={() => run(async () => show(await api.read('school.list', { query, summaries: true })), false)}>Search schools</Action>
    {chosen && <Card><Text style={s.meta}>Join {chosen.name} and use its {chosen.approved ? 'approved' : 'community'} schedule? This replaces your current school schedule.</Text>
      <Action onPress={() => run(async () => {
        await api.send('school.join', { schoolId: chosen.id, choice: chosen.approved ? 'approved' : 'community', expectedSchoolId: w.school?.id, grade: grade || undefined });
        open('Today');
      })}>Confirm school</Action></Card>}
    {options.filter(o => o.id !== w.school?.id).map(o => <Action active={chosen?.id === o.id} key={o.id} onPress={() => choose(o)}>{o.name} · {o.location}</Action>)}
  </>;
}

type Gradebook = { classes: { grade: string | null; detail: { title: string; sectionId: string; items: { id: string; title: string; earned: number | null; max: number }[] } }[];
  goals: Record<string, { goal?: { percent?: number; letter?: string } }> };
function Grades({ api, run }: Props) {
  const [status, show] = useState<{ connected: { name: string; autoComplete: boolean; importAssignments: boolean } | null; available: boolean; pendingConnection: boolean }>();
  const [book, setBook] = useState<Gradebook>();
  const [section, expand] = useState('');
  const [goal, setGoal] = useState('');
  const load = async () => show(await api.read('schoology.status'));
  useEffect(() => { void run(load, false); }, []);
  const change = (action: string, input: object = {}) => run(async () => { await api.send('schoology.' + action, input); await load(); });
  const read = async () => setBook(await api.send('schoology.gradebook'));
  if (!status) return <Text style={s.meta}>Checking Schoology…</Text>;
  if (!status.connected) return <>
    <Action disabled={!status.available} onPress={() => run(async () => {
      const { url } = await api.send<{ url: string }>('schoology.start');
      await Linking.openURL(url); await load();
    }, false)}>{status.available ? 'Connect Schoology' : 'Schoology unavailable'}</Action>
    {status.pendingConnection && <Action onPress={() => change('finish')}>Finish connecting</Action>}
  </>;
  return <>
    <Text style={s.meta}>{status.connected.name}</Text>
    <Row><Action active onPress={() => run(read, false)}>View gradebook</Action>
      <Action onPress={() => change('sync', { force: true })}>Sync assignments</Action></Row>
    {book?.classes.map(({ grade, detail: d }) => <Card key={d.sectionId}>
      <Action onPress={() => { expand(section === d.sectionId ? '' : d.sectionId); setGoal(''); }}>{d.title} · {grade ?? 'Ungraded'}</Action>
      {section === d.sectionId && <>
        <Text style={s.meta}>Goal · {book.goals[d.sectionId]?.goal?.percent ?? book.goals[d.sectionId]?.goal?.letter ?? 'None'}</Text>
        <Field label="Grade goal (%)" value={goal} change={setGoal} />
        <Action onPress={() => run(async () => { await api.send('schoology.setGoal', { sectionId: d.sectionId, goal: goal ? { kind: 'percent', percent: Number(goal) } : null }); await read(); }, false)}>{goal ? 'Save goal' : 'Clear goal'}</Action>
        {d.items.map(i => <Text key={i.id} style={s.meta}>{i.title} · {i.earned ?? '–'}/{i.max}</Text>)}
      </>}
    </Card>)}
    {(['autoComplete', 'importAssignments'] as const).map(k => <Action key={k} active={status.connected![k]} onPress={() => change('setSettings', { [k]: !status.connected![k] })}>{k === 'autoComplete' ? 'Auto-complete' : 'Import assignments'} · {status.connected![k] ? 'on' : 'off'}</Action>)}
    <Action danger onPress={() => change('disconnect')}>Disconnect Schoology</Action>
  </>;
}

function Calendars({ api, w, run }: Props) {
  const [name, rename] = useState('');
  const [url, setUrl] = useState('');
  const [link, update] = useState('');
  const [rows, show] = useState<{ key: string; name: string; included: boolean; replaces: { name: string }[] }[]>();
  return <>
    {w.importConflicts.map(c => <Card key={c.entityId}><Text style={s.meta}>Calendar change · {c.incoming.title} {c.incoming.dueDate}</Text>
      {['local','source'].map(choice => <Action key={choice} onPress={() => run(() => api.send('calendar.resolve', { entityId: c.entityId, expectedVersion: c.version, revision: c.revision, choice }))}>{choice === 'local' ? 'Keep mine' : 'Use calendar'}</Action>)}</Card>)}
    {w.subscriptions.map(f => <Card key={f.id}>
      <Text style={s.bold}>{f.name} · {f.itemCount} items</Text>
      {!!f.lastError && <Text style={s.meta}>{f.lastError}</Text>}
      <Row><Action onPress={() => run(() => api.send('calendar.refresh', { id: f.id }))}>Refresh</Action>
        <Action onPress={() => run(() => api.send('calendar.setEnabled', { id: f.id, enabled: !f.enabled }))}>{f.enabled ? 'Pause' : 'Resume'}</Action>
        <Action danger onPress={() => run(() => api.send('calendar.remove', { id: f.id }))}>Remove feed</Action></Row>
    </Card>)}
    <Field label="Calendar name" value={name} change={rename} />
    <Field label="Calendar URL" value={url} change={setUrl} secret />
    <Action disabled={!name || !url} onPress={() => run(async () => { await api.send('calendar.subscribe', { name, url, timeZone: w.timeZone }); rename(''); setUrl(''); })}>Subscribe</Action>
    <Text style={s.value}>Veracross schedule</Text>
    {w.scheduleFeed ? <Row>
      <Action onPress={() => run(() => api.send('scheduleFeed.sync'))}>Sync schedule</Action>
      <Action danger onPress={() => run(() => api.send('scheduleFeed.disconnect'))}>Disconnect</Action>
    </Row> : <>
      <Field label="Veracross feed URL" value={link} change={v => { update(v); show(undefined); }} secret />
      <Action onPress={() => run(async () => show((await api.send<{ rows: typeof rows }>('scheduleFeed.preview', { url: link, source: 'veracross' })).rows), false)}>Preview import</Action>
      {rows?.map(r => <Action key={r.key} active={r.included} onPress={() => show(rows.map(x => x === r ? { ...x, included: !x.included } : x))}>{r.name}{r.replaces.map(x => ' · replaces ' + x.name).join('')}</Action>)}
      {rows && <Action onPress={() => run(() => api.send('scheduleFeed.connect', { url: link, source: 'veracross', choices: Object.fromEntries(rows.map(r => [r.key, r.included])) }))}>Import selected classes</Action>}
    </>}
  </>;
}
