import { withBase, IN_WEBGFA } from '@/lib/base-path';
import { webgfaProfile } from './webgfa';
import { materializePersonalSchedule } from '@/domain/legacy-personal-schedule';
import { randomUUID, createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { Db } from './db';
import { applySchoolExceptions, applyScheduleToGrades, cycleDaySchema, cycleDaySlots, gradeSchema, gradesSchema, normalizePersonalSchedule, scheduleForGrade, scheduleSchema, personalScheduleSchema, emptyPersonalSchedule, type Schedule } from '@/domain/schedule';

import { completionTime, nextRecurringTask, stampCompletion, taskSchema, withoutCompletionEdit } from '@/domain/task';
import { mergeMutation, type Entity, type Mutation, type SyncResult } from '@/domain/sync';
import { CalendarService, listSubscriptions, listImportConflicts } from './calendar';
import { scheduleFeedStatus } from './schedule-feed';
import { CommunityService, emailDomainsSchema, parseEmailDomains } from './community';
import { parsePlatforms, SetupGuideService } from './setup-guides';
import { foldConfusables } from '@/domain/chat-filter';
import { avatarUrl, usableGooglePicture } from './avatars';
import { StatusService } from './status';
import { BetaService } from './betas';
import { seedSchoolMember } from './global-chat';
import { MERGE_KIND, mergeRequestView } from './directory';
import type { StoredBetaDiagnostics } from '@/domain/betas';
import { decodeStoredRole } from '@/domain/stored-staff';
import { staffAccess, type StaffPermission, type StaffRank } from '@/domain/staff';
import { adminSignInAllowed } from '@/lib/admin-session';
import { NOW_CARD_STYLES, type NowCardStyle } from '@/lib/now-split';
export { avatarUrl, usableGooglePicture, AVATAR_COLUMNS, type AvatarRow } from './avatars';

/** `avatar` is the picture URL other members see (docs/CHAT.md §13): an uploaded picture, else the Google picture, else null for initials. */
export type User = { id: string; email: string; displayName: string; fullName: string; schoolId: string | null; suggestedNames: { displayName: string; fullName: string }; avatar: string | null;
  /** Which picture the account shows, for the account sheet's picture controls. */
  avatarSource: 'upload' | 'google' | 'none'; hasGooglePicture: boolean;
  /** Account → Look: how Today's Now card shows the next class (src/lib/now-split.ts). */
  nowCard: NowCardStyle;
  /** `nowCard === 'split'`, for a tab still running the build from when this was an on/off switch. */
  nowSplit: boolean;
  webgfaUsername?: string; webgfaEmail?: string };
/** users.now_card holds the card style as a number, as users.now_split did, whose column began as the split card's on/off switch. */
const NOW_CARD_COLUMN: Record<NowCardStyle, number> = { classic: 0, split: 1, block: 2 };
const nowCardOf = (stored: number): NowCardStyle => NOW_CARD_STYLES.find(style => NOW_CARD_COLUMN[style] === stored) ?? 'block';
/** A support sanction the student can see and appeal (§14). */
export type Ban = { schoolId: string; schoolName: string; reason: string; createdAt: string; appealed: boolean };
export type Sanctions = { bans: Ban[]; pause: { until: string | null; reason: string; appealed: boolean } | null };
/** `logo` is the address of the school's published logo (src/server/school-logos.ts), or null while it shows its initials. */
export type School = { id: string; name: string; location: string; schedule: Schedule; version: number; approved: boolean; memberLocked: boolean; supportLocked: boolean; memberCount: number; emailDomains: string[]; feedPlatforms: string[]; schedulePlatforms: string[]; logo: string | null };
/** What a school search returns: enough to pick a school, without its schedule (fetch that with `school(id)`). */
export type SchoolSummary = Omit<School, 'schedule' | 'emailDomains' | 'feedPlatforms' | 'schedulePlatforms' | 'logo'>;
/** The address of a school's published logo. The version changes with every new logo, so a browser may keep each one. */
export const schoolLogoUrl = (schoolId: string, version: number | null | undefined): string | null => version ? withBase(`/api/school-logos/${schoolId}?v=${version}`) : null;
/** The published logo's version for school row `s`, for schoolFromRow; NULL when the school has no logo. */
const LOGO_VERSION = '(SELECT l.version FROM school_logos l WHERE l.school_id=s.id AND l.image IS NOT NULL) logo_version';
type UserRow = { id: string; google_sub: string; email: string; display_name: string; full_name: string; school_id: string | null; reviewed_version: number | null; google_name: string | null;
  google_picture: string | null; avatar_version: number | null; avatar_hidden: number | null; avatar_mime: string | null; now_card: number };
/** Uploaded pictures are small: the client resizes to 256 px and encodes as JPEG or WebP before sending (§13). */
export const AVATAR_MAX_BYTES = 200_000;
export const AVATAR_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const avatarUploadSchema = z.object({ mime: z.enum(AVATAR_MIMES), data: z.string().max(Math.ceil(AVATAR_MAX_BYTES * 4 / 3) + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Choose an image file.') });
export const appealSchema = z.object({ kind: z.enum(['pause', 'ban']), schoolId: z.uuid().optional(), message: z.string().trim().min(10).max(2000) });
type SchoolRow = { logo_version?: number | null; id: string; name: string; location: string; schedule: string; version: number; approved: number; member_locked: number; support_locked: number; member_count: number; email_domains: string; feed_platforms: string; schedule_platforms: string };
const fail = (code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'BAD_REQUEST' | 'TOO_MANY_REQUESTS', message: string): never => { throw new TRPCError({ code, message }); };
const now = () => new Date().toISOString();
/** A school schedule is shared with every member and every searcher, so its stored size is capped (sync caps personal data at 1 MB). */
export const MAX_SCHOOL_SCHEDULE_CHARS = 256_000;
/**
 * Per-account sync quotas, so one account cannot fill the shared disk. History and receipts are kept on purpose
 * (docs/ARCHITECTURE.md, "Operational limits"), so the limits bound what an account can add instead.
 */
export const SYNC_LIMITS = { liveTasks: 5000, dailyMutations: 5000, dailyBytes: 100_000_000 } as const;
/**
 * How the server shapes what it sends a client. Bundles built before `completedAt` existed parse tasks strictly and
 * do not send TASK_CLIENT_VERSION (a tab left open across a deploy, or one started offline from the cached shell),
 * so the router sets `legacyTasks` for them and their workspace and sync replies leave that field out.
 * Bundles without sparse personal override support (`legacyPersonal`) or free periods (`legacyFreePeriods`) reload
 * before reading or writing a personal schedule that uses them.
 */
export type ClientOptions = { legacyTasks?: boolean; legacyWorkLocation?: boolean; legacyPersonal?: boolean; legacyFreePeriods?: boolean };
const RELOAD_PERSONAL_MESSAGE = 'Quasar has been updated. Reload the page, or close and reopen the app, to continue.';
function forClient(entity: Entity, { legacyTasks = false, legacyWorkLocation = false, legacyPersonal = false, legacyFreePeriods = false }: ClientOptions): Entity {
  const overrides = entity.data.cycleDayOverrides;
  if (legacyPersonal && entity.kind === 'personal' && (entity.data.periods !== undefined || (Array.isArray(overrides) && overrides.some(entry => entry && typeof entry === 'object' && entry.slotChanges !== undefined)))) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: RELOAD_PERSONAL_MESSAGE });
  }
  if (legacyFreePeriods && entity.kind === 'personal' && entity.data.freePeriods !== undefined) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: RELOAD_PERSONAL_MESSAGE });
  if (entity.kind !== 'task' || (!legacyTasks && !legacyWorkLocation)) return entity;
  const data = { ...entity.data };
  if (legacyTasks) delete data.completedAt;
  if (legacyWorkLocation) { delete data.workLocation; delete data.workLocationSource; }
  return { ...entity, data };
}
function resultForClient(result: SyncResult, options: ClientOptions): SyncResult {
  if (result.status === 'applied') return { ...result, entity: forClient(result.entity, options) };
  return { ...result, current: result.current && forClient(result.current, options) };
}
export function checkSchoolScheduleSize(schedule: unknown): void {
  if (JSON.stringify(schedule).length > MAX_SCHOOL_SCHEDULE_CHARS) fail('BAD_REQUEST', 'This schedule is too large. Remove unused days, exceptions or grade variations, or contact support.');
}
// Control and format characters (bidi overrides, zero-width spaces, soft hyphens) are removed from names, so a
// name cannot read backwards or render blank. They go before spaces are collapsed, so "Maya<ZWSP> Chen" keeps one
// space, and a tab or line break still separates words. Some are part of real names and emoji, and are kept there:
// a zero-width joiner or non-joiner after a letter of a script that needs them (Persian, Urdu, Hindi, Malayalam;
// not Latin, where it would only hide a lookalike), a joiner inside an emoji sequence (skin tones included), and
// the tag characters of a subdivision flag.
const NAME_INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
function keptInvisible(char: string, before: string, after: string): string {
  if (char !== '\uFEFF' && /\s/u.test(char)) return ' ';
  if ((char === '\u200C' || char === '\u200D') && /(?!\p{Script=Latin})\p{L}\p{M}*$/u.test(before)) return char;
  if (char === '\u200D' && /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*$/u.test(before) && /^\p{Extended_Pictographic}/u.test(after)) return char;
  if (/^[\u{E0020}-\u{E007F}]$/u.test(char) && /\u{1F3F4}[\u{E0020}-\u{E007E}]*$/u.test(before)) return char;
  return '';
}
/** Only a short stretch around each character is examined, so a long run of them costs linear time. */
function cleanName(raw: string): string {
  return raw.replace(NAME_INVISIBLE, (char, at: number, whole: string) => keptInvisible(char, whole.slice(Math.max(0, at - 32), at), whole.slice(at + char.length, at + char.length + 2)))
    .replace(/\s+/gu, ' ').trim();
}
// The raw string is bounded before cleaning: the cleaner walks every control or format character, so a multi-megabyte
// run of them would otherwise cost seconds of CPU on the one event loop. Eight times the limit still lets a name
// padded with invisible characters clean down to a valid one.
const nameSchema = (max: number) => z.string().max(max * 8).transform(cleanName).pipe(z.string().min(1).max(max)
  .regex(/[\p{L}\p{N}]/u, 'Names need at least one letter or number.'));
