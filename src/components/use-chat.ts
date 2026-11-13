'use client';

/**
 * Chat delivery for the Messages view (docs/CHAT.md §6). Received snapshots survive reloads.
 * Drafts and unconfirmed sends remain in memory; delivery always requires the network.
 */

import { validInbox, validThread, threadSnapshot } from '@/client/chat-cache';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, errorMessage, isTransportFailure, isUnauthorized, type RouterOutput } from '@/client/api';
import { CHAT, type MessageReply, type Reaction, type SearchHit } from '@/domain/chat';
import { connectChatEvents, type ChatEvent } from '@/client/chat-events';
import { clearReceived, readReceived, writeReceived, removeReceived, receivedGeneration, watchReceivedInvalidation, pruneReceivedThreads, useReceivedCacheReady } from '@/client/received-cache';
import type { AppState } from './app-state';

type ChatRouter = RouterOutput['chat'];
type GlobalRouter = RouterOutput['global'];
type GroupRouter = RouterOutput['group'];
export type ChatInbox = ChatRouter['inbox'];
export type ChatInboxRow = ChatInbox['rows'][number];
export type ChatThreadResult = ChatRouter['thread'];
export type GlobalThreadResult = GlobalRouter['thread'];
export type GroupThreadResult = GroupRouter['thread'];
export type GlobalSummary = ChatInbox['global'];
/** The member's school room row (docs/CHAT.md §16); null without a school. */
export type SchoolSummary = NonNullable<ChatInbox['school']>;
export type GroupSummary = ChatInbox['groups'][number];
export type ChatPeer = ChatThreadResult['peer'];
export type GlobalRoom = GlobalThreadResult['room'];
export type GroupInfo = GroupThreadResult['group'];
export type GroupMember = GroupInfo['members'][number];
/** Another member's delivery and read markers and typing signal (docs/CHAT.md §13). */
export type Receipt = ChatThreadResult['receipts'][number];
export type ChatPause = NonNullable<ChatThreadResult['pause']>;
/** A message in any kind of thread. Global and group messages also carry their sender (and, in the room, an edit stamp). */
export type ChatMessage = ChatThreadResult['messages'][number] | GlobalThreadResult['messages'][number] | GroupThreadResult['messages'][number];
export type GlobalMessage = GlobalThreadResult['messages'][number];
/** Which conversation a thread hook drives: one friend, a friend group (§12), the global room (§11) or the member's school room (§16). */
export type ChatTarget = { kind: 'peer'; userId: string } | { kind: 'global' } | { kind: 'group'; groupId: string } | { kind: 'school'; schoolId: string };
export const GLOBAL_TARGET: ChatTarget = { kind: 'global' };
const targetKey = (target: ChatTarget) => (target.kind === 'peer' ? `peer:${target.userId}` : target.kind === 'group' ? `group:${target.groupId}` : target.kind === 'school' ? `school:${target.schoolId}` : 'global');

/** Window event that asks every mounted chat poller to poll now (Tracker fires it on a service-worker CHAT_ACTIVITY message). */
export const CHAT_ACTIVITY_EVENT = 'quasar:chat-activity';

const THREAD_POLL_MS = 4_000;
const INBOX_POLL_MS = 10_000;
/** With the event stream connected, polling is only a safety net, so it runs at these slower intervals. */
const LIVE_THREAD_POLL_MS = 15_000;
const LIVE_INBOX_POLL_MS = 30_000;
const MAX_POLL_MS = 30_000;

/** How often a thread or the inbox polls by itself: slow while the event stream is connected, the usual rate otherwise. */
export function pollInterval(kind: 'thread' | 'inbox', live: boolean): number {
  if (kind === 'thread') return live ? LIVE_THREAD_POLL_MS : THREAD_POLL_MS;
  return live ? LIVE_INBOX_POLL_MS : INBOX_POLL_MS;
}

/** Whether a stream event concerns a thread hook's conversation. */
export function eventMatches(event: ChatEvent, target: ChatTarget): boolean {
  if (target.kind === 'peer') return event.kind === 'peer' && event.key === target.userId;
  if (target.kind === 'group') return event.kind === 'group' && event.key === target.groupId;
  if (target.kind === 'school') return event.kind === 'school' && event.key === target.schoolId;
  return event.kind === 'global';
}
/** The server's fixed NOT_FOUND for someone no longer in the school room (they switched or left the school). */
const SCHOOL_CLOSED = 'You are not in this school chat.';
const SEND_TIMEOUT_MS = 15_000;
const SEND_RETRY_MS = 2_000;

/** An outgoing message that the server has not confirmed yet. `clientId` becomes the message `id`. */
export type Outgoing = {
  clientId: string;
  body: string;
  image?: string;
  /** The quoted message (docs/CHAT.md §15), kept so the pending bubble shows the quote before the server confirms it. */
  reply: MessageReply | null;
  /** The ids of the people picked with "@" (groups and rooms); the server keeps those the text really names. */
  mentions?: string[];
  status: 'pending' | 'failed';
  /** The server's fixed message, when there is one. Network failures have none. */
  error?: string;
  /** Retry is offered (network, timeout, 5xx, rate limit). Otherwise only Discard. */
  retryable: boolean;
  /** Failed for network reasons, so it retries by itself when the device comes back online. */
  network: boolean;
};

/* ---------- Module memory: pending sends and drafts, keyed by account and conversation kind ---------- */

/** The viewer's own message being edited in the composer: its id, where it sits, its text now and whether a photo keeps it from being empty. */
export type EditTarget = { id: string; seq: number; body: string; hasImage: boolean };

export interface ThreadMemory {
  key: string;
  accountId: string;
  target: ChatTarget;
  draft: string;
  /** The message the next send quotes (docs/CHAT.md §15); it survives switching threads like the draft. */
  reply: MessageReply | null;
  /** The viewer's own message the composer is rewriting, or null. */
  editing: EditTarget | null;
  outgoing: Outgoing[];
  /** Server messages from successful sends, waiting for the mounted thread to merge them. */
  delivered: ChatMessage[];
  /** Set when a send learns the chat is closed. */
  closed: boolean;
  /** Set when the thread should poll at once (a send succeeded, or was refused because of a pause). */
  pollRequested: boolean;
  sending: boolean;
  refresh: (() => Promise<unknown>) | null;
  listeners: Set<() => void>;
}

