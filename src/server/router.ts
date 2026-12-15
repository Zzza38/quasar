import { ownerMerged } from './owner-link';
import { IN_WEBGFA } from '@/lib/base-path';
import { saveSchoologySchool, schoologySchoolSchema, schoologySchoolSummary } from './schoology-school-config';
import { AnnouncementService, announcementPageSchema, publishAnnouncementSchema } from './announcements';
import { prepareChatImage } from './chat-images';
import { initTRPC, StandardSchemaV1Error, TRPCError } from '@trpc/server';
import { z, ZodError } from 'zod';
import { NotificationService, pushSubscriptionSchema, pushEndpointSchema } from './notifications';
import { Service, type ClientOptions, namesSchema, createSchoolSchema, schoolUpdateSchema, adminUpdateSchema, joinSchema, mutationSchema, avatarUploadSchema, appealSchema } from './service';
import { CalendarService, listSubscriptions, subscribeSchema } from './calendar';
import { ScheduleFeedService, connectScheduleFeedSchema, previewScheduleFeedSchema } from './schedule-feed';
import { DirectoryService, directorySaveSchema, directoryRemoveSchema, directoryImportSchema, directoryPublishSchema, directoryConfirmSchema, directoryMergeSchema } from './directory';
import { ScanService, scanInputSchema } from './scan';
import { SchoologyService, gradeDetailSchema, gradeGoalInputSchema, gradebookSchema, schoologyFinishSchema, schoologySettingsSchema, schoologySyncSchema, sectionClassSchema } from './schoology';
import { scanProgress, withScanProgress } from './scan-progress';
import { BillingService, checkoutSchema, stripeConfig } from './billing';
import { AiService, aiAssessmentsSchema, aiBreakdownSchema, aiDuplicatesSchema, aiKeySchema, aiSortSchema, openRouterFinishSchema } from './ai';
import { MergeService, mergeIdSchema, mergeSchema, notDuplicatesSchema } from './merges';
import { ParentSummaryService, setSummarySectionsSchema } from './parent-summary';
import { PhotoTaskService, photoTasksSchema } from './photo-tasks';
import { StudyService, studyCreateSchema, studyProgressSchema, studyTaskSchema } from './study';
import { PlanService, planEstimateSchema, planMarkSchema } from './plan';
import { CommunityService, memberIdSchema, proofSchema, reportSchema } from './community';
import { ProposalService, proposalCreateSchema, voteSchema } from './proposals';
import { SchoolLogoService, logoProposeSchema, logoSetSchema, logoVoteSchema } from './school-logos';
import { ScheduleSignalsService } from './schedule-signals';
import { PERSONAL_SCHEDULE_CLIENT_VERSION } from '@/domain/schedule';
import { ChatService, chatUserSchema, chatThreadSchema, chatSendSchema, chatReactSchema, chatDeleteSchema, chatEditSchema, chatSearchSchema, chatReadSchema, chatMuteSchema, chatTypingSchema, chatReportSchema, pauseChatSchema } from './chat';
import { GroupChatService, groupCreateSchema, groupRenameSchema, groupMembersSchema, groupMemberSchema, groupIdSchema, groupThreadSchema, groupSendSchema, groupReactSchema, groupDeleteSchema, groupEditSchema, groupSearchSchema, groupReadSchema, groupMuteSchema, groupTypingSchema, groupReportSchema } from './group-chat';
import { TASK_CLIENT_VERSION } from '@/domain/task';
import { GlobalChatService, globalThreadSchema, globalSendSchema, globalReactSchema, globalDeleteSchema, globalEditSchema, globalEditOwnSchema, globalSearchSchema, globalReadSchema, globalMuteSchema,
  SchoolChatService, schoolThreadSchema, schoolSendSchema, schoolReactSchema, schoolDeleteSchema, schoolEditSchema, schoolEditOwnSchema, schoolSearchSchema, schoolReadSchema, schoolMuteSchema } from './global-chat';

import { MenuService, menuLookupSchema, menuSetSchema, menuWeekSchema } from './menu';
import { guideImageUploadSchema, guidePlatformsUpdateSchema, saveGuideSchema, SetupGuideService } from './setup-guides';
import { ADMIN_REAUTH_MESSAGE, ADMIN_SIGN_IN_MAX_AGE_MS, adminSignInAllowed } from '@/lib/admin-session';
import { SupportService, accountEditSchema, auditQuerySchema, feedActionSchema, friendshipRemoveSchema, personalEditSchema, reasonedUserSchema, schoolDetailsSchema, schoolMoveSchema, supportViewSchema, suspendSchema, taskDeleteSchema, taskEditSchema, unbanSchema, userSearchSchema, verificationSetSchema } from './support';
import { assertModTarget, modOverrideSchema, readModOverrides, setModOverride } from './mods';
import { NOW_CARD_STYLES } from '@/lib/now-split';
import { BetaService, betaEnrollSchema, betaFeedbackSchema, betaJoinSchema, betaLeaveSchema, betaMemberSchema } from './betas';
import { listCopies } from './instances';
import { StatusService, manualStatusSchema, statusSettingsSchema } from './status';
import { isRealSite } from './real-site';
import { STAFF_ROLES, type StaffPermission } from '@/domain/staff';
import { grantStaffRole, listStaff, revokeStaffRole, searchStaffCandidates, setStaffRoleBlocked, staffCandidate } from './staff';
import { buildReport, recordProcedure } from './analytics';
import { analyticsReportInputSchema } from '@/domain/analytics';
/**
 * `authAt` is when the session's Google sign-in happened (src/server/auth.ts); owner tools need a recent one.
 * The tRPC route always sets it; a caller that leaves it out (tests, server code) is treated as signed in long ago.
 */
export type Context = { userId: string | null; service: Service; authAt?: number | null };
/** A signed-in account calling a support tool it may not use is recorded once a minute at most, so probing shows up in the audit log. */
function recordDenied(service: Service, userId: string, path: string): void {
  const since = new Date(Date.now() - 60_000).toISOString();
  if (service.db.prepare("SELECT 1 FROM audit_log WHERE actor_id=? AND action='admin.denied' AND created_at>?").get(userId, since)) return;
  service.audit(userId, 'admin.denied', null, { path, ip: service.request?.ip ?? null });
}
/** Shown instead of a serialized issue list when input fails validation. Keeps the code and data. */
export const INVALID_INPUT_MESSAGE = "Some of this doesn't look right. Check the fields and try again.";
/** Zod's built-in wording ("Invalid input", "Too small: …") is not written for students; custom refine messages are. */
const DEFAULT_ISSUE = /^(Invalid\b|Too (small|big)\b|Unrecognized key)/;
/**
 * Shown for any unexpected server failure. tRPC wraps a plain Error (a SqliteError, a library bug) as
 * INTERNAL_SERVER_ERROR carrying its raw message, which can name tables and columns; messages meant for
 * students are thrown as a TRPCError with another code instead.
 */
