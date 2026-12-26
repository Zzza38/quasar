import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { openAuthSessionAsync } from 'expo-web-browser';
import { origin, request } from './api';

type Session = { token: string };
const callback = 'com.getquasarapp.preview://sign-in';

export async function signInWithProvider(provider: 'google' | 'apple') {
  if (provider === 'apple') {
    const { apple } = await request<{ apple: boolean }>('', { action: 'providers' });
    if (!apple) throw new Error('Apple sign-in isn’t available yet. Use Google or email for now.');
  }
  // A custom URL scheme may be claimed by another app. Only this instance
  // has the verifier required to redeem the browser's one-time code.
  const verifier = Array.from(await getRandomBytesAsync(32), byte => byte.toString(16).padStart(2, '0')).join('');
  const challenge = await digestStringAsync(CryptoDigestAlgorithm.SHA256, verifier);
  const state = randomUUID();
  const url = origin + '/mobile/connect?provider=' + provider + '&challenge=' + challenge + '&state=' + state;
  const result = await openAuthSessionAsync(url, callback);
  if (result.type !== 'success') return null;
  const redirect = new URL(result.url);
  if (result.url.split('?')[0] !== callback || redirect.searchParams.get('state') !== state) {
    throw new Error('The sign-in window didn’t match this device. Please try again.');
  }
  if (redirect.searchParams.get('cancel')) return null;
  const code = redirect.searchParams.get('code');
  if (!code || !/^[\w-]{32}$/.test(code)) throw new Error('Couldn’t finish signing in. Try again.');
  return request<Session>('', { action: 'redeem', code, verifier });
}

export function sendEmailCode(email: string) {
  return request<{ challenge: string }>('', { email }, 'email-code');
}

export function signInWithEmail(email: string, challenge: string, code: string) {
  return request<Session>('', { action: 'email', email, challenge, code });
}

export function connectWithCode(code: string) {
  return request<Session>('', { action: 'redeem', code });
}
