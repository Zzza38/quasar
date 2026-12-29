import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, AppState, RefreshControl, KeyboardAvoidingView, Text, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useFonts } from 'expo-font';
import { Manrope_500Medium } from '@expo-google-fonts/manrope/500Medium';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';
import { Manrope_800ExtraBold } from '@expo-google-fonts/manrope/800ExtraBold';
import BookOpen from 'lucide-react-native/icons/book-open';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Clock from 'lucide-react-native/icons/clock';
import { client, remember, request, restore, SignedOut, type Day, type Workspace } from './api';
import { Screens, type Screen } from './Screens';
import { SignIn } from './SignIn';
import House from 'lucide-react-native/icons/house';
import Layers from 'lucide-react-native/icons/layers';
import ListChecks from 'lucide-react-native/icons/list-checks';
import Users from 'lucide-react-native/icons/users';
import Svg, { Circle, Path } from 'react-native-svg';
import { useLiveActivity, endLiveActivity } from './LiveButton';
import { useFollowingDay } from './useFollowingDay';
import { atTime, day as sample } from './demo';
import { nowSplit, type NowCardStyle } from './generated/now-split';
import { SplitCard } from './SplitCard';
import { periodColor as color, periodDetail as detail, periodName as name, periodRoom as room, PeriodSheet, Timeline, type Selection } from './Periods';
import { formatMinutes, formatRange, formatSeconds, formatTime } from './generated/period-format';
import { heroBase } from './generated/color';

import { ink, muted, accent, s, Action, Field } from './ui';

const initial = sample ? Date.parse(sample.periods[0].startAt) + 23 * 60000 : 0;
const tabs = [
  ['Schedule', CalendarDays], ['Tasks', ListChecks], ['Today', House], ['Classes', BookOpen], ['People', Users],
] as const;

function Brand() {
  return <Svg width={28} height={28} viewBox="0 0 64 64">
    <Circle cx={30} cy={30} r={21} fill="none" stroke={ink} strokeWidth={9.5} />
    <Path d="M42 42 L54.5 54.5" stroke={ink} strokeWidth={9.5} strokeLinecap="round" />
    <Path d="M30 16.5 C31.4 25.8 34.2 28.6 43.5 30 C34.2 31.4 31.4 34.2 30 43.5 C28.6 34.2 25.8 31.4 16.5 30 C25.8 28.6 28.6 25.8 30 16.5 Z" fill="#4f46e5" />
  </Svg>;
}

type FollowingDay = ReturnType<typeof useFollowingDay>;

function livePayload(day: Day, offset: number, isSample: boolean, upcomingLabel?: string, following?: FollowingDay) {
  // Keep school-local labels, but anchor the demo's countdown to the real clock.
  const periods = day.periods.map(p => ({
    title: Array.from(name(p)).slice(0, 80).join(''),
    room: Array.from(room(p)).slice(0, 48).join(''),
    color: heroBase(color(p)),
    start: (Date.parse(p.startAt) - offset) / 1000,
    end: (Date.parse(p.endAt) - offset) / 1000,
    startsAt: formatTime(p.start),
    endsAt: formatTime(p.end),
  }));
  const nextDay = following && {
    dateLabel: following.dateLabel,
    title: Array.from(name(following.first)).slice(0, 80).join(''),
    room: Array.from(room(following.first)).slice(0, 48).join(''),
    start: Date.parse(following.first.startAt) / 1000,
    startsAt: formatTime(following.first.start),
  };
  return JSON.stringify({ sample: isSample, periods, upcomingLabel: upcomingLabel?.replace(/, \d{4}$/, ''), nextDay });
}

