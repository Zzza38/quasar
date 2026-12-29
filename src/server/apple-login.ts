import { randomUUID } from 'node:crypto';
import type { NextAuthOptions } from 'next-auth';
import AppleProvider from 'next-auth/providers/apple';
import { z } from 'zod';
import type { Db } from './db';

export function appleProvider() {
  const clientId = process.env.APPLE_CLIENT_ID;
  const clientSecret = process.env.APPLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return AppleProvider({ clientId, clientSecret, checks: ['state', 'nonce'] });
}

// Only the short-lived OAuth cookies must survive Apple's cross-site form POST.
// Leave the app session, CSRF token and all other providers on their defaults.
const transient = (name: string) => ({
  name: '__Host-quasar.apple.' + name,
  options: { sameSite: 'none' as const, secure: true, httpOnly: true, path: '/', maxAge: 900 },
});
export const appleCookies: NextAuthOptions['cookies'] = {
  state: transient('state'), nonce: transient('nonce'), callbackUrl: transient('callback'),
};

const claims = z.object({
  sub: z.string().min(1).max(255),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  email_verified: z.union([z.literal(true), z.literal('true')]),
});

// Only call after NextAuth validates the Apple ID token. Apple accounts use
// Quasar's email account restrictions and can also sign in by verifying mail
// sent to their Apple address. Never merge accounts based on matching email.
export function appleLogin(db: Db, profile: unknown) {
  const parsed = claims.safeParse(profile);
  if (!parsed.success) return null;
  const { email, sub } = parsed.data;
  if (email === process.env.OWNER_EMAIL?.trim().toLowerCase()) return null;
  const subject = 'email:apple:' + sub;
  return db.transaction(() => {
    const row = db.prepare('SELECT id, email, session_epoch, suspended_at FROM users WHERE google_sub=?')
      .get(subject) as { id: string; email: string; session_epoch: number; suspended_at: string | null } | undefined;
    if (row) return row.suspended_at || row.email !== email ? null : { id: row.id, epoch: row.session_epoch };
    if (db.prepare('SELECT 1 FROM users WHERE lower(email)=? UNION ALL SELECT 1 FROM google_logins WHERE lower(email)=?')
      .get(email, email)) return null;
    const id = randomUUID();
    db.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?)')
      .run(id, subject, email, new Date().toISOString());
    return { id, epoch: 0 };
  }).immediate();
}
