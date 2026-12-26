import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';
import type { NowCardStyle } from './generated/now-split';
import type { PersonalSchedule, ResolvedDay, SchoolPeriod } from './generated/schedule';

export const origin = 'https://getquasarapp.com';
export type Day = ResolvedDay & { dateLabel: string };
export type Entity<T> = { id: string; kind: 'task' | 'personal'; version: number; data: T; deleted: boolean };
export type Task = {
  title: string; completed: boolean; notes: string; dueDate: string | null; dueTime: string | null; classId: string | null;
  priority?: 'high' | 'normal' | 'low'; workLocation?: 'in-class' | 'out-of-class'; workLocationSource?: string;
  subtasks?: { id: string; title: string; completed: boolean }[];
  recurrence?: { frequency: 'daily' | 'weekly' | 'monthly'; interval: number; until: string | null } | null;
  reminder?: { minutesBefore: number; timeZone: string } | null; imported?: { url?: string } | null;
};
export type Workspace = {
  status: { auto: boolean; rules: object; manual: { availability: string; location: string } | null };
  user: { id: string; displayName: string; fullName: string; email: string; nowCard?: NowCardStyle; nowSplit?: boolean };
  school: { id: string; name: string; version: number } | null;
  tasks: Entity<Task>[]; personal: PersonalSchedule; base: Entity<PersonalSchedule> | null; periods: SchoolPeriod[];
  today: Day; selected: Day | null; upcoming: Day | null; localTime: string; timeZone: string; review: boolean; unread: number;
  subscriptions: { id: string; name: string; itemCount: number; enabled: boolean; lastError?: string }[];
  importConflicts: { entityId: string; version: number; revision: string; incoming: Task }[];
  scheduleFeed: { lastError?: string } | null; betas: { key: string; name: string }[];
};
const key = 'quasar.mobile';
export const restore = async () => Platform.OS === 'web' ? null : SecureStore.getItemAsync(key);
export async function remember(token: string | null) {
  if (Platform.OS === 'web') return;
  if (token) await SecureStore.setItemAsync(key, token, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  else await SecureStore.deleteItemAsync(key);
}
export class SignedOut extends Error {}

export async function request<T>(token: string, input: object, path?: string, query = false): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), path?.match(/^(ai|study|plan|schoology)\./) ? 120000 : 30000);
  try {
    const body = JSON.stringify(input);
    const rpc = path && path !== 'email-code';
    const response = await fetch(origin + '/api/' + (rpc ? 'trpc/' + path : path ?? 'mobile') +
      (query ? '?input=' + encodeURIComponent(body) : ''), {
      method: query ? 'GET' : 'POST', credentials: 'omit', signal: controller.signal,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: query ? undefined : body,
    });
    if (response.status === 401 && token) throw new SignedOut('Sign in again to continue.');
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== 'object') throw new Error('Quasar didn’t respond as expected. Check your connection and try again.');
    if (!response.ok || data.error) throw new Error(data.error?.message || (typeof data.error === 'string' ? data.error : 'Quasar could not complete that request.'));
    return rpc ? data.result.data : data;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('Quasar took too long to respond. Try again.');
    if (error instanceof TypeError) throw new Error('Couldn’t reach Quasar. Check your connection and try again.');
    throw error;
  } finally { clearTimeout(timer); }
}

export function client(token: string, accountId: string) {
  const send = <T = unknown>(path: string, input: object = {}) => request<T>(token, { ...input, accountId }, path);
  const read = <T>(path: string, input: object = {}) => request<T>(token, { ...input, accountId }, path, true);
  async function save<T extends PersonalSchedule | Task>(base: Entity<T> | null, data: T | null, id = base?.id ?? randomUUID()) {
    const result = await send<{ status: string }>('sync', {
      id, kind: id === 'personal' ? 'personal' : 'task', mutationId: randomUUID(), base, data, clientVersion: 3, personalVersion: 3,
    });
    if (result.status !== 'applied') throw new Error('This changed on another device. Close the editor and refresh before editing again.');
  }
  return { read, send, save };
}
export type Client = ReturnType<typeof client>;