function NowCard({ now, day, style, future, following, children }: {
  now: number; day: Day; style: NowCardStyle; future: boolean; following?: FollowingDay; children: React.ReactNode;
}) {
  const [seconds, setSeconds] = useState(false);
  const current = atTime(now, day);
  if (!current && following && Date.parse(following.first.startAt) > now) {
    // The full next day may still be loading or the phone may be offline.
    const { first, dateLabel } = following;
    return <View style={{ backgroundColor: heroBase(color(first)), borderRadius: 24, padding: 20, gap: 8 }}>
      <Text style={s.label}>NEXT SCHOOL DAY</Text>
      <Text style={s.lesson}>{name(first)}</Text>
      <Text style={s.meta}>{[dateLabel + ' at ' + formatTime(first.start), room(first)].filter(Boolean).join(' · ')}</Text>
    </View>;
  }
  if (!current) return <Text style={s.heading}>School's out</Text>;
  const { period, active, index, minutes, progress } = current;
  const next = day.periods[index + 1];
  const target = Date.parse(active ? period.endAt : period.startAt);
  const from = active ? period : day.periods[index - 1];
  const upcoming = active ? next : period;
  const split = style === 'split' && !future && from && upcoming ? nowSplit({
    start: Date.parse(from.startAt), end: Date.parse(from.endAt), nextStart: Date.parse(upcoming.startAt), now,
  }) : null;
  if (split) return <View style={{ borderRadius: 24, overflow: 'hidden' }}>
    <SplitCard current={active ? period : undefined} next={upcoming} split={split} now={now} />
    {children}
  </View>;
  return <View style={{ borderRadius: 24, overflow: 'hidden' }}>
    <View style={{ backgroundColor: heroBase(color(period)) }}>
      <LinearGradient colors={['#ffffff0a', '#0b102038']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ padding: 20, gap: 8 }}>
        <Text style={s.label}>{active ? 'RIGHT NOW' : 'UP NEXT'}</Text>
        <Text style={s.lesson}>{name(period)}</Text>
        <Text style={s.meta}>{[formatRange(period.start, period.end), detail(period)].filter(Boolean).join('  ·  ')}</Text>
        {future || (!active && minutes >= 720) ?
          <Text style={s.bold}>{future ? day.dateLabel : 'Today'} at {formatTime(period.start)}</Text> :
          <Pressable accessibilityRole="button" accessibilityLabel="Toggle countdown precision" onPress={() => setSeconds(!seconds)}
            style={[s.row, { alignItems: 'baseline', flexWrap: 'wrap', marginTop: 8 }]}>
            <Text style={s.label}>{active ? 'ENDS IN' : 'STARTS IN'}</Text>
            <Text style={[s.lesson, { fontSize: 30 }]}>{seconds ? formatSeconds(Math.ceil((target - now) / 1000)) : formatMinutes(minutes)}</Text>
          </Pressable>}
        {active && <View style={s.track}><View style={[s.fill, { width: `${progress * 100}%` }]} /></View>}
        {style !== 'block' && next && <Text style={s.meta}>→ Then <Text style={s.bold}>{name(next)}</Text> at {formatTime(next.start)}</Text>}
        {active && !next && <Text style={s.meta}>Last period of the day</Text>}
      </LinearGradient>
    </View>
    {style === 'block' && next && <View style={[s.next, { backgroundColor: heroBase(color(next)) }]}>
      <View style={s.row}>
        <Text style={s.label}>{active ? 'NEXT' : 'THEN'}</Text>
        <Text style={[s.bold, { flex: 1 }]}>{name(next)}</Text>
        <Text style={s.bold}>{formatTime(next.start)}</Text>
      </View>
      {(!!room(next) || !!next.class?.teacher) && <Text style={[s.meta, { fontSize: 13 }]}>
        {[room(next), next.class?.teacher].filter(Boolean).join(' · ')}
      </Text>}
    </View>}
    {children}
  </View>;
}

export default function App() {
  return <SafeAreaProvider initialMetrics={initialWindowMetrics}><Today /></SafeAreaProvider>;
}