export const namesSchema = z.object({ displayName: nameSchema(80), fullName: nameSchema(160) });
export const createSchoolSchema = z.object({ name: z.string().trim().min(2).max(160), location: z.string().trim().min(2).max(200), schedule: scheduleSchema });
export const schoolUpdateSchema = z.object({ schoolId: z.string().uuid(), expectedVersion: z.number().int().positive(), schedule: scheduleSchema, grades: gradesSchema.optional() });
export const adminUpdateSchema = schoolUpdateSchema.extend({
  approved: z.boolean(), supportLocked: z.boolean(), emailDomains: emailDomainsSchema.optional(),
  // The grade-aware editor already writes each grade's exceptions, including deliberate exclusions.
  exceptionGradesExplicit: z.boolean().optional(),
});
export const joinSchema = z.object({ schoolId: z.string().uuid(), choice: z.enum(['approved', 'community', 'personal']), personalSchedule: scheduleSchema.optional(), grade: gradeSchema.optional(), expectedSchoolId: z.uuid().optional() });
const entitySchema = z.object({ id: z.string().min(1).max(100), kind: z.enum(['task', 'personal']), version: z.number().int().positive(), data: z.record(z.string(), z.unknown()), deleted: z.boolean() });
export const mutationSchema = z.object({ mutationId: z.string().uuid(), id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), kind: z.enum(['task', 'personal']), base: entitySchema.nullable(), data: z.record(z.string(), z.unknown()).nullable() });
/** Prefills the names step from the Google profile: first name as the display name, the whole name as the full name. */
export function suggestNames(googleName: string, email: string): { displayName: string; fullName: string } {
  const fullName = googleName.trim().replace(/\s+/g, ' ').slice(0, 160);
  const first = fullName.split(' ')[0] ?? '';
  const local = email.split('@')[0] ?? '';
  const fromEmail = local.split(/[._-]/)[0] ?? '';
  const displayName = (first || (fromEmail ? fromEmail[0].toUpperCase() + fromEmail.slice(1) : '')).slice(0, 80);
  return { displayName, fullName };
}
const RESERVED_WORDS = new Set(['quasar', 'support', 'admin', 'administrator', 'moderator', 'staff', 'official']);
/** True when the whole piece splits exactly into reserved words ("quasarsupport"), so "stafford" still passes. */
function onlyReservedWords(piece: string): boolean {
  const ends = [true];
  for (let end = 1; end <= piece.length; end += 1) {
    ends[end] = [...RESERVED_WORDS].some(word => word.length <= end && ends[end - word.length] && piece.startsWith(word, end - word.length));
  }
  return piece.length > 0 && !!ends[piece.length];
}
/**
 * True when any whole word of the name is reserved, so nobody can pose as Quasar or support in chat.
 * Words are folded first (NFKD, lowercase, invisible characters and accents removed, Cyrillic and Greek
 * lookalikes mapped to Latin, and, in a second pass, digits standing in for letters: "Ѕuррort", "Supp0rt"),
 * and punctuation inside the word is removed ("s.u.p.p.o.r.t"). Each punctuation-separated piece is checked too
 * ("Quasar-Support"), as are spaced-out letters ("S u p p o r t"), words made only of reserved words
 * ("QuasarSupport"), and reserved words with digits stuck to either end ("Support2", "Staff99"), which are read
 * both as digits and, in the second pass, as letters. "Stafford" and "Badminton" pass because only whole words count.
 */
export function reservedDisplayName(name: string): boolean {
  const spaced = name.replace(/\s+/gu, ' ');
  // Digits at the start or end of each run of letters and digits removed: "Supp0rt2" is read as "Supp0rt".
  const trimmed = spaced.replace(/(?<![\p{L}\p{N}])\p{N}+|\p{N}+(?![\p{L}\p{N}])/gu, '');
  return [spaced, trimmed].flatMap(text => [foldConfusables(text), foldConfusables(text, { leet: true })]).some(folded => {
    const words = folded.split(' ').filter(Boolean);
    const pieces: string[] = [];
    let letters = '';
    for (const word of words) {
      const joined = word.replace(/[^\p{L}\p{N}]/gu, '');
      pieces.push(joined, ...word.split(/[^\p{L}\p{N}]+/u));
      // Runs of single letters are read together.
      if (joined.length === 1) letters += joined;
      else { pieces.push(letters); letters = ''; }
    }
    pieces.push(letters);
    return pieces.some(onlyReservedWords);
  });
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}

/** Where a request came from, recorded on the owner's audit rows (Service.audit). */
/** `authAt` is the session's Google sign-in time (src/server/auth.ts), when the route knows it. */
export type RequestInfo = { ip: string | null; userAgent: string | null; authAt?: number | null };

