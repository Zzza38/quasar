import { mergedOwnerLogin, ownerMerged, pinnedOwner } from './owner-link';
// WebGFA signs in members through its loopback proxy. Only the tool build accepts these headers.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { IN_WEBGFA } from '@/lib/base-path';
import { LinkIssue, protectedAccount, pairFor } from './account-links';
import type { Db } from './db';

export type WebgfaUser = { id: string; username: string; email: string; emailVerified?: boolean; session?: string; signedAt?: number };
/** What WebGFA vouched for on this request. `trusted` is false unless the bridge secret matched in tool mode. */
export type Bridge =
  | { trusted: false }
  | { trusted: true; origin: string | null; user: WebgfaUser | null };

/** Prefix of the placeholder google_sub of an account made from WebGFA. Real Google subs are all digits. */
export const WEBGFA_SUB_PREFIX = 'webgfa:';

const NOT_TRUSTED: Bridge = { trusted: false };
const MAX_USER_HEADER = 2048;

const userSchema = z.strictObject({
  // Printable text only, so the name can't smuggle control characters into logs or the support screens.
  username: z.string().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  id: z.uuid(),
  emailVerified: z.boolean().optional(),
  signedAt: z.number().int().nonnegative().optional(),
  session: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  email: z.email().max(254).toLowerCase(),
});

