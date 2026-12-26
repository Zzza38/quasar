import { ownerAccess, pinnedOwner } from './owner-link';
import { selectedWorkspace, workspaceSession } from './account-links';
import { headers } from 'next/headers';
import { IN_WEBGFA } from '@/lib/base-path';
import { attachGoogleLogin, authFromBridge, readBridge } from './webgfa';
import { getServerSession, type NextAuthOptions, type Session } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { verifyEmailCode } from './email-signup';
import { appleLogin, appleProvider } from './apple-login';
import GoogleProvider from 'next-auth/providers/google';
import { getDb, type Db } from './db';
import { usableGooglePicture } from './avatars';
import { createHash, randomUUID } from 'node:crypto';

/** How long a session lasts from its Google sign-in (authOptions.session.maxAge); authFromSession enforces it too. */
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const apple = appleProvider();
export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET,
  providers: [GoogleProvider({
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    authorization: { params: { scope: 'openid email profile', prompt: 'select_account' } }
  }), CredentialsProvider({
    id: 'email-code',
    name: 'Email code',
    credentials: { email: {}, challenge: {}, code: {} },
    async authorize(credentials) {
      let result;
      try { result = verifyEmailCode(getDb(), credentials); }
      catch { return null; }
      if (typeof result === 'string') throw new Error(result);
      return result;
    },
  }), ...(apple ? [apple] : [])],
  session: { strategy: 'jwt', maxAge: SESSION_MAX_AGE_MS / 1000 },
  // A failed or refused sign-in returns to the landing page, which explains the `?error=` code
  // (signInErrorMessage in src/components/landing.tsx), instead of NextAuth's unthemed pages.
  // NextAuth sends callback failures to the sign-in page and refusals to the error page, so both point there.
  // The sign-in redirect carries the failed attempt's `callbackUrl` (e.g. /admin); the landing page keeps a
  // same-origin one for its retry button (signInReturnPath), so the owner console gets the owner back.
  pages: { signIn: '/', error: '/' },
  callbacks: {
    async signIn({ account, profile, user }) {
      if (account?.provider === 'apple') {
        const identity = apple && appleLogin(getDb(), profile);
        if (!identity) return '/?error=AppleAccount';
        Object.assign(user, identity);
        return true;
      }
      if (account?.provider === 'email-code') return true;
      if (!(account?.provider === 'google' && !!profile && 'email_verified' in profile && profile.email_verified === true)) return false;
      if (profile.email && getDb().prepare("SELECT 1 FROM users WHERE email=? AND google_sub LIKE 'email:%'").get(profile.email.toLowerCase())) {
        return '/?error=EmailAccount';
      }
      // A suspended account is sent back to the landing page, which explains `?error=Suspended` (src/lib/sign-in.ts).
      const suspended = profile.sub ? getDb().prepare('SELECT 1 FROM users WHERE suspended_at IS NOT NULL AND (google_sub=? OR id=(SELECT user_id FROM google_logins WHERE google_sub=?))').get(profile.sub, profile.sub) : undefined;
      return suspended ? '/?error=Suspended' : true;
    },
    async jwt({ token, account, profile, user }) {
      if (account?.provider === 'email-code' || account?.provider === 'apple') {
        token.userId = user.id;
        token.epoch = (user as typeof user & { epoch: number }).epoch;
        // Staff actions still require recent Google authentication.
        token.emailAuthAt = Date.now();
        delete token.authAt;
      }
      if (account?.provider === 'google' && profile?.sub && profile.email) {
        const db = getDb();
        const googleName = typeof profile.name === 'string' ? profile.name.trim().slice(0, 160) : '';
        // The Google profile picture (docs/CHAT.md §13): kept only when it is an https URL on Google's CDN.
        const claimed = (profile as { picture?: unknown }).picture;
        const picture = typeof claimed === 'string' && claimed.length <= 1024 && usableGooglePicture(claimed) ? claimed : '';
        const sub = profile.sub;
        const email = profile.email.toLowerCase();
        const user = db.transaction(() => {
          if ('email_verified' in profile && profile.email_verified === true) attachGoogleLogin(db, sub, email);
          // A secondary Google subject always signs into the same user. It must never
          // overwrite the primary profile or recreate the retired account.
          const linked = db.prepare('SELECT u.id, u.session_epoch FROM google_logins g JOIN users u ON u.id=g.user_id WHERE g.google_sub=?')
            .get(sub) as { id: string; session_epoch: number } | undefined;
          if (linked) {
            db.prepare('UPDATE google_logins SET email=? WHERE google_sub=?').run(email, sub);
            return linked;
          }
          db.prepare(`INSERT INTO users(id,google_sub,email,google_name,google_picture,created_at) VALUES(?,?,?,?,?,?)
            ON CONFLICT(google_sub) DO UPDATE SET email=excluded.email, google_name=excluded.google_name, google_picture=excluded.google_picture`)
            .run(randomUUID(), sub, email, googleName, picture, new Date().toISOString());
          return db.prepare('SELECT id, session_epoch FROM users WHERE google_sub = ?').get(sub) as { id: string; session_epoch: number };
        }).immediate();
        token.userId = user.id;
        // Compared with users.session_epoch on every request (getAuth), so support can end every session at once.
        token.epoch = user.session_epoch;
        // When this Google sign-in happened. Owner tools require a recent one (ADMIN_SIGN_IN_MAX_AGE_MS in src/server/router.ts).
        token.authAt = Date.now();
        delete token.emailAuthAt;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) session.user.id = typeof token.userId === 'string' ? token.userId : '';
      session.epoch = typeof token.epoch === 'number' ? token.epoch : 0;
      if (typeof token.emailAuthAt === 'number' && Date.now() - token.emailAuthAt > SESSION_MAX_AGE_MS) {
        session.user.id = '';
      }
      // The signed token identifies the actual Google subject. A merged alias can share
      // a Quasar user ID, but must never count as the pinned owner's proof.
      session.ownerGoogleLogin = !token.emailAuthAt && !!token.sub && !!token.email &&
        pinnedOwner({ email: token.email, google_sub: token.sub, staff: 0 });
      // A later staff promotion never elevates a secondary Google login.
      if (!token.emailAuthAt && token.sub) session.googleProof = createHash('sha256').update(token.sub).digest('hex');
      session.authAt = typeof token.authAt === 'number' ? token.authAt : null;
      return session;
    }
  }
};
/** Who is asking, and when they last completed a Google sign-in (null for sessions from before that was recorded). */
export type Auth = { userId: string | null; authAt: number | null; limitedOwner?: boolean };
/**
 * The session cookie's account, if it is still valid: the account exists, is not suspended, and has not been signed
 * out everywhere since this session began (users.session_epoch; sessions from before the epoch existed count as 0).
 */