export class Service {
  /** Set per request by the tRPC route; absent in the worker and in tests. */
  request: RequestInfo | null = null;
  /**
   * The owner is the account whose Google email is OWNER_EMAIL and, when OWNER_GOOGLE_SUB is set, whose Google
   * account ID (the `sub` claim, users.google_sub) is that value too. The ID never changes or gets reissued, so it
   * pins the owner even if the email address is ever given to a different Google account.
   */
  constructor(readonly db: Db, readonly ownerEmail = process.env.OWNER_EMAIL || '', readonly ownerSub = process.env.OWNER_GOOGLE_SUB || '', readonly limitedOwner = false) {}
  user(id: string | null): User {
    if (!id) return fail('UNAUTHORIZED', 'Sign in with Google to continue.');
    const row = this.db.prepare('SELECT * FROM users WHERE id=?').get(id) as UserRow | undefined;
    if (!row) return fail('UNAUTHORIZED', 'Sign in with Google to continue.');
    return { id: row.id, email: row.email, displayName: row.display_name, fullName: row.full_name, schoolId: row.school_id, suggestedNames: suggestNames(row.google_name ?? '', row.email),
      avatar: avatarUrl(row), avatarSource: row.avatar_hidden ? 'none' : row.avatar_version ? 'upload' : usableGooglePicture(row.google_picture) ? 'google' : 'none', hasGooglePicture: usableGooglePicture(row.google_picture), nowCard: nowCardOf(row.now_card), nowSplit: nowCardOf(row.now_card) === 'split',
      ...(IN_WEBGFA || row.google_sub.startsWith('webgfa:') ? webgfaProfile(this.db, row.id) : {}) };
  }
  /* ---------- Profile pictures (docs/CHAT.md §13) ---------- */

  /** Stores an uploaded picture (already resized by the client) and shows it instead of the Google one. */
  setAvatar(id: string, raw: z.infer<typeof avatarUploadSchema>): User {
    this.user(id);
    const input = avatarUploadSchema.parse(raw);
    const bytes = Buffer.from(input.data, 'base64');
    if (!bytes.length) fail('BAD_REQUEST', 'Choose an image file.');
    if (bytes.length > AVATAR_MAX_BYTES) fail('BAD_REQUEST', 'That picture is too large. Choose a smaller one.');
    if (!imageBytesMatch(bytes, input.mime)) fail('BAD_REQUEST', 'Choose an image file.');
    this.db.prepare('UPDATE users SET avatar=?, avatar_mime=?, avatar_version=avatar_version+1, avatar_hidden=0 WHERE id=?').run(bytes, input.mime, id);
    return this.user(id);
  }
  /** Drops the uploaded picture; `source` says what shows instead: the Google picture, or initials. */
  clearAvatar(id: string, source: 'google' | 'none'): User {
    this.user(id);
    this.db.prepare('UPDATE users SET avatar=NULL, avatar_mime=\'\', avatar_version=0, avatar_hidden=? WHERE id=?').run(source === 'none' ? 1 : 0, id);
    return this.user(id);
  }
  /** The uploaded picture's bytes for /api/avatars/<id>, or null when the member shows no uploaded picture. */
  avatarImage(id: string): { bytes: Buffer; mime: string; version: number } | null {
    const row = this.db.prepare('SELECT avatar, avatar_mime, avatar_version, avatar_hidden FROM users WHERE id=?').get(id) as { avatar: Buffer | null; avatar_mime: string; avatar_version: number; avatar_hidden: number } | undefined;
    if (!row || !row.avatar || row.avatar_hidden || !row.avatar_version) return null;
    return { bytes: row.avatar, mime: row.avatar_mime || 'image/jpeg', version: row.avatar_version };
  }

  /* ---------- Sanctions the student can see and appeal (docs/CHAT.md §14) ---------- */

