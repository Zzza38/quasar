import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { createTransport } from 'nodemailer';
import { z } from 'zod';
import { betaForCode, currentBetaRegistry } from './beta-registry';
import type { Db } from './db';

const key = 'email-signup';
const minute = 60_000;
const address = z.string().trim().max(254).toLowerCase().pipe(z.email());
const requestSchema = z.object({ email: address, invite: z.string().max(64).default('') });
const answerSchema = requestSchema.extend({ challenge: z.uuid(), code: z.string().regex(/^\d{6}$/) });

function digest(value: string) {
  return createHmac('sha256', process.env.NEXTAUTH_SECRET!).update(value).digest('hex');
}

function admission(db: Db, email: string, invite: string) {
  const registry = currentBetaRegistry();
  const beta = registry.betas.find(entry => entry.key === key);
  if (!beta) return false;
  if (invite && !beta.public && betaForCode(registry, invite) !== beta) return false;
  const member = db.prepare(`SELECT 1 FROM users u JOIN beta_members b ON u.id=b.user_id
    WHERE b.beta_key=? AND u.email=? AND u.google_sub LIKE 'email:%'`).get(key, email);
  if (member) return true;
  if (!beta.open || (!beta.public && !invite)) return false;
  return beta.maxMembers === null || Number(db.prepare('SELECT count(*) FROM beta_members WHERE beta_key=?').pluck().get(key)) < beta.maxMembers;
}

export async function requestEmailCode(db: Db, input: unknown) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { status: 400, error: 'Check your email address and beta code.' };
  const { email, invite } = parsed.data;
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
  if (!user || !pass || !process.env.NEXTAUTH_SECRET) return { status: 503, error: 'Email sign-in is unavailable right now.' };
  const challenge = randomUUID();
  // An empty invite is for returning testers. Avoid revealing membership in the response.
  if (!admission(db, email, invite)) {
    if (!invite) return { status: 200, challenge };
    return { status: 403, error: 'Enter a valid invite for the open email signup beta.' };
  }
  const code = randomInt(1_000_000).toString().padStart(6, '0');
  const recipient = digest(email);
  const now = Date.now();
  const reserved = db.transaction(() => {
    db.prepare('DELETE FROM email_challenges WHERE issued<=?').run(now - 60 * minute);
    const recent = db.prepare('SELECT count(*) total, max(issued) latest FROM email_challenges WHERE recipient=?')
      .get(recipient) as { total: number; latest: number | null };
    if (recent.total >= 5 || (recent.latest && recent.latest > now - minute) ||
        Number(db.prepare('SELECT count(*) FROM email_challenges').pluck().get()) >= 60) return false;
    db.prepare('UPDATE email_challenges SET attempts=5 WHERE recipient=?').run(recipient);
    db.prepare('INSERT INTO email_challenges(id,recipient,digest,issued) VALUES(?,?,?,?)')
      .run(challenge, recipient, digest(challenge + code), now);
    return true;
  }).immediate();
  if (!reserved) return { status: 429, error: 'Too many requests. Wait a minute before trying again.' };
  try {
    const gmail = createTransport({ service: 'gmail', auth: { user, pass }, connectionTimeout: 10_000, socketTimeout: 15_000 });
    await gmail.sendMail({
      from: { name: 'Quasar', address: process.env.GMAIL_FROM || user }, to: email, subject: 'Your Quasar sign-in code',
      text: `Enter ${code} in Quasar to continue. This code expires in 10 minutes. Never share it. If you didn't request it, ignore this email.`,
    });
    return { status: 200, challenge };
  } catch {
    db.prepare('DELETE FROM email_challenges WHERE id=?').run(challenge);
    return { status: 503, error: 'We couldn’t send the email. Please try again later.' };
  }
}

export function verifyEmailCode(db: Db, input: unknown) {
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success || !process.env.NEXTAUTH_SECRET) return null;
  const { email, invite, code, challenge } = parsed.data;
  return db.transaction(() => {
    const row = db.prepare(`UPDATE email_challenges SET attempts=attempts+1
      WHERE id=? AND recipient=? AND attempts<5 AND issued>? RETURNING digest`)
      .get(challenge, digest(email), Date.now() - 10 * minute) as { digest: string } | undefined;
    if (!row || !timingSafeEqual(Buffer.from(row.digest), Buffer.from(digest(challenge + code)))) return null;
    db.prepare('UPDATE email_challenges SET attempts=5 WHERE id=?').run(challenge);
    if (!admission(db, email, invite)) return null;
    const accounts = db.prepare('SELECT id,google_sub,suspended_at,session_epoch FROM users WHERE lower(email)=?')
      .all(email) as { id: string; google_sub: string; suspended_at: string | null; session_epoch: number }[];
    const existing = accounts[0];
    if (accounts.length > 1 || db.prepare('SELECT 1 FROM google_logins WHERE lower(email)=?').get(email) || email === process.env.OWNER_EMAIL?.trim().toLowerCase() ||
        (existing && !existing.google_sub.startsWith('email:'))) return 'GoogleAccount';
    if (existing?.suspended_at) return 'Suspended';
    const id = existing?.id ?? randomUUID();
    const now = new Date().toISOString();
    if (!existing) db.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?)').run(id, 'email:' + id, email, now);
    db.prepare('INSERT OR IGNORE INTO beta_members(beta_key,user_id,joined_at) VALUES(?,?,?)').run(key, id, now);
    return { id, email, epoch: existing?.session_epoch ?? 0 };
  }).immediate();
}
