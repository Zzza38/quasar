'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import { withBase } from '@/lib/base-path';
import { GoogleLogo } from './google-logo';
import { SchoolDirectory } from './school-directory';
import { api, errorMessage, isAccessDenied, type RouterOutput, type School } from '@/client/api';
import { scheduleSchema, type Schedule } from '@/domain/schedule';
import { REPORT_CATEGORIES } from '@/domain/chat';
import { browserTimeZone, formatDate, formatTime, instantParts, pluralize } from '@/lib/format';
import { Icon } from './icon';
import { describeIssues, ScheduleEditor, ScheduleSummary } from './schedule-editor';
import { SupportLogoControls } from './school-logo';
import { SchoolExceptions } from './school-exceptions';
import { applySchoolDefaultEdits, schoolExceptionGroups } from '@/domain/school-exceptions';
import { Brand, CenteredNotice } from './shell';
import { Button, Callout, Chip, Field, Hint, Input, Modal, PageHeader, Panel, Section, Select, Spacer, StatTile, Textarea, Toggle } from './primitives';
import { Button as ShadButton } from './ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { AuditLogSection, MemberRecord, OpenMemberModal, PeopleSection, type MemberTarget } from './admin-users';
import { ADMIN_REAUTH_MESSAGE } from '@/lib/admin-session';
import { BetaAdmin, BetaDiagnosticsDetails } from './admin-betas';
import { GuideAdmin, SchoolGuideSheet } from './admin-guides';
import { AdminSchoology } from './admin-schoology';
import { guideName } from '@/domain/setup-guides';
import { Beta, BetaProvider, useBeta, type JoinedBeta } from './betas';
import { AnalyticsAdmin } from './admin-analytics';
import { ANALYTICS_BETA } from '@/domain/analytics';
import { InstanceAdmin } from './admin-instances';
import { INSTANCE_WATCH_BETA } from '@/domain/betas';
import { AdminRoleGrants } from './admin-role-grants';
import { AdminRoles, SchoolActivity } from './admin-roles';
import { STAFF_LABELS, hasPermission, type StaffAccess, type StaffPermission } from '@/domain/staff';

type Request = RouterOutput['admin']['requests'][number];
type VerificationRequest = RouterOutput['admin']['verificationRequests'][number];
type Report = RouterOutput['admin']['reports'][number];
type PendingProposal = RouterOutput['admin']['proposals'][number];
type PendingLogo = RouterOutput['admin']['logoVotes'][number];
type ChatPauseRow = RouterOutput['admin']['chatPauses'][number];
type BanRow = RouterOutput['admin']['bans'][number];
/**
 * What a support request is: a correction request or feedback, an appeal against a pause or a removal (docs/CHAT.md
 * §14), feedback about a beta (src/server/betas.ts), or spellings students linked in the class directory
 * (src/server/directory.ts).
 */
function requestKind(kind: Request['kind']): { label: string; appeal?: 'pause' | 'ban' } | null {
  if (kind === 'appeal:pause') return { label: 'Appeal: messaging pause', appeal: 'pause' };
  if (kind === 'appeal:ban') return { label: 'Appeal: removal from school', appeal: 'ban' };
  if (kind.startsWith('beta:')) return { label: `Beta feedback: ${kind.slice('beta:'.length)}` };
  if (kind === 'directory:merge') return { label: 'Class merge' };
  return null;
}
type EvidenceItem = RouterOutput['admin']['showEvidence']['items'][number];
type Security = RouterOutput['admin']['security'];
type PauseTarget = { userId: string; name: string };
const TAB_CLASS = 'rounded-lg px-3.5 font-semibold data-active:bg-card data-active:shadow-[0_1px_2px_rgb(0_0_0/0.08)] dark:data-active:bg-secondary';

/** True when the server refused a support tool because the Google sign-in is too old (src/lib/admin-session.ts). */
function needsSignIn(error: unknown): boolean {
  return error instanceof Error && error.message === ADMIN_REAUTH_MESSAGE;
}
/**
 * A fresh Google sign-in that returns to the console. Google shows its account chooser but reuses its own session
 * (it ignores `max_age`, sent in case that changes), so this proves a live Google session in this browser, which a
 * copied Quasar cookie alone does not give, rather than a fresh password check.
 */
function signInAgain(): void {
  void signIn('google', { callbackUrl: withBase('/admin') }, { prompt: 'select_account', max_age: '0' });
}

/** Admin has no AppState, so instants are shown in the browser's time zone. */
function formatInstant(iso: string): string {
  const { date, time } = instantParts(iso, browserTimeZone());
  return `${formatDate(date, { weekday: 'short' })}, ${formatTime(time)}`;
}

/**
 * What the server knows about the request's session (src/app/admin/page.tsx), so the page paints its verdict at once.
 * `staff` is the account's role and permissions (src/domain/staff.ts); `isAdmin` is the owner alone.
 */
export type AdminBoot = { accountId: string | null; isAdmin: boolean; staff: StaffAccess | null; adminReady: boolean; betas: JoinedBeta[]; instanceWatch?: boolean };

/** What each staff role does here, under the page title. */
const ROLE_DESCRIPTIONS: Record<StaffAccess['role'], string> = {
  owner: 'Handle requests and reports, manage any member’s account, classes and tasks, and review shared schedules.',
  administrator: 'Handle requests, verification, reports, pauses, removals and suspensions, open member records, and review shared schedules.',
  'school-manager': 'Manage your school’s schedules, setup guides, membership and school chat.',
  'chat-moderation': 'Review reported chats, moderate Global chat and your school chat, and handle messaging pauses and appeals.',
  moderator: 'Handle reports and their appeals, pause messaging, remove members from a school, and moderate Global chat.',
  support: 'Answer correction requests and feedback, verify students, open member records, and sign members out when an account is at risk.',
  'schedule-editor': 'Answer correction requests, publish passed proposals, and fix shared school schedules, class directories and lunch menus.',
};

