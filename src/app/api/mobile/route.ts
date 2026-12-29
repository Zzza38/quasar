import { randomBytes } from 'node:crypto';
import { IN_WEBGFA } from '@/lib/base-path';
import { getUserId, loginContext } from '@/server/auth';
import { getDb } from '@/server/db';
import { createMobileSession, digest, mobileMember, mobileToken, mobileUser, pairingDigest, validProof } from '@/server/mobile';
import { verifyEmailCode } from '@/server/email-signup';
import { appleProvider } from '@/server/apple-login';
import { json, refuseUnsafePost, smallJson } from '@/server/request-checks';
import { siteOrigin } from '@/server/site';
import { Service } from '@/server/service';
import { dateSchema, effectiveSchedule, emptyPersonalSchedule, nextClass, personalScheduleSchema, resolveDay } from '@/domain/schedule';
import { formatDate, todayIn } from '@/lib/format';

const invalid = () => json({ error: 'Request a new code in Quasar and try again.' }, 401);
const notEnrolled = () => json({ error: 'Join the mobile beta in Account → Betas on the Quasar website, then sign in again.' }, 403);

export async function POST(req: Request) {
  if (IN_WEBGFA) return json({}, 404);
  const refused = refuseUnsafePost(req, siteOrigin(), 1024);
  if (refused) return refused;
  const data = await smallJson(req, 1024) as {
    action?: string; accountId?: string; code?: string; date?: string; challenge?: string; verifier?: string;
  } | null;
  if (data?.action === 'providers') return json({ apple: !!appleProvider() });
  const db = getDb();
  if (data?.action === 'email') {
    return db.transaction(() => {
      const user = verifyEmailCode(db, data, true);
      if (!user) return json({ error: 'That code is incorrect or expired. Try again or request another code.' }, 401);
      if (user === 'GoogleAccount') return json({ error: 'This address uses Google. Continue with Google instead.' }, 403);
      if (user === 'Suspended') return json({ error: 'This account is suspended. Contact Quasar support.' }, 403);
      if (user === 'NoAccount') return notEnrolled();
      const token = createMobileSession(db, user.id, user.epoch);
      return token ? json({ token }) : notEnrolled();
    }).immediate();
  }
  if (data?.action === 'issue' || data?.action === 'revoke') {
    const userId = await getUserId();
    const login = await loginContext();
    if (!userId || userId !== data.accountId || login.validate().userId !== userId) return invalid();
    if (data.action === 'revoke') {
      db.prepare('DELETE FROM mobile_codes WHERE user_id=?').run(userId);
      db.prepare('DELETE FROM mobile_sessions WHERE user_id=?').run(userId);
      return json({ ok: true });
    }
    if (!mobileMember(db, userId)) return notEnrolled();
    if (data.challenge !== undefined && !validProof(data.challenge)) return invalid();
    const code = randomBytes(24).toString('base64url');
    db.prepare('DELETE FROM mobile_codes WHERE expires<=?').run(Date.now());
    db.prepare(`INSERT OR REPLACE INTO mobile_codes(user_id,digest,epoch,expires)
      SELECT id,?,session_epoch,? FROM users WHERE id=? AND suspended_at IS NULL`)
      .run(pairingDigest(code, data.challenge), Date.now() + 120000, userId);
    return json({ code });
  }
  if (data?.action === 'redeem') {
    const code = data.code;
    if (typeof code !== 'string' || !/^[\w-]{32}$/.test(code)) return invalid();
    if (data.verifier !== undefined && !validProof(data.verifier)) return invalid();
    const challenge = data.verifier === undefined ? undefined : digest(data.verifier);
    return db.transaction(() => {
      const row = db.prepare(`DELETE FROM mobile_codes WHERE digest=? AND expires>?
        AND EXISTS (SELECT 1 FROM users WHERE id=user_id AND session_epoch=epoch AND suspended_at IS NULL)
        RETURNING user_id,epoch`).get(pairingDigest(code, challenge), Date.now()) as { user_id: string; epoch: number } | undefined;
      if (!row) return invalid();
      const token = createMobileSession(db, row.user_id, row.epoch);
      return token ? json({ token }) : invalid();
    }).immediate();
  }
  const id = mobileUser(db, req);
  if (!id) return invalid();
  if (data?.action === 'logout') {
    db.prepare('DELETE FROM mobile_sessions WHERE digest=?').run(digest(mobileToken(req)!));
    return json({ ok: true });
  }
  if (data?.action !== 'workspace' || (data.date !== undefined && !dateSchema.safeParse(data.date).success)) return json({}, 400);
  const { user, school, entities, subscriptions, review, community, status, importConflicts, scheduleFeed, betas } = new Service(db).workspace(id, { legacyTasks: false });
  const base = entities.find(e => e.kind === 'personal' && !e.deleted) ?? null;
  const personal = personalScheduleSchema.parse(base?.data ?? emptyPersonalSchedule());
  const schedule = school && effectiveSchedule(school.schedule, personal);
  const timeZone = schedule?.timeZone ?? 'UTC';
  const now = new Date();
  const today = todayIn(timeZone, now);
  const day = (date: string) => ({
    ...(school ? resolveDay(school.schedule, date, personal) : { date, closed: true, periods: [], issues: [], cycleDayId: '', cycleDayLabel: '' }),
    dateLabel: formatDate(date, { weekday: 'long', year: true }),
  });
  const next = school && nextClass(school.schedule, now, personal);
  const localTime = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  return json({ user, localTime, status, importConflicts, scheduleFeed, betas: betas.map(({ key, name }) => ({ key, name })), school: school && { id: school.id, name: school.name, version: school.version }, subscriptions,
    review: !!review, unread: community.unreadChats, personal, base, periods: schedule?.periods ?? [],
    tasks: entities.filter(e => e.kind === 'task' && !e.deleted), timeZone, today: day(today),
    upcoming: next && next.date !== today ? day(next.date) : null, selected: data.date ? day(data.date) : null });
}