function sameSecret(given: string, expected: string): boolean {
  // Hashing first gives timingSafeEqual equal lengths without revealing the secret's length.
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** The visitor WebGFA vouches for, or null for a guest, a missing header or one that does not parse exactly. */
export function parseUserHeader(value: string | null): WebgfaUser | null {
  if (!value || value.length > MAX_USER_HEADER || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return null;
  try {
    const parsed = userSchema.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** `x-webgfa-origin` when it is exactly an http(s) origin (no path, credentials or trailing slash). */
function parseOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value ? value : null;
  } catch {
    return null;
  }
}

/**
 * Reads WebGFA's headers. Outside tool mode they mean nothing and are ignored completely; in tool mode they count
 * only when `x-webgfa-bridge` matches the configured secret, and an empty or unset secret matches nothing.
 */
export function readBridge(headers: Pick<Headers, 'get'>, { tool = IN_WEBGFA, secret = process.env.WEBGFA_BRIDGE_SECRET }: { tool?: boolean; secret?: string } = {}): Bridge {
  if (!tool || !secret || secret.length < 32) return NOT_TRUSTED;
  const given = headers.get('x-webgfa-bridge');
  if (!given || !sameSecret(given, secret)) return NOT_TRUSTED;
  return { trusted: true, origin: parseOrigin(headers.get('x-webgfa-origin')), user: parseUserHeader(headers.get('x-webgfa-user')) };
}

/**
 * The origin a state-changing tool request must come from: WebGFA's public origin, as the bridge reports it. Null
 * (refuse) when the bridge secret did not match, so a browser-supplied x-webgfa-origin is never believed.
 */
export function bridgeOrigin(headers: Pick<Headers, 'get'>, options?: { tool?: boolean; secret?: string }): string | null {
  const bridge = readBridge(headers, options);
  return bridge.trusted ? bridge.origin : null;
}

/** WebGFA assigns a random identifier that survives email and name changes. */
export function webgfaKey(user: WebgfaUser): string {
  return user.id;
}

type AccountRow = { user_id: string; suspended_at: string | null; email: string; google_sub: string; staff: number };
const accountColumns = `u.id user_id, u.suspended_at, u.email, u.google_sub, EXISTS(SELECT 1 FROM staff_roles WHERE user_id=u.id) staff`;
function linkedAccount(db: Db, user: WebgfaUser): AccountRow | undefined {
  return db.prepare(`SELECT ${accountColumns} FROM webgfa_accounts w JOIN users u ON u.id=w.user_id WHERE w.webgfa_key=?`).get(webgfaKey(user)) as AccountRow | undefined;
}

/**
 * Where a tool request stands: no trusted WebGFA session (`guest`), a WebGFA account with no Quasar account yet
 * (`new`), a suspended Quasar account, or the signed-in account.
 */
export type WebgfaState =
  | { kind: 'guest' }
  | { kind: 'new'; username: string }
  | { kind: 'suspended'; username: string }
  | { kind: 'linked'; userId: string; username: string };

export function webgfaState(db: Db, bridge: Bridge): WebgfaState {
  if (!bridge.trusted || !bridge.user) return { kind: 'guest' };
  const row = linkedAccount(db, bridge.user);
  if (!row) return { kind: 'new', username: bridge.user.username };
  // Even a missing owner configuration must never downgrade this mapping to an ordinary login.
  if (ownerMerged(db, row.user_id)) return mergedOwnerLogin(db, row.user_id, bridge.user)
    ? { kind: 'linked', userId: row.user_id, username: bridge.user.username }
    : { kind: 'suspended', username: bridge.user.username };
  if (row.suspended_at || protectedAccount(row)) return { kind: 'suspended', username: bridge.user.username };
  return { kind: 'linked', userId: row.user_id, username: bridge.user.username };
}

/** The tool's equivalent of a session: the linked account, unless it is suspended. Never a recent Google sign-in. */
export function authFromBridge(db: Db, bridge: Bridge): { userId: string | null; authAt: null } {
  const state = webgfaState(db, bridge);
  return { userId: state.kind === 'linked' ? state.userId : null, authAt: null };
}

/**
 * Creates the Quasar account for a WebGFA account, or returns the one that already exists. The check and both
 * inserts are one immediate transaction keyed on webgfa_key, so a double click or two tabs make one account.
 */
export function createWebgfaAccount(db: Db, user: WebgfaUser, now = new Date()): { userId: string; created: boolean } {
  return db.transaction(() => {
    const existing = linkedAccount(db, user);
    if (existing) return { userId: existing.user_id, created: false };
    const matches = db.prepare(`SELECT ${accountColumns} FROM users u WHERE (lower(u.email)=? AND google_sub NOT LIKE 'webgfa:%')
      OR u.id IN (SELECT user_id FROM google_logins WHERE lower(email)=?) LIMIT 2`)
      .all(user.email.toLowerCase(), user.email.toLowerCase()) as AccountRow[];
    if (matches.length && !user.emailVerified) throw new VerifyMailbox();
    const matched = matches[0];
    // A verified mailbox can create an isolated workspace for the pinned owner. Opening
    // the real owner schedule still requires a new Google proof and a session-bound grant.
    const separate = matches.length === 1 && !matched.suspended_at && pinnedOwner(matched)
      && user.id === process.env.WEBGFA_OWNER_ID?.trim() && !pairFor(db, matched.user_id);
    if (matched && !separate) {
      if (matches.length !== 1 || matched.suspended_at || protectedAccount(matched) || pairFor(db, matched.user_id)
        || db.prepare('SELECT 1 FROM webgfa_accounts WHERE user_id=?').get(matched.user_id))
        throw new LinkIssue('This address cannot be linked automatically. Sign in on Quasar to check the account.');
      db.prepare('INSERT INTO webgfa_accounts(webgfa_key,user_id,username,signup_email,created_at) VALUES(?,?,?,?,?)')
        .run(user.id, matched.user_id, user.username, user.email, now.toISOString());
      return { userId: matched.user_id, created: false };
    }
    const userId = randomUUID();
    const at = now.toISOString();
    // users.email is a Google identity used for owner and school permissions. Keep the signup contact separate.
    db.prepare('INSERT INTO users(id,google_sub,email,google_name,google_picture,created_at) VALUES(?,?,?,?,?,?)')
      .run(userId, `${WEBGFA_SUB_PREFIX}${randomUUID()}`, '', user.username.slice(0, 160), '', at);
    db.prepare('INSERT INTO webgfa_accounts(webgfa_key,user_id,username,signup_email,created_at) VALUES(?,?,?,?,?)').run(webgfaKey(user), userId, user.username, user.email, at);
    if (user.emailVerified && !separate) db.prepare('INSERT INTO verified_webgfa_signups VALUES(?,?)').run(userId, user.email.toLowerCase());
    return { userId, created: true };
  }).immediate();
}

export function webgfaProfile(db: Db, userId: string) {
  return db.prepare('SELECT username AS webgfaUsername, signup_email AS webgfaEmail FROM webgfa_accounts WHERE user_id=?').get(userId) as
    { webgfaUsername: string; webgfaEmail: string } | undefined;
}

export class VerifyMailbox extends Error {}

// Called inside the Google sign-in transaction, after Google has verified the address.
export function attachGoogleLogin(db: Db, sub: string, email: string) {
  if (protectedAccount({ google_sub: sub, email, staff: 0 }) ||
      db.prepare('SELECT 1 FROM users WHERE google_sub=? OR lower(email)=?').get(sub, email) ||
      db.prepare('SELECT 1 FROM google_logins WHERE google_sub=? OR lower(email)=?').get(sub, email)) return;
  const rows = db.prepare(`SELECT ${accountColumns} FROM verified_webgfa_signups v JOIN users u ON v.user_id=u.id
    WHERE v.email=? LIMIT 2`).all(email) as AccountRow[];
  const row = rows[0];
  if (rows.length !== 1 || row.suspended_at || protectedAccount(row)) return;
  if (row.google_sub.startsWith(WEBGFA_SUB_PREFIX)) {
    db.prepare('UPDATE users SET google_sub=?, email=? WHERE id=?').run(sub, email, row.user_id);
  } else {
    // A WebGFA-only profile can merge into a Google profile before its first Google sign-in.
    db.prepare('INSERT INTO google_logins VALUES(?,?,?)').run(sub, row.user_id, email);
  }
  db.prepare('DELETE FROM verified_webgfa_signups WHERE user_id=?').run(row.user_id);
}
