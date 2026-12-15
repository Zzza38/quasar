import { createHash, randomUUID } from 'node:crypto';
import { effectiveSchedule, emptyPersonalSchedule, personalScheduleSchema, type StudentClass } from '@/domain/schedule';
import type { WebgfaUser } from './webgfa';
import { LinkIssue, pairFor, pairGoogle, protectedAccount, selectWorkspace, selectedWorkspace, usablePair } from './account-links';
import type { Db } from './db';
import { Service, SYNC_LIMITS } from './service';
import { mergeCommunity } from './merge-community';

type Login = { id: string; session: string; signedAt: number };
const classKey = ({ id: _id, ...fields }: StudentClass) => JSON.stringify(fields);

// These have at most one value per account and key. When both accounts have a
// value, retain the selected account's preference, vote, reaction or membership.
const coalesce = new Set([
  'chat_group_members', 'global_members', 'school_members', 'chat_visibility_resets',
  'chat_group_reactions', 'chat_reactions', 'global_reactions', 'school_reactions',
  'school_verifications', 'school_bans', 'staff_role_blacklist', 'proposal_votes', 'school_logo_votes',
  'beta_members', 'announcement_dismissals', 'user_status', 'user_mod_overrides', 'ai_plans',
  'schoology_items', 'schoology_sections', 'schoology_grade_goals', 'analytics_active',
]);

function reassign(db: Db, source: string, owner: string) {
  // Keep auth challenges and session choices out of the transfer.
  db.prepare('DELETE FROM account_pairs WHERE main IN (?,?)').run(source, owner);
  db.prepare('DELETE FROM workspace_choices WHERE selected IN (?,?)').run(source, owner);
  for (const table of ['google_pair_codes', 'schoology_oauth_states', 'ai_oauth_states'])
    db.prepare(`DELETE FROM ${table} WHERE user_id IN (?,?)`).run(source, owner);
  mergeCommunity(db, source, owner);
  // Keep the stricter moderation restriction.
  db.prepare(`DELETE FROM chat_pauses WHERE user_id=? AND EXISTS (SELECT 1 FROM chat_pauses b
    WHERE b.user_id=? AND (b.until IS NULL OR b.until>chat_pauses.until))`).run(owner, source);
  db.prepare('DELETE FROM chat_pauses WHERE user_id=? AND EXISTS (SELECT 1 FROM chat_pauses WHERE user_id=?)').run(source, owner);
  // Parent links must not start exposing the other account's private data.
  db.prepare('DELETE FROM parent_summary_shares WHERE user_id IN (?,?)').run(source, owner);

  // Transfer mutable references, including actor/sender columns and cascading tables.
  // Audit history is append-only and must retain its original actor ID.
  const refs = db.prepare(`SELECT m.name AS tbl,f."from" AS col FROM sqlite_master m,pragma_foreign_key_list(m.name) f
    WHERE m.type='table' AND f."table"='users'`).all() as { tbl: string; col: string }[];
  refs.push({ tbl: 'analytics_active', col: 'user_id' });
  for (const { tbl, col } of refs) {
    if (tbl === 'audit_log') continue;
    if (!/^\w+$/.test(tbl) || !/^\w+$/.test(col)) throw new LinkIssue('Unknown account reference.');
    const shared = col === 'user_id' && coalesce.has(tbl) || tbl === 'ai_plans' && col === 'owner_id';
    db.prepare(`UPDATE ${shared ? 'OR IGNORE' : ''} "${tbl}" SET "${col}"=? WHERE "${col}"=?`).run(owner, source);
    if (shared) db.prepare(`DELETE FROM "${tbl}" WHERE "${col}"=?`).run(source);
  }
  if (db.prepare('SELECT 1 FROM audit_log WHERE actor_id=? LIMIT 1').get(source)) {
    // Keep only a disabled actor for the audit FK. The real Google subject, if any,
    // now signs in through google_logins on the surviving account.
    db.prepare(`UPDATE users SET google_sub=?, email='', display_name='', full_name='', school_id=NULL,
      reviewed_version=NULL, google_name='', google_picture='', avatar=NULL, avatar_mime='', avatar_version=0,
      avatar_hidden=1, chat_push=0, now_split=0, now_card=2, session_epoch=session_epoch+1,
      suspended_at=?, suspended_reason='Merged account' WHERE id=?`)
      .run('retired:' + randomUUID(), new Date().toISOString(), source);
  } else {
    db.prepare('DELETE FROM users WHERE id=?').run(source);
  }
}