export function Admin({ initial }: { initial?: AdminBoot }) {
  const [schools, setSchools] = useState<School[]>([]);
  const [requests, setRequests] = useState<Request[]>([]);
  const [verifications, setVerifications] = useState<VerificationRequest[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [proposals, setProposals] = useState<PendingProposal[]>([]);
  const [logos, setLogos] = useState<PendingLogo[]>([]);
  const [pauses, setPauses] = useState<ChatPauseRow[]>([]);
  const [bans, setBans] = useState<BanRow[]>([]);
  // adminScoped mutations carry the signed-in account, so a switch in another tab can't write under the wrong one.
  const [accountId, setAccountId] = useState<string | null>(initial?.accountId ?? null);
  const accountRef = useRef<string | null>(initial?.accountId ?? null);
  const grantRef = useRef(initial?.staff);
  const refreshVersion = useRef(0);
  // Report snapshots stay in memory only, and only while their card is open.
  const [evidence, setEvidence] = useState<Record<string, EvidenceItem[]>>({});
  const [opening, setOpening] = useState<string | null>(null);
  const [hiding, setHiding] = useState<string | null>(null);
  const [pauseTarget, setPauseTarget] = useState<PauseTarget | null>(null);
  const [allowed, setAllowed] = useState(!!initial?.adminReady);
  // Staff are signed in, but not recently enough for the support tools: the page offers a fresh Google sign-in.
  const [reauth, setReauth] = useState(!!initial?.staff && !initial.adminReady);
  // The role decides which sections, tabs and buttons appear. The server checks every call again.
  const [access, setAccess] = useState<StaffAccess | null>(initial?.staff ?? null);
  const [security, setSecurity] = useState<Security | null>(null);
  const [tab, setTab] = useState('inbox');
  // Opening a member asks for a reason once per member per page load (it goes into the audit log with the view).
  const [openingMember, setOpeningMember] = useState<MemberTarget | null>(null);
  const [member, setMember] = useState<(MemberTarget & { reason: string }) | null>(null);
  const reasons = useRef(new Map<string, string>());
  // Bumped when a change made outside the open record (a messaging pause) should reload it.
  const [memberKey, setMemberKey] = useState(0);
  const [signedIn, setSignedIn] = useState(!!initial?.accountId);
  // The staff member's own betas, so beta UI inside the support tools (the school review) follows their enrollment.
  const [betas, setBetas] = useState<JoinedBeta[]>(initial?.betas ?? []);
  // Whether the server offers the Copies tab (src/server/instances.ts); the server decides, and checks the query again.
  const [instanceWatch, setInstanceWatch] = useState(!!initial?.instanceWatch);
  const [loading, setLoading] = useState(true);
  // Whether the page knows who is asking: from the server render, or after the first session check.
  const [decided, setDecided] = useState(!!initial);
  const [error, setError] = useState('');
  // The last refresh failed for a reason other than access (offline, a server error), so the notice says so.
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [directorySchool, setDirectorySchool] = useState<string | null>(null);
  const [schoologySchool, setSchoologySchool] = useState<School | null>(null);
  const [guideSchool, setGuideSchool] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    // Losing staff access drops everything support loaded, including student proofs and report snapshots.
    const revoke = () => {
      setAllowed(false); setSchools([]); setRequests([]); setVerifications([]); setReports([]); setProposals([]); setLogos([]); setPauses([]); setBans([]); setEvidence({});
      setSecurity(null); setMember(null); setOpeningMember(null); setPauseTarget(null); setSelected(null); setDirectorySchool(null); setGuideSchool(null); setSchoologySchool(null); reasons.current.clear();
    };
    setLoading(true); setError(''); setFailed(false);
    try {
      const session = await api.session.query();
      if (version !== refreshVersion.current) return;
      setSignedIn(Boolean(session));
      const nextAccount = session?.user.id ?? null;
      if (accountRef.current !== nextAccount || grantRef.current?.role !== session?.staff?.role || grantRef.current?.schoolId !== session?.staff?.schoolId) {
        revoke();
        setTab('inbox'); setFilter('');
      }
      grantRef.current = session?.staff;
      accountRef.current = nextAccount; setAccountId(nextAccount);
      setReauth(!!session?.staff && !session.adminReady);
      setBetas(session?.betas ?? []);
      setInstanceWatch(!!session?.instanceWatch);
      setAccess(session?.staff ?? null);
      if (!session?.adminReady) { revoke(); return; }
      // Only the lists this role may read are asked for; the rest stay empty.
      const may = (permission: StaffPermission) => hasPermission(session.staff, permission);
      const roomOnly = session.staff?.role === 'chat-moderation' && !!session.staff.schoolId;
      const [schoolList, requestList, verificationList, reportList, proposalList, pauseList, securityStatus, banList, logoList] = await Promise.all([roomOnly ? [] : api.admin.schools.query(),
        roomOnly ? [] : api.admin.requests.query(),
        may('verification') ? api.admin.verificationRequests.query() : [], may('reports') ? api.admin.reports.query() : [], may('proposals') ? api.admin.proposals.query() : [],
        may('chat.pause') ? api.admin.chatPauses.query() : [], api.admin.security.query(), may('members.remove') ? api.admin.bans.query() : [], may('proposals') ? api.admin.logoVotes.query() : []]);
      if (version !== refreshVersion.current) return;
      setSchools(schoolList); setRequests(requestList); setVerifications(verificationList); setReports(reportList); setProposals(proposalList); setLogos(logoList); setPauses(pauseList); setSecurity(securityStatus); setBans(banList); setAllowed(true);
      // Drop snapshots of reports that are no longer open.
      const open = new Set(reportList.map((report) => report.id));
      setEvidence((current) => Object.fromEntries(Object.entries(current).filter(([id]) => open.has(id))));
    } catch (err) {
      if (version !== refreshVersion.current) return;
      setError(errorMessage(err));
      // Only a refusal ends access. A network blip or one failing list keeps what is loaded (and any open sheet or
      // report snapshot) on screen with the error above it, so reopening evidence does not write another audit entry.
      if (needsSignIn(err)) setReauth(true);
      if (isAccessDenied(err)) revoke(); else setFailed(true);
    }
    finally { if (version === refreshVersion.current) { setLoading(false); setDecided(true); } }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  // A section that loads its own data (Betas) hands refusals back here, so losing access clears the whole page.
  const accessLost = useCallback(async (err: unknown) => {
    if (!needsSignIn(err) && !isAccessDenied(err)) return false;
    await refresh();
    return true;
  }, [refresh]);
  // When the support session runs out, everything loaded leaves the screen at once rather than at the next click.
  useEffect(() => {
    if (!security || security.until === null) return;
    const timer = setTimeout(() => void refresh(), Math.max(0, security.until - Date.now()) + 1000);
    return () => clearTimeout(timer);
  }, [security, refresh]);
  const openMember = (target: MemberTarget) => {
    const reason = reasons.current.get(target.userId);
    if (reason) setMember({ ...target, reason }); else setOpeningMember(target);
  };
  const school = schools.find((entry) => entry.id === selected);

  // Only a page the server could not decide waits for the session check, as a plain background rather than a loader.
  if (!decided) return <div className="min-h-dvh" aria-busy="true" />;
  if (!allowed && reauth) {
    return <CenteredNotice title="Confirm it’s you" action={<div className="grid justify-items-center gap-2">
      <Button variant="primary" onClick={signInAgain}><GoogleLogo />Sign in again with Google</Button>
      <div className="flex gap-2"><Button size="sm" onClick={() => void refresh()}>Retry</Button><Button size="sm" variant="ghost" onClick={() => window.location.assign(withBase('/'))}>Back to my schedule</Button></div>
    </div>}>
      {ADMIN_REAUTH_MESSAGE} Support sessions last two hours from your last Google sign-in.
    </CenteredNotice>;
  }
  if (!allowed) {
    return <CenteredNotice title={failed ? 'Support tools could not load' : signedIn ? 'Staff access required' : 'Sign in to continue'} action={<div className="grid justify-items-center gap-2">
      {!signedIn && !failed && <Button variant="primary" onClick={() => void signIn('google', { callbackUrl: withBase('/admin') })}><GoogleLogo />Continue with Google</Button>}
      <div className="flex gap-2"><Button size="sm" onClick={() => void refresh()}>Retry</Button><Button size="sm" variant="ghost" onClick={() => window.location.assign(withBase('/'))}>Back to my schedule</Button></div>
    </div>}>
      {error || (signedIn ? 'This page is available to Quasar staff.' : 'Sign in with a staff account to use the support tools.')}
    </CenteredNotice>;
  }

  const visible = filter ? schools.filter((entry) => `${entry.name} ${entry.location}`.toLowerCase().includes(filter.toLowerCase())) : schools;
  const approved = schools.filter((entry) => entry.approved).length;
  const act = async (action: () => Promise<unknown>) => {
    setError('');
    let failure: unknown = null;
    try { await action(); } catch (err) { failure = err; }
    if (needsSignIn(failure)) { await refresh(); return; }
    // Reload after a refusal too: some commit first (a banned student's verification request is declined, a stale
    // proposal is superseded), so the list must drop them. refresh clears the error, so the action's shows after it.
    await refresh();
    if (failure) setError(errorMessage(failure));
  };
  // A logo vote settles without staff, so only logo requests count as waiting on them.
  const openCount = requests.length + verifications.length + reports.length + proposals.length + logos.filter((logo) => logo.status === 'requested').length;
  const may = (permission: StaffPermission) => hasPermission(access, permission);
  const owner = access?.role === 'owner';
  const role = access?.role ?? 'owner';
  const schoolManager = role === 'school-manager';
  const scopedChat = role === 'chat-moderation' && !!access?.schoolId;
  const scopedSupport = role === 'support' && !!access?.schoolId;
  const description = scopedChat ? 'Moderate the chat room at your school.' : scopedSupport ? 'Answer school corrections, search your school roster and verify students.' : ROLE_DESCRIPTIONS[role];
  const globalGuides = may('schools.edit') && !schoolManager;
  const showEvidence = async (reportId: string) => {
    if (!accountId) return;
    setError(''); setOpening(reportId);
    try { const result = await api.admin.showEvidence.mutate({ accountId, reportId }); setEvidence((current) => ({ ...current, [reportId]: result.items })); }
    catch (err) { setError(errorMessage(err)); }
    finally { setOpening(null); }
  };
  const closeEvidence = (reportId: string) => setEvidence((current) => { const next = { ...current }; delete next[reportId]; return next; });
  const hideMessage = async (reportId: string, seq: number) => {
    if (!accountId || !window.confirm('Hide this message from both students?')) return;
    setError(''); setHiding(`${reportId}:${seq}`);
    try {
      await api.admin.redactMessage.mutate({ accountId, reportId, seq });
      // The server marked the snapshot item too; mirror it here instead of reading the snapshot again.
      setEvidence((current) => current[reportId] ? { ...current, [reportId]: current[reportId].map((item) => item.seq === seq ? { ...item, deletedBy: 'support' as const } : item) } : current);
    } catch (err) { setError(errorMessage(err)); }
    finally { setHiding(null); }
  };
  return <BetaProvider accountId={accountId ?? ''} betas={betas} online refresh={refresh}><div className="app-canvas min-h-dvh">
    <header className="glass sticky top-0 z-30 border-b border-foreground/[0.06]">
      <div className="mx-auto flex h-14 w-full max-w-[1120px] items-center justify-between gap-3 px-4 lg:px-8">
        <div className="flex min-w-0 items-center gap-3"><Brand compact href="/" className="sm:hidden" /><Brand href="/" className="max-sm:hidden" /><Chip tone="accent" icon="inbox">{owner ? 'Support' : STAFF_LABELS[role]}</Chip>{security && security.until !== null && <span className="max-md:hidden"><Chip tone="outline" icon="lock">Until {formatTime(instantParts(new Date(security.until).toISOString(), browserTimeZone()).time)}</Chip></span>}</div>
        <div className="flex shrink-0 items-center gap-2"><Button size="sm" variant="ghost" icon="refresh" busy={loading} className="max-sm:size-8 max-sm:px-0 pointer-coarse:max-sm:size-11" onClick={() => void refresh()}><span className="max-sm:sr-only">Refresh</span></Button><ShadButton asChild variant="outline" size="sm" className="rounded-lg font-semibold"><a href={withBase('/')}>My schedule</a></ShadButton></div>
      </div>
    </header>
    <main className="mx-auto grid w-full max-w-[1120px] gap-5 px-4 pb-12 pt-6 lg:px-8 lg:pt-8">
      <PageHeader title="Support" eyebrow={owner ? 'Owner tools' : access?.schoolName ? `${STAFF_LABELS[role]} · ${access.schoolName}` : `${STAFF_LABELS[role]} tools`} description={`${description} Everything you open or change is written to the audit log${owner ? '' : ' with your address and browser, and the owner reviews it'}.`} />
      {!scopedChat && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <StatTile icon="inbox" tone={openCount ? 'now' : 'success'} value={openCount} label="open items" />
        <StatTile icon="school" tone="accent" value={schools.length} label="schools" />
        <StatTile icon="checkCircle" tone="success" value={approved} label="approved" className="max-sm:col-span-2" />
      </div>}
      {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
      {security && security.pinned === false && <Callout tone="warning" icon="lock" title="Pin the owner account">
        The owner is recognized by email alone. Add <code className="break-all font-mono text-[13px]">OWNER_GOOGLE_SUB={security.googleSub}</code> to the server’s .env.local and restart, so only this Google account can open these tools even if the address is ever given to someone else.
      </Callout>}
      {/* min-w-0: without it the tab row widens the page on phones instead of scrolling inside its wrapper. */}
      <Tabs value={scopedChat ? 'roles' : tab} onValueChange={setTab} className="min-w-0 gap-5">
      <div className="overflow-x-auto"><TabsList aria-label="Support section" className="h-10 rounded-xl bg-muted p-1 ring-1 ring-inset ring-foreground/[0.04]">
        {!scopedChat && <TabsTrigger value="inbox" className={TAB_CLASS}>Inbox{openCount ? ` · ${openCount}` : ''}</TabsTrigger>}
        {may('members.search') && <TabsTrigger value="people" className={TAB_CLASS}>People</TabsTrigger>}
        {may('schools.edit') && <TabsTrigger value="schools" className={TAB_CLASS}>Schools</TabsTrigger>}
        {globalGuides && <TabsTrigger value="guides" className={TAB_CLASS}>Setup guides</TabsTrigger>}
        {schoolManager && <TabsTrigger value="school-activity" className={TAB_CLASS}>School activity</TabsTrigger>}
        <TabsTrigger value="roles" className={TAB_CLASS}>{owner || schoolManager ? 'Staff roles' : 'Your access'}</TabsTrigger>
        {owner && <TabsTrigger value="betas" className={TAB_CLASS}>Betas</TabsTrigger>}
        {owner && <TabsTrigger value="audit" className={TAB_CLASS}>Audit log</TabsTrigger>}
        {/* Owner only, and only while the owner is in the site-analytics beta (the provider above holds their betas). */}
        {owner && <Beta id={ANALYTICS_BETA}><TabsTrigger value="analytics" className={TAB_CLASS}>Analytics</TabsTrigger></Beta>}
        {owner && instanceWatch && <Beta id={INSTANCE_WATCH_BETA}><TabsTrigger value="copies" className={TAB_CLASS}>Copies</TabsTrigger></Beta>}
      </TabsList></div>
      {may('schools.edit') && <TabsContent value="schools" className="grid gap-5">
      <Section id="schools-title" title="Schools" icon="school" description={`${pluralize(schools.length, 'school')} · ${approved} approved`} action={<div className="relative min-w-[180px]"><Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" /><Input small className="max-w-[240px] pl-8" aria-label="Filter schools" placeholder="Filter by name or town" value={filter} onChange={(event) => setFilter(event.target.value)} /></div>}>
        {visible.length === 0 && <Hint>No schools match.</Hint>}
        {visible.length > 0 && <div className="overflow-hidden rounded-2xl ring-1 ring-foreground/[0.06]"><Table>
          <TableHeader className="bg-muted/70"><TableRow><TableHead>School</TableHead><TableHead>Members</TableHead><TableHead>Status</TableHead><TableHead>Rev.</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
          <TableBody>{visible.map((entry) => <TableRow key={entry.id}>
            <TableCell className="whitespace-normal"><strong className="text-sm font-bold">{entry.name}</strong><Hint>{entry.location}</Hint></TableCell>
            <TableCell className="tabular-nums">{entry.memberCount}</TableCell>
            <TableCell><div className="flex flex-wrap gap-1">{entry.approved ? <Chip tone="success" icon="check">Approved</Chip> : <Chip tone="warning">Unreviewed</Chip>}{entry.supportLocked && <Chip icon="lock">Support locked</Chip>}{entry.memberLocked && <Chip icon="users">Member lock</Chip>}{entry.feedPlatforms.map((platform) => <Chip key={`calendar-${platform}`} tone="outline" icon="calendar">{guideName('calendar', platform, undefined)}</Chip>)}{entry.schedulePlatforms.map((platform) => <Chip key={`schedule-${platform}`} tone="outline" icon="clock">{guideName('schedule', platform, undefined)}</Chip>)}</div></TableCell>
            <TableCell className="tabular-nums">{entry.version}</TableCell>
            <TableCell className="text-right"><div className="inline-flex flex-wrap justify-end gap-1.5">{owner && <Button size="sm" onClick={() => setSchoologySchool(entry)} aria-label={`Schoology for ${entry.name}`}>Schoology</Button>}<Button size="sm" onClick={() => setDirectorySchool(entry.id)} aria-label={`Class directory for ${entry.name}`}>Classes</Button><Button size="sm" onClick={() => setGuideSchool(entry.id)} aria-label={`Setup guide for ${entry.name}`}>Setup</Button><Button size="sm" variant="soft" onClick={() => setSelected(entry.id)} aria-label={`Review ${entry.name}`}>Review</Button></div></TableCell>
          </TableRow>)}</TableBody>
        </Table></div>}
      </Section>
      </TabsContent>}

      <TabsContent value="inbox" className="grid gap-5">
      <Section id="inbox-title" title={role === 'chat-moderation' ? 'Messaging appeals' : scopedSupport ? 'School corrections' : 'Correction requests and appeals'} icon="inbox" description={role === 'chat-moderation' ? 'Review requests from members who have appealed a messaging pause.' : scopedSupport ? 'Review correction requests from your school.' : schoolManager ? 'Review corrections, class merges and removal appeals for your school.' : requests.length ? `${pluralize(requests.length, 'open request')}. Resolving a request only closes it; publish the fix from the school review. An appeal is answered by lifting the pause or removal, or by resolving it to keep the sanction.` : 'Students send correction requests from their School view, appeals against a messaging pause or a removal, and feedback on betas they joined.'}>
        {!loading && requests.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="check" size={14} />Inbox is empty</Hint>}
        {requests.length > 0 && <ul className="grid gap-2">{requests.map((request) => {
          const appeal = requestKind(request.kind);
          return <li key={request.id} className="grid gap-2 rounded-2xl bg-muted/70 p-4 ring-1 ring-inset ring-foreground/[0.04]">
            {appeal && <div><Chip tone={appeal.appeal ? 'warning' : 'accent'} icon={appeal.appeal ? 'flag' : 'sparkle'}>{appeal.label}</Chip></div>}
            <div className="flex flex-wrap items-start justify-between gap-3"><span><strong className="text-sm font-bold">{appeal ? request.displayName || request.email : request.schoolName ?? 'No school yet'}</strong> <Hint className="inline">({request.email}{appeal && request.schoolName ? ` · ${request.schoolName}` : ''})</Hint></span><Hint>{formatDate(instantParts(request.createdAt, browserTimeZone()).date, { weekday: 'short', year: true })}</Hint></div>
            <p className="whitespace-pre-wrap text-sm">{request.message}</p>
            {request.diagnostics && <BetaDiagnosticsDetails diagnostics={request.diagnostics} />}
            {request.merge && <MergeReview merge={request.merge} disabled={!accountId}
              onDecide={(decision, name) => { if (accountId) void act(() => api.admin.resolveMerge.mutate({ accountId, requestId: request.id, decision, name })); }} />}
            <div className="flex flex-wrap gap-2">
              {(!appeal || request.merge) && request.schoolId && may('schools.edit') && <Button size="sm" icon="edit" onClick={() => setSelected(request.schoolId)}>Review school</Button>}
              {appeal?.appeal === 'pause' && may('chat.pause') && <Button size="sm" icon="unlock" disabled={!accountId} onClick={() => { if (accountId) void act(() => api.admin.liftChatPause.mutate({ accountId, userId: request.userId })); }}>Lift pause</Button>}
              {appeal?.appeal === 'ban' && request.schoolId && may('members.remove') && <Button size="sm" icon="unlock" disabled={!accountId} onClick={() => { if (accountId) void act(() => api.admin.liftBan.mutate({ accountId, userId: request.userId, schoolId: request.schoolId! })); }}>Lift removal</Button>}
              {may('members.view') && <Button size="sm" onClick={() => openMember({ userId: request.userId, name: request.displayName || request.email })}>Open member</Button>}
              <Button size="sm" variant="ghost" icon="check" disabled={!accountId} onClick={() => { if (accountId) void act(() => api.admin.resolveRequest.mutate({ accountId, id: request.id })); }}>{appeal?.appeal ? 'Keep as is' : 'Mark resolved'}</Button>
            </div>
          </li>;
        })}</ul>}
      </Section>

      {may('verification') && <Section id="verifications-title" title="Verification requests" icon="checkCircle" description={verifications.length ? `${pluralize(verifications.length, 'student')} waiting for a decision. Approve only with convincing proof of enrollment.` : 'Students without a school email send proof from their People view.'}>
        {!loading && verifications.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="check" size={14} />Nothing to verify</Hint>}
        {verifications.length > 0 && <ul className="grid gap-2">{verifications.map((request) => <li key={request.id} className="grid gap-2 rounded-2xl bg-muted/70 p-4 ring-1 ring-inset ring-foreground/[0.04]">
          <div className="flex flex-wrap items-start justify-between gap-3"><span><strong className="text-sm font-bold">{request.displayName}</strong> <Hint className="inline">({request.fullName} · {request.email})</Hint><Hint>{request.schoolName}</Hint></span><Hint>{formatDate(instantParts(request.createdAt, browserTimeZone()).date, { weekday: 'short', year: true })}</Hint></div>
          <p className="whitespace-pre-wrap text-sm">{request.proof}</p>
          <div className="flex flex-wrap gap-2"><Button size="sm" variant="primary" icon="check" onClick={() => void act(() => api.admin.decideVerification.mutate({ id: request.id, approve: true }))}>Verify</Button><Button size="sm" variant="ghost" onClick={() => void act(() => api.admin.decideVerification.mutate({ id: request.id, approve: false }))}>Decline</Button>{may('members.view') && <Button size="sm" onClick={() => openMember({ userId: request.userId, name: request.displayName })}>Open member</Button>}</div>
        </li>)}</ul>}
      </Section>}

      {may('reports') && <Section id="reports-title" title={role === 'chat-moderation' ? 'Chat reports' : 'Member reports'} icon="alert" description={schoolManager ? 'Review reports about members of your school. Removing a member blocks them from rejoining until you lift the removal. They keep their friendships and private chats.' : role === 'chat-moderation' ? 'Open the messages attached to a report, hide a reported message or pause messaging. Opening evidence is recorded in the audit log.' : `${reports.length ? `${pluralize(reports.length, 'open report')}. Removing a member takes them out of the school, closes their verification request, ends all of their friendships and chats (at any school) and blocks rejoining.` : 'Students report members from a profile or a chat. Reports are private.'} Chat reports include messages from that one chat only, and opening them is logged. Other chats stay private.`}>
        {!loading && reports.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="check" size={14} />No open reports</Hint>}
        {reports.length > 0 && <ul className="grid gap-2">{reports.map((report) => {
          const items = evidence[report.id];
          return <li key={report.id} className="grid gap-2 rounded-2xl bg-muted/70 p-4 ring-1 ring-inset ring-foreground/[0.04]">
            {report.isChat && <div className="flex flex-wrap gap-1.5"><Chip tone="accent" icon="message">Chat</Chip>{report.category && <Chip tone={report.category === 'danger' ? 'danger' : 'neutral'} icon={report.category === 'danger' ? 'alert' : undefined}>{REPORT_CATEGORIES[report.category].short}</Chip>}</div>}
            <div className="flex flex-wrap items-start justify-between gap-3"><span><strong className="text-sm font-bold">{report.reportedName}</strong> <Hint className="inline">({report.reportedEmail})</Hint><Hint>Reported by {report.reporterName}{report.schoolName ? ` · ${report.schoolName}` : ''}</Hint></span><Hint>{formatDate(instantParts(report.createdAt, browserTimeZone()).date, { weekday: 'short', year: true })}</Hint></div>
            <p className="whitespace-pre-wrap break-words text-sm">{report.reason}</p>
            {report.isChat && <Hint>{pluralize(report.history.reports, 'report')} · {pluralize(report.history.removals, 'removal')} · {pluralize(report.history.pauses, 'pause')}</Hint>}
            {report.pause && <Hint className="flex items-center gap-1.5"><Icon name="lock" size={14} />{report.pause.until ? `Messaging paused until ${formatInstant(report.pause.until)}` : 'Messaging paused until lifted'}</Hint>}
            {items && <ol aria-label="Reported messages" className="grid gap-2">{items.map((item) => {
              const key = `${report.id}:${item.seq}`;
              return <li key={item.seq} className={`grid gap-1.5 rounded-xl bg-card p-3 ring-1 ring-inset ${item.anchor ? 'ring-destructive/40' : 'ring-foreground/[0.06]'}`}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[13px] font-semibold">{item.senderName} · <span className="font-normal text-muted-foreground">{formatInstant(item.createdAt)}</span></span>
                  {item.anchor && <Chip tone="danger">Reported message</Chip>}
                  {item.deletedBy === 'sender' && <Chip tone="outline">Deleted by sender</Chip>}
                  {item.deletedBy === 'support' && <Chip tone="warning">Hidden by support</Chip>}
                </div>
                {/* Plain text only: no links, no markup. */}
                <p className="whitespace-pre-wrap break-words text-sm">{item.body}</p>
                {item.image && <img src={item.image} alt="Reported attachment" className="max-h-80 max-w-full rounded-lg object-contain" />}
                {item.deletedBy !== 'support' && <div><Button size="sm" variant="ghost" busy={hiding === key} disabled={hiding !== null && hiding !== key} onClick={() => void hideMessage(report.id, item.seq)}>Hide message</Button></div>}
              </li>;
            })}</ol>}
            <div className="flex flex-wrap gap-2">
              {report.isChat && report.evidenceCount > 0 && (items
                ? <Button size="sm" variant="soft" icon="x" onClick={() => closeEvidence(report.id)}>Close messages</Button>
                : <Button size="sm" variant="soft" icon="message" busy={opening === report.id} disabled={!accountId} onClick={() => void showEvidence(report.id)}>Show messages ({report.evidenceCount})</Button>)}
              <Button size="sm" variant="ghost" icon="check" onClick={() => void act(() => api.admin.resolveReport.mutate({ id: report.id, outcome: 'dismissed' }))}>Dismiss</Button>
              {may('members.view') && <Button size="sm" onClick={() => openMember({ userId: report.reportedId, name: report.reportedName })}>Open member</Button>}
              {may('chat.pause') && <Button size="sm" icon="lock" disabled={!accountId} onClick={() => setPauseTarget({ userId: report.reportedId, name: report.reportedName })}>Pause messaging</Button>}
              {report.schoolId && may('members.remove') && <Button size="sm" variant="danger" onClick={() => { const reason = prompt(`Remove ${report.reportedName} from ${report.schoolName}? Enter the reason. The student sees it and can appeal.`); if (reason?.trim()) void act(() => api.admin.removeMember.mutate({ userId: report.reportedId, schoolId: report.schoolId!, reason: reason.trim() })); }}>Remove from school</Button>}
            </div>
          </li>;
        })}</ul>}
      </Section>}

      {may('chat.pause') && <Section id="paused-title" title="Paused members" icon="lock" description="These accounts can read their chats but cannot send messages. They see the reason and can appeal.">
        {!loading && pauses.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="check" size={14} />Nobody is paused.</Hint>}
        {pauses.length > 0 && <ul className="grid gap-2">{pauses.map((pause) => <li key={pause.userId} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl bg-muted/70 p-4 ring-1 ring-inset ring-foreground/[0.04]">
          <div className="min-w-0"><p className="text-sm"><strong className="font-bold">{pause.displayName}</strong> · until {pause.until ? formatInstant(pause.until) : 'lifted'}</p><Hint>{pause.email}</Hint><Hint className="whitespace-pre-wrap break-words">Reason: {pause.reason}</Hint></div>
          <Button size="sm" icon="unlock" disabled={!accountId} aria-label={`Lift pause for ${pause.displayName}`} onClick={() => { if (accountId) void act(() => api.admin.liftChatPause.mutate({ accountId, userId: pause.userId })); }}>Lift pause</Button>
        </li>)}</ul>}
      </Section>}

      {may('members.remove') && <Section id="removed-title" title="Removed members" icon="ban" description="Students removed from a school. They see the reason on the school step, can appeal, and can join another school. Lifting a removal lets them rejoin.">
        {!loading && bans.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="check" size={14} />Nobody is removed.</Hint>}
        {bans.length > 0 && <ul className="grid gap-2">{bans.map((ban) => <li key={`${ban.userId}:${ban.schoolId}`} className="flex flex-wrap items-start justify-between gap-3 rounded-2xl bg-muted/70 p-4 ring-1 ring-inset ring-foreground/[0.04]">
          <div className="min-w-0 grid gap-1"><p className="text-sm"><strong className="font-bold">{ban.displayName}</strong> · removed from {ban.schoolName} on {formatDate(instantParts(ban.createdAt, browserTimeZone()).date, { weekday: 'short', year: true })}</p><Hint>{ban.email}</Hint><Hint className="whitespace-pre-wrap break-words">Reason: {ban.reason}</Hint>{ban.appealed && <div><Chip tone="warning" icon="flag">Appeal pending</Chip></div>}</div>
          <Button size="sm" icon="unlock" disabled={!accountId} aria-label={`Lift removal for ${ban.displayName}`} onClick={() => { if (accountId) void act(() => api.admin.liftBan.mutate({ accountId, userId: ban.userId, schoolId: ban.schoolId })); }}>Lift removal</Button>
        </li>)}</ul>}
      </Section>}

      {may('proposals') && <Section id="proposals-title" title="Passed proposals awaiting support" icon="users" description={proposals.length ? 'These votes passed on support-locked schools. Publishing keeps the approval and lock; students review the change as a new revision.' : 'Votes that pass on a support-locked school appear here for publication.'}>
        {!loading && proposals.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="check" size={14} />Nothing waiting</Hint>}
        {proposals.length > 0 && <ul className="grid gap-2">{proposals.map((proposal) => <li key={proposal.id} className="grid gap-2 rounded-2xl bg-muted/70 p-4 ring-1 ring-inset ring-foreground/[0.04]">
          <div className="flex flex-wrap items-start justify-between gap-3"><span><strong className="text-sm font-bold">{proposal.summary}</strong><Hint>{schools.find((entry) => entry.id === proposal.schoolId)?.name ?? proposal.schoolId} · proposed by {proposal.proposerName} · {proposal.votesFor} for, {proposal.votesAgainst} against · based on revision {proposal.baseVersion}</Hint></span><Hint>{formatDate(instantParts(proposal.createdAt, browserTimeZone()).date, { weekday: 'short', year: true })}</Hint></div>
          <Panel><ScheduleSummary schedule={proposal.schedule} /></Panel>
          <div className="flex flex-wrap gap-2"><Button size="sm" variant="primary" icon="check" onClick={() => void act(() => api.admin.decideProposal.mutate({ id: proposal.id, publish: true }))}>Publish revision</Button><Button size="sm" variant="ghost" onClick={() => void act(() => api.admin.decideProposal.mutate({ id: proposal.id, publish: false }))}>Decline</Button>{may('schools.edit') && <Button size="sm" onClick={() => setSelected(proposal.schoolId)}>Review school</Button>}</div>
        </li>)}</ul>}
      </Section>}

      {may('proposals') && <Section id="logos-title" title="School logo votes and requests" icon="imageUp" description="Logos a school is voting on, and logos members asked for at a school whose logo support chose. A vote publishes or rejects its logo without you; force one either way here. A request waits until you approve or decline it. To undo a published logo, open the school and revert it.">
        {!loading && logos.length === 0 && <Hint className="flex items-center gap-1.5"><Icon name="check" size={14} />No open votes or requests</Hint>}
        {logos.length > 0 && <ul className="grid gap-2">{logos.map((logo) => {
          const request = logo.status === 'requested';
          return <li key={logo.id} className="flex flex-wrap items-center gap-4 rounded-2xl bg-muted/70 p-4 ring-1 ring-inset ring-foreground/[0.04]">
            {/* eslint-disable-next-line @next/next/no-img-element -- a small picture from our own route. */}
            <img src={logo.image} alt={`Proposed logo for ${logo.schoolName}`} draggable={false} className="size-24 shrink-0 rounded-2xl bg-white object-contain p-1.5 ring-1 ring-foreground/10" />
            <div className="grid min-w-0 flex-1 basis-56 gap-2">
              <span><strong className="text-sm font-bold">{logo.schoolName}</strong><Hint>{request ? `Requested by ${logo.proposerName} · support chose this school’s logo, so there is no vote` : `Proposed by ${logo.proposerName} · ${logo.votesFor} for, ${logo.votesAgainst} against, passes at ${logo.threshold}`} · {formatDate(instantParts(logo.createdAt, browserTimeZone()).date, { weekday: 'short', year: true })}</Hint></span>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" aria-label={request ? `Approve the logo request for ${logo.schoolName}` : `Force the logo for ${logo.schoolName} to win`} onClick={() => void act(() => api.admin.forceLogo.mutate({ id: logo.id, win: true }))}>{request ? 'Approve' : 'Force win'}</Button>
                <Button size="sm" variant="ghost" aria-label={request ? `Decline the logo request for ${logo.schoolName}` : `Force the logo for ${logo.schoolName} to lose`} onClick={() => void act(() => api.admin.forceLogo.mutate({ id: logo.id, win: false }))}>{request ? 'Decline' : 'Force loss'}</Button>
              </div>
            </div>
          </li>;
        })}</ul>}
      </Section>}
      </TabsContent>
      {may('members.search') && <TabsContent value="people" className="grid gap-5"><PeopleSection schools={schools} scopedAccountId={access?.schoolId ? accountId ?? undefined : undefined} canRemoveFromSchool={schoolManager && may('members.remove')} canOpen={may('members.view')} onOpen={openMember} /></TabsContent>}
      {globalGuides && <TabsContent value="guides" className="grid gap-5">{tab === 'guides' && <GuideAdmin accountId={accountId} onAccessLost={accessLost} />}</TabsContent>}
      {schoolManager && <TabsContent value="school-activity">{tab === 'school-activity' && <SchoolActivity key={access?.schoolId} onAccessLost={accessLost} />}</TabsContent>}
      {access && <TabsContent value="roles" className="grid gap-5">
        {(owner || schoolManager) && accountId && tab === 'roles' && <AdminRoleGrants key={accountId} accountId={accountId} schools={schools} managerSchool={schoolManager ? access.schoolName || 'your school' : undefined} onAccessLost={accessLost} />}
        <AdminRoles access={access} />
      </TabsContent>}
      {owner && <TabsContent value="betas" className="grid gap-5">{tab === 'betas' && <BetaAdmin accountId={accountId} onAccessLost={accessLost} />}</TabsContent>}
      {owner && <TabsContent value="audit" className="grid gap-5">{tab === 'audit' && <AuditLogSection onOpenMember={openMember} />}</TabsContent>}
      {owner && <Beta id={ANALYTICS_BETA}><TabsContent value="analytics" className="grid min-w-0 gap-5">{tab === 'analytics' && <AnalyticsAdmin onAccessLost={accessLost} />}</TabsContent></Beta>}
      {owner && instanceWatch && <Beta id={INSTANCE_WATCH_BETA}><TabsContent value="copies" className="grid min-w-0 gap-5">{tab === 'copies' && <InstanceAdmin onAccessLost={accessLost} />}</TabsContent></Beta>}
      </Tabs>
    </main>
    {may('schools.edit') && directorySchool && schools.some(entry => entry.id === directorySchool) && <SchoolDirectory schoolId={directorySchool} online onClose={() => setDirectorySchool(null)} />}
    {may('schools.edit') && guideSchool && accountId && schools.some((entry) => entry.id === guideSchool) && <SchoolGuideSheet key={guideSchool} school={schools.find((entry) => entry.id === guideSchool)!} accountId={accountId} onClose={() => setGuideSchool(null)} onSaved={refresh} />}
    {may('schools.edit') && school && <ReviewSheet key={school.id} school={school} canSetDomains={may('verification')} canForceLogos={may('proposals')} onClose={() => setSelected(null)} onSaved={refresh} />}
    {owner && schoologySchool && accountId && <AdminSchoology key={schoologySchool.id} school={schoologySchool} accountId={accountId} onClose={() => setSchoologySchool(null)} />}
    {may('members.view') && openingMember && <OpenMemberModal key={openingMember.userId} target={openingMember} onClose={() => setOpeningMember(null)}
      onOpen={(reason) => { reasons.current.set(openingMember.userId, reason); setMember({ ...openingMember, reason }); setOpeningMember(null); }} />}
    {may('members.view') && member && accountId && access && <MemberRecord key={member.userId} accountId={accountId} access={access} target={member} reason={member.reason} schools={schools} refreshKey={memberKey}
      onClose={() => setMember(null)} onOpenMember={openMember} onPause={setPauseTarget} onChanged={refresh} />}
    {may('chat.pause') && pauseTarget && accountId && <PauseSheet key={pauseTarget.userId} target={pauseTarget} accountId={accountId} onClose={() => setPauseTarget(null)} onPaused={async () => { await refresh(); setMemberKey((key) => key + 1); }} />}
  </div></BetaProvider>;
}

/** `canSetDomains`: email domains verify students, so only roles with verification may change them (Service.updateSchool). */
function ReviewSheet({ school, canSetDomains, canForceLogos, onClose, onSaved }: { school: School; canSetDomains: boolean; canForceLogos: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const bellScheduleModes = useBeta('admin-bell-schedule');
  const [draft, setDraft] = useState<Schedule>(() => structuredClone(school.schedule));
  const [approved, setApproved] = useState(school.approved);
  const [supportLocked, setSupportLocked] = useState(school.supportLocked);
  const [domains, setDomains] = useState(school.emailDomains.join(', '));
  const domainList = domains.split(/[,\s]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const issues = describeIssues(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(school.schedule) || approved !== school.approved || supportLocked !== school.supportLocked || domainList.join(',') !== school.emailDomains.join(',');
  return <Modal open onClose={onClose} dirty={dirty} busy={pending} wide title={`Review ${school.name}`} description={`${school.location} · ${pluralize(school.memberCount, 'member')} · revision ${school.version}. Saving publishes a new revision; students keep their personal settings and review the change.`}
    footer={<><Button variant="ghost" onClick={onClose} disabled={pending}>Done</Button><Spacer />{saved && <span className="flex items-center gap-1 text-sm font-semibold text-success" role="status"><Icon name="check" size={16} />Published</span>}<Button variant="primary" busy={pending} disabled={issues.length > 0 || !dirty} onClick={async () => {
      setPending(true); setError(''); setSaved(false);
      try {
        const updated = await api.admin.update.mutate({ schoolId: school.id, expectedVersion: school.version, schedule: scheduleSchema.parse(draft), exceptionGradesExplicit: true, approved, supportLocked, emailDomains: domainList });
        setDraft(updated.schedule); setSaved(true); await onSaved();
      }
      catch (err) { setError(errorMessage(err)); } finally { setPending(false); }
    }}>Save school revision</Button></>}>
    <Panel><SupportLogoControls school={school} canForce={canForceLogos} onChanged={onSaved} /></Panel>
    <Panel className="grid gap-3">
      <ScheduleSummary schedule={school.schedule} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Toggle label="Approved default schedule" checked={approved} onChange={setApproved} description="New members get this schedule by default." />
        <Toggle label="Lock shared edits to support" checked={supportLocked} onChange={setSupportLocked} description={school.memberLocked ? 'The 10-member editing lock is also in effect.' : 'Members can no longer publish revisions.'} />
      </div>
      <Field label="School email domains" htmlFor="school-domains" hint={canSetDomains ? 'Students who sign in with a Google address on one of these domains are verified automatically, including current members the next time they open Quasar. Separate several with commas.' : 'These verify students automatically, so changing them needs the verification permission.'}><Input id="school-domains" placeholder="students.example.org, example.org" value={domains} disabled={!canSetDomains} onChange={(event) => setDomains(event.target.value)} /></Field>
    </Panel>
    <ScheduleEditor value={draft} onChange={next => setDraft(current => applySchoolDefaultEdits(current, next))} disabled={pending} initialSection={bellScheduleModes ? 'days' : 'preview'} bellScheduleModes={bellScheduleModes} exceptionEditor={{ count: schoolExceptionGroups(draft).length, content: <SchoolExceptions value={draft} onChange={setDraft} disabled={pending} /> }} />
    {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
  </Modal>;
}

const PAUSE_LENGTHS = { '1': 1, '7': 7, '30': 30, lifted: null } as const;
type PauseLength = keyof typeof PAUSE_LENGTHS;

function PauseSheet({ target, accountId, onClose, onPaused }: { target: PauseTarget; accountId: string; onClose: () => void; onPaused: () => Promise<void> }) {
  const [length, setLength] = useState<PauseLength>('7');
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const trimmed = reason.trim();
  const submit = async () => {
    setPending(true); setError('');
    try {
      await api.admin.pauseChat.mutate({ accountId, userId: target.userId, days: PAUSE_LENGTHS[length], reason: trimmed });
      onClose(); await onPaused();
    } catch (err) { setError(errorMessage(err)); }
    finally { setPending(false); }
  };
  return <Modal open onClose={onClose} dirty={reason.length > 0} busy={pending} title={`Pause ${target.name}’s messaging`}
    description="They can still read their chats, mute, block and report, but they cannot send messages. They see the reason and can appeal. Their open reports close as paused, and the pause is written to the audit log."
    footer={<><Button variant="ghost" onClick={onClose} disabled={pending}>Cancel</Button><Spacer /><Button variant="danger" busy={pending} disabled={trimmed.length < 3} onClick={() => void submit()}>Pause messaging</Button></>}>
    <div className="grid gap-4">
      <Field label="Pause length" htmlFor="pause-length">
        <Select id="pause-length" aria-label="Pause length" value={length} onChange={(event) => setLength(event.target.value as PauseLength)} disabled={pending}>
          <option value="1">1 day</option>
          <option value="7">7 days</option>
          <option value="30">30 days</option>
          <option value="lifted">Until lifted</option>
        </Select>
      </Field>
      <Field label="Reason (shown to the student)" htmlFor="pause-reason" hint="The student reads this under the pause notice and can appeal. At least 3 characters."><Textarea id="pause-reason" required minLength={3} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} disabled={pending} /></Field>
      {error && <Callout tone="danger" icon="alert" role="alert">{error}</Callout>}
    </div>
  </Modal>;
}

type Merge = NonNullable<Request['merge']>;
const describeClass = (form: { name: string; teacher?: string; room?: string }) => [form.teacher, form.room].filter(Boolean).join(' · ');

/**
 * A class merge: the entry, the spellings students linked to it, and any duplicate entries. Merge keeps them as one
 * class under the chosen name and moves the duplicates' students over; Keep separate unlinks the spellings for good.
 */
function MergeReview({ merge, disabled, onDecide }: { merge: Merge; disabled: boolean; onDecide: (decision: 'merge' | 'separate', name?: string) => void }) {
  const names = [...new Set([merge.entry?.name, ...merge.aliases.map(alias => alias.name), ...merge.duplicates.flatMap(entry => [entry.name, ...(entry.aliases ?? []).map(alias => alias.name)])].filter((name): name is string => !!name))];
  const [name, setName] = useState(merge.entry?.name ?? '');
  if (!merge.entry) return <Hint>The directory class was removed, so there is nothing left to merge. Mark this resolved.</Hint>;
  return <Panel className="grid gap-3 bg-card">
    <ul className="grid gap-1.5 text-sm">
      <li><strong className="font-bold">{merge.entry.name}</strong> <Hint className="inline">{[describeClass(merge.entry), pluralize(merge.entry.linked, 'linked class', 'linked classes')].filter(Boolean).join(' · ')}</Hint></li>
      {merge.aliases.map(alias => <li key={`${alias.name}|${alias.teacher ?? ''}|${alias.room ?? ''}`} className="flex items-baseline gap-1.5"><Icon name="users" size={13} className="shrink-0 text-muted-foreground" /><span>Linked as “{alias.name}”</span>{describeClass(alias) && <Hint className="inline">{describeClass(alias)}</Hint>}</li>)}
      {merge.duplicates.map(entry => <li key={entry.id} className="flex items-baseline gap-1.5"><Icon name="copy" size={13} className="shrink-0 text-muted-foreground" /><span>Duplicate entry “{entry.name}”</span><Hint className="inline">{[describeClass(entry), pluralize(entry.linked, 'linked class', 'linked classes')].filter(Boolean).join(' · ')}</Hint></li>)}
    </ul>
    <div className="flex flex-wrap items-end gap-2">
      {names.length > 1 && <Field label="Name to keep" htmlFor={`merge-name-${merge.entry.id}`} className="min-w-[220px] flex-1"><Select id={`merge-name-${merge.entry.id}`} small value={name} onChange={event => setName(event.target.value)}>{names.map(option => <option key={option} value={option}>{option}</option>)}</Select></Field>}
      <Button size="sm" variant="primary" icon="check" disabled={disabled} onClick={() => onDecide('merge', name || undefined)}>Merge</Button>
      <Button size="sm" disabled={disabled} onClick={() => onDecide('separate')}>Keep separate</Button>
    </div>
  </Panel>;
}
