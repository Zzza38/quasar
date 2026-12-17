import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { ReactNode } from 'react';

export const ink = '#eceff5', muted = '#9ba4b5', accent = '#a5f3fc', soft = '#0f3a44';

export function Action({ children, onPress, active, disabled, danger }: { children: ReactNode; onPress: () => void; active?: boolean; disabled?: boolean; danger?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[s.card, { padding: 12, minHeight: 44, opacity: disabled ? 0.5 : 1 }, active && { backgroundColor: soft, borderColor: accent }]}>
    <Text style={[s.bold, { color: danger ? '#fca5a5' : accent, fontSize: 14 }]}>{children}</Text>
  </Pressable>;
}
export function Field({ label, value, change, multiline, secret }: { label: string; value: string; change: (text: string) => void; multiline?: boolean; secret?: boolean }) {
  return <View style={{ gap: 4 }}>
    <Text style={s.small}>{label}</Text>
    <TextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} secureTextEntry={secret} value={value} onChangeText={change} multiline={multiline}
      style={[s.card, { padding: 12, minHeight: multiline ? 92 : 46, color: ink, fontSize: 16 }]} />
  </View>;
}
export function Row({ children }: { children: ReactNode }) {
  return <View style={[s.row, { flexWrap: 'wrap' }]}>{children}</View>;
}
export function Card({ children }: { children: ReactNode }) {
  return <View style={[s.card, { padding: 14, gap: 10 }]}>{children}</View>;
}
export function Choices({ options, value, change }: { options: string[]; value?: string; change: (v: string) => void }) {
  return <Row>{options.map(option => <Action key={option} active={value === option} onPress={() => change(option)}>{option}</Action>)}</Row>;
}
export const s = StyleSheet.create({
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
