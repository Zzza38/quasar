import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { Action, Card, Choices, Field, Row, s } from './ui';
import type { Props } from './Screens';
import { origin, type Entity, type Task } from './api';

type Announcement = { id: number; title: string; body: string; authorName: string; dismissed: boolean };
export function Announcements({ api, run }: Props) {
  const [items, show] = useState<Announcement[]>([]);
  const [before, more] = useState<number | null>();
  const load = async (cursor?: number) => {
    const page = await api.read<{ items: Announcement[]; nextBefore: number | null }>('announcements.list', { before: cursor });
    show(previous => cursor ? [...previous, ...page.items] : page.items);
    more(page.nextBefore);
  };
  useEffect(() => { void run(load, false); }, []);
  return <>
    {!items.length && <Text style={s.meta}>No announcements.</Text>}
    {items.map(a => <Card key={a.id}><Text style={s.value}>{a.title}</Text><Text style={s.small}>{a.authorName}</Text>
      <Text style={s.meta}>{a.body}</Text>
      {!a.dismissed && <Action onPress={() => run(async () => { await api.send('announcements.dismiss', { id: a.id }); await load(); }, false)}>Dismiss</Action>}
    </Card>)}
    {!!before && <Action onPress={() => run(() => load(before), false)}>Older announcements</Action>}
  </>;
}

type SetData = { cards: { id: string; front: string; back: string }[]; progress: { known: string[] };
  quiz: { id: string; question: string; choices: string[]; answer: number; explanation: string }[] };
type Block = { id: string; title: string; date: string; start: string; end: string; status: string };
type Summary = { enabled: boolean; sections?: Record<string, boolean>; views?: number };
type Suggestion = { id: string; classId: string | null; priority: 'low'|'normal'|'high'; reason: string };

