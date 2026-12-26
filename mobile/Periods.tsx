import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Check from 'lucide-react-native/icons/check';
import type { Day } from './api';
import type { Props } from './Screens';
import { classColor, formatRange, formatRoom, formatTime } from './generated/period-format';
import type { ResolvedPeriod } from './generated/schedule';
import { accent, Action, ink, s, soft } from './ui';

export const periodName = (p: ResolvedPeriod) => p.class?.name ?? (p.free ? 'Free period' : p.label);
export const periodRoom = (p: ResolvedPeriod) => formatRoom(p.class?.room ?? '');
export function periodDetail(p: ResolvedPeriod) {
  return [periodName(p) !== p.label && p.label, periodRoom(p), p.class?.teacher].filter(Boolean).join(' · ');
}
export function periodColor(p: ResolvedPeriod) {
  const dot = classColor(p.class?.id, p.kind, p.class?.color).dot;
  return dot.startsWith('#') ? dot : '#64748b';
}

export type Selection = { day: Day; period: ResolvedPeriod };

export function Timeline({ day, now, select, jump }: {
  day: Day; now: number; select: (choice: Selection) => void; jump?: (time: number) => void;
}) {
  return day.periods.map(period => {
    const start = Date.parse(period.startAt);
    const ended = now >= Date.parse(period.endAt);
    const active = now >= start && !ended;
    return <Pressable key={period.slotId} accessibilityRole="button"
      accessibilityLabel={(jump ? 'Jump to ' : 'View ') + periodName(period)}
      accessibilityHint={period.label + ', ' + formatRange(period.start, period.end)}
      onPress={() => jump ? jump(start) : select({ day, period })} style={[s.row, s.period, active && s.selected]}>
      <View style={{ width: 64 }}>
        <Text style={[s.small, { color: active ? '#fcd34d' : ink, fontFamily: 'Bold' }]}>{formatTime(period.start)}</Text>
        <Text style={s.small}>{formatTime(period.end)}</Text>
      </View>
      <View style={{ width: 6, borderRadius: 3, alignSelf: 'stretch', backgroundColor: periodColor(period), opacity: ended ? 0.4 : 1 }} />
      <View style={{ flex: 1 }}>
        <View style={s.row}>
          <Text style={[s.bold, { flexShrink: 1 }]}>{periodName(period)}</Text>
          {active && <Text style={s.now}>Now</Text>}
        </View>
        {!!periodDetail(period) && <Text style={s.small}>{periodDetail(period)}</Text>}
      </View>
    </Pressable>;
  });
}

type SheetProps = Pick<Props, 'w' | 'api' | 'busy' | 'run' | 'open'> & Selection & {
  error: string; close: () => void; adjust: () => void;
};

export function PeriodSheet({ w, api, busy, run, open, day, period, error, close, adjust }: SheetProps) {
  const insets = useSafeAreaInsets();
  const { personal } = w;
  const id = period.periodId;
  const assigned = personal.assignments[id] ?? (personal.freePeriods?.includes(id) ? '_free' : '');
  const locked = personal.scheduleLocked ?? true;
  const options = [
    { id: '', name: 'Not set', color: '#64748b' },
    ...(period.kind === 'class' ? [{ id: '_free', name: 'Free period', color: '#64748b' }] : []),
    ...personal.classes,
  ];
  const assign = (choice: string) => {
    if (choice === assigned || busy || locked) return;
    const assignments = { ...personal.assignments };
    const freePeriods = (personal.freePeriods ?? []).filter(value => value !== id);
    if (choice && choice !== '_free') assignments[id] = choice;
    else delete assignments[id];
    if (choice === '_free') freePeriods.push(id);
    void run(() => api.save(w.base, { ...personal, assignments, freePeriods }, 'personal'));
  };
  const dismiss = () => { if (!busy) close(); };
  return <Modal transparent animationType="slide" onRequestClose={dismiss}>
    <View style={{ flex: 1, backgroundColor: '#0009', justifyContent: 'flex-end' }}>
      <Pressable accessible={false} onPress={dismiss} style={{ flex: 1 }} />
      <View accessibilityViewIsModal style={[s.card, { borderRadius: 24, maxHeight: '88%', padding: 18, gap: 12, paddingBottom: 18 + insets.bottom }]}>
        <View style={s.row}>
          <Text accessibilityRole="header" style={[s.value, { flex: 1 }]}>Class in {period.label}</Text>
          <Action onPress={dismiss} disabled={busy}>Done</Action>
        </View>
        <Text style={s.small}>{day.dateLabel} · {formatRange(period.start, period.end)}</Text>
        {!!error && <Text accessibilityRole="alert" style={[s.meta, { color: '#fca5a5' }]}>{error}</Text>}
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 8 }}>
          <Text style={s.meta}>Applies on every day with {period.label}.</Text>
          {locked ? <Action disabled={busy} onPress={() => run(() => api.save(w.base, { ...personal, scheduleLocked: false }, 'personal'))}>
            Unlock schedule to edit
          </Action> : <>
            {options.map(option => {
              const selected = assigned === option.id;
              return <Pressable key={option.id} accessibilityRole="radio" accessibilityLabel={option.name}
                aria-checked={selected} disabled={busy} onPress={() => assign(option.id)}
                style={[s.row, s.card, { minHeight: 46, padding: 12 }, selected && { backgroundColor: soft, borderColor: accent }]}>
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: classColor(option.id, 'class', option.color).dot }} />
                <Text style={[s.bold, { flex: 1 }]}>{option.name}</Text>
                {selected && <Check size={18} color={accent} />}
              </Pressable>;
            })}
            {!personal.classes.length && <Action disabled={busy} onPress={() => open('Classes')}>Add a class</Action>}
            <Action disabled={busy || !!day.issues.length} onPress={adjust}>Adjust this day</Action>
            <Text style={s.small}>Change the times or move periods on this date only.</Text>
          </>}
          <Action disabled={busy} onPress={() => open('Rotation')}>Rotation and bell times</Action>
        </ScrollView>
      </View>
    </View>
  </Modal>;
}
