# Quasar phase 4: chat implementation spec

**Status (2026-09-25):** Implemented in full (no §8 scope cuts), and this document now describes the shipped behavior. On 2026-09-25 the owner added friend groups (§12), profile pictures, a markdown subset, delivery and read receipts and typing signals (§13), and visible, appealable sanctions (§14); D2, D9 and D10 are amended below. The earlier text: the review round's clarifications are folded in below. It started as the final phase-4 design. It starts from the winning "reliability" draft and adds the judges' grafts from the "safety" and "ux" drafts. Where the judges disagreed, the spec picks one answer and gives the reason in a sentence. Every number and switch is a default the owner can change later. The constants live in one `CHAT` object at the top of `src/domain/chat.ts`, and the user-facing copy that states a limit (the length and new-chat errors, the composer `maxLength`, the "last 30 messages" report text, the retention and deleted-text days) is built from it, so editing `CHAT` is enough. The phase-4 exit gate is "messaging scope and abuse-handling behavior are specified and verified". Sections 2, 3 and 9 cover it. A completeness review against the code (same day) fixed the places where an implementer would have had to guess. The main changes: body validation now happens in the service, so errors are fixed strings and not zod JSON. The unread count uses server-stamped newest-wins, with no `use-workspace` change. Thread sizing uses a scoped `visualViewport` hook, which also covers iOS. Admin chat mutations are account-bound. The retention SQL is indexable. The racy lost-response e2e step is gone.

Sources read before writing:
- `PLAN.md`, `docs/ARCHITECTURE.md`, `docs/FABLE_HANDOFF.md`, `AGENTS.md`
- in `src/server`: `community.ts`, `router.ts`, `db.ts` (migrations 1–5), `service.ts`, `notifications.ts`, `jobs.ts`
- `scripts/worker.ts`, `src/app/api/trpc/[trpc]/route.ts` (its `onError` logs `error.message`), `src/app/layout.tsx`, `src/lib/format.ts` (date-only helpers, no instant formatter), `src/hooks/use-mobile.ts` (the shadcn sidebar switches to a sheet below 1024 px, the same `lg` breakpoint as the dock)
- in `src/components`: `views/people.tsx`, `shell.tsx`, `app-state.ts`, `tracker.tsx`, `use-workspace.ts`, `admin.tsx`, `notification-settings.tsx`, `primitives.tsx`
- `src/client/api.ts`, `public/sw.js`
- `tests/e2e/community.spec.ts`, `src/server/community.test.ts`, `src/server/jobs.test.ts`
- Next's `Viewport` type: `interactiveWidget: 'resizes-visual' | 'resizes-content' | 'overlays-content'` exists in `node_modules/next/dist/lib/metadata/types/extra-types.d.ts`.

---

## 1. Decisions

**D1. Chat is one to one, between accepted friends only.** A pair can chat only while two things hold: they have a `friendships` row with `status='accepted'`, and there is no `blocks` row in either direction. The friend request is the only consent step Quasar already has. Both people agree to it, either can end it, a block deletes it, and support removal deletes it. Reusing it has three effects:
- strangers, including an adult who joined a school, cannot start a chat;
- there is no new "message request" flow;
- the existing cap of 30 pending requests already limits mass outreach.

*Owner can change:* allow message requests from verified schoolmates. That needs its own consent step and is not in this phase.

*Amended 2026-09-24 by §11:* the single public Global chat room is the exception. Any member with names entered can post there, across schools and without a friendship. Private one-to-one chats still need an accepted friendship.

**D2. There are no class groups, school rooms or friend groups in this phase.** Class membership is self-declared free text, so anyone can type "Algebra II, period A" and join. A class room would let people scout and harass minors. The ux draft tried a room where each person sees only their friends' messages, which splits one room into different views ("Cara sees the question but not Bob's answer"). A school-wide room needs moderation that one owner cannot give. Groups would also roughly double the permission surface. *Owner can change:* a later phase can add friend groups of up to 10, where every member is friends with the creator and nobody in the group has blocked anyone else.

*Amended 2026-09-24 by §11:* the owner added one public Global chat room across schools and moderates it directly (edit or remove any message with a visible reason, audited), with slurs censored. Class groups, school rooms and friend groups are still out.

*Amended 2026-09-25 by §12:* friend groups exist: a named group of up to `CHAT.groupMaxMembers` (20) people that one student creates from their accepted friends and administers. Class groups and school rooms are still out.

**D3. Verification is shown, not required.** Many pilot schools have no email domain, so requiring verification would leave chat empty. Every thread header shows the other person's "Verified" or "Not verified" chip. It also shows their full name under the phase-3 rule: only when both people are verified. *Owner can change:* set `CHAT.requiresVerification = true`. Both people must then be verified at their current schools to read or send.

**D4. Chats follow the friendship, not the school.** Phase-3 friendships survive a school change, and chat does the same. Support removal (`removeFromSchool`) deletes every friendship the removed student has, so it closes all of their chats. *Owner can change:* also require the same current school.

**D5. Received messages can be saved on this browser; sending still requires a connection.** Successful inbox and thread responses are saved by account and conversation in the versioned `quasar-received-v1:` localStorage namespace. They expire after 24 hours, share a 2 MB UTF-16 storage budget and a 32-entry limit, and retain at most 100 messages per thread. An individual snapshot over 1 MB is skipped. Cached content appears immediately; opening a thread always starts a full server read before incremental polling resumes. Full reads replace the cached list, including deletions, hidden messages, edits and reactions. Drafts, reply drafts, pending and failed sends remain in memory only. No chat API response enters Cache Storage, the service worker or the offline mutation queue. Sign-out, account invalidation and permission rejection purge private snapshots. An authoritative inbox removes saved conversations that are no longer accessible. Local blocks, friend removals and group departures clear the affected snapshots as soon as the server confirms them. Offline copy identifies saved messages as potentially out of date; a cached receipt never claims someone is typing.

**D6. Support sees chat text only through a report, and every view of it is audited.** A report freezes a snapshot of at most 30 messages from that one conversation. The owner has to press **Show messages** to see it. That button is a mutation, `admin.showEvidence`, which writes a `reports.view` row to `audit_log`. No admin procedure reads `chat_messages.body`. Support has no chat account and never sends messages. The owner's own Google account can chat like any student, and owner privileges add no chat reads. A router-shape test locks this in (§9).

*Amended 2026-09-25:* the user console shows who a member chats with and how many messages each side sent (see §3.2), still never the text.

*Amended 2026-09-24 by §11:* the guarantee for one-to-one chats is unchanged. The public Global chat room is the exception: the owner reads it in the app like any member and can edit or remove any room message there, with a visible reason and an audit row, without a report. Room messages live in `global_messages`, so still no admin procedure reads `chat_messages.body`.

**D7. A closed chat leaves a report-only row for 30 days.** A chat can close by unfriending, a block in either direction, or support removal. Both participants then keep a row in their list until 30 days after the last message. The row shows only the other person's display name, the text "Chat closed", a **Report** button and, since `chat.reopen` (§3.2), an **Unblock** or **Add friend** button. It has no history and no composer. It looks the same whether the chat closed by unfriend, by block or by removal, so looking at it cannot tell "did they block me?". Its **Add friend** action can, exactly as People can: the friend request fails with "This member is not available." when the other person blocked the viewer, and succeeds after a plain unfriend. That probe was already possible from People, and after an unfriend it sends a real friend request. This closes the harass-then-leave escape. `community.profile` returns `NOT_FOUND` when the other person blocked the viewer, and also when the two are not friends and not at the same school. Without this row, a victim would have no route to the evidence. This is the one deliberate exception to the phase-3 rule "a block hides both people from each other". The row shows only a display name the viewer already chatted with. It never links to a profile, and it reveals nothing new. The blocked person also keeps a row. The judges raised retaliatory reports against the blocker. That risk is accepted, for three reasons:
- the snapshot contains both sides, so the owner sees who started it;
- the report-history line flags people who report a lot;
- the per-thread and per-reporter report caps apply.

*Owner can change:* `CHAT.closedRowDays`.

**D8. Delete hides a message from both people at once, but the text is kept 30 days for reports.** This stops someone from sending a threat and deleting it before anyone reports it. The delete dialog says so. *Owner can change:* `CHAT.deletedTextDays`.

**D9. Messages are text only. `https://` links are clickable. Nothing is ever fetched.** There are no images, files, reactions or previews. *Amended 2026-09-25 by §13:* text carries a small markdown subset (bold, italic, strikethrough, code, quotes, lists), rendered as React nodes with no HTML; links are unchanged, and `[text](url)` is deliberately not supported because it would hide the host. An `https://` URL renders as `<a href target="_blank" rel="noopener noreferrer nofollow ugc">`, and the link text is always the full URL, so the host is always visible (only a slur-shaped word in it shows as asterisks, while the `href` keeps the real address; §11). `http://`, `javascript:`, `data:` and every other scheme stay plain text. The server never fetches a URL from a message. This follows two of the three judges. Copying Google Docs links by long-press is the kind of friction students leave apps over. *Owner can change:* `CHAT.linkify = false` renders links as plain text.

*Amended 2026-10-16 by the owner (§15):* reactions and quoted replies are now available in one-to-one chats, friend groups and the Global room. Images, files and fetched link previews are still out.

**D10. There is no presence, no typing indicator and no read receipts.** "Online now", "typing…" and "seen" tell a stalker or a pressuring friend exactly when a student is active. A schedule app gains nothing from them.

*Reversed 2026-09-25 by the owner (§13):* one-to-one chats and friend groups now show "Delivered", "Read" (or "Read by n") under the sender's newest message and a "typing…" row. The safety reasoning above still holds; the owner weighed it against students expecting these from every other messaging app. The Global chat room has neither. There is still no "online now" or "last seen". A per-account switch to turn receipts off is the natural next step if the concern turns out to be real.

**D11. On phones Messages lives under the dock's People tab; on desktop it is a 7th sidebar item.** This replaced the original top-bar icon in November 2026 (the owner found it out of thumb reach). The reasons are in §7.

**D12. Delivery uses SSE-triggered polling over the existing tRPC endpoint.** Amended 2026-10-16: an authenticated, same-origin SSE connection wakes the existing polls immediately. The old intervals remain the fallback. There is no WebSocket or tRPC subscription. See §6.

**D13. Push notifications are generic, delayed, capped, quiet at night, and can be switched off two ways.**
- The payload has no names and no text. It always shows "You have new messages."
- A push goes out only for messages still unread 60 s after they arrive.
- At most 1 push per recipient every 10 minutes, and at most 20 per recipient per day.
- None between 22:00 and 07:00 in the school's time zone. The fallback is `America/New_York`.
- A student can mute one chat, or turn off "Message notifications" for the whole account.

**D14. Support's tools are, lightest first:**
- **Hide message**, which hides one reported message from both students;
- a **timed messaging pause** (1 day, 7 days, 30 days or until lifted);
- the existing **Remove from school**.

A paused student can still read, mute, block and report. There is no shadow-muting: the paused student is told exactly what happened.

**D15. Retention.**
- Messages are hard-deleted 180 days after they are sent.
- The text of deleted messages is erased 30 days after deletion.
- Report snapshots are cleared 180 days after the report is resolved.
- Threads with no message in 180 days are deleted. Their `chat_members` rows go with them through the cascade.

---

## 2. Permissions

Three checks are defined once in `src/server/chat.ts` and run inside the same transaction as the read or write. Nothing is cached, so the next call after any row change sees the new state.

- **`access(viewer, other)`** passes when all of the following hold:
  1. `service.ready(viewer)` passes (both names entered);
  2. `other` exists and is not the viewer;
  3. the pair's `friendships` row has `status='accepted'`;
  4. no `blocks` row exists in either direction;
  5. only when `CHAT.requiresVerification` is on: both are verified at their current schools.

  If it fails, the call throws `NOT_FOUND` "This chat is closed.", with the same wording for every cause.
- **`member(viewer, other)`** passes when a `chat_threads` row exists for the pair. The viewer is a member by construction, because a thread is keyed by the pair.
- **`notPaused(viewer)`** passes when there is no `chat_pauses` row for the viewer with `until IS NULL OR until > now`.

| Action | Who may | Checked how |
| --- | --- | --- |
| Start a conversation | Either friend | There is no separate step. The first successful `chat.send` (or `chat.mute`) creates the `chat_threads` row and both `chat_members` rows. `chat.send` requires `access` and `notPaused`; `chat.mute` requires only `access`, so a paused student can still mute (§3.4). The sender's first message in a thread counts toward the limit of 20 new conversations per day (§3). |
| Send | Either friend who is not paused | Order inside one transaction: self check and body validation → `access` → idempotency lookup on `(sender_id, id)` → `notPaused` → rate limits → insert. A retry of an already-stored message therefore never uses up quota, and it still succeeds after a pause starts, because the message was already sent. |
| Read a thread | Either friend, paused or not | `chat.thread` requires `access`. |
| List chats, count unread | The signed-in student | `chat.inbox` and the workspace `unreadChats` join `friendships` (`accepted`) and exclude blocks with `NOT EXISTS` inside the SQL, so a revoked pair leaves the open list on the very next poll. Closed rows (D7) come from `chat_members` plus `last_message_at`, with no text. |
| Mark read | Either friend | Requires `access`. Sets `last_read_seq = max(current, min(input, thread max seq))`, so it only moves forward and never past the end. |
| Mute or unmute a chat | Either friend | Requires `access`. It only affects this viewer's pushes and badge count for this thread. |
| Delete own message | The sender | Requires `access`, and the row must have `sender_id = viewer`. It sets `deleted_at` and `deleted_by='sender'` and bumps the revision. Calling it again is harmless. |
| Delete the other person's message | Nobody | The row doesn't match the query, so the call returns `NOT_FOUND` "This chat is closed." (the same wording, so there is no oracle). |
| Leave | Not a separate action for one-to-one chats | "Leaving" means Remove friend or Block. Both end `access` for both people at once and leave closed rows (D7). |
| Report a chat or a message | Either member, whether the chat is open or closed | Requires `member`, not `access`, so a student who blocked, was blocked or was unfriended can still report. A student removed by support can report too once they join another school, because the app shows onboarding to anyone with no school. The snapshot must hold at least one message with text; otherwise `BAD_REQUEST` "This chat has no messages to report.". Limits: 1 open chat report per (reporter, thread), which gives `CONFLICT`, and the existing 10 open reports per reporter, which gives `TOO_MANY_REQUESTS`. A message report's anchor must be the other person's message and must still have text. `block: true` also blocks, in the same transaction. |
| Block effects | Either person | The phase-3 `block` deletes the friendship, so `access` fails for both at once. The open row leaves both lists and the unread counts, and the worker's recheck drops pending pushes. Both people see a closed row (D7). Phase-3 `request` refuses to re-friend while the block exists. Unblocking alone does not reopen the chat; `chat.reopen` (added 2026-09-24) lifts the viewer's own block and sends the friend request in one step, and accepts a waiting request at once. After a new friendship, the old history (within retention) comes back. |
| Reopen | The viewer of a closed row | `chat.reopen({ userId })` → `{ unblocked, friendState: 'friends' \| 'requested' }`. Closed rows carry `reopen: 'unblock' \| 'friend' \| null`, computed only from the viewer's own block and the two schools, so the row's rendering never reveals whether the other person blocked the viewer. Its action can: if they did, the request fails with the phase-3 "This member is not available.", the same answer People gives, so the action is no new probe (D7). The row shows "Unblock" or "Add friend" beside Report; the closed thread view shows the same button with an explanation. |
| Support removal effects | Owner | `removeFromSchool` deletes all of the student's friendships, so every one of their chats fails `access`. It already resolves every open report against them, chat reports included, as `removed`. Their messages stay until retention clears them, and their former friends keep closed rows for 30 days. |
| School change effects | Automatic | None on access (D4). The verified chip reflects the other person's current school. |
| Verification effects | Automatic | Display only: the chip and the full-name rule. With `CHAT.requiresVerification` on, losing verification ends `access` at once. |
| Pause messaging | Owner | `admin.pauseChat`. The paused student gets `FORBIDDEN` on `send`. They can still read, mute, block and report, and their friends can still send to them. Open reports against them resolve as `paused`. The action is audited. |
| Hide a reported message | Owner | `admin.redactMessage({ reportId, seq })`. The `seq` must be in that report's snapshot, otherwise `NOT_FOUND`. It sets `deleted_by='support'` and bumps the revision, and both students see "Hidden by support". The action is audited. |
| Read chat text outside a report | Nobody | No procedure exists for it. A test pins the admin procedure list (§9). |

**Every chat procedure is `accountScoped`, queries included.** That is stricter than the phase-3 queries, which are only `authenticated`. It means a tab left open on account A can never show account B's chats after an account switch in another tab. The four new admin mutations (`showEvidence`, `redactMessage`, `pauseChat`, `liftChatPause`) use a new `adminScoped = accountScoped.use(owner check)` middleware in `router.ts`, and `admin.tsx` passes `accountId: session.user.id` from the `api.session` result it already loads. An owner who switched accounts in another tab therefore can't write an evidence view to the audit log under the wrong account. The existing admin procedures and the new admin queries keep the plain `admin` middleware.

---

## 3. Moderation and safety

### 3.1 Reporting flow

**Entry points.** There are four:

