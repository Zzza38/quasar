import { useEffect, useRef, useState } from 'react';
import { AppState, Text } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { Action, Card, Field, Row, s } from './ui';
import type { Props } from './Screens';

type Peer = { id: string; displayName: string };
type Member = Peer & { fullName: string | null; friendState: 'none' | 'requested' | 'friends' | 'incoming'; blocked: boolean; grade?: string };
type Friends = Record<'friends' | 'incoming' | 'outgoing' | 'blocked', Member[]>;
type Room = { name: string; path: 'chat' | 'global' | 'schoolChat' | 'group'; scope: { userId?: string; schoolId?: string; groupId?: string } };
type Message = { id: string; seq: number; body: string | null; fromMe: boolean; sender?: Peer; editedAt?: string; image?: string; reactions: { emoji: string; count: number }[] };
type Inbox = { rows: { state: string; peer: Peer; unread: number }[]; groups: { id: string; name: string; unread: number }[];
  school: { schoolName: string; schoolId: string; unread: number } | null; global: { unread: number } };
const direct = (peer: Peer): Room => ({ name: peer.displayName, path: 'chat', scope: { userId: peer.id } });

export function Social(p: Props) {
  const { api, screen, open, run, w } = p;
  const [friends, setFriends] = useState<Friends>();
  const [inbox, setInbox] = useState<Inbox>();
  const [reason, report] = useState('');
  const [proof, verify] = useState('');
  const [query, search] = useState('');
  const [members, setMembers] = useState<Member[]>();
  const [profile, setProfile] = useState<Member & { school: { name: string }; shared: { classes: { name: string }[] } | null }>();
  const [room, enter] = useState<Room>();
  const [name, rename] = useState('');
  const [ids, choose] = useState<string[]>([]);
  const load = async () => {
    setFriends(await api.read<Friends>('community.friends'));
    if (screen === 'Messages') setInbox(await api.read<Inbox>('chat.inbox'));
  };
  useEffect(() => { void run(load, false); }, [screen]);
  const change = (path: string, input: object) => run(async () => {
    await api.send(path, input);
    setProfile(undefined); report(''); verify('');
    setMembers(undefined);
    await load();
  });
  if (room) return <Thread {...p} room={room} leave={() => { enter(undefined); void run(load); }} />;
  if (profile) {
    const userId = profile.id;
    return <>
      <Action onPress={() => setProfile(undefined)}>Back</Action>
      <Text style={s.value}>{profile.displayName}</Text>
      <Text style={s.meta}>{[profile.fullName, profile.school.name, profile.grade].filter(Boolean).join(' · ')}</Text>
      {profile.shared?.classes.map((c,i) => <Text key={i} style={s.bold}>{c.name}</Text>)}
      {!profile.blocked && <>
        {profile.friendState === 'friends' && <Action active onPress={() => enter(direct(profile))}>Message</Action>}
        {profile.friendState === 'none' && <Action onPress={() => change('community.request', { userId })}>Add friend</Action>}
        {profile.friendState === 'incoming' ? <Row>{[true,false].map(accept =>
          <Action key={String(accept)} onPress={() => change('community.respond', { userId, accept })}>{accept ? 'Accept' : 'Decline'}</Action>)}</Row>
          : profile.friendState !== 'none' && <Action danger onPress={() => change('community.remove', { userId })}>{profile.friendState === 'friends' ? 'Remove friend' : 'Cancel request'}</Action>}
      </>}
      <Field label="Report a problem" value={reason} change={report} multiline />
      <Action disabled={reason.trim().length < 10} onPress={() => change('community.report', { userId, reason })}>Send report</Action>
      <Action danger onPress={() => change('community.block', { userId, blocked: !profile.blocked })}>{profile.blocked ? 'Unblock' : 'Block'}</Action>
    </>;
  }
  const member = (m: Member) => <Action key={m.id} onPress={() => run(async () => setProfile(await api.read('community.profile', { userId: m.id })), false)}>{m.displayName}</Action>;
  if (screen === 'People') return <>
    <Action onPress={() => open('Messages')}>Messages · {w.unread} unread</Action>
    <Field label="Search your school" value={query} change={search} />
    <Action onPress={() => run(async () => setMembers((await api.read<{ members: Member[] }>('community.members', { query })).members), false)}>Find people</Action>
    {members && <Card><Text style={s.bold}>{members.length} results</Text>{members.map(member)}</Card>}
    <Card><Field label="School verification evidence" value={proof} change={verify} multiline />
      <Action disabled={proof.trim().length < 10} onPress={() => change('community.requestVerification', { proof })}>Request verification</Action></Card>
    {friends && (['incoming','friends','outgoing','blocked'] as const).map(k =>
      <Card key={k}><Text style={s.bold}>{k[0].toUpperCase() + k.slice(1)} · {friends[k].length}</Text>{friends[k].map(member)}</Card>)}
  </>;
  return <>
    <Action onPress={() => open('People')}>People</Action>
    {inbox && <>
      <Action onPress={() => enter({ path: 'global', scope: {}, name: 'Global' })}>Global · {inbox.global.unread}</Action>
      {inbox.school && <Action onPress={() => enter({ path: 'schoolChat', scope: { schoolId: inbox.school!.schoolId }, name: inbox.school!.schoolName })}>{inbox.school.schoolName} · {inbox.school.unread}</Action>}
      {inbox.groups.map(g => <Action key={g.id} onPress={() => enter({ path: 'group', scope: { groupId: g.id }, name: g.name })}>{g.name} · {g.unread}</Action>)}
      {inbox.rows.filter(r => r.state === 'open').map(r => <Action key={r.peer.id} onPress={() => enter(direct(r.peer))}>{r.peer.displayName} · {r.unread}</Action>)}
    </>}
    <Card><Field label="New group name" value={name} change={rename} />
      {friends?.friends.map(f => <Action key={f.id} active={ids.includes(f.id)} onPress={() => choose(ids.includes(f.id) ? ids.filter(id => id !== f.id) : [...ids, f.id])}>{f.displayName}</Action>)}
      <Action disabled={!ids.length || !name.trim()} onPress={() => run(async () => {
        await api.send('group.create', { name, memberIds: ids }); rename(''); choose([]); await load();
      })}>Create group</Action>
    </Card>
  </>;
}

