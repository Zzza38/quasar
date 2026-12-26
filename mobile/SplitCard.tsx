import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { barTint, heroBase } from './generated/color';
import { formatMinutesInWords, formatRange, formatSeconds, formatTime } from './generated/period-format';
import { type NowSplit } from './generated/now-split';
import type { ResolvedPeriod } from './generated/schedule';
import { s } from './ui';
import { periodColor, periodName, periodRoom } from './Periods';

const height = 320;

function Part({ period, now, size, label, hasBar }: {
  period: ResolvedPeriod; now: number; size: number; label: 'Right now' | 'Next' | 'Up next'; hasBar: boolean;
}) {
  const [precise, setPrecise] = useState(false);
  const current = label === 'Right now';
  const title = periodName(period);
  const room = periodRoom(period);
  const seconds = Math.max(0, Math.ceil((Date.parse(current ? period.endAt : period.startAt) - now) / 1000));
  const remaining = precise ? formatSeconds(seconds) : formatMinutesInWords(Math.ceil(seconds / 60));
  const description = [label, title, room, current ? 'Ends in' : 'Starts in', remaining].filter(Boolean).join(', ');
  const large = size >= 180;
  const compact = size < 92;
  const long = title.length > 14;
  const info = [!current && formatTime(period.start), size < 127 && room].filter(Boolean);
  const meta = [current && formatRange(period.start, period.end), room, period.class?.teacher].filter(Boolean);
  return <LinearGradient colors={[heroBase(periodColor(period)), '#0b102036']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
    style={{ height: size, backgroundColor: heroBase(periodColor(period)), overflow: 'hidden', justifyContent: 'center' }}>
    {size < 40 ? <View accessible accessibilityLabel={description} /> :
      <Pressable accessibilityRole="button" accessibilityLabel={description} accessibilityHint="Toggle countdown precision"
        onPress={() => setPrecise(v => !v)} style={{ paddingLeft: hasBar ? 40 : 20, paddingRight: 18, gap: 6, minHeight: 40, justifyContent: 'center' }}>
        {!compact && <Text numberOfLines={1} style={s.label}>{[label.toUpperCase(), ...info].join(' · ')}</Text>}
        <View style={{ flexDirection: large ? 'column' : 'row', alignItems: large ? 'flex-start' : 'center', gap: large ? 7 : 9 }}>
          <Text numberOfLines={compact ? 1 : 2} adjustsFontSizeToFit minimumFontScale={0.72}
            style={[s.bold, { flexShrink: 1, fontSize: compact ? 15 : large ? (long ? 26 : 34) : (long ? 17 : 24),
              letterSpacing: -0.4, ...(!large && { flex: 1 }) }]}>{title}</Text>
          {compact && !!room && <Text numberOfLines={1} style={[s.meta, { maxWidth: '28%', fontSize: 12 }]}>{room}</Text>}
          {large && meta.length > 0 && <Text numberOfLines={1} style={s.meta}>{meta.join(' · ')}</Text>}
          <View style={{ flexDirection: large || compact ? 'row' : 'column', alignItems: large ? 'baseline' : 'flex-end', gap: large ? 8 : 2 }}>
            {!compact && <Text style={[s.label, { fontSize: 10 }]}>{current ? 'ENDS IN' : 'STARTS IN'}</Text>}
            <Text numberOfLines={1} style={[s.bold, { fontSize: large ? 29 : compact ? 14 : 21, fontVariant: ['tabular-nums'] }]}>
              {compact && !current ? 'in ' : ''}{remaining}
            </Text>
          </View>
        </View>
        {!large && size >= 127 && meta.length > 0 && <Text numberOfLines={1} style={s.meta}>{meta.join(' · ')}</Text>}
      </Pressable>}
  </LinearGradient>;
}

export function SplitCard({ current, next, split, now }: {
  current?: ResolvedPeriod; next: ResolvedPeriod; split: NowSplit; now: number;
}) {
  const gap = height * split.gap / 100;
  const first = current ? Math.max(44, height - gap - height * split.next / 100) : 0;
  return <View style={{ height }}>
    {current && <Part label="Right now" period={current} now={now} size={first} hasBar />}
    {gap > 0 && <View style={{ height: gap, backgroundColor: '#3d4453', justifyContent: 'center', alignItems: 'center' }}>
      {gap >= 28 && <Text style={[s.bold, { fontSize: 12 }]}>{formatMinutesInWords(split.gapMinutes)} {split.gapMinutes > 10 ? 'break' : 'passing'}</Text>}
    </View>}
    <Part label={current ? 'Next' : 'Up next'} period={next} now={now} size={height - gap - first} hasBar={!!current} />
    {current && <View pointerEvents="none" accessibilityRole="progressbar" accessibilityLabel="Period progress"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split.progress)}
      style={{ position: 'absolute', top: 22, bottom: 22, left: 16, width: 8, backgroundColor: '#ffffff33', borderRadius: 4 }}>
      <View style={{ height: `${split.progress}%`, overflow: 'hidden', borderRadius: 4 }}>
        <View style={{ position: 'absolute', top: -22, width: 8 }}>
          <View style={{ height: first, backgroundColor: barTint(heroBase(periodColor(current))) }} />
          <View style={{ height: gap, backgroundColor: '#e4e6ea' }} />
          <View style={{ height: height - first - gap, backgroundColor: barTint(heroBase(periodColor(next))) }} />
        </View>
      </View>
    </View>}
  </View>;
}
