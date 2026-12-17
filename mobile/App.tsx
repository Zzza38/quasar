import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useFonts } from 'expo-font';
import { Manrope_500Medium } from '@expo-google-fonts/manrope/500Medium';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';
import { Manrope_800ExtraBold } from '@expo-google-fonts/manrope/800ExtraBold';
import BookOpen from 'lucide-react-native/icons/book-open';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Clock from 'lucide-react-native/icons/clock';
import CloudOff from 'lucide-react-native/icons/cloud-off';
import House from 'lucide-react-native/icons/house';
import Layers from 'lucide-react-native/icons/layers';
import ListChecks from 'lucide-react-native/icons/list-checks';
import Users from 'lucide-react-native/icons/users';
import Svg, { Circle, Path } from 'react-native-svg';
import { atTime, day } from './demo';
import { classColor, formatDate, formatMinutes, formatRange, formatRoom, formatSeconds, formatTime } from './generated/format';
import { heroBase } from './generated/color';
import type { ResolvedPeriod } from './generated/schedule';

const initial = Date.parse(day.periods[0].startAt) + 23 * 60000;
const name = (p: ResolvedPeriod) => p.class?.name ?? p.label;
const room = (p: ResolvedPeriod) => formatRoom(p.class?.room ?? '');
const color = (p: ResolvedPeriod) => classColor(p.class?.id, p.kind, p.class?.color).dot;
const detail = (p: ResolvedPeriod) => [p.class && p.label, room(p), p.class?.teacher].filter(Boolean).join(' · ');
const date = formatDate(day.date, { weekday: 'long', year: true });
const ink = '#eceff5', muted = '#9ba4b5', accent = '#a5f3fc', soft = '#0f3a44';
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

function NowCard({ now }: { now: number }) {
  const [seconds, setSeconds] = useState(false);
  const current = atTime(now);
  if (!current) return <Text style={s.heading}>School's out</Text>;
  const { period, active, index, minutes, progress } = current;
  const next = day.periods[index + 1];
  const target = Date.parse(active ? period.endAt : period.startAt);
  return <View style={{ borderRadius: 24, overflow: 'hidden' }}>
    <View style={{ backgroundColor: heroBase(color(period)) }}>
      <LinearGradient colors={['#ffffff0a', '#0b102038']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ padding: 20, gap: 8 }}>
        <Text style={s.label}>{active ? 'RIGHT NOW' : 'UP NEXT'}</Text>
        <Text style={s.lesson}>{name(period)}</Text>
        <Text style={s.meta}>{[formatRange(period.start, period.end), detail(period)].filter(Boolean).join('  ·  ')}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Toggle countdown precision" onPress={() => setSeconds(!seconds)}
          style={[s.row, { alignItems: 'baseline', marginTop: 8 }]}>
          <Text style={s.label}>{active ? 'ENDS IN' : 'STARTS IN'}</Text>
          <Text style={[s.lesson, { fontSize: 30 }]}>{seconds ? formatSeconds(Math.ceil((target - now) / 1000)) : formatMinutes(minutes)}</Text>
        </Pressable>
        {active && <View style={s.track}><View style={[s.fill, { width: `${progress * 100}%` }]} /></View>}
      </LinearGradient>
    </View>
    {next && <View style={[s.next, { backgroundColor: heroBase(color(next)) }]}>
      <View style={s.row}>
        <Text style={s.label}>{active ? 'NEXT' : 'THEN'}</Text>
        <Text style={[s.bold, { flex: 1 }]}>{name(next)}</Text>
        <Text style={s.bold}>{formatTime(next.start)}</Text>
      </View>
      {!!room(next) && <Text style={[s.meta, { fontSize: 13 }]}>{room(next)}</Text>}
    </View>}
  </View>;
}