function Today() {
  const insets = useSafeAreaInsets();
  const compact = Platform.OS === 'ios' && insets.top >= 40;
  const [loaded, error] = useFonts({ Medium: Manrope_500Medium, Bold: Manrope_700Bold, Extra: Manrope_800ExtraBold });
  const [fontTimeout, setFontTimeout] = useState(false);
  useEffect(() => {
    if (loaded || error) return;
    const timer = setTimeout(() => setFontTimeout(true), 2000);
    return () => clearTimeout(timer);
  }, [loaded, error]);
  const [offset, setOffset] = useState(() => initial - Date.now());
  const [clock, setClock] = useState(Date.now);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [timelineY, setTimelineY] = useState(0);
  const [restoring, setRestoring] = useState(true);
  const [token, setToken] = useState('');
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [screen, setScreen] = useState<Screen>('Today');
  const showClock = !!workspace || (!!sample && screen !== 'Sign in');
  useEffect(() => {
    if (!showClock) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [showClock]);
  const [selection, setSelection] = useState<Selection>();
  const [adjustment, setAdjustment] = useState<{ date: string; key: number }>();
  const [busy, setBusy] = useState(false);
  const [errorText, setError] = useState('');
  const [date, setDate] = useState('');
  const loading = useRef(false);
  const [quickTask, setQuickTask] = useState('');
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const open = (next: Screen) => {
    setError('');
    setSelection(undefined);
    setAdjustment(undefined);
    setScreen(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  const clear = async () => {
    generation.current++;
    setToken('');
    setQuickTask('');
    setNotice('');
    setWorkspace(null);
    setDate('');
    open('Sign in');
    await Promise.all([remember(null), endLiveActivity()]);
  };
  async function load(key: string, selected: string, version: number) {
    const result = await request<Workspace>(key, { action: 'workspace', date: selected || undefined });
    if (version === generation.current) {
      setWorkspace(result);
      setDate(selected);
    }
  }
  async function run(job: () => Promise<unknown>, refresh = true, quiet = false) {
    if (loading.current) {
      if (!quiet) setError('Still saving. Try again in a moment.');
      return;
    }
    const version = ++generation.current;
    if (!quiet) { loading.current = true; setError(''); setBusy(true); }
    try {
      await job();
      if (refresh && token && version === generation.current) await load(token, date, version);
    } catch (e) {
      if (version !== generation.current) return;
      if (e instanceof SignedOut) await clear();
      if (!quiet || e instanceof SignedOut) setError(e instanceof Error ? e.message : 'Unable to connect to Quasar.');
    } finally {
      if (!quiet) { loading.current = false; setBusy(false); }
    }
  }
  async function connect(key: string) {
    setToken(key);
    await load(key, '', generation.current);
    open('Today');
  }
  const selectPeriod = (choice: Selection) => {
    setError('');
    setSelection(choice);
  };
  const showSchedule = (target: Day, edit = false) => run(async () => {
    const selected = target.date === workspace?.today.date ? '' : target.date;
    if (selected !== date) await load(token, selected, generation.current);
    open('Schedule');
    if (edit) setAdjustment({ date: target.date, key: generation.current });
  }, false);
  useEffect(() => { void run(async () => {
    const key = await restore();
    if (key) { open('Sign in'); await connect(key); }
  }, false).finally(() => setRestoring(false)); }, []);
  useEffect(() => {
    if (!token || !workspace) return;
    const refresh = () => { if (AppState.currentState === 'active') void run(async () => {}, true, true); };
    const subscription = AppState.addEventListener('change', refresh);
    const timer = setInterval(refresh, 60000);
    return () => { clearInterval(timer); subscription.remove(); };
  }, [token, date, !!workspace]);
  const now = clock + (workspace ? 0 : offset);
  const day = workspace?.upcoming ?? workspace?.today ?? sample;
  const current = day ? atTime(now, day) : null;
  const following = useFollowingDay(token, workspace);
  const finishedToday = !!workspace?.today.periods.length && !workspace.upcoming && !current;
  useEffect(() => {
    // Ask for the full next day at the bell instead of waiting for the minute poll.
    if (finishedToday && token) void run(async () => {}, true, true);
  }, [finishedToday, token]);
  const payload = useMemo(() => {
    if (Platform.OS !== 'ios' || restoring || (token && !workspace)) return undefined;
    if (!day || (!current && !following)) return null;
    return livePayload(day, workspace ? 0 : offset, !workspace, workspace?.upcoming?.dateLabel, following);
  }, [restoring, token, workspace, day, offset, !!current, following]);
  const activity = useLiveActivity(payload, current?.active ? current.period.endAt : current?.period.startAt, !current || !!workspace?.upcoming);
  const tasks = workspace?.tasks.filter(e => !e.data.completed) ?? [];
  const overdue = tasks.filter(({ data: t }) => t.dueDate && workspace && (t.dueDate < workspace.today.date || (t.dueDate === workspace.today.date && t.dueTime && t.dueTime < workspace.localTime)));
  const due = tasks.filter(e => e.data.dueDate === workspace?.today.date);
  const periodsLeft = day && current && !workspace?.upcoming ? day.periods.length - current.index : 0;
  const hour = Number(workspace?.localTime.slice(0, 2) ?? 8);
  const api = client(token, workspace?.user.id ?? '');
  const jump = (timestamp: number) => {
    const time = Date.now();
    setClock(time);
    setOffset(timestamp - time);
    scroll.current?.scrollTo({ y: 0 });
  };
  if (restoring || (!loaded && !error && !fontTimeout)) {
    return <View style={{ flex: 1, backgroundColor: '#0b0d12', justifyContent: 'center', alignItems: 'center' }}>
      <Text style={{ color: ink }}>Quasar</Text>
    </View>;
  }
  if (!day || screen === 'Sign in' || (token && !workspace)) {
    return <SignIn busy={busy} error={errorText} clearError={() => setError('')} reconnect={!!token}
      run={job => { void run(job, false); }} retry={() => run(() => connect(token), false)}
      forget={() => run(clear, false)} sample={sample ? () => open('Today') : undefined}
      accept={async key => {
        await endLiveActivity();
        try { await remember(key); }
        catch { setNotice('Secure storage is unavailable. You’ll need to sign in again next launch.'); }
        await connect(key);
      }} />;
  }
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: '#0b0d12' }}>
      <View style={[s.row, s.header, Platform.OS === 'android' && { paddingTop: insets.top, height: 56 + insets.top }, compact && { height: Math.max(insets.top, 52), paddingHorizontal: 30 }]}>
        <Pressable style={[s.row, { flex: 1 }]} accessibilityRole="button" accessibilityLabel="Quasar" onPress={() => open('Today')}>
          <Brand />{!compact && <Text style={[s.bold, { fontSize: 16 }]}>Quasar</Text>}
        </Pressable>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => open(workspace ? 'Account' : 'Sign in')}>
          <Text style={[s.bold, { color: accent }]}>{workspace ? 'Account' : 'Sign in'}</Text>
        </Pressable>
      </View>
      <KeyboardAvoidingView aria-hidden={!!selection} style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {!!notice && <Pressable onPress={() => setNotice('')}><Text style={[s.meta, { padding: 12 }]}>{notice}</Text></Pressable>}
      {!!errorText && !selection && <Pressable onPress={() => setError('')}><Text accessibilityRole="alert" style={[s.meta, { color: '#fca5a5', padding: 12 }]}>{errorText}</Text></Pressable>}
      <ScrollView ref={scroll} contentContainerStyle={s.page} keyboardShouldPersistTaps="handled"
        refreshControl={workspace ? <RefreshControl refreshing={busy} onRefresh={() => run(async () => {})} tintColor={accent} /> : undefined}>
        {workspace && screen !== 'Today' ?
          <Screens key={screen + (adjustment?.key ?? '')} screen={screen} w={workspace} api={api} run={run} busy={busy} open={open}
            selectPeriod={selectPeriod} adjustDate={adjustment?.date}
            selectDay={value => run(() => load(token, value, generation.current), false)}
            logout={() => run(async () => { await request(token, { action: 'logout' }); await clear(); }, false)} />
        : <>
        <View style={{ gap: 5 }}>
          <Text style={[s.label, { color: muted }]}>{workspace ? workspace.today.dateLabel.toUpperCase() : "SAMPLE DAY · " + day.dateLabel.toUpperCase()}</Text>
          <Text style={s.heading}>Good {hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, {workspace?.user.displayName || (workspace ? 'there' : 'Alex')}</Text>
          <View style={[s.row, s.chip]}><Layers size={14} color={accent} /><Text style={[s.small, { color: accent }]}>{workspace?.upcoming ? 'Next: ' : ''}{day.closed ? 'No school today' : day.cycleDayLabel}</Text></View>
        </View>
        <NowCard now={now} day={day} future={!!workspace?.upcoming} following={following}
          style={workspace?.user.nowCard ?? (workspace?.user.nowSplit ? 'split' : 'block')}>{activity}</NowCard>
        {workspace && !workspace.school && <Action onPress={() => open('School')}>Choose your school</Action>}
        <View style={[s.row, { gap: 12 }]}>
          <Pressable onPress={() => open(workspace ? 'Tasks' : 'Sign in')} style={[s.row, s.card, s.stat]}>
            <View style={[s.icon, { backgroundColor: overdue.length ? '#451a22' : due.length ? '#0f3a44' : '#0f2a1b' }]}><ListChecks size={17} color={overdue.length ? '#fca5a5' : due.length ? accent : '#4ade80'} /></View>
            <View><Text style={s.value}>{overdue.length || due.length}</Text><Text style={s.small}>{overdue.length ? 'overdue' : 'due today'}</Text></View>
          </Pressable>
          <Pressable onPress={() => workspace ? showSchedule(workspace.today) : scroll.current?.scrollTo({ y: timelineY })} style={[s.row, s.card, s.stat]}>
            <View style={s.icon}><Clock size={17} color={accent} /></View>
            <View style={{ flexShrink: 1 }}><Text style={s.value}>{periodsLeft}</Text>
              <Text style={s.small}>{periodsLeft === 1 ? 'period left' : 'periods left'}</Text></View>
          </Pressable>
        </View>
        <View style={[s.card, { padding: 14, gap: 6 }]} onLayout={e => setTimelineY(e.nativeEvent.layout.y)}>
          <View style={s.row}>
            <Text style={[s.bold, { flex: 1, fontSize: 19 }]}>{workspace?.upcoming ? day.dateLabel : 'Today'}</Text>
            <Pressable accessibilityRole="button" hitSlop={10} onPress={() => workspace ? showSchedule(day) : jump(initial)}><Text style={[s.small, { color: accent }]}>{workspace ? 'Full schedule' : 'Reset demo'}</Text></Pressable>
          </View>
          <Text style={s.small}>{day.periods.length ? day.periods.length + ' periods · ' + formatRange(day.periods[0].start, day.periods[day.periods.length - 1].end) : 'No periods scheduled'}</Text>
          <Timeline day={day} now={now} select={selectPeriod} jump={workspace ? undefined : jump} />
          {!workspace && <Text style={s.small}>Tap a period to jump to its start.</Text>}
        </View>
        {workspace && <>
          <Action onPress={() => open('Tasks')}>{tasks.length} open tasks</Action>
          {[...overdue, ...due.filter(t => !overdue.includes(t))].slice(0, 6).map(t =>
            <Action key={t.id} disabled={busy} onPress={() => run(() => api.save(t, { ...t.data, completed: true }))}>○ {t.data.title}</Action>)}
          <Field label="Quick add" value={quickTask} change={setQuickTask} />
          <Action disabled={busy || !quickTask.trim()} onPress={() => run(async () => {
            await api.save(null, { title: quickTask, notes: '', completed: false, dueDate: null, dueTime: null,
              classId: current?.active ? current.period.class?.id ?? null : null });
            setQuickTask(v => v === quickTask ? '' : v);
          })}>Add task</Action>
        </>}
        </>}
      </ScrollView>
      </KeyboardAvoidingView>
      {workspace && selection && <PeriodSheet {...selection} w={workspace} api={api} run={run} busy={busy}
        open={open} error={errorText} close={() => { setSelection(undefined); setError(''); }}
        adjust={() => showSchedule(selection.day, true)} />}
      <View style={[s.row, s.card, s.dock]}>
        {tabs.map(([label, Icon]) => {
          const home = label === 'Today';
          const selected = label === screen;
          return <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected }}
            onPress={() => {
              if (workspace || home) open(label);
              else if (label === 'Schedule' && screen === 'Today') scroll.current?.scrollTo({ y: timelineY });
              else open('Sign in');
            }} style={s.tab}>
            <View style={home ? s.home : undefined}><Icon size={22} color={selected ? accent : muted} /></View>
            <Text style={[s.small, { fontSize: 10.5, color: selected ? accent : muted }]}>{label}</Text>
          </Pressable>;
        })}
      </View>
    </SafeAreaView>;
}