export const SERVER_ERROR_MESSAGE = 'Something went wrong. Please try again.';
const t = initTRPC.context<Context>().create({
  errorFormatter({ shape, error }) {
    if (!(error.cause instanceof ZodError || error.cause instanceof StandardSchemaV1Error)) {
      return error.code === 'INTERNAL_SERVER_ERROR' ? { ...shape, message: SERVER_ERROR_MESSAGE } : shape;
    }
    const first = (error.cause as { issues?: readonly { message?: unknown }[] }).issues?.[0]?.message;
    const message = typeof first === 'string' && first.trim() && !DEFAULT_ISSUE.test(first) ? first : INVALID_INPUT_MESSAGE;
    return { ...shape, message };
  },
});
/** Shown to a suspended account; the route already treats its session as signed out (getAuth), so this is a backstop. */
export const SUSPENDED_MESSAGE = 'Support suspended this account. Contact support if you think this is a mistake.';
/**
 * Site analytics for every procedure (src/server/analytics.ts): the caller's account counts as active today, a
 * successful mutation counts as an action by its path (the root `sync` by what it saved, task or personal), and a
 * server fault counts as a server error `path: CODE`. Inputs and error messages are never recorded; recording never
 * throws, so it cannot change a procedure's result.
 */
const analytics = t.middleware(async ({ ctx, path, type, getRawInput, next }) => {
  const result = await next();
  let syncKind: string | undefined;
  if (result.ok && type === 'mutation' && path === 'sync') {
    try { const raw = await getRawInput(); syncKind = raw && typeof raw === 'object' && 'kind' in raw ? String((raw as { kind: unknown }).kind) : undefined; } catch { /* count it as `sync` */ }
  }
  recordProcedure(ctx.service.db, { userId: ctx.userId, path, type, ok: result.ok, code: result.ok ? undefined : result.error.code, syncKind });
  return result;
});
// Check each resolved procedure, including calls inside a batch. New routes are closed by default.
const ownerWorkspacePaths = new Set(['session', 'workspace', 'sync']);
const procedure = t.procedure.use(({ ctx, path, next }) => {
  // The push worker sends privileged alerts to every endpoint on an owner account.
  if (IN_WEBGFA && ctx.userId && path.startsWith('notifications.') && path !== 'notifications.config'
      && ownerMerged(ctx.service.db, ctx.userId))
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Manage notifications directly on Quasar.' });
  if (ctx.service.limitedOwner && !ownerWorkspacePaths.has(path))
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Open Quasar directly to use this feature.' });
  return next();
}).use(analytics);
const authenticated = procedure.use(({ ctx, next }) => {
  const user = ctx.service.user(ctx.userId);
  if (ctx.service.db.prepare('SELECT 1 FROM users WHERE id=? AND suspended_at IS NOT NULL').get(user.id)) throw new TRPCError({ code: 'FORBIDDEN', message: SUSPENDED_MESSAGE });
  return next({ ctx: { ...ctx, userId: user.id } });
});
/**
 * The support-tool gate. `access` is a staff permission (src/domain/staff.ts), 'staff' for any staff role, or
 * 'owner' for the owner-only tools. Besides that check, the session must come from a recent Google sign-in
 * (ADMIN_SIGN_IN_MAX_AGE_MS), so a session cookie copied off a device is not enough to use them for its whole 30 days.
 */
type StaffGate = StaffPermission | 'staff' | 'owner';
function staffGate(ctx: { service: Service; userId: string; authAt?: number | null }, path: string, access: StaffGate): void {
  const allowed = access === 'owner' ? ctx.service.isAdmin(ctx.userId) : access === 'staff' ? ctx.service.isStaff(ctx.userId) : ctx.service.can(ctx.userId, access);
  if (!allowed) {
    recordDenied(ctx.service, ctx.userId, path);
    if (access === 'owner') ctx.service.admin(ctx.userId); else if (access === 'staff') ctx.service.requireStaff(ctx.userId); else ctx.service.permit(ctx.userId, access);
  }
  if (!adminSignInAllowed(ctx.authAt)) throw new TRPCError({ code: 'FORBIDDEN', message: ADMIN_REAUTH_MESSAGE });
}
const staff = (access: StaffGate) => authenticated.use(({ ctx, path, next }) => { staffGate(ctx, path, access); return next({ ctx }); });
const admin = staff('owner');
/**
 * Shown when a request is missing a field every current client sends: it comes from a tab still running a bundle
 * built before that field existed (an open tab or a resumed phone app keeps its old code across a deploy).
 */
export const OUTDATED_CLIENT_MESSAGE = 'Quasar has been updated. Reload the page, or close and reopen the app, to continue.';
/** Refuses a request without `field` with OUTDATED_CLIENT_MESSAGE, before input validation would give a vaguer one. */
const requiresField = (field: string) => t.middleware(async ({ getRawInput, next }) => {
  const raw = await getRawInput();
  if (!raw || typeof raw !== 'object' || !(field in raw)) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: OUTDATED_CLIENT_MESSAGE });
  return next();
});
const accountScoped = authenticated.use(requiresField('accountId')).input(z.object({ accountId: z.uuid() })).use(({ ctx, input, next }) => {
  if (input.accountId !== ctx.userId) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'The signed-in account changed. Sign in to the original account to manage its data.' });
  return next({ ctx });
});
/** Support mutations bound to the signed-in account, so an account switch in another tab can't write the audit log under the wrong account. */
const staffScoped = (access: StaffGate) => accountScoped.use(({ ctx, path, next }) => { staffGate(ctx, path, access); return next({ ctx }); });
const adminScoped = staffScoped('owner');
const roleExpectation = z.object({ role: z.enum(STAFF_ROLES), schoolId: z.uuid().nullable() });
const assignmentInput = z.object({ userId: z.uuid(), expectedSchoolId: z.uuid().nullable(), expectedGrant: roleExpectation });
/**
 * Moderating the public Global chat from the Messages view: a global.moderate check without the recent sign-in, as
 * the owner always had. Every edit is audited with the address and browser it came from.
 */
