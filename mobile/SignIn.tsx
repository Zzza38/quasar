import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle, Path } from 'react-native-svg';
import Mail from 'lucide-react-native/icons/mail';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import { origin } from './api';
import { connectWithCode, sendEmailCode, signInWithEmail, signInWithProvider } from './sign-in';
import { s } from './ui';

const sky = '#080a11';
const light = '#f4f6ff';
const hint = '#abb4c9';

function QuasarMark({ size }: { size: number }) {
  return <Svg width={size} height={size} viewBox="0 0 64 64" accessible={false}>
    <Circle cx={30} cy={30} r={21} fill="none" stroke={light} strokeWidth={9.5} />
    <Path d="M42 42 L54.5 54.5" stroke={light} strokeWidth={9.5} />
    <Circle cx={54.5} cy={54.5} r={4.75} fill={light} />
    <Path d="M30 16.5 C31.4 25.8 34.2 28.6 43.5 30 C34.2 31.4 31.4 34.2 30 43.5 C28.6 34.2 25.8 31.4 16.5 30 C25.8 28.6 28.6 25.8 30 16.5Z" fill="#a5afff" />
  </Svg>;
}

function GoogleMark() {
  return <Svg width={22} height={22} viewBox="0 0 24 24" accessible={false}>
    <Path fill="#4285F4" d="M22.56 12.25c0-.73-.06-1.42-.19-2.09H12v3.96h5.92c-.26 1.28-1.04 2.36-2.21 3.09v2.57h3.58c2.08-1.92 3.27-4.74 3.27-7.53Z" />
    <Path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.58-2.57c-.98.66-2.23 1.06-3.7 1.06-2.87 0-5.31-1.94-6.18-4.54H2.15v2.65A11 11 0 0 0 12 23Z" />
    <Path fill="#FBBC05" d="M5.82 14.29A6.6 6.6 0 0 1 5.47 12c0-.79.13-1.56.35-2.29V7.06H2.15A11 11 0 0 0 1 12c0 1.78.43 3.47 1.15 4.94l3.67-2.65Z" />
    <Path fill="#EA4335" d="M12 5.17c1.62 0 3.06.56 4.21 1.64l3.16-3.16C17.45 1.86 14.97 1 12 1a11 11 0 0 0-9.85 6.06l3.67 2.65C6.69 7.11 9.13 5.17 12 5.17Z" />
  </Svg>;
}

function AppleMark() {
  return <Svg width={23} height={23} viewBox="0 0 24 24" accessible={false}>
    <Path fill="white" d="M17.05 12.54c.03 3.32 2.91 4.42 2.94 4.44-.03.08-.46 1.58-1.52 3.13-.92 1.34-1.87 2.68-3.37 2.71-1.46.03-1.94-.87-3.62-.87-1.68 0-2.21.84-3.6.9-1.44.05-2.54-1.45-3.46-2.79-1.88-2.73-3.31-7.72-1.38-11.09.96-1.68 2.68-2.74 4.55-2.77 1.42-.03 2.76.95 3.62.95.87 0 2.49-1.17 4.2-1a5.12 5.12 0 0 1 4.02 2.18c-.11.07-2.42 1.41-2.38 4.21ZM14.3 4.31c.77-.93 1.29-2.23 1.15-3.52-1.11.05-2.48.75-3.29 1.68-.71.82-1.34 2.13-1.17 3.39 1.25.1 2.53-.62 3.31-1.55Z" />
  </Svg>;
}

type Props = {
  busy: boolean; error: string; reconnect: boolean; clearError: () => void;
  run: (work: () => Promise<void>) => void;
  accept: (token: string) => Promise<void>;
  retry: () => void; forget: () => void; sample?: () => void;
};
type Step = 'login' | 'email' | 'verify' | 'pair';