export function Tools({ w, api, run }: Props) {
  const [task, select] = useState<Entity<Task>>();
  const [material, write] = useState('');
  const [set, show] = useState<SetData | null>();
  const [flipped, flip] = useState('');
  const [answers, answer] = useState<Record<string, number>>({});
  const [blocks, plan] = useState<Block[]>();
  const [summary, share] = useState<Summary>();
  const [link, reveal] = useState('');
  const [suggestions, suggest] = useState<Suggestion[]>([]);
  const [provider, choose] = useState('openai');
  const [key, paste] = useState('');
  const [model, change] = useState('');
  const tasks = w.tasks.filter(t => !t.data.completed);
  const readPlan = async () => plan((await api.read<{ blocks: Block[] }>('plan.get')).blocks);
  const readSummary = async () => share(await api.read('parentSummary.status'));
  const taskId = task?.id;
  const known = set?.progress.known ?? [];
  const progress = (ids: string[], score?: { right: number; total: number }) => run(async () => {
    await api.send('study.progress', { taskId, known: ids, score });
    if (set) show({ ...set, progress: { known: ids } });
  }, false);
  if (task) return <>
    <Action onPress={() => { select(undefined); show(null); write(''); answer({}); }}>Back to tools</Action>
    <Text style={s.value}>{task.data.title}</Text>
    <Field label="Study material" value={material} change={write} multiline />
    <Action onPress={() => run(async () => { show(await api.send('study.create', { taskId, text: material })); answer({}); }, false)}>Generate {set ? 'replacement ' : ''}cards and quiz with AI</Action>
    {set?.cards.map(c => <Card key={c.id}>
      <Action onPress={() => flip(flipped === c.id ? '' : c.id)}>{flipped === c.id ? c.back : c.front}</Action>
      <Action active={known.includes(c.id)} onPress={() => progress(known.includes(c.id) ? known.filter(id => id !== c.id) : [...known,c.id])}>I know this</Action>
    </Card>)}
    {set?.quiz.map(q => <Card key={q.id}><Text style={s.bold}>{q.question}</Text>
      {q.choices.map((choice,i) => <Action key={i} active={answers[q.id] === i} onPress={() => answer({ ...answers, [q.id]: i })}>{choice}</Action>)}
      {answers[q.id] !== undefined && <Text style={s.meta}>{answers[q.id] === q.answer ? 'Correct. ' : 'Try again. '}{q.explanation}</Text>}
    </Card>)}
    {set && <>
      <Action disabled={!set.quiz.length || Object.keys(answers).length !== set.quiz.length} onPress={() => progress(known, { right: set.quiz.filter(q => q.answer === answers[q.id]).length, total: set.quiz.length })}>Save score</Action>
      <Action danger onPress={() => run(async () => { await api.send('study.remove', { taskId }); show(null); }, false)}>Delete study set</Action>
    </>}
  </>;
  return <>
    <Text style={s.meta}>AI requests send the selected material to your configured provider.</Text>
    <Row><Action onPress={() => run(readPlan, false)}>My week</Action>
      <Action onPress={() => run(async () => plan((await api.send<{ blocks: Block[] }>('plan.make')).blocks), false)}>Generate a new plan</Action></Row>
    {blocks?.map(b => <Card key={b.id}><Text style={s.bold}>{b.title}</Text><Text style={s.meta}>{b.date} · {b.start} to {b.end}</Text>
      <Choices options={['planned','done','skipped']} value={b.status} change={status => run(async () => { await api.send('plan.mark', { blockId: b.id, status }); await readPlan(); }, false)} />
    </Card>)}
    <Action disabled={!tasks.length} onPress={() => run(async () => suggest((await api.send<{ suggestions: Suggestion[] }>('ai.sort', {
      tasks: tasks.slice(0,40).map(t => ({ ...t.data, id: t.id, priority: t.data.priority ?? null })),
    })).suggestions), false)}>Suggest classes and priorities for open tasks</Action>
    {suggestions.map(item => {
      const t = tasks.find(t => t.id === item.id);
      return t && <Card key={item.id}><Text style={s.bold}>{t.data.title}</Text><Text style={s.meta}>{item.reason}</Text>
        <Action onPress={() => run(async () => {
          await api.save(t, { ...t.data, priority: item.priority, classId: item.classId });
          suggest(suggestions.filter(v => v !== item));
        })}>Apply {item.priority} · {w.personal.classes.find(c => c.id === item.classId)?.name ?? 'No class'}</Action>
      </Card>;
    })}
    <Text style={s.value}>Study sets</Text>
    {tasks.map(t => <Action key={t.id} onPress={() => run(async () => {
      show((await api.read<{ set: SetData | null }>('study.get', { taskId: t.id })).set); select(t);
    }, false)}>{t.data.title}</Action>)}
    <Card><Action onPress={() => run(readSummary, false)}>Weekly parent summary</Action>
      {summary && <>
        <Text style={s.meta}>Anyone with the link can see the selected sections. A new link disables the previous one.</Text>
        {summary.enabled && Object.entries(summary.sections ?? {}).map(([id,v]) =>
          <Action key={id} active={v} onPress={() => run(async () => { await api.send('parentSummary.setSections', { sections: { ...summary.sections, [id]: !v } }); await readSummary(); }, false)}>{id}</Action>)}
        <Action onPress={() => run(async () => {
          const result = await api.send<{ token: string; status: Summary }>(summary.enabled ? 'parentSummary.regenerate' : 'parentSummary.enable');
          share(result.status); reveal(origin + '/summary/' + result.token);
        }, false)}>{summary.enabled ? 'Replace private link' : 'Create private link for this week’s tasks'}</Action>
        {!!link && <Text selectable style={s.meta}>{link}</Text>}
        {summary.enabled && <Action danger onPress={() => run(async () => { await api.send('parentSummary.disable'); reveal(''); await readSummary(); }, false)}>Stop sharing</Action>}
      </>}
    </Card>
    <Card><Text style={s.value}>AI provider</Text>
      <Choices options={['openai','openrouter','deepseek','anthropic','google']} value={provider} change={choose} />
      <Field label="Model (optional)" value={model} change={change} />
      <Field label="Provider key" secret value={key} change={paste} />
      <Action disabled={!key} onPress={() => run(async () => { await api.send('ai.setKey', { provider, key, model }); paste(''); }, false)}>Save provider key</Action>
      <Action danger onPress={() => run(() => api.send('ai.removeKey'), false)}>Remove saved key</Action>
    </Card>
  </>;
}