export async function getAuth(scope?: 'workspace'): Promise<Auth> {
  return (await getAuthValidator(scope))();
}
/** Captures this request's signed session, then rechecks expiry and account revocation on every call. */
export async function getAuthValidator(scope?: 'workspace'): Promise<() => Auth> {
  const { validate, sessionKey, signedAt, bridgeUser } = await loginContext();
  return () => {
    const login = validate();
    if (!login.userId || !sessionKey) return login;
    // All image, messaging, integration and background routes default to no access.
    if (bridgeUser) {
      const access = ownerAccess(getDb(), login.userId, bridgeUser);
      if (access?.limited) return scope === 'workspace'
        ? { userId: access.owner.id, authAt: null, limitedOwner: true }
        : { userId: null, authAt: null };
    }
    const userId = selectedWorkspace(getDb(), login.userId, sessionKey, signedAt);
    return userId === login.userId ? login : { userId, authAt: null };
  };
}

// Always use the original sign-in when verifying or connecting an account.
export async function loginContext() {
  if (IN_WEBGFA) {
    const bridge = readBridge(await headers());
    const db = getDb();
    return { directOwner: false, bridgeUser: bridge.trusted ? bridge.user ?? undefined : undefined, validate: () => authFromBridge(db, bridge), sessionKey: bridge.trusted ? bridge.user?.session : undefined,
      signedAt: bridge.trusted ? bridge.user?.signedAt ?? 0 : 0, verified: bridge.trusted && !!bridge.user?.emailVerified };
  }
  const session = await getServerSession(authOptions);
  const db = getDb();
  const signedAt = session?.authAt ?? 0;
  return { directOwner: !!session?.ownerGoogleLogin, bridgeUser: undefined, validate: () => authFromSession(db, session), sessionKey: session?.user?.id && signedAt ? workspaceSession(session.user.id, signedAt) : undefined,
    signedAt, verified: true };
}
export function authFromSession(db: Db, session: (Pick<Session, 'user' | 'epoch' | 'authAt' | 'ownerGoogleLogin' | 'googleProof'> & Partial<Pick<Session, 'expires'>>) | null, now = Date.now()): Auth {
  const userId = session?.user?.id || null;
  if (!userId) return { userId: null, authAt: null };
  if (session?.expires && !(Date.parse(session.expires) > now)) return { userId: null, authAt: null };
  const row = db.prepare('SELECT session_epoch, suspended_at, google_sub FROM users WHERE id=?').get(userId) as { session_epoch: number; suspended_at: string | null; google_sub: string } | undefined;
  if (!row || row.suspended_at || row.session_epoch !== (session?.epoch ?? 0)) return { userId: null, authAt: null };
  if (row.google_sub === process.env.OWNER_GOOGLE_SUB?.trim() && !session?.ownerGoogleLogin)
    return { userId: null, authAt: null };
  if (db.prepare('SELECT 1 FROM staff_roles JOIN google_logins USING(user_id) WHERE user_id=?').get(userId)
      && session?.googleProof !== createHash('sha256').update(row.google_sub).digest('hex'))
    return { userId: null, authAt: null };
  const authAt = session?.authAt ?? null;
  if (authAt !== null && now - authAt > SESSION_MAX_AGE_MS) return { userId: null, authAt: null };
  return { userId, authAt };
}
export async function getUserId(): Promise<string | null> {
  return (await getAuth()).userId;
}