const moderatorScoped = accountScoped.use(({ ctx, next }) => { ctx.service.permit(ctx.userId, 'global.moderate'); return next({ ctx }); });
const clientVersionSchema = z.object({ clientVersion: z.number().int().positive().optional(), personalVersion: z.number().int().positive().optional() });
const clientOptions = (input: { clientVersion?: number; personalVersion?: number } | undefined): ClientOptions => ({ legacyTasks: (input?.clientVersion ?? 1) < 2, legacyWorkLocation: (input?.clientVersion ?? 1) < TASK_CLIENT_VERSION, legacyPersonal: (input?.personalVersion ?? 1) < 2, legacyFreePeriods: (input?.personalVersion ?? 1) < PERSONAL_SCHEDULE_CLIENT_VERSION });
const chat = (service: Service) => new ChatService(service);
const room = (service: Service) => new GlobalChatService(service);
const schoolRoom = (service: Service) => new SchoolChatService(service);
const groups = (service: Service) => new GroupChatService(service);
const support = (service: Service) => new SupportService(service);
const betas = (service: Service) => new BetaService(service);
const guides = (service: Service) => new SetupGuideService(service);
export const appRouter = t.router({
  announcements: t.router({
    management: staffScoped('staff').input(announcementPageSchema).query(({ ctx, input }) => new AnnouncementService(ctx.service).list(ctx.userId, input.before, true)),
    remove: staffScoped('staff').input(z.object({ id: z.number().int().positive() })).mutation(({ ctx, input }) => new AnnouncementService(ctx.service).withdraw(ctx.userId, input.id, 'remove')),
    cancel: staffScoped('staff').input(z.object({ id: z.number().int().positive() })).mutation(({ ctx, input }) => new AnnouncementService(ctx.service).withdraw(ctx.userId, input.id, 'cancel')),
    upcoming: staffScoped('staff').query(({ ctx }) => new AnnouncementService(ctx.service).upcoming(ctx.userId)),
    unread: accountScoped.query(({ ctx }) => new AnnouncementService(ctx.service).unread(ctx.userId)),
    list: accountScoped.input(announcementPageSchema).query(({ ctx, input }) => new AnnouncementService(ctx.service).list(ctx.userId, input.before)),
    publish: staffScoped('staff').input(publishAnnouncementSchema).mutation(({ ctx, input }) => new AnnouncementService(ctx.service).publish(ctx.userId, input)),
    dismiss: accountScoped.input(z.object({ id: z.number().int().positive() })).mutation(({ ctx, input }) => new AnnouncementService(ctx.service).dismiss(ctx.userId, input.id)),
  }),
  scheduleSignals: t.router({ list: authenticated.query(({ ctx }) => new ScheduleSignalsService(ctx.service).list(ctx.userId)) }),
  mods: procedure.query(({ ctx }) => ({ accountId: ctx.userId ?? null, overrides: readModOverrides(ctx.service, ctx.userId) })),
  // `staff`: the account's staff role and permissions (src/domain/staff.ts). `adminReady`: it is staff and signed in
  // recently enough to use the support tools (see `staffGate` above). `isAdmin` stays the owner alone.
  session: procedure.query(({ ctx }) => {
    if (!ctx.userId) return null;
    const isAdmin = ctx.service.isAdmin(ctx.userId);
    const access = ctx.service.staffAccess(ctx.userId);
    // /admin is outside the workspace, so staff betas (for <Beta> in the school review) come with the session.
    // `instanceWatch`: whether /admin offers the owner the Copies tab (src/server/instances.ts), which exists on the real site only.
    return { ...(ctx.service.limitedOwner ? { limitedOwner: true } : {}), user: ctx.service.user(ctx.userId), isAdmin, staff: access, adminReady: !!access && adminSignInAllowed(ctx.authAt), betas: access ? betas(ctx.service).joined(ctx.userId) : [], instanceWatch: isAdmin && isRealSite() };
  }),
  profile: t.router({
    save: accountScoped.input(namesSchema).mutation(({ctx, input}) => ctx.service.profile(ctx.userId, input)),
    // Account → Look: how the Now card shows the next class.
    nowCard: accountScoped.input(z.object({ style: z.enum(NOW_CARD_STYLES) })).mutation(({ ctx, input }) => ctx.service.setNowCard(ctx.userId, input.style)),
  }),
  // Status indicators (src/server/status.ts): the account's own status. Friends receive it
  // with their workspace (community.statuses), never through a procedure of their own.
  status: t.router({
    settings: accountScoped.input(statusSettingsSchema).mutation(({ ctx, input }) => new StatusService(ctx.service).saveSettings(ctx.userId, input)),
    set: accountScoped.input(manualStatusSchema).mutation(({ ctx, input }) => new StatusService(ctx.service).setManual(ctx.userId, input)),
    clear: accountScoped.mutation(({ ctx }) => new StatusService(ctx.service).clearManual(ctx.userId)),
  }),
  // Profile pictures (docs/CHAT.md §13): an uploaded picture, or back to the Google picture or initials.
  avatar: t.router({
    upload: accountScoped.input(avatarUploadSchema).mutation(({ ctx, input }) => ctx.service.setAvatar(ctx.userId, input)),
    clear: accountScoped.input(z.object({ source: z.enum(['google', 'none']) })).mutation(({ ctx, input }) => ctx.service.clearAvatar(ctx.userId, input.source)),
  }),
  // Appeals against a messaging pause or a removal from a school (§14) land in the owner's support inbox.
  support: t.router({
    appeal: accountScoped.input(appealSchema).mutation(({ ctx, input }) => { ctx.service.appeal(ctx.userId, input); }),
  }),
  // Betas (src/server/betas.ts): a code joins a private one, a tap joins a public one, leaving needs neither, and
  // feedback lands in the support inbox.
  beta: t.router({
    available: authenticated.query(({ ctx }) => betas(ctx.service).available(ctx.userId)),
    join: accountScoped.input(betaJoinSchema).mutation(({ ctx, input }) => betas(ctx.service).join(ctx.userId, input)),
    enroll: accountScoped.input(betaEnrollSchema).mutation(({ ctx, input }) => betas(ctx.service).enroll(ctx.userId, input)),
    leave: accountScoped.input(betaLeaveSchema).mutation(({ ctx, input }) => betas(ctx.service).leave(ctx.userId, input.key)),
    leaveAll: accountScoped.mutation(({ ctx }) => betas(ctx.service).leaveAll(ctx.userId)),
    feedback: accountScoped.input(betaFeedbackSchema).mutation(({ ctx, input }) => { betas(ctx.service).feedback(ctx.userId, input); }),
  }),
  directory: t.router({
    list: authenticated.input(z.object({ schoolId: z.uuid() })).query(({ ctx, input }) => new DirectoryService(ctx.service).list(ctx.userId, input.schoolId)),
    save: accountScoped.input(directorySaveSchema).mutation(({ ctx, input }) => new DirectoryService(ctx.service).save(ctx.userId, input)),
    importClasses: accountScoped.input(directoryImportSchema).mutation(({ ctx, input }) => new DirectoryService(ctx.service).importClasses(ctx.userId, input)),
    remove: accountScoped.input(directoryRemoveSchema).mutation(({ ctx, input }) => new DirectoryService(ctx.service).remove(ctx.userId, input)),
    publish: accountScoped.input(directoryPublishSchema).mutation(({ ctx, input }) => new DirectoryService(ctx.service).publish(ctx.userId, input)),
    confirmSame: accountScoped.input(directoryConfirmSchema).mutation(({ ctx, input }) => new DirectoryService(ctx.service).confirmSame(ctx.userId, input)),
  }),
  community: t.router({
    verification: authenticated.query(({ ctx }) => new CommunityService(ctx.service).verification(ctx.userId)),
    requestVerification: accountScoped.input(proofSchema).mutation(({ ctx, input }) => new CommunityService(ctx.service).requestVerification(ctx.userId, input)),
    members: authenticated.input(z.object({ query: z.string().max(80).default('') })).query(({ ctx, input }) => new CommunityService(ctx.service).members(ctx.userId, input.query)),
    friends: authenticated.query(({ ctx }) => new CommunityService(ctx.service).friends(ctx.userId)),
    profile: authenticated.input(memberIdSchema).query(({ ctx, input }) => new CommunityService(ctx.service).profile(ctx.userId, input.userId)),
    request: accountScoped.input(memberIdSchema).mutation(({ ctx, input }) => new CommunityService(ctx.service).request(ctx.userId, input.userId)),
    respond: accountScoped.input(memberIdSchema.extend({ accept: z.boolean() })).mutation(({ ctx, input }) => new CommunityService(ctx.service).respond(ctx.userId, input.userId, input.accept)),
    remove: accountScoped.input(memberIdSchema).mutation(({ ctx, input }) => new CommunityService(ctx.service).remove(ctx.userId, input.userId)),
    block: accountScoped.input(memberIdSchema.extend({ blocked: z.boolean() })).mutation(({ ctx, input }) => new CommunityService(ctx.service).block(ctx.userId, input.userId, input.blocked)),
    report: accountScoped.input(reportSchema).mutation(({ ctx, input }) => new CommunityService(ctx.service).report(ctx.userId, input)),
  }),
  // Every chat procedure is account-scoped, queries included (docs/CHAT.md §2).
  chat: t.router({
    // The list carries the global room's row and the member's school room's row too (§11, §16), so the Messages view polls one endpoint.
    inbox: accountScoped.query(({ ctx }) => ({ ...chat(ctx.service).inbox(ctx.userId), groups: groups(ctx.service).list(ctx.userId), global: room(ctx.service).summary(ctx.userId), school: schoolRoom(ctx.service).summary(ctx.userId) })),
    thread: accountScoped.input(chatThreadSchema).query(({ ctx, input }) => chat(ctx.service).thread(ctx.userId, input.userId, { after: input.after, before: input.before })),
    send: accountScoped.input(chatSendSchema).mutation(async ({ ctx, input }) => chat(ctx.service).send(ctx.userId, input.userId, input.clientId, input.body, input.replyTo, await prepareChatImage(input.image))),
    react: accountScoped.input(chatReactSchema).mutation(({ ctx, input }) => chat(ctx.service).react(ctx.userId, input.userId, input.seq, input.emoji)),
    delete: accountScoped.input(chatDeleteSchema).mutation(({ ctx, input }) => chat(ctx.service).delete(ctx.userId, input.userId, input.messageId)),
    editOwn: accountScoped.input(chatEditSchema).mutation(({ ctx, input }) => chat(ctx.service).editOwn(ctx.userId, input.userId, input.messageId, input.body)),
    search: accountScoped.input(chatSearchSchema).query(({ ctx, input }) => chat(ctx.service).search(ctx.userId, input.userId, input.query)),
    read: accountScoped.input(chatReadSchema).mutation(({ ctx, input }) => chat(ctx.service).read(ctx.userId, input.userId, input.seq)),
    mute: accountScoped.input(chatMuteSchema).mutation(({ ctx, input }) => chat(ctx.service).mute(ctx.userId, input.userId, input.muted)),
    typing: accountScoped.input(chatTypingSchema).mutation(({ ctx, input }) => chat(ctx.service).typing(ctx.userId, input.userId, input.typing)),
    reopen: accountScoped.input(chatUserSchema).mutation(({ ctx, input }) => chat(ctx.service).reopen(ctx.userId, input.userId)),
    report: accountScoped.input(chatReportSchema).mutation(({ ctx, input }) => chat(ctx.service).report(ctx.userId, input.userId, input)),
    setPush: accountScoped.input(z.object({ enabled: z.boolean() })).mutation(({ ctx, input }) => chat(ctx.service).setPush(ctx.userId, input.enabled)),
  }),
  // Friend groups (docs/CHAT.md §12): the admin's friends, up to CHAT.groupMaxMembers, with the one-to-one rules otherwise.
  group: t.router({
    create: accountScoped.input(groupCreateSchema).mutation(({ ctx, input }) => groups(ctx.service).create(ctx.userId, input)),
    rename: accountScoped.input(groupRenameSchema).mutation(({ ctx, input }) => groups(ctx.service).rename(ctx.userId, input.groupId, input.name)),
    addMembers: accountScoped.input(groupMembersSchema).mutation(({ ctx, input }) => groups(ctx.service).addMembers(ctx.userId, input.groupId, input.memberIds)),
    removeMember: accountScoped.input(groupMemberSchema).mutation(({ ctx, input }) => groups(ctx.service).removeMember(ctx.userId, input.groupId, input.userId)),
    leave: accountScoped.input(groupIdSchema).mutation(({ ctx, input }) => groups(ctx.service).leave(ctx.userId, input.groupId)),
    thread: accountScoped.input(groupThreadSchema).query(({ ctx, input }) => groups(ctx.service).thread(ctx.userId, input.groupId, { after: input.after, before: input.before })),
    send: accountScoped.input(groupSendSchema).mutation(async ({ ctx, input }) => groups(ctx.service).send(ctx.userId, input.groupId, input.clientId, input.body, input.replyTo, await prepareChatImage(input.image), input.mentions)),
    react: accountScoped.input(groupReactSchema).mutation(({ ctx, input }) => groups(ctx.service).react(ctx.userId, input.groupId, input.seq, input.emoji)),
    delete: accountScoped.input(groupDeleteSchema).mutation(({ ctx, input }) => groups(ctx.service).delete(ctx.userId, input.groupId, input.messageId)),
    editOwn: accountScoped.input(groupEditSchema).mutation(({ ctx, input }) => groups(ctx.service).editOwn(ctx.userId, input.groupId, input.messageId, input.body)),
    search: accountScoped.input(groupSearchSchema).query(({ ctx, input }) => groups(ctx.service).search(ctx.userId, input.groupId, input.query)),
    read: accountScoped.input(groupReadSchema).mutation(({ ctx, input }) => groups(ctx.service).read(ctx.userId, input.groupId, input.seq)),
    mute: accountScoped.input(groupMuteSchema).mutation(({ ctx, input }) => groups(ctx.service).mute(ctx.userId, input.groupId, input.muted)),
    typing: accountScoped.input(groupTypingSchema).mutation(({ ctx, input }) => groups(ctx.service).typing(ctx.userId, input.groupId, input.typing)),
    report: accountScoped.input(groupReportSchema).mutation(({ ctx, input }) => groups(ctx.service).report(ctx.userId, input.groupId, input)),
  }),
  // The global chat room (docs/CHAT.md §11). Public to every member with names, so the owner moderates it directly.
  global: t.router({
    thread: accountScoped.input(globalThreadSchema).query(({ ctx, input }) => room(ctx.service).thread(ctx.userId, { after: input.after, before: input.before })),
    send: accountScoped.input(globalSendSchema).mutation(async ({ ctx, input }) => room(ctx.service).send(ctx.userId, input.clientId, input.body, input.replyTo, await prepareChatImage(input.image), input.mentions)),
    react: accountScoped.input(globalReactSchema).mutation(({ ctx, input }) => room(ctx.service).react(ctx.userId, input.seq, input.emoji)),
    delete: accountScoped.input(globalDeleteSchema).mutation(({ ctx, input }) => room(ctx.service).delete(ctx.userId, input.messageId, input.reason)),
    edit: moderatorScoped.input(globalEditSchema).mutation(({ ctx, input }) => room(ctx.service).edit(ctx.userId, input.messageId, input.body, input.reason)),
    editOwn: accountScoped.input(globalEditOwnSchema).mutation(({ ctx, input }) => room(ctx.service).editOwn(ctx.userId, input.messageId, input.body)),
    search: accountScoped.input(globalSearchSchema).query(({ ctx, input }) => room(ctx.service).search(ctx.userId, input.query)),
    read: accountScoped.input(globalReadSchema).mutation(({ ctx, input }) => room(ctx.service).read(ctx.userId, input.seq)),
    mute: accountScoped.input(globalMuteSchema).mutation(({ ctx, input }) => room(ctx.service).mute(ctx.userId, input.muted)),
  }),
  // The member's school chat room (docs/CHAT.md §16): the global room's rules, for one school's members.
  schoolChat: t.router({
    thread: accountScoped.input(schoolThreadSchema).query(({ ctx, input }) => schoolRoom(ctx.service).thread(ctx.userId, input.schoolId, { after: input.after, before: input.before })),
    send: accountScoped.input(schoolSendSchema).mutation(async ({ ctx, input }) => schoolRoom(ctx.service).send(ctx.userId, input.schoolId, input.clientId, input.body, input.replyTo, await prepareChatImage(input.image), input.mentions)),
    react: accountScoped.input(schoolReactSchema).mutation(({ ctx, input }) => schoolRoom(ctx.service).react(ctx.userId, input.schoolId, input.seq, input.emoji)),
    delete: accountScoped.input(schoolDeleteSchema).mutation(({ ctx, input }) => schoolRoom(ctx.service).delete(ctx.userId, input.schoolId, input.messageId, input.reason)),
    edit: accountScoped.input(schoolEditSchema).mutation(({ ctx, input }) => schoolRoom(ctx.service).edit(ctx.userId, input.schoolId, input.messageId, input.body, input.reason)),
    editOwn: accountScoped.input(schoolEditOwnSchema).mutation(({ ctx, input }) => schoolRoom(ctx.service).editOwn(ctx.userId, input.schoolId, input.messageId, input.body)),
    search: accountScoped.input(schoolSearchSchema).query(({ ctx, input }) => schoolRoom(ctx.service).search(ctx.userId, input.schoolId, input.query)),
    read: accountScoped.input(schoolReadSchema).mutation(({ ctx, input }) => schoolRoom(ctx.service).read(ctx.userId, input.schoolId, input.seq)),
    mute: accountScoped.input(schoolMuteSchema).mutation(({ ctx, input }) => schoolRoom(ctx.service).mute(ctx.userId, input.schoolId, input.muted)),
  }),
  proposals: t.router({
    list: authenticated.query(({ ctx }) => new ProposalService(ctx.service).list(ctx.userId)),
    create: accountScoped.input(proposalCreateSchema).mutation(({ ctx, input }) => new ProposalService(ctx.service).create(ctx.userId, input)),
    vote: accountScoped.input(voteSchema).mutation(({ ctx, input }) => new ProposalService(ctx.service).vote(ctx.userId, input)),
    withdraw: accountScoped.input(z.object({ proposalId: z.uuid() })).mutation(({ ctx, input }) => new ProposalService(ctx.service).withdraw(ctx.userId, input.proposalId)),
  }),
  // AI task helpers behind the ai-tasks beta (src/server/ai.ts): suggestions only, plus the member's own key.
  ai: t.router({
    status: authenticated.query(({ ctx }) => new AiService(ctx.service).status(ctx.userId)),
    sort: accountScoped.input(aiSortSchema).mutation(({ ctx, input }) => new AiService(ctx.service).sort(ctx.userId, input)),
    breakdown: accountScoped.input(aiBreakdownSchema).mutation(({ ctx, input }) => new AiService(ctx.service).breakdown(ctx.userId, input)),
    assessments: accountScoped.input(aiAssessmentsSchema).mutation(({ ctx, input }) => new AiService(ctx.service).assessments(ctx.userId, input)),
    duplicates: accountScoped.input(aiDuplicatesSchema).mutation(({ ctx, input }) => new AiService(ctx.service).duplicates(ctx.userId, input)),
    setKey: accountScoped.input(aiKeySchema).mutation(({ ctx, input }) => new AiService(ctx.service).setKey(ctx.userId, input)),
    removeKey: accountScoped.mutation(({ ctx }) => new AiService(ctx.service).removeKey(ctx.userId)),
    openRouterStart: accountScoped.mutation(({ ctx }) => new AiService(ctx.service).openRouterStart(ctx.userId)),
    openRouterFinish: accountScoped.input(openRouterFinishSchema).mutation(({ ctx, input }) => new AiService(ctx.service).openRouterFinish(ctx.userId, input)),
  }),
  // Quasar AI Plus in the ai-tasks beta (src/server/plan.ts): Plan my week, its blocks, and time estimates per task.
  plan: t.router({
    get: authenticated.query(({ ctx }) => new PlanService(ctx.service).get(ctx.userId)),
    make: accountScoped.mutation(({ ctx }) => new PlanService(ctx.service).make(ctx.userId)),
    mark: accountScoped.input(planMarkSchema).mutation(({ ctx, input }) => new PlanService(ctx.service).mark(ctx.userId, input)),
    estimate: accountScoped.input(planEstimateSchema).mutation(({ ctx, input }) => new PlanService(ctx.service).estimate(ctx.userId, input)),
  }),
  // Merging duplicate tasks (src/server/merges.ts), with the history Undo works from.
  merges: t.router({
    history: authenticated.query(({ ctx }) => new MergeService(ctx.service).history(ctx.userId)),
    merge: accountScoped.input(mergeSchema).mutation(({ ctx, input }) => new MergeService(ctx.service).merge(ctx.userId, input)),
    undo: accountScoped.input(mergeIdSchema).mutation(({ ctx, input }) => new MergeService(ctx.service).undo(ctx.userId, input)),
    notDuplicates: accountScoped.input(notDuplicatesSchema).mutation(({ ctx, input }) => new MergeService(ctx.service).notDuplicates(ctx.userId, input)),
  }),
  // The weekly parent summary (src/server/parent-summary.ts): only the signed-in student manages their own link.
  parentSummary: t.router({
    status: authenticated.query(({ ctx }) => new ParentSummaryService(ctx.service).status(ctx.userId)),
    enable: accountScoped.mutation(({ ctx }) => new ParentSummaryService(ctx.service).enable(ctx.userId)),
    regenerate: accountScoped.mutation(({ ctx }) => new ParentSummaryService(ctx.service).regenerate(ctx.userId)),
    setSections: accountScoped.input(setSummarySectionsSchema).mutation(({ ctx, input }) => new ParentSummaryService(ctx.service).setSections(ctx.userId, input)),
    disable: accountScoped.mutation(({ ctx }) => new ParentSummaryService(ctx.service).disable(ctx.userId)),
  }),
  // Quasar AI Plus (src/server/billing.ts): Stripe Checkout and the billing portal; state arrives by webhook.
  billing: t.router({
    status: authenticated.query(({ ctx }) => new BillingService(ctx.service).status(ctx.userId)),
    checkout: accountScoped.input(checkoutSchema).mutation(({ ctx, input }) => new BillingService(ctx.service).checkout(ctx.userId, input)),
    portal: accountScoped.mutation(({ ctx }) => new BillingService(ctx.service).portal(ctx.userId)),
  }),
  // Plus features in the ai-tasks beta: Photo to tasks (src/server/photo-tasks.ts) only reads, and the student saves
  // through the task queue; study sets (src/server/study.ts) are kept per task.
  photoTasks: t.router({ read: accountScoped.input(photoTasksSchema).mutation(({ ctx, input }) => new PhotoTaskService(ctx.service).read(ctx.userId, input)) }),
  study: t.router({
    get: accountScoped.input(studyTaskSchema).query(({ ctx, input }) => new StudyService(ctx.service).get(ctx.userId, input.taskId)),
    create: accountScoped.input(studyCreateSchema).mutation(({ ctx, input }) => new StudyService(ctx.service).create(ctx.userId, input)),
    progress: accountScoped.input(studyProgressSchema).mutation(({ ctx, input }) => new StudyService(ctx.service).progress(ctx.userId, input)),
    remove: accountScoped.input(studyTaskSchema).mutation(({ ctx, input }) => { new StudyService(ctx.service).remove(ctx.userId, input.taskId); }),
  }),
  // "Connect Schoology" (src/server/schoology.ts): OAuth, then a live grade summary.
  schoology: t.router({
    // Grade what-if is a Plus feature: locked only when billing is set up and the member isn't Plus.
    status: authenticated.query(({ ctx }) => new SchoologyService(ctx.service, { plus: (id) => ({ billing: stripeConfig() !== null, member: new BillingService(ctx.service).isPlus(id) }) }).status(ctx.userId)),
    start: accountScoped.mutation(({ ctx }) => new SchoologyService(ctx.service).start(ctx.userId)),
    finish: accountScoped.input(schoologyFinishSchema).mutation(({ ctx, input }) => new SchoologyService(ctx.service).finish(ctx.userId, input)),
    grades: accountScoped.mutation(({ ctx }) => new SchoologyService(ctx.service).grades(ctx.userId)),
    disconnect: accountScoped.mutation(({ ctx }) => new SchoologyService(ctx.service).disconnect(ctx.userId)),
    sync: accountScoped.input(schoologySyncSchema).mutation(({ ctx, input }) => new SchoologyService(ctx.service).sync(ctx.userId, input)),
    gradeDetail: accountScoped.input(gradeDetailSchema).mutation(({ ctx, input }) => new SchoologyService(ctx.service).gradeDetail(ctx.userId, input)),
    // Classes → Grades: every class's gradebook in one read, and the member's own goal per class.
    gradebook: accountScoped.input(gradebookSchema).mutation(({ ctx, input }) => new SchoologyService(ctx.service).gradebook(ctx.userId, input)),
    setGoal: accountScoped.input(gradeGoalInputSchema).mutation(({ ctx, input }) => new SchoologyService(ctx.service).setGoal(ctx.userId, input)),
    setSettings: accountScoped.input(schoologySettingsSchema).mutation(({ ctx, input }) => new SchoologyService(ctx.service).setSettings(ctx.userId, input)),
    sections: authenticated.query(({ ctx }) => new SchoologyService(ctx.service).sections(ctx.userId)),
    setSectionClass: accountScoped.input(sectionClassSchema).mutation(({ ctx, input }) => new SchoologyService(ctx.service).setSectionClass(ctx.userId, input)),
  }),
  /** School logos: members propose and vote, and a vote that passes publishes (src/server/school-logos.ts). */
  schoolLogo: t.router({
    list: authenticated.query(({ ctx }) => new SchoolLogoService(ctx.service).list(ctx.userId)),
    propose: accountScoped.input(logoProposeSchema).mutation(({ ctx, input }) => new SchoolLogoService(ctx.service).propose(ctx.userId, input)),
    vote: accountScoped.input(logoVoteSchema).mutation(({ ctx, input }) => new SchoolLogoService(ctx.service).vote(ctx.userId, input)),
    withdraw: accountScoped.input(z.object({ proposalId: z.uuid() })).mutation(({ ctx, input }) => new SchoolLogoService(ctx.service).withdraw(ctx.userId, input.proposalId)),
  }),
  scan: t.router({
    status: authenticated.query(({ ctx }) => ({ enabled: new ScanService(ctx.service).enabled() })),
    schedule: accountScoped.input(scanInputSchema).mutation(({ ctx, input }) => withScanProgress(ctx.userId, input.progressId, report => new ScanService(ctx.service).scan(ctx.userId, input, report))),
    /** Polled by the browser while its scan runs; null before the scan starts reading and after it ends. */
    progress: authenticated.input(z.object({ progressId: z.uuid() })).query(({ ctx, input }) => scanProgress(ctx.userId, input.progressId)),
  }),
  calendar: t.router({
    list: authenticated.query(({ ctx }) => listSubscriptions(ctx.service.db, ctx.userId)),
    subscribe: accountScoped.input(subscribeSchema).mutation(({ ctx, input }) => new CalendarService(ctx.service.db).subscribe(ctx.userId, input)),
    refresh: accountScoped.input(z.object({ id: z.uuid() })).mutation(({ ctx, input }) => new CalendarService(ctx.service.db).refreshNow(ctx.userId, input.id)),
    setEnabled: accountScoped.input(z.object({ id: z.uuid(), enabled: z.boolean() })).mutation(({ ctx, input }) => new CalendarService(ctx.service.db).setEnabled(ctx.userId, input.id, input.enabled)),
    remove: accountScoped.input(z.object({ id: z.uuid() })).mutation(({ ctx, input }) => new CalendarService(ctx.service.db).remove(ctx.userId, input.id)),
    resolve: accountScoped.input(z.object({ entityId: z.string().min(1).max(100), expectedVersion: z.number().int().positive(), choice: z.enum(['local', 'source']), revision: z.string().max(100).optional() })).mutation(({ ctx, input }) => new CalendarService(ctx.service.db).resolve(ctx.userId, input.entityId, input.expectedVersion, input.choice, input.revision)),
  }),
  // The class-schedule feed (Veracross) that fills the student's class blocks; its status comes with the workspace.
  scheduleFeed: t.router({
    preview: accountScoped.input(previewScheduleFeedSchema).mutation(({ ctx, input }) => new ScheduleFeedService(ctx.service.db).preview(ctx.userId, input)),
    connect: accountScoped.input(connectScheduleFeedSchema).mutation(({ ctx, input }) => new ScheduleFeedService(ctx.service.db).connect(ctx.userId, input)),
    sync: accountScoped.mutation(({ ctx }) => new ScheduleFeedService(ctx.service.db).syncNow(ctx.userId)),
    disconnect: accountScoped.mutation(({ ctx }) => { new ScheduleFeedService(ctx.service.db).disconnect(ctx.userId); }),
  }),
  school: t.router({
    // Summaries only, without schedules (school.get serves the chosen one). The flag marks a client that expects
    // that: an older bundle reads `schedule` from each result, so it is asked to reload instead.
    list: authenticated.use(requiresField('summaries')).input(z.object({query: z.string().max(200), summaries: z.literal(true)})).query(({ctx, input}) => ctx.service.schoolSummaries(input.query)),
    get: authenticated.input(z.object({id: z.string().uuid()})).query(({ctx, input}) => ctx.service.school(input.id)),
    create: accountScoped.input(createSchoolSchema).mutation(({ctx, input}) => ctx.service.createSchool(ctx.userId, input)),
    join: accountScoped.input(joinSchema).mutation(({ctx, input}) => ctx.service.join(ctx.userId, input)),
    update: accountScoped.input(schoolUpdateSchema).mutation(({ctx, input}) => ctx.service.updateSchool(ctx.userId, input)),
    acknowledge: accountScoped.input(z.object({version: z.number().int().positive()})).mutation(({ctx, input}) => ctx.service.acknowledge(ctx.userId, input.version)),
    requestCorrection: accountScoped.input(z.object({message: z.string().trim().min(10).max(5000)})).mutation(({ctx, input}) => ctx.service.requestCorrection(ctx.userId, input.message)),
    feedback: accountScoped.input(z.object({message: z.string().trim().min(10).max(5000)})).mutation(({ctx, input}) => ctx.service.feedback(ctx.userId, input.message)),
    // The lunch menu (src/server/menu.ts): the week containing a date for the student's school, the menus a
    // Nutrislice site publishes (for the picker), and pointing the school at one of them.
    menu: authenticated.input(menuWeekSchema).query(({ctx, input}) => new MenuService(ctx.service).week(ctx.userId, input)),
    menuSources: accountScoped.input(menuLookupSchema.extend({schoolId: z.uuid()})).query(({ctx, input}) => new MenuService(ctx.service).lookup(ctx.userId, input.schoolId, {url: input.url})),
    setMenu: accountScoped.input(menuSetSchema).mutation(({ctx, input}) => new MenuService(ctx.service).set(ctx.userId, input))
  }),
  // Clients built before TASK_CLIENT_VERSION send no input here and no clientVersion with a sync; they get tasks shaped for them.
  workspace: authenticated.input(clientVersionSchema.optional()).query(({ctx, input}) => ctx.service.workspace(ctx.userId, clientOptions(input))),
  sync: authenticated.input(mutationSchema.extend({accountId: z.string().uuid()}).extend(clientVersionSchema.shape)).mutation(({ctx, input}) => {
    if (input.accountId !== ctx.userId) throw new TRPCError({code: 'UNAUTHORIZED', message: 'The signed-in account changed. Sign in to the original account to sync these changes.'});
    return ctx.service.sync(ctx.userId, input, clientOptions(input));
  }),
  notifications: t.router({
    config: authenticated.query(({ctx}) => new NotificationService(ctx.service.db).config()),
    status: authenticated.input(z.object({accountId: z.string().uuid(), endpoint: pushEndpointSchema})).mutation(({ctx,input}) => {
      if (input.accountId !== ctx.userId) throw new TRPCError({code: 'UNAUTHORIZED', message: 'The signed-in account changed. Reopen Quasar to manage reminders.'});
      return new NotificationService(ctx.service.db).status(ctx.userId, input.endpoint);
    }),
    subscribe: authenticated.input(pushSubscriptionSchema.extend({accountId: z.string().uuid()})).mutation(({ctx,input}) => {
      if (input.accountId !== ctx.userId) throw new TRPCError({code: 'UNAUTHORIZED', message: 'The signed-in account changed. Reopen Quasar to manage reminders.'});
      return new NotificationService(ctx.service.db).subscribe(ctx.userId, {endpoint: input.endpoint, keys: input.keys});
    }),
    unsubscribe: authenticated.input(z.object({accountId: z.string().uuid(), endpoint: pushEndpointSchema})).mutation(({ctx,input}) => {
      if (input.accountId !== ctx.userId) throw new TRPCError({code: 'UNAUTHORIZED', message: 'The signed-in account changed. Reopen Quasar to manage reminders.'});
      return new NotificationService(ctx.service.db).unsubscribe(ctx.userId, {endpoint: input.endpoint});
    }),
  }),
  admin: t.router({
    schoologySchool: admin.input(z.object({ schoolId: z.uuid() })).query(({ ctx, input }) => schoologySchoolSummary(ctx.service, input.schoolId)),
    saveSchoologySchool: adminScoped.input(schoologySchoolSchema).mutation(({ ctx, input }) => saveSchoologySchool(ctx.service, ctx.userId, input)),
    modOverrides: admin.input(z.object({ userId: z.uuid() })).query(({ ctx, input }) => {
      assertModTarget(ctx.service, input.userId);
      return readModOverrides(ctx.service, input.userId);
    }),
    setModOverride: adminScoped.input(modOverrideSchema).mutation(({ ctx, input }) => setModOverride(ctx.service, ctx.userId, input)),
    // School Managers only see their assigned school in the console.
    schools: staff('staff').query(({ctx}) => {
      const scope = ctx.service.requiredStaffScope(ctx.userId);
      return scope ? [ctx.service.school(scope)] : ctx.service.schools('', -1);
    }),
    update: staff('schools.edit').input(adminUpdateSchema).mutation(({ctx, input}) => ctx.service.updateSchool(ctx.userId, input, true)),
    // Each staff role gets the requests it handles (Service.requests).
    requests: staff('staff').query(({ctx}) => ctx.service.requests(ctx.userId)),
    resolveRequest: staffScoped('staff').input(z.object({id:z.string().uuid()})).mutation(({ctx,input}) => ctx.service.resolveRequest(ctx.userId,input.id)),
    // Class merges students asked for (src/server/directory.ts) change a school's directory.
    resolveMerge: staffScoped('schools.edit').input(directoryMergeSchema).mutation(({ ctx, input }) => new DirectoryService(ctx.service).resolveMerge(ctx.userId, input)),
    verificationRequests: staff('verification').query(({ ctx }) => new CommunityService(ctx.service).verificationRequests(ctx.userId)),
    decideVerification: staff('verification').input(z.object({ id: z.uuid(), approve: z.boolean() })).mutation(({ ctx, input }) => new CommunityService(ctx.service).decideVerification(ctx.userId, input.id, input.approve)),
    reports: staff('reports').query(({ ctx }) => new CommunityService(ctx.service).reports(ctx.userId)),
    resolveReport: staff('reports').input(z.object({ id: z.uuid(), outcome: z.enum(['dismissed', 'removed']) })).mutation(({ ctx, input }) => new CommunityService(ctx.service).resolveReport(ctx.userId, input.id, input.outcome)),
    removeMember: staff('members.remove').input(z.object({ userId: z.uuid(), schoolId: z.uuid(), reason: z.string().trim().min(3).max(2000) })).mutation(({ ctx, input }) => new CommunityService(ctx.service).removeFromSchool(ctx.userId, input.userId, input.schoolId, input.reason)),
    proposals: staff('proposals').query(({ ctx }) => new ProposalService(ctx.service).awaitingSupport(ctx.userId)),
    decideProposal: staff('proposals').input(z.object({ id: z.uuid(), publish: z.boolean() })).mutation(({ ctx, input }) => new ProposalService(ctx.service).decide(ctx.userId, input.id, input.publish)),
    logoVotes: staff('proposals').query(({ ctx }) => new SchoolLogoService(ctx.service).openVotes(ctx.userId)),
    schoolLogos: staff('schools.edit').input(z.object({ schoolId: z.uuid() })).query(({ ctx, input }) => new SchoolLogoService(ctx.service).forSchool(ctx.userId, input.schoolId)),
    forceLogo: staff('proposals').input(z.object({ id: z.uuid(), win: z.boolean() })).mutation(({ ctx, input }) => new SchoolLogoService(ctx.service).force(ctx.userId, input.id, input.win)),
    setSchoolLogo: staff('schools.edit').input(logoSetSchema).mutation(({ ctx, input }) => new SchoolLogoService(ctx.service).set(ctx.userId, input)),
    removeSchoolLogo: staff('schools.edit').input(z.object({ schoolId: z.uuid() })).mutation(({ ctx, input }) => new SchoolLogoService(ctx.service).remove(ctx.userId, input.schoolId)),
    revertSchoolLogo: staff('schools.edit').input(z.object({ schoolId: z.uuid() })).mutation(({ ctx, input }) => new SchoolLogoService(ctx.service).revert(ctx.userId, input.schoolId)),
    // No admin procedure reads chat_messages.body. Chat text reaches staff only through showEvidence, which is audited.
    showEvidence: staffScoped('reports').input(z.object({ reportId: z.uuid() })).mutation(({ ctx, input }) => chat(ctx.service).showEvidence(ctx.userId, input.reportId)),
    redactMessage: staffScoped('reports').input(z.object({ reportId: z.uuid(), seq: z.number().int().positive() })).mutation(({ ctx, input }) => { chat(ctx.service).redactMessage(ctx.userId, input.reportId, input.seq); }),
    pauseChat: staffScoped('chat.pause').input(pauseChatSchema).mutation(({ ctx, input }) => { chat(ctx.service).pauseChat(ctx.userId, input); }),
    liftChatPause: staffScoped('chat.pause').input(chatUserSchema).mutation(({ ctx, input }) => { chat(ctx.service).liftChatPause(ctx.userId, input.userId); }),
    chatPauses: staff('chat.pause').query(({ ctx }) => chat(ctx.service).chatPauses(ctx.userId)),
    // Removals the student can appeal (§14): the list, and lifting one so they can rejoin.
    bans: staff('members.remove').query(({ ctx }) => ctx.service.bans(ctx.userId)),
    liftBan: staffScoped('members.remove').input(z.object({ userId: z.uuid(), schoolId: z.uuid() })).mutation(({ ctx, input }) => { ctx.service.liftBan(ctx.userId, input.userId, input.schoolId); }),
    roles: t.router({
      list: staff('staff').query(({ ctx }) => listStaff(ctx.service, ctx.userId)),
      search: staff('staff').input(z.object({ query: z.string().trim().max(200) })).query(({ ctx, input }) => searchStaffCandidates(ctx.service, ctx.userId, input.query)),
      candidate: staff('staff').input(z.object({ userId: z.uuid() })).query(({ ctx, input }) => staffCandidate(ctx.service, ctx.userId, input.userId)),
      grant: staffScoped('staff').input(assignmentInput.extend({ expectedGrant: roleExpectation.nullable(), role: z.enum(STAFF_ROLES), scope: z.enum(['school','global']).optional() }))
        .mutation(({ ctx, input }) => grantStaffRole(ctx.service, input.userId, input.role, { ...input, actorId: ctx.userId })),
      revoke: staffScoped('staff').input(assignmentInput)
        .mutation(({ ctx, input }) => revokeStaffRole(ctx.service, input.userId, { ...input, actorId: ctx.userId })),
      setBlocked: adminScoped.input(z.object({ userId: z.uuid(), role: z.enum(STAFF_ROLES), blocked: z.boolean() }))
        .mutation(({ ctx, input }) => setStaffRoleBlocked(ctx.service, ctx.userId, input.userId, input.role, input.blocked)),
    }),
    // Betas are created and changed with `npm run beta` (the beta list is not in git); the console reads them.
    betas: t.router({
      list: admin.query(({ ctx }) => betas(ctx.service).list(ctx.userId)),
      removeMember: adminScoped.input(betaMemberSchema).mutation(({ ctx, input }) => { betas(ctx.service).removeMember(ctx.userId, input); }),
    }),
    // Site analytics (src/server/analytics.ts), owner only. Read-only, so like betas.list it takes no accountId:
    // the dashboard calls api.admin.analytics.report.query({ days }).
    analytics: t.router({
      report: admin.input(analyticsReportInputSchema).query(({ ctx, input }) => buildReport(ctx.service.db, input.days)),
    }),
    // Instance watch (src/server/instances.ts): the Quasar servers that announced themselves on startup.
    instances: admin.query(({ ctx }) => listCopies(ctx.service.db)),
    // When this support session ends (staff sign in again then), and for the owner whether it is pinned by Google ID.
    security: staff('staff').query(({ ctx }) => ({ ...support(ctx.service).security(ctx.userId), until: process.env.NODE_ENV === 'development' ? null : (ctx.authAt ?? 0) + ADMIN_SIGN_IN_MAX_AGE_MS })),
    // Setup guides (src/server/setup-guides.ts): schoolId null is the guide every school on the platform shares.
    guides: staff('schools.edit').input(z.object({ schoolId: z.uuid().nullable() })).query(({ ctx, input }) => guides(ctx.service).adminView(ctx.userId, input.schoolId)),
    saveGuide: staffScoped('schools.edit').input(saveGuideSchema).mutation(({ ctx, input }) => { guides(ctx.service).save(ctx.userId, input); }),
    setGuidePlatforms: staffScoped('schools.edit').input(guidePlatformsUpdateSchema).mutation(({ ctx, input }) => guides(ctx.service).setPlatforms(ctx.userId, input)),
    uploadGuideImage: staffScoped('schools.edit').input(guideImageUploadSchema).mutation(({ ctx, input }) => guides(ctx.service).uploadImage(ctx.userId, input)),
    renameSchool: staffScoped('schools.edit').input(schoolDetailsSchema).mutation(({ ctx, input }) => { support(ctx.service).renameSchool(ctx.userId, input); }),
    schoolActivity: staff('staff').query(({ ctx }) => support(ctx.service).schoolActivity(ctx.userId)),
    // Whole-log view, owner only; each member's own rows come with admin.users.view.
    auditLog: admin.input(auditQuerySchema).query(({ ctx, input }) => support(ctx.service).auditLog(ctx.userId, input)),
    // The user console (src/server/support.ts). A member's record is a mutation because opening it is audited. It carries
    // one-to-one chat metadata only: no procedure here reads chat_messages.body. Editing a member's profile, classes,
    // tasks, feeds and friendships, and moving them between schools, stay owner-only.
    users: t.router({
      search: staff('members.search').input(userSearchSchema).query(({ ctx, input }) => support(ctx.service).search(ctx.userId, input)),
      view: staffScoped('members.view').input(supportViewSchema).mutation(({ ctx, input }) => support(ctx.service).view(ctx.userId, input)),
      updateAccount: adminScoped.input(accountEditSchema).mutation(({ ctx, input }) => { support(ctx.service).updateAccount(ctx.userId, input); }),
      suspend: staffScoped('members.suspend').input(suspendSchema).mutation(({ ctx, input }) => { support(ctx.service).setSuspended(ctx.userId, input); }),
      signOut: staffScoped('members.sessions').input(reasonedUserSchema).mutation(({ ctx, input }) => { support(ctx.service).signOutEverywhere(ctx.userId, input); }),
      removeBrowsers: staffScoped('members.sessions').input(reasonedUserSchema).mutation(({ ctx, input }) => support(ctx.service).removeBrowsers(ctx.userId, input)),
      moveSchool: adminScoped.input(schoolMoveSchema).mutation(({ ctx, input }) => { support(ctx.service).moveSchool(ctx.userId, input); }),
      setVerified: staffScoped('verification').input(verificationSetSchema).mutation(({ ctx, input }) => { support(ctx.service).setVerified(ctx.userId, input); }),
      unban: staffScoped('members.remove').input(unbanSchema).mutation(({ ctx, input }) => { support(ctx.service).unban(ctx.userId, input); }),
      savePersonal: adminScoped.input(personalEditSchema).mutation(({ ctx, input }) => support(ctx.service).savePersonal(ctx.userId, input)),
      saveTask: adminScoped.input(taskEditSchema).mutation(({ ctx, input }) => support(ctx.service).saveTask(ctx.userId, input)),
      deleteTask: adminScoped.input(taskDeleteSchema).mutation(({ ctx, input }) => { support(ctx.service).deleteTask(ctx.userId, input); }),
      feed: adminScoped.input(feedActionSchema).mutation(({ ctx, input }) => { support(ctx.service).feedAction(ctx.userId, input); }),
      removeFriendship: adminScoped.input(friendshipRemoveSchema).mutation(({ ctx, input }) => { support(ctx.service).removeFriendship(ctx.userId, input); }),
      // The member's Global chat posts are public, so staff edit and remove them with the room's own tools.
      deleteGlobal: staffScoped('global.moderate').input(globalDeleteSchema).mutation(({ ctx, input }) => room(ctx.service).delete(ctx.userId, input.messageId, input.reason)),
      editGlobal: staffScoped('global.moderate').input(globalEditSchema).mutation(({ ctx, input }) => room(ctx.service).edit(ctx.userId, input.messageId, input.body, input.reason)),
    }),
  })
});
export type AppRouter = typeof appRouter;
