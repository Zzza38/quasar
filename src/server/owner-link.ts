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

// A permanent merge is an operator action, never an account-link API action. It keeps
// the original Google identity. The WebGFA mailbox isn't a second Google login.
function permanentBinding(owner: Identity, web: WebgfaUser) {
  return digest(JSON.stringify([owner.id, owner.google_sub, owner.email.toLowerCase(),
    web.id, web.username, web.email.toLowerCase()]));
}

export function ownerMerged(db: Db, id: string) {
  return !!db.prepare('SELECT 1 FROM owner_webgfa_merges WHERE owner=?').get(id);
}

export function mergedOwnerLogin(db: Db, id: string, web: WebgfaUser) {
  if (web.id !== pin() || !web.emailVerified || !web.session) return false;
  const row = db.prepare(`SELECT ${columns},w.username,w.signup_email,m.binding
    FROM owner_webgfa_merges m JOIN users u ON u.id=m.owner
    JOIN webgfa_accounts w ON w.user_id=u.id AND w.webgfa_key=m.webgfa_key
    WHERE u.id=? AND m.webgfa_key=?`).get(id, web.id) as (Target & { binding: string }) | undefined;
  return !!row && !row.suspended_at && pinnedOwner(row) && row.username === web.username
    && row.signup_email.toLowerCase() === web.email.toLowerCase()
    && row.binding === permanentBinding(row, web) && !pairFor(db, id);
}

/** Retire only an untouched setup placeholder, after rechecking the existing one-use Google proof. */
export function mergeEmptyOwner(db: Db, web: WebgfaUser) {
  return db.transaction(() => {
    const target = ownerTarget(db);
    const proof = target && ownerAccess(db, target.id, web);
    if (!proof) throw new LinkIssue('A live verified owner connection is required.');
    const { owner, target: source } = proof;
    const blank = db.prepare(`SELECT 1 FROM users WHERE id=? AND google_sub GLOB 'webgfa:*' AND email=''
      AND display_name='' AND full_name='' AND school_id IS NULL AND reviewed_version IS NULL
      AND google_name=? AND google_picture='' AND chat_push=1 AND avatar IS NULL AND avatar_mime=''
      AND avatar_version=0 AND avatar_hidden=0 AND now_split=0 AND now_card=2 AND suspended_reason IS NULL`)
      .get(source.id, source.username);
    if (!blank) throw new LinkIssue('WebGFA setup has profile data. Stop and review before merging.');
    // Never promote a signup mailbox to an alias for the Google owner. A mismatched
    // mailbox will remain in the foreign key inventory below and abort the merge.
    db.prepare('DELETE FROM verified_webgfa_signups WHERE user_id=? AND email=?').run(source.id, source.signup_email.toLowerCase());
    const allowed = new Set(['webgfa_accounts.user_id', 'owner_workspace_access.main', 'owner_link_codes.main']);
    const refs = db.prepare(`SELECT m.name AS tbl,f."from" AS col FROM sqlite_master m,pragma_foreign_key_list(m.name) f
      WHERE m.type='table' AND f."table"='users'`).all() as { tbl: string; col: string }[];
    for (const { tbl, col } of refs) {
      if (allowed.has(tbl + '.' + col)) continue;
      if (!/^\w+$/.test(tbl) || !/^\w+$/.test(col) || db.prepare(`SELECT 1 FROM "${tbl}" WHERE "${col}"=? LIMIT 1`).get(source.id))
        throw new LinkIssue('WebGFA setup has related data. Stop and review before merging.');
    }
    if (db.prepare('SELECT 1 FROM google_logins WHERE user_id=?').get(owner.id)
        || db.prepare('SELECT 1 FROM verified_webgfa_signups WHERE user_id=?').get(owner.id))
      throw new LinkIssue('Review sign-in aliases before merging.');
    db.prepare('INSERT OR IGNORE INTO analytics_active(day,user_id,school_id) SELECT day,?,school_id FROM analytics_active WHERE user_id=?')
      .run(owner.id, source.id);
    db.prepare('DELETE FROM analytics_active WHERE user_id=?').run(source.id);
    db.prepare('DELETE FROM owner_link_codes WHERE main=?').run(source.id);
    db.prepare('DELETE FROM owner_workspace_access WHERE main=?').run(source.id);
    const moved = db.prepare('UPDATE webgfa_accounts SET user_id=? WHERE user_id=? AND webgfa_key=?')
      .run(owner.id, source.id, web.id);
    if (moved.changes !== 1) throw new LinkIssue('WebGFA mapping changed.');
    db.prepare('INSERT INTO owner_webgfa_merges(owner,webgfa_key,binding,merged_at) VALUES(?,?,?,?)')
      .run(owner.id, web.id, permanentBinding(owner, web), Date.now());
    if (db.prepare('DELETE FROM users WHERE id=?').run(source.id).changes !== 1 || !mergedOwnerLogin(db, owner.id, web))
      throw new LinkIssue('Could not verify the merged account.');
  }).immediate();
}
