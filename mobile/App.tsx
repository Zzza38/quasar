import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { atTime, day } from './demo';

const initial = Date.parse(day.periods[0].startAt) + 23 * 60000;

export default function App() {
  const [offset, setOffset] = useState(() => initial - Date.now());
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const current = atTime(clock + offset);
  const jump = (timestamp: number) => {
    const now = Date.now();
    setClock(now);
    setOffset(timestamp - now);
  };

  return <SafeAreaProvider>
    <SafeAreaView style={{ flex: 1, backgroundColor: '#0b0d12' }}>
      <StatusBar barStyle="light-content" />
      <ScrollView contentContainerStyle={s.page}>
        <View style={s.row}>
          <Image source={require('./generated/icon.png')} style={{ width: 32, height: 32, borderRadius: 9 }} />
          <Text style={s.name}>Quasar</Text>
          <Text style={s.meta}>Sample day</Text>
        </View>
        <Text style={s.heading}>Today</Text>
        <View style={s.card}>
          {current ? <>
            <Text style={s.tag}>{current.active ? 'NOW' : 'UP NEXT'} · {day.cycleDayLabel}</Text>
            <Text style={s.title}>{current.period.class?.name ?? current.period.label}</Text>
            <Text style={s.detail}>{current.period.class?.room ? 'Room ' + current.period.class.room + '   ·   ' : ''}
              {current.minutes} min {current.active ? 'left' : 'until start'}</Text>
            <View style={s.track}><View style={[s.fill, { width: `${current.progress * 100}%` }]} /></View>
          </> : <Text style={s.title}>School's out</Text>}
        </View>
        <View style={s.row}>
          <Text style={s.name}>Schedule</Text>
          <Pressable accessibilityRole="button" hitSlop={12} onPress={() => jump(initial)}>
            <Text style={s.link}>Reset demo</Text>
          </Pressable>
        </View>
        {day.periods.map((period, i) => {
          const selected = current?.index === i;
          return <Pressable key={period.slotId} accessibilityRole="button"
            accessibilityState={{ selected }} onPress={() => jump(Date.parse(period.startAt))}
            style={[s.row, s.period, selected && s.selected]}>
            <Text style={s.time}>{period.start}</Text>
            <Text style={s.name}>{period.class?.name ?? period.label}</Text>
            <Text style={s.meta}>{period.class?.room ?? period.end}</Text>
          </Pressable>;
        })}
        <Text style={s.meta}>Tap a period to jump to its start. This preview uses a simulated school day.</Text>
      </ScrollView>
    </SafeAreaView>
  </SafeAreaProvider>;
}

const s = StyleSheet.create({
  page: { padding: 22, gap: 12, maxWidth: 620, alignSelf: 'center', width: '100%' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  name: { flex: 1, fontSize: 17, fontWeight: '600', color: '#fafafa' },
  meta: { color: '#abb2c7', fontSize: 14, lineHeight: 21 },
  heading: { color: 'white', fontSize: 36, fontWeight: '700', marginTop: 18 },
  card: { backgroundColor: '#4138b9', borderRadius: 24, padding: 24, marginBottom: 18, gap: 8 },
  tag: { color: '#e0e1ff', fontWeight: '700', letterSpacing: 1 },
  title: { color: 'white', fontSize: 31, fontWeight: '700' },
  detail: { color: '#eeeefe', fontSize: 17 },
  track: { backgroundColor: '#6862cc', height: 6, borderRadius: 3, marginTop: 14 },
  fill: { backgroundColor: 'white', height: 6, borderRadius: 3 },
  link: { color: '#b4afff', fontWeight: '600', fontSize: 15 },
  period: { backgroundColor: '#191d28', padding: 17, borderRadius: 16, borderWidth: 1, borderColor: '#262c3a' },
  selected: { borderColor: '#938aff', backgroundColor: '#222044' },
  time: { color: '#cbc7ff', fontVariant: ['tabular-nums'], fontSize: 15 },
});
