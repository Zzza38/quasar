import { useEffect, useState } from 'react';
import { AppState, Platform, Pressable, Text, View } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import Radio from 'lucide-react-native/icons/radio';
import { s } from './ui';

const native = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  sync: (payload: string | null, start: boolean) => Promise<boolean>;
}>('QuasarLive') : null;

// Serialize taps, foreground refreshes and sign-out so an older update can't win.
let pending = Promise.resolve(false);
function sync(payload: string | null, start = false) {
  pending = pending.catch(() => false).then(() => native!.sync(payload, start));
  return pending;
}

export async function endLiveActivity() {
  if (native) await sync(null);
}

export function useLiveActivity(payload: string | null | undefined) {
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!native || payload === undefined) return;
    let mounted = true;
    const refresh = () => {
      sync(payload).then(value => {
        if (mounted) setLive(value);
      }).catch(() => { if (mounted) setError('Could not refresh Live Activity.'); });
    };
    refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => { mounted = false; subscription.remove(); };
  }, [payload]);

  if (!native || !payload) return null;
  const label = live ? 'End Live Activity' : 'Start Live Activity';
  async function toggle() {
    setBusy(true);
    setError('');
    try {
      const result = await sync(live ? null : payload ?? null, !live);
      if (!live && !result) setError('Enable Live Activities for Quasar in iPhone Settings.');
      setLive(result);
    } catch {
      setError('Live Activity unavailable. Check iPhone Settings and try again.');
    } finally {
      setBusy(false);
    }
  }
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={busy} onPress={toggle}
      style={[s.row, { minHeight: 44, paddingHorizontal: 20, backgroundColor: '#ffffff0d' }]}>
      <Radio size={16} color={live ? '#67e8f9' : 'white'} />
      <Text style={[s.bold, { fontSize: 14 }]}>{label}</Text>
      <Text style={[s.small, { marginLeft: 'auto' }]}>Lock Screen</Text>
    </Pressable>
    {!!error && <Text accessibilityRole="alert" style={[s.meta, { padding: 12 }]}>{error}</Text>}
  </View>;
}