const memory: { accountId: string | null; threads: Map<string, ThreadMemory> } = { accountId: null, threads: new Map() };

/** Another account's drafts and unsent messages never survive an account switch in this tab. */
function claimAccount(accountId: string) {
  if (memory.accountId === accountId) return;
  if (memory.accountId) removeReceived(memory.accountId);
  memory.threads.clear();
  memory.accountId = accountId;
}

/** Forgets every draft and unsent message (for sign-out). In-flight sends stop touching the cleared entries. */
export function clearChatMemory(): void {
  clearReceived();
  memory.threads.clear();
  memory.accountId = null;
}

/** This account's memory for one conversation, created on first use. Exported for tests. */
export function threadMemory(accountId: string, target: ChatTarget): ThreadMemory {
  claimAccount(accountId);
  const key = `${accountId}:${targetKey(target)}`;
  let entry = memory.threads.get(key);
  if (!entry) {
    entry = { key, accountId, target, draft: '', reply: null, editing: null, outgoing: [], delivered: [], closed: false, pollRequested: false, sending: false, refresh: null, listeners: new Set() };
    memory.threads.set(key, entry);
  }
  return entry;
}

const liveEntry = (entry: ThreadMemory) => memory.threads.get(entry.key) === entry;

function emit(entry: ThreadMemory) {
  for (const listener of [...entry.listeners]) listener();
}

function setOutgoing(entry: ThreadMemory, outgoing: Outgoing[]) {
  entry.outgoing = outgoing;
  emit(entry);
}

/* ---------- Send queue ---------- */

type ErrorData = { code?: string; httpStatus?: number };
function errorData(error: unknown): ErrorData | undefined {
  return error && typeof error === 'object' && 'data' in error ? (error as { data?: ErrorData }).data ?? undefined : undefined;
}
export function errorCode(error: unknown): string | undefined {
  return errorData(error)?.code;
}

function aborted(error: unknown): boolean {
  const names = ['AbortError', 'TimeoutError'];
  if (!(error instanceof Error)) return false;
  const cause = (error as { cause?: unknown }).cause;
  return names.includes(error.name) || (cause instanceof Error && names.includes(cause.name)) || (typeof DOMException !== 'undefined' && cause instanceof DOMException && names.includes(cause.name));
}

export type Failure = { retryable: boolean; network: boolean; error?: string; code?: string };

/** §6 failure table: network, timeout and 5xx retry; rate limits offer Retry; everything else is Discard only. */
export function classifySendError(error: unknown): Failure {
  const data = errorData(error);
  if (aborted(error) || isTransportFailure(error) || (data?.httpStatus ?? 0) >= 500) return { retryable: true, network: true };
  const code = data?.code;
  const message = errorMessage(error);
  if (code === 'TOO_MANY_REQUESTS' || code === 'UNAUTHORIZED') return { retryable: true, network: false, error: message, code };
  return { retryable: false, network: false, error: message, code };
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const timeoutSignal = (ms: number): AbortSignal | undefined => (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined);
const isQueued = (entry: ThreadMemory, clientId: string) => entry.outgoing.some((item) => item.clientId === clientId && item.status === 'pending');

/** One message, with one automatic retry after 2 s (same clientId) for network failures. */
async function deliver(entry: ThreadMemory, item: Outgoing): Promise<{ message: ChatMessage } | { failure: Failure } | 'gone'> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const options = { signal: timeoutSignal(SEND_TIMEOUT_MS) };
      const replyTo = item.reply?.seq;
      const result = entry.target.kind === 'peer'
        ? await api.chat.send.mutate({ accountId: entry.accountId, userId: entry.target.userId, clientId: item.clientId, body: item.body, image: item.image, replyTo }, options)
        : entry.target.kind === 'group'
          ? await api.group.send.mutate({ accountId: entry.accountId, groupId: entry.target.groupId, clientId: item.clientId, body: item.body, image: item.image, replyTo, mentions: item.mentions }, options)
          : entry.target.kind === 'school'
            ? await api.schoolChat.send.mutate({ accountId: entry.accountId, schoolId: entry.target.schoolId, clientId: item.clientId, body: item.body, image: item.image, replyTo, mentions: item.mentions }, options)
            : await api.global.send.mutate({ accountId: entry.accountId, clientId: item.clientId, body: item.body, image: item.image, replyTo, mentions: item.mentions }, options);
      return { message: result.message };
    } catch (error) {
      const failure = classifySendError(error);
      if (!failure.network || attempt > 0) return { failure };
      await wait(SEND_RETRY_MS);
      // A poll may have found the message meanwhile (the response was lost), or the memory was cleared.
      if (!liveEntry(entry) || !isQueued(entry, item.clientId)) return 'gone';
    }
  }
}

/** Sends queued messages one at a time, in order. A failure fails everything queued behind it. */
export async function pump(entry: ThreadMemory): Promise<void> {
  if (entry.sending) return;
  entry.sending = true;
  try {
    for (;;) {
      if (!liveEntry(entry)) return;
      const item = entry.outgoing.find((candidate) => candidate.status === 'pending');
      if (!item) return;
      const outcome = await deliver(entry, item);
      if (!liveEntry(entry)) return;
      if (outcome === 'gone') continue;
      if ('message' in outcome) {
        entry.delivered.push(outcome.message);
        entry.pollRequested = true;
        setOutgoing(entry, entry.outgoing.filter((candidate) => candidate.clientId !== item.clientId));
        continue;
      }
      const index = entry.outgoing.findIndex((candidate) => candidate.clientId === item.clientId);
      if (index < 0) continue; // A poll reconciled it while the request was out.
      const { failure } = outcome;
      const next = entry.outgoing.map((candidate, position): Outgoing => {
        if (position === index) return { ...candidate, status: 'failed', error: failure.error, retryable: failure.retryable, network: failure.network };
        if (position > index && candidate.status === 'pending') return { ...candidate, status: 'failed', error: undefined, retryable: true, network: failure.network };
        return candidate;
      });
      if (failure.code === 'NOT_FOUND') { entry.closed = true; removeReceived(entry.accountId, `thread:${targetKey(entry.target)}`); removeReceived(entry.accountId, 'inbox'); }
      if (failure.code === 'UNAUTHORIZED' || failure.code === 'FORBIDDEN') removeReceived(entry.accountId);
      if (failure.code === 'FORBIDDEN') entry.pollRequested = true; // Picks up the pause so the composer explains it.
      // A lost response is a network failure whose message the server may have stored: a poll now reconciles it, instead
      // of waiting for the fallback interval (the event stream never tells a sender about their own send).
      if (failure.network) entry.pollRequested = true;
      if (failure.code === 'UNAUTHORIZED') void entry.refresh?.();
      setOutgoing(entry, next);
    }
  } finally {
    entry.sending = false;
  }
}

