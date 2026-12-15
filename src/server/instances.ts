/**
 * Instance watch, the receiving side. Every production Quasar server, including copies other people run, announces
 * itself on startup (src/server/instance-ping.ts) with POST /api/instances. This stores one row per origin, alerts the
 * owner by web push the first time an origin that isn't ours appears, and lists them for /admin → Copies. All of it
 * exists only on the real site (src/server/real-site.ts): anywhere else the route is a 404 and the list refuses.
 *
 * The ping carries no user data. `last_ip` is the address of the server that pinged, kept to find its host. A server
 * that could not work out its public address pings without one; it is stored under `unknown:<repo or IP>`.
 */

import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { Db } from './db';
import { NotificationService } from './notifications';
import { isRealSite } from './real-site';
import { siteOrigin } from './site';

export const INSTANCE_BODY_LIMIT = 4 * 1024;
export const INSTANCE_ROW_LIMIT = 500;
export const INSTANCE_RATE_LIMIT = 10;
export const INSTANCE_RATE_WINDOW_MS = 60 * 60_000;
/** New-copy alerts across all senders per window, so a flood of made-up origins can't flood the owner's phone. */
export const INSTANCE_ALERT_LIMIT = 20;

/**
 * The site's own hosts: the live domain, its www alias, and the domain Quasar moved from (src/app/domain-move.test.ts,
 * next.config.ts). siteOrigin() is added at check time, so a server's own NEXTAUTH_URL always counts as ours.
 */
export const OUR_HOSTS = ['getquasarapp.com', 'www.getquasarapp.com', 'quasar.ziona.dev'] as const;

const httpUrl = (value: string) => { try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:'; } catch { return false; } };
const isOrigin = (value: string) => { try { return new URL(value).origin === value; } catch { return false; } };
const noSecrets = (value: string) => { try { const url = new URL(value); return !url.username && !url.password && !url.search && !url.hash; } catch { return false; } };

export const instancePingSchema = z.object({
  url: z.string().max(300).refine(httpUrl, 'Not an http(s) address').refine(isOrigin, 'Not an origin').nullish(),
  repo: z.string().max(300).refine(httpUrl, 'Not an http(s) address').refine(noSecrets, 'Has credentials or a query').optional(),
  commit: z.string().max(40).regex(/^[0-9a-f]+$/i).optional(),
  version: z.string().max(40).optional(),
});
export type InstancePingInput = z.infer<typeof instancePingSchema>;

/**
 * `key` is the row's origin column: the server's origin, or `unknown:<repo or IP>` when it sent no address.
 * `address` is the origin, or null for those. `ip` is the address the latest ping came from.
 */
export type InstanceRow = { key: string; address: string | null; repo: string | null; commit: string | null; version: string | null; firstSeen: string; lastSeen: string; pings: number; ip: string | null; ours: boolean };

const UNKNOWN_PREFIX = 'unknown:';
/** The row key for a ping: its origin, or for a server that sent none, its repository, else the address it pinged from. */
export function instanceKey(input: Pick<InstancePingInput, 'url' | 'repo'>, ip: string | null): string {
  return input.url ?? `${UNKNOWN_PREFIX}${input.repo ?? ip ?? 'unknown'}`;
}

/** True when an origin is the site itself: the live domain, an old one, or this server's own NEXTAUTH_URL. */
export function isOurOrigin(origin: string, site: string = siteOrigin()): boolean {
  if (origin.startsWith(UNKNOWN_PREFIX)) return false;
  let host: string;
  try { host = new URL(origin).hostname.toLowerCase(); } catch { return false; }
  const own = (() => { try { return new URL(site).hostname.toLowerCase(); } catch { return ''; } })();
  return (OUR_HOSTS as readonly string[]).includes(host) || (!!own && own !== 'localhost' && host === own);
}

/** A fixed-window counter per key, in memory. Old windows are dropped as the map grows, so it stays bounded. */
export class WindowLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly maxKeys = 10_000) {}
  allow(key: string, now = Date.now()): boolean {
    let entry = this.windows.get(key);
    if (!entry || now - entry.start >= this.windowMs) {
      if (!entry && this.windows.size >= this.maxKeys) {
        for (const [other, value] of this.windows) if (now - value.start >= this.windowMs) this.windows.delete(other);
        // Still full: forget the oldest key rather than grow.
        if (this.windows.size >= this.maxKeys) this.windows.delete(this.windows.keys().next().value!);
      }
      entry = { start: now, count: 0 };
      this.windows.set(key, entry);
    }
    entry.count++;
    return entry.count <= this.limit;
  }
}

/**
 * Stores one ping: a new origin gets a row, a known one its latest repo, commit, version, time and address and one
 * more ping. Only the INSTANCE_ROW_LIMIT most recently seen origins are kept. `isNew` is true for a first sighting.
 */
export function recordInstance(db: Db, input: InstancePingInput, meta: { ip: string | null; now?: Date }): { key: string; isNew: boolean } {
  const at = (meta.now ?? new Date()).toISOString();
  const key = instanceKey(input, meta.ip);
  return db.transaction(() => {
    const row = db.prepare(`INSERT INTO instances(origin,repo,commit_sha,version,first_seen,last_seen,pings,last_ip) VALUES(@origin,@repo,@commit,@version,@at,@at,1,@ip)
      ON CONFLICT(origin) DO UPDATE SET repo=excluded.repo,commit_sha=excluded.commit_sha,version=excluded.version,last_seen=excluded.last_seen,pings=instances.pings+1,last_ip=excluded.last_ip
      RETURNING pings`).get({ origin: key, repo: input.repo ?? null, commit: input.commit?.toLowerCase() ?? null, version: input.version ?? null, at, ip: meta.ip }) as { pings: number };
    db.prepare('DELETE FROM instances WHERE origin NOT IN (SELECT origin FROM instances ORDER BY last_seen DESC, origin LIMIT ?)').run(INSTANCE_ROW_LIMIT);
    return { key, isNew: row.pings === 1 };
  }).immediate();
}

