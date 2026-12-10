import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { censorSlurs } from '@/domain/chat-filter';
import { AVAILABILITIES, DEFAULT_STATUS_SETTINGS, STATUS_BETA, availabilitySchema, locationSchema, manualActive, statusRulesSchema,
  type Availability, type FriendStatus, type ManualStatus, type StatusRules, type StatusSettings } from '@/domain/status';
import { currentBetaRegistry, type BetaRegistry } from './beta-registry';
import { betaMembers } from './beta-memberships';
import type { Service } from './service';

/**
 * Status indicators (src/domain/status.ts, beta `status-indicators`). Each student's settings live in `user_status`.
 *
 * Who sees what, enforced here rather than in the UI:
 * - Accepted friends only. Schoolmates, strangers, pending requests and anyone on either side of a block get nothing.
 * - While the feature is a beta, a friend's status is shared only when both the viewer and the friend are in it.
 * - A friend at another school shares their manual status only; their rules mean nothing without a timetable the viewer has.
 * - Invisible shares nothing: while an invisible manual status lasts the friend is left out entirely, and an invisible
 *   rule loses its text.
 * - Custom location text passes the chat slur filter on the way in, like group names (censored, not refused).
 */

type FailCode = 'BAD_REQUEST' | 'FORBIDDEN';
const fail = (code: FailCode, message: string): never => { throw new TRPCError({ code, message }); };

/** The longest a timed manual status may last. "Until tomorrow" is under two days; "Until I change it" has no end. */
export const MANUAL_STATUS_MAX_MS = 7 * 24 * 3_600_000;
export const NOT_IN_STATUS_BETA = 'Status indicators are in a beta you haven’t joined.';

/** Location text as stored: tidied, capped, then with slurs censored. */
const storedLocation = locationSchema.transform(text => censorSlurs(text));
const storedRules = statusRulesSchema.transform(rules => Object.fromEntries(Object.entries(rules).map(([periodId, rule]) =>
  [periodId, { availability: rule.availability, location: rule.availability === 'invisible' ? '' : censorSlurs(rule.location) }])) as StatusRules);

export const statusSettingsSchema = z.object({ auto: z.boolean(), rules: storedRules });
export const manualStatusSchema = z.object({
  availability: availabilitySchema,
  location: storedLocation.default(''),
  until: z.iso.datetime({ offset: true }).nullable(),
});

type Row = { user_id: string; auto: number; rules: string; manual_availability: string | null; manual_location: string; manual_until: string | null };

function parseRules(text: string): StatusRules {
  try {
    const parsed = statusRulesSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : {};
  } catch { return {}; }
}
function settingsOf(row: Row | undefined, now: Date): StatusSettings {
  if (!row) return { ...DEFAULT_STATUS_SETTINGS, rules: {} };
  const availability = (AVAILABILITIES as readonly string[]).includes(row.manual_availability ?? '') ? row.manual_availability as Availability : null;
  const manual: ManualStatus | null = availability ? { availability, location: availability === 'invisible' ? '' : row.manual_location, until: row.manual_until } : null;
  return { auto: row.auto !== 0, rules: parseRules(row.rules), manual: manualActive(manual, now) ? manual : null };
}

export class StatusService {
  /** `readRegistry` is read per call, so creating or removing the beta applies to the next request. */
  constructor(private readonly service: Service, private readonly readRegistry: () => BetaRegistry = () => currentBetaRegistry()) {}
  private get db() { return this.service.db; }

  /** The ids among `userIds` who are in the beta. */
  private members(userIds: string[]): Set<string> {
    return betaMembers(this.db, this.readRegistry(), STATUS_BETA, userIds);
  }
  inBeta(userId: string): boolean { return this.members([userId]).has(userId); }
  private requireBeta(userId: string): void {
    this.service.ready(userId);
    if (!this.inBeta(userId)) fail('FORBIDDEN', NOT_IN_STATUS_BETA);
  }
  private row(userId: string): Row | undefined {
    return this.db.prepare('SELECT * FROM user_status WHERE user_id=?').get(userId) as Row | undefined;
  }
  private ensureRow(userId: string, now: string): void {
    this.db.prepare('INSERT OR IGNORE INTO user_status(user_id, updated_at) VALUES(?, ?)').run(userId, now);
  }