/** Requeues failed messages in their original order. `networkOnly` is the automatic retry on reconnect. */
export function requeue(entry: ThreadMemory, networkOnly: boolean): boolean {
  let changed = false;
  const next = entry.outgoing.map((item): Outgoing => {
    if (item.status !== 'failed' || !item.retryable || (networkOnly && !item.network)) return item;
    changed = true;
    return { ...item, status: 'pending', error: undefined, network: false };
  });
  if (changed) setOutgoing(entry, next);
  return changed;
}

/** Queues a new message behind any unsent ones and starts sending when nothing ahead of it failed. */
export function enqueue(entry: ThreadMemory, body: string, reply: MessageReply | null = null, image?: string, mentions?: string[]) {
  // Only Retry (or reconnecting, for network failures) resends a failed message, so a new message never
  // sends one the student left at "Not sent.". To keep the order, the new message waits behind them as
  // failed too, and Retry sends them all in order. It joins the automatic reconnect retry only when
  // everything ahead of it failed for network reasons, so it can never overtake a rate-limited message.
  const blocking = entry.outgoing.filter((item) => item.status === 'failed' && item.retryable);
  const item: Outgoing = blocking.length
    ? { clientId: crypto.randomUUID(), body, image, reply, mentions, status: 'failed', retryable: true, network: blocking.every((candidate) => candidate.network) }
    : { clientId: crypto.randomUUID(), body, image, reply, mentions, status: 'pending', retryable: true, network: false };
  setOutgoing(entry, [...entry.outgoing, item]);
  if (item.status === 'pending') void pump(entry);
}

/**
 * The automatic retry when the device comes back online (§6): resends messages that failed for network
 * reasons in every thread of this account, not only the open one. Tracker calls it when `online` turns true.
 */
export function resumeChatSends(accountId: string): void {
  if (memory.accountId !== accountId) return;
  for (const entry of memory.threads.values()) if (requeue(entry, true)) void pump(entry);
}

/** Lost response: a polled message whose id matches an unconfirmed clientId means it was stored. */
export function reconcile(entry: ThreadMemory, messages: ChatMessage[]) {
  if (!entry.outgoing.length) return;
  const stored = new Set(messages.filter((message) => message.fromMe).map((message) => message.id));
  if (entry.outgoing.some((item) => stored.has(item.clientId))) setOutgoing(entry, entry.outgoing.filter((item) => !stored.has(item.clientId)));
}

/* ---------- Event stream (one connection per signed-in account while any chat hook is mounted) ---------- */

type StreamListener = { onEvent: (event: ChatEvent) => void; onState: (connected: boolean) => void };
const stream: { accountId: string | null; disconnect: (() => void) | null; connected: boolean; listeners: Set<StreamListener> } = { accountId: null, disconnect: null, connected: false, listeners: new Set() };

function openStream(accountId: string) {
  if (stream.accountId === accountId && stream.disconnect) return;
  stream.disconnect?.();
  stream.accountId = accountId;
  stream.connected = false;
  stream.disconnect = connectChatEvents(
    (event) => { for (const listener of [...stream.listeners]) listener.onEvent(event); },
    (connected) => { if (stream.connected === connected) return; stream.connected = connected; for (const listener of [...stream.listeners]) listener.onState(connected); },
  );
}
function closeStream() {
  stream.disconnect?.();
  stream.disconnect = null;
  stream.accountId = null;
  stream.connected = false;
}

/**
 * Subscribes a mounted chat hook to the account's event stream (docs/CHAT.md §16): `onEvent` runs for every event,
 * `onConnect` whenever the stream (re)connects, and the returned flag says whether it is connected right now, so
 * pollers can slow down. Events are not replayed, so a hook polls in full on every connect to catch up on whatever
 * happened while the stream was down. The stream opens with the first subscriber and closes with the last; another
 * account's subscriber replaces the connection.
 */
function useChatStream(accountId: string, enabled: boolean, onEvent: (event: ChatEvent) => void, onConnect: () => void): boolean {
  const [live, setLive] = useState(false);
  const onEventRef = useRef(onEvent);
  const onConnectRef = useRef(onConnect);
  useEffect(() => { onEventRef.current = onEvent; onConnectRef.current = onConnect; });
  useEffect(() => {
    if (!enabled) { setLive(false); return; }
    openStream(accountId);
    const listener: StreamListener = { onEvent: (event) => onEventRef.current(event), onState: (connected) => { setLive(connected); if (connected) onConnectRef.current(); } };
    stream.listeners.add(listener);
    setLive(stream.connected);
    return () => {
      stream.listeners.delete(listener);
      if (stream.listeners.size === 0) closeStream();
    };
  }, [accountId, enabled]);
  return live;
}

/* ---------- Polling ---------- */

type PollOutcome = 'ok' | 'fail' | 'stop';

/**
 * A chained-setTimeout poller with one request in flight, doubling backoff on failure (capped at
 * 30 s), an AbortController per request, and immediate polls on visibility, reconnect and the
 * chat-activity event. It only polls while the page is visible and `online` is true.
 */
