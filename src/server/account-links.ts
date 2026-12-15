import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db';

export class LinkIssue extends Error {}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
// Pre-rollout codes were consent to pairing only. Domain-separate new proofs so
// neither an old tab nor a previously issued code can opt someone into merging.
const mergeDigest = (code: string) => digest('permanent-merge-v1:' + code);
const lifetime = 10 * 60_000;
type Member = { id: string; email: string; google_sub: string; session_epoch: number; suspended_at: string | null; staff: number };

function member(db: Db, id: string) {
  return db.prepare(`SELECT id, email, google_sub, session_epoch, suspended_at,
    EXISTS(SELECT 1 FROM staff_roles WHERE user_id=u.id) AS staff FROM users u WHERE id=?`).get(id) as Member | undefined;
}

export function protectedAccount(row: Pick<Member, 'staff' | 'email' | 'google_sub'>) {
  return row.google_sub.startsWith('email:') || !!row.staff || !!(row.email && row.email.toLowerCase() === process.env.OWNER_EMAIL?.trim().toLowerCase())
    || row.google_sub === process.env.OWNER_GOOGLE_SUB;
}

function eligible(db: Db, id: string) {
  const row = member(db, id);
  if (!row || row.suspended_at || protectedAccount(row) ||
      db.prepare('SELECT 1 FROM owner_webgfa_merges WHERE owner=?').get(id)) throw new LinkIssue('This account cannot be connected.');
  return row;
}

type Pair = { main: string; second: string; linked_at: number; main_epoch: number; second_epoch: number; initiating_session: string };
export function pairFor(db: Db, id: string) {
  return db.prepare('SELECT * FROM account_pairs WHERE main=? OR second=?').get(id, id) as Pair | undefined;
}

// Selection belongs to this sign-in only. A session issued before pairing cannot gain access to another workspace.
export function usablePair(db: Db, id: string, session: string, signedAt: number) {
  const pair = pairFor(db, id);
  if (!pair || (signedAt < pair.linked_at && !(id === pair.main && session === pair.initiating_session))) return;
  const primary = member(db, pair.main);
  const other = member(db, pair.second);
  if (!primary || !other || primary.suspended_at || other.suspended_at || protectedAccount(primary) || protectedAccount(other)) return;
  if (primary.session_epoch !== pair.main_epoch || other.session_epoch !== pair.second_epoch) return;
  return pair;
}

export function selectedWorkspace(db: Db, id: string, session: string, signedAt: number) {
  const pair = usablePair(db, id, session, signedAt);
  if (!pair) return id;
  const choice = db.prepare('SELECT selected FROM workspace_choices WHERE session=? AND expires_at>?').pluck().get(session, Date.now());
  return choice === pair.second ? pair.second : pair.main;
}

export function workspaceSession(id: string, signedAt: number) {
  return digest(JSON.stringify([id, signedAt]));
}

export function selectWorkspace(db: Db, id: string, session: string, signedAt: number, target: string) {
  const pair = usablePair(db, id, session, signedAt);
  if (!pair || (target !== pair.main && target !== pair.second)) throw new LinkIssue('Sign in again to switch workspaces.');
  eligible(db, id);
  const row = eligible(db, target);
  db.prepare('DELETE FROM workspace_choices WHERE expires_at<=?').run(Date.now());
  db.prepare('INSERT OR REPLACE INTO workspace_choices VALUES(?,?,?,?)').run(session, target, row.session_epoch, Date.now() + 30 * 86400_000);
}

/** A code can only be minted from the Google login itself, never from a delegated workspace. */
export function issueGoogleCode(db: Db, id: string, authAt: number | null, now = Date.now()) {
  return db.transaction(() => mintGoogleCode(db, id, authAt, now)).immediate();
}

function mintGoogleCode(db: Db, id: string, authAt: number | null, now: number) {
  // Explain restrictions only to the person who just signed in. Other flows can inspect a second account.
  if (!authAt || now < authAt || now - authAt > lifetime)
    throw new LinkIssue('Sign in with Google again, then tap Get one-time code within 10 minutes.');
  const user = member(db, id);
  if (!user || user.suspended_at) throw new LinkIssue('This Quasar account is unavailable. Choose another Google account.');
  if (!user.email || user.google_sub.startsWith('webgfa:') || user.google_sub.startsWith('email:'))
    throw new LinkIssue('You need a Google sign-in to get a code. Choose another Google account.');
  if (protectedAccount(user))
    throw new LinkIssue('Quasar owner and staff accounts cannot connect to WebGFA. Tap Choose another Google account and sign in with a regular account you own.');
  if (pairFor(db, id) || db.prepare('SELECT 1 FROM webgfa_accounts WHERE user_id=?').get(id))
    throw new LinkIssue('This Google account is already connected. Tap Choose another Google account and select one you haven’t connected yet.');
  const code = randomBytes(18).toString('base64url');
  db.prepare('DELETE FROM google_pair_codes WHERE expires_at<=? OR user_id=?').run(now, id);
  db.prepare('INSERT INTO google_pair_codes VALUES(?,?,?,?)').run(mergeDigest(code), id, user.session_epoch, now + lifetime);
  return { code, email: user.email };
}

export function pairGoogle(db: Db, main: string, code: string, expectedEmail: string, session: string, now = Date.now()) {
  return db.transaction(() => {
    const primary = eligible(db, main);
    if (db.prepare('SELECT 1 FROM owner_workspace_access WHERE main=? AND expires_at>?').get(main, now))
      throw new LinkIssue('Disconnect your Quasar owner workspace before connecting another Google account.');
    const proof = db.prepare('SELECT user_id,epoch FROM google_pair_codes WHERE hash=? AND expires_at>?').get(mergeDigest(code), now) as { user_id: string; epoch: number } | undefined;
    if (!proof) throw new LinkIssue('This code is invalid, expired or from the old connection flow. Get a new code on Quasar.');
    const other = eligible(db, proof.user_id);
    if (other.email.toLowerCase() !== expectedEmail.trim().toLowerCase() || other.session_epoch !== proof.epoch || other.id === main || pairFor(db, main) || pairFor(db, other.id)
      || db.prepare('SELECT 1 FROM webgfa_accounts WHERE user_id=?').get(other.id))
      throw new LinkIssue('Use a different, unlinked Google account.');
    db.prepare('DELETE FROM google_pair_codes WHERE user_id IN (?,?)').run(main, other.id);
    db.prepare('INSERT INTO account_pairs(main,second,linked_at,main_epoch,second_epoch,initiating_session) VALUES(?,?,?,?,?,?)').run(main, other.id, now, primary.session_epoch, other.session_epoch, session);
    return other.email;
  }).immediate();
}