| Where | What the snapshot holds |
| --- | --- |
| **Report** in the thread header | The latest 30 messages. |
| **Report message** on one of the other person's messages | 15 messages before it, the message itself (flagged `anchor`), and 14 after. This is the first scope cut (§8). |
| **Report** on a closed row in the list (D7) | The latest 30 messages. |
| People profile report panel, with the checkbox "Include our last 30 messages" checked | The latest 30 messages. The checkbox only shows when `profile.hasChat` is true (the pair's thread has `last_message_at IS NOT NULL`), and it is checked by default. When it is checked, the panel calls `chat.report` with `category: 'other'`, the typed reason as the `note`, and `block: false`. When it is unchecked, the panel sends the unchanged phase-3 `community.report`. |

**The report form** is a `Modal`:
1. The student picks a category from a `Segmented` (ToggleGroup) group. It is required. The options are:
   - `danger`: "Someone may be in danger"
   - `bullying`: "Bullying or harassment"
   - `sexual`: "Sexual content"
   - `spam`: "Spam or scam"
   - `other`: "Something else"
2. Choosing `danger` shows an info callout right away: "If someone is in immediate danger, call 911. For crisis support, call or text 988."
3. An optional note of 0–2000 characters. This matches the phase-3 `reportSchema` reason limit, so the profile panel's typed reason always fits.
4. A checkbox "Also block {name}", checked by default. It is hidden on closed rows, where the chat is already closed.

**What the server stores.** `chat.report` does all of this in one transaction:
- It inserts a row into the existing `reports` table:
  - `reported_id` is the other member;
  - `school_id` follows the existing rule: the reported student's school, else the reporter's;
  - `category`;
  - `reason` is the category label, plus `": " + note` when there is a note. The phase-3 `reason NOT NULL` column and the admin card keep working;
  - `thread_id`;
  - `evidence` is the frozen JSON snapshot.
- Each snapshot item is `{ seq, fromReported, body, createdAt, deletedBy, anchor }`. The snapshot:
  - holds both people's messages, because context matters and the reporter took part;
  - includes messages that were deleted but still have their text;
  - leaves out messages whose text was already erased.
- It is a copy, so later deletion, pruning or closing the chat cannot change it. The one exception is support's own **Hide message**, which also sets that item's `deletedBy` to `'support'` inside the snapshot, so the owner's view shows the tag without reading `chat_messages`.
- It stores no names. `admin.showEvidence` derives each item's `senderName` when the owner views it: the current display name of `reports.reported_id` when `fromReported` is true, otherwise that of `reports.reporter_id`.
- If it would be empty (every message pruned or erased), the report is refused with `BAD_REQUEST` "This chat has no messages to report.". The thread header hides **Report** while the loaded thread has no messages. **Block** stays.
- With `block: true`, it calls `CommunityService.block` inside the same transaction (a savepoint).
- The reported student is never told about the report.

### 3.2 What the owner sees and can do

**Member reports card** (existing `/admin` section), for chat reports only:
- the "Chat" chip and the category chip;
- the reason text;
- the reported student's display name and email, and the reporter's display name (all as today);
- the history line "{n} reports · {r} removals · {p} pauses":
  - `n` counts every report against the member;
  - `r` and `p` count `audit_log` rows `member.remove` / `chat.pause` whose `detail.userId` is the member. These come from the audit log, not `reports.outcome`, because one removal closes several reports at once.
- the current pause, if any: "Messaging paused until {date}" or "Messaging paused until lifted".

**Sort order.** Reports sort `danger` first, then oldest first.

**Show messages ({count}).** This button calls `admin.showEvidence`, which writes `audit_log` `reports.view` `{ reportId }` and returns the snapshot. Each line shows:
- "{sender display name} · {time}" and the text;
- the tag "Deleted by sender" or "Hidden by support" where it applies;
- a "Reported message" chip on the anchor.

**Actions**, all written to `audit_log`:

| Action | Effect | Audit entry |
| --- | --- | --- |
| **Dismiss** (existing) | Closes the report. | none |
| **Hide message**, per snapshot line | Hides that message from both students and marks the snapshot item `deletedBy: 'support'`. It works on open and resolved reports while evidence exists. It asks with `window.confirm()`: "Hide this message from both students?". `admin.tsx` already uses `prompt()` for removal, and the admin page is owner-only. | `chat.redact` `{ reportId, seq }` |
| **Pause messaging** | Opens a `Modal` with a `Select` "Pause length" (1 day / 7 days / 30 days / Until lifted) and a required reason (3–2000 characters). Resolves the member's open reports as `paused`. | `chat.pause` `{ userId, days, reason }` |
| **Remove from school** (existing) | Unchanged. | existing `member.remove` |
| **Lift pause**, in the new "Paused members" section | Ends the pause. | `chat.resume` `{ userId }` |

**What the owner can never see:**
- any message outside a report snapshot;
- read or unread state;
- a live thread.

*Amended 2026-09-25 by the user console:* the owner's member record (`admin.users.view`, src/server/support.ts) lists that member's chats as metadata: the other person, when the chat started, when its last message was sent, and how many messages each side sent. Opening a record needs a reason and is audited. It never includes message text, and the Help page says so ("Can support read my messages?").

Section intro copy says so. One caveat is stated honestly in `docs/OPERATIONS.md`: messages are stored unencrypted in SQLite and its backups. The operations rule is that nobody queries `chat_*` tables directly except for restores.

### 3.3 Limits

| Limit | Value | Enforcement / error |
| --- | --- | --- |
| Message length | 1–1000 characters after normalization | `BAD_REQUEST` "Write a message first." / "Messages can be up to 1,000 characters." |
| Send rate | 20 per rolling minute per sender, across all chats (one-to-one and the Global room share one budget, §11) | `countSentSince` in `global-chat.ts`: `count(*)` on `chat_messages(sender_id, created_at)` plus `global_messages(sender_id, created_at)`. `TOO_MANY_REQUESTS` "You’re sending messages too fast. Wait a minute and try again." |
| Daily volume | 500 per rolling 24 h per sender, across all chats | Same count over both tables. `TOO_MANY_REQUESTS` "You reached today’s message limit. Try again tomorrow." |
| New conversations | 20 per rolling 24 h per sender (threads where this is the sender's first message ever) | `chat_members(user_id, first_sent_at)`. `TOO_MANY_REQUESTS` "You started 20 new chats today. Try again tomorrow." |
| Retrying a send | Never counts | The idempotency lookup runs before every limit |
| Chat reports | 1 open per (reporter, thread); 10 open per reporter across all report kinds | `CONFLICT` "You already reported this chat. Support will review it." / existing `TOO_MANY_REQUESTS` "You already have ten open reports. Wait for support to review them." |
| Friend requests (existing) | 30 pending | Limits how many people one account can reach |
| Push | 60 s delay; 1 per recipient per 10 min; 20 per recipient per 24 h; none 22:00–07:00; none for muted chats or `chat_push=0`; nothing older than 24 h | Worker (§6); skipped silently |

**Normalization** is `normalizeBody` in `src/domain/chat.ts`. `ChatService.send` applies it through `bodyError`/`parseBody` (§5), not through a zod transform. When tRPC rejects input, the router's `errorFormatter` (and the same fallback in `src/client/api.ts`) shows a custom refine message as written and replaces zod's built-in wording with the generic "Some of this doesn't look right…" (`INVALID_INPUT_MESSAGE`). That is not the specific fixed string the composer needs. The router input is only `body: z.string().max(4000)`. The composer calls the same `bodyError` to disable **Send**. The steps are:
1. Convert to NFC.
2. Convert `\r\n` and `\r` to `\n`.
3. Strip C0/C1 control characters except `\n` and `\t`.
4. Strip bidi and direction-override characters: U+202A–202E, U+2066–2069, U+200E, U+200F.
5. Collapse three or more consecutive newlines to two.
6. Trim.
7. Treat a message that is empty once zero-width characters (U+200B–200D, U+2060, U+FEFF) are ignored as empty.

**Error messages never echo message text.** The tRPC `onError` handler logs `error.message`. So every chat error message is a fixed string from the table in §5. The only zod-level body check is `max(4000)`. A zod 4 `too_big` issue carries no input and shows as the generic `INVALID_INPUT_MESSAGE`, and the composer's `maxLength={COMPOSER_MAX_LENGTH}` (`CHAT.maxLength + 100`, 1100 by default; the zod cap is `max(4000, CHAT.maxLength + 100)`) makes it unreachable from the UI. The handler's `onError` body moves unchanged into an exported `logTrpcError({ path, error })` in `src/server/trpc-log.ts`, so a test can call it. A test sends invalid bodies that contain a marker string and asserts that the marker is absent from the error message and from the logged line (§9).

**Reserved display names.** Names first lose control and format characters (bidi overrides, zero-width spaces including U+FEFF, soft hyphens) before spaces are collapsed, so no double or stray space is left; tabs and line breaks become spaces. Kept are a zero-width joiner or non-joiner after a letter of a non-Latin script (Persian, Urdu, Hindi and Malayalam names need them), a zero-width joiner inside an emoji sequence (skin tones included), and a subdivision flag's tag characters. Each name must keep at least one letter or number, so a name cannot read backwards or render blank. `Service.profile` then rejects a display name that is new or changed if any of its words, after folding (NFKD, lowercase, accents removed, Cyrillic and Greek lookalikes mapped to Latin with `foldConfusables` from `chat-filter.ts`, and, in a second pass, digits standing in for letters) and removing punctuation inside the word (so "s.u.p.p.o.r.t", "Ѕuррort" and "Supp0rt" become "support"), is one of `quasar`, `support`, `admin`, `administrator`, `moderator`, `staff` or `official`, or splits exactly into those words ("QuasarSupport"), including with digits stuck to either end ("Support2", "QuasarSupport1", "Staff99"). Runs of single spaced-out letters ("S u p p o r t") are read together. The error is `BAD_REQUEST` "Choose a display name that doesn’t mention Quasar or support." A name that is already stored and unchanged is never rejected, so existing students can still save their full name. "Stafford" and "Badminton" pass, because only whole words are checked. This is the second scope cut (§8).

### 3.4 Mute and pause

**Mute** belongs to the student, per chat and per viewer:
- no pushes for that chat;
- the chat is excluded from the shell badge;
- the unread pill in the list turns grey instead of disappearing;
- the student can undo it at any time.

**Message notifications** (`users.chat_push`) is the account-wide switch. It turns every chat push off for every browser and leaves task reminders alone.

**Pause** is support's sanction, per account and across schools:
- Sending fails with `FORBIDDEN`. Everything else keeps working.
- It expires by time comparison, so no job is needed.
- The student sees "Support paused your messaging until {date}." or, with no end date, "Support paused your messaging."

### 3.5 Retention and deletion

The worker step `pruneChat(db, now)` runs every 60 s cycle, in one transaction. The first four statements use the indexes in §4 (`chat_messages_created`, `chat_messages_deleted`, the existing `reports_open(resolved_at, …)` and `chat_threads_last`). The last one uses `notification_deliveries_entity_updated(entity_id, updated_at)` (migration 9). `deliverDue` deletes reminder rows more than 2 days past their instant and `deliverSupport` deletes support rows after 7 days, both through `notification_deliveries_reminder_at`, so the table stays small:

```sql
DELETE FROM chat_messages WHERE created_at < :now_minus_180d;
UPDATE chat_messages SET body='' WHERE deleted_at IS NOT NULL AND deleted_at < :now_minus_30d AND body <> '';
UPDATE reports SET evidence=NULL WHERE evidence IS NOT NULL AND resolved_at IS NOT NULL AND resolved_at < :now_minus_180d;
DELETE FROM chat_threads WHERE last_message_at < :now_minus_180d
  OR (last_message_at IS NULL AND created_at < :now_minus_180d);    -- cascades chat_members and any remaining chat_messages
DELETE FROM notification_deliveries WHERE entity_id='chat:messages' AND updated_at < :now_minus_2d;
```

`coalesce(last_message_at, created_at)` is not used, because it can't use `chat_threads_last`.

### 3.6 Links and media

- Text is rendered as React text nodes inside a `whitespace-pre-wrap break-words` element. There is no HTML and no markdown.
- `linkParts(text)` in `src/domain/chat.ts` splits the text on `/https:\/\/[^\s<>"]+/g`. It then:
  - strips trailing `.,;:!?)]}'"` from each match;
  - keeps a match as a link only if `new URL()` parses it with `protocol === 'https:'` and no username or password.
- There are no attachments and no fetching.

### 3.7 Abuse cases considered

| Case | Handling |
| --- | --- |
| A stranger or adult cold-messages a minor | Impossible in one-to-one chat without an accepted friendship. Requests go only to schoolmates, with a cap of 30 pending. The "Not verified" chip shows in every thread. There is no presence data (D10). The Global chat room (§11) is the exception: anyone with names can post where every member reads, across schools, but cannot open a private chat from it. The owner can edit or remove room messages, slurs are censored, and a member can mute the room. |
| Harass, then block or unfriend the victim | The victim keeps a closed row with Report for 30 days (D7). The report needs only `member`. |
| Harass, then delete | The text is kept 30 days, and the snapshot includes it marked "Deleted by sender". A snapshot taken before the deletion is frozen. |
| Harassment after a block | `access` fails on every read and write. Phase-3 `request` refuses re-friending. |
| Block probing ("did they block me?") | Unfriend, block and removal all give "This chat is closed." and an identical closed row. The row's **Add friend** action, like a friend request from People, fails with "This member is not available." when the other person blocked the viewer; this is accepted, because People already answers the same way (D7). |
| Flooding one person | 20/minute and 500/day. Pushes collapse to 1 per 10 minutes and 20 a day, and none at night. Mute. |
| Spraying many friends | 20 new conversations per day. |
| Retry storms or double taps creating duplicates | `UNIQUE(sender_id, id)` with client IDs. A retry returns the original message. |
| Phishing, tracking or `javascript:` links | Only `https` is clickable, and the full URL is visible. Nothing is fetched. There are no images. |
| Spoofed text (bidi overrides, invisible messages) | Stripped or rejected on the server. |
| Impersonating Quasar or support | Reserved-name rule. Support has no chat account. Help FAQ: "Can support read my messages?" |
| False, bombing or retaliatory reports | 1 open report per thread and 10 per reporter. The snapshot shows both sides. The history line shows patterns. The owner can dismiss. |
| Self-harm or threats | The `danger` category sorts first for the owner and shows 911/988 to the reporter. |
| A paused or removed student makes a new Google account | They must join the school and be accepted as a friend again. This is an accepted residual risk. The victim can report and block again. |
| Owner overreach | No browse API. Evidence views are audited. A router-shape test runs. Encryption at rest is a non-goal, stated honestly. |
| A push leaks content on a lock screen | The payload is `{"kind":"chat","tag":"quasar-chat"}`, and the service worker shows fixed text. |
| A shared computer | Nothing about chat persists on the device (D5). |
| Account switch in another tab | Every chat procedure is `accountScoped`. The workspace poll sends the tab back to sign-in within 15 s. |
| Grooming that moves to another app ("add me on snap") | Cannot be prevented. Report and block cover it. Keyword detection is a non-goal. |

---

## 4. Data model (migration 6)

Migration 6 goes in `migrate` (called by `openDatabase`) right after migration 5. Every step of `migrate` runs inside one `BEGIN IMMEDIATE` transaction (see [ARCHITECTURE.md](ARCHITECTURE.md#persistence-and-authorization)), so a second process opening the file at the same time waits instead of racing the guarded `ALTER`s. It is additive and safe to run twice (`IF NOT EXISTS`, plus `ALTER`s guarded by `pragma table_info`, as in migrations 4 and 5). It runs as three steps in this order, because the indexes on `reports` need the new columns:
1. `db.exec` the four `CREATE TABLE` statements and their indexes.
2. Run the guarded `ALTER`s.
3. `db.exec` the two `reports` indexes and the `schema_migrations` insert.

The naming follows the existing tables: snake_case, ISO-text timestamps, `REFERENCES users(id)` without `ON DELETE`, because no user row is ever deleted, and `ON DELETE CASCADE` only from child to parent inside the chat tables.

```sql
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

-- Each guarded by pragma table_info(...):
ALTER TABLE reports ADD COLUMN thread_id TEXT;     -- no FK on purpose: pruning a thread must not be blocked by an old report
ALTER TABLE reports ADD COLUMN evidence TEXT;      -- frozen JSON snapshot; NULL for profile reports and after the 180-day purge
ALTER TABLE reports ADD COLUMN category TEXT;      -- 'danger'|'bullying'|'sexual'|'spam'|'other'; NULL for phase-3 profile reports
ALTER TABLE users ADD COLUMN chat_push INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS reports_thread ON reports(reporter_id, thread_id, resolved_at);
CREATE INDEX IF NOT EXISTS reports_reported ON reports(reported_id, resolved_at);
INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(6, datetime('now'));
```

- **`chat_threads`** has one row per unordered pair, created lazily on the first send or mute. `revision` is the thread's change counter. It goes up on every insert, delete and support hide, and it is the cursor that thread polls resume from. `last_message_at` drives list order, the 30-day closed rows and pruning.
- **`chat_members`** holds each person's state in a thread:
  - `last_read_seq` drives unread counts;
  - `notified_seq` stops the same messages from being pushed twice;
  - `muted` switches off pushes and the badge;
  - `first_sent_at` enforces the 20-new-conversations limit.

  It is state, never a grant of access.
- **`chat_messages`** holds each message:
  - `seq` gives the global order and is used for ordering, the read marker, paging and report windows;
  - `id` is the client-generated UUID, and `UNIQUE(sender_id, id)` makes sends idempotent without letting one sender collide with another;
  - `revision` is the thread revision at insert or at the last delete or hide;
  - `body` survives deletion until the 30-day prune.
- **`chat_pauses`** is support's messaging pause, one row per student. `until IS NULL` means until lifted. An expired row is just ignored and gets replaced on the next pause.
- **`reports` (extended)**: chat reports reuse the phase-3 inbox, the 10-open cap and the removal flow.
  - `thread_id` marks a chat report.
  - `evidence` holds the snapshot.
  - `category` drives the sort and the chip.
- **`users.chat_push`** is the account-wide "Message notifications" switch.
- **`notification_deliveries` (reused, no schema change):**
  - Chat pushes claim rows with `entity_id='chat:messages'`. The colon cannot appear in a task ID (`/^[a-zA-Z0-9_-]{1,100}$/`), so these rows never collide with reminder rows.
  - `reminder_at` holds the ISO start of the 10-minute window.
  - `deliverDue` selects from `entities`, so it never touches these rows.

---

## 5. API

### Shared module: `src/domain/chat.ts` (used by client and server)

```ts
export const CHAT = {
  maxLength: 1000, perMinute: 20, perDay: 500, newChatsPerDay: 20,
  page: 50, maxChanges: 200, evidence: 30, evidenceBefore: 15, evidenceAfter: 14,
  retentionDays: 180, deletedTextDays: 30, evidenceDays: 180, closedRowDays: 30,
  pushDelayMs: 60_000, pushWindowMs: 600_000, pushPerDay: 20, quietStart: 22, quietEnd: 7,
  fallbackTimeZone: 'America/New_York', requiresVerification: false, linkify: true,
} as const;
// Limit copy built from CHAT, so changing a number changes what users read:
export const TOO_LONG_MESSAGE: string;            // `Messages can be up to ${CHAT.maxLength.toLocaleString('en-US')} characters.`
export const TOO_MANY_NEW_CHATS_MESSAGE: string;  // `You started ${CHAT.newChatsPerDay} new chats today. Try again tomorrow.`
export const COMPOSER_MAX_LENGTH: number;         // CHAT.maxLength + 100, the composer and global-edit Textarea maxLength
export function normalizeBody(raw: string): string;          // §3.3
export function linkParts(text: string): Array<{ text: string; href?: string }>;  // §3.6
/** Fixed-string problem for a normalized body, or null. Used by the composer (disable Send) and by ChatService. */
export function bodyError(normalized: string): 'Write a message first.' | typeof TOO_LONG_MESSAGE | null;
  // empty after ignoring U+200B–200D, U+2060, U+FEFF → 'Write a message first.'; length > CHAT.maxLength → TOO_LONG_MESSAGE
/** Server side: normalizeBody + bodyError, throwing TRPCError BAD_REQUEST with the fixed string. Never echoes input. */
export function parseBody(raw: string): string;                   // lives in src/server/chat.ts (needs TRPCError)
export const rawBodySchema = z.string().max(Math.max(4000, CHAT.maxLength + 100)); // the only zod check on the body
export const reportCategorySchema = z.enum(['danger', 'bullying', 'sexual', 'spam', 'other']);
export const REPORT_CATEGORIES: Record<ReportCategory, { label: string; short: string }> = {
  danger: { label: 'Someone may be in danger', short: 'Danger' },
  bullying: { label: 'Bullying or harassment', short: 'Bullying' },
  sexual: { label: 'Sexual content', short: 'Sexual content' },
  spam: { label: 'Spam or scam', short: 'Spam' },
  other: { label: 'Something else', short: 'Other' },
};
```

### Types (`src/server/chat.ts`)

```ts
export type ChatPeer = { id: string; displayName: string; fullName: string | null; verified: boolean };
export type ChatMessage = { id: string; seq: number; revision: number; fromMe: boolean; body: string | null; createdAt: string;
  deletedBy: 'sender' | 'support' | null };                       // body null when deleted or hidden
export type ChatPause = { until: string | null };                  // ISO; null = until lifted
export type InboxRow =
  | { state: 'open'; peer: ChatPeer; lastMessage: { fromMe: boolean; preview: string | null; createdAt: string;
      deletedBy: 'sender' | 'support' | null } | null;             // deletedBy picks "Message deleted" or "Hidden by support"
      unread: number; muted: boolean }                             // preview ≤ 120 chars, null when deleted
  | { state: 'closed'; userId: string; displayName: string; lastAt: string;
      reopen: 'unblock' | 'friend' | null };                       // how the viewer can reopen it (§2 Reopen)
export type ReopenResult = { unblocked: boolean; friendState: 'friends' | 'requested' };
export type EvidenceItem = { seq: number; senderName: string; fromReported: boolean; body: string; createdAt: string;
  deletedBy: 'sender' | 'support' | null; anchor: boolean };
```

`ChatService` has the constructor `(service: Service, now = () => new Date())`, so tests control the clock. The router always builds it with the real clock (`new ChatService(ctx.service)`), so time-dependent tests call `ChatService` methods directly, and router-caller tests cover binding and permissions. `pruneChat(db, now)` is exported separately for the worker. Reads that return data together with a cursor (`thread`, `inbox`) run inside one `db.transaction`, so the returned `revision` matches the returned rows. `ChatPeer.verified` and `fullName` use `CommunityService.isVerified` and the phase-3 both-verified rule. `audit_log.school_id` is nullable, so chat audit rows write `reports.school_id`, or the member's current school, or `NULL`. They insert directly, because `Service.audit` is private and requires a school.

### Procedures

Every `chat.*` procedure is **`accountScoped`**, so every input also carries `accountId: z.uuid()`. Admin queries use the existing `admin` middleware. Admin mutations use `adminScoped` (§2), so their inputs also carry `accountId`. `userId` is always `z.uuid()`. A procedure with no input beyond `accountId` is written `accountScoped.query(...)` with no extra `.input`.

| Procedure | Kind | Input (plus `accountId`) | Returns |
| --- | --- | --- | --- |
| `chat.inbox` | query | none | `{ rows: InboxRow[]; unreadChats: number; unreadAt: string; pause: ChatPause \| null; global: GlobalSummary }`. `global` is the global room's `{ lastMessage, unread, muted }` summary (§11), added by the router. `unreadAt` is the server's ISO time when the count was computed (§6). `rows` holds, in order: open rows with messages, newest first; closed rows (`last_message_at` within 30 days), newest first; then friends with no messages, by name. A thread with `last_message_at IS NULL`, created by `mute`, counts as "no messages" and never becomes a closed row. |
| `chat.thread` | query | `{ userId, after?: z.number().int().min(0), before?: z.number().int().positive() }`, with a refine that forbids both | `{ peer: ChatPeer; messages: ChatMessage[] /* ascending seq */; revision: number; lastReadSeq: number; hasEarlier: boolean; reset: boolean; muted: boolean; pause: ChatPause \| null }`. See the cursor rules after this table. |
| `chat.send` | mutation | `{ userId, clientId: z.uuid(), body: rawBodySchema }`, then `parseBody` in the service | `{ message: ChatMessage }`. The message includes its per-message `revision`. The client advances its polling cursor only from thread responses, so it cannot skip incoming messages. |
| `chat.delete` | mutation | `{ userId, messageId: z.uuid() }` | `{ deleted: true, message: ChatMessage }` |
| `chat.read` | mutation | `{ userId, seq: z.number().int().min(0) }` | `{ unreadChats: number; unreadAt: string }` |
| `chat.mute` | mutation | `{ userId, muted: z.boolean() }` | `{ muted: boolean; unreadChats: number; unreadAt: string }`. Muted chats are left out of the badge, so the new count comes back with the answer (§6). |
| `chat.report` | mutation | `{ userId, category: reportCategorySchema, note: z.string().trim().max(2000).default(''), seq: z.number().int().positive().optional(), block: z.boolean() }` | `{ blocked: boolean }`. With `seq`, the snapshot is the anchored window. Without it, the latest 30. |
| `chat.reopen` | mutation | `{ userId }` | `ReopenResult` (`{ unblocked, friendState: 'friends' \| 'requested' }`). Lifts the viewer's own block, then sends a friend request or accepts a waiting one (§2 Reopen). |
| `chat.setPush` | mutation | `{ enabled: z.boolean() }` | `{ enabled: boolean }` |
| `admin.reports` | query (extended) | none | Each row gains `isChat: boolean; category: ReportCategory \| null; evidenceCount: number; history: { reports: number; removals: number; pauses: number }; pause: ChatPause \| null`. Rows sort `danger` first, then by `createdAt`. **It contains no message text.** |
| `admin.showEvidence` | mutation (`adminScoped`) | `{ reportId: z.uuid() }` | `{ items: EvidenceItem[] }`. Writes `audit_log` `reports.view`. Returns `NOT_FOUND` "This report has no messages." for non-chat or purged reports. |
| `admin.redactMessage` | mutation (`adminScoped`) | `{ reportId: z.uuid(), seq: z.number().int().positive() }` | `void`. Updates the message (`deleted_at`, `deleted_by='support'`, revision bump) and the snapshot item in one transaction. If the message was already pruned, only the snapshot changes. |
| `admin.pauseChat` | mutation (`adminScoped`) | `{ userId: z.uuid(), days: z.union([z.literal(1), z.literal(7), z.literal(30)]).nullable(), reason: z.string().trim().min(3).max(2000) }` | `void`. Upserts `chat_pauses`, resolves the member's open reports with `outcome='paused'`, and writes `chat.pause`. |
| `admin.liftChatPause` | mutation (`adminScoped`) | `{ userId: z.uuid() }` | `void`, with the audit entry `chat.resume` |
| `admin.chatPauses` | query (admin) | none | `Array<{ userId; displayName; email; until: string \| null; reason; createdAt }>` for active pauses only |

**`chat.thread` cursor rules:**
- With no cursor, it returns the latest 50 by `seq`.
- `before` (a `seq`) returns the 50 older messages.
- `after` (a revision) returns every message whose `revision > after`, which covers new, deleted and hidden messages.
- More than 200 changes returns `reset: true` with the latest page.
- A friend pair that has no thread yet returns empty with `revision: 0`.
- `after` greater than the thread's current revision (the thread was pruned and recreated, or never existed) returns `reset: true` with the latest page, so a stale cursor can never hide new messages.
- `hasEarlier` is meaningful only for pages: no cursor, `before`, or a `reset: true` response. An `after` poll without a reset always returns `hasEarlier: false`, and the client keeps its own value.

**Changes to existing procedures:**
- `community.profile` also returns `hasChat: boolean`, which is true when the pair's thread exists and has `last_message_at IS NOT NULL`.
- The workspace `community` summary gains `unreadChats: number` and `chatPush: boolean`. `unreadChats` is computed by the same SQL as `chat.inbox.unreadChats`: the number of accessible, unmuted threads that have at least one message with `sender_id <> me`, `seq > last_read_seq` and `deleted_at IS NULL`. It also gains `unreadAt` (server ISO time, §6). `summary()` also runs for students who are still onboarding, so this SQL must not call `service.ready()` and returns 0 for them.
- `Service.profile` gains the reserved-name check (§3.3).

**The `chat.send` transaction runs in this order:**
1. Reject a self-message (`BAD_REQUEST` "You cannot message yourself."). This runs before `access`, because `access` condition 2 would otherwise turn it into `NOT_FOUND`. The same order applies to `thread`, `read`, `mute` and `report`. Then `parseBody(body)`, because the idempotency check compares normalized bodies. Neither step reveals anything about the other person.
2. `access`.
3. The idempotency lookup on `(sender_id, clientId)`:
   - the same thread and the same normalized body returns the stored message, even if it has since been deleted;
   - anything else gives `BAD_REQUEST`.
4. `notPaused`.
5. Rate limits (minute, day, then new conversation if `first_sent_at IS NULL`).
6. Make sure the thread and both member rows exist.
7. Increment the thread's `revision` and insert the message with it.
8. Set the thread's `last_message_at`.
9. Set the sender's `last_read_seq` to the new `seq`, and fill `first_sent_at` if it is empty.

### Error codes

Messages are shown to the student exactly as written, and none of them contains message text.

| Code | Message | When |
| --- | --- | --- |
| `UNAUTHORIZED` | Existing account-change and sign-in messages | `accountId` mismatch, or not signed in |
| `NOT_FOUND` | "This chat is closed." | `access` or `member` fails; deleting a message you don't own; `chat.report` with a `seq` outside the thread |
| `NOT_FOUND` | "Member not found." | `admin.pauseChat` / `admin.liftChatPause` for an unknown user (existing wording from `removeFromSchool`) |
| `NOT_FOUND` | "This message is not in this report." | `admin.redactMessage` with a `seq` that is not in the snapshot |
| `NOT_FOUND` | "This report has no messages." | `admin.showEvidence` on a non-chat or purged report |
| `FORBIDDEN` | "Support paused your messaging." | Sender is paused. The client shows the date from `pause.until`. |
| `FORBIDDEN` | "Owner access is required." | Admin procedures (existing) |
| `TOO_MANY_REQUESTS` | "You’re sending messages too fast. Wait a minute and try again." | More than 20 per minute |
| `TOO_MANY_REQUESTS` | "You reached today’s message limit. Try again tomorrow." | More than 500 per day |
| `TOO_MANY_REQUESTS` | "You started 20 new chats today. Try again tomorrow." | A 21st new conversation in 24 h |
| `TOO_MANY_REQUESTS` | "You already have ten open reports. Wait for support to review them." | Existing report cap |
| `BAD_REQUEST` | "Write a message first." / "Messages can be up to 1,000 characters." | Body validation |
| `BAD_REQUEST` | "A retry ID cannot be reused for a different message." | `clientId` reused with a different body or thread |
| `BAD_REQUEST` | "This chat has no messages to report." | `chat.report` whose snapshot would be empty |
| `BAD_REQUEST` | "You cannot message yourself." | `userId` is the viewer |
| `BAD_REQUEST` | "You cannot report your own message." | The report anchor is the reporter's own message |
| `BAD_REQUEST` | "Choose a display name that doesn’t mention Quasar or support." | Reserved-name rule |
| `CONFLICT` | "You already reported this chat. Support will review it." | An open chat report for this (reporter, thread) already exists |

### Client transport: `src/client/api.ts`

```ts
links: [splitLink({
  condition: op => op.path === 'chat.send',
  true: httpLink({ url: '/api/trpc' }),
  false: httpBatchLink({ url: '/api/trpc' }),
})]
```

A send is never batched with a poll. With `httpBatchLink` alone, the URL could be `/api/trpc/workspace,chat.send?batch=1`. With the split, the send's `AbortSignal.timeout(15_000)` and Playwright's `page.route('**/api/trpc/chat.send*')` both hit exactly one request.

Every link also wraps `fetch` in `timedFetch` (`api.ts`): a request that has no answer after `REQUEST_TIMEOUT_MS` (30 s) aborts with a `TimeoutError`, which `isTransportFailure` treats as a transport failure. Without it, a request stuck on a half-open connection would hold the workspace sync lock and the pollers' in-flight guard until the browser gave up, minutes later. `scan.schedule` travels alone through its own `httpLink` with `SCAN_TIMEOUT_MS` (120 s), because the server waits up to 90 s for the model.

**Through the Cloudflare tunnel and the service worker.** Queries stay GET requests through `httpBatchLink`. Each poll is one short request, and there is no long-lived connection for the tunnel's idle timeout to cut. `route.ts` already sends `Cache-Control: no-store` on every tRPC response, so neither Cloudflare nor the browser HTTP cache stores chat data. `public/sw.js` never intercepts `/api/` (its fetch handler only touches navigations to the shell paths `/`, `/admin` and `/help`, which it pre-caches, and public static assets), and that stays unchanged.

---

## 6. Delivery

### Transport: SSE-triggered polling

Amended 2026-10-16: `GET /api/chat/events` streams notifications from an in-process bus cached on `globalThis`, shared across Next route and service modules in the single production Node process. Writes notify only after their SQLite transaction commits. Each event wakes the existing tRPC poll, which still checks permissions and returns message revisions. The intervals below remain the fallback for disconnections, missed events, deploys and changes originating outside this process. Multiple web processes would need a shared bus.

The route resolves the validated session account with `getUserId()`, exactly the account that tRPC's `accountScoped` requires. There is no acting-account override or caller-selected account. Signed-out requests return 401; cross-site requests return 403. The stream sends `retry: 3000` first and a comment heartbeat every 25 seconds, with `Cache-Control: no-cache, no-transform`, `Connection: keep-alive` and `X-Accel-Buffering: no`. Each account may have eight streams; opening another closes its oldest. Abort, cancellation and stalled readers release their subscription and timer. CSP permits same-origin connections and the service worker does not intercept API routes.

Frames use `event: chat` and JSON data with exactly `{ "kind": "peer" | "group" | "global", "key": string }`. No message text, names, reaction contents or typing state travel in a frame. Peer changes notify the other member with the actor's user ID as `key`, including typing and read receipts. Group changes notify current members with the group ID; read changes exclude the reader. Global changes broadcast to every subscribed account with `{ "kind": "global", "key": "global" }`. Global has no typing or receipt events. Mute changes are silent. Support redactions notify the affected conversation's members.

`src/client/chat-events.ts` exports `connectChatEvents(onEvent, onState?)` and `ChatEvent`, without React. EventSource handles ordinary network reconnects; a terminal closed connection retries from 3 seconds up to 30 seconds. The helper closes after a minute hidden, reopens when visible, and returns a disposer. The client integration should dispatch the existing `quasar:chat-activity` event or call the matching thread's `pollNow` on a notification. Poll immediately on reconnect too, because notifications are not replayed. Keep one shared connection per page where possible; separate inbox and thread consumers should share it. The authorized tRPC response remains the source of message data.

### Poll schedule

`src/components/use-chat.ts` exports `useChatInbox` and `useChatThread`.

| What | Interval | Runs only when |
| --- | --- | --- |
| Open thread: `chat.thread({ after: revision })` | 4 s | The thread is mounted, `document.visibilityState === 'visible'` and `state.online` |
| List: `chat.inbox` | 10 s | The list pane is mounted (desktop: always inside Messages; phone: when no thread is open), visible and online |
| Badge everywhere else | 15 s | The existing workspace `synchronize` loop (`community.unreadChats`) |

**Scheduling and backoff:**
- Polls use a chained `setTimeout`, not `setInterval`, with a single in-flight guard. An `AbortController` cancels the request when the thread changes or the view unmounts.
- A transport error doubles the delay (4 → 8 → 16 → 30 s cap for the thread; 10 → 20 → 30 s for the list). The delay resets on success.
- After 2 consecutive failures the header shows "Reconnecting…".

**An immediate poll fires on:**
- an SSE chat notification or reconnection;
- `visibilitychange` to visible;
- `state.online` turning true. This is an effect dependency, not a raw `online` listener, because `use-workspace` flips `online` in its own listener and a raw listener would race it and skip the poll;
- opening a thread;
- a successful send;
- the `quasar:chat-activity` window event. Tracker dispatches it when the service worker posts `{ type: 'CHAT_ACTIVITY' }`, and also calls `session.synchronize()` so the badge updates.

**Special responses:**
- `reset: true` replaces the local message list with the latest page.
- **Merging `after` results:** each changed message replaces the local one with the same `seq`, or is inserted in `seq` order. A change whose `seq` is below the lowest loaded `seq` while `hasEarlier` is true is dropped, because it belongs to a page that isn't loaded and will arrive fresh when that page loads. The local `revision` becomes the response's `revision`.
- `NOT_FOUND` switches the thread to the closed state (§7).
- `UNAUTHORIZED` calls `state.refresh()`, which goes to sign-in through the existing flow.
- Several tabs can poll at once safely, because `chat.read` stores a `max()`.

### Send and reconcile (the composer's state machine)

**State and ordering:**
- Each outgoing message is `{ clientId, body, status: 'pending' | 'failed', error?, retryable }`, held in the `use-chat` module map and keyed by `${accountId}:${userId}`. It survives switching threads, but not a reload. When `use-chat` mounts with a different `accountId` from the one in the map, it clears the whole map (pending sends and drafts). Sign-out and account switches therefore never leave another account's text in memory.
- Sends go one at a time, in order, with `signal: AbortSignal.timeout(15_000)`.
- On success, the pending bubble becomes the server message, deduplicated by `id`.

**Failures:**

| Failure | What happens |
| --- | --- |
| Network error, timeout or 5xx (classified with `isTransportFailure` from `api.ts` where it exists, otherwise a `TRPCClientError` with no `data`, or an `AbortError`/`TimeoutError`) | One automatic retry after 2 s with the same `clientId`. If that fails too: "Not sent." with **Retry** and **Discard**. |
| `TOO_MANY_REQUESTS` | **Retry** and **Discard**, with the server message. |
| `NOT_FOUND`, `FORBIDDEN` or `BAD_REQUEST` | **Discard** only, with the server message. |

- A failure also marks every message queued behind it as failed, which preserves order. **Retry** resends all failed messages in order.
- Only **Retry** and reconnecting resend a failed message. Sending a new message never does, so a message the student left at "Not sent." is never sent behind their back. While a retryable failed message exists, a new message joins the queue as failed ("Not sent.", with Retry and Discard) behind it, and **Retry** sends them all in order.
- When `state.online` turns from false to true, messages that failed for network reasons retry automatically, in every thread of the account, not only the open one (`resumeChatSends(accountId)` in `use-chat.ts`, called by Tracker). This is safe because their IDs are unchanged. A new message queued behind them joins that retry only when everything ahead of it failed for network reasons, so it can never overtake a rate-limited message. Opening a thread never resends anything.
- **Lost response:** if a poll returns a message whose `id` equals a pending or failed `clientId`, that bubble becomes sent.

### Unread counts and the badge

**The count is conversations, not messages.** It is the number of accessible, unmuted chats with at least one unread incoming message. The labels are "1 unread chat" and "{n} unread chats", and the badge shows "99+" above 99.

**Sources.** Tracker keeps `chatUnread = { n, at }` and takes the one with the latest `at` from three sources:
- the workspace context (`context.community.unreadChats` / `context.community.unreadAt`);
- `chat.inbox` (`unreadChats` / `unreadAt`);
- `chat.read`'s return value (`unreadChats` / `unreadAt`), and the same pair from `global.read`, `chat.mute` and `global.mute`, so reading the room or muting a chat updates the badge at once, even on a phone where the list is unmounted.

Every `unreadAt` is stamped **by the server** (`new Date().toISOString()`) when it computes the count. There is one server and one SQLite writer, so a later stamp always reflects every write committed before it. A workspace response computed before a newer `chat.read` cannot bring back a stale count, whatever order the responses arrive in. `use-workspace.ts` needs no change. Equal stamps keep the current value.

**Marking read.** The thread calls `chat.read` with the highest incoming `seq` when three things hold: new incoming messages have rendered, the page is visible, and the log is scrolled within 80 px of the bottom.

**Offline.** The badge is hidden while offline, on both the dock's People tab and the sidebar item.

### Push notifications (inside the existing single worker cycle)

`jobs.ts` stays **one sequential loop**: `calendar.refreshDue` → `notifications.deliverDue` → `notifications.deliverChat` → `notifications.deliverSupport` → `chat.prune`. Each step is wrapped in its own `try`: `deliverChat` and `chat.prune` report `onError('chat')`, and `deliverSupport` reports `onError('support')` (so the worker logs "Quasar support background job failed"). The `Jobs` type gains `notifications.deliverChat`, `notifications.deliverSupport` and `chat.prune`, and `startJobs`' default wires in `new NotificationService(db)` and `{ prune: now => { pruneChat(db, now); pruneGlobalChat(db, now); } }`. There is no second loop and no `stop()` change.

`NotificationService.deliverChat(now = new Date())` reuses VAPID, `sendPush`, `push_subscriptions`, the claim SQL and the 404/410 cleanup. It returns `{ sent, failed }` and does nothing when VAPID is off. For each recipient R with at least one subscription and `users.chat_push = 1`:

1. **Quiet hours.** Skip R if the local hour in R's school `schedule.timeZone` (fallback `America/New_York`) is in [22, 7). The messages wait until 07:00.
2. **Rate.** Look at R's `notification_deliveries` rows with `entity_id='chat:messages'` and `status='sent'`. Skip R if the latest `updated_at` is under 10 minutes ago, or if `count(DISTINCT reminder_at)` in the last 24 h is 20 or more.
3. **Candidates.** R's threads where the pair has `access`, R's `muted = 0`, and a message from the other person has:
   - `seq > max(last_read_seq, notified_seq)`;
   - `deleted_at IS NULL`;
   - `created_at <= now − 60 s` and `created_at >= now − 24 h`.

   If there are none, skip R.

   Muted threads, a recipient with no school (quiet hours use the fallback zone) and a recipient with no `chat_members` row (no thread yet) are all simply absent from this query.
4. **Claim.** Per subscription, claim `(R, 'chat:messages', windowStart = floor(now / 10 min) as ISO, subscription_id)` with the exact existing `INSERT … ON CONFLICT DO UPDATE … WHERE status!='sent' AND attempts<5 AND updated_at<leaseCutoff` statement. If the claim is not granted, skip that subscription, because another worker has it or it was already sent in this window. Because each window starts a fresh row, the per-row cap alone would let a failing browser retry in every window. So before the claim, `CHAT_FAILED_ATTEMPTS_SQL` adds up the subscription's unsuccessful `chat:messages` attempts from the last 24 h, counting only those after its latest `sent` row. If 5 or more of them ended in a permanent refusal (HTTP 400, 401, 403 or 413, for example a 403 after a VAPID rotation), the subscription is skipped until those rows leave the 24 h window or it gets a successful push. If 5 or more failed for any other reason (a 5xx, a 429, or a network error or timeout on the server), it is skipped only while its latest failure is less than 30 minutes old (`CHAT_TRANSIENT_BACKOFF_MS`). A provider or network outage therefore costs one retry every half hour, and pushes resume within about 30 minutes of the outage ending.
5. **Recheck, then send.** Re-run the candidate query so that a read, mute, unfriend or block that happened meanwhile wins. Then send `{"kind":"chat","tag":"quasar-chat"}` with `TTL: 3600`, `urgency: 'normal'` and `timeout: 15_000`. Mark the row `sent`, or `failed` with an error code but no text. If the recheck finds no candidates, delete the claimed row, so an empty window never counts toward the 10-minute or 20-a-day caps. A 404/410 deletes the subscription, as `deliverDue` does.
6. **Record.** After at least one successful send to R, set `notified_seq` to the highest candidate `seq` in each candidate thread, so the same messages are never pushed twice, even after a restart.

**`public/sw.js` changes:**
- The shown text comes from a fixed table keyed by `payload.kind`. Anything unknown, including today's reminder payload, falls back to the reminder text.

  | `kind` | Title | Body | Tag | URL |
  | --- | --- | --- | --- | --- |
  | `chat` | "Quasar" | "You have new messages. Open Quasar to read them." | `quasar-chat`, with `renotify: true`, so a push that replaces an older one still alerts. The server already limits pushes to one per 10 minutes. | `/#messages` |
  | `support` (owner only) | "Quasar support" | "A new support request is waiting. Open the support page to review it." | payload tag, falling back to `quasar-support`, with `renotify: true` | `/admin` |
  | reminder (unchanged) | "Quasar reminder" | "You have a task reminder. Open Quasar to view it." | payload tag | `/#tasks` |

- On a `chat` push, the worker also runs `clients.matchAll({ type: 'window' })` and sends `postMessage({ type: 'CHAT_ACTIVITY' })` to each client, so an open tab refreshes the badge at once (`session.synchronize()`). The thread and list pollers also poll at once, but only if the tab is visible. The notification is still shown, because `userVisibleOnly` requires it. Tracker listens with `navigator.serviceWorker?.addEventListener('message', …)` only when `serviceWorkerEnabled` (as `use-workspace` does). Without a service worker, the badge simply waits for the 15 s poll.
- `notificationclick` opens `event.notification.data.url` only if it is in `['/#tasks', '/#messages', '/admin']`. Otherwise it opens `/#tasks`. It focuses and navigates an open Quasar tab that the worker controls. A tab it does not control (one opened with a hard reload) cannot be navigated, so it is skipped, and when there is no usable tab or navigating fails, a new window opens at the target.

**End-to-end latency:**
- inside an open thread: about 4 s;
- the badge elsewhere in the app: about 15 s, or immediately after a push arrives in that browser;
- a push: about 1–2 minutes (60 s delay plus the 60 s worker cycle), then at most 1 per 10 minutes.

---

## 7. UI

### Where chat lives

**Phone (below `lg`).** The dock (`PhoneDock` in `phone-dock.tsx`) is Schedule, Tasks, a raised Today button, Classes and People. People covers both `messages` and `people`: a Chats / Friends switch (`DockGroupSwitch`) sits at the top of both views, and the tab opens on Chats while anything is unread, otherwise on whichever half was used last on this device. Classes covers `classes` and `school` the same way (My classes / School). Routes are unchanged, so `/messages` and `/school` still work. The People tab's dot counts unread chats plus friend requests; its hidden description (`DOCK_COUNT_IDS.people`) reads both, for example "1 unread chat, 1 friend request".

**Badge accessibility** matches across surfaces. Counts live in hidden spans referenced by `aria-describedby`: `COUNT_IDS` in `shell.tsx` for the sidebar (`messages: 'nav-chat-count'` holds "1 unread chat" / "{n} unread chats"), and `DOCK_COUNT_IDS` in `phone-dock.tsx` for the dock.

The Playwright locator follows the same choice (§7, Accessible names).

Why this layout: the original top-bar icon sat in the corner a thumb can't reach. The owner picked it from five mockups (`mockups/messages-entry.html`). A 7th tab was too cramped at 360 px, and folding School into Classes keeps the dock symmetric around Today.

**Desktop (`lg` and up).** Messages is a 7th sidebar item after People (`VIEW_ICONS.messages = 'message'`), with a `SidebarMenuBadge` like the ones on Tasks and People.

**Routing.** The `View` union gains `'messages'`, and `VIEWS` gains `{ id: 'messages', label: 'Messages' }` last. The sidebar maps all of `VIEWS`; the phone dock groups them itself (`DOCK_GROUPS`). `parseHash` already resolves any `VIEWS` id, so no routing code changes. `Shell` gains the props `chatUnread: number | null` (`null` while offline, which hides both badges), `immersive: boolean` and `chatPush: boolean`. The routes are `/messages` (the list), `/messages?with=<userId>` (a thread) and, since §11, `/messages?room=global` (the Global chat room).

**Inside a thread on the phone.** The dock is hidden. Tracker passes `immersive = view === 'messages' && (params.has('with') || params.get('room') === 'global')`, so the Global chat room (§11) hides it too, and neither `PhoneDock` nor the group switch is rendered then.
- `app-main` becomes `flex flex-col pb-0` with `height: var(--chat-h, calc(100dvh - 3.5rem))`. Shell's own banners (session error, sync failure) stay first in the column. The thread is `min-h-0 flex-1`, so a banner shrinks the log instead of pushing the composer off screen.
- `--chat-h` is set on `document.documentElement` by `useChatViewport()` in `use-chat.ts`, only while a phone thread is mounted. It holds `visualViewport.height − document.querySelector('.app-topbar').offsetHeight` in px. The top bar's height includes `env(safe-area-inset-top)` once `viewportFit: 'cover'` is on, so it is measured instead of hard-coded. The value is updated on `visualViewport` `resize` and `scroll`, and the property is removed on unmount. iOS Safari ignores the `interactive-widget` viewport key, so this hook is what keeps the composer above the iOS keyboard. On Android it is harmless either way. The hook also pins the page: iOS pans the page up when the composer takes focus and while typing, which scrolled the thread off screen, so any `window.scrollY` or `visualViewport.offsetTop` is reset with `window.scrollTo(0, 0)` unless focus is in a dialog outside `#main`. `layout.tsx` needs no chat change. (Its viewport sets `interactiveWidget: 'resizes-content'` and `viewportFit: 'cover'` globally. Chat neither depends on that nor conflicts with it.)
- The composer sits at the bottom with `pb-[max(8px,env(safe-area-inset-bottom))]`.
- On the Messages view (list or thread, any width), Shell hides its generic offline callout ("Schedule and task changes stay saved…"), because the chat view shows its own offline callout (§7 States). That avoids two stacked offline banners in a small viewport.

**Desktop layout.** Two panes inside `app-main`, which on the Messages view is `lg:flex lg:h-dvh lg:flex-col lg:pb-8`. The pane grid is `min-h-0 flex-1 lg:grid lg:grid-cols-[320px_1fr]`. Only the message log and the list scroll.

**Other entry points.** Both navigate to `/messages?with=<id>`:
- a **Message** button (icon `message`) on each People → Friends row, before "See day";
- a primary **Message** button in the profile-sheet footer for friends.

### Chat list (`/messages`)

- `h1` "Messages".
- **Section "Recent"**, `ul aria-label="Chats"`, holds open rows with messages and closed rows.
  - **An open row** is a button with `aria-label="Open chat with {name}"`. It shows:
    - the avatar (the phase-3 `MemberAvatar` pattern);
    - the name, with a verified tick;
    - a one-line preview: "You: {text}", "{text}", "Message deleted", "Hidden by support" or "No messages yet";
    - the time: "now", "{m}m", "4:12 PM" today, "Yesterday", "Mon" within 6 days, otherwise "Sep 3", all in `state.timeZone`. `format.ts` only has date-only helpers, so it gains `instantParts(iso, timeZone): { date: string; time: string }` (via `Intl.DateTimeFormat` with `hourCycle: 'h23'`) and `chatTime(iso, timeZone, now)`. Both reuse `formatTime`, `formatDate` and `todayIn`. Bubble times, day separators and pause dates use the same helpers;
    - an unread pill with `aria-label` "1 unread message" / "{n} unread messages". It is primary colour, or grey when muted.
    - a muted icon `bellOff` with `aria-label="Notifications muted"`.

    An unread row has a bold name.
  - **A closed row** is not a link. It shows the name, the muted text "Chat closed", and a ghost Button "Report" (`aria-label="Report {name}"`) that opens the report modal in chat mode, without the block checkbox.
- **Section "Friends"**, `ul aria-label="Start a chat"`, holds friends with no messages yet. Each row is a button `aria-label="Open chat with {name}"` with the preview "No messages yet".
- **Desktop right pane with nothing selected:** "Pick a chat."

### Thread (`/messages?with=<userId>`)

**Header:**
- IconButton "Back to chats" (phone only, icon `arrowLeft`).
- The name is a button, `aria-label="Open {name}’s profile"`, that goes to `/people?member={id}`. Under it, a small line with the Chip "Verified" (success) or "Not verified" (outline), plus the full name when the phase-3 rule allows.
- IconButton "Mute notifications" / "Unmute notifications" (icon `bellOff` / `bell`).
- Ghost Buttons "Report" and "Block". "Report" is hidden while the thread has no messages (§3.1).
- *Note (2026-10-16):* since the friend-groups release the mute, report and block controls live in a header "⋯" DropdownMenu as menu items ("View profile", "Mute notifications" / "Unmute notifications", "Report {name}", "Block {name}"; groups add "Members", "Rename group", "Leave group"), and a closed row's Report is a menu item "Report {name}" under "More options for {name}". Playwright uses those menuitem names. The Global room header keeps a standalone mute IconButton.
- While polling fails: Hint `role="status"` "Reconnecting…".

**Log:**
- `ol role="log" aria-live="polite" aria-label="Messages with {name}"`, one `li` per confirmed message. While "Load earlier messages" is prepending a page, the log is `aria-live="off"`, so a screen reader doesn't read the whole older page.
- Unsent messages (pending and failed) render after the log in `ul aria-label="Unsent messages"`, inside the same scroller. They sit outside the live region, so a sent message is announced once, when its confirmed copy joins the log. "Not sent." is `role="alert"`, so failures are still announced.
- "Load earlier messages" keeps the reader's place by anchoring on the oldest loaded message, and only when the older page actually lands (a poll that lands first leaves the anchor alone).
- At the top when `hasEarlier`: Button "Load earlier messages" (`busy` while loading).
- Day separators: "Today", "Yesterday", `formatDate(date, { weekday: 'short' })`.
- A divider "New messages" sits above the first message with `seq > lastReadSeq` from the moment the thread opened.
- **Bubbles:**
  - mine: right-aligned, `bg-primary text-primary-foreground`, links `underline decoration-primary-foreground/60`;
  - theirs: left-aligned, `bg-muted text-foreground ring-1 ring-inset ring-foreground/[0.04]`;
  - both: max width 80%, `rounded-2xl`, `whitespace-pre-wrap break-words`, 15 px text;
  - a time ("4:12 PM", xs, muted) under the last bubble of a run and after gaps longer than 10 minutes;
  - `title` on each bubble gives the full timestamp.

  Only theme tokens are used, so light and dark mode both work.
- Deleted: an italic muted "Message deleted" in a dashed-ring transparent bubble. Hidden: "Hidden by support", styled the same way.
- Links are rendered with `linkParts` (§3.6).
- **Message actions:**
  - Each `li` has an IconButton "Message actions" (icon `more`). It shows on hover or focus-within with a fine pointer. On touch, tapping the bubble toggles it.
  - It toggles an inline action row under the bubble. There is no popover.
  - Own messages: Button "Delete" (`aria-label="Delete message"`).
  - Theirs: Button "Add as task" and Button "Report message".
- **Add as task** calls `state.saveTask(crypto.randomUUID(), { title, dueDate: null, dueTime: null, classId: null, notes: '', completed: false })` through the **existing offline queue**. The title is the body with whitespace collapsed to single spaces, trimmed, then cut to its first 120 characters. The row then shows `role="status"` "Added to Tasks."
- **Scrolling:** the log auto-scrolls only when it is already within 80 px of the bottom. Otherwise a floating Button "New messages" (icon `arrowDown`, `aria-label="Jump to new messages"`) appears.
- **Pending:** the bubble is at 60% opacity with a `clock` icon and the caption "Sending…".
- **Failed:** a danger ring, "Not sent." plus the server message when there is one, and Buttons "Retry" (`aria-label="Retry sending"`) and "Discard".

**Focus:** on phones, opening a thread unmounts the list, so focus moves to the thread region ("Chat with {name}", `tabIndex={-1}`). Going back to the list focuses the row of the chat just left, or the "Messages" heading (`tabIndex={-1}`) when that row is gone. Leaving after a block, or a report with block, focuses the heading on every screen size.

**Empty thread:**
- "No messages yet."
- Hint: "Only you and {name} can read this chat. Support sees messages only if one of you reports them."

**Closed:** `NOT_FOUND` from `chat.thread`, or `send` failing with "This chat is closed.", shows an `EmptyState` (icon `lock`) with the title "This chat is closed." and two actions:
- Button "Report", shown only if the inbox has a closed row for this `userId`;
- Button "All chats".

**Paused:** the composer is replaced by the Hint "Support paused your messaging until {date}." or "Support paused your messaging." `{date}` is `formatDate(..., { weekday: 'short' })` plus the time, in `state.timeZone`.

**Composer:**
- `Textarea` from primitives, `aria-label="Message {name}"`, `rows={1}`, `className="min-h-10 resize-none"`, which overrides the primitive's `min-h-24` through `cn`/tailwind-merge. It grows to 5 lines (`max-h-[7.5rem]`, auto-height from `scrollHeight` on input).
- `text-base` (16 px) so iOS doesn't zoom on focus.
- `autoComplete="off"`, `maxLength={COMPOSER_MAX_LENGTH}` (`CHAT.maxLength + 100`, so 1100). The server enforces `CHAT.maxLength` (1000) after normalization.
- Placeholder: "Message", or "Offline" when offline, where the composer is also disabled.
- **Enter:** Enter sends only when `matchMedia('(pointer: fine)').matches`, `!event.nativeEvent.isComposing`, `event.keyCode !== 229` and `!event.shiftKey`. Otherwise Enter inserts a newline. `enterKeyHint` is `"send"` on fine pointers and `"enter"` on coarse pointers, because on a phone a key labelled Send that inserts a newline would be wrong. Phone users send with the button, as the student judge asked.
- IconButton "Send" (icon `send`, filled primary, 40 px circle). It is disabled when `bodyError(normalizeBody(draft))` is not null (empty, zero-width only, or over 1,000), offline, or paused.
- Counter at 100 or fewer characters left: "{n} left", or the over-limit error once past 1,000. It shows alongside the slur notice, so a too-long draft with a slur still says why Send is disabled.
- **Drafts** are kept per thread in the `use-chat` module map, in memory only, so switching threads doesn't lose them. After a send, the draft clears and focus stays in the textarea.

### Dialogs

Student-facing confirmations are asked inside the app, never with the browser's `confirm()`: either a `Modal` or an in-place warning `Callout` (role=alert) with the confirming button and an autofocused Keep it/Cancel button. The in-place form is used for removing a class, deleting a task, removing a period or rotation day, copying a day's times to all days, going back to the school schedule, making a private copy of the timetable on the Classes page, removing a calendar feed and removing a shared directory entry. Only the owner-only admin page may use `window.confirm()`. Dismissing a `Modal` with a `dirty` draft (Escape, an overlay tap or the X) shows an in-dialog "Discard your changes?" prompt with "Keep editing" and "Discard", not the browser's confirm; "Keep editing" returns focus to the field that was being edited.

**Delete:**
- Title "Delete for both of you?"
- Body "It disappears from this chat now. Support can still see it for 30 days if this chat is reported."
- Buttons "Cancel", "Delete" (danger).

**Block:**
- Title "Block {name}?"
- Body "You won’t see each other in People, their Global chat messages are hidden from you, and this chat closes." (The room is filtered one way only; see §11.)
- Buttons "Cancel", "Block" (danger).
- Afterwards the app returns to the list with the success status "{name} is blocked."

**Report:**
- **Title:** "Report {name}" for the chat, or "Report message" for a message.
- **Description:**
  - chat: "Support sees your report and the last 30 messages in this chat. {name} isn’t told who reported."
  - message: "Support sees your report, this message and the messages around it. {name} isn’t told who reported."
- `Segmented` with `label="What’s wrong?"` and `className="w-full flex-col items-stretch"`. Its options are the five `REPORT_CATEGORIES` labels, and nothing is selected at first. `Segmented` requires a `value`, so it is typed `Segmented<ReportCategory | ''>` with `value=''` initially. Radix `ToggleGroup` shows no item as on for an unknown value, and `onChange` never sends `''` back.
- With `danger` selected: an info Callout `role="status"` "If someone is in immediate danger, call 911. For crisis support, call or text 988." The note field's `aria-describedby` points at it, so a screen reader hears it when choosing Danger and again when tabbing to the note.
- The category options are 44 px tall on touch screens.
- `Field` "Anything else? (optional)" wrapping `Textarea id="chat-report-note"` (`maxLength={2000}`).
- `Checkbox` from `ui/checkbox` labelled "Also block {name}", checked by default. It is hidden when the chat is closed.
- Buttons "Cancel", "Send report" (danger). "Send report" is disabled until a category is chosen.
- **Result:**
  - without block: a success Callout `role="status"` "Report sent to support.";
  - with block: back to the list with "Report sent. {name} is blocked.";
  - from a closed row: "Report sent to support."

### States

| State | Copy and presentation |
| --- | --- |
| Offline (list and thread) | Neutral Callout, icon `cloudOff`, `role="status"`: "You’re offline. Saved messages may be out of date. New messages load when you reconnect." Loaded messages stay visible, the composer is disabled with placeholder "Offline", and drafts are kept. The badge is hidden. |
| Loading | Hint `role="status"` "Loading chats…" (list) / "Loading messages…" (thread) |
| Load error | Danger Callout `role="alert"` with the server message, and Button "Try again" |
| No friends | EmptyState, icon `users`, title "No friends to message yet", body "Chats open once a schoolmate accepts your friend request.", action Button "Find friends", which goes to `/people` |
| Paused (list banner) | Warning Callout: "Support paused your messaging until {date}. You can still read your chats." / "Support paused your messaging. You can still read your chats." |
| Buttons in flight | `busy`, and disabled offline, as in people.tsx |

Background polls never reset an open composer, the report form, or scroll position when the student is not at the bottom.

### People view additions

- Friends row: Button "Message" (icon `message`). Below `sm` it is icon-only (the text stays for screen readers), so friends' names keep their room at 390 px.
- Profile footer for friends: Button "Message" (primary).
- Profile report panel: `Checkbox` "Include our last 30 messages", shown when `hasChat` and checked by default (§3.1).

### Account sheet

- The `Eyebrow` "Reminders" becomes "Notifications".
- `NotificationSettings` gains the props `chatPush` and `onChatPush`, and a `Toggle` labelled "Message notifications" with the description "Uses this browser’s reminder alerts. Never shows names or messages." The Toggle is rendered whenever the server has push configured (`config?.enabled`), below the existing reminder controls. The setting is account-wide, so the config loads whenever the student is online, even on a browser that can't receive push itself, and the switch shows there too. Chat pushes go only to browsers enrolled for reminders (non-goal §10).
- It calls `chat.setPush` and then `session.synchronize()`. It is disabled offline.

### Help (`src/components/help.tsx` FAQ)

| Question | Answer |
| --- | --- |
| "Who can message me?" | "Only friends can send you private messages. Removing a friend or blocking closes the chat for both of you. The global chat is different: everyone on Quasar can post there, and you can mute it." |
| "Can support read my messages?" | "Your private chats, only through a report. A report shares up to 30 messages from that one chat with support, and nobody at Quasar browses private chats. The global chat is public: the owner can read, edit and remove any post there." |

The global room (§11) shipped after this table, so both answers are scoped to one-to-one chats and name the room as the exception. "Who can see my name?" likewise says the display name reaches everyone on Quasar when you post in the global chat. "How do I sign out or delete my data?" states the 180-day message retention and says messages copied into a report are kept until 180 days after the report is closed.

### Admin (`/admin`)

- The Member reports description gains: "Chat reports include messages from that one chat only, and opening them is logged. Other chats stay private."
- The chat report card has:
  - the Chip "Chat" and the category Chip (`REPORT_CATEGORIES[c].short`, danger tone for `danger`);
  - the history line "{n} reports · {r} removals · {p} pauses", using `pluralize` for each count;
  - the pause line "Messaging paused until {date}" / "Messaging paused until lifted". Admin dates use `instantParts` in the browser's time zone (`browserTimeZone()`), because `/admin` has no `AppState`.
- Button "Show messages ({count})". Its result is `ol aria-label="Reported messages"`, where each line shows "{sender} · {time}" and the text, the tags "Deleted by sender" / "Hidden by support", the Chip "Reported message" on the anchor, and Button "Hide message".
- Button "Pause messaging" opens a Modal:
  - title "Pause {name}’s messaging";
  - `Field` "Pause length" with a `Select` (`aria-label="Pause length"`) offering "1 day", "7 days", "30 days", "Until lifted";
  - `Field` "Reason for the audit log" with `Textarea`;
  - buttons "Cancel" and "Pause messaging".
- New Section "Paused members", description "These accounts can read their chats but cannot send messages.", empty text "Nobody is paused." Each row reads "{name} · until {date}" or "{name} · until lifted", with Button "Lift pause" (`aria-label="Lift pause for {name}"`, so each row's button is distinct).

### Icons (`icon.tsx`)

Add `message: MessageCircle`, `send: SendHorizontal` and `bellOff: BellOff`.

**Form controls rule (AGENTS.md):** Textarea, Select, Segmented (ToggleGroup) and Toggle come from `primitives.tsx`, and Checkbox from `ui/checkbox`. There are no raw inputs.

### Accessible names Playwright uses

| Element | Locator |
| --- | --- |
| Nav (sidebar on desktop; the dock's People tab on phone) | `getByRole('link', { name: 'Messages' })`, or on phones `getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People' })` |
| Badge | `expect(getByRole('link', { name: 'Messages' })).toHaveAccessibleDescription('1 unread chat')`, the same `aria-describedby` pattern as the Tasks and People badges. The "badge is gone" checks assert an empty description. |
| Heading | `getByRole('heading', { name: 'Messages', exact: true })` |
| Lists | `getByRole('list', { name: 'Chats' })`, `getByRole('list', { name: 'Start a chat' })` |
| Rows | `getByRole('button', { name: 'Open chat with Bob' })`, closed row `getByRole('button', { name: 'Report Bob' })`, text "Chat closed" |
| Thread | `getByRole('region', { name: 'Chat with Bob' })`, `getByRole('log', { name: 'Messages with Bob' })`, `list 'Unsent messages'` (pending and failed bubbles), `button 'Back to chats'`, `button 'Open Bob’s profile'`, `button 'Mute notifications'`, `button 'Report'`, `button 'Block'`, `button 'All chats'` |
| Composer | `getByRole('textbox', { name: 'Message Bob' })`, `button 'Send'` |
| Message actions | `button 'Message actions'`, `button 'Delete message'`, `button 'Add as task'`, `button 'Report message'`, `button 'Retry sending'`, `button 'Discard'`, `button 'Load earlier messages'`, `button 'Jump to new messages'` |
| Dialogs | `dialog 'Report Bob'` / `dialog 'Report message'` with `radiogroup 'What’s wrong?'` → `radio 'Someone may be in danger'`, `textbox 'Anything else? (optional)'`, `checkbox 'Also block Bob'`, `button 'Send report'`; `dialog 'Delete for both of you?'` → `button 'Delete'`; `dialog 'Block Bob?'` → `button 'Block'` |
| People | `button 'Message'`, `checkbox 'Include our last 30 messages'` |
| Account | `switch 'Message notifications'` |
| Admin | `button /^Show messages/`, `list 'Reported messages'`, `button 'Hide message'`, `button 'Pause messaging'`, `combobox 'Pause length'`, `heading 'Paused members'`, `button 'Lift pause for Bob'` (a plain `'Lift pause'` substring match also works) |
| Statuses | "Report sent to support.", "Report sent. Bob is blocked.", "Added to Tasks.", "Reconnecting…", "This chat is closed." |

---

### Amendments 2026-10-16: messaging-app look and feel

The owner asked for the view to act like iMessage and WhatsApp. The paragraphs above describe the first version; where they disagree with this list, this list wins.

- **Runs and tails.** Consecutive messages from one sender within `RUN_GAP_MS` form a run: 2 px apart inside the run, about 10 px between runs, the corners facing a neighbour tightened, and an SVG tail on the last bubble of the run. Their bubbles use the card colour so they read on the wallpaper. New bubbles rise in over 160 ms unless the student prefers reduced motion.
- **Timestamps.** The per-run time labels are gone. A centred muted cluster header ("Today 8:30 AM", "Yesterday 4:05 PM", "Mon 3:02 PM") opens each day and each gap longer than `RUN_GAP_MS`; a tap on a bubble toggles that bubble's own small time. The `title` on each bubble still carries the full timestamp. The delivery or read caption stays under the viewer's newest own message, 12 px and right-aligned.
- **Message actions.** The inline action row and the always-visible "⋯" are replaced by a sheet anchored to the bubble. It opens from a long press (about 400 ms, cancelled by movement or scrolling), a right-click, or the "Message actions" IconButton, which is visually hidden until hover or keyboard focus but stays in the DOM. The sheet holds the six-tapback strip ("React with heart", "React with thumbs up", and so on, `aria-pressed` for the viewer's own), then "Reply to message", "Add as task", "Copy", "Report message", "Edit message" (owner, room only) and "Delete message" / "Remove message". Picking a row closes the sheet; "Added to Tasks." shows as a caption under the bubble.
- **Reactions and replies (§15).** Tapback pills hang off the bubble's bottom corner opposite the tail; each is a button named like "❤️ 2, you reacted", soft primary with a ring for the viewer's own, and tapping toggles it. Double-tap on a bubble toggles ❤️. Swipe right on a bubble (56 px, cancelled by vertical drags) or the Reply row sets the composer's reply target, shown as a quote strip with "Cancel reply"; Escape clears it. A bubble with `replyTo` shows a quote card above its text; tapping it scrolls to and briefly highlights the target, loading older pages first if needed, and a gone target reads "Message unavailable".
- **Composer.** A pill-shaped Textarea with the Send arrow inside its right end (disabled while the draft is empty) and an "Aa" button on the left. Enter sends on every device; Shift+Enter, Ctrl+Enter and Cmd+Enter insert a newline, and a composing IME keeps its Enter. `enterKeyHint` is "send" everywhere. Selecting text in the field floats the Formatting toolbar over the selection; the "Aa" button pins the same toolbar above the field; a hint under it appears the first three times it opens (a localStorage counter, no text, so D5 holds).
- **Wallpaper.** The log's frame carries `.chat-wallpaper`, a 240 px tile of pencils, books, calculators, rulers and stars masked out of the text colour at about 7 %, so it follows both themes. The header and composer are translucent bars over it.
- **Chat list.** 44 px avatars, inset hairlines between rows, 13 px section labels, and the soft primary token for the selected row on desktop. Every accessible name from the list above is unchanged.
- **Notifications nudge.** `useChatNotifications` (`chat-notifications.tsx`) combines push support, `Notification.permission`, the server's VAPID config, the browser's subscription and the account's `chatPush` flag. When notifications are effectively off on this device, a Callout "You'll miss replies" / "Message notifications are off on this device." tops the chat list and a one-line version sits above each composer, with "Turn on" (the account sheet's `enablePush` flow) and "Not now" (rests it for 24 h via a localStorage timestamp; a bell-off Chip "Notifications off for this device" in the thread header brings it back). A denied permission turns the button into "How to allow", which opens a short Modal. Nothing shows when the server has no push config.
- **Live delivery (D12, §6).** `use-chat.ts` opens one `EventSource` per signed-in account while any inbox or thread hook is mounted. Every event re-polls the inbox, and a thread polls when the event is about its conversation; each connect or reconnect polls everything once, because the stream replays nothing. While connected the fallback intervals relax to 15 s (thread) and 30 s (inbox); disconnected, the original 4 s and 10 s return. Measured delivery on the test server is 150 to 270 ms. Friendship changes and appeal results are not chat events and still arrive on the inbox fallback.

## 8. File plan

| File | Change | Est. lines |
| --- | --- | --- |
| `src/domain/chat.ts` (new) | `CHAT` constants, `normalizeBody`, `bodyError`, `linkParts`, `rawBodySchema`, `reportCategorySchema`, `REPORT_CATEGORIES` | 45 |
| `src/server/db.ts` | Migration 6 (§4), with guarded `ALTER`s | +45 |
| `src/server/chat.ts` (new) | `ChatService`: `access`, `member`, `notPaused`, `inbox` (open and closed rows), `thread`, `send`, `delete`, `read`, `mute`, `report` (latest 30 or anchored window, optional block), `setPush`, `unreadChats`; admin `showEvidence`, `redactMessage`, `pauseChat`, `liftChatPause`, `chatPauses`; `pruneChat(db, now)` | 290 |
| `src/server/notifications.ts` | `deliverChat(now)`: quiet hours, 10-minute and 20-a-day caps, 60 s delay, claim, recheck, `notified_seq` | +60 |
| `src/server/jobs.ts` | `deliverChat` and `chat.prune` in the one sequential cycle; `onError('chat')`; `Jobs` type | +10 |
| `src/server/community.ts` | `summary()` gains `unreadChats` and `chatPush`; `profile.hasChat`; `reports()` gains `isChat`, `category`, `evidenceCount`, `history`, `pause` and the danger-first sort | +28 |
| `src/server/service.ts` | Reserved display names, checked on new or changed names only | +10 |
| `src/server/router.ts` | `adminScoped` middleware; `chat` sub-router (8 procedures, all `accountScoped`); admin `showEvidence`, `redactMessage`, `pauseChat`, `liftChatPause` (`adminScoped`) and `chatPauses` (`admin`) | +31 |
| `src/server/trpc-log.ts` (new), `src/app/api/trpc/[trpc]/route.ts` | Move the `onError` body into the exported `logTrpcError`, unchanged, so the no-echo test can call it | +8 |
| `src/client/api.ts` | `splitLink`: `chat.send` goes through `httpLink` | +6 |
| `src/lib/format.ts` | `instantParts(iso, timeZone)` and `chatTime(iso, timeZone, now)` | +15 |
| `src/components/app-state.ts` | `'messages'` view, `dock` flag, `chatUnread` and `setChatUnread` on `AppState` | +6 |
| `src/components/tracker.tsx` | Route `messages`; newest-wins unread state by server `unreadAt`; service-worker `CHAT_ACTIVITY` listener; `immersive` | +20 |
| `src/components/shell.tsx` | Top-bar Messages link and badge; sidebar badge; dock filter; `immersive` hides the dock and makes `app-main` a fixed-height column; generic offline callout hidden on Messages; `chatPush` passed to settings; "Notifications" eyebrow | +36 |
| `src/components/use-chat.ts` (new) | Visibility- and online-aware pollers with backoff and abort, the revision cursor, the ordered send queue, lost-response reconcile, drafts and pending sends in a module map (cleared on account change), `useChatViewport` (`--chat-h` from `visualViewport`) | 130 |
| `src/components/views/messages.tsx` (new) | `MessagesView` (list and two panes, closed rows), `Thread`, `Bubble` with `linkParts`, `Composer`, `ReportModal`, delete and block modals, all states | 260 |
| `src/components/views/people.tsx` | Message buttons; "Include our last 30 messages" checkbox | +15 |
| `src/components/admin.tsx` | Chat chips, history line, Show messages, Hide message, Pause modal, Paused members section; keeps `session.user.id` for `adminScoped` calls | +62 |
| `src/components/notification-settings.tsx` | "Message notifications" Toggle | +12 |
| `src/components/icon.tsx` | `message`, `send`, `bellOff` | +3 |
| `src/components/help.tsx` | Two FAQ entries | +2 |
| `public/sw.js` | Text table by `kind`; `CHAT_ACTIVITY` postMessage; click URL allow-list | +16 |
| `PLAN.md`, `docs/ARCHITECTURE.md`, `docs/FABLE_HANDOFF.md`, `docs/OPERATIONS.md` | Phase-4 decisions and exit gate; "Phase 4: chat" architecture section (access predicate, polling, push rules, retention, owner-visibility guarantee); component-map rows for `messages.tsx` and `use-chat.ts` (chat is outside the offline contract); rule against querying `chat_*` tables | +40 |
| `src/server/chat.test.ts` (new) | Server rules (§9) | 230 |
| `src/server/notifications.test.ts` | `deliverChat` cases | +50 |
| `src/server/jobs.test.ts` | Existing fakes gain `deliverChat` and `prune`; order and error isolation | +12 |
| `src/server/community.test.ts` | Summary `toEqual` gains `unreadChats: 0, chatPush: true, unreadAt: expect.any(String)` | +2 |
| `tests/e2e/chat.spec.ts` (new) | Browser scenarios (§9) | 180 |
| **Total** | | **≈ 1,640** (about 1,110 app code, 40 docs, 490 tests) |

This is above the ~1,420 the judges accepted for the base spec, and above the ~1,300 phase-3 size, because of the grafts and the review fixes. The cuts below are ordered and explicit. Make them in order if the session runs long:

1. **Per-message "Report message" with the anchored window** (−45). The header Report and the closed-row Report still send the latest 30.
2. **Reserved display names** (−25, including their test).
3. **"Add as task"** (−15).
4. **"Jump to new messages" pill** (−15). The log always auto-scrolls instead.
5. **Desktop two-pane layout** (−30). Desktop uses the phone's single pane.
6. **Help FAQ entries** (−2).
7. **Open-ended pauses and the "Paused members" section** (−45: `admin.liftChatPause`, `admin.chatPauses`, the section and their tests). `days` becomes `z.union([z.literal(1), z.literal(7), z.literal(30)])`, not nullable, so every pause expires by itself. Escalation beyond 30 days is **Remove from school**.

Cuts 1–3 bring the total to about 1,555, cuts 1–5 to about 1,510, and cuts 1–7 to about 1,465. The session should plan for cuts 1–3 from the start.

These are never cut:
- `access` on every call, and `accountScoped` everywhere;
- closed rows and `member`-only reports;
- frozen evidence and the audited `showEvidence`;
- pauses;
- every rate and push cap;
- `splitLink` and `UNIQUE(sender_id, id)`;
- `send` returns the message revision, but never advances the polling cursor;
- the router allowlist test and the revocation tests.

---

## 9. Tests

### Vitest: `src/server/chat.test.ts`

**Setup:**
- It reuses the `fixture()` pattern from `community.test.ts`: alice and bob at Community High, outsider at Other High, owner.
- It adds cara at Community High.
- A `befriend(a, b)` helper uses `request` and `respond`.
- `new ChatService(service, () => clock)` gets an injectable clock, and `caller(id)` uses `appRouter.createCaller`. Cases that move the clock (4, 6, 11, 13) call `ChatService` directly. Cases about binding, scope and the admin surface (1, 10, 12) go through `caller`.

**Cases:**

1. **Scope.**
   - Accepted friends can send and read.
   - A pending request, a schoolmate who isn't a friend, and the outsider each get `NOT_FOUND` "This chat is closed." on `thread`, `send`, `read` and `mute`.
   - Messaging yourself gives `BAD_REQUEST`.
   - After bob joins Other High, the friends can still chat, and `peer.verified` reflects his new school.
   - The owner's `chat.thread` on the alice–bob pair gives `NOT_FOUND`.
2. **Idempotent send.**
   - The same `clientId` and body sent twice gives one row and the same `seq`.
   - The same `clientId` with a different body, or to a different friend, gives `BAD_REQUEST`.
   - Two different senders using the same `clientId` both succeed (`UNIQUE(sender_id, id)`).
   - A retry succeeds after the per-minute limit is used up, and after a pause starts.
   - A retry of a message deleted since returns it as deleted.
3. **Body rules and no echo.**
   - Whitespace-only and zero-width-only bodies are rejected, and so is a 1001-character body.
   - `‮` and control characters are stripped. `\n` is kept, `\r\n` is normalized, and three or more newlines collapse to two.
   - For each rejected body containing the marker `ZX-SECRET-42`, the caught `TRPCError.message` does not contain the marker.
   - `logTrpcError({ path: 'chat.send', error })`, with `console.error` spied, logs a line that doesn't contain it either.
   - A 5,000-character body containing the marker fails zod's `max(4000)`, and neither the error message nor the logged line contains the marker.
4. **Rate limits.**
   - 20 sends in a minute pass, and the 21st gives `TOO_MANY_REQUESTS`. After the clock moves forward 61 s, sending passes again.
   - 500 seeded rows in 24 h trigger the daily message.
   - With 21 friends, the 21st new conversation in 24 h fails. A 21st message in an existing chat passes.
5. **Revocation (the exit-gate core).** After messages exist:
   - (a) `community.remove`: `thread` and `send` give `NOT_FOUND` for both, the open rows leave `inbox`, and `workspace().community.unreadChats` drops to 0 immediately.
   - (b) Becoming friends again brings the history back.
   - (c) A block in either direction gives `NOT_FOUND` for both. After unblocking, it is still `NOT_FOUND` until they are friends again.
   - (d) After `removeFromSchool(bob)`, every chat of bob's gives `NOT_FOUND`, and open chat reports against him end with `outcome='removed'`.
6. **Closed rows.**
   - After an unfriend, both inboxes show `{ state: 'closed' }` with no preview and no text field.
   - After a block, both inboxes show a closed row, and the rows are deep-equal in shape to the unfriend case: no field reveals the cause.
   - With the clock 31 days after the last message, the rows are gone.
   - **Bob harasses Alice, then Bob blocks Alice.** Alice's inbox still shows the closed row. `chat.report({ userId: bob, category: 'bullying', block: false })` succeeds, and the evidence contains Bob's messages.
7. **Unread and read.**
   - Bob sends 3 messages in one chat and cara sends 1 in another, so alice's `unreadChats` is 2 (chats, not messages).
   - `read` of the 2nd message leaves that row's `unread` at 1 and `unreadChats` at 2. Reading the last message makes it 1.
   - A lower `seq` is ignored, and a `seq` past the end is capped.
   - Your own messages and deleted messages never count.
   - A muted chat is excluded from `unreadChats` but keeps its row `unread`.
8. **Delete and cursors.**
   - Only the sender can delete: bob deleting alice's message gives `NOT_FOUND`.
   - Both people see `body: null, deletedBy: 'sender'`.
   - `thread({ after: previous revision })` returns the deletion.
   - `send.message.revision` matches the stored row, and only thread responses advance the polling cursor.
   - With 120 messages: the first page is the latest 50 with `hasEarlier`; `before` walks back until `hasEarlier` is false; more than 200 changes returns `reset: true`. `after` greater than the thread's revision (and `after: 5` on a pair with no thread) also returns `reset: true`.
9. **Reports.**
   - The header report holds the latest 30 from both people, including one deleted before the report (text present, `deletedBy: 'sender'`). A message whose text was erased is excluded.
   - The anchored report (`seq`) holds 15 before, the anchor with `anchor: true`, and 14 after. Anchoring on your own message gives `BAD_REQUEST`.
   - A second open report on the same thread gives `CONFLICT`, and reports count toward the cap of 10.
   - `block: true` blocks in the same call.
   - A deletion after the report leaves the snapshot unchanged.
   - `category` is stored, `reason` equals "Bullying or harassment: {note}", and `danger` reports sort first in `admin.reports`.
   - A report on a thread with no messages (created by `mute`) gives `BAD_REQUEST` "This chat has no messages to report.", and no `reports` row is written.
   - A report whose `block: true` fails after the insert leaves neither the report nor the block (one transaction).
10. **What the owner can see.**
    - `Object.keys(appRouter._def.procedures).filter(k => k.startsWith('admin.'))` equals the expected list exactly: today's 11 (`schools`, `update`, `requests`, `resolveRequest`, `verificationRequests`, `decideVerification`, `reports`, `resolveReport`, `removeMember`, `proposals`, `decideProposal`) plus `showEvidence`, `redactMessage`, `pauseChat`, `liftChatPause` and `chatPauses`, and since 2026-09-25 the user console's `security`, `renameSchool`, `auditLog` and `users.*`. This key shape was checked against tRPC 11.18 in this repo.
    - The owner's member records for all three participants (`admin.users.view`), the member search and the audit log contain neither chat's text.
    - `admin.reports` output, serialized, contains no message text.
    - `admin.showEvidence` returns only the reported thread's snapshot and writes an `audit_log` `reports.view` row.
    - A second, unreported alice–cara chat's text (a marker string) appears in the serialized output of no admin procedure.
    - Non-owners get `FORBIDDEN`.
    - `redactMessage` with a `seq` outside the snapshot gives `NOT_FOUND`. With a `seq` inside it, both students see `deletedBy: 'support'`, and a second `showEvidence` shows that item as `deletedBy: 'support'`.
    - Every owner action writes `audit_log`, and the history line counts reports, removals and pauses correctly.
11. **Pause.**
    - After a 7-day pause, bob's `send` gives `FORBIDDEN` "Support paused your messaging.", while `inbox`, `thread`, `mute`, `report` and `community.block` still work, and `pause.until` is set.
    - Friends can still send to him.
    - Open reports against him resolve as `paused`.
    - With the clock past `until`, he can send again. `days: null` lasts until `liftChatPause`.
12. **Account binding.** `caller(alice).chat.send({ accountId: bob, … })` and `caller(alice).chat.inbox({ accountId: bob })` give `UNAUTHORIZED`, and so does `caller(null).chat.inbox(…)`. `caller(owner).admin.showEvidence({ accountId: alice, reportId })` gives `UNAUTHORIZED` and writes no `audit_log` row.
13. **Retention.** Running `pruneChat(db, now)`:
    - deletes a 181-day-old message;
    - erases the text of a message deleted 31 days ago;
    - clears the evidence of a report resolved 181 days ago, while the report row stays;
    - deletes a thread idle for 181 days, along with its members;
    - removes chat delivery rows older than 2 days.
14. **Reserved names.** `profile.save` rejects "Quasar Support", "s.u.p.p.o.r.t", "Admin Team", Cyrillic lookalikes ("Ѕuррort"), "Supp0rt", "S u p p o r t", "QuasarSupport", "Support2" and "Staff99". It accepts "Stafford" and "Badminton Bob". It strips bidi overrides and zero-width characters (keeping the joiners Persian and Indic names and skin-toned emoji need) and refuses a name left with no letter or number. A stored reserved name that stays unchanged can still be saved with a new full name.
15. **Migration.** Opening the same database file twice is safe. `schema_migrations` contains 6. `reports` has `thread_id`, `evidence` and `category`, and `users` has `chat_push`.

### Vitest: `src/server/notifications.test.ts` (`deliverChat`)

- a. No push before 60 s, and exactly one after. The payload equals `{"kind":"chat","tag":"quasar-chat"}` and doesn't contain the text or either display name.
- b. A new `NotificationService` instance (a restart) doesn't push the same messages again. A new message within 10 minutes gives no push, and after 10 minutes gives one.
- c. With a message every 11 minutes over a day, the 21st push in 24 h is withheld.
- d. No push in these cases, each checked again right before sending:
  - the message was read;
  - the chat is muted;
  - `chat_push=0`;
  - the pair unfriended or blocked;
  - it is 23:00 in `America/New_York` for a student with no school (07:05 pushes);
  - the message is more than 24 h old.
- e. Two `deliverChat` calls running at the same time send once. A 410 response deletes the subscription.
- f. `deliverDue` ignores `chat:messages` rows.

### Vitest: `src/server/jobs.test.ts`

- The existing tests' fakes gain `deliverChat`, `deliverSupport` and `prune`.
- One cycle runs `refreshDue` → `deliverDue` → `deliverChat` → `deliverSupport` → `prune` in order, with no overlap.
- A failing `deliverChat` reports `onError('chat')`, `prune` still runs, and the next cycle retries.

### Playwright: `tests/e2e/chat.spec.ts`

**Setup.** It copies `seed()`, `authenticate()` and `signedIn()` from `community.spec.ts`, and adds:
- `seed({ friends: [['alice','bob'], ['bob','cara'], ['alice','cara']] })`, which inserts accepted `friendships` rows and a third user, Cara;
- `phone(browser, id)`, which opens a context with `viewport: { width: 390, height: 844 }`, `hasTouch: true` and `isMobile: true`, so the pointer is coarse;
- a local copy of the `choose()` select helper;
- `seed({ messages: [['bob','alice','text'], …] })`, which stores messages through `new ChatService(service).send(...)` with fresh `clientId`s, so seeded rows have valid `seq`, `revision` and `last_message_at`. Scenarios 4 and 5 use it;
- `badge(page)`, which returns the Messages badge assertion target for the pattern in §7 (label or accessible description).

There is no worker in the e2e server, so push is covered by Vitest only.

1. **"friends chat, the badge counts unread chats, and deletion reaches both sides."**
   - Alice (desktop) opens `/messages`. `list 'Start a chat'` contains Bob. She clicks "Open chat with Bob" and sees the privacy hint "Only you and Bob can read this chat."
   - She fills `Message Bob` with "Hi Bob", presses Enter, and "Sending…" appears and then clears.
   - Bob (phone) is on `/` (Today). `.tabbar a` has count 6. The Messages badge reads "1 unread chat" within 20 s (`badge(page)`).
   - He taps link "Messages" and then "Open chat with Alice". `log 'Messages with Alice'` contains "Hi Bob", `.tabbar` is hidden, and `Message Alice` is inside the viewport.
   - He opens "Message actions" on "Hi Bob" and taps "Add as task". "Added to Tasks." appears.
   - He types "Hey" and presses Enter; the textbox value contains a newline, because the pointer is coarse. He taps "Send".
   - Alice sees "Hey" within 10 s without reloading.
   - Alice uses "Delete message" and then "Delete" in `dialog 'Delete for both of you?'`. Bob sees "Message deleted" within 10 s.
   - Bob goes back to `/tasks`, where a task "Hi Bob" exists, and the badge is gone.
   - Screenshots of the list and the thread at 390×844 and at desktop size, in light and dark (`emulateMedia({ colorScheme: 'dark' })`).
   - At 390 px there is no horizontal overflow.
2. **"a failed send keeps the text and retries without duplicating."**
   - `page.route('**/api/trpc/chat.send*', r => r.abort())`, then send "Math at 3?". After the automatic retry the bubble shows "Not sent." Unroute, then "Retry sending" delivers it.
   - Lost response: route `chat.send` with `async r => { await r.fetch(); await r.abort(); }`, so the server stores the message but the browser never sees the answer, then send "See you there". **Don't assert the in-between "Not sent." state.** The 4 s thread poll may reconcile the bubble before the automatic retry gives up, so that assertion would be flaky. Assert the end state: within 15 s the bubble shows neither "Sending…" nor "Not sent.". If it does show "Not sent.", that is still fine, as long as it clears by itself on the next poll without **Retry**. Then unroute.
   - Reload: `getByText('Math at 3?')` and `getByText('See you there')` each have count 1. On Bob's side, each also appears once.
3. **"offline shows the connect state and recovers."**
   - Seed one unread message from Cara to Alice first, so the badge has something to hide. `context.setOffline(true)`: "You’re offline. Saved messages may be out of date. New messages load when you reconnect." shows, and Shell's generic offline callout does not. The composer has placeholder "Offline" and is disabled, the typed draft stays, and the badge is hidden.
   - Bob sends a message meanwhile.
   - `setOffline(false)`: the composer is enabled again, the draft is still there, and Bob's message appears without a reload.
   - **Received cache only (D5).** Alice sends "ZX-DEVICE-7", and Bob replies "ZX-DEVICE-8". Verify confirmed messages appear only in the account's `quasar-received-v1:` entries, never in IndexedDB, sessionStorage or Cache Storage. Draft and failed-send text must not appear in any storage. Reload with a delayed thread response: the cached messages display first, then the full response replaces them. Change account or sign out and verify private snapshots are purged. `src/components/chat-persistence.test.ts` checks hydration and mutation reconciliation in Chromium without an app server.
4. **"the harasser blocking first still leaves the victim a report path, and support sees only that chat."**
   - Seed: Bob sends Alice three messages. Alice and Cara have a separate chat containing "secret plans".
   - Bob blocks Alice through the thread's "Block" and then "Block" in the dialog. Bob sees "Alice is blocked." and his list shows Alice under "Chat closed".
   - Alice's list shows Bob with "Chat closed". Alice clicks "Report Bob", chooses `radio 'Someone may be in danger'`, and the 911/988 callout is visible. She adds a note and clicks "Send report", then sees "Report sent to support."
   - The owner opens `/admin`. The first report card shows "Chat" and "Danger" and the history line "1 report · 0 removals · 0 pauses". "Show messages (3)" reveals `list 'Reported messages'` with Bob's three texts, and the page never contains "secret plans".
   - The owner clicks "Pause messaging", chooses "7 days" in "Pause length", enters a reason and confirms. "Paused members" lists Bob.
   - Bob opens his chat with Cara and sees "Support paused your messaging until …", and there is no "Send" button.
5. **"reporting a message with block closes the chat identically for both."**
   - Bob sends Alice two messages.
   - Alice opens "Message actions" on the second, clicks "Report message", chooses "Bullying or harassment", leaves "Also block Bob" checked and sends. She sees "Report sent. Bob is blocked." and a "Chat closed" row for Bob.
   - Bob's open thread shows "This chat is closed." at the next poll, with no `Message Alice` textbox. His list shows "Chat closed", the same presentation as in scenario 4.
   - The owner's "Show messages" marks the second message "Reported message".

**How the exit gate is covered:**

| Area | Vitest | Playwright |
| --- | --- | --- |
| Who can message whom | 1, 5, 12 | 1, 5 |
| Immediate revocation and closed rows | 5, 6 | 4, 5 |
| Abuse handling | 3, 4, 9, 10, 11, 13, 14 and the push tests | 4, 5 |
| Reliability | 2, 8 | 2, 3 |

---

## 10. Non-goals for this phase

- Group chats beyond the single global room in §11 and friend groups in §12: class groups, school-wide rooms. Messages or message requests from people who aren't friends.
- Images, files, voice, stickers, GIFs, reactions, replies, forwarding, editing (delete and resend instead), pinning, search, export. (Markdown quotes exist as text formatting, §13; profile pictures exist, §13, but pictures inside messages do not.)
- Link previews, link reputation checks, and any server fetch of message content. Clickable `http://` and other non-https schemes.
- Online presence and "last seen". (Read receipts and typing signals were added in §13; D10 records why they were first left out.)
- SSE, WebSockets, tRPC subscriptions, and any new service (Redis, an external chat provider). In-app sounds, and desktop notifications while the tab is open.
- Offline chat delivery: no IndexedDB, no offline-queue sends, no service-worker caching, no persisted unsent messages or drafts. Received snapshots are permitted under D5. "Add as task" is the only chat action that goes through the offline queue, because it creates a task.
- Names or message text in push notifications, and any email or SMS alerts. Per-browser chat settings separate from reminder enrollment. The controls are the account toggle and per-chat mute.
- Automated moderation beyond the slur filter in §11: ML classifiers, crisis-content detection. Moderation by students or teachers, parent accounts, age checks.
- Encrypting messages at rest, or end to end. The guarantee is that no product or API path shows unreported chats, and that evidence views are audited.
- Owner tools beyond reports: browsing chats, message analytics, appeal workflows, notifying the reported student, penalties for abusive reporters.
- A support or Quasar chat account, and owner broadcast messages.
- Account deletion and data export. The retention rules in §3.5 are the only deletion.
- Verification-gated chat. It exists as `CHAT.requiresVerification`, off by default.
- A Today-view chat widget, or an unread count in the document title.

## 11. Global chat (migration 7)

Added 2026-09-24. One room, **Global chat**, that every member with names entered can read and post in, across schools. It is public by design, so the rules are the opposite of one-to-one chat in two places: there is no privacy guarantee toward the owner, and the owner moderates it directly.

**Where it lives.** The chat list (`/messages`) starts with a **Group chats** section holding one row, "Global chat", above Recent and Friends. It opens at `/messages?room=global`, which is immersive on phones like a thread. The row shows the newest message as "Name: text", the viewer's unread count and a mute icon. The room counts as one unread chat in the badge when it has unread messages from others and is not muted (`countUnreadChats`).

**Push.** `deliverChat` treats the room as one more candidate (`GLOBAL_CANDIDATE_SQL`, keyed `'global'`) under the §6 rules: the same 60 s delay, 10-minute and daily caps, quiet hours, the account's Message notifications switch, the room's own mute, and `global_members.notified_seq` so nothing is pushed twice. Recording a push creates a missing `global_members` row through `ensureGlobalMember`, seeded with the member's current read marker, so a newcomer's first push never marks the room's older messages unread. The payload is the same generic one.

**Thread.** Each run of someone else's bubbles carries the sender's display name (with the verified check when they are verified). Mute is per member. There is no Block, Report or closed state in the room itself, but a block made elsewhere (a profile or a one-to-one chat) applies to it one way: the blocker no longer sees the blocked member's room messages, in the thread and its polls, the list preview, the unread count or pushes (`NOT_BLOCKED_SENDER_SQL`, used by `GlobalChatService`, `countUnreadGlobal` and `GLOBAL_CANDIDATE_SQL`). The blocked member's view of the room does not change, so comparing views never reveals a block, and the owner's moderation view is only affected by the owner's own blocks. This is the second exception to "a block hides both people from each other", after D7, and the Block dialog says so. Unblocking brings the messages back. The empty state says who can read it and that slurs are censored.

**Filter (`src/domain/chat-filter.ts`).** `censorSlurs` replaces every slur from a fixed list with asterisks (one per matched letter) before a message is stored, in the room and in one-to-one chat alike (`parseGlobalBody`, `parseBody`), and on owner edits. The stored text keeps `https://` links whole (`censorBody` in `src/domain/chat.ts` censors only the text around what `linkParts` finds), because a censored path segment such as ".../wiki/Coon_Rapids" would turn the link into a different, broken URL. Matching happens on a normalized copy (NFKD, tabs and line breaks read as spaces so they still separate words, other invisible and zero-width characters removed, lowercase, Cyrillic and Greek lookalikes and leetspeak mapped, censor marks inside a word as wildcards but only in a match with at least two real letters, so "f*g" is caught while self-censored swears such as "s***", "h***" or "f***" pass, and a "#" that starts a word is a hashtag rather than a wildcard ("#pics" passes), repeated letters allowed (only the last letter of a stem of three letters or fewer, so "woop" is not "wop"), spaced-out letters joined, with a slur that ends a joined run also found after leading one-letter words ("u r a f a g", "you're a r e t a r d"; only a, i, u, r, o and y are skipped, and not before a doubled letter, so a spaced-out "r a c c o o n" passes); a two-word stem matches across a run of spaces and joining symbols (hyphen, underscore, "/", "\", "+", "~", "&", "=", "^", "<", ">") or a single ".", "," or ":" with nothing around it ("towel/head", "ching:chong"), but never across a clause break such as ", ", ". ", ": ", "...", a dash other than "-", a bracket, a quote or an emoji ("grab a towel—head to the pool" and "my towel 😭 head over" pass), and ambiguous pairs such as "wet back" and "she male" only match when joined or hyphenated; a leet character at the edge of a word may count as a letter or as punctuation, so "faggot!" and "fag1" are caught while "n1gger" still reads as one word; a censor mark at the edge of a word is only ever punctuation, never a letter, so "*retard*" is caught while emphasis such as "*app*", "*id*" or "**on**" passes, at the accepted cost that a slur with its first or last letter starred ("*aggot") passes too; a lone censor mark inside spaced-out letters ("f * g") is still a wildcard) that keeps each character's origin, so the replacement lands on the original characters including any used to disguise the word. Ordinary swearing passes. The composer keeps Send enabled and shows `SLUR_NOTICE` (a fixed string) while the draft has a slur in it, and censors the pending bubble locally (`censorBody`, as the server does). *Amended 2026-10-29:* the composer sends the text as typed, and only the server censors (`messageText`). It stores the censored body and, when the filter changed something, the text as sent in `original`, which reaches the owner only. The owner's bubble shows the censored word's asterisks and reveals the word on hover or focus (`revealableText`). Removed messages and Global edits follow the moderation tiers in README "Staff roles" (`src/server/moderation.ts`). Bubbles and list previews also censor at display time, so messages stored before the filter existed show as asterisks too: a bubble uses `censoredLinkParts`, which censors a link's visible text but keeps its real `href`, so a slur in a link is hidden while the link still works; the server censors a list preview before cutting it to 120 characters, so a slur split at the cut still shows as asterisks; and "Add as task" copies the censored text; the stored text and report evidence are unchanged. Message text is never echoed.

**Owner tools.** Every bubble's actions menu offers the owner **Edit** and **Remove** (on their own messages, Delete). Both take an optional reason (200 characters) that everyone sees: a removed message reads "Removed by the owner: reason"; an edited one keeps the new text and reads "Edited by the owner: reason" under it. Both are recorded in `audit_log` (`global.edit`, `global.delete`) with the seq, sender and reason. A sender can delete their own message ("Message deleted", no reason). Nobody else can edit.


**Data (migration 7).** `global_chat` (one row: `revision`, `last_message_at`), `global_messages` (`seq`, `id`, `sender_id`, `body`, `created_at`, `edited_at`, `deleted_at`, `deleted_by` in `sender|owner`, `reason`, `revision`, unique on `(sender_id, id)` and, since owner Remove and Edit address a message by `id`, also unique on `id` alone (index `global_messages_id`; opening an older database gives any later copy of a shared `id` a fresh UUID)), `global_members` (`user_id`, `last_read_seq`, `notified_seq`, `muted`). Retention matches §3.5 (`pruneGlobalChat`: 180 days, deleted text emptied after 30) and runs in the worker's chat step. Messaging pauses (§3.4) and the per-minute and per-day limits (§3.3) apply to the room; it shares one budget with one-to-one chat (`countSentSince` counts both tables), so 20 room messages in a minute also stop private sends that minute. New-chat limits do not apply.

**API (`global` router, all account-scoped).** `thread({ after? | before? })` returns `{ peer: null, room: { members, canModerate }, messages, revision, lastReadSeq, hasEarlier, reset, muted, pause }`, the same page shape as `chat.thread`, so `useChatThread` drives both with a `ChatTarget` (`{ kind: 'peer', userId }` or `{ kind: 'global' }`). `send({ clientId, body })` (a `clientId` another member already used gets `BAD_REQUEST` "A retry ID cannot be reused for a different message."), `delete({ messageId, reason })`, `edit({ messageId, body, reason })` (owner, `adminScoped`), `read({ seq })`, `mute({ muted })`. `chat.inbox` gains `global: { lastMessage, unread, muted }`. Messages carry `sender: { id, displayName, verified }`, `editedAt` and `reason`.

**Tests.** `src/domain/chat-filter.test.ts` (swearing passes, slurs and obfuscations fail, innocent words pass), `src/server/global-chat.test.ts` (access, filter, delete and edit permissions with reasons and audit rows, revision polling, paging, unread and mute, limits and pauses, retry IDs, retention, account scoping) and the "global chat" test in `tests/e2e/chat.spec.ts`.

A block or unblock advances the room revision and records a durable per-viewer visibility reset threshold in `chat_visibility_resets`, migration 23. An incremental poll whose `after` cursor predates that threshold returns the latest full page with the existing `reset: true` flag. The client replaces its loaded window, removing blocked senders and re-resolving quotes without their text or identity. Every tab with an older cursor resets independently; a poll never consumes the threshold. No new thread response field is required. Affected messages and replies also receive the new message revision, so delayed mutation responses cannot overwrite those refreshed rows. Unblocking uses the same replacement flow to restore visible messages.

## 12. Friend groups (migration 17)

Added 2026-09-25. A **group** is a named chat of up to `CHAT.groupMaxMembers` (20) people. The student who creates it is its **admin**: only they add people (their own accepted friends, with no block between the two of them), remove people and rename it; anyone can leave, and when the admin leaves the member who has been in the group longest becomes admin (the last member leaving deletes the group). A member sees the messages sent since they joined, so adding someone never exposes earlier chatter; someone removed and re-added starts again from that moment. Members can tap a name to open that person's profile, where Block and Report a member live as before.

**Where it lives.** The chat list's **Groups** section holds the Global chat row and then every group the student is in, most recently active first, each with stacked member pictures, "Name: text" preview, unread pill and mute icon, and a **New group** button (name plus a checklist of friends). A group opens at `/messages?group=<id>` (immersive on phones). Its header shows the members' pictures, the name (a button that opens the members sheet), a member count and "You're the admin" for the admin; its menu offers Members (and, for the admin, adding people and Rename group), Mute and Leave group. Bubbles carry the sender's name and picture on the first bubble of a run, as in the room.

**Rules.** A group takes `CHAT.groupsPerDay` (5) creations per student per rolling day and shares the per-minute and per-day send budget with every other chat (`countSentSince` counts three tables). Pauses apply: a paused student can read but not send, and cannot create a group or add people. A block made anywhere applies one way, exactly as in the room: the blocker no longer sees the blocked member's group messages (thread, list preview, unread count, pushes), and the blocked member's view does not change. The admin can remove anyone's message ("Removed by the group admin", audited as `group.remove`); a sender can delete their own. Support removal (`removeFromSchool`) ends every group membership of the removed student (`leaveAllGroups`).

**Reports.** A member reports one message (the §3.1 anchored window: 15 before, the message, 14 after) against its sender, with the optional block. The frozen snapshot holds every member's messages in that window, each tagged with `senderId`, so `admin.showEvidence` names each sender; `admin.redactMessage` hides a group message the same way. `reports.group_id` marks a group report (no foreign key, like `thread_id`); `admin.reports` counts it as a chat report. One open report per (reporter, group).

**Push and the badge.** `GROUP_CANDIDATES_SQL` in `notifications.ts` adds each unmuted group with an unread, unpushed message from someone else (not blocked, sent since the member joined) under the §6 rules; `chat_group_members.notified_seq` stops repeats. `countUnreadGroups` adds each such group to the badge (`countUnreadChats`), and a muted group is left out.

**Data (migration 17).** `chat_groups` (`id`, `name`, `creator_id`, `revision`, `last_message_at`, `created_at`), `chat_group_members` (`group_id`, `user_id`, `role` in `admin|member`, `joined_at`, `left_at`, `last_read_seq`, `delivered_seq`, `notified_seq`, `muted`, `typing_until`) and `chat_group_messages` (`seq`, `id` unique across groups, `group_id`, `sender_id`, `body`, `created_at`, `deleted_at`, `deleted_by` in `sender|admin|support`, `revision`). Retention matches §3.5 (`pruneGroupChat`: messages after 180 days, deleted text after 30, idle groups after 180, members through the cascade).

**API (`group` router, all account-scoped).** `create({ name, memberIds })`, `rename`, `addMembers`, `removeMember`, `leave`, `thread({ groupId, after? | before? })` (the same page shape as `chat.thread`, with `group: { id, name, createdAt, role, members }` and `receipts`), `send`, `delete`, `read`, `mute`, `typing`, `report({ groupId, category, note, seq, block })`. `chat.inbox` gains `groups: GroupSummary[]`. Errors are fixed strings: "You are not in this group." (`NOT_FOUND`, for strangers and people who left), "Only the group admin can do that." (`FORBIDDEN`), "You can only add your friends to a group." (`BAD_REQUEST`, the same wording whether the person is not a friend or a block exists, so it is no probe), "A group can have up to 20 people.", "You created 5 groups today. Try again tomorrow.".

**Tests.** `src/server/group-chat.test.ts` and the two group tests in `tests/e2e/chat.spec.ts`.

Group polls use the same visibility reset thresholds as the Global room in §11. A block or unblock advances each current group's revision and records the blocker's threshold for that group. Polls with older cursors return the latest full page with `reset: true`, which makes the client replace all loaded rows and suppress blocked quotes, including their sender names and `fromMe`. Other members keep their own visibility rules.

## 13. Profile pictures, formatting, receipts and typing (migration 17)

Added 2026-09-25.

**Profile pictures.** Every member row (`avatarUrl` in `src/server/avatars.ts`) carries `avatar: string | null`: the picture the student uploaded (`/api/avatars/<id>?v=<version>`, a route handler that requires a signed-in session and lets the browser keep the versioned URL for a year), else their Google profile picture (saved at sign-in from the OpenID `picture` claim, only when it is an https URL on `googleusercontent.com`, which the CSP `img-src` allows), else null for a gradient initial. The account sheet's **Profile photo** controls upload a photo (cropped square and scaled to 256 px in the browser, `encodeAvatar` in `avatar-settings.tsx`, at most `AVATAR_MAX_BYTES` (200 KB) of JPEG, PNG or WebP whose bytes are sniffed on the server), switch to the Google photo, or show only the initial (`avatar.upload`, `avatar.clear({ source })`). Pictures show in the chat list, thread headers, group bubbles, the members sheet, People, the profile sheet and the shell. `CONTEXT_VERSION` is 3.

**Formatting.** `src/domain/markdown.ts` parses a body into blocks (paragraph, fenced code, `>` quote, `-`/`1.` list) and inlines (`**bold**`, `_italic_` or `*italic*`, `~~strike~~`, `` `code` ``, https links). The bubble renders that tree as React nodes; text nodes are censored at display time as before. A run of three or more markers is plain text, so the asterisks a censored slur leaves behind never turn into formatting, and `_` inside a word never italicises snake_case. List previews and "Add as task" use `plainText`. The composer's **Formatting** button shows a toolbar (Bold, Italic, Strikethrough, Code) that wraps the selection, with Ctrl/Cmd+B, I, Shift+X and E as shortcuts.

**Delivery and read receipts.** `chat_members.delivered_seq` (and the group equivalent) records the newest message a member's device has fetched: `chat.thread`, `chat.inbox` and the group equivalents update it after their read transaction, only when the response carries something newer, so an idle poll takes no write lock. `last_read_seq` is unchanged (§6). Every thread page carries `receipts: { id, displayName, avatar, deliveredSeq, readSeq, typing }[]` for the other members (empty in the room), read from the base of every poll, so no revision bump is needed. The client shows a caption under the viewer's newest own message only: "Sent", "Delivered" or "Read" in a one-to-one chat; "Sent", "Delivered to n" / "Delivered", "Read by n" / "Read by everyone" in a group.

**Typing.** `chat.typing({ userId, typing })` and `group.typing` set `typing_until` to now + `CHAT.typingMs` (6 s) or clear it; the composer renews the signal every `CHAT.typingRenewMs` (2.5 s) while the draft is non-empty, clears it when the draft empties, on blur with an empty draft and on unmount; a send clears it on the server. Thread pages report `typing` per member, and the log shows a bouncing-dots row ("Bob is typing…", `role="status"`). Best effort, never queued or retried.

## 14. Sanctions the student can see and appeal (migration 17)

Added 2026-09-25 at the owner's request: a student always sees why support paused their messaging or removed them from a school, and can appeal once per sanction.

- `ChatPause` is now `{ until, reason, appealed }`; the pause banner in the chat list and the composer's replacement show the reason and an **Appeal** button (or "Appeal sent" once one is open). The pause dialog on `/admin` labels the reason "Reason (shown to the student)".
- The workspace carries `sanctions: { bans: { schoolId, schoolName, reason, createdAt, appealed }[], pause }`. A removed student lands on the school step, which shows a callout per removal ("Support removed you from {school}", the reason, Appeal) and says they can still join another school; `school.join` on a banned school points there.
- `support.appeal({ kind: 'pause' | 'ban', schoolId?, message })` inserts a `support_requests` row of `kind` `appeal:pause` or `appeal:ban` (a new column; existing requests and feedback have `''`), one open appeal per sanction (`CONFLICT` "You already sent an appeal. Support will review it."), under the existing five-open-requests cap. It appears in the owner's "Correction requests and appeals" inbox with an "Appeal: …" chip, the student's name and buttons **Lift pause** / **Lift removal** (which resolve the appeal) or **Keep as is** (which only resolves it).
- `admin.bans` and `admin.liftBan({ userId, schoolId })` back a new **Removed members** section on `/admin`; lifting a removal deletes the `school_bans` row, resolves the open appeal and writes `member.restore` to `audit_log`. `admin.liftChatPause` now also resolves an open pause appeal.
- Tests: `src/server/sanctions.test.ts`, and the appeal steps of the harassment scenario in `tests/e2e/chat.spec.ts`.

## 15. Replies and reactions (migration 22)

Added 2026-10-16 at the owner's request. One-to-one chats, friend groups and the Global room now support quoted replies and the same six tapbacks as iMessage. Neither feature changes the report snapshot or the owner's access to private text.

**Replies.** Every `send` accepts optional `replyTo`, a positive message seq in that thread. A missing target or a target in another thread gets `BAD_REQUEST` "That message is no longer available." Group targets must be visible to the sender: sent since their current join time, from someone they have not blocked. The Global room also excludes blocked senders. A deleted or support-hidden target remains a valid quote. Retry IDs still identify the original body and quote, and an already-stored retry does not revalidate a target that retention has since removed or spend quota.

Every message returned by `thread`, `send`, `react`, `delete` or Global `edit` carries `replyTo: null | { seq, fromMe, senderName, preview }`. The server resolves the target through a self-join when it reads the message. The name is the target sender's current display name, and the client chooses whether to show "You" from `fromMe`. The preview strips the supported markdown with `plainText`, censors slurs including those inside https URLs, collapses whitespace, trims and cuts to 140 characters. It is null when the target is deleted, hidden, erased, no longer present, before the reader's group join time or from someone the reader blocked. Whenever the target is unavailable, the quote retains its seq but has `senderName: ''`, `fromMe: false` and `preview: null`. This includes soft deletion, support hiding, retention, pre-join group history and blocked senders, so a quote cannot disclose an unavailable sender's identity. The client should show its unavailable-message copy for a null preview.

**Reactions.** `REACTIONS` in `src/domain/chat.ts` fixes the display order to `['❤️', '👍', '👎', '😂', '‼️', '❓']`; `Reaction` is its element type. Each member has at most one reaction on a message, including their own messages. The same emoji toggles off, a different one replaces it, and null removes it. Other emoji get `BAD_REQUEST`. Deleted or hidden messages get `NOT_FOUND`. All three mutations recheck the thread's read permissions and messaging pause inside an immediate transaction. Groups also enforce join-time and block visibility, and the room enforces its one-way block rule. Closed private chats keep `NOT_FOUND` "This chat is closed." The rolling limit is `CHAT.reactionsPerMinute`, 60 requests per member across all chat kinds. Removing a reaction uses the same budget, so toggle spam cannot bypass it. Excess requests get `TOO_MANY_REQUESTS` "You’re reacting too fast. Wait a minute and try again."

Every message carries `reactions: { emoji: Reaction; count: number; mine: boolean }[]`, in `REACTIONS` order, or an empty array. Counts include every member who reacted; `mine` is specific to the viewer. Reactions add no message seq, read marker, unread count, list activity time, preview, push or badge update. The mutation returns the complete message with the caller's new reaction summary, so the client can merge it immediately.

**Delivery.** A reaction increments the thread or room revision and stamps that revision on the existing message. The next `thread({ after: previousRevision })` therefore resends that message. Every message row carries `revision: number`, the stored per-message revision used by the poll cursor. Clients merge rows by seq with newest-revision-wins and reject a row with a lower revision, including delayed send or reaction responses that arrive after deletion. The thread response revision is the polling cursor; a send response must never advance it. `delete` returns `{ deleted: true, message }`, including on an idempotent retry, so its tombstone can be merged immediately. Migration triggers also resend replies when their target is edited, deleted or hard-deleted, so an open quote loses its preview on the next poll without waiting for a full reload. A hard-deleted target's seq deliberately stays in `reply_to_seq`; it is not a foreign key that would delete or detach the reply. Reaction summaries and quotes are resolved for the viewer on every read; report evidence keeps its existing frozen-body shape.

**API.** These are account-scoped mutations. All UUID fields are strings, and `seq` and `replyTo` are positive integers. Existing message fields are unchanged; each message type now includes `MessageExtras`.

```ts
import type { Reaction, MessageExtras } from '@/domain/chat';
import type { ChatMessage } from '@/server/chat';
import type { GroupMessage } from '@/server/group-chat';
import type { GlobalMessage } from '@/server/global-chat';

// Inputs to the tRPC procedures, including account binding:
type PeerSend = { accountId: string; userId: string; clientId: string; body: string; replyTo?: number };
type GroupSend = { accountId: string; groupId: string; clientId: string; body: string; replyTo?: number };
type GlobalSend = { accountId: string; clientId: string; body: string; replyTo?: number };
type PeerReact = { accountId: string; userId: string; seq: number; emoji: Reaction | null };
type GroupReact = { accountId: string; groupId: string; seq: number; emoji: Reaction | null };
type GlobalReact = { accountId: string; seq: number; emoji: Reaction | null };

// chat.send(PeerSend), chat.react(PeerReact) -> { message: ChatMessage }
// group.send(GroupSend), group.react(GroupReact) -> { message: GroupMessage }
// global.send(GlobalSend), global.react(GlobalReact) -> { message: GlobalMessage }
// chat.thread, group.thread and global.thread keep their existing input/page shapes.
// Their messages now carry the required MessageExtras fields:
type Extras = {
  replyTo: null | { seq: number; fromMe: boolean; senderName: string; preview: string | null };
  reactions: { emoji: Reaction; count: number; mine: boolean }[];
};
```

**Data.** Migration 22 is additive and safe to reopen. It adds nullable `reply_to_seq INTEGER` to `chat_messages`, `chat_group_messages` and `global_messages`, with an index on that column in each table. The reaction table DDL is below; each message foreign key cascades through message retention and thread deletion. No extra retention SQL is needed in `jobs.ts`. The short-lived rate-limit rows record no message or emoji and are pruned to the last minute on each reaction request.

```sql
ALTER TABLE chat_messages ADD COLUMN reply_to_seq INTEGER;
ALTER TABLE chat_group_messages ADD COLUMN reply_to_seq INTEGER;
ALTER TABLE global_messages ADD COLUMN reply_to_seq INTEGER;

CREATE TABLE chat_reactions (
  message_seq INTEGER NOT NULL REFERENCES chat_messages(seq) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK(emoji IN ('❤️','👍','👎','😂','‼️','❓')),
  PRIMARY KEY(message_seq, user_id)
);
CREATE TABLE chat_group_reactions (
  message_seq INTEGER NOT NULL REFERENCES chat_group_messages(seq) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK(emoji IN ('❤️','👍','👎','😂','‼️','❓')),
  PRIMARY KEY(message_seq, user_id)
);
CREATE TABLE global_reactions (
  message_seq INTEGER NOT NULL REFERENCES global_messages(seq) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK(emoji IN ('❤️','👍','👎','😂','‼️','❓')),
  PRIMARY KEY(message_seq, user_id)
);
CREATE TABLE chat_reaction_changes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX chat_reaction_changes_user_time ON chat_reaction_changes(user_id, created_at);
```

**Tests.** The existing `chat.test.ts`, `group-chat.test.ts` and `global-chat.test.ts` cover quote validation and read-time previews, retry IDs, deleted and retained targets, tapback toggles and replacements, own-message reactions, emoji validation, missing and deleted messages, pauses, the rolling rate limit and revision polls. Group coverage checks pre-join and blocked targets. `router.test.ts` exercises the real procedure inputs and account binding; `db.test.ts` checks migration reopening, nullable reply columns and cascading message foreign keys.


SSE session and capacity handling: the server captures the signed session at connection, then revalidates its expiry, sign-in age, account suspension and session epoch before every event and every 25-second heartbeat. Invalid sessions receive a final `event: bye`, then the stream closes and leaves the bus. The client closes its EventSource and retries after a randomized 5 to 10 seconds. When the eight-stream account cap evicts the oldest stream, it sends `event: capacity` with `retry: 3600000` before closing. The client treats capacity as terminal, reports disconnected, and opens no replacement until the page has been hidden and becomes visible again, or the connection is manually recreated. Polling continues while SSE is disconnected.

### Who reacted, who read, pasted images (2026-11-10)

This section and the next shipped as the `chat-polish` beta and have been for everyone since 2026-11-17 (PR #89). The beta is retired and the old paths it replaced are gone.

Every message also carries `reactors: { emoji, name, avatar, me }[]`: one entry a person, in the order they reacted (a changed tapback keeps its place), at most `CHAT.reactorsShown` (50). `me` marks the viewer, whose row reads "You". Outside one-to-one chats the list leaves out people the viewer blocked, as their messages are hidden too, so it can be shorter than the counts; the client sums the difference up as "and N more". The server sends the field to everyone. Only the interface below is behind the beta, and members outside it keep the behavior described above.

A pill no longer toggles the viewer's tapback. It opens a "Reactions" popover that lists who reacted, and the viewer's own row removes their tapback. Reacting stays on the action sheet's strip and the double tap. A pill's accessible name is "❤️ 2, Bob and you. Show who reacted", and the same names are its hover title.

In a group, the "Read by 3" caption is a button that opens a "Read by" popover with three lists: Read, Delivered and Not delivered yet, from the receipts the thread already returns. Tapping any of the viewer's own messages, in a group or a one-to-one chat, shows its receipt beside its time, not only the newest message's.

The composer takes an image pasted into the field or dropped anywhere on the window, through the same resize and limits as the "+" button. A paste that also carries plain text stays a text paste, because spreadsheets and word processors put a picture of the copied cells beside the text. A dropped file that is not an image gets "Only images can be sent here."

The look changed too. On dark themes the other side's bubbles use the `secondary` fill with no hairline, because the card-coloured tail had no outline and vanished there. Light themes keep the white card: the grey fill was within 1.1:1 of the page. Quote cards and the composer's reply strip lose their side bar: a 2 px border on a rounded card bent into a crescent.

Review fixes (2026-11-10). Group receipts carry `joinedAt`, and a message's receipts only count members who had joined when it was sent (`receiptsFor`); this also corrects the "Read by N" caption for everyone, which used to count a member added later as a reader. A second image picked, pasted or dropped while the first is still being resized replaces it, and only the newest lands. A drop while offline is refused with "You’re offline. Connect to send an image." and no longer opens the file in the tab. Both lists hand focus back to the button that opened them, and the pills are plain buttons, not toggles. In the beta, on touch screens the "Message actions" button is visually hidden (a long press opens the sheet, and screen readers still reach the button), a double tap only adds a heart, the viewer's confirmed message does not animate a second time, a photo with no caption offers neither "Add as task" nor "Copy", and a photo that fails to load reads "Photo unavailable". For everyone, the log stays at the bottom when a photo finishes loading.

**Editing, mentions, search, GIFs, several images, more reactions (2026-11-11).**

- **Editing your own message.** `chat.editOwn`, `group.editOwn`, `global.editOwn`, `schoolChat.editOwn`. Only the sender, only while the message shows, and only for `CHAT.editWindowMs` (15 minutes) after sending. The body rules and the slur filter apply to the new text. The text as first sent stays in `edited_from` and every member can read it behind "See original" (a member's edit shows to every tier, src/domain/staff.ts). A report's snapshot carries it too. In the rooms a sender's edit stores `edited_rank='member'` and shows as a plain "Edited"; a message a moderator edited can no longer be changed by its sender. The composer does the editing: the message's text replaces the draft, which comes back afterwards.
- **Mentions** (groups and rooms). Typing "@" lists the group's members, or in a room the people who posted in the loaded messages. The send carries the picked ids; the server keeps those who can read the conversation and whose "@Name" the text contains, as JSON `[{id,name}]` in `mentions`. An edit keeps the ones still named and never adds one. The chat list shows an "@" on a group or room with an unread mention. Mentions do not change pushes: a muted chat stays quiet.
- **Search.** `chat.search`, `group.search`, `global.search`, `schoolChat.search`: a case-insensitive substring match on the stored (censored) text, newest first, `CHAT.searchResults` at most, under the same visibility rules as the thread (join time in a group, blocked senders in groups and rooms, no deleted messages). Picking a result loads older pages until the message is on screen.
- **GIFs.** The app sends a GIF as it is (up to `CHAT.gifMaxBytes`); the server stores an animated one as an animated WebP no larger than `CHAT.gifMaxDimension` a side and `CHAT.imageMaxBytes`. Outside the beta a GIF is still flattened on the device.
- **Several images.** Up to `CHAT.imagesPerSend` per press of Send. Each goes out as its own message, the text with the last one, the reply quote with the first.
- **Reactions.** `REACTIONS` grew from six to thirty-four; the first six are the strip, the rest sit behind "More reactions". The reaction tables lost their CHECK on the emoji (rebuilt once, in reaction order); the server validates against `REACTIONS`.

## 16. School chat (migration 30)

Added 2026-11-01. Every school gets one room next to the Global chat. Anyone whose current school (`users.school_id`) is that school, with names entered, can read and post. Nobody from another school can. It follows the Global chat's rules (§11) apart from who is in it.

**Where it lives.** The Groups section of the chat list shows a **School chat** row, with the school's name, right under Global chat. It opens at `/messages?room=school`, which is immersive on phones. Both room headers carry a **Global | School** switch, so the two rooms work as one place. The switch sits in the header row from 640 px up and gets its own line under the header on narrower phones.

**Who is in it.** Membership follows the member's current school. Switching schools, being moved by support or being removed from a school takes the old room away at once: its polls and mutations answer `NOT_FOUND` "You are not in this school chat.", and the client shows "You're not in this school's chat anymore." Joining a school seeds the room's `school_members` row with the room's newest seq (`seedSchoolMember`, called from `Service.join` and support's `moveSchool`), so the new school's backlog never arrives as unread. Rejoining keeps the row's mute. A member without a row starts at the room's newest message from before their account existed, like the Global chat.

**Same as the Global chat.** The slur filter (with the owner's uncensored `original`), moderators' Edit and Remove with a public reason and the moderation tiers of README "Staff roles" (`global.moderate` covers both rooms; audited as `schoolChat.edit` and `schoolChat.delete`, with `schoolId` in the detail), sender deletes, replies and reactions (quotes resolve only inside the same school's room), images (`/api/chat/images/school/<seq>`, checked against the viewer's current school), the one-way block rule with durable visibility resets (`chat_visibility_resets` kind `school`, scope the school id), pauses, the shared per-minute and per-day budget (`countSentSince` counts `school_messages` too), retention (`pruneGlobalChat` prunes both rooms) and the generic push under §6 (`SCHOOL_CANDIDATE_SQL`, keyed `school:<id>`, with `school_members.notified_seq`). The room counts as one unread chat in the badge. There are no receipts or typing signals. Moderators act on a school's room from inside it, so only on the room of their own school; other schools' rooms are left to the filter, their own moderators and messaging pauses.

**Implementation.** `src/server/global-chat.ts` runs both rooms on one engine, `RoomChatService`, over tables of the same shape. `GlobalChatService` and `SchoolChatService` only settle who may use the room. Live events use kind `school` with the school id as key and go to that school's connected members.

**Data (migration 30).** `school_chats` (`id` is the school id, `revision`, `last_message_at`), `school_messages` (the `global_messages` columns, migration 29's `original`, `deleted_rank`, `edited_from` and `edited_rank` included, plus `school_id`, with `id` unique across all schools), `school_members` (`school_id`, `user_id`, `last_read_seq`, `notified_seq`, `muted`) and `school_reactions`. The reply triggers match migration 22. `blocks_school_chat_insert` and `blocks_school_chat_delete` reset the blocker's own school room. Migration 23's step rebuilds an older `chat_visibility_resets` to allow kind `school`, dropping and recreating its two block triggers around the rebuild.

**API (`schoolChat` router, all account-scoped).** The `global` procedures, each with `schoolId`: `thread({ schoolId, after? | before? })` (the global page shape plus `school: { id, name }`), `send`, `react`, `delete`, `edit` (moderators), `read` (answers `unreadSchool`), `mute`. `chat.inbox` gains `school: { schoolId, schoolName, lastMessage, unread, muted } | null`.

**Tests.** `src/server/school-chat.test.ts` covers access, separation from other schools and from the Global chat, moderation and audit, unread and mute, switching schools, blocks, replies and reactions, the shared budget, retention, the router and pushes. `db.test.ts` covers the visibility reset rebuild, and `use-chat.test.ts` covers event matching and draft keys.

## Image messages

Direct chats, friend groups and global chat accept one JPEG, PNG, WebP or GIF per message, with an optional text caption. GIFs become still images. The composer accepts files up to 20 MB, resizes them to at most 1,600 pixels per side and compresses them before upload. The server limits decoded uploads and stored images to 1 MB, re-encodes them as WebP and removes metadata. Caption limits and message rate limits still apply.

Images are stored beside message text in SQLite and included in database backups. `/api/chat/images/<kind>/<seq>` requires a signed-in account and checks current message visibility on every request. Responses are private and not cached. Removing a friendship, blocking, leaving a group, or deleting a message revokes the corresponding image access. Group images follow the same join-time rule as message history.

Reports freeze images with the surrounding message text. Support can see them only through the audited report view. Deleted images are purged with deleted text after 30 days; message retention and report evidence retention apply to images as well. Pending sends keep images only in memory and retry with the same client ID.