export function SignIn({ busy, error, reconnect, clearError, run, accept, retry, forget, sample }: Props) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>('login');
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const [working, setWorking] = useState('');
  const main = step === 'login' || reconnect;
  const safeWidth = width - insets.left - insets.right;
  const safeHeight = height - insets.top - insets.bottom;
  const radius = Math.min(safeWidth * .61, safeHeight * .285, 290);
  const center = main ? Math.max(148, Math.min(safeHeight * .258, 287)) : Math.max(77, Math.min(safeHeight * .122, 105));
  const artWidth = main ? radius * 2 : center * 2.55;
  const switchTo = (next: Step) => {
    setStep(next);
    setCode('');
    setChallenge('');
    clearError();
  };
  const submit = (label: string, work: () => Promise<void>) => {
    if (busy) return;
    setWorking(label);
    run(async () => { try { await work(); } finally { setWorking(''); } });
  };
  const provider = (name: 'apple' | 'google') => async () => {
    const result = await signInWithProvider(name);
    if (result) await accept(result.token);
  };
  const send = async () => {
    const result = await sendEmailCode(email.trim());
    setChallenge(result.challenge);
    setCode('');
    setStep('verify');
  };
  const finish = async () => {
    const result = step === 'pair' ? await connectWithCode(code.trim()) : await signInWithEmail(email.trim(), challenge, code);
    await accept(result.token);
  };
  function button(label: string, work: () => Promise<void>, variant: 'primary' | 'apple' | 'secondary', icon?: ReactNode, disabled = false) {
    const bright = variant === 'primary';
    const pending = busy && working === label;
    return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy || disabled, busy: pending }}
      disabled={busy || disabled} onPress={() => submit(label, work)}
      style={({ pressed }) => [styles.button, bright && styles.primary, variant === 'apple' && styles.apple,
        (disabled || (busy && !pending)) && { opacity: .55 }, pressed && styles.pressed]}>
      {pending ? <ActivityIndicator color={bright ? sky : light} /> : <>
        {icon}<Text style={[styles.buttonText, bright && { color: sky }]}>{label}</Text>
      </>}
    </Pressable>;
  }
  function link(label: string, onPress: () => void) {
    return <Pressable accessibilityRole="button" disabled={busy} onPress={onPress} style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>;
  }
  const heading = reconnect ? 'Reconnect to Quasar' : step === 'pair' ? 'Connect your device'
    : step === 'email' ? 'What’s your email?' : step === 'verify' ? 'Check your inbox' : 'Quasar';
  const caption = reconnect ? 'Your account is saved on this device.' : step === 'pair'
    ? 'In Quasar on the web, open Account, then Connect mobile app. Paste the code here.'
    : step === 'email' ? 'We’ll send you a six-digit sign-in code.'
    : step === 'verify' ? 'Enter the code sent to ' + email.trim() + '. It expires in 10 minutes.' : 'Your school day, in sync.';
  const valid = step === 'email' ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) : step === 'pair' ? !!code.trim() : code.length === 6;
  const action = step === 'email' ? 'Send code' : step === 'pair' ? 'Connect account' : 'Verify and continue';
  const submitForm = () => { if (valid) submit(action, step === 'email' ? send : finish); };
  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    {/* Keep the scroll viewport below the camera even when the keyboard scrolls a field into view. */}
    <ScrollView testID="sign-in-viewport" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
      contentInsetAdjustmentBehavior="never"
      style={{ marginTop: insets.top, marginLeft: insets.left, marginRight: insets.right }}
      contentContainerStyle={[styles.content, { paddingBottom: Math.max(22, insets.bottom + 10) }]}>
      <View testID="sign-in-artwork" pointerEvents="none" style={[styles.art, { width: artWidth, height: center + artWidth / 2 }]}>
        <Image source={require('./assets/orbit.jpg')} accessible={false} fadeDuration={0}
          style={{ position: 'absolute', bottom: 0, width: artWidth, height: artWidth }} />
        {artWidth <= safeWidth && <LinearGradient colors={[sky, '#080a1100', '#080a1100', sky]}
          locations={[0, .2, .8, 1]} start={{ x: 0, y: .5 }} end={{ x: 1, y: .5 }} style={StyleSheet.absoluteFill} />}
        {insets.top > 0 && <LinearGradient colors={[sky, '#080a1100']} style={{ height: center * .3 }} />}
      </View>
      {!main && <Pressable accessibilityRole="button" accessibilityLabel="Back to sign in" disabled={busy} onPress={() => switchTo('login')}
        style={[styles.back, { top: Math.max(0, 20 - insets.top) }]}><ArrowLeft size={22} color={light} /></Pressable>}
      <View style={{ height: center * 2, justifyContent: 'center', marginBottom: main ? -center * .31 : -10 }}>
        <QuasarMark size={main ? Math.min(radius * .49, 124) : 65} />
      </View>
      <View style={styles.text}>
        <Text accessibilityRole="header" style={step === 'login' && !reconnect ? styles.brand : styles.heading}>{heading}</Text>
        <Text style={[styles.caption, (!main || reconnect) && { fontSize: 15 }]}>{caption}</Text>
      </View>
      <View style={[styles.actions, main && { marginTop: 'auto' }]}>
        {reconnect ? <>
          <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, styles.primary]} onPress={retry}>
            <Text style={[styles.buttonText, { color: sky }]}>{busy ? 'Connecting…' : 'Retry connection'}</Text>
          </Pressable>
          {link('Forget this device', forget)}
        </> : step === 'login' ? <>
          {button('Continue with Google', provider('google'), 'primary', <GoogleMark />)}
          {button('Continue with Apple', provider('apple'), 'apple', <AppleMark />)}
          {button('Continue with email', async () => switchTo('email'), 'secondary', <Mail size={21} color={light} />)}
        </> : <>
          <TextInput key={step} style={[styles.field, step === 'verify' && styles.digits]} autoFocus
            value={step === 'email' ? email : code} onChangeText={value => {
              clearError();
              if (step === 'email') setEmail(value);
              else setCode(step === 'verify' ? value.replace(/\D/g, '').slice(0, 6) : value);
            }}
            editable={!busy} autoCapitalize="none" autoCorrect={false} keyboardAppearance="dark"
            accessibilityLabel={step === 'email' ? 'Email address' : step === 'pair' ? 'Sign-in code' : 'Verification code'}
            placeholder={step === 'email' ? 'you@example.com' : step === 'pair' ? 'Sign-in code' : '000000'}
            placeholderTextColor="#748097" selectionColor="#a3b3ff" secureTextEntry={step === 'pair'}
            textContentType={step === 'email' ? 'emailAddress' : step === 'verify' ? 'oneTimeCode' : 'none'}
            autoComplete={step === 'email' ? 'email' : step === 'verify' ? 'one-time-code' : 'off'}
            keyboardType={step === 'email' ? 'email-address' : step === 'verify' ? 'number-pad' : 'default'}
            maxLength={step === 'email' ? 254 : 64} onSubmitEditing={submitForm} returnKeyType="go" />
          {button(action, step === 'email' ? send : finish, 'primary', undefined, !valid)}
          {step === 'verify' && link('Change email or request another code', () => switchTo('email'))}
          {step === 'pair' && link('Open Quasar in browser', () => submit('Open', async () => { await Linking.openURL(origin); }))}
        </>}
        {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      </View>
      {step === 'login' && !reconnect && <View style={styles.footer}>
        {link('Use a sign-in code', () => switchTo('pair'))}
        {sample && link('Back to sample', sample)}
      </View>}
    </ScrollView>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: sky },
  content: { flexGrow: 1, alignItems: 'center', overflow: 'hidden' },
  art: { position: 'absolute', top: 0, alignSelf: 'center', overflow: 'hidden' },
  back: { position: 'absolute', left: 16, width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  text: { gap: 5, alignItems: 'center', maxWidth: 450, paddingHorizontal: 24 },
  brand: { fontFamily: 'Extra', fontSize: 52, letterSpacing: -2.7, lineHeight: 63, color: light, textAlign: 'center' },
  heading: { ...s.heading, fontSize: 29, textAlign: 'center' },
  caption: { fontFamily: 'Medium', fontSize: 17, color: hint, textAlign: 'center', lineHeight: 24 },
  actions: { width: '100%', maxWidth: 456, paddingHorizontal: 26, paddingTop: 35, gap: 13 },
  button: { minHeight: 56, borderWidth: 1, borderColor: '#2b3040', borderRadius: 18, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 13, gap: 11, backgroundColor: '#161a25' },
  primary: { backgroundColor: '#fafbff', borderColor: '#fafbff' },
  apple: { backgroundColor: '#000', borderColor: '#303542' },
  buttonText: { fontFamily: 'Bold', color: light, fontSize: 16, letterSpacing: -.3, flexShrink: 1, textAlign: 'center' },
  pressed: { opacity: .76 },
  link: { paddingHorizontal: 10, minHeight: 46, justifyContent: 'center', alignItems: 'center' },
  linkText: { color: '#b0bef5', fontSize: 14, fontFamily: 'Bold', textAlign: 'center' },
  footer: { marginTop: 15, marginBottom: 10 },
  field: { color: light, backgroundColor: '#111622', borderWidth: 1, borderColor: '#3d4865', borderRadius: 16, minHeight: 56,
    paddingHorizontal: 18, fontFamily: 'Medium', fontSize: 17 },
  digits: { textAlign: 'center', letterSpacing: 10, fontFamily: 'Bold', fontSize: 24 },
  error: { fontFamily: 'Medium', fontSize: 14, lineHeight: 20, color: '#febbbb', textAlign: 'center', paddingVertical: 3 },
});