function Thread({ room, api, run, busy, leave }: Props & { room: Room; leave: () => void }) {
  const [messages, show] = useState<Message[]>([]);
  const [draft, type] = useState('');
  const [editing, edit] = useState('');
  const [reply, setReply] = useState<number>();
  const [muted, mute] = useState(false);
  const [offline, warn] = useState(false);
  const last = useRef(0);
  const sequence = useRef(0);
  const pending = useRef({ body: '', id: '' });
  const { path, scope, name } = room;
  const load = async () => {
    const revision = ++sequence.current;
    const result = await api.read<{ messages: Message[]; muted: boolean }>(path + '.thread', scope);
    if (revision !== sequence.current) return;
    show(result.messages);
    mute(result.muted);
    warn(false);
    const seq = result.messages.at(-1)?.seq;
    if (seq && seq > last.current) {
      await api.send(path + '.read', { ...scope, seq });
      last.current = seq;
    }
  };
  useEffect(() => {
    void run(load, false);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void load().catch(() => warn(true));
    }, 8000);
    return () => { clearInterval(timer); sequence.current++; };
  }, []);
  const change = (action: string, fields: object) => run(async () => { await api.send(path + '.' + action, { ...scope, ...fields }); await load(); }, false);
  return <>
    <Row><Action onPress={leave}>Back</Action><Text style={s.value}>{name}</Text>
      <Action onPress={() => change('mute', { muted: !muted })}>{muted ? 'Unmute' : 'Mute'}</Action></Row>
    {offline && <Text style={s.meta}>Couldn't refresh messages.</Text>}
    {messages.map(m => <Card key={m.id}>
      <Text style={s.small}>{m.fromMe ? 'You' : m.sender?.displayName ?? name}{m.editedAt ? ' · edited' : ''}</Text>
      <Text style={s.meta}>{m.body || (m.image ? 'Photo' : 'Deleted message')}</Text>
      {!!m.body && <Row>
        <Action onPress={() => { edit(''); setReply(m.seq); }}>Reply</Action>
        {['👍','❤️','😂'].map(emoji => <Action key={emoji} onPress={() => change('react', { seq: m.seq, emoji })}>{emoji} {m.reactions?.find(r => r.emoji === emoji)?.count ?? ''}</Action>)}
        {m.fromMe && <><Action onPress={() => { edit(m.id); type(m.body!); setReply(undefined); }}>Edit</Action>
          <Action danger onPress={() => change('delete', { messageId: m.id })}>Delete</Action></>}
      </Row>}
    </Card>)}
    {(editing || reply) && <Action onPress={() => { edit(''); type(''); setReply(undefined); }}>Cancel {editing ? 'edit' : 'reply'}</Action>}
    <Field label="Message" value={draft} change={type} multiline />
    <Action active disabled={busy || !draft.trim()} onPress={() => run(async () => {
      const fingerprint = JSON.stringify([draft, reply]);
      if (pending.current.body !== fingerprint) pending.current = { body: fingerprint, id: randomUUID() };
      if (editing) await api.send(path + '.editOwn', { ...scope, messageId: editing, body: draft });
      else await api.send(path + '.send', { ...scope, clientId: pending.current.id, body: draft, replyTo: reply });
      pending.current.body = '';
      type(previous => previous === draft ? '' : previous);
      edit(''); setReply(undefined); await load();
    }, false)}>{editing ? 'Save message' : 'Send'}</Action>
  </>;
}
