import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { repairTaskDates } from '@/domain/task';

export type Db = Database.Database;
/**
 * True for SQLITE_BUSY and its variants: another connection (the web server or the worker) held the write lock
 * for longer than busy_timeout. The data is fine; the same work can simply run again later. Transactions that
 * may write use `.immediate()`, so they wait for the lock at BEGIN (where busy_timeout applies) instead of
 * failing at once when a read inside a deferred transaction has to become a write.
 */
export function isBusy(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return code.startsWith('SQLITE_BUSY');
}
export function openDatabase(path = process.env.DATABASE_PATH || './data/quasar.sqlite'): Db {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    // Every step runs in one write transaction. The web server and the worker restart together after a deploy, and
    // both open the database: the second opener waits at BEGIN (where busy_timeout applies) and then finds each step
    // already applied, instead of racing a check-then-ALTER ("duplicate column name") or failing when a read has to
    // become a write (SQLITE_BUSY_SNAPSHOT). A failed migration rolls back as a whole and the handle is closed, so
    // getDb() can simply try again on the next request.
    db.transaction(() => migrate(db)).immediate();
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
/** Every step is idempotent, so it is safe to run on each open; openDatabase runs it inside one immediate transaction. */
function migrate(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS schools (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, location TEXT NOT NULL,
      schedule TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      approved INTEGER NOT NULL DEFAULT 0, member_locked INTEGER NOT NULL DEFAULT 0,
      support_locked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS email_challenges (
      id TEXT PRIMARY KEY, recipient TEXT NOT NULL, digest TEXT NOT NULL,
      issued INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS email_challenges_issued ON email_challenges(issued);
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '', full_name TEXT NOT NULL DEFAULT '',
      school_id TEXT REFERENCES schools(id), reviewed_version INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS users_school ON users(school_id);
    CREATE TABLE IF NOT EXISTS mobile_codes (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mobile_sessions (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      digest TEXT PRIMARY KEY, epoch INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS school_revisions (
      school_id TEXT NOT NULL REFERENCES schools(id), version INTEGER NOT NULL,
      schedule TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL,
      PRIMARY KEY(school_id, version)
    );
    CREATE TABLE IF NOT EXISTS entities (
      owner_id TEXT NOT NULL REFERENCES users(id), id TEXT NOT NULL, kind TEXT NOT NULL,
      version INTEGER NOT NULL, data TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner_id, id)
    );
    CREATE TABLE IF NOT EXISTS entity_history (
      owner_id TEXT NOT NULL REFERENCES users(id), id TEXT NOT NULL,
      version INTEGER NOT NULL, entity TEXT NOT NULL, PRIMARY KEY(owner_id, id, version)
    );
    CREATE TABLE IF NOT EXISTS mutation_receipts (
      owner_id TEXT NOT NULL REFERENCES users(id), mutation_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, mutation_id)
    );
    CREATE TABLE IF NOT EXISTS support_requests (
      id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id),
      user_id TEXT NOT NULL REFERENCES users(id), message TEXT NOT NULL,
      created_at TEXT NOT NULL, resolved_at TEXT
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL, school_id TEXT REFERENCES schools(id), detail TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(1, datetime('now'));
  `);
  // Additive phase-2 migration. Existing entity history and offline bases remain intact.
  {
    db.exec(`
      CREATE TABLE IF NOT EXISTS calendar_subscriptions (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL,
        url_encrypted TEXT NOT NULL, url_hash TEXT NOT NULL, time_zone TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1, etag TEXT, last_modified TEXT, cached_feed TEXT,
        last_attempt_at TEXT, last_success_at TEXT, next_refresh_at TEXT NOT NULL,
        last_error TEXT, failure_count INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until TEXT,
        UNIQUE(owner_id,url_hash)
      );
      CREATE INDEX IF NOT EXISTS calendar_due ON calendar_subscriptions(enabled,next_refresh_at);
      CREATE TABLE IF NOT EXISTS calendar_items (
        subscription_id TEXT NOT NULL REFERENCES calendar_subscriptions(id) ON DELETE CASCADE,
        item_key TEXT NOT NULL, entity_id TEXT NOT NULL, source_data TEXT NOT NULL,
        PRIMARY KEY(subscription_id,item_key)
      );
      CREATE TABLE IF NOT EXISTS calendar_conflicts (
        owner_id TEXT NOT NULL REFERENCES users(id), entity_id TEXT NOT NULL,
        subscription_id TEXT NOT NULL REFERENCES calendar_subscriptions(id) ON DELETE CASCADE,
        fields TEXT NOT NULL, incoming TEXT NOT NULL,
        PRIMARY KEY(owner_id,entity_id)
      );
      CREATE TABLE IF NOT EXISTS recurring_successors (
        owner_id TEXT NOT NULL REFERENCES users(id), parent_id TEXT NOT NULL, successor_id TEXT NOT NULL,
        PRIMARY KEY(owner_id,parent_id)
      );
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notification_deliveries (
        owner_id TEXT NOT NULL REFERENCES users(id), entity_id TEXT NOT NULL,
        subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
        reminder_at TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT, updated_at TEXT NOT NULL,
        PRIMARY KEY(owner_id,entity_id,reminder_at,subscription_id)
      );
      INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(2,datetime('now'));
    `);
    const columns = db.pragma('table_info(calendar_subscriptions)') as {name: string}[];
    if (!columns.some(column => column.name === 'cached_feed')) db.exec('ALTER TABLE calendar_subscriptions ADD COLUMN cached_feed TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS school_classes (
      id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id),
      data TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      deleted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS school_classes_school ON school_classes(school_id, deleted);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(3, datetime('now'));
  `);
  // Phase-3 migration: school verification, profiles, friendships, safety controls and schedule voting.
  {
    db.exec(`
      CREATE TABLE IF NOT EXISTS school_verifications (
        user_id TEXT NOT NULL REFERENCES users(id), school_id TEXT NOT NULL REFERENCES schools(id),
        method TEXT NOT NULL, actor_id TEXT REFERENCES users(id), verified_at TEXT NOT NULL,
        PRIMARY KEY(user_id, school_id)
      );
      CREATE TABLE IF NOT EXISTS verification_requests (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), school_id TEXT NOT NULL REFERENCES schools(id),
        proof TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT, decision TEXT, actor_id TEXT REFERENCES users(id)
      );
      CREATE INDEX IF NOT EXISTS verification_requests_open ON verification_requests(resolved_at, created_at);
      CREATE TABLE IF NOT EXISTS friendships (
        user_low TEXT NOT NULL REFERENCES users(id), user_high TEXT NOT NULL REFERENCES users(id),
        requester_id TEXT NOT NULL REFERENCES users(id), status TEXT NOT NULL,
        created_at TEXT NOT NULL, responded_at TEXT,
        PRIMARY KEY(user_low, user_high)
      );
      CREATE INDEX IF NOT EXISTS friendships_high ON friendships(user_high, status);
      CREATE TABLE IF NOT EXISTS blocks (
        blocker_id TEXT NOT NULL REFERENCES users(id), blocked_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL, PRIMARY KEY(blocker_id, blocked_id)
      );
      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL REFERENCES users(id), reported_id TEXT NOT NULL REFERENCES users(id),
        school_id TEXT REFERENCES schools(id), reason TEXT NOT NULL, created_at TEXT NOT NULL,
        resolved_at TEXT, actor_id TEXT REFERENCES users(id), outcome TEXT
      );
      CREATE INDEX IF NOT EXISTS reports_open ON reports(resolved_at, created_at);
      CREATE TABLE IF NOT EXISTS school_bans (
        school_id TEXT NOT NULL REFERENCES schools(id), user_id TEXT NOT NULL REFERENCES users(id),
        actor_id TEXT NOT NULL REFERENCES users(id), reason TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(school_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS schedule_proposals (
        id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id), proposer_id TEXT NOT NULL REFERENCES users(id),
        base_version INTEGER NOT NULL, schedule TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, closed_at TEXT, actor_id TEXT REFERENCES users(id)
      );
      CREATE INDEX IF NOT EXISTS schedule_proposals_school ON schedule_proposals(school_id, status);
      CREATE TABLE IF NOT EXISTS proposal_votes (
        proposal_id TEXT NOT NULL REFERENCES schedule_proposals(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id),
        vote TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(proposal_id, user_id)
      );
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(4, datetime('now'));
    `);
    const schoolColumns = db.pragma('table_info(schools)') as {name: string}[];
    if (!schoolColumns.some(column => column.name === 'email_domains')) db.exec("ALTER TABLE schools ADD COLUMN email_domains TEXT NOT NULL DEFAULT ''");
  }
  // Onboarding migration: remember the Google profile name to prefill the names step, and let
  // support requests come from students who have not joined a school yet.
  {
    const userColumns = db.pragma('table_info(users)') as {name: string}[];
    if (!userColumns.some(column => column.name === 'google_name')) db.exec("ALTER TABLE users ADD COLUMN google_name TEXT NOT NULL DEFAULT ''");
    const requestColumns = db.pragma('table_info(support_requests)') as {name: string; notnull: number}[];
    if (requestColumns.find(column => column.name === 'school_id')?.notnull) {
      db.exec(`
        CREATE TABLE support_requests_next (
          id TEXT PRIMARY KEY, school_id TEXT REFERENCES schools(id),
          user_id TEXT NOT NULL REFERENCES users(id), message TEXT NOT NULL,
          created_at TEXT NOT NULL, resolved_at TEXT
        );
        INSERT INTO support_requests_next SELECT id, school_id, user_id, message, created_at, resolved_at FROM support_requests;
        DROP TABLE support_requests;
        ALTER TABLE support_requests_next RENAME TO support_requests;
      `);
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(5, datetime('now'))");
  }
  // Phase-4 migration: one-to-one chat between accepted friends, messaging pauses, and chat reports.
  // Three steps in order, because the reports indexes need the new columns.
  {
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_threads (
        id TEXT PRIMARY KEY,
        user_low TEXT NOT NULL REFERENCES users(id),
        user_high TEXT NOT NULL REFERENCES users(id),
        revision INTEGER NOT NULL DEFAULT 0,
        last_message_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(user_low, user_high),
        CHECK(user_low < user_high)
      );
      CREATE INDEX IF NOT EXISTS chat_threads_high ON chat_threads(user_high);
      CREATE INDEX IF NOT EXISTS chat_threads_last ON chat_threads(last_message_at);

      CREATE TABLE IF NOT EXISTS chat_members (
        thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        notified_seq INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        first_sent_at TEXT,
        PRIMARY KEY(thread_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members(user_id);
      CREATE INDEX IF NOT EXISTS chat_members_first_sent ON chat_members(user_id, first_sent_at) WHERE first_sent_at IS NOT NULL;

      CREATE TABLE IF NOT EXISTS chat_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL,
        thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
        sender_id TEXT NOT NULL REFERENCES users(id),
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        deleted_at TEXT,
        deleted_by TEXT CHECK (deleted_by IN ('sender','support')),
        revision INTEGER NOT NULL,
        UNIQUE(sender_id, id)
      );
      CREATE INDEX IF NOT EXISTS chat_messages_thread_seq ON chat_messages(thread_id, seq);
      CREATE INDEX IF NOT EXISTS chat_messages_thread_revision ON chat_messages(thread_id, revision);
      CREATE INDEX IF NOT EXISTS chat_messages_sender_time ON chat_messages(sender_id, created_at);
      CREATE INDEX IF NOT EXISTS chat_messages_created ON chat_messages(created_at);
      CREATE INDEX IF NOT EXISTS chat_messages_deleted ON chat_messages(deleted_at) WHERE deleted_at IS NOT NULL;

      CREATE TABLE IF NOT EXISTS chat_pauses (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        until TEXT,
        actor_id TEXT NOT NULL REFERENCES users(id),
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const reportColumns = db.pragma('table_info(reports)') as {name: string}[];
    // No foreign key on thread_id on purpose: pruning a thread must not be blocked by an old report.
    if (!reportColumns.some(column => column.name === 'thread_id')) db.exec('ALTER TABLE reports ADD COLUMN thread_id TEXT');
    // Frozen JSON snapshot; NULL for profile reports and after the 180-day purge.
    if (!reportColumns.some(column => column.name === 'evidence')) db.exec('ALTER TABLE reports ADD COLUMN evidence TEXT');
    // 'danger' | 'bullying' | 'sexual' | 'spam' | 'other'; NULL for phase-3 profile reports.
    if (!reportColumns.some(column => column.name === 'category')) db.exec('ALTER TABLE reports ADD COLUMN category TEXT');
    const userColumns = db.pragma('table_info(users)') as {name: string}[];
    if (!userColumns.some(column => column.name === 'chat_push')) db.exec('ALTER TABLE users ADD COLUMN chat_push INTEGER NOT NULL DEFAULT 1');
    db.exec(`
      CREATE INDEX IF NOT EXISTS reports_thread ON reports(reporter_id, thread_id, resolved_at);
      CREATE INDEX IF NOT EXISTS reports_reported ON reports(reported_id, resolved_at);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(6, datetime('now'));
    `);
  }
  // Global chat migration: one room every member with names can read and post in, owner-moderated.
  db.exec(`
    CREATE TABLE IF NOT EXISTS global_chat (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL DEFAULT 0,
      last_message_at TEXT
    );
    INSERT OR IGNORE INTO global_chat(id, revision) VALUES(1, 0);

    CREATE TABLE IF NOT EXISTS global_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL,
      sender_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      edited_at TEXT,
      deleted_at TEXT,
      deleted_by TEXT CHECK (deleted_by IN ('sender','owner')),
      reason TEXT,
      revision INTEGER NOT NULL,
      UNIQUE(sender_id, id)
    );
    CREATE INDEX IF NOT EXISTS global_messages_revision ON global_messages(revision);
    CREATE INDEX IF NOT EXISTS global_messages_sender_time ON global_messages(sender_id, created_at);
    CREATE INDEX IF NOT EXISTS global_messages_created ON global_messages(created_at);

    CREATE TABLE IF NOT EXISTS global_members (
      user_id TEXT PRIMARY KEY REFERENCES users(id),
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      notified_seq INTEGER NOT NULL DEFAULT 0,
      muted INTEGER NOT NULL DEFAULT 0
    );
  `);
  // The owner's reason for an edit or removal, shown to everyone under the message.
  const globalColumns = db.pragma('table_info(global_messages)') as {name: string}[];
  if (!globalColumns.some(column => column.name === 'reason')) db.exec('ALTER TABLE global_messages ADD COLUMN reason TEXT');
  const memberColumns = db.pragma('table_info(global_members)') as {name: string}[];
  if (!memberColumns.some(column => column.name === 'notified_seq')) db.exec('ALTER TABLE global_members ADD COLUMN notified_seq INTEGER NOT NULL DEFAULT 0');
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(7, datetime('now'))");
  // Global message IDs are unique across the room, not only per sender: owner Remove and Edit address a
  // message by ID, so another member must never be able to post under an ID already in use. Rows that
  // reused an ID before this index existed keep the oldest row's ID; later copies get a fresh UUID.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='global_messages_id'").get()) {
    db.exec(`UPDATE global_messages SET id = lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2)
        || '-' || substr('89ab', 1 + abs(random()) % 4, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
      WHERE seq NOT IN (SELECT min(seq) FROM global_messages GROUP BY id);
      CREATE UNIQUE INDEX IF NOT EXISTS global_messages_id ON global_messages(id);`);
  }
  // Sync quotas count an account's receipts from the last day.
  db.exec('CREATE INDEX IF NOT EXISTS mutation_receipts_owner_time ON mutation_receipts(owner_id, created_at)');
  // Migration 8: audit_log only grows, so the per-account rate limits (school creation, schedule scans, calendar
  // additions) and the report history counts (removals and pauses of one student) need indexes rather than full scans.
  // The history counts filter by action first, which leaves only the rare owner actions for json_extract; an index on
  // the extracted value is avoided because it would make any insert with a non-JSON detail fail. Deleting a push
  // subscription cascades to its deliveries, where subscription_id is the last primary-key column.
  db.exec(`
    CREATE INDEX IF NOT EXISTS audit_log_actor ON audit_log(actor_id, action, created_at);
    CREATE INDEX IF NOT EXISTS audit_log_action ON audit_log(action, created_at);
    CREATE INDEX IF NOT EXISTS notification_deliveries_subscription ON notification_deliveries(subscription_id);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(8, datetime('now'));
  `);
  // Migration 9: the worker prunes notification_deliveries every minute by time (reminder and support rows by
  // reminder_at, chat rows by entity_id and updated_at). entity_id is not the leading primary-key column, so without
  // these each prune scanned the whole table.
  db.exec(`
    CREATE INDEX IF NOT EXISTS notification_deliveries_reminder_at ON notification_deliveries(reminder_at);
    CREATE INDEX IF NOT EXISTS notification_deliveries_entity_updated ON notification_deliveries(entity_id, updated_at);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(9, datetime('now'));
  `);
  // Migration 10: every friend request counts the sender's pending requests (requester_id, status), and the chat and
  // support push jobs look up each recipient's browsers every minute (owner_id). Neither column led an index.
  db.exec(`
    CREATE INDEX IF NOT EXISTS friendships_requester ON friendships(requester_id, status);
    CREATE INDEX IF NOT EXISTS push_subscriptions_owner ON push_subscriptions(owner_id, created_at);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(10, datetime('now'));
  `);
  // Migration 11: task dates were narrowed to the schedule's 1900-2199 range, but older builds let a typed year such
  // as 0002 or 2300 be saved. Such a task fails taskSchema, so it would be hidden everywhere and could not be edited.
  // repairTaskDates drops the out-of-range dates; the repair is a new version with a history row, so devices pick it
  // up on their next sync and three-way merges still find the old version as a base.
  // Migration 13 is the same repair run again: it now also drops a calendar import's end date after 2199 (an event
  // ending, or a VTODO due, past it), which the first version left in place, so databases that recorded 11 before
  // that repair it too. A fresh database runs the repair once and records both.
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=13').get()) {
    const rows = db.prepare("SELECT owner_id, id, version, data FROM entities WHERE kind='task' AND deleted=0").all() as { owner_id: string; id: string; version: number; data: string }[];
    const update = db.prepare('UPDATE entities SET version=?, data=? WHERE owner_id=? AND id=?');
    const history = db.prepare('INSERT INTO entity_history VALUES(?,?,?,?)');
    for (const row of rows) {
      let repaired;
      try { repaired = repairTaskDates(JSON.parse(row.data)); } catch { continue; }
      if (!repaired) continue;
      const version = row.version + 1;
      update.run(version, JSON.stringify(repaired), row.owner_id, row.id);
      history.run(row.owner_id, row.id, version, JSON.stringify({ id: row.id, kind: 'task', version, data: repaired, deleted: false }));
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(11, datetime('now')), (13, datetime('now'))");
  }
  // Migration 12: each proposal keeps the counted votes and the threshold from its last tally, so a closed proposal goes
  // on showing the result that decided it after voters leave or the school grows (open proposals count current
  // verified members live). Proposals that closed before this have NULL here and show their raw vote counts and the
  // live threshold, as they always did. Each column is added only if missing, so a database that recorded 12 before
  // tally_threshold existed gains it too.
  const proposalColumns = db.pragma('table_info(schedule_proposals)') as {name: string}[];
  if (!proposalColumns.some(column => column.name === 'tally_for')) db.exec('ALTER TABLE schedule_proposals ADD COLUMN tally_for INTEGER');
  if (!proposalColumns.some(column => column.name === 'tally_against')) db.exec('ALTER TABLE schedule_proposals ADD COLUMN tally_against INTEGER');
  if (!proposalColumns.some(column => column.name === 'tally_threshold')) db.exec('ALTER TABLE schedule_proposals ADD COLUMN tally_threshold INTEGER');
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(12, datetime('now'))");
  // Migration 14: the school's lunch menu. `menu_source` is the Nutrislice menu the school follows as JSON
  // (src/server/menu.ts, MenuSource) or '' for none; menu_weeks caches one fetched week per school so every
  // student opening Today does not fetch the menu provider again (rows are refreshed after MENU_CACHE_MS and
  // pruned once the week is two months old).
  const menuColumns = db.pragma('table_info(schools)') as {name: string}[];
  if (!menuColumns.some(column => column.name === 'menu_source')) db.exec("ALTER TABLE schools ADD COLUMN menu_source TEXT NOT NULL DEFAULT ''");
  db.exec(`
    CREATE TABLE IF NOT EXISTS menu_weeks (
      school_id TEXT NOT NULL REFERENCES schools(id), week_start TEXT NOT NULL,
      source TEXT NOT NULL, days TEXT NOT NULL, fetched_at TEXT NOT NULL,
      PRIMARY KEY(school_id, week_start)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(14, datetime('now'));
  `);
  // Migration 15: the owner's user console (src/server/support.ts). `session_epoch` is copied into each session token
  // at sign-in and compared on every request (getAuth in src/server/auth.ts), so raising it signs the account out
  // everywhere; `suspended_at` refuses the account until support lifts it. Owner actions record the request's
  // address and browser in audit_log (`ip`, `user_agent`) so a session used from somewhere unexpected stands out.
  const accountColumns = db.pragma('table_info(users)') as {name: string}[];
  if (!accountColumns.some(column => column.name === 'session_epoch')) db.exec('ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0');
  if (!accountColumns.some(column => column.name === 'suspended_at')) db.exec('ALTER TABLE users ADD COLUMN suspended_at TEXT');
  if (!accountColumns.some(column => column.name === 'suspended_reason')) db.exec('ALTER TABLE users ADD COLUMN suspended_reason TEXT');
  const auditColumns = db.pragma('table_info(audit_log)') as {name: string}[];
  if (!auditColumns.some(column => column.name === 'ip')) db.exec('ALTER TABLE audit_log ADD COLUMN ip TEXT');
  if (!auditColumns.some(column => column.name === 'user_agent')) db.exec('ALTER TABLE audit_log ADD COLUMN user_agent TEXT');
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(15, datetime('now'))");
  // Migration 16: audit_log is append-only. Nothing in the app updates or deletes it (the rate limits only count
  // rows), so a bug or a future owner tool cannot quietly rewrite history. Someone with the database file can still
  // drop the triggers; the server log's copy of each owner action (Service.audit) is the tamper evidence for that.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(16, datetime('now'));
  `);
  // Migration 17 (docs/CHAT.md §12-§14): profile pictures, friend groups, read and delivery markers, typing
  // signals, appeals against sanctions and group reports.
  // - users: the Google profile picture URL saved at sign-in, an uploaded picture (a small JPEG or WebP blob), its
  //   version (cache-busts the avatar URL) and whether the student chose initials over any picture.
  // - chat_members: how far the other person's device has fetched (delivered_seq) and a typing signal's expiry.
  // - chat_groups, chat_group_members, chat_group_messages: friend groups, mirroring the one-to-one tables.
  // - reports.group_id: a report of a group message (no foreign key, like thread_id: pruning must not be blocked).
  // - support_requests.kind: '' for the existing requests and feedback; 'appeal:pause' and 'appeal:ban' for appeals.
  {
    const userColumns = db.pragma('table_info(users)') as {name: string}[];
    if (!userColumns.some(column => column.name === 'google_picture')) db.exec("ALTER TABLE users ADD COLUMN google_picture TEXT NOT NULL DEFAULT ''");
    if (!userColumns.some(column => column.name === 'avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar BLOB');
    if (!userColumns.some(column => column.name === 'avatar_mime')) db.exec("ALTER TABLE users ADD COLUMN avatar_mime TEXT NOT NULL DEFAULT ''");
    if (!userColumns.some(column => column.name === 'avatar_version')) db.exec('ALTER TABLE users ADD COLUMN avatar_version INTEGER NOT NULL DEFAULT 0');
    if (!userColumns.some(column => column.name === 'avatar_hidden')) db.exec('ALTER TABLE users ADD COLUMN avatar_hidden INTEGER NOT NULL DEFAULT 0');
    const memberColumns = db.pragma('table_info(chat_members)') as {name: string}[];
    if (!memberColumns.some(column => column.name === 'delivered_seq')) db.exec('ALTER TABLE chat_members ADD COLUMN delivered_seq INTEGER NOT NULL DEFAULT 0');
    if (!memberColumns.some(column => column.name === 'typing_until')) db.exec('ALTER TABLE chat_members ADD COLUMN typing_until TEXT');
    const reportColumns = db.pragma('table_info(reports)') as {name: string}[];
    if (!reportColumns.some(column => column.name === 'group_id')) db.exec('ALTER TABLE reports ADD COLUMN group_id TEXT');
    const requestColumns = db.pragma('table_info(support_requests)') as {name: string}[];
    if (!requestColumns.some(column => column.name === 'kind')) db.exec("ALTER TABLE support_requests ADD COLUMN kind TEXT NOT NULL DEFAULT ''");
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        creator_id TEXT NOT NULL REFERENCES users(id),
        revision INTEGER NOT NULL DEFAULT 0,
        last_message_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chat_groups_creator ON chat_groups(creator_id, created_at);
      CREATE INDEX IF NOT EXISTS chat_groups_last ON chat_groups(last_message_at);

      CREATE TABLE IF NOT EXISTS chat_group_members (
        group_id TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        role TEXT NOT NULL CHECK (role IN ('admin','member')),
        joined_at TEXT NOT NULL,
        left_at TEXT,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        delivered_seq INTEGER NOT NULL DEFAULT 0,
        notified_seq INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        typing_until TEXT,
        PRIMARY KEY(group_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS chat_group_members_user ON chat_group_members(user_id, left_at);

      CREATE TABLE IF NOT EXISTS chat_group_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        group_id TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
        sender_id TEXT NOT NULL REFERENCES users(id),
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        deleted_at TEXT,
        deleted_by TEXT CHECK (deleted_by IN ('sender','admin','support')),
        revision INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chat_group_messages_group_seq ON chat_group_messages(group_id, seq);
      CREATE INDEX IF NOT EXISTS chat_group_messages_group_revision ON chat_group_messages(group_id, revision);
      CREATE INDEX IF NOT EXISTS chat_group_messages_sender_time ON chat_group_messages(sender_id, created_at);
      CREATE INDEX IF NOT EXISTS chat_group_messages_created ON chat_group_messages(created_at);
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(17, datetime('now'));
    `);
  }
  // Migration 18: a class-schedule feed per account (src/server/schedule-feed.ts), such as Veracross "Class
  // Schedules", that fills the student's class blocks once a day. `state` is what the last sync wrote (ImportState in
  // src/domain/schedule-import.ts) and `summary` what it did, both JSON. The URL is encrypted like calendar feeds.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schedule_feeds (
      owner_id TEXT PRIMARY KEY REFERENCES users(id), source TEXT NOT NULL, url_encrypted TEXT NOT NULL,
      state TEXT, summary TEXT, created_at TEXT NOT NULL, last_attempt_at TEXT, last_success_at TEXT,
      next_refresh_at TEXT NOT NULL, last_error TEXT, failure_count INTEGER NOT NULL DEFAULT 0, lease_until TEXT, lease_token TEXT
    );
    CREATE INDEX IF NOT EXISTS schedule_feeds_due ON schedule_feeds(next_refresh_at);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(18, datetime('now'));
  `);
  // lease_token fences a sync's writes (src/server/schedule-feed.ts): added after the table first shipped to a dev database.
  if (!(db.pragma('table_info(schedule_feeds)') as {name: string}[]).some(column => column.name === 'lease_token')) db.exec('ALTER TABLE schedule_feeds ADD COLUMN lease_token TEXT');
  // Migration 19: owner-controlled global mod policy survives reloads and server restarts.
  db.exec(`
    CREATE TABLE IF NOT EXISTS mod_overrides (
      mod TEXT PRIMARY KEY CHECK(mod IN ('rgb','attention','backwards','shy')),
      state TEXT NOT NULL CHECK(state IN ('default','on','off')),
      updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES users(id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(19, datetime('now'));
  `);
  // Migration 20: policies target individual accounts. Old global decisions do not apply to any account.
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_mod_overrides (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mod TEXT NOT NULL CHECK(mod IN ('rgb','attention','backwards','shy','spin')),
      state TEXT NOT NULL CHECK(state IN ('default','on','off')),
      updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(user_id, mod)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(20, datetime('now'));
  `);
  // Migration 21: the Spin mod joins the account policy. SQLite cannot widen a CHECK in place, so a table created
  // before 'spin' existed is rebuilt around its rows; a fresh database already has the wider constraint.
  const policySql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='user_mod_overrides'").get() as { sql: string }).sql;
  if (!policySql.includes("'spin'")) {
    db.exec(`
      CREATE TABLE user_mod_overrides_next (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        mod TEXT NOT NULL CHECK(mod IN ('rgb','attention','backwards','shy','spin')),
        state TEXT NOT NULL CHECK(state IN ('default','on','off')),
        updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY(user_id, mod)
      );
      INSERT INTO user_mod_overrides_next SELECT user_id, mod, state, updated_at, updated_by FROM user_mod_overrides;
      DROP TABLE user_mod_overrides;
      ALTER TABLE user_mod_overrides_next RENAME TO user_mod_overrides;
    `);
  }
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(21, datetime('now'))");

  // Migration 22: replies and tapbacks for all three chat kinds (docs/CHAT.md §15).
  for (const [messages, reactions, parent, key] of [
    ['chat_messages', 'chat_reactions', 'chat_threads', 'thread_id'],
    ['chat_group_messages', 'chat_group_reactions', 'chat_groups', 'group_id'],
    ['global_messages', 'global_reactions', 'global_chat', null],
  ] as const) {
    if (!(db.pragma(`table_info(${messages})`) as { name: string }[]).some(column => column.name === 'reply_to_seq')) {
      db.exec(`ALTER TABLE ${messages} ADD COLUMN reply_to_seq INTEGER`);
    }
    const scope = key ? `id=OLD.${key}` : 'id=1';
    const sameThread = key ? `AND ${key}=OLD.${key}` : '';
    db.exec(`
      CREATE INDEX IF NOT EXISTS ${messages}_reply ON ${messages}(reply_to_seq);
      CREATE TABLE IF NOT EXISTS ${reactions} (
        message_seq INTEGER NOT NULL REFERENCES ${messages}(seq) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        emoji TEXT NOT NULL CHECK(emoji IN ('❤️','👍','👎','😂','‼️','❓')),
        PRIMARY KEY(message_seq, user_id)
      );
      CREATE TRIGGER IF NOT EXISTS ${messages}_reply_changed AFTER UPDATE OF body, deleted_at ON ${messages}
      WHEN NEW.body<>OLD.body OR NEW.deleted_at IS NOT OLD.deleted_at BEGIN
        UPDATE ${messages} SET revision=max(revision, NEW.revision) WHERE reply_to_seq=NEW.seq ${sameThread};
      END;
      CREATE TRIGGER IF NOT EXISTS ${messages}_reply_removed AFTER DELETE ON ${messages}
      WHEN EXISTS(SELECT 1 FROM ${messages} WHERE reply_to_seq=OLD.seq ${sameThread})
        AND EXISTS(SELECT 1 FROM ${parent} WHERE ${scope}) BEGIN
        UPDATE ${parent} SET revision=revision+1 WHERE ${scope};
        UPDATE ${messages} SET revision=(SELECT revision FROM ${parent} WHERE ${scope})
          WHERE reply_to_seq=OLD.seq ${sameThread};
      END;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_reaction_changes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_reaction_changes_user_time ON chat_reaction_changes(user_id, created_at);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(22, datetime('now'));
  `);

  // Migration 23: durable visibility reset thresholds, shared by every tab and server process. Migration 29 widened the
  // kinds to 'school'. SQLite cannot widen a CHECK in place, so an older table is rebuilt around its rows; the block
  // triggers that write to it are dropped first and recreated just below.
  const resetsTable = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='chat_visibility_resets'").get() as { sql: string } | undefined;
  if (resetsTable && !resetsTable.sql.includes("'school'")) {
    db.exec(`
      DROP TRIGGER IF EXISTS blocks_chat_insert;
      DROP TRIGGER IF EXISTS blocks_chat_delete;
      CREATE TABLE chat_visibility_resets_next (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('global','group','school')),
        scope TEXT NOT NULL,
        revision INTEGER NOT NULL,
        PRIMARY KEY(user_id, kind, scope)
      );
      INSERT INTO chat_visibility_resets_next SELECT user_id, kind, scope, revision FROM chat_visibility_resets;
      DROP TABLE chat_visibility_resets;
      ALTER TABLE chat_visibility_resets_next RENAME TO chat_visibility_resets;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_visibility_resets (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('global','group','school')),
      scope TEXT NOT NULL,
      revision INTEGER NOT NULL,
      PRIMARY KEY(user_id, kind, scope)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(23, datetime('now'));
  `);
  for (const [operation, row] of [['INSERT', 'NEW'], ['DELETE', 'OLD']] as const) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS blocks_chat_${operation.toLowerCase()} AFTER ${operation} ON blocks BEGIN
      UPDATE global_chat SET revision=revision+1 WHERE id=1;
      INSERT INTO chat_visibility_resets(user_id,kind,scope,revision)
        VALUES(${row}.blocker_id,'global','global',(SELECT revision FROM global_chat WHERE id=1))
        ON CONFLICT(user_id,kind,scope) DO UPDATE SET revision=excluded.revision;
      UPDATE global_messages SET revision=(SELECT revision FROM global_chat WHERE id=1)
        WHERE sender_id=${row}.blocked_id OR reply_to_seq IN (SELECT seq FROM global_messages WHERE sender_id=${row}.blocked_id);
      UPDATE chat_groups SET revision=revision+1 WHERE id IN
        (SELECT group_id FROM chat_group_members WHERE user_id=${row}.blocker_id AND left_at IS NULL);
      INSERT INTO chat_visibility_resets(user_id,kind,scope,revision)
        SELECT ${row}.blocker_id,'group',g.id,g.revision FROM chat_groups g
          JOIN chat_group_members m ON m.group_id=g.id WHERE m.user_id=${row}.blocker_id AND m.left_at IS NULL
        ON CONFLICT(user_id,kind,scope) DO UPDATE SET revision=excluded.revision;
      UPDATE chat_group_messages SET revision=(SELECT revision FROM chat_groups WHERE id=group_id)
        WHERE group_id IN (SELECT group_id FROM chat_group_members WHERE user_id=${row}.blocker_id AND left_at IS NULL)
          AND (sender_id=${row}.blocked_id OR reply_to_seq IN (SELECT seq FROM chat_group_messages WHERE sender_id=${row}.blocked_id));
    END`);
  }

  // Migration 24: betas (src/server/betas.ts). A member who types a beta's code joins it, and code behind
  // useBeta()/<Beta> turns on for them. Leaving needs no code. (Migration 25 moved the betas themselves out of the
  // database.) Beta feedback is a support request of kind 'beta:<key>' whose
  // `detail` is the diagnostics JSON the member saw before sending.
  if (!(db.pragma('table_info(support_requests)') as {name: string}[]).some(column => column.name === 'detail')) db.exec('ALTER TABLE support_requests ADD COLUMN detail TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS betas (
      key TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      code_hash TEXT NOT NULL UNIQUE, open INTEGER NOT NULL DEFAULT 1, max_members INTEGER,
      created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS beta_members (
      beta_key TEXT NOT NULL REFERENCES betas(key) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL,
      PRIMARY KEY(beta_key, user_id)
    );
    CREATE INDEX IF NOT EXISTS beta_members_user ON beta_members(user_id);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(24, datetime('now'));
  `);

  // Migration 25: betas are defined in the beta list beside the database (src/server/beta-registry.ts), not in a
  // table. beta_members is rebuilt without its foreign key to betas (members of a beta no longer in the list are
  // ignored), and the betas table is dropped. No beta was created in production before this.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='betas'").get()) {
    db.exec(`
      CREATE TABLE beta_members_next (
        beta_key TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        joined_at TEXT NOT NULL,
        PRIMARY KEY(beta_key, user_id)
      );
      INSERT INTO beta_members_next SELECT beta_key, user_id, joined_at FROM beta_members;
      DROP TABLE beta_members;
      DROP TABLE betas;
      ALTER TABLE beta_members_next RENAME TO beta_members;
      CREATE INDEX IF NOT EXISTS beta_members_user ON beta_members(user_id);
    `);
  }
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(25, datetime('now'))");

  db.exec(`CREATE TRIGGER IF NOT EXISTS disconnect_mobile AFTER DELETE ON beta_members
    WHEN OLD.beta_key='mobile-app' BEGIN
      DELETE FROM mobile_codes WHERE user_id=OLD.user_id;
      DELETE FROM mobile_sessions WHERE user_id=OLD.user_id;
    END`);

  // Migration 26: AI task helpers (src/server/ai.ts). A member's own API key, encrypted like calendar feed URLs
  // (with its own derived key), and the PKCE state of a "Connect OpenRouter" that has started but not come back.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_credentials (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL, model TEXT NOT NULL, key_encrypted TEXT NOT NULL, key_hint TEXT NOT NULL,
      via TEXT NOT NULL CHECK(via IN ('key','openrouter')), created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_oauth_states (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      state TEXT NOT NULL, verifier TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(26, datetime('now'));
  `);

  // Check the columns too: an earlier deployment may have recorded this version already.
  for (const table of ['chat_messages', 'chat_group_messages', 'global_messages']) {
    if (!(db.pragma(`table_info(${table})`) as { name: string }[]).some(column => column.name === 'image')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN image TEXT`);
    }
  }
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(26, datetime('now'))");

  // Migration 27: calendar-link guides (src/server/setup-guides.ts). `feed_platforms` is the school's comma-separated
  // platforms, '' when support has not picked any. A feed_guides row with school_id '' rewrites a platform's guide for
  // every school; one with a school id rewrites it for that school only. Screenshots live in feed_guide_images.
  if (!(db.pragma('table_info(schools)') as { name: string }[]).some(column => column.name === 'feed_platforms')) {
    db.exec("ALTER TABLE schools ADD COLUMN feed_platforms TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS feed_guides (
      school_id TEXT NOT NULL, platform TEXT NOT NULL, guide TEXT NOT NULL,
      updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(school_id, platform)
    );
    CREATE TABLE IF NOT EXISTS feed_guide_images (
      id TEXT PRIMARY KEY, image BLOB NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES users(id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(27, datetime('now'));
  `);

  // Migration 28: class-schedule guides (src/server/setup-guides.ts), stored like migration 27's calendar guides and
  // sharing its screenshots. Only adds, so a build from before it still runs on a database that has it.
  if (!(db.pragma('table_info(schools)') as { name: string }[]).some(column => column.name === 'schedule_platforms')) {
    db.exec("ALTER TABLE schools ADD COLUMN schedule_platforms TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS schedule_guides (
      school_id TEXT NOT NULL, platform TEXT NOT NULL, guide TEXT NOT NULL,
      updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(school_id, platform)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(28, datetime('now'));
  `);

  // Migration 29: staff grants (src/server/staff.ts). The owner is never a row here;
  // it stays OWNER_EMAIL. Every message table also keeps what moderation needs to show text to the tiers that may read
  // it (src/domain/staff.ts): `original` is the text as sent when the slur filter changed it (the owner reads it),
  // `deleted_rank` the moderation rank of whoever removed the message (null for a member), and in Global chat
  // `edited_from` the sender's text before the first edit and `edited_rank` the highest rank that edited it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_roles (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('administrator','moderator','support','schedule-editor')),
      granted_at TEXT NOT NULL
    );
  `);
  // Rebuild the CHECK once, retaining pinned schools from the first role beta and global grants from older builds.
  const staffDefinition = db.prepare("SELECT sql FROM sqlite_schema WHERE name='staff_roles'").pluck().get() as string;
  if (!staffDefinition.includes("'school-support'")) {
    const hasScope = (db.pragma('table_info(staff_roles)') as { name: string }[]).some(column => column.name === 'school_id');
    db.exec(`
      CREATE TABLE staff_roles_next (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('administrator','moderator','support','schedule-editor','school-manager','chat-moderation','school-support','school-chat-moderation')),
        granted_at TEXT NOT NULL,
        school_id TEXT REFERENCES schools(id) ON DELETE CASCADE,
        CHECK ((role IN ('school-manager','school-support','school-chat-moderation')) = (school_id IS NOT NULL))
      );
      INSERT INTO staff_roles_next(user_id,role,granted_at,school_id) SELECT user_id,role,granted_at,${hasScope ? 'school_id' : 'NULL'} FROM staff_roles;
      DROP TABLE staff_roles;
      ALTER TABLE staff_roles_next RENAME TO staff_roles;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_role_blacklist (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('administrator','moderator','support','schedule-editor','school-manager','chat-moderation')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id,role)
    );
  `);
  // Older server and CLI builds share this database. Enforce owner blocks for their writes too.
  for (const operation of ['INSERT', 'UPDATE']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS staff_role_block_${operation.toLowerCase()} BEFORE ${operation} ON staff_roles
      WHEN EXISTS (SELECT 1 FROM staff_role_blacklist WHERE user_id=NEW.user_id AND role=
        CASE NEW.role WHEN 'school-support' THEN 'support' WHEN 'school-chat-moderation' THEN 'chat-moderation' ELSE NEW.role END)
      BEGIN SELECT RAISE(ABORT, 'The owner blocked this role for this account.'); END;`);
  }
  const addColumn = (table: string, column: string, type = 'TEXT') => {
    if (!(db.pragma(`table_info(${table})`) as { name: string }[]).some(existing => existing.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  for (const table of ['chat_messages', 'chat_group_messages', 'global_messages']) {
    addColumn(table, 'original');
    addColumn(table, 'deleted_rank');
  }
  addColumn('global_messages', 'edited_from');
  addColumn('global_messages', 'edited_rank');
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(29, datetime('now'))");

  // Three branches each numbered their first migration 29 (staff roles above, Plus billing below, Schoology after 34).
  // Every block is IF NOT EXISTS and runs on each boot, so sharing the number only affects schema_migrations bookkeeping.
  // Migration 29: Quasar AI Plus billing (src/server/billing.ts). The Stripe customer of each account, the
  // subscriptions Stripe's webhooks reported (`event_created` keeps an older event from undoing a newer one), and the
  // webhook event IDs already handled, since Stripe may send an event more than once.
  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_customers (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      customer_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS billing_subscriptions (
      subscription_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      customer_id TEXT NOT NULL, price_id TEXT, status TEXT NOT NULL, current_period_end TEXT,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0, event_created INTEGER NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS billing_subscriptions_user ON billing_subscriptions(user_id);
    CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, type TEXT NOT NULL, received_at TEXT NOT NULL);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(29, datetime('now'));
  `);

  // Migration 30: what the AI said each task is (a test, a quiz or neither) for Upcoming tests and quizzes. Keyed by
  // a hash of the title and notes it saw, so an edited task is checked again. Kept here, not on the task, because
  // older app versions reject task fields they don't know.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_task_kinds (
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, task_id TEXT NOT NULL,
      content_hash TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('test','quiz','none')), classified_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, task_id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(30, datetime('now'));
  `);

  // Migration 31: merged duplicate tasks (src/server/merges.ts). Each merge keeps the tasks as they were (JSON entities)
  // so Undo can put them back; pairs the student said are not duplicates (or un-merged) are never merged by the AI
  // again; and the AI's duplicate check remembers which tasks it has seen, so an unchanged list costs nothing.
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_merges (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('ai','manual')), reason TEXT NOT NULL DEFAULT '',
      kept_id TEXT NOT NULL, kept_before TEXT NOT NULL, kept_version INTEGER NOT NULL, removed TEXT NOT NULL,
      created_at TEXT NOT NULL, undone_at TEXT
    );
    CREATE INDEX IF NOT EXISTS task_merges_owner ON task_merges(owner_id, created_at);
    CREATE TABLE IF NOT EXISTS task_not_duplicates (
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, first_id TEXT NOT NULL, second_id TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, first_id, second_id)
    );
    CREATE TABLE IF NOT EXISTS ai_duplicate_checks (
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, task_id TEXT NOT NULL, content_hash TEXT NOT NULL,
      PRIMARY KEY(owner_id, task_id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(31, datetime('now'));
  `);

  // Migration 32: Plan my week and time estimates (src/server/plan.ts). A member's plan is a set of study blocks, each
  // in a free period or after school and linked to a task, which the student marks done or skips. Estimates are kept
  // per task with a hash of the title and notes the AI saw, like ai_task_kinds, so an unchanged task isn't asked again.
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_plans (
      owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, start_date TEXT NOT NULL, end_date TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_plan_blocks (
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
      date TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, slot_kind TEXT NOT NULL CHECK(slot_kind IN ('free','after')), slot_label TEXT NOT NULL,
      task_id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('review','work')), minutes INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','done','skipped')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, id)
    );
    CREATE INDEX IF NOT EXISTS ai_plan_blocks_owner_date ON ai_plan_blocks(owner_id, date);
    CREATE TABLE IF NOT EXISTS ai_task_estimates (
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, task_id TEXT NOT NULL,
      content_hash TEXT NOT NULL, minutes INTEGER NOT NULL, estimated_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, task_id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(32, datetime('now'));
  `);

  // Migration 33: study sets (src/server/study.ts), flashcards and a practice quiz the AI made for one test or quiz
  // task. One set per task; `data` is the cards and questions as JSON, `material` the text the student pasted (so
  // Regenerate doesn't need it again; photos are never kept), and `progress` the cards marked "got it" and the last score.
  db.exec(`
    CREATE TABLE IF NOT EXISTS study_sets (
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, task_id TEXT NOT NULL,
      data TEXT NOT NULL, material TEXT NOT NULL DEFAULT '', sources TEXT NOT NULL DEFAULT '{}', progress TEXT NOT NULL DEFAULT '{}',
      model TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(owner_id, task_id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(33, datetime('now'));
  `);

  // Migration 34: the weekly parent summary (src/server/parent-summary.ts). One private link per student, stored as the
  // SHA-256 of its token only, with the sections the student chose; and when the link was opened (time only), so the
  // student sees "Last viewed". Both go when the link is turned off or replaced.
  db.exec(`
    CREATE TABLE IF NOT EXISTS parent_summary_shares (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE, sections TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS parent_summary_views (
      user_id TEXT NOT NULL REFERENCES parent_summary_shares(user_id) ON DELETE CASCADE, viewed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS parent_summary_views_user ON parent_summary_views(user_id, viewed_at);
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(34, datetime('now'));
  `);
  // Migration 29: "Connect Schoology" (src/server/schoology.ts, schoology-grades beta). A member's Schoology access
  // token, encrypted with NEXTAUTH_SECRET like calendar links, and the half-finished OAuth handshake. Grades are read
  // live and never stored.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schoology_connections (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, token_encrypted TEXT NOT NULL,
      schoology_uid TEXT NOT NULL, name TEXT NOT NULL, connected_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schoology_oauth_states (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, request_token TEXT NOT NULL,
      secret_encrypted TEXT NOT NULL, created_at TEXT NOT NULL
    );
    -- Class tagging for imported Schoology tasks (SchoologyService.tagClasses). Added inside migration 29 rather than
    -- as a new number because other branches already used 29 and up; every statement here is IF NOT EXISTS.
    -- schoology_items: which section each assignment or event id belongs to. schoology_sections: a section's titles and
    -- the member's own choice of class (chosen=1; class_id NULL then means "don't tag"). schoology_task_tags: the
    -- tasks this put a class on, so a corrected choice can move them.
    CREATE TABLE IF NOT EXISTS schoology_items (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_key TEXT NOT NULL, section_id TEXT NOT NULL,
      PRIMARY KEY(user_id, item_key)
    );
    CREATE TABLE IF NOT EXISTS schoology_sections (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, section_id TEXT NOT NULL,
      course_title TEXT NOT NULL, section_title TEXT NOT NULL, class_id TEXT, chosen INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user_id, section_id)
    );
    CREATE TABLE IF NOT EXISTS schoology_task_tags (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, entity_id TEXT NOT NULL, section_id TEXT NOT NULL,
      class_id TEXT NOT NULL, PRIMARY KEY(user_id, entity_id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(29, datetime('now'));
  `);
  // Assignments imported straight from Schoology (SchoologyService.sync): the task each became, the fields last read
  // from Schoology (so a member's own edits are kept), and the version Quasar last wrote (so an untouched copy can go
  // when the calendar feed brings the same assignment). schoology_items.submitted: a turn-in was seen and acted on.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schoology_imports (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, assignment_id TEXT NOT NULL, entity_id TEXT NOT NULL,
      section_id TEXT NOT NULL, source TEXT NOT NULL, written_version INTEGER NOT NULL,
      PRIMARY KEY(user_id, assignment_id)
    );
  `);
  addColumn('schoology_connections', 'indexed_at', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS schoology_school_settings (
    school_id TEXT PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
    host TEXT NOT NULL, credential_id TEXT UNIQUE, credentials_encrypted TEXT
  )`);
  addColumn('schoology_connections', 'credential_id');
  addColumn('schoology_oauth_states', 'credential_id');
  addColumn('schoology_connections', 'synced_at', 'TEXT');
  addColumn('schoology_connections', 'import_assignments', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('schoology_connections', 'auto_complete', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('schoology_items', 'submitted', 'INTEGER NOT NULL DEFAULT 0');
  // Grade goals (Classes → Grades, SchoologyService.setGoal): the one thing about grades Quasar stores. Per member
  // and Schoology section, a goal as JSON ({kind:'letter',letter} or {kind:'percent',percent}) and the assignment the
  // plan leans on. A member with no row simply has no goal yet. IF NOT EXISTS for the same reason as above.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schoology_grade_goals (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, section_id TEXT NOT NULL,
      goal TEXT, plan TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(user_id, section_id)
    );
  `);
  // Both successful labels and inconclusive answers survive reloads; unchanged tasks do not spend another sort.
  db.exec(`CREATE TABLE IF NOT EXISTS ai_sort_checks (
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL, content_hash TEXT NOT NULL, suggestion TEXT NOT NULL, checked_at TEXT NOT NULL,
    PRIMARY KEY(owner_id, task_id)
  )`);
  // Migration 30: one school chat per school (docs/CHAT.md §16). The same shape as the global room's tables (with
  // migration 29's moderation columns), keyed by school: everyone whose users.school_id is the school reads and posts there.
  db.exec(`
    CREATE TABLE IF NOT EXISTS school_chats (
      id TEXT PRIMARY KEY REFERENCES schools(id),
      revision INTEGER NOT NULL DEFAULT 0,
      last_message_at TEXT
    );
    CREATE TABLE IF NOT EXISTS school_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      school_id TEXT NOT NULL REFERENCES school_chats(id),
      sender_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      image TEXT,
      created_at TEXT NOT NULL,
      edited_at TEXT,
      deleted_at TEXT,
      deleted_by TEXT CHECK (deleted_by IN ('sender','owner')),
      reason TEXT,
      revision INTEGER NOT NULL,
      reply_to_seq INTEGER,
      original TEXT,
      deleted_rank TEXT,
      edited_from TEXT,
      edited_rank TEXT,
      UNIQUE(sender_id, id)
    );
    CREATE INDEX IF NOT EXISTS school_messages_school_seq ON school_messages(school_id, seq);
    CREATE INDEX IF NOT EXISTS school_messages_revision ON school_messages(school_id, revision);
    CREATE INDEX IF NOT EXISTS school_messages_sender_time ON school_messages(sender_id, created_at);
    CREATE INDEX IF NOT EXISTS school_messages_created ON school_messages(created_at);
    CREATE INDEX IF NOT EXISTS school_messages_reply ON school_messages(reply_to_seq);
    CREATE TABLE IF NOT EXISTS school_members (
      school_id TEXT NOT NULL REFERENCES school_chats(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      notified_seq INTEGER NOT NULL DEFAULT 0,
      muted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(school_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS school_reactions (
      message_seq INTEGER NOT NULL REFERENCES school_messages(seq) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL CHECK(emoji IN ('❤️','👍','👎','😂','‼️','❓')),
      PRIMARY KEY(message_seq, user_id)
    );
    CREATE TRIGGER IF NOT EXISTS school_messages_reply_changed AFTER UPDATE OF body, deleted_at ON school_messages
    WHEN NEW.body<>OLD.body OR NEW.deleted_at IS NOT OLD.deleted_at BEGIN
      UPDATE school_messages SET revision=max(revision, NEW.revision) WHERE reply_to_seq=NEW.seq AND school_id=OLD.school_id;
    END;
    CREATE TRIGGER IF NOT EXISTS school_messages_reply_removed AFTER DELETE ON school_messages
    WHEN EXISTS(SELECT 1 FROM school_messages WHERE reply_to_seq=OLD.seq AND school_id=OLD.school_id)
      AND EXISTS(SELECT 1 FROM school_chats WHERE id=OLD.school_id) BEGIN
      UPDATE school_chats SET revision=revision+1 WHERE id=OLD.school_id;
      UPDATE school_messages SET revision=(SELECT revision FROM school_chats WHERE id=OLD.school_id)
        WHERE reply_to_seq=OLD.seq AND school_id=OLD.school_id;
    END;
  `);
  // A block or unblock resets the blocker's view of their own school's room, as migration 23 does for the global room.
  for (const [operation, row] of [['INSERT', 'NEW'], ['DELETE', 'OLD']] as const) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS blocks_school_chat_${operation.toLowerCase()} AFTER ${operation} ON blocks
      WHEN EXISTS(SELECT 1 FROM school_chats s JOIN users u ON u.school_id=s.id WHERE u.id=${row}.blocker_id) BEGIN
      UPDATE school_chats SET revision=revision+1 WHERE id=(SELECT school_id FROM users WHERE id=${row}.blocker_id);
      INSERT INTO chat_visibility_resets(user_id,kind,scope,revision)
        SELECT ${row}.blocker_id,'school',s.id,s.revision FROM school_chats s JOIN users u ON u.school_id=s.id WHERE u.id=${row}.blocker_id
        ON CONFLICT(user_id,kind,scope) DO UPDATE SET revision=excluded.revision;
      UPDATE school_messages SET revision=(SELECT revision FROM school_chats WHERE id=school_messages.school_id)
        WHERE school_id=(SELECT school_id FROM users WHERE id=${row}.blocker_id)
          AND (sender_id=${row}.blocked_id OR reply_to_seq IN (SELECT seq FROM school_messages WHERE sender_id=${row}.blocked_id));
    END`);
  }
  db.exec("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(30, datetime('now'))");

  // Migration 31: school logos (src/server/school-logos.ts). A school's row stays after its logo is removed (image
  // NULL), so the version keeps counting up and a cached address never shows an older picture. Pictures live apart
  // from `schools`, whose rows are read whole on every request.
  db.exec(`
    CREATE TABLE IF NOT EXISTS school_logos (
      school_id TEXT PRIMARY KEY REFERENCES schools(id), image BLOB, mime TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL,
      actor_id TEXT REFERENCES users(id), updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS school_logo_proposals (
      id TEXT PRIMARY KEY, school_id TEXT NOT NULL REFERENCES schools(id), proposer_id TEXT NOT NULL REFERENCES users(id),
      image BLOB NOT NULL, mime TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT, actor_id TEXT REFERENCES users(id),
      tally_for INTEGER, tally_against INTEGER, tally_threshold INTEGER
    );
    CREATE INDEX IF NOT EXISTS school_logo_proposals_school ON school_logo_proposals(school_id, status);
    CREATE TABLE IF NOT EXISTS school_logo_votes (
      proposal_id TEXT NOT NULL REFERENCES school_logo_proposals(id), user_id TEXT NOT NULL REFERENCES users(id),
      vote TEXT NOT NULL CHECK (vote IN ('for','against')), created_at TEXT NOT NULL, PRIMARY KEY (proposal_id, user_id)
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(31, datetime('now'));
  `);

  // Migration 35: every logo a school has had, so staff can revert a change (src/server/school-logos.ts). An entry
  // with a NULL image is a removal. Numbers 32 to 34 are skipped on purpose: unmerged betas that are live on
  // production already recorded them, and every statement here is safe to repeat, so no number has to be free.
  // A school that already has a logo starts its history with it. Logos used to wait for support after a vote; that
  // step is gone, so any left waiting go back to an open vote.
  db.exec(`
    CREATE TABLE IF NOT EXISTS school_logo_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, school_id TEXT NOT NULL REFERENCES schools(id), image BLOB, mime TEXT NOT NULL DEFAULT '',
      proposal_id TEXT REFERENCES school_logo_proposals(id), actor_id TEXT REFERENCES users(id), created_at TEXT NOT NULL, reverted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS school_logo_history_school ON school_logo_history(school_id, id);
    INSERT INTO school_logo_history(school_id,image,mime,actor_id,created_at)
      SELECT l.school_id, l.image, l.mime, l.actor_id, l.updated_at FROM school_logos l
      WHERE l.image IS NOT NULL AND NOT EXISTS (SELECT 1 FROM school_logo_history h WHERE h.school_id=l.school_id);
    UPDATE school_logo_proposals SET status='open', closed_at=NULL WHERE status='awaiting-support';
    INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(35, datetime('now'));
  `);
  // users.now_split was the Now card style while it was in the now-card-split and now-card-setting betas: 0 a line,
  // 1 the split card, 2 a block, with the line as the default. Builds from that time still read and write it.
  // Checked by column instead of a migration number, so it cannot collide with a numbered migration on another branch.
  const userColumns = () => (db.pragma('table_info(users)') as { name: string }[]).map(column => column.name);
  if (!userColumns().includes('now_split')) {
    db.exec(`
      ALTER TABLE users ADD COLUMN now_split INTEGER NOT NULL DEFAULT 0;
      UPDATE users SET now_split=1 WHERE id IN (SELECT user_id FROM beta_members WHERE beta_key='now-card-split');
    `);
  }
  // users.now_card: how the account's Now card shows the next class (Account → Look; Service.setNowCard), with the
  // same numbers, and the block as the default. During the beta only its members could choose, and none chose the
  // line, so everyone on the line moves to the block; a beta member's split or block stays.
  if (!userColumns().includes('now_card')) {
    db.exec(`
      ALTER TABLE users ADD COLUMN now_card INTEGER NOT NULL DEFAULT 2;
      UPDATE users SET now_card=CASE now_split WHEN 1 THEN 1 ELSE 2 END;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      school_id TEXT REFERENCES schools(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      request_id TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(author_id, request_id)
    );
    CREATE INDEX IF NOT EXISTS announcements_school ON announcements(school_id, id);
    CREATE TABLE IF NOT EXISTS announcement_dismissals (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
      dismissed_at TEXT NOT NULL,
      PRIMARY KEY(user_id, announcement_id)
    );
  `);
  const announcementColumns = db.pragma('table_info(announcements)') as { name: string }[];
  if (!announcementColumns.some(column => column.name === 'publish_at')) db.exec('ALTER TABLE announcements ADD COLUMN publish_at TEXT');
  if (!announcementColumns.some(column => column.name === 'cancelled_at')) db.exec('ALTER TABLE announcements ADD COLUMN cancelled_at TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS announcements_school_publication ON announcements(school_id, coalesce(publish_at, created_at), id)');
  // Instance watch (src/server/instances.ts): one row per Quasar server origin that announced itself on startup. No
  // migration number, for the reason given at migration 35. `last_ip` is the announcing server's address, not a member's.
  db.exec(`
    CREATE TABLE IF NOT EXISTS instances (
      origin TEXT PRIMARY KEY,
      repo TEXT,
      commit_sha TEXT,
      version TEXT,
      first_seen TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      pings INTEGER NOT NULL DEFAULT 1,
      last_ip TEXT
    );
    CREATE INDEX IF NOT EXISTS instances_last_seen ON instances(last_seen);
  `);
  chatPolishColumns(db);
  analyticsTables(db);
  statusTables(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS verified_webgfa_signups (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, email TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_pairs (
      main TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, second TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      linked_at INTEGER NOT NULL, main_epoch INTEGER NOT NULL, second_epoch INTEGER NOT NULL, initiating_session TEXT NOT NULL, CHECK(main<>second)
    );
    CREATE TABLE IF NOT EXISTS google_logins (
      google_sub TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS google_logins_user ON google_logins(user_id);
    CREATE TRIGGER IF NOT EXISTS revoke_account_pair AFTER UPDATE OF session_epoch ON users
      WHEN NEW.session_epoch <> OLD.session_epoch BEGIN
        DELETE FROM account_pairs WHERE main=NEW.id OR second=NEW.id;
        DELETE FROM google_pair_codes WHERE user_id=NEW.id;
      END;
    CREATE TABLE IF NOT EXISTS workspace_choices (
      session TEXT PRIMARY KEY, selected TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, epoch INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS google_pair_codes (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, epoch INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS owner_webgfa_merges (
      owner TEXT PRIMARY KEY REFERENCES users(id), webgfa_key TEXT NOT NULL UNIQUE REFERENCES webgfa_accounts(webgfa_key),
      binding TEXT NOT NULL, merged_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS owner_link_codes (
      owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, main TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE, binding TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS owner_workspace_access (
      owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, main TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      binding TEXT NOT NULL, session TEXT NOT NULL, selected INTEGER NOT NULL, expires_at INTEGER NOT NULL, CHECK(owner<>main)
    );
    CREATE TRIGGER IF NOT EXISTS revoke_owner_access AFTER UPDATE OF session_epoch,suspended_at ON users
      WHEN NEW.session_epoch <> OLD.session_epoch OR NEW.suspended_at IS NOT OLD.suspended_at BEGIN
        DELETE FROM owner_workspace_access WHERE main=NEW.id OR owner=NEW.id;
        DELETE FROM owner_link_codes WHERE main=NEW.id OR owner=NEW.id;
      END;
    CREATE TABLE IF NOT EXISTS webgfa_accounts (
      webgfa_key TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
      username TEXT NOT NULL, signup_email TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
}

/**
 * Status indicators (src/server/status.ts): one row per student who changed their status
 * settings; a student without a row has the defaults (automatic on, no rules, no manual status). Created with IF NOT
 * EXISTS and no migration number, for the reason given at migration 35.
 * - `auto`: 1 while "Automatically set per class" is on.
 * - `rules`: JSON `{ periodId: { availability, location } }` for free, lunch and other periods.
 * - `manual_*`: the status set by hand, if any. `manual_until` NULL lasts until the student changes it.
 * Locations are text the student typed or picked, already run through the chat slur filter. Never a device location.
 */
function statusTables(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_status (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      auto INTEGER NOT NULL DEFAULT 1,
      rules TEXT NOT NULL DEFAULT '{}',
      manual_availability TEXT,
      manual_location TEXT NOT NULL DEFAULT '',
      manual_until TEXT,
      updated_at TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
}

/**
 * Site analytics (src/server/analytics.ts, README "Analytics"). Days are YYYY-MM-DD in ANALYTICS_TIME_ZONE. Created
 * with IF NOT EXISTS and no migration number, for the reason given at migration 35. No IP address, user agent, URL or
 * free text is stored: accounts only as "active that day", visitors as a hash salted per day (the salt table holds
 * today's salt alone), and errors as sanitized messages. Old rows are purged lazily (ANALYTICS_RETENTION_DAYS).
 * No foreign keys, so deleting an account or school never has to wait on analytics rows.
 * - analytics_meta: `collecting_since`, the first day anything was recorded.
 * - analytics_active: an account was active that day, with its school then (NULL without one).
 * - analytics_counts: daily counters by kind (view, signed-out-view, action, referrer, device, browser, os, display,
 *   install) and key; `school_id` is set on views only ('none' for an account without a school, '' otherwise).
 * - analytics_visitors: daily unique visitors as truncated hashes.
 * - analytics_errors: client and server errors per day, fingerprint and page ('' when unknown).
 * - analytics_vitals: Core Web Vitals as log-scale histogram buckets with good / needs-improvement / poor counts.
 */
function analyticsTables(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS analytics_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS analytics_salt (day TEXT PRIMARY KEY, salt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS analytics_active (
      day TEXT NOT NULL, user_id TEXT NOT NULL, school_id TEXT, PRIMARY KEY(day, user_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS analytics_active_user ON analytics_active(user_id, day);
    CREATE TABLE IF NOT EXISTS analytics_counts (
      day TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, school_id TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, kind, key, school_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS analytics_visitors (day TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(day, hash)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS analytics_errors (
      day TEXT NOT NULL, fingerprint TEXT NOT NULL, page TEXT NOT NULL, side TEXT NOT NULL, kind TEXT NOT NULL,
      message TEXT NOT NULL, source TEXT, count INTEGER NOT NULL DEFAULT 0, first_at TEXT NOT NULL, last_at TEXT NOT NULL,
      PRIMARY KEY(day, fingerprint, page)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS analytics_vitals (
      day TEXT NOT NULL, name TEXT NOT NULL, page TEXT NOT NULL, bucket INTEGER NOT NULL,
      count INTEGER NOT NULL DEFAULT 0, good INTEGER NOT NULL DEFAULT 0, needs INTEGER NOT NULL DEFAULT 0, poor INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(day, name, page, bucket)
    ) WITHOUT ROWID;
  `);
}

/**
 * Storage for edits, mentions and the larger reaction set (docs/CHAT.md, "Editing, mentions, search, GIFs, more reactions"). Checked by column
 * and by table definition instead of a migration number, so it cannot collide with a numbered migration on another
 * branch. Only adds and loosens, so a build from before it still runs on a database that has it.
 * - `edited_at` and `edited_from` on one-to-one and group messages: when the sender last edited their message and its
 *   text as first sent (the rooms have had both since moderators could edit there).
 * - `mentions` on group and room messages: JSON `[{"id","name"}]` of the people the message mentions.
 * - The reaction tables lose their CHECK on the six original emoji; the server validates against REACTIONS instead.
 *   SQLite cannot drop a CHECK in place, so each table is rebuilt around its rows, in the order people reacted.
 */
function chatPolishColumns(db: Db): void {
  const has = (table: string, column: string) => (db.pragma(`table_info(${table})`) as { name: string }[]).some(existing => existing.name === column);
  const add = (table: string, column: string) => { if (!has(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`); };
  for (const table of ['chat_messages', 'chat_group_messages']) { add(table, 'edited_at'); add(table, 'edited_from'); }
  for (const table of ['chat_group_messages', 'global_messages', 'school_messages']) add(table, 'mentions');
  for (const [reactions, messages] of [['chat_reactions', 'chat_messages'], ['chat_group_reactions', 'chat_group_messages'], ['global_reactions', 'global_messages'], ['school_reactions', 'school_messages']] as const) {
    const table = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(reactions) as { sql: string } | undefined;
    if (!table || !/CHECK\s*\(\s*emoji/i.test(table.sql)) continue;
    db.exec(`
      CREATE TABLE ${reactions}_next (
        message_seq INTEGER NOT NULL REFERENCES ${messages}(seq) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        emoji TEXT NOT NULL,
        PRIMARY KEY(message_seq, user_id)
      );
      INSERT INTO ${reactions}_next(message_seq, user_id, emoji) SELECT message_seq, user_id, emoji FROM ${reactions} ORDER BY rowid;
      DROP TABLE ${reactions};
      ALTER TABLE ${reactions}_next RENAME TO ${reactions};
    `);
  }

  // Logo requests (src/server/school-logos.ts). While staff chose a school's logo, a member's new logo is a request
  // to support (`request` 1, status 'requested') instead of a vote. The column is added only if missing, and no
  // migration number is used, for the reason given at migration 35.
  const logoProposalColumns = db.pragma('table_info(school_logo_proposals)') as {name: string}[];
  if (!logoProposalColumns.some(column => column.name === 'request')) db.exec('ALTER TABLE school_logo_proposals ADD COLUMN request INTEGER NOT NULL DEFAULT 0');
  // Setting a logo deletes the school's logo votes. This applies the same rule to schools whose logo staff set before
  // the rule existed: their proposals that are not requests go, with their votes, except any that was once the
  // school's logo (the history points at those). Safe to repeat: once it has run, the service keeps such a school
  // free of votes.
  const staffChose = `SELECT h.school_id FROM school_logo_history h LEFT JOIN school_logo_proposals hp ON hp.id=h.proposal_id
    WHERE h.id=(SELECT max(x.id) FROM school_logo_history x WHERE x.school_id=h.school_id AND x.reverted_at IS NULL)
      AND h.image IS NOT NULL AND h.actor_id IS NOT NULL AND (h.proposal_id IS NULL OR hp.request=1)`;
  const staleVotes = `school_id IN (${staffChose}) AND request=0 AND NOT EXISTS (SELECT 1 FROM school_logo_history h WHERE h.proposal_id=school_logo_proposals.id)`;
  db.exec(`
    DELETE FROM school_logo_votes WHERE proposal_id IN (SELECT id FROM school_logo_proposals WHERE ${staleVotes});
    DELETE FROM school_logo_proposals WHERE ${staleVotes};
  `);
}
const globalDb = globalThis as unknown as { quasarDb?: Db };
export function getDb(): Db {
  return globalDb.quasarDb ??= openDatabase();
}