function read(db: Db, service: Service, owner: string) {
  const row = db.prepare(`SELECT u.school_id,u.google_sub,u.email,u.display_name,u.full_name,u.avatar_version,
    coalesce(nullif(u.email,''),w.signup_email) label, s.name school FROM users u
    LEFT JOIN webgfa_accounts w ON w.user_id=u.id LEFT JOIN schools s ON s.id=u.school_id WHERE u.id=?`).get(owner) as
    { school_id: string | null; google_sub: string; email: string; label: string; school: string | null };
  const personal = service.entity(owner, 'personal');
  const parsed = personalScheduleSchema.safeParse(personal && !personal.deleted ? personal.data : emptyPersonalSchedule());
  if (!parsed.success) throw new LinkIssue('Check your saved schedule before merging.');
  const tasks = db.prepare("SELECT id,version,deleted,json_extract(data,'$.imported') IS NOT NULL AS imported FROM entities WHERE owner_id=? AND kind='task' ORDER BY id")
    .all(owner) as { id: string; version: number; deleted: number; imported: number }[];
  return { ...row, version: personal?.version ?? 0, schedule: parsed.data, tasks };
}

export function mergeWorkspace(db: Db, login: Login, destination: string, confirmation?: string) {
  const transaction = db.transaction(() => {
    const { id, session, signedAt } = login;
    const pair = usablePair(db, id, session, signedAt);
    if (!pair || selectedWorkspace(db, id, session, signedAt) !== destination)
      throw new LinkIssue('Sign in again and choose the account to keep.');
    const source = destination === pair.main ? pair.second : pair.main;
    const service = new Service(db);
    const from = read(db, service, source);
    const into = read(db, service, destination);
    const schoolId = into.school_id ?? from.school_id;
    if (schoolId && db.prepare('SELECT 1 FROM school_bans WHERE school_id=? AND user_id IN (?,?)').get(schoolId, source, destination))
      throw new LinkIssue('A school restriction prevents this merge.');
    for (const [table, column, label] of [
      ['billing_customers','user_id','billing profiles'], ['ai_credentials','user_id','AI keys'],
      ['schoology_connections','user_id','Schoology connections'], ['schedule_feeds','owner_id','schedule feeds'],
    ]) {
      if (db.prepare(`SELECT count(*) FROM ${table} WHERE ${column} IN (?,?) HAVING count(*)=2`).get(source, destination))
        throw new LinkIssue(`Both accounts have ${label}. Resolve this conflict before merging. Neither account changed.`);
    }
    if (db.prepare('SELECT 1 FROM calendar_subscriptions WHERE owner_id IN (?,?) GROUP BY url_hash HAVING count(*)>1').get(source, destination))
      throw new LinkIssue('Both accounts subscribe to the same calendar. Remove one subscription before merging.');
    const digest = createHash('sha256').update(JSON.stringify([pair.linked_at, session, source, destination, from, into]));
    const useSource = !into.version || (!into.school_id && !!from.school_id);
    const schedule = structuredClone(useSource ? from.schedule : into.schedule);
    const other = useSource ? into.schedule : from.schedule;
    const compatible = !from.school_id || !into.school_id || from.school_id === into.school_id;
    const mapping = new Map<string, string>();
    for (const original of other.classes) {
      const entry = { ...original };
      if (!compatible) delete entry.directoryId;
      const match = schedule.classes.find(item => classKey(item) === classKey(entry));
      if (!match) {
        if (schedule.classes.some(item => item.id === entry.id)) entry.id = randomUUID();
        schedule.classes.push(entry);
      }
      mapping.set(original.id, match?.id ?? entry.id);
    }
    if (compatible && schoolId) {
      const school = service.school(schoolId);
      digest.update(JSON.stringify(school.schedule));
      const available = effectiveSchedule(school.schedule, schedule).periods;
      const original = effectiveSchedule(school.schedule, other).periods;
      for (const [period, classId] of Object.entries(other.assignments)) {
        const slot = available.find(item => item.id === period);
        if (!slot || !original.some(item => item.id === period && item.label === slot.label && item.kind === slot.kind)
          || schedule.assignments[period] || schedule.freePeriods?.includes(period)) continue;
        schedule.assignments[period] = mapping.get(classId)!;
      }
      schedule.freePeriods = [...new Set([...(schedule.freePeriods ?? []), ...(other.freePeriods ?? [])])]
        .filter(period => !schedule.assignments[period]);
      for (const day of other.dateOverrides)
        if (!schedule.dateOverrides.some(item => item.date === day.date)) schedule.dateOverrides.push(day);
      for (const day of other.cycleDayOverrides)
        if (!schedule.cycleDayOverrides.some(item => item.cycleDayId === day.cycleDayId)) schedule.cycleDayOverrides.push(day);
    }
    if (!personalScheduleSchema.safeParse(schedule).success || JSON.stringify(schedule).length > 990000)
      throw new LinkIssue('The combined schedule is too large. Both accounts are unchanged.');
    const live = [...from.tasks, ...into.tasks].filter(row => !row.deleted && !row.imported);
    if (live.length > SYNC_LIMITS.liveTasks) throw new LinkIssue('The combined task list is too large. Both accounts are unchanged.');
    const periods = Object.keys(schedule.assignments).length - Object.keys(into.schedule.assignments).length;
    const preview = { token: digest.digest('hex'), from: from.label, into: into.label, school: into.school ?? from.school,
      classes: schedule.classes.length - into.schedule.classes.length, periods, tasks: from.tasks.filter(row => !row.deleted).length };
    if (confirmation === undefined) return preview;
    if (confirmation !== preview.token) throw new LinkIssue('The accounts changed. Review the merge again.');

    // Preserve IDs and history so calendar refreshes, recurrence, study sets,
    // reminders and existing task references continue to work.
    const remap = useSource ? destination : source;
    const changes = [...mapping].filter(([a,b]) => a !== b);
    if (changes.length) {
      const ids = JSON.stringify(Object.fromEntries(changes));
      db.prepare(`UPDATE entities SET data=json_set(data,'$.classId',j.value), version=version+1 FROM json_each(?) j
        WHERE owner_id=? AND kind='task' AND deleted=0 AND json_extract(data,'$.classId')=j.key`).run(ids, remap);
      db.prepare(`INSERT INTO entity_history SELECT owner_id,id,version,json_object('id',id,'kind',kind,'data',json(data),'deleted',json('false'),'version',version)
        FROM entities e WHERE owner_id=? AND kind='task' AND deleted=0 AND NOT EXISTS
        (SELECT 1 FROM entity_history h WHERE h.owner_id=e.owner_id AND h.id=e.id AND h.version=e.version)`).run(remap);
      for (const table of ['schoology_sections','schoology_task_tags'])
        db.prepare(`UPDATE ${table} SET class_id=j.value FROM json_each(?) j WHERE user_id=? AND class_id=j.key`).run(ids, remap);
    }
    // Keep the retired schedule revisions outside the current sync version range.
    db.prepare("UPDATE entity_history SET id=? WHERE owner_id=? AND id='personal'").run('previous_'+randomUUID(), source);
    db.prepare("DELETE FROM entities WHERE owner_id=? AND id='personal'").run(source);
    if (from.version) {
      const version = into.version + 1;
      db.prepare(`INSERT INTO entities VALUES(?,'personal','personal',?,?,0) ON CONFLICT(owner_id,id)
        DO UPDATE SET version=excluded.version,data=excluded.data,deleted=0`).run(destination, version, JSON.stringify(schedule));
      db.prepare("INSERT INTO entity_history VALUES(?,'personal',?,?)").run(destination, version,
        JSON.stringify({ id: 'personal', kind: 'personal', version, data: schedule, deleted: false }));
    }
    db.prepare(`UPDATE users AS d SET display_name=coalesce(nullif(d.display_name,''),s.display_name),
      full_name=coalesce(nullif(d.full_name,''),s.full_name), created_at=min(d.created_at,s.created_at),
      school_id=coalesce(d.school_id,s.school_id), reviewed_version=CASE WHEN d.school_id IS NULL THEN s.reviewed_version ELSE d.reviewed_version END,
      avatar=coalesce(d.avatar,s.avatar), avatar_mime=CASE WHEN d.avatar IS NULL THEN s.avatar_mime ELSE d.avatar_mime END,
      avatar_version=CASE WHEN coalesce(d.avatar,s.avatar) IS NULL THEN 0 ELSE max(d.avatar_version,s.avatar_version)+1 END,
      avatar_hidden=CASE WHEN d.avatar IS NULL AND s.avatar IS NOT NULL AND d.google_picture='' THEN s.avatar_hidden ELSE d.avatar_hidden END,
      session_epoch=d.session_epoch+1 FROM users s WHERE d.id=? AND s.id=?`).run(destination, source);
    if (!from.google_sub.startsWith('webgfa:'))
      db.prepare('INSERT INTO google_logins VALUES(?,?,?)').run(from.google_sub, destination, from.email);
    reassign(db, source, destination);
    return preview;
  });
  try {
    return confirmation === undefined ? transaction.deferred() : transaction.immediate();
  } catch (error) {
    if (error instanceof Error && 'code' in error && String(error.code).startsWith('SQLITE_CONSTRAINT'))
      throw new LinkIssue('Some records conflict. Neither account changed. Contact support before merging.');
    throw error;
  }
}