function usePoller(key: string, enabled: boolean, online: boolean, baseMs: number, run: (signal: AbortSignal) => Promise<PollOutcome>) {
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; });
  const onlineRef = useRef(online);
  useEffect(() => { onlineRef.current = online; }, [online]);
  const control = useRef<{ now: () => void } | null>(null);
  const [failures, setFailures] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let stopped = false;
    let inFlight = false;
    let again = false;
    let delay = baseMs;
    let failed = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | null = null;
    const schedule = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void tick(), ms); };
    const tick = async () => {
      if (disposed || stopped) return;
      if (inFlight) { again = true; return; }
      // Hidden or offline: stay idle until the visibility or online trigger calls now().
      if (document.visibilityState !== 'visible' || !onlineRef.current) return;
      inFlight = true;
      controller = new AbortController();
      let outcome: PollOutcome;
      try { outcome = await runRef.current(controller.signal); } catch { outcome = 'fail'; }
      inFlight = false;
      controller = null;
      if (disposed) return;
      if (outcome === 'stop') { stopped = true; return; }
      if (outcome === 'ok') { failed = 0; delay = baseMs; } else { failed += 1; delay = Math.min(delay * 2, MAX_POLL_MS); }
      setFailures(failed);
      if (again) { again = false; schedule(0); } else schedule(delay);
    };
    control.current = {
      now: () => {
        if (disposed) return;
        stopped = false;
        if (inFlight) again = true;
        else schedule(0);
      },
    };
    schedule(0);
    const onVisibility = () => { if (document.visibilityState === 'visible') control.current?.now(); };
    const onActivity = () => control.current?.now();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(CHAT_ACTIVITY_EVENT, onActivity);
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      control.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(CHAT_ACTIVITY_EVENT, onActivity);
      setFailures(0);
    };
  }, [key, enabled, baseMs]);

  // An effect dependency, not a raw `online` listener: use-workspace flips `online` in its own listener.
  useEffect(() => { if (online) control.current?.now(); }, [online]);

  const pollNow = useCallback(() => control.current?.now(), []);
  return { pollNow, failures };
}

/* ---------- Inbox ---------- */

/**
 * The chat list. Polls every 10 s while `active` (the list pane is mounted), visible and online.
 * `reload()` also works while inactive, as a single fetch (the phone thread uses it to find a closed row).
 */
export function useChatInbox(state: AppState, active = true) {
  const accountId = state.context.user.id;
  claimAccount(accountId);
  const cacheReady = useReceivedCacheReady();
  const latest = useRef(state);
  useEffect(() => { latest.current = state; });
  const [inbox, setInbox] = useState<ChatInbox | null>(() => cacheReady ? readReceived(accountId, 'inbox', validInbox) : null);
  const inboxAccount = useRef(accountId);
  useEffect(() => watchReceivedInvalidation(() => { if (!readReceived(accountId, 'inbox', validInbox)) setInbox(null); }), [accountId]);
  const [error, setError] = useState('');

  const fetchInbox = useCallback(async (signal?: AbortSignal): Promise<PollOutcome> => {
    const generation = receivedGeneration();
    try {
      const result = await api.chat.inbox.query({ accountId }, { signal });
      if (signal?.aborted || memory.accountId !== accountId || generation !== receivedGeneration()) return 'ok';
      pruneReceivedThreads(accountId, ['thread:global', ...result.rows.flatMap(row => row.state === 'open' ? [`thread:peer:${row.peer.id}`] : []), ...result.groups.map(group => `thread:group:${group.id}`), ...(result.school ? [`thread:school:${result.school.schoolId}`] : [])]);
      writeReceived(accountId, 'inbox', result);
      setInbox(result);
      setError('');
      latest.current.setChatUnread(result.unreadChats, result.unreadAt);
      return 'ok';
    } catch (err) {
      if (signal?.aborted || memory.accountId !== accountId || generation !== receivedGeneration()) return 'ok';
      if (isUnauthorized(err) || errorCode(err) === 'FORBIDDEN') { removeReceived(accountId); setInbox(null); void latest.current.refresh(); }
      setError(errorMessage(err));
      return 'fail';
    }
  }, [accountId]);

  const pollRef = useRef<() => void>(() => undefined);
  // Any chat event can change a row, a preview or the badge, so the inbox refreshes on every one.
  const live = useChatStream(accountId, active, () => pollRef.current(), () => pollRef.current());
  const { pollNow, failures } = usePoller(`inbox:${accountId}`, active, state.online, pollInterval('inbox', live), fetchInbox);
  useEffect(() => { pollRef.current = pollNow; }, [pollNow]);
  useEffect(() => { inboxAccount.current = accountId; setInbox(readReceived(accountId, 'inbox', validInbox)); setError(''); }, [accountId]);

  const reload = useCallback(() => {
    if (active) pollNow();
    else if (latest.current.online) void fetchInbox();
  }, [active, pollNow, fetchInbox]);

  return {
    inbox: inboxAccount.current === accountId ? inbox : null,
    error,
    loading: state.online && !inbox && !error,
    /** Two or more polls in a row failed. */
    reconnecting: failures >= 2,
    /** The event stream is connected, so changes arrive as they happen and polling is only a safety net. */
    live,
    reload,
  };
}

/* ---------- Thread ---------- */

/** A school room's school (docs/CHAT.md §16). */
export type SchoolInfo = { id: string; name: string };
export type ThreadData = { peer: ChatPeer | null; room: GlobalRoom | null; group: GroupInfo | null; school?: SchoolInfo | null; messages: ChatMessage[]; hasEarlier: boolean; muted: boolean; pause: ChatPause | null; receipts: Receipt[] };
export type ThreadPage = { peer: ChatPeer | null; room?: GlobalRoom; group?: GroupInfo; school?: SchoolInfo; receipts: Receipt[]; messages: ChatMessage[]; revision: number; lastReadSeq: number; hasEarlier: boolean; reset: boolean; muted: boolean; pause: ChatPause | null };

/** The thread query for any target. All three endpoints answer with the same page shape. */
function queryThread(accountId: string, target: ChatTarget, cursor: { after?: number; before?: number }, signal?: AbortSignal): Promise<ThreadPage> {
  if (target.kind === 'peer') return api.chat.thread.query({ accountId, userId: target.userId, ...cursor }, { signal });
  if (target.kind === 'group') return api.group.thread.query({ accountId, groupId: target.groupId, ...cursor }, { signal });
  if (target.kind === 'school') return api.schoolChat.thread.query({ accountId, schoolId: target.schoolId, ...cursor }, { signal });
  return api.global.thread.query({ accountId, ...cursor }, { signal });
}
export type ThreadStatus = 'loading' | 'ready' | 'error' | 'closed';