/** Every stored origin for /admin → Copies: copies that aren't ours first, each group newest first. */
export function listInstances(db: Db, site: string = siteOrigin()): InstanceRow[] {
  const rows = db.prepare('SELECT origin AS key, repo, commit_sha AS "commit", version, first_seen AS firstSeen, last_seen AS lastSeen, pings, last_ip AS ip FROM instances ORDER BY first_seen DESC, origin').all() as Omit<InstanceRow, 'ours' | 'address'>[];
  const marked = rows.map(row => ({ ...row, address: row.key.startsWith(UNKNOWN_PREFIX) ? null : row.key, ours: isOurOrigin(row.key, site) }));
  return [...marked.filter(row => !row.ours), ...marked.filter(row => row.ours)];
}

/** admin.instances: the list on the real site; anywhere else the procedure does not exist. */
export function listCopies(db: Db): InstanceRow[] {
  if (!isRealSite()) throw new TRPCError({ code: 'NOT_FOUND' });
  return listInstances(db);
}

export type NewInstance = { key: string; address: string | null; repo: string | null; ip: string | null };

/** The push payload for a new copy: the service worker shows this body under a fixed title and opens /admin. */
export function instanceAlertPayload(instance: NewInstance): string {
  const body = [instance.address ?? 'Address unknown', instance.repo ?? (instance.address ? null : instance.ip)].filter(Boolean).join(' · ');
  return JSON.stringify({ kind: 'instance', tag: `quasar-instance-${instance.key}`.slice(0, 200), url: '/admin', body });
}

/**
 * Pushes the new-copy alert to the owner's browsers. The owner is found the way Service.isAdmin finds them: the account
 * whose email is OWNER_EMAIL (case-insensitive) and, when OWNER_GOOGLE_SUB is set, whose Google ID matches it. Without
 * VAPID keys, an owner, or an enrolled browser, it quietly does nothing.
 */
export async function alertOwner(db: Db, instance: NewInstance, options: { notifications?: NotificationService; ownerEmail?: string; ownerSub?: string } = {}): Promise<number> {
  const email = (options.ownerEmail ?? process.env.OWNER_EMAIL ?? '').trim().toLowerCase();
  const sub = (options.ownerSub ?? process.env.OWNER_GOOGLE_SUB ?? '').trim();
  if (!email) return 0;
  const notifications = options.notifications ?? new NotificationService(db);
  if (!notifications.config().enabled) return 0;
  const owners = (db.prepare('SELECT DISTINCT u.id, u.email, u.google_sub AS sub FROM users u JOIN push_subscriptions p ON p.owner_id=u.id ORDER BY u.id').all() as { id: string; email: string; sub: string }[])
    .filter(user => user.email.toLowerCase() === email && (!sub || user.sub === sub));
  let sent = 0;
  for (const owner of owners) sent += (await notifications.pushToAccount(owner.id, instanceAlertPayload(instance))).sent;
  return sent;
}

/** The pinging server's address: Cloudflare's CF-Connecting-IP, else the first X-Forwarded-For hop. */
export function clientIp(request: Request): string | null {
  const ip = request.headers.get('cf-connecting-ip')?.trim() || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return ip ? ip.slice(0, 64) : null;
}

/** Reads at most `limit` bytes of the body as text; null when it is longer. */
async function readCappedText(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > limit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

type Deps = {
  db: () => Db;
  limiter?: WindowLimiter;
  alertLimiter?: WindowLimiter;
  site?: () => string;
  now?: () => Date;
  alert?: (db: Db, instance: NewInstance) => Promise<unknown>;
};

const noContent = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

/** POST /api/instances. 204 for a valid ping (stored unless over the rate limit), 400 for anything else. */
export function instancesHandler(deps: Deps) {
  const limiter = deps.limiter ?? new WindowLimiter(INSTANCE_RATE_LIMIT, INSTANCE_RATE_WINDOW_MS);
  const alertLimiter = deps.alertLimiter ?? new WindowLimiter(INSTANCE_ALERT_LIMIT, INSTANCE_RATE_WINDOW_MS);
  const alert = deps.alert ?? ((db: Db, instance: NewInstance) => alertOwner(db, instance));
  return async function POST(request: Request): Promise<Response> {
    const text = await readCappedText(request, INSTANCE_BODY_LIMIT).catch(() => null);
    if (text === null) return new Response('Invalid ping', { status: 400 });
    let json: unknown;
    try { json = JSON.parse(text); } catch { return new Response('Invalid ping', { status: 400 }); }
    const parsed = instancePingSchema.safeParse(json);
    if (!parsed.success) return new Response('Invalid ping', { status: 400 });
    const ip = clientIp(request);
    const now = deps.now?.() ?? new Date();
    // Over the limit still looks like success, so a sender learns nothing from it.
    if (!limiter.allow(ip ?? 'unknown', now.getTime())) return noContent();
    try {
      const db = deps.db();
      const { key, isNew } = recordInstance(db, parsed.data, { ip, now });
      if (isNew && !isOurOrigin(key, deps.site?.() ?? siteOrigin()) && alertLimiter.allow('owner', now.getTime())) {
        // Fire and forget: the sender never waits on the owner's push.
        const instance: NewInstance = { key, address: parsed.data.url ?? null, repo: parsed.data.repo ?? null, ip };
        void Promise.resolve().then(() => alert(db, instance)).catch(() => undefined);
      }
    } catch {
      return new Response('Unavailable', { status: 503 });
    }
    return noContent();
  };
}