// Never commit a temporary pair. A conflict restores the proof and both original accounts.
export function mergeVerifiedGoogle(db: Db, current: string, web: WebgfaUser, code: string, email: string) {
  const session = web.session;
  if (!session || !web.emailVerified) throw new LinkIssue('Verify your WebGFA email before merging.');
  return db.transaction(() => {
    const mapping = db.prepare(`SELECT w.signup_email, v.email pending FROM webgfa_accounts w
      LEFT JOIN verified_webgfa_signups v ON v.user_id=w.user_id WHERE w.webgfa_key=? AND w.user_id=?`)
      .get(web.id, current) as { signup_email: string; pending: string | null } | undefined;
    if (!mapping || mapping.signup_email.toLowerCase() !== web.email.toLowerCase()
        || (mapping.pending && mapping.pending.toLowerCase() !== web.email.toLowerCase()))
      throw new LinkIssue('Your WebGFA sign-in or email changed. Reload and check your signup address before merging.');
    pairGoogle(db, current, code, email, session);
    const destination = pairFor(db, current)!.second;
    const aliases = db.prepare('SELECT email,google_sub FROM google_logins WHERE user_id IN (?,?)')
      .all(current, destination) as { email: string; google_sub: string }[];
    if (aliases.some(row => protectedAccount({ ...row, staff: 0 })) ||
        db.prepare('SELECT 1 FROM verified_webgfa_signups WHERE user_id=?').get(destination))
      throw new LinkIssue('Contact support to review the additional sign-ins on these accounts before merging.');
    const profile = db.prepare("SELECT school_id,display_name,full_name FROM users WHERE id=?");
    type Profile = { school_id: string | null; display_name: string; full_name: string };
    const original = profile.get(current) as Profile;
    const google = profile.get(destination) as Profile;
    if (original.school_id && google.school_id && original.school_id !== google.school_id)
      throw new LinkIssue('These accounts belong to different schools. Choose the same school in both accounts first. Neither account changed.');
    const signedAt = web.signedAt ?? 0;
    selectWorkspace(db, current, session, signedAt, destination);
    // Keep the verified Google ID as the canonical sign-in, even if its workspace is blank.
    // Use the populated WebGFA preferences when it is the only account that finished setup.
    if (!google.school_id && (original.school_id || (!google.display_name && !google.full_name && (original.display_name || original.full_name)))) {
      db.prepare(`UPDATE users AS g SET display_name=coalesce(nullif(w.display_name,''),g.display_name),
        full_name=coalesce(nullif(w.full_name,''),g.full_name),
        now_card=w.now_card, now_split=w.now_split, chat_push=w.chat_push,
        avatar=coalesce(w.avatar,g.avatar), avatar_mime=CASE WHEN w.avatar IS NULL THEN g.avatar_mime ELSE w.avatar_mime END, avatar_hidden=w.avatar_hidden
        FROM users w WHERE g.id=? AND w.id=?`).run(destination, current);
    }
    const login = { id: current, session, signedAt };
    const preview = mergeWorkspace(db, login, destination);
    mergeWorkspace(db, login, destination, preview.token);
  }).immediate();
}
