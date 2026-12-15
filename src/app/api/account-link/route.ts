import { IN_WEBGFA } from '@/lib/base-path';
import { loginContext } from '@/server/auth';
import { getDb } from '@/server/db';
import { bridgeOrigin } from '@/server/webgfa';
import { mergeWorkspace } from '@/server/account-merge';
import { issueGoogleCode, LinkIssue, usablePair, pairFor, pairGoogle, selectedWorkspace, selectWorkspace } from '@/server/account-links';
import { json, refuseUnsafePost, smallJson } from '@/server/request-checks';
import { siteOrigin } from '@/server/site';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const refused = refuseUnsafePost(req, IN_WEBGFA ? bridgeOrigin(req.headers) : siteOrigin());
  if (refused) return refused;
  const data = await smallJson(req) as { action?: string; code?: string; email?: string; target?: string; current?: string; token?: string } | null;
  const { validate, signedAt, sessionKey, verified } = await loginContext();
  const { userId, authAt } = validate();
  if (!userId || !sessionKey) return json({ error: 'Sign in again.' }, 401);
  const db = getDb();
  try {
    if (!IN_WEBGFA && data?.action === 'issue') return json(issueGoogleCode(db, userId, authAt));
    const current = selectedWorkspace(db, userId, sessionKey, signedAt);
    if (data?.action === 'status') {
      const pair = pairFor(db, userId);
      const choices = pair && usablePair(db, userId, sessionKey, signedAt)
        ? db.prepare(`SELECT u.id, coalesce(nullif(u.email,''), w.signup_email) label FROM users u
            LEFT JOIN webgfa_accounts w ON u.id=w.user_id WHERE u.id IN (?,?)`).all(pair.main, pair.second) : [];
      return json({ current, choices, logins: db.prepare('SELECT email FROM google_logins WHERE user_id=?').pluck().all(userId), verifyUrl: siteOrigin() + '/verify-google', verified, paired: !!pair });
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
    if (IN_WEBGFA && data.action === 'connect' && typeof data.code === 'string' && typeof data.email === 'string') {
      if (!verified) return json({ error: 'Verify your WebGFA email before connecting Google.' }, 403);
      return json({ connected: pairGoogle(db, userId, data.code.trim(), data.email, sessionKey) });
    }
    return json({ error: 'Unknown request.' }, 400);
  } catch (err) {
    if (err instanceof LinkIssue) return json({ error: err.message }, 409);
    throw err;
  }
}
