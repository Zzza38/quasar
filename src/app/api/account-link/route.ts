import { ownerMerged, issueOwnerCode, ownerAccess, ownerCandidate, updateOwnerAccess, connectOwner } from '@/server/owner-link';
import { IN_WEBGFA } from '@/lib/base-path';
import { loginContext } from '@/server/auth';
import { getDb } from '@/server/db';
import { bridgeOrigin } from '@/server/webgfa';
import { mergeVerifiedGoogle, mergeWorkspace } from '@/server/account-merge';
import { issueGoogleCode, LinkIssue, usablePair, pairFor, selectedWorkspace, selectWorkspace } from '@/server/account-links';
import { json, refuseUnsafePost, smallJson } from '@/server/request-checks';
import { siteOrigin } from '@/server/site';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const refused = refuseUnsafePost(req, IN_WEBGFA ? bridgeOrigin(req.headers) : siteOrigin());
  if (refused) return refused;
  const data = await smallJson(req) as { action?: string; code?: string; email?: string; target?: string; current?: string; token?: string } | null;
  const { validate, signedAt, sessionKey, verified, bridgeUser, directOwner } = await loginContext();
  const { userId, authAt } = validate();
  if (!userId || !sessionKey) return json({ error: 'Sign in again.' }, 401);
  const db = getDb();
  try {
    if (ownerMerged(db, userId)) {
      if (data?.action !== 'status') return json({ error: 'These accounts are already merged.' }, 409);
      return json({ current: userId, verified, ownerMerged: true, paired: false, choices: [], logins: [] });
    }
    if (!IN_WEBGFA && directOwner && data?.action === 'issue') return json(issueOwnerCode(db, userId, authAt));
    if (!IN_WEBGFA && !directOwner && data?.action === 'issue-merge') return json(issueGoogleCode(db, userId, authAt));
    if (data?.action === 'issue' || (data?.action === 'connect' && bridgeUser?.id !== process.env.WEBGFA_OWNER_ID))
      return json({ error: 'The connection process changed. Reload both pages and request a new code.' }, 409);
    const access = ownerAccess(db, userId, bridgeUser, directOwner);
    const current = access?.current ?? selectedWorkspace(db, userId, sessionKey, signedAt);
    if (access) {
      if (data?.action === 'status') return json({
        current, verified, paired: true, protectedPair: true, limitedOwner: access.limited, expiresAt: access.expiresAt,
        ownerTarget: access.target.username, logins: [], verifyUrl: siteOrigin() + '/verify-google',
        choices: IN_WEBGFA ? [{ id: access.target.id, label: access.target.signup_email },
          { id: access.owner.id, label: access.owner.email, owner: true }] : [],
      });
      if (current !== data?.current) throw new LinkIssue('Account changed. Reload and try again.');
      if (data.action === 'disconnect') updateOwnerAccess(db, access);
      else if (IN_WEBGFA && data.action === 'switch' && typeof data.target === 'string') updateOwnerAccess(db, access, data.target);
      else throw new LinkIssue('Owner workspaces must stay separate.');
      return json({ ok: true });
    }
    if (data?.action === 'status') {
      const pair = pairFor(db, userId);
      const choices = pair && usablePair(db, userId, sessionKey, signedAt)
        ? db.prepare(`SELECT u.id, coalesce(nullif(u.email,''), w.signup_email) label FROM users u
            LEFT JOIN webgfa_accounts w ON u.id=w.user_id WHERE u.id IN (?,?)`).all(pair.main, pair.second) : [];
      const candidate = ownerCandidate(db, userId, bridgeUser);
      return json({ current, choices, webgfaEmail: bridgeUser?.email, webgfaUsername: bridgeUser?.username, ownerCandidate: !!candidate, ownerTarget: candidate?.username, logins: db.prepare('SELECT email FROM google_logins WHERE user_id=?').pluck().all(userId), verifyUrl: siteOrigin() + '/verify-google', verified, paired: !!pair });
    }
    if (current !== data?.current) return json({ error: 'Account changed. Reload and try again.' }, 409);
    if (data.action === 'preview' || data.action === 'merge') {
      if (data.action === 'merge' && typeof data.token !== 'string') return json({ error: 'Review the merge first.' }, 400);
      return json(mergeWorkspace(db, { id: userId, session: sessionKey, signedAt }, current, data.action === 'merge' ? data.token : undefined));
    }
    if (data.action === 'switch' && typeof data.target === 'string') {
      selectWorkspace(db, userId, sessionKey, signedAt, data.target);
      return json({ ok: true });
    }
    if (IN_WEBGFA && (data.action === 'connect' || data.action === 'connect-merge') && typeof data.code === 'string' && typeof data.email === 'string') {
      if (!verified) return json({ error: 'Verify your WebGFA email before connecting Google.' }, 403);
      if (data.action === 'connect' && data.email.trim().toLowerCase() === process.env.OWNER_EMAIL?.trim().toLowerCase() && bridgeUser?.id === process.env.WEBGFA_OWNER_ID)
        return json({ connected: connectOwner(db, userId, bridgeUser, data.code.trim(), data.email) });
      if (data.action === 'connect-merge' && bridgeUser) {
        mergeVerifiedGoogle(db, userId, bridgeUser, data.code.trim(), data.email);
        return json({ merged: true });
      }
    }
    return json({ error: 'Unknown request.' }, 400);
  } catch (err) {
    if (err instanceof LinkIssue) return json({ error: err.message }, 409);
    throw err;
  }
}
