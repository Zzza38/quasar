// The owner grants a single WebGFA session access to tasks and the schedule. This is never
// an account_pair: normal pairing, merging, and the owner's direct sign-in cannot follow it.
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db';
import type { WebgfaUser } from './webgfa';
import { LinkIssue, pairFor, protectedAccount } from './account-links';

type Identity = { id: string; google_sub: string; email: string; session_epoch: number; suspended_at: string | null; staff: number };
type Target = Identity & { webgfa_key: string; username: string; signup_email: string };
const columns = `u.id,u.google_sub,u.email,u.session_epoch,u.suspended_at,
  EXISTS(SELECT 1 FROM staff_roles WHERE user_id=u.id) staff`;
const pin = () => process.env.WEBGFA_OWNER_ID?.trim() || '';
export function pinnedOwner(row: Pick<Identity, 'google_sub' | 'email' | 'staff'>) {
  return !row.staff && !!row.email && row.email.toLowerCase() === process.env.OWNER_EMAIL?.trim().toLowerCase()
    && !!row.google_sub && !row.google_sub.includes(':') && row.google_sub === process.env.OWNER_GOOGLE_SUB?.trim();
}
function ownerAccount(db: Db) {
  const row = db.prepare(`SELECT ${columns} FROM users u WHERE u.google_sub=?`).get(process.env.OWNER_GOOGLE_SUB?.trim() || '') as Identity | undefined;
  if (!row || !pinnedOwner(row) || row.suspended_at || pairFor(db, row.id) ||
      db.prepare('SELECT 1 FROM webgfa_accounts WHERE user_id=?').get(row.id)) return;
  return row;
}
export function ownerTarget(db: Db) {
  if (!pin()) return;
  const row = db.prepare(`SELECT ${columns},w.webgfa_key,w.username,w.signup_email FROM webgfa_accounts w
    JOIN users u ON u.id=w.user_id WHERE w.webgfa_key=?`).get(pin()) as Target | undefined;
  if (!row || row.suspended_at || protectedAccount(row) || pairFor(db, row.id)) return;
  return row;
}
export function ownerCandidate(db: Db, id: string, user?: WebgfaUser) {
  if (!user || user.id !== pin()) return;
  const target = ownerTarget(db);
  if (target?.id === id && user.email.toLowerCase() === target.signup_email.toLowerCase() && user.username === target.username) return target;
}

// A change to either account, the UUID pin or the target mailbox invalidates the proof.
function binding(owner: Identity, target: Target) {
  return createHash('sha256').update(JSON.stringify([owner.id, owner.google_sub, owner.email, owner.session_epoch,
    target.webgfa_key, target.id, target.username, target.signup_email, target.session_epoch])).digest('hex');
}
const digest = (code: string) => createHash('sha256').update(code).digest('hex');
export function issueOwnerCode(db: Db, id: string, authAt: number | null, now = Date.now()) {
  return db.transaction(() => {
    const owner = ownerAccount(db);
    const target = ownerTarget(db);
    if (!owner || owner.id !== id || !authAt || authAt > now || now - authAt >= 600_000)
      throw new LinkIssue('Sign in again with your Quasar owner Google account to get a new code.');
    if (!target) throw new LinkIssue('Open Quasar from Tools in your own WebGFA account first. Then come back here.');
    const code = randomBytes(18).toString('base64url');
    db.prepare('INSERT OR REPLACE INTO owner_link_codes VALUES (?,?,?,?,?)')
      .run(owner.id, target.id, digest(code), binding(owner, target), now + 600_000);
    return { code, email: owner.email, protected: true };
  }).immediate();
}

export function connectOwner(db: Db, id: string, user: WebgfaUser | undefined, code: string, email: string, now = Date.now()) {
  return db.transaction(() => {
    const target = ownerCandidate(db, id, user);
    const owner = ownerAccount(db);
    if (!owner || !target || !user?.emailVerified || !user.session || owner.email.toLowerCase() !== email.trim().toLowerCase())
      throw new LinkIssue('Use the verified WebGFA account shown on the Google verification page.');
    const key = binding(owner, target);
    const used = db.prepare('DELETE FROM owner_link_codes WHERE owner=? AND main=? AND digest=? AND binding=? AND expires_at>?')
      .run(owner.id, target.id, digest(code), key, now);
    if (!used.changes) throw new LinkIssue('This code is invalid or expired. Get a new code from Quasar.');
    db.prepare('INSERT OR REPLACE INTO owner_workspace_access(owner,main,binding,session,selected,expires_at) VALUES (?,?,?,?,0,?)')
      .run(owner.id, target.id, key, user.session, now + 30 * 86_400_000);
    return owner.email;
  }).immediate();
}

export function ownerAccess(db: Db, id: string, user?: WebgfaUser, directOwner = false) {
  if (!directOwner && (!user?.session || !user.emailVerified || user.id !== pin())) return;
  const target = directOwner ? ownerTarget(db) : ownerCandidate(db, id, user);
  const owner = ownerAccount(db);
  if (!target || !owner || (directOwner && owner.id !== id)) return;
  const grant = db.prepare('SELECT session,selected,expires_at FROM owner_workspace_access WHERE owner=? AND main=? AND binding=? AND expires_at>?')
    .get(owner.id, target.id, binding(owner, target), Date.now()) as { session: string; selected: number; expires_at: number } | undefined;
  if (!grant || (!directOwner && grant.session !== user?.session)) return;
  const limited = !directOwner && !!grant.selected;
  return { owner, target, limited, expiresAt: grant.expires_at, current: limited || directOwner ? owner.id : target.id, session: grant.session };
}

export function updateOwnerAccess(db: Db, access: NonNullable<ReturnType<typeof ownerAccess>>, target?: string) {
  const { owner, target: main, session } = access;
  if (target === undefined) {
    db.transaction(() => {
      db.prepare('DELETE FROM owner_workspace_access WHERE owner=? AND main=? AND session=?').run(owner.id, main.id, session);
      db.prepare('DELETE FROM owner_link_codes WHERE owner=?').run(owner.id);
    }).immediate();
    return;
  }
  if (target !== owner.id && target !== main.id) throw new LinkIssue('Choose one of your connected workspaces.');
  db.prepare('UPDATE owner_workspace_access SET selected=? WHERE owner=? AND main=? AND session=?')
    .run(Number(target === owner.id), owner.id, main.id, session);
}
