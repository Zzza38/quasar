import type { Db } from './db';

type Pair = { user_low: string; user_high: string };
type Thread = Pair & { id: string; created_at: string; last_message_at: string | null; revision: number };

// The two pre-merge identities can have a conversation with each other. Preserve it
// as a private group with just the merged user, including replies and reactions.
function keepSelfChat(db: Db, thread: Thread, owner: string) {
  db.prepare("INSERT INTO chat_groups VALUES(?,'Saved messages',?,?,?,?)")
    .run(thread.id, owner, thread.revision, thread.last_message_at, thread.created_at);
  db.prepare("INSERT INTO chat_group_members(group_id,user_id,role,joined_at) VALUES(?,?,'admin',?)")
    .run(thread.id, owner, thread.created_at);
  const messages = db.prepare('SELECT seq,reply_to_seq FROM chat_messages WHERE thread_id=? ORDER BY seq')
    .all(thread.id) as { seq: number; reply_to_seq: number | null }[];
  const insert = db.prepare(`INSERT INTO chat_group_messages(id,group_id,sender_id,body,created_at,deleted_at,deleted_by,revision,edited_at,edited_from,image,original,deleted_rank,reply_to_seq)
    SELECT id,thread_id,?,body,created_at,deleted_at,deleted_by,revision,edited_at,edited_from,image,original,deleted_rank,? FROM chat_messages WHERE seq=?`);
  const reactions = db.prepare(`INSERT OR IGNORE INTO chat_group_reactions SELECT ?,?,emoji FROM chat_reactions WHERE message_seq=?`);
  const ids = new Map<number, number>();
  for (const message of messages) {
    const next = Number(insert.run(owner, ids.get(message.reply_to_seq ?? -1) ?? null, message.seq).lastInsertRowid);
    ids.set(message.seq, next);
    reactions.run(next, owner, message.seq);
  }
  // Support redacts by (room, seq). Keep the original evidence and point it at
  // the new group rows. A pruned message must never identify a different live row.
  const reports = db.prepare('SELECT id,evidence FROM reports WHERE thread_id=?').all(thread.id) as
    { id: string; evidence: string | null }[];
  const moveReport = db.prepare('UPDATE reports SET group_id=?, thread_id=NULL, evidence=? WHERE id=?');
  for (const report of reports) {
    const items = report.evidence ? JSON.parse(report.evidence) as { seq: number }[] : null;
    if (items) for (const item of items) item.seq = ids.get(item.seq) ?? Number.MAX_SAFE_INTEGER - item.seq;
    moveReport.run(thread.id, items ? JSON.stringify(items) : null, report.id);
  }
  db.prepare('DELETE FROM chat_threads WHERE id=?').run(thread.id);
}

export function mergeCommunity(db: Db, source: string, owner: string) {
  const other = (row: Pair) => row.user_low === source ? row.user_high : row.user_low;
  const friends = db.prepare('SELECT * FROM friendships WHERE user_low=? OR user_high=?').all(source, source) as
    (Pair & { requester_id: string; status: string; created_at: string; responded_at: string | null })[];
  db.prepare('DELETE FROM friendships WHERE user_low=? OR user_high=?').run(source, source);
  for (const row of friends) {
    if (other(row) === owner) continue;
    const [low, high] = [other(row), owner].sort();
    db.prepare(`INSERT INTO friendships VALUES(?,?,?,?,?,?) ON CONFLICT(user_low,user_high) DO UPDATE SET
      status=excluded.status, responded_at=excluded.responded_at WHERE excluded.status='accepted'`)
      .run(low, high, row.requester_id === source ? owner : row.requester_id, row.status, row.created_at, row.responded_at);
  }
  const blocks = db.prepare('SELECT * FROM blocks WHERE blocker_id=? OR blocked_id=?').all(source, source) as
    { blocker_id: string; blocked_id: string; created_at: string }[];
  db.prepare('DELETE FROM blocks WHERE blocker_id=? OR blocked_id=?').run(source, source);
  for (const block of blocks) {
    const a = block.blocker_id === source ? owner : block.blocker_id;
    const b = block.blocked_id === source ? owner : block.blocked_id;
    if (a !== b) db.prepare('INSERT OR IGNORE INTO blocks VALUES(?,?,?)').run(a, b, block.created_at);
  }
  db.prepare(`DELETE FROM friendships WHERE (user_low=? OR user_high=?) AND EXISTS (
    SELECT 1 FROM blocks WHERE (blocker_id=user_low AND blocked_id=user_high) OR (blocker_id=user_high AND blocked_id=user_low))`).run(owner, owner);

  for (const row of db.prepare('SELECT * FROM chat_threads WHERE user_low=? OR user_high=?').all(source, source) as Thread[]) {
    if (other(row) === owner) { keepSelfChat(db, row, owner); continue; }
    const [low, high] = [other(row), owner].sort();
    const existing = db.prepare('SELECT * FROM chat_threads WHERE user_low=? AND user_high=?').get(low, high) as Thread | undefined;
    if (!existing) {
      db.prepare('UPDATE chat_threads SET user_low=?,user_high=?,revision=revision+1 WHERE id=?').run(low, high, row.id);
      continue;
    }
    // Message sequences are global. Offset revisions so clients see the moved messages.
    db.prepare('UPDATE chat_messages SET thread_id=?,revision=revision+? WHERE thread_id=?').run(existing.id, existing.revision, row.id);
    db.prepare(`UPDATE chat_threads SET revision=revision+?+1,created_at=min(created_at,?),
      last_message_at=(SELECT max(created_at) FROM chat_messages WHERE thread_id=?) WHERE id=?`)
      .run(row.revision, row.created_at, existing.id, existing.id);
    db.prepare('UPDATE reports SET thread_id=? WHERE thread_id=?').run(existing.id, row.id);
    db.prepare(`UPDATE chat_members AS m SET muted=max(muted,coalesce((SELECT muted FROM chat_members
      WHERE thread_id=? AND user_id=CASE WHEN m.user_id=? THEN ? ELSE m.user_id END),0)) WHERE thread_id=?`)
      .run(row.id, owner, source, existing.id);
    db.prepare('DELETE FROM chat_threads WHERE id=?').run(row.id);
  }
  db.prepare(`UPDATE chat_group_members AS a SET
    role=CASE WHEN a.left_at IS NULL AND a.role='admin' THEN a.role ELSE b.role END,
    left_at=NULL, joined_at=min(a.joined_at,b.joined_at), muted=max(a.muted,b.muted)
    FROM chat_group_members b WHERE a.group_id=b.group_id AND a.user_id=? AND b.user_id=? AND b.left_at IS NULL`).run(owner, source);
  for (const table of ['chat_group_messages', 'global_messages', 'school_messages']) {
    db.prepare(`UPDATE ${table} SET mentions=(SELECT json_group_array(json(CASE WHEN json_extract(value,'$.id')=?
      THEN json_set(value,'$.id',?) ELSE value END)) FROM json_each(mentions))
      WHERE mentions IS NOT NULL AND instr(mentions,?)>0 AND json_valid(mentions)`).run(source, owner, source);
  }
}