  /** The student's own settings, for their workspace; null outside the beta. An ended manual status reads as none. */
  own(userId: string, now = new Date()): StatusSettings | null {
    return this.inBeta(userId) ? settingsOf(this.row(userId), now) : null;
  }

  /** Account → Status: the automatic switch and the per-period rules, saved whole. */
  saveSettings(userId: string, raw: z.input<typeof statusSettingsSchema>, now = new Date()): StatusSettings {
    this.requireBeta(userId);
    const input = statusSettingsSchema.parse(raw);
    const at = now.toISOString();
    this.db.transaction(() => {
      this.ensureRow(userId, at);
      this.db.prepare('UPDATE user_status SET auto=?, rules=?, updated_at=? WHERE user_id=?').run(input.auto ? 1 : 0, JSON.stringify(input.rules), at, userId);
    }).immediate();
    return settingsOf(this.row(userId), now);
  }

  /** A status set by hand, until `until` (null: until the student changes it). */
  setManual(userId: string, raw: z.input<typeof manualStatusSchema>, now = new Date()): StatusSettings {
    this.requireBeta(userId);
    const input = manualStatusSchema.parse(raw);
    if (input.until !== null) {
      const ends = new Date(input.until).getTime();
      if (ends <= now.getTime()) fail('BAD_REQUEST', 'That time has already passed. Pick another duration.');
      if (ends - now.getTime() > MANUAL_STATUS_MAX_MS) fail('BAD_REQUEST', 'A timed status can last up to a week. Choose “Until I change it” for longer.');
    }
    const at = now.toISOString();
    const until = input.until === null ? null : new Date(input.until).toISOString();
    this.db.transaction(() => {
      this.ensureRow(userId, at);
      this.db.prepare('UPDATE user_status SET manual_availability=?, manual_location=?, manual_until=?, updated_at=? WHERE user_id=?')
        .run(input.availability, input.availability === 'invisible' ? '' : input.location, until, at, userId);
    }).immediate();
    return settingsOf(this.row(userId), now);
  }

  /** Back to the automatic status (or none). */
  clearManual(userId: string, now = new Date()): StatusSettings {
    this.requireBeta(userId);
    this.db.prepare("UPDATE user_status SET manual_availability=NULL, manual_location='', manual_until=NULL, updated_at=? WHERE user_id=?").run(now.toISOString(), userId);
    return settingsOf(this.row(userId), now);
  }

  /**
   * What the viewer may see of each friend's status: accepted friends, nobody blocked either way, and, while gated,
   * both sides in the beta. Friends who share nothing (no row and automatic off, or nothing at another school) are left out.
   */
  forFriends(viewerId: string, now = new Date()): FriendStatus[] {
    if (!this.inBeta(viewerId)) return [];
    const rows = this.db.prepare(`SELECT u.id, u.school_id schoolId, me.school_id mySchool FROM friendships f
      JOIN users u ON u.id = CASE WHEN f.user_low=@viewer THEN f.user_high ELSE f.user_low END
      JOIN users me ON me.id=@viewer
      WHERE f.status='accepted' AND (f.user_low=@viewer OR f.user_high=@viewer)
        AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id=@viewer AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=@viewer))
      ORDER BY u.id`).all({ viewer: viewerId }) as { id: string; schoolId: string | null; mySchool: string | null }[];
    const members = this.members(rows.map(row => row.id));
    const statusRows = new Map((this.db.prepare('SELECT * FROM user_status WHERE user_id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify([...members])) as Row[]).map(row => [row.user_id, row]));
    const shared: FriendStatus[] = [];
    for (const row of rows) {
      if (!members.has(row.id)) continue;
      const settings = settingsOf(statusRows.get(row.id), now);
      const sameSchool = row.mySchool !== null && row.schoolId === row.mySchool;
      // Invisible by hand: the friend is left out altogether, exactly like someone who shares nothing.
      if (settings.manual?.availability === 'invisible') continue;
      const auto = settings.auto && sameSchool;
      // An invisible rule has to stay (or the default for that period would show instead), but it carries no text.
      const rules = auto ? Object.fromEntries(Object.entries(settings.rules).map(([periodId, rule]) => [periodId, rule.availability === 'invisible' ? { availability: rule.availability, location: '' } : rule])) : {};
      if (!auto && !settings.manual) continue;
      shared.push({ id: row.id, auto, rules, manual: settings.manual });
    }
    return shared;
  }
}