/**
 * Applies changed messages: each replaces the local one with the same seq or is inserted in seq
 * order. With earlier pages still unloaded, a change older than the oldest loaded message is
 * dropped; it arrives fresh with its page.
 *
 * Newest revision wins. Every path that writes a row into the thread (poll pages, send, react, delete and edit
 * results, confirmed sends) goes through here, so a mutation response that lands after a later poll (a slow
 * react answered after the deletion poll, say) cannot put an older version of the row back; the poll's cursor
 * has moved past that change, so nothing later would repair it. An equal revision keeps the row already shown.
 */
export function mergeMessages(current: ChatMessage[], changes: ChatMessage[], hasEarlier: boolean): ChatMessage[] {
  if (!changes.length) return current;
  const lowest = current.length ? current[0]!.seq : null;
  const bySeq = new Map(current.map((message) => [message.seq, message]));
  for (const message of changes) {
    if (hasEarlier && lowest !== null && message.seq < lowest) continue;
    const existing = bySeq.get(message.seq);
    if (existing && existing.revision >= message.revision) continue;
    bySeq.set(message.seq, message);
  }
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

/**
 * The thread state after a poll. A full page (the first load, or a `reset` page: more than CHAT.maxChanges
 * changes, a cursor past the server's revision, or a block that changed what the viewer may see) replaces every
 * loaded row outright, quotes and reactions included, so rows that are no longer visible disappear; an incremental
 * page merges by seq. Confirmed mutations newer than an in-flight full response can be preserved
 * with `preserveNewer`, so a slow initial refresh cannot resurrect a just-deleted row. `muted` is passed in because a mute toggled while the poll was out wins over its older value.
 */
export function applyThreadPage(previous: ThreadData | null, result: ThreadPage, full: boolean, muted: boolean, preserveNewer = false): ThreadData {
  const room = result.room ?? null;
  const group = result.group ?? null;
  const receipts = result.receipts ?? [];
  const school = result.school ?? null;
  if (full || !previous) return { peer: result.peer, room, group, school, receipts, messages: preserveNewer && previous ? mergeMessages(result.messages, previous.messages.filter(message => message.revision > result.revision), false) : result.messages, hasEarlier: result.hasEarlier, muted, pause: result.pause };
  return { peer: result.peer, room, group, school, receipts, messages: mergeMessages(previous.messages, result.messages, previous.hasEarlier), hasEarlier: previous.hasEarlier, muted, pause: result.pause };
}

/**
 * Adds an older page under the loaded messages, but only while the page still sits right under them: when a
 * reset poll replaced the list while the request was out (the oldest loaded seq is no longer `anchorSeq`),
 * the page is dropped, because merging it would leave a gap between it and the new latest page that no later
 * "Load earlier" could fill.
 */
export function prependEarlier<T extends { messages: ChatMessage[]; hasEarlier: boolean }>(previous: T | null, anchorSeq: number, page: { messages: ChatMessage[]; hasEarlier: boolean }): T | null {
  if (!previous || previous.messages[0]?.seq !== anchorSeq) return previous;
  return { ...previous, hasEarlier: page.hasEarlier, messages: mergeMessages(page.messages, previous.messages, false) };
}

/**
 * One conversation: a friend, or the global room. Render it with a key per target so a different chat
 * starts from a clean state. `onChange` runs after this tab changes something the chat list shows
 * (send, delete, edit, read, mute).
 */
export function useChatThread(state: AppState, target: ChatTarget, options: { onChange?: () => void } = {}) {
  const accountId = state.context.user.id;
  const entry = threadMemory(accountId, target);
  const userId = target.kind === 'peer' ? target.userId : null;
  const groupId = target.kind === 'group' ? target.groupId : null;
  const schoolId = target.kind === 'school' ? target.schoolId : null;
  const latest = useRef(state);
  useEffect(() => { latest.current = state; });
  const onChangeRef = useRef(options.onChange);
  useEffect(() => { onChangeRef.current = options.onChange; });
  const [, rerender] = useReducer((count: number) => count + 1, 0);

  const cacheReady = useReceivedCacheReady();
  const resource = `thread:${targetKey(target)}`;
  const [data, setData] = useState<ThreadData | null>(() => cacheReady ? readReceived(accountId, resource, validThread) : null);
  const [status, setStatus] = useState<ThreadStatus>(() => cacheReady && readReceived(accountId, resource, validThread) ? 'ready' : 'loading');
  const dataKey = useRef(entry.key);
  useEffect(() => {
    dataKey.current = entry.key; cursor.current = null;
    const cached = readReceived(accountId, resource, validThread);
    setData(cached); setStatus(cached ? 'ready' : 'loading'); setLastReadSeq(0); setInitialReadSeq(null);
  }, [entry, accountId, resource]);
  const cacheGeneration = useRef(receivedGeneration());
  useEffect(() => watchReceivedInvalidation(() => {
    if (!readReceived(accountId, resource, validThread)) { cursor.current = null; setData(null); }
  }), [accountId, resource]);
  const activeEntry = useRef(entry);
  activeEntry.current = entry;
  const mutationVersion = useRef(0);
  const updateData = useCallback((update: (previous: ThreadData | null) => ThreadData | null, fromPoll = false) => {
    if (activeEntry.current !== entry || !liveEntry(entry) || cacheGeneration.current !== receivedGeneration()) return;
    if (!fromPoll) mutationVersion.current += 1;
    const generation = receivedGeneration();
    setData(previous => {
      if (activeEntry.current !== entry || !liveEntry(entry) || generation !== receivedGeneration()) return previous;
      const next = update(previous);
      if (next) writeReceived(accountId, resource, threadSnapshot(next), next.messages.reduce((revision, message) => Math.max(revision, message.revision), cursor.current ?? 0));
      return next;
    });
  }, [entry, accountId, resource]);
  const [error, setError] = useState('');
  const [lastReadSeq, setLastReadSeq] = useState(0);
  /** The read marker when the thread first loaded; the "New messages" divider stays where it was. */
  const [initialReadSeq, setInitialReadSeq] = useState<number | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  /** Revision cursor. Only polls advance it; `send` returns no revision on purpose. */
  const cursor = useRef<number | null>(null);
  const muteVersion = useRef(0);
  const readRequested = useRef(0);
  const dataRef = useRef(data);
  useEffect(() => { dataRef.current = data; }, [data]);
  const lastReadRef = useRef(lastReadSeq);
  useEffect(() => { lastReadRef.current = lastReadSeq; }, [lastReadSeq]);

  const rejectAccess = (err: unknown) => {
    if (errorCode(err) !== 'UNAUTHORIZED' && errorCode(err) !== 'FORBIDDEN') return;
    removeReceived(accountId); setData(null); setStatus('closed');
    void latest.current.refresh();
  };

  const poll = useCallback(async (signal: AbortSignal): Promise<PollOutcome> => {
    const generation = receivedGeneration();
    const after = cursor.current;
    const muteAtStart = muteVersion.current;
    const mutationAtStart = mutationVersion.current;
    try {
      const result = await queryThread(accountId, entry.target, after === null ? {} : { after }, signal);
      if (signal.aborted || !liveEntry(entry) || activeEntry.current !== entry || generation !== receivedGeneration()) return 'ok';
      cacheGeneration.current = generation;
      const full = after === null || result.reset;
      cursor.current = result.revision;
      // A mute toggled while this poll was out wins over the poll's older value.
      updateData((previous) => applyThreadPage(previous, result, full, previous && muteAtStart !== muteVersion.current ? previous.muted : result.muted, mutationAtStart !== mutationVersion.current), true);
      setLastReadSeq((previous) => Math.max(previous, result.lastReadSeq));
      setInitialReadSeq((previous) => previous ?? result.lastReadSeq);
      setStatus('ready');
      setError('');
      reconcile(entry, result.messages);
      return 'ok';
    } catch (err) {
      if (signal.aborted || !liveEntry(entry) || activeEntry.current !== entry || generation !== receivedGeneration()) return 'ok';
      const code = errorCode(err);
      rejectAccess(err);
      if (code === 'NOT_FOUND' || code === 'FORBIDDEN' || code === 'UNAUTHORIZED') {
        removeReceived(accountId, resource); removeReceived(accountId, 'inbox'); setData(null); setStatus('closed');
        return 'stop';
      }
      if (after === null) { setError(errorMessage(err)); setStatus((current) => (current === 'loading' ? 'error' : current)); }
      return 'fail';
    }
  }, [accountId, entry, resource, updateData]);

  useEffect(() => { if (status === 'closed') { removeReceived(accountId, resource); removeReceived(accountId, 'inbox'); setData(null); } }, [status, accountId, resource]);

  const pollRef = useRef<() => void>(() => undefined);
  // An event for this conversation (a send, delete, reaction, receipt or typing signal) polls it at once.
  const live = useChatStream(accountId, status !== 'closed', (event) => { if (eventMatches(event, entry.target)) pollRef.current(); }, () => pollRef.current());
  const { pollNow, failures } = usePoller(entry.key, status !== 'closed', state.online, pollInterval('thread', live), poll);
  useEffect(() => { pollRef.current = pollNow; }, [pollNow]);

  // Listen to the module memory: merge confirmed sends, poll after a send, close on "This chat is closed.".
  useEffect(() => {
    entry.closed = false;
    entry.delivered = [];
    entry.pollRequested = false;
    entry.refresh = () => latest.current.refresh();
    const listener = () => {
      if (entry.delivered.length) {
        const delivered = entry.delivered;
        entry.delivered = [];
        updateData((previous) => previous && { ...previous, messages: mergeMessages(previous.messages, delivered, previous.hasEarlier) });
        onChangeRef.current?.();
      }
      if (entry.pollRequested) { entry.pollRequested = false; pollNow(); }
      if (entry.closed) setStatus('closed');
      rerender();
    };
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }, [entry, pollNow]);

  // Coming back online retries network failures through resumeChatSends (Tracker); opening a thread never resends.

  const loadEarlier = useCallback(async () => {
    const first = dataRef.current?.messages[0];
    if (!first) return;
    setLoadingEarlier(true);
    try {
      const result = await queryThread(accountId, entry.target, { before: first.seq });
      // An older page never moves the revision cursor, so no change can be skipped.
      updateData((previous) => prependEarlier(previous, first.seq, result));
    } catch (err) {
      if (activeEntry.current !== entry || !liveEntry(entry)) return;
      rejectAccess(err);
      if (errorCode(err) === 'NOT_FOUND') { setStatus('closed'); return; }
      if (isUnauthorized(err)) void latest.current.refresh();
      throw err;
    } finally {
      setLoadingEarlier(false);
    }
  }, [accountId, entry]);

  /** Marks everything up to `seq` read. Only moves forward; errors wait for the next chance. */
  const markRead = useCallback(async (seq: number) => {
    if (!latest.current.online || seq <= Math.max(lastReadRef.current, readRequested.current)) return;
    readRequested.current = seq;
    try {
      // Both answer with the server-stamped badge count, so the badge updates even while the list is unmounted (phones).
      const result = userId ? await api.chat.read.mutate({ accountId, userId, seq }) : groupId ? await api.group.read.mutate({ accountId, groupId, seq })
        : schoolId ? await api.schoolChat.read.mutate({ accountId, schoolId, seq }) : await api.global.read.mutate({ accountId, seq });
      latest.current.setChatUnread(result.unreadChats, result.unreadAt);
      setLastReadSeq((previous) => Math.max(previous, seq));
      onChangeRef.current?.();
    } catch (err) {
      if (activeEntry.current !== entry || !liveEntry(entry)) return;
      rejectAccess(err);
      readRequested.current = lastReadRef.current;
      if (errorCode(err) === 'NOT_FOUND') setStatus('closed');
      else if (isUnauthorized(err)) void latest.current.refresh();
    }
  }, [accountId, userId, groupId, schoolId]);

  const setMuted = useCallback(async (muted: boolean) => {
    muteVersion.current += 1;
    try {
      const result = userId ? await api.chat.mute.mutate({ accountId, userId, muted }) : groupId ? await api.group.mute.mutate({ accountId, groupId, muted })
        : schoolId ? await api.schoolChat.mute.mutate({ accountId, schoolId, muted }) : await api.global.mute.mutate({ accountId, muted });
      muteVersion.current += 1;
      updateData((previous) => previous && { ...previous, muted: result.muted });
      // Muted chats are left out of the badge (§3.4), so the new count comes back with the answer.
      latest.current.setChatUnread(result.unreadChats, result.unreadAt);
      onChangeRef.current?.();
    } catch (err) {
      if (activeEntry.current !== entry || !liveEntry(entry)) return;
      rejectAccess(err);
      if (errorCode(err) === 'NOT_FOUND') { setStatus('closed'); return; }
      if (isUnauthorized(err)) void latest.current.refresh();
      throw err;
    }
  }, [accountId, userId, groupId, schoolId]);

  /** `reason` is the owner's note, shown to everyone; it only applies to room messages the owner removes. */
  const deleteMessage = useCallback(async (messageId: string, reason = '') => {
    let result: { message: ChatMessage };
    try {
      result = userId ? await api.chat.delete.mutate({ accountId, userId, messageId })
        : groupId ? await api.group.delete.mutate({ accountId, groupId, messageId })
          : schoolId ? await api.schoolChat.delete.mutate({ accountId, schoolId, messageId, reason })
            : await api.global.delete.mutate({ accountId, messageId, reason });
    } catch (err) {
      if (activeEntry.current !== entry || !liveEntry(entry)) return;
      rejectAccess(err);
      // A private chat that vanished is closed; a room or group message that vanished is simply gone, and the poll shows that.
      // Leaving the group or the school closes those.
      if (errorCode(err) === 'NOT_FOUND' && (userId || (groupId && errorMessage(err) === 'You are not in this group.') || (schoolId && errorMessage(err) === SCHOOL_CLOSED))) { setStatus('closed'); return; }
      if (isUnauthorized(err)) void latest.current.refresh();
      throw err;
    }
    // The answer is the deleted row (with the owner's note and its new revision), merged like any other change.
    updateData((previous) => previous && { ...previous, messages: mergeMessages(previous.messages, [result.message], previous.hasEarlier) });
    pollNow();
    onChangeRef.current?.();
  }, [accountId, userId, groupId, schoolId, pollNow]);

  /**
   * The typing signal (§13): `true` while the draft is being typed, renewed every CHAT.typingRenewMs so the server's
   * CHAT.typingMs expiry never lapses mid-sentence; `false` as soon as the draft is empty or the composer goes away.
   * Best effort: a failed signal is simply dropped. The room has no typing signal.
   */
  const typingOn = useRef(false);
  const typingSentAt = useRef(0);
  const signalTyping = useCallback((active: boolean) => {
    if (!userId && !groupId) return;
    const now = Date.now();
    if (active) {
      if (typingOn.current && now - typingSentAt.current < CHAT.typingRenewMs) return;
      typingOn.current = true; typingSentAt.current = now;
    } else {
      if (!typingOn.current) return;
      typingOn.current = false;
    }
    const call = userId ? api.chat.typing.mutate({ accountId, userId, typing: active }) : api.group.typing.mutate({ accountId, groupId: groupId!, typing: active });
    call.catch(() => undefined);
  }, [accountId, userId, groupId]);
  // Leaving the thread with a live signal turns it off, so nobody sees "typing" for a closed tab.
  useEffect(() => () => { if (typingOn.current) { typingOn.current = false; const cancel = userId ? api.chat.typing.mutate({ accountId, userId, typing: false }) : groupId ? api.group.typing.mutate({ accountId, groupId, typing: false }) : null; cancel?.catch(() => undefined); } }, [accountId, userId, groupId]);

  /** Owner only, rooms only: replaces a message's text. The server applies the same body rules and filter. */
  const editMessage = useCallback(async (messageId: string, body: string, reason = '') => {
    if (userId || groupId) throw new Error('Only room messages can be edited.');
    let result: { message: GlobalMessage };
    try {
      result = schoolId ? await api.schoolChat.edit.mutate({ accountId, schoolId, messageId, body, reason }) : await api.global.edit.mutate({ accountId, messageId, body, reason });
    } catch (err) {
      if (activeEntry.current !== entry || !liveEntry(entry)) return;
      rejectAccess(err);
      if (isUnauthorized(err)) void latest.current.refresh();
      throw err;
    }
    updateData((previous) => previous && { ...previous, messages: mergeMessages(previous.messages, [result.message], previous.hasEarlier) });
    pollNow();
    onChangeRef.current?.();
  }, [accountId, userId, groupId, schoolId, pollNow]);

  /**
   * The sender's own edit (chat-polish beta): replaces the text of one of the viewer's messages while the server's
   * edit window is open. The answer is the edited row, merged like any other change. A NOT_FOUND means the message
   * went away meanwhile; the poll it asks for shows that.
   */
  const editOwn = useCallback(async (messageId: string, body: string) => {
    let result: { message: ChatMessage };
    try {
      result = userId ? await api.chat.editOwn.mutate({ accountId, userId, messageId, body }) : groupId ? await api.group.editOwn.mutate({ accountId, groupId, messageId, body })
        : schoolId ? await api.schoolChat.editOwn.mutate({ accountId, schoolId, messageId, body }) : await api.global.editOwn.mutate({ accountId, messageId, body });
    } catch (err) {
      if (errorCode(err) === 'NOT_FOUND') pollNow();
      if (isUnauthorized(err)) void latest.current.refresh();
      throw err;
    }
    setData((previous) => previous && { ...previous, messages: mergeMessages(previous.messages, [result.message], previous.hasEarlier) });
    onChangeRef.current?.();
  }, [accountId, userId, groupId, schoolId, pollNow]);
  /** Which of the viewer's messages the composer is rewriting; it lives in the thread's memory like the reply target. */
  const setEditing = useCallback((editing: EditTarget | null) => { entry.editing = editing; emit(entry); }, [entry]);

  /** Messages in this conversation whose text contains `query`, newest first (chat-polish beta). */
  const search = useCallback(async (query: string, signal?: AbortSignal): Promise<SearchHit[]> => {
    const result = userId ? await api.chat.search.query({ accountId, userId, query }, { signal }) : groupId ? await api.group.search.query({ accountId, groupId, query }, { signal })
      : schoolId ? await api.schoolChat.search.query({ accountId, schoolId, query }, { signal }) : await api.global.search.query({ accountId, query }, { signal });
    return result.results;
  }, [accountId, userId, groupId, schoolId]);

  /**
   * A tapback (docs/CHAT.md §15): the same emoji again removes it, another replaces it, null removes it. The answer is
   * the whole message with the viewer's new reaction summary, merged by seq like a confirmed send. A NOT_FOUND
   * (the message was deleted or hidden meanwhile) is shown by the caller; the poll it asks for brings the deleted row.
   */
  const react = useCallback(async (seq: number, emoji: Reaction | null) => {
    let result: { message: ChatMessage };
    try {
      result = userId ? await api.chat.react.mutate({ accountId, userId, seq, emoji }) : groupId ? await api.group.react.mutate({ accountId, groupId, seq, emoji })
        : schoolId ? await api.schoolChat.react.mutate({ accountId, schoolId, seq, emoji }) : await api.global.react.mutate({ accountId, seq, emoji });
    } catch (err) {
      if (activeEntry.current !== entry || !liveEntry(entry)) return;
      rejectAccess(err);
      if (errorCode(err) === 'NOT_FOUND') pollNow();
      if (isUnauthorized(err)) void latest.current.refresh();
      throw err;
    }
    updateData((previous) => previous && { ...previous, messages: mergeMessages(previous.messages, [result.message], previous.hasEarlier) });
  }, [accountId, userId, groupId, schoolId, pollNow]);

  /**
   * The message the composer quotes next; lives beside the draft in the thread's memory. Only its seq matters to the
   * send: the strip and the pending bubble draw the quote from the live row (chat-ui's liveQuote), so a target deleted
   * or hidden meanwhile shows "Message unavailable" rather than this snapshot, which only stands in while the row is
   * not loaded.
   */
  const setReply = useCallback((reply: MessageReply | null) => { entry.reply = reply; emit(entry); }, [entry]);

  // A send clears the signal on the server too, so the flag only needs resetting here. It also consumes the reply target.
  const send = useCallback((body: string, image?: string, mentions?: string[]) => { typingOn.current = false; const reply = entry.reply; entry.reply = null; enqueue(entry, body, reply, image, entry.target.kind === 'peer' ? undefined : mentions); }, [entry]);
  const retry = useCallback(() => { if (requeue(entry, false)) void pump(entry); }, [entry]);
  const discard = useCallback((clientId: string) => setOutgoing(entry, entry.outgoing.filter((item) => item.clientId !== clientId)), [entry]);
  const saveDraft = useCallback((text: string) => { entry.draft = text; }, [entry]);

  const visibleData = dataKey.current === entry.key ? data : null;
  const messages = visibleData?.messages ?? [];
  const shown = new Set(messages.map((message) => message.id));
  return {
    status,
    /** Load error for the first page (the thread shows it with Try again). */
    error,
    peer: visibleData?.peer ?? null,
    /** The room's details (global or school); null otherwise. */
    room: visibleData?.room ?? null,
    /** The school room's school; null otherwise. */
    school: visibleData?.school ?? null,
    /** The friend group's details (name, members, the viewer's role); null otherwise. */
    group: visibleData?.group ?? null,
    /** The other members' delivery and read markers and typing signals (§13); empty in the room. */
    receipts: visibleData?.receipts ?? [],
    messages,
    hasEarlier: visibleData?.hasEarlier ?? false,
    muted: visibleData?.muted ?? false,
    pause: visibleData?.pause ?? null,
    lastReadSeq,
    initialReadSeq,
    /** Two or more polls in a row failed. */
    reconnecting: failures >= 2,
    /** The event stream is connected (see useChatInbox). */
    live,
    outgoing: entry.outgoing.filter((item) => !shown.has(item.clientId)),
    /** The draft kept in memory for this chat; the composer owns the live value. */
    initialDraft: entry.draft,
    saveDraft,
    /** The message the next send quotes, or null. */
    reply: entry.reply,
    setReply,
    send,
    react,
    retry,
    discard,
    loadEarlier,
    loadingEarlier,
    pollNow,
    markRead,
    setMuted,
    deleteMessage,
    editMessage,
    editOwn,
    /** The viewer's own message the composer is rewriting, or null. */
    editing: entry.editing,
    setEditing,
    search,
    signalTyping,
  };
}

export type ChatThread = ReturnType<typeof useChatThread>;

/* ---------- Phone thread sizing ---------- */

/**
 * While a phone thread is mounted, sets `--chat-h` on <html> to the visual viewport height minus the
 * top bar, so the composer stays above the on-screen keyboard (iOS Safari ignores interactive-widget).
 *
 * `pinPage` also holds the page itself at the top. iOS keeps the layout viewport tall under the keyboard, and on
 * focus (and again while typing) it pans the page up to show the field, which leaves the thread scrolled off screen
 * even though the column already fits above the keyboard. Only the log scrolls in a phone thread, so any page
 * offset is undone. A field in a dialog or sheet (rendered outside #main) is left alone: those sit against the
 * layout viewport and need the pan to clear the keyboard.
 */
export function useChatViewport(active: boolean, pinPage = false): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const update = () => {
      const topbar = document.querySelector<HTMLElement>('.app-topbar');
      const height = (viewport?.height ?? window.innerHeight) - (topbar?.offsetHeight ?? 0);
      root.style.setProperty('--chat-h', `${Math.max(0, Math.round(height))}px`);
      if (!pinPage || (window.scrollY <= 0 && (viewport?.offsetTop ?? 0) <= 0)) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && !document.getElementById('main')?.contains(focused)) return;
      window.scrollTo(0, 0);
    };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, { passive: true });
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update);
      root.style.removeProperty('--chat-h');
    };
  }, [active, pinPage]);
}