  sanctions(id: string): Sanctions {
    // A removal's appeal belongs to that school; a pause is account-wide, so its appeal is found whatever school it names.
    const openBanAppeal = this.db.prepare("SELECT 1 FROM support_requests WHERE user_id=? AND kind='appeal:ban' AND school_id=? AND resolved_at IS NULL");
    const openPauseAppeal = this.db.prepare("SELECT 1 FROM support_requests WHERE user_id=? AND kind='appeal:pause' AND resolved_at IS NULL");
    const bans = (this.db.prepare(`SELECT b.school_id schoolId, s.name schoolName, b.reason, b.created_at createdAt FROM school_bans b JOIN schools s ON s.id=b.school_id WHERE b.user_id=? ORDER BY b.created_at DESC`).all(id) as Omit<Ban, 'appealed'>[])
      .map(ban => ({ ...ban, appealed: !!openBanAppeal.get(id, ban.schoolId) }));
    const pause = this.db.prepare('SELECT until, reason FROM chat_pauses WHERE user_id=? AND (until IS NULL OR until>?)').get(id, now()) as { until: string | null; reason: string } | undefined;
    return { bans, pause: pause ? { until: pause.until, reason: pause.reason, appealed: !!openPauseAppeal.get(id) } : null };
  }
  /**
   * An appeal against a messaging pause or a removal from a school. It lands in the owner's support inbox as a request
   * of kind 'appeal:pause' or 'appeal:ban' (with the school), one open appeal per sanction; the owner answers with
   * Lift pause or Lift removal on /admin.
   */
  appeal(id: string, raw: z.infer<typeof appealSchema>): void {
    const user = this.user(id);
    const input = appealSchema.parse(raw);
    const sanctions = this.sanctions(id);
    let schoolId: string | null = null;
    if (input.kind === 'pause') {
      if (!sanctions.pause) return fail('BAD_REQUEST', 'Your messaging is not paused.');
      if (sanctions.pause.appealed) fail('CONFLICT', 'You already sent an appeal. Support will review it.');
      schoolId = user.schoolId;
    } else {
      const ban = sanctions.bans.find(entry => entry.schoolId === input.schoolId);
      if (!ban) return fail('BAD_REQUEST', 'You were not removed from that school.');
      if (ban.appealed) fail('CONFLICT', 'You already sent an appeal. Support will review it.');
      schoolId = ban.schoolId;
    }
    const open = this.db.prepare(`SELECT count(*) n FROM support_requests WHERE user_id=? AND resolved_at IS NULL AND kind<>'${MERGE_KIND}'`).get(id) as {n: number};
    if (open.n >= 5) fail('TOO_MANY_REQUESTS', 'You already have five open requests. Wait for support to review them.');
    this.db.prepare('INSERT INTO support_requests(id,school_id,user_id,message,created_at,kind) VALUES(?,?,?,?,?,?)').run(randomUUID(), schoolId, id, input.message, now(), `appeal:${input.kind}`);
  }
  /** Staff with members.remove: lifts a removal so the student can join that school again. Audited. */
  liftBan(adminId: string, userId: string, schoolId: string): void {
    this.db.transaction(() => {
      this.requireSchoolScope(adminId, schoolId, 'members.remove');
      this.guardTarget(adminId, userId);
      if (!this.db.prepare('SELECT 1 FROM school_bans WHERE user_id=? AND school_id=?').get(userId, schoolId)) fail('NOT_FOUND', 'This student is not removed from that school.');
      this.db.prepare('DELETE FROM school_bans WHERE user_id=? AND school_id=?').run(userId, schoolId);
      this.db.prepare("UPDATE support_requests SET resolved_at=? WHERE user_id=? AND school_id=? AND kind='appeal:ban' AND resolved_at IS NULL").run(now(), userId, schoolId);
      this.audit(adminId, 'member.restore', schoolId, { userId });
    }).immediate();
  }
  /** Staff with members.remove: every current removal they may act on, for the "Removed members" section. */
  bans(adminId: string): { userId: string; displayName: string; email: string; schoolId: string; schoolName: string; reason: string; createdAt: string; appealed: boolean }[] {
    const scope = this.requiredStaffScope(adminId, 'members.remove');
    return this.db.prepare(`SELECT b.user_id userId, u.display_name displayName, u.email, b.school_id schoolId, s.name schoolName, b.reason, b.created_at createdAt,
        EXISTS (SELECT 1 FROM support_requests r WHERE r.user_id=b.user_id AND r.school_id=b.school_id AND r.kind='appeal:ban' AND r.resolved_at IS NULL) appealed
      FROM school_bans b JOIN users u ON u.id=b.user_id JOIN schools s ON s.id=b.school_id WHERE (? IS NULL OR b.school_id=?) ORDER BY b.created_at DESC`).all(scope, scope).map((row) => {
      const entry = row as { userId: string; displayName: string; email: string; schoolId: string; schoolName: string; reason: string; createdAt: string; appealed: number };
      return { ...entry, appealed: !!entry.appealed };
    }).filter(entry => this.canTarget(adminId, entry.userId));
  }
  ready(id: string): User {
    const user = this.user(id);
    if (!user.displayName || !user.fullName) fail('BAD_REQUEST', 'Enter your display name and full name first.');
    return user;
  }
  private matchesOwner(email: string, googleSub: string): boolean {
    const ownerEmail = this.ownerEmail.trim().toLowerCase();
    const ownerSub = this.ownerSub.trim();
    return !googleSub.startsWith('email:') && !!ownerEmail && email.toLowerCase() === ownerEmail && (!ownerSub || googleSub === ownerSub);
  }
  isAdmin(id: string): boolean {
    if (IN_WEBGFA || this.limitedOwner || !this.ownerEmail) return false;
    const row = this.db.prepare('SELECT email, google_sub FROM users WHERE id=?').get(id) as { email: string; google_sub: string } | undefined;
    if (!row) return fail('UNAUTHORIZED', 'Sign in with Google to continue.');
    return this.matchesOwner(row.email, row.google_sub);
  }
  /** Owner-only tools. Staff roles (src/domain/staff.ts) never pass this; they go through `permit`. */
  admin(id: string): void { if (!this.isAdmin(id)) fail('FORBIDDEN', 'Owner access is required.'); }
  private activeGrants(ids: readonly string[]) {
    if (this.limitedOwner) return new Map<string, { role: StaffRank; schoolId: string | null; schoolName: string | null }>();
    const rows = this.db.prepare(`SELECT u.id, u.email, u.google_sub googleSub, r.role, r.school_id schoolId, s.name schoolName,
        EXISTS (SELECT 1 FROM staff_role_blacklist b WHERE b.user_id=u.id AND b.role=CASE r.role WHEN 'school-support' THEN 'support' WHEN 'school-chat-moderation' THEN 'chat-moderation' ELSE r.role END) blocked
      FROM users u LEFT JOIN staff_roles r ON r.user_id=u.id AND (r.school_id IS NULL OR r.school_id=u.school_id)
      LEFT JOIN schools s ON s.id=r.school_id WHERE u.id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(ids)) as { id: string; email: string; googleSub: string; role: string | null; schoolId: string | null; schoolName: string | null; blocked: number }[];
    const grants = new Map<string, { role: StaffRank; schoolId: string | null; schoolName: string | null }>();
    for (const row of rows) {
      if (this.matchesOwner(row.email, row.googleSub)) {
        grants.set(row.id, { role: 'owner', schoolId: null, schoolName: null });
        continue;
      }
      const role = decodeStoredRole(row.role);
      if (!role || row.blocked) continue;
      grants.set(row.id, { role, schoolId: row.schoolId, schoolName: row.schoolName });
    }
    return grants;
  }
  /** Resolve just the public role labels for everyone on a page in a single query. */
  staffRanks(ids: readonly string[]): Map<string, StaffRank> {
    if (!ids.length) return new Map();
    return new Map(Array.from(this.activeGrants(ids), ([id, grant]) => [id, grant.role]));
  }
  // Public badge lookups use staffRanks. A tool session never acts as staff.
  private activeGrant(id: string) { return IN_WEBGFA ? undefined : this.activeGrants([id]).get(id); }
  staffRank(id: string): StaffRank | null {
    return this.activeGrant(id)?.role ?? null;
  }
  staffAccess(id: string) {
    const grant = this.activeGrant(id);
    if (!grant) return null;
    if (grant.schoolId) return staffAccess(grant.role, { schoolId: grant.schoolId, schoolName: grant.schoolName ?? '' });
    return staffAccess(grant.role);
  }
  managedSchoolId(id: string): string | null {
    const grant = this.activeGrant(id);
    return grant?.role === 'school-manager' ? grant.schoolId : null;
  }
  /** Null means this staff grant applies across schools. Missing or inactive grants are refused. */
  requiredStaffScope(id: string, permission?: StaffPermission): string | null {
    const access = this.staffAccess(id);
    if (!access) return fail('FORBIDDEN', 'Staff access is required.');
    if (permission && !access.permissions.includes(permission)) fail('FORBIDDEN', 'Your staff role doesn’t include this.');
    if (access.role === 'school-manager' && !access.schoolId) return fail('FORBIDDEN', 'This role needs an assigned school.');
    return access.schoolId ?? null;
  }
  requireSchoolScope(id: string, schoolId: string | null, permission?: StaffPermission): void {
    const scope = this.requiredStaffScope(id, permission);
    if (scope !== null && scope !== schoolId) fail('FORBIDDEN', 'This role only has access to its assigned school.');
  }
  isStaff(id: string): boolean { return this.staffRank(id) !== null; }
  requireStaff(id: string): void { if (!this.isStaff(id)) fail('FORBIDDEN', 'Staff access is required.'); }
  can(id: string, permission: StaffPermission): boolean {
    return this.staffAccess(id)?.permissions.includes(permission) ?? false;
  }
  permit(id: string, permission: StaffPermission): void {
    if (!this.can(id, permission)) fail('FORBIDDEN', this.isStaff(id) ? 'Your staff role doesn’t include this.' : 'Staff access is required.');
  }
  /**
   * Whether `actorId` may use support tools on `targetId`. The owner may act on anyone. Other staff never act on the
   * owner, on another staff account, or on their own, so no role can lock out or quietly watch someone above it.
   */
  canTarget(actorId: string, targetId: string): boolean {
    if (this.isAdmin(actorId)) return true;
    return targetId !== actorId && !this.isAdmin(targetId) && !this.db.prepare('SELECT 1 FROM staff_roles WHERE user_id=?').get(targetId);
  }
  /**
   * schools.edit outside the support console, in member procedures (the class directory, the lunch menu). The owner
   * keeps the access it always had; other staff need a recent Google sign-in there too, as in the console.
   */
  canEditSchool(id: string, schoolId: string): boolean {
    const access = this.staffAccess(id);
    if (access?.role === 'owner') return true;
    return !!access && access.permissions.includes('schools.edit')
      && (!access.schoolId || access.schoolId === schoolId)
      && adminSignInAllowed(this.request?.authAt ?? null);
  }
  guardTarget(actorId: string, targetId: string): void {
    if (this.canTarget(actorId, targetId)) return;
    fail('FORBIDDEN', targetId === actorId ? 'Staff can’t use support tools on their own account.' : 'Only the owner can use support tools on a staff account.');
  }
  profile(id: string, input: z.infer<typeof namesSchema>): User {
    const current = this.user(id);
    const names = namesSchema.parse(input);
    // Only a new or changed display name is checked, so an existing student can still save a new full name.
    if (names.displayName !== current.displayName && reservedDisplayName(names.displayName)) fail('BAD_REQUEST', 'Choose a display name that doesn’t mention Quasar or support.');
    this.db.prepare('UPDATE users SET display_name=?,full_name=? WHERE id=?').run(names.displayName, names.fullName, id);
    return this.user(id);
  }
  /** Account → Look: how Today's Now card shows the next class. Account-wide, like the names. */
  setNowCard(id: string, style: NowCardStyle): User {
    this.user(id);
    // now_split too, so a build from the beta, or a rollback to one, still shows the same card.
    this.db.prepare('UPDATE users SET now_card=?, now_split=? WHERE id=?').run(NOW_CARD_COLUMN[style], NOW_CARD_COLUMN[style], id);
    return this.user(id);
  }
  schools(query = '', limit = 100): School[] {
    const rows = this.db.prepare(`SELECT s.*, (SELECT count(*) FROM users u WHERE u.school_id=s.id) member_count, ${LOGO_VERSION}
      FROM schools s WHERE instr(lower(s.name || ' ' || s.location), lower(?)) > 0 ORDER BY s.name LIMIT ?`).all(query, limit) as SchoolRow[];
    return rows.map(row => this.schoolFromRow(row));
  }
  /** School search for onboarding. Only summaries: the chosen school's schedule is fetched separately. */
  schoolSummaries(query = '', limit = 100): SchoolSummary[] {
    const rows = this.db.prepare(`SELECT s.id, s.name, s.location, s.version, s.approved, s.member_locked, s.support_locked,
        (SELECT count(*) FROM users u WHERE u.school_id=s.id) member_count
      FROM schools s WHERE instr(lower(s.name || ' ' || s.location), lower(?)) > 0 ORDER BY s.name LIMIT ?`).all(query, limit) as Omit<SchoolRow, 'schedule' | 'email_domains' | 'feed_platforms' | 'schedule_platforms'>[];
    return rows.map(row => ({ id: row.id, name: row.name, location: row.location, version: row.version,
      approved: !!row.approved, memberLocked: !!row.member_locked, supportLocked: !!row.support_locked, memberCount: row.member_count }));
  }
  private schoolFromRow(row: SchoolRow): School {
    return { id: row.id, name: row.name, location: row.location, schedule: JSON.parse(row.schedule), version: row.version,
      approved: !!row.approved, memberLocked: !!row.member_locked, supportLocked: !!row.support_locked, memberCount: row.member_count, emailDomains: parseEmailDomains(row.email_domains ?? ''), feedPlatforms: parsePlatforms('calendar', row.feed_platforms ?? ''), schedulePlatforms: parsePlatforms('schedule', row.schedule_platforms ?? ''), logo: schoolLogoUrl(row.id, row.logo_version) };
  }
  school(id: string): School {
    const row = this.db.prepare(`SELECT s.*, (SELECT count(*) FROM users u WHERE u.school_id=s.id) member_count, ${LOGO_VERSION} FROM schools s WHERE s.id=?`).get(id) as SchoolRow | undefined;
    if (!row) return fail('NOT_FOUND', 'School not found.');
    return this.schoolFromRow(row);
  }
  /**
   * Appends to audit_log (append-only: see migration 16 in src/server/db.ts). Rows written by the owner or any staff
   * role also keep the request's address and browser, and a copy goes to the server log (journald), which the
   * database cannot rewrite.
   */
  audit(actorId: string, action: string, schoolId: string | null, detail: unknown, createdAt = now()): void {
    const role = this.request !== null ? this.staffRank(actorId) : null;
    const ip = role ? this.request!.ip : null, userAgent = role ? this.request!.userAgent : null;
    this.db.prepare('INSERT INTO audit_log(actor_id,action,school_id,detail,created_at,ip,user_agent) VALUES(?,?,?,?,?,?,?)').run(actorId, action, schoolId, JSON.stringify(detail), createdAt, ip, userAgent);
    if (role) console.info(`audit ${JSON.stringify({ actorId, role, action, schoolId, detail, createdAt, ip, userAgent })}`);
  }
  createSchool(id: string, raw: z.infer<typeof createSchoolSchema>): School {
    this.ready(id);
    const input = createSchoolSchema.parse(raw);
    checkSchoolScheduleSize(input.schedule);
    return this.db.transaction(() => {
      const recent = this.db.prepare("SELECT count(*) n FROM audit_log WHERE actor_id=? AND action='school.create' AND created_at > ?").get(id, new Date(Date.now() - 86400000).toISOString()) as {n: number};
      if (recent.n >= 5) fail('TOO_MANY_REQUESTS', 'You can create up to five schools per day. Contact support for help.');
      const schoolId = randomUUID();
      this.db.prepare('INSERT INTO schools(id,name,location,schedule,created_at) VALUES(?,?,?,?,?)').run(schoolId, input.name, input.location, JSON.stringify(input.schedule), now());
      this.db.prepare('INSERT INTO school_revisions VALUES(?,?,?,?,?)').run(schoolId, 1, JSON.stringify(input.schedule), id, now());
      this.audit(id, 'school.create', schoolId, {});
      return this.school(schoolId);
    }).immediate();
  }
  join(id: string, raw: z.infer<typeof joinSchema>): void {
    this.ready(id);
    const input = joinSchema.parse(raw);
    this.db.transaction(() => {
      const previousSchool = this.user(id).schoolId;
      if (input.expectedSchoolId && previousSchool !== input.expectedSchoolId) fail('CONFLICT', 'Your school changed in another session. Refresh Quasar and try again.');
      if (input.expectedSchoolId === input.schoolId) fail('BAD_REQUEST', 'Choose a different school.');
      const school = this.school(input.schoolId);
      const community = new CommunityService(this);
      if (community.isBanned(id, school.id)) fail('FORBIDDEN', 'Support removed you from this school. You can read the reason and appeal on the school step.');
      if (input.choice === 'approved' && !school.approved) fail('BAD_REQUEST', 'Choose the community schedule explicitly, or build your own.');
      if (input.choice === 'personal' && !input.personalSchedule) fail('BAD_REQUEST', 'Provide your personal schedule.');
      const existing = this.entity(id, 'personal');
      let data = personalScheduleSchema.parse(existing && !existing.deleted ? existing.data : emptyPersonalSchedule());
      if (previousSchool && previousSchool !== school.id) {
        const periods = data.periods;
        data = materializePersonalSchedule(this.school(previousSchool).schedule, data);
        if (periods) data = { ...data, periods };
      }
      // Joining is online and deliberately establishes the schedule source. Existing classes and overrides survive.
      const updated = personalScheduleSchema.parse({ ...data, ...(input.grade ? { grade: input.grade } : {}), customSchedule: input.choice === 'personal' ? input.personalSchedule : null });
      this.writeEntity(id, { id: 'personal', kind: 'personal', version: (existing?.version || 0) + 1, data: updated, deleted: false });
      // Switching schools ends membership of the old one, so an open proposal there is withdrawn.
      if (previousSchool && previousSchool !== school.id) community.withdrawProposals(id, previousSchool);
      this.db.prepare('UPDATE users SET school_id=?,reviewed_version=? WHERE id=?').run(school.id, school.version, id);
      // A new school's room starts read up to now (docs/CHAT.md §16).
      if (previousSchool !== school.id) seedSchoolMember(this.db, id, school.id);
      this.db.prepare('UPDATE schools SET member_locked=1 WHERE id=? AND (SELECT count(*) FROM users WHERE school_id=?) >= 10').run(school.id, school.id);
      community.onJoin(id, school.id);
      this.audit(id, 'school.join', school.id, {choice: input.choice});
    }).immediate();
  }
  updateSchool(id: string, raw: z.infer<typeof schoolUpdateSchema> | z.infer<typeof adminUpdateSchema>, asAdmin = false): School {
    this.ready(id);
    const input = asAdmin ? adminUpdateSchema.parse(raw) : schoolUpdateSchema.parse(raw);
    return this.db.transaction(() => {
      if (asAdmin) this.requireSchoolScope(id, input.schoolId, 'schools.edit');
      const school = this.school(input.schoolId);
      if (!asAdmin) {
        if (this.user(id).schoolId !== school.id) fail('FORBIDDEN', 'Only school members can edit this schedule.');
        if (school.memberLocked || school.supportLocked || school.memberCount >= 10) fail('FORBIDDEN', 'This schedule is locked. Send a correction to support.');
      }
      if (school.version !== input.expectedVersion) fail('CONFLICT', 'The school schedule changed. Reload and review it before saving.');
      const admin = asAdmin ? input as z.infer<typeof adminUpdateSchema> : null;
      const updatedSchedule = input.grades ? applyScheduleToGrades(school.schedule, input.schedule, input.grades)
        : asAdmin && !admin?.exceptionGradesExplicit ? applySchoolExceptions(school.schedule, input.schedule) : input.schedule;
      checkSchoolScheduleSize(updatedSchedule);
      this.db.prepare('UPDATE schools SET schedule=?,version=version+1,approved=?,support_locked=? WHERE id=?')
        .run(JSON.stringify(updatedSchedule), admin ? Number(admin.approved) : 0, admin ? Number(admin.supportLocked) : Number(school.supportLocked), school.id);
      this.db.prepare('INSERT INTO school_revisions VALUES(?,?,?,?,?)').run(school.id, school.version + 1, JSON.stringify(updatedSchedule), id, now());
      this.reconcileSchoolPersonalSchedules(school.id, updatedSchedule, school.schedule);
      // A member who was up to date has just seen this revision, so they are not asked to review their own edit.
      if (!asAdmin) this.db.prepare('UPDATE users SET reviewed_version=? WHERE id=? AND reviewed_version=?').run(school.version + 1, id, school.version);
      // Proposals built on the old revision can no longer apply, including ones awaiting support.
      this.db.prepare("UPDATE schedule_proposals SET status='superseded', closed_at=? WHERE school_id=? AND status IN ('open','awaiting-support') AND base_version<>?").run(now(), school.id, school.version + 1);
      // A domain verifies every member whose Google address is on it (CommunityService.verifyByDomain), so changing
      // the list is a verification decision, not a schedule edit.
      if (admin?.emailDomains && admin.emailDomains.join(',') !== school.emailDomains.join(',') && !this.can(id, 'verification')) fail('FORBIDDEN', 'Changing a school’s email domains verifies its students, so it needs the verification permission.');
      if (admin?.emailDomains) this.db.prepare('UPDATE schools SET email_domains=? WHERE id=?').run(admin.emailDomains.join(','), school.id);
      this.audit(id, asAdmin ? 'school.adminUpdate' : 'school.update', school.id, { fromVersion: school.version, approved: admin?.approved ?? false, supportLocked: admin?.supportLocked ?? school.supportLocked,
        // Domains grant verification, so a change to them is recorded like the approval and lock.
        ...(admin?.emailDomains && admin.emailDomains.join(',') !== school.emailDomains.join(',') ? { fromDomains: school.emailDomains, toDomains: admin.emailDomains } : {}) });
      return this.school(school.id);
    }).immediate();
  }
  acknowledge(id: string, version: number) {
    const user = this.ready(id);
    if (!user.schoolId) return fail('BAD_REQUEST', 'Join a school first.');
    const school = this.school(user.schoolId);
    if (school.version !== version) fail('CONFLICT', 'A newer school correction needs review.');
    this.db.transaction(() => {
      this.reconcilePersonalSchedule(id, school.schedule, this.personalComparisonSchedule(id, school));
      this.db.prepare('UPDATE users SET reviewed_version=? WHERE id=?').run(version, id);
    }).immediate();
  }
  workspace(id: string, options: ClientOptions = {}) {
    const user = this.user(id);
    const school = user.schoolId ? this.school(user.schoolId) : null;
    const {reviewed_version: reviewed} = this.db.prepare('SELECT reviewed_version FROM users WHERE id=?').get(id) as UserRow;
    let review: {previous: Schedule; current: Schedule; version: number} | null = null;
    if (school && reviewed && reviewed !== school.version) {
      const old = this.db.prepare('SELECT schedule FROM school_revisions WHERE school_id=? AND version=?').get(school.id, reviewed) as {schedule: string} | undefined;
      if (old) review = {previous: JSON.parse(old.schedule), current: school.schedule, version: school.version};
    }
    if (school) this.reconcilePersonalSchedule(id, school.schedule, review?.previous);
    const rows = this.db.prepare('SELECT * FROM entities WHERE owner_id=?').all(id) as EntityRow[];
    if (this.limitedOwner) return {
      limitedOwner: true, user, school, review, entities: rows.map(row => forClient(entityFromRow(row), options)),
      isAdmin: false, staff: null, schoologyConnected: false, subscriptions: [], feedGuides: { platforms: [], guides: {} }, scheduleGuides: { platforms: [], guides: {} },
      scheduleFeed: null, importConflicts: [], sanctions: { bans: [], pause: null }, betas: [],
      status: { auto: false, rules: {}, manual: null },
      community: { verification: { status: 'none' as const, method: null }, incomingRequests: 0, friendCount: 0,
        classmates: [], classDirectory: [], unreadChats: 0, unreadAt: now(), chatPush: false, statuses: [] },
    };
    // Calendar rows saved before keyed hashes are rekeyed here, by the web bundle that also reads them (see rekeyOnLoad).
    new CalendarService(this.db).rekeyOnLoad(id);
    return { ...(this.limitedOwner ? { limitedOwner: true } : {}), schoologyConnected: !!this.db.prepare('SELECT 1 FROM schoology_connections c LEFT JOIN schoology_school_settings k ON k.school_id=(SELECT school_id FROM users WHERE id=c.user_id) WHERE c.user_id=? AND (c.credential_id IS NULL OR c.credential_id=k.credential_id)').get(id), user, school, entities: rows.map(row => forClient(entityFromRow(row), options)), review, isAdmin: this.isAdmin(id), staff: this.staffAccess(id), subscriptions: listSubscriptions(this.db, id), feedGuides: new SetupGuideService(this).resolved('calendar', school?.id ?? null), scheduleGuides: new SetupGuideService(this).resolved('schedule', school?.id ?? null), scheduleFeed: scheduleFeedStatus(this.db, id), importConflicts: listImportConflicts(this.db, id), community: new CommunityService(this).summary(id), sanctions: this.sanctions(id), betas: new BetaService(this).joined(id), status: new StatusService(this).own(id) };
  }
  entity(id: string, entityId: string): Entity | null {
    const row = this.db.prepare('SELECT * FROM entities WHERE owner_id=? AND id=?').get(id, entityId) as EntityRow | undefined;
    return row ? entityFromRow(row) : null;
  }
  private writeEntity(owner: string, entity: Entity): void {
    this.db.prepare(`INSERT INTO entities(owner_id,id,kind,version,data,deleted) VALUES(?,?,?,?,?,?)
      ON CONFLICT(owner_id,id) DO UPDATE SET version=excluded.version,data=excluded.data,deleted=excluded.deleted`)
      .run(owner, entity.id, entity.kind, entity.version, JSON.stringify(entity.data), Number(entity.deleted));
    this.db.prepare('INSERT INTO entity_history VALUES(?,?,?,?)').run(owner, entity.id, entity.version, JSON.stringify(entity));
  }
  /** Converts old day copies before their comparison revision disappears, and removes adopted slot changes. */
  reconcilePersonalSchedule(id: string, school: Schedule, previous?: Schedule): void {
    this.db.transaction(() => {
      const entity = this.entity(id, 'personal');
      if (!entity || entity.deleted) return;
      const parsed = personalScheduleSchema.safeParse(entity.data);
      if (!parsed.success) return;
      const normalized = normalizePersonalSchedule(school, parsed.data, previous);
      if (canonical(normalized) !== canonical(entity.data)) this.writeEntity(id, { ...entity, version: entity.version + 1, data: normalized });
    }).immediate();
  }
  /** Called inside every published school revision, including a proposal passing. */
  reconcileSchoolPersonalSchedules(schoolId: string, school: Schedule, previous?: Schedule): void {
    const members = this.db.prepare('SELECT id FROM users WHERE school_id=?').all(schoolId) as Array<{ id: string }>;
    for (const member of members) this.reconcilePersonalSchedule(member.id, school, this.personalComparisonSchedule(member.id, { schedule: previous ?? school }));
  }
  private personalComparisonSchedule(id: string, school: Pick<School, 'schedule'>): Schedule {
    const row = this.db.prepare('SELECT r.schedule FROM users u JOIN school_revisions r ON r.school_id=u.school_id AND r.version=u.reviewed_version WHERE u.id=?').get(id) as { schedule: string } | undefined;
    return row ? scheduleSchema.parse(JSON.parse(row.schedule)) : school.schedule;
  }
  sync(id: string, raw: Mutation, options: ClientOptions = {}): SyncResult {
    this.ready(id);
    const input = mutationSchema.parse(raw) as Mutation;
    if (JSON.stringify(input).length > 1000000) fail('BAD_REQUEST', 'This change is too large.');
    if ((input.kind === 'personal') !== (input.id === 'personal')) fail('BAD_REQUEST', 'Invalid personal schedule ID.');
    if (input.kind === 'personal' && input.data === null) fail('BAD_REQUEST', 'Reset your personal schedule instead of deleting it.');
    if (input.base && (input.base.id !== input.id || input.base.kind !== input.kind)) fail('BAD_REQUEST', 'The change does not match its base.');
    const fingerprint = createHash('sha256').update(canonical(input)).digest('hex');
    return this.db.transaction(() => {
      const receipt = this.db.prepare('SELECT * FROM mutation_receipts WHERE owner_id=? AND mutation_id=?').get(id, input.mutationId) as { fingerprint: string; result: string } | undefined;
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) fail('BAD_REQUEST', 'A retry ID cannot be reused for a different change.');
        return resultForClient(JSON.parse(receipt.result) as SyncResult, options);
      }
      const schoolId = input.kind === 'personal' ? this.user(id).schoolId : null;
      const school = schoolId ? this.school(schoolId) : null;
      const comparison = school ? this.personalComparisonSchedule(id, school) : undefined;
      if (school) this.reconcilePersonalSchedule(id, school.schedule, comparison);
      let current = this.entity(id, input.id);
      if (current && current.kind !== input.kind) fail('BAD_REQUEST', 'Entity kind cannot change.');
      this.checkSyncQuota(id, input, current);
      if (input.base) {
        const history = this.db.prepare('SELECT entity FROM entity_history WHERE owner_id=? AND id=? AND version=?').get(id, input.id, input.base.version) as {entity: string} | undefined;
        const recorded = history ? JSON.parse(history.entity) as Entity : null;
        // An older client was sent this revision without completedAt, and it shares the device store with newer tabs,
        // so a base without it is accepted from any client. The merge then uses the recorded revision, so the stored
        // stamp is kept rather than read as the client removing it.
        if (!recorded || ![recorded, forClient(recorded, { legacyTasks: true }), forClient(recorded, { legacyWorkLocation: true }), forClient(recorded, { legacyTasks: true, legacyWorkLocation: true })].some(version => canonical(version) === canonical(input.base))) fail('BAD_REQUEST', 'The base revision is not recognized. Reload before retrying.');
        input.base = recorded;
      }
      if (input.data) this.validateData(input.kind, input.data);
      // Older clients never saw these fields. An unrelated edit must not clear the saved classification.
      if (input.kind === 'task' && input.data && options.legacyWorkLocation) {
        for (const key of ['workLocation', 'workLocationSource']) {
          if (input.base?.data[key] !== undefined) input.data[key] = input.base.data[key];
        }
      }
      if (input.kind === 'personal') {
        const normalize = (data: Record<string, unknown>) => {
          const parsed = personalScheduleSchema.parse(data);
          return school ? normalizePersonalSchedule(school.schedule, parsed, comparison) : parsed;
        };
        if (input.base && !input.base.deleted) input.base = { ...input.base, data: normalize(input.base.data) };
        if (input.data) input.data = normalize(input.data);
        if (current && !current.deleted) current = { ...current, data: normalize(current.data) };
      }
      if (input.kind === 'task' && input.data && canonical(input.data.imported ?? null) !== canonical(input.base?.data.imported ?? null)) {
        fail('BAD_REQUEST', 'Calendar source metadata can only be changed by calendar synchronization.');
      }
      // completedAt is server-owned: a client's value (an optimistic stamp) never counts as an edit, so two devices
      // completing the same task never conflict over it, and the stored time is stamped below from the transition.
      const completedAt = completionTime(input.data?.completedAt, new Date());
      if (input.kind === 'task' && input.data) input.data = withoutCompletionEdit(input.data, input.base);
      let result = mergeMutation(input, current);
      if (result.status === 'applied') {
        if (input.kind === 'task' && !result.entity.deleted) result.entity.data = stampCompletion(result.entity.data, current && !current.deleted ? current.data : null, completedAt);
        if (!result.entity.deleted) {
          const parsed = (input.kind === 'task' ? taskSchema : personalScheduleSchema).safeParse(result.entity.data);
          if (parsed.success) result.entity.data = parsed.data;
          else result = { status: 'conflict', current, paths: parsed.error.issues.map(issue => '/' + issue.path.join('/')) };
        }
        if (result.status === 'applied' && input.kind === 'personal' && school && !result.entity.deleted) {
          const personal = personalScheduleSchema.parse(result.entity.data);
          const before = current && !current.deleted ? personalScheduleSchema.parse(current.data) : emptyPersonalSchedule();
          const basis = personal.customSchedule ?? scheduleForGrade(school.schedule, personal.grade);
          const paths: string[] = [];
          for (const day of basis.cycleDays) {
            const slots = cycleDaySlots(day, personal);
            // A school revision may already have introduced an overlap. Preserve it while unrelated fields save.
            if (canonical(slots) === canonical(cycleDaySlots(day, before))) continue;
            const valid = cycleDaySchema.safeParse({ ...day, slots });
            if (!valid.success) paths.push(`/cycleDayOverrides/${day.id}`);
          }
          if (paths.length) result = { status: 'conflict', current, paths };
        }
        // mergeMutation always returns the next revision, even when the merged data is unchanged (two identical edits),
        // so every applied change is written and recorded in history.
        if (result.status === 'applied') {
          this.writeEntity(id, result.entity);
          if (input.kind === 'task' && current && !current.deleted && !current.data.completed && !result.entity.deleted && result.entity.data.completed) this.addSuccessor(id, input.id, result.entity.data);
        }
      }
      // The receipt keeps the full result; a replay is shaped for whichever client asks.
      this.db.prepare('INSERT INTO mutation_receipts VALUES(?,?,?,?,?)').run(id, input.mutationId, fingerprint, JSON.stringify(result), now());
      return resultForClient(result, options);
    }).immediate();
  }
  /**
   * The next task of a repeating series, once its current task is checked off (by a sync, or by support in the user
   * console). Runs in the caller's transaction; a series only ever gets one successor per task.
   */
  addSuccessor(owner: string, taskId: string, completed: Record<string, unknown>): void {
    // A successor the schema rejects (its date steps past 2199) would be stored but hidden everywhere, so the series ends instead.
    const next = taskSchema.safeParse(nextRecurringTask(taskSchema.parse(completed)));
    const existing = this.db.prepare('SELECT successor_id FROM recurring_successors WHERE owner_id=? AND parent_id=?').get(owner, taskId);
    if (!next.success || existing) return;
    const successorId = 'repeat_' + createHash('sha256').update(JSON.stringify([owner, taskId, next.data.dueDate])).digest('hex');
    if (this.entity(owner, successorId)) fail('CONFLICT', 'The next repeating task ID is already in use.');
    this.writeEntity(owner, { id: successorId, kind: 'task', version: 1, data: next.data, deleted: false });
    this.db.prepare('INSERT INTO recurring_successors(owner_id,parent_id,successor_id) VALUES(?,?,?)').run(owner, taskId, successorId);
  }
  /** Replays of an existing receipt never reach this, so retries of applied changes always succeed. */
  private checkSyncQuota(id: string, input: Mutation, current: Entity | null): void {
    const since = new Date(Date.now() - 86400000).toISOString();
    // octet_length reads each receipt's size from its record header; length() would read the whole text (up to 1 MB
    // each) on every sync while the write lock is held.
    const recent = this.db.prepare('SELECT count(*) n, coalesce(sum(octet_length(result)),0) bytes FROM mutation_receipts WHERE owner_id=? AND created_at > ?').get(id, since) as { n: number; bytes: number };
    if (recent.n >= SYNC_LIMITS.dailyMutations || recent.bytes + Buffer.byteLength(JSON.stringify(input.data)) > SYNC_LIMITS.dailyBytes) {
      fail('TOO_MANY_REQUESTS', 'You’ve made a lot of changes today. They’re saved on this device and will sync later.');
    }
    // Only a new (or restored) task adds to the count, so edits and deletions still go through at the limit.
    // Calendar imports do not count: the feed limits bound them, they are never deleted automatically, and a busy
    // feed must not lock the student out of adding their own tasks. Every import has an `ical_` ID and server-owned
    // `imported` metadata that a client cannot set, so the ID test only skips parsing the JSON of the other rows.
    if (input.kind === 'task' && input.data && (!current || current.deleted)) {
      const live = this.db.prepare(`SELECT count(*) n FROM entities WHERE owner_id=? AND kind='task' AND deleted=0
        AND NOT (id LIKE 'ical\\_%' ESCAPE '\\' AND json_extract(data,'$.imported') IS NOT NULL)`).get(id) as { n: number };
      if (live.n >= SYNC_LIMITS.liveTasks) fail('BAD_REQUEST', `You have ${SYNC_LIMITS.liveTasks.toLocaleString('en-US')} tasks, the most Quasar keeps. Delete tasks you’ve finished, then try again.`);
    }
  }
  private validateData(kind: 'task' | 'personal', data: Record<string, unknown>): Record<string, unknown> {
    const parsed = (kind === 'task' ? taskSchema : personalScheduleSchema).safeParse(data);
    if (!parsed.success) {
      // Students see this (a parked change says why it was refused), so only the schema's own sentences are used.
      const reasons = [...new Set(parsed.error.issues.filter(issue => issue.code === 'custom').map(issue => issue.message.replace(/\.?$/, '.')))];
      fail('BAD_REQUEST', reasons.length ? reasons.join(' ') : 'Part of this change isn’t in a form Quasar can save.');
    }
    return parsed.data!;
  }
  requestCorrection(id: string, message: string) {
    const user = this.ready(id);
    if (!user.schoolId) return fail('BAD_REQUEST', 'Join a school first.');
    return this.sendSupportRequest(id, user.schoolId, message, 'school:correction');
  }
  /** Feedback from any signed-in student, including ones still in setup. Lands in the same support inbox. */
  feedback(id: string, message: string) {
    const user = this.user(id);
    return this.sendSupportRequest(id, user.schoolId, message);
  }
  private sendSupportRequest(id: string, schoolId: string | null, message: string, kind: '' | 'school:correction' = '') {
    const text = z.string().trim().min(10).max(5000).parse(message);
    const count = this.db.prepare(`SELECT count(*) n FROM support_requests WHERE user_id=? AND resolved_at IS NULL AND kind<>'${MERGE_KIND}'`).get(id) as {n: number};
    if (count.n >= 5) fail('TOO_MANY_REQUESTS', 'You already have five open requests. Wait for support to review them.');
    this.db.prepare('INSERT INTO support_requests(id,school_id,user_id,message,created_at,kind) VALUES(?,?,?,?,?,?)').run(randomUUID(), schoolId, id, text, now(), kind);
  }
  /**
   * Whether this staff account handles requests of `kind`: an appeal goes with the sanction it appeals, beta feedback
   * with support, a class merge with schedule editors, and a correction request (sent from the School view) with
   * support or schedule editors.
   */
  private handlesRequest(id: string, kind: string, userId: string, schoolId: string | null, scope: string | null): boolean {
    if (scope && (schoolId !== scope || !['school:correction', 'appeal:ban', MERGE_KIND].includes(kind))) return false;
    if (!this.canTarget(id, userId)) return false;
    if (kind === 'appeal:pause') return this.can(id, 'chat.pause');
    if (kind === 'appeal:ban') return this.can(id, 'members.remove');
    if (kind.startsWith('beta:')) return this.can(id, 'requests');
    if (kind === MERGE_KIND) return this.can(id, 'schools.edit');
    return this.can(id, 'requests') || this.can(id, 'schools.edit');
  }
  /** Open requests this staff account handles (handlesRequest). */
  requests(id: string) {
    const scope = this.requiredStaffScope(id);
    // `detail` is a beta report's diagnostics (src/server/betas.ts) or a class merge (src/server/directory.ts); other kinds have none.
    const rows = this.db.prepare(`SELECT r.id,r.user_id userId,r.school_id schoolId,r.message,r.created_at createdAt,s.name schoolName,u.email email,u.display_name displayName,r.kind,r.detail
      FROM support_requests r LEFT JOIN schools s ON s.id=r.school_id JOIN users u ON u.id=r.user_id WHERE resolved_at IS NULL AND (? IS NULL OR r.school_id=?) ORDER BY r.created_at`).all(scope, scope) as {id: string; userId: string; schoolId: string | null; message: string; createdAt: string; schoolName: string | null; email: string; displayName: string; kind: '' | 'school:correction' | 'appeal:pause' | 'appeal:ban' | `beta:${string}` | typeof MERGE_KIND; detail: string | null}[];
    return rows.filter(row => this.handlesRequest(id, row.kind, row.userId, row.schoolId, scope)).map(({ detail, ...row }) => row.kind === MERGE_KIND
      ? { ...row, diagnostics: null, merge: detail ? mergeRequestView(this.db, row.schoolId, detail) : null }
      : { ...row, diagnostics: detail ? JSON.parse(detail) as StoredBetaDiagnostics : null, merge: null });
  }
  resolveRequest(id: string, requestId: string) {
    this.requireStaff(id);
    this.db.transaction(() => {
      const request = this.db.prepare('SELECT user_id, school_id, kind FROM support_requests WHERE id=? AND resolved_at IS NULL').get(requestId) as { user_id: string; school_id: string | null; kind: string } | undefined;
      if (!request) fail('NOT_FOUND', 'This request was already resolved.');
      if (!this.handlesRequest(id, request!.kind, request!.user_id, request!.school_id, this.requiredStaffScope(id))) fail('FORBIDDEN', 'Your staff role doesn’t handle this request.');
      this.db.prepare('UPDATE support_requests SET resolved_at=? WHERE id=?').run(now(), requestId);
      this.audit(id, 'support.resolveRequest', request!.school_id, { userId: request!.user_id, requestId });
    }).immediate();
  }
}
/** The bytes really are the image type they claim: JPEG (FF D8 FF), PNG (89 50 4E 47) or WebP (RIFF....WEBP). */
export function imageBytesMatch(bytes: Buffer, mime: string): boolean {
  if (mime === 'image/jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (mime === 'image/webp') return bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  return false;
}
type EntityRow = { id: string; kind: Entity['kind']; version: number; data: string; deleted: number };
function entityFromRow(row: EntityRow): Entity { return { id: row.id, kind: row.kind, version: row.version, data: JSON.parse(row.data), deleted: !!row.deleted }; }