export default function App() {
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
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const now = clock + offset;
  const current = atTime(now);
  const jump = (timestamp: number) => {
    const time = Date.now();
    setClock(time);
    setOffset(timestamp - time);
    scroll.current?.scrollTo({ y: 0 });
  };
  if (!loaded && !error && !fontTimeout) {
    return <View style={{ flex: 1, backgroundColor: '#0b0d12', justifyContent: 'center', alignItems: 'center' }}>
      <Text style={{ color: ink }}>Quasar</Text>
    </View>;
  }
  return <SafeAreaProvider initialMetrics={initialWindowMetrics}>
    <SafeAreaView style={{ flex: 1, backgroundColor: '#0b0d12' }}>
      <StatusBar barStyle="light-content" />
      <View style={[s.row, s.header]}>
        <Brand /><Text style={[s.bold, { flex: 1, fontSize: 16 }]}>Quasar</Text>
        <CloudOff size={17} color={muted} /><Text style={s.small}>Sample day</Text>
      </View>
      <ScrollView ref={scroll} contentContainerStyle={s.page}>
        <View style={{ gap: 5 }}>
          <Text style={[s.label, { color: muted }]}>{date.toUpperCase()}</Text>
          <Text style={s.heading}>Good morning, Alex</Text>
          <View style={[s.row, s.chip]}><Layers size={14} color={accent} /><Text style={[s.small, { color: accent }]}>{day.cycleDayLabel}</Text></View>
        </View>
        <NowCard now={now} />
        <View style={[s.row, { gap: 12 }]}>
          <View style={[s.row, s.card, s.stat]}>
            <View style={[s.icon, { backgroundColor: '#0f2a1b' }]}><ListChecks size={17} color="#4ade80" /></View>
            <View><Text style={s.value}>0</Text><Text style={s.small}>due today</Text></View>
          </View>
          <View style={[s.row, s.card, s.stat]}>
            <View style={s.icon}><Clock size={17} color={accent} /></View>
            <View style={{ flexShrink: 1 }}><Text style={s.value}>{current ? day.periods.length - current.index : 0}</Text>
              <Text style={s.small}>{current?.index === day.periods.length - 1 ? 'period left' : 'periods left'}</Text></View>
          </View>
        </View>
        <View style={[s.card, { padding: 14, gap: 6 }]} onLayout={e => setTimelineY(e.nativeEvent.layout.y)}>
          <View style={s.row}>
            <Text style={[s.bold, { flex: 1, fontSize: 19 }]}>Today</Text>
            <Pressable accessibilityRole="button" hitSlop={10} onPress={() => jump(initial)}><Text style={[s.small, { color: accent }]}>Reset demo</Text></Pressable>
          </View>
          <Text style={s.small}>{day.periods.length} periods · {formatRange(day.periods[0].start, day.periods[day.periods.length - 1].end)}</Text>
          {day.periods.map((p, i) => {
            const selected = current?.active && current.index === i;
            return <Pressable key={p.slotId} accessibilityRole="button" accessibilityLabel={'Jump to ' + name(p)}
              onPress={() => jump(Date.parse(p.startAt))} style={[s.row, s.period, selected && s.selected]}>
              <View style={{ width: 64 }}><Text style={[s.small, { color: selected ? '#fcd34d' : ink, fontFamily: 'Bold' }]}>{formatTime(p.start)}</Text><Text style={s.small}>{formatTime(p.end)}</Text></View>
              <View style={{ width: 6, borderRadius: 3, alignSelf: 'stretch', backgroundColor: color(p), opacity: now >= Date.parse(p.endAt) ? 0.4 : 1 }} />
              <View style={{ flex: 1 }}><View style={s.row}><Text style={s.bold}>{name(p)}</Text>{selected && <Text style={s.now}>Now</Text>}</View>
                {!!detail(p) && <Text style={s.small}>{detail(p)}</Text>}</View>
            </Pressable>;
          })}
          <Text style={s.small}>Tap a period to jump to its start.</Text>
        </View>
      </ScrollView>
      <View style={[s.row, s.card, s.dock]}>
        {tabs.map(([label, Icon]) => {
          const home = label === 'Today';
          const enabled = home || label === 'Schedule';
          return <Pressable key={label} accessibilityRole="button" disabled={!enabled} accessibilityState={{ disabled: !enabled }}
            onPress={() => scroll.current?.scrollTo({ y: home ? 0 : timelineY })} style={s.tab}>
            <View style={home ? s.home : undefined}><Icon size={22} color={home ? accent : muted} /></View>
            <Text style={[s.small, { fontSize: 10.5, color: home ? accent : muted }]}>{label}</Text>
          </Pressable>;
        })}
      </View>
    </SafeAreaView>
  </SafeAreaProvider>;
}

const s = StyleSheet.create({
  header: { height: 56, paddingHorizontal: 16, borderBottomWidth: 1, borderColor: '#242934' },
  page: { paddingHorizontal: 16, paddingVertical: 20, paddingBottom: 44, gap: 20, maxWidth: 620, alignSelf: 'center', width: '100%' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  label: { color: 'white', fontFamily: 'Bold', fontSize: 11, letterSpacing: 1.5 },
  bold: { fontFamily: 'Extra', color: ink, fontSize: 15 },
  small: { color: muted, fontSize: 12, fontFamily: 'Medium', lineHeight: 18 },
  meta: { color: 'white', fontSize: 14, fontFamily: 'Medium', lineHeight: 21 },
  heading: { fontFamily: 'Extra', fontSize: 30, letterSpacing: -1, color: ink },
  chip: { backgroundColor: soft, alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 20, gap: 5 },
  lesson: { fontFamily: 'Extra', color: 'white', fontSize: 34, lineHeight: 38, letterSpacing: -1 },
  track: { height: 8, backgroundColor: '#ffffff33', borderRadius: 4, marginTop: 12, overflow: 'hidden' },
  fill: { height: 8, backgroundColor: 'white' },
  next: { gap: 4, paddingHorizontal: 20, paddingVertical: 13, borderTopWidth: 1, borderColor: '#ffffff33' },
  card: { backgroundColor: '#13161d', borderWidth: 1, borderColor: '#242934', borderRadius: 16 },
  stat: { flex: 1, paddingHorizontal: 12, paddingVertical: 12 },
  icon: { width: 36, height: 36, borderRadius: 12, backgroundColor: soft, alignItems: 'center', justifyContent: 'center' },
  value: { color: ink, fontSize: 20, fontFamily: 'Extra' },
  period: { borderRadius: 16, padding: 10, gap: 12, minHeight: 60 },
  selected: { backgroundColor: '#3a2a0d' },
  now: { backgroundColor: '#fcd34d', color: '#3a2a0d', fontFamily: 'Bold', fontSize: 11, borderRadius: 10, paddingHorizontal: 7, paddingVertical: 2 },
  dock: { marginHorizontal: 12, borderRadius: 22, padding: 6, marginBottom: 10, gap: 0 },
  tab: { flex: 1, alignItems: 'center', gap: 3, paddingVertical: 4 },
  home: { marginTop: -26, width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: soft, borderWidth: 1, borderColor: '#2dd4e066' },
});
