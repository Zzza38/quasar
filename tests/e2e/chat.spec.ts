import sharp from 'sharp';
import { test, expect, hydrating } from './fixtures';
import { type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { encode } from 'next-auth/jwt';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createBeta, readBetaRegistry, writeBetaRegistry } from '../../src/server/beta-registry';
import { openDatabase } from '../../src/server/db';
import { Service } from '../../src/server/service';
import { ChatService } from '../../src/server/chat';
import { CommunityService } from '../../src/server/community';
import { GroupChatService } from '../../src/server/group-chat';
import { exampleSchedule } from '../../src/domain/example';

// Chat is polled (4 s threads, 10 s lists, 15 s badge), so each scenario gets room for several cycles.
test.describe.configure({ timeout: 180_000 });

const OWNER_EMAIL = 'browser-owner@example.com';
const SEND = '**/api/trpc/chat.send*';

type Name = 'alice' | 'bob' | 'cara';
type Seeded = Record<Name, string> & { owner: string; emails: Record<Name, string>; schoolId: string };

/**
 * Alice, Bob and Cara at one school, plus a fresh owner account. `friends` become accepted friendships;
 * `messages` go through ChatService.send with fresh client IDs, so seq, revision and last_message_at are real.
 */
function seed({ friends = [], messages = [] }: { friends?: Array<[Name, Name]>; messages?: Array<[Name, Name, string]> } = {}): Seeded {
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try {
    const service = new Service(db, OWNER_EMAIL);
    const user = (name: string, email = `${randomUUID()}@example.com`) => {
      const id = randomUUID();
      db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(id, id, email, name, `${name} Fullname`, new Date().toISOString());
      return { id, email };
    };
    const alice = user('Alice'), bob = user('Bob'), cara = user('Cara'), owner = user('Owner', OWNER_EMAIL);
    const school = service.createSchool(alice.id, { name: `Chat High ${alice.id.slice(0, 6)}`, location: 'Boston, MA', schedule: exampleSchedule });
    for (const member of [alice, bob, cara, owner]) service.join(member.id, { schoolId: school.id, choice: 'community', grade: '10' });
    const ids: Record<Name, string> = { alice: alice.id, bob: bob.id, cara: cara.id };
    const now = new Date().toISOString();
    for (const [left, right] of friends) {
      const [low, high] = [ids[left], ids[right]].sort() as [string, string];
      db.prepare('INSERT INTO friendships(user_low,user_high,requester_id,status,created_at,responded_at) VALUES(?,?,?,?,?,?)').run(low, high, ids[left], 'accepted', now, now);
    }
    const chat = new ChatService(service);
    for (const [from, to, text] of messages) chat.send(ids[from], ids[to], randomUUID(), text);
    return { ...ids, owner: owner.id, emails: { alice: alice.email, bob: bob.email, cara: cara.email }, schoolId: school.id };
  } finally { db.close(); }
}

/** A message sent from outside the browser, as if the friend used their own phone. */
function sendAs(from: string, to: string, text: string) {
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try { new ChatService(new Service(db, OWNER_EMAIL)).send(from, to, randomUUID(), text); }
  finally { db.close(); }
}

async function authenticate(context: BrowserContext, id: string) {
  const token = await encode({ secret: process.env.E2E_AUTH_SECRET!, token: { userId: id, authAt: Date.now() }, maxAge: 3600 });
  await context.addCookies([{ name: 'next-auth.session-token', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax', expires: Date.now() / 1000 + 3600 }]);
}

const contexts: BrowserContext[] = [];
test.afterEach(async () => { await Promise.all(contexts.splice(0).map((context) => context.close())); });

/** Each student gets their own browser profile, like separate devices. */
async function signedIn(browser: Browser, id: string): Promise<Page> {
  const context = await browser.newContext();
  contexts.push(context);
  await authenticate(context, id);
  return hydrating(await context.newPage());
}
/** A phone: 390×844 with touch, so `(pointer: fine)` is false. */
async function phone(browser: Browser, id: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  contexts.push(context);
  await authenticate(context, id);
  return hydrating(await context.newPage());
}

/** Pick an option from a shadcn/ui Select by its visible label. */
async function choose(select: Locator, option: string) {
  await select.click();
  await select.page().getByRole('option', { name: option, exact: true }).click();
}

/**
 * Where the unread count shows: the sidebar's Messages link on desktop, the dock's People tab on phones (which opens
 * Messages while anything is unread). The badge is decorative; the count is the link's accessible description
 * ("1 unread chat"), and an empty description means no badge.
 */
const badge = (page: Page) => page.getByRole('link', { name: 'Messages', exact: true })
  .or(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People', exact: true })).filter({ visible: true }).first();

/**
 * A closed row looks the same however the chat closed: the name, "Chat closed", a menu with Report and, for a
 * schoolmate, one reopen button ("Add friend", or "Unblock" when the viewer blocked them). Nothing reveals the other side's block.
 */
async function expectClosedRow(page: Page, name: string, reopen: 'Unblock' | 'Add friend' = 'Add friend') {
  const row = page.getByRole('list', { name: 'Chats', exact: true }).getByRole('listitem').filter({ hasText: name });
  await expect(row).toContainText('Chat closed', { timeout: 20_000 });
  await expect(row.getByRole('button')).toHaveCount(2);
  await expect(row.getByRole('button', { name: `More options for ${name}` })).toBeVisible();
  await expect(row.getByRole('button', { name: reopen === 'Unblock' ? `Unblock ${name} and reopen the chat` : `Add friend: ${name}` })).toBeVisible();
  await expect(row.getByRole('link')).toHaveCount(0);
  return row;
}

/** Report and Block are tucked into the thread header's menu; this opens it and picks an item. */
async function fromMenu(page: Page, item: string | RegExp) {
  await page.getByRole('button', { name: 'More options', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** A friend request answered from outside the browser. */
function respondAs(from: string, to: string, accept: boolean) {
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try { new CommunityService(new Service(db, OWNER_EMAIL)).respond(from, to, accept); }
  finally { db.close(); }
}

const notSent = (log: Locator) => log.getByText(/^Not sent\./);

test('friends chat, the badge counts unread chats, and deletion reaches both sides', async ({ browser }, testInfo) => {
  const f = seed({ friends: [['alice', 'bob'], ['bob', 'cara'], ['alice', 'cara']] });
  const bob = await phone(browser, f.bob);
  await bob.goto('/');
  await expect(bob.locator('.tabbar a')).toHaveCount(5);
  await expect(badge(bob)).toHaveAccessibleDescription('');

  const alice = await signedIn(browser, f.alice);
  await alice.goto('/messages');
  await expect(alice.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible();
  const start = alice.getByRole('list', { name: 'Start a chat' });
  await expect(start).toContainText('Bob');
  await start.getByRole('button', { name: 'Open chat with Bob' }).click();
  await expect(alice.getByText('Only you and Bob can read this chat.')).toBeVisible();

  // Hold the send briefly so the pending state is observable; the request itself is untouched.
  await alice.route(SEND, async (route) => { await new Promise((resolve) => setTimeout(resolve, 1_500)); await route.continue(); });
  const aliceComposer = alice.getByRole('textbox', { name: 'Message Bob' });
  await aliceComposer.fill('Hi Bob');
  await aliceComposer.press('Enter');
  const aliceLog = alice.getByRole('log', { name: 'Messages with Bob' });
  // Unsent bubbles sit outside the live log (so a sent message is announced once), inside the thread.
  const aliceThread = alice.getByRole('region', { name: 'Chat with Bob' });
  await expect(aliceThread.getByText('Sending…')).toBeVisible();
  await expect(aliceLog.getByText('Hi Bob', { exact: true })).toBeVisible();
  await expect(aliceThread.getByText('Sending…')).toHaveCount(0, { timeout: 15_000 });
  await alice.unroute(SEND);
  await expect(aliceComposer).toHaveValue('');

  // Bob's badge counts chats, not messages, and arrives with the workspace poll.
  await expect(badge(bob)).toHaveAccessibleDescription('1 unread chat', { timeout: 20_000 });
  await badge(bob).click();
  await bob.getByRole('button', { name: 'Open chat with Alice' }).click();
  const bobLog = bob.getByRole('log', { name: 'Messages with Alice' });
  await expect(bobLog).toContainText('Hi Bob');
  await expect(bob.locator('.tabbar')).toBeHidden();
  const bobComposer = bob.getByRole('textbox', { name: 'Message Alice' });
  await expect(bobComposer).toBeInViewport();

  const hi = bobLog.getByRole('listitem').filter({ hasText: 'Hi Bob' });
  await hi.getByRole('button', { name: 'Message actions' }).click();
  await hi.getByRole('button', { name: 'Add as task' }).click();
  await expect(bob.getByRole('status').filter({ hasText: 'Added to Tasks.' })).toBeVisible();

  // Enter sends on a touch screen too; Shift+Enter is the newline.
  await bobComposer.fill('Hey');
  await bobComposer.press('Shift+Enter');
  await expect(bobComposer).toHaveValue(/\n/);
  await bobComposer.press('Backspace');
  await bobComposer.press('Enter');
  await expect(bobLog.getByText('Hey', { exact: true })).toBeVisible();
  await expect(bobComposer).toHaveValue('');

  await expect(aliceLog.getByText('Hey', { exact: true })).toBeVisible({ timeout: 10_000 });

  const mine = aliceLog.getByRole('listitem').filter({ hasText: 'Hi Bob' });
  await mine.hover();
  await mine.getByRole('button', { name: 'Message actions' }).click();
  await mine.getByRole('button', { name: 'Delete message' }).click();
  const confirmDelete = alice.getByRole('dialog', { name: 'Delete for both of you?' });
  await confirmDelete.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(confirmDelete).toHaveCount(0);
  await expect(aliceLog.getByText('Message deleted')).toBeVisible();
  await expect(bobLog.getByText('Message deleted')).toBeVisible({ timeout: 10_000 });
  await expect(bobLog.getByText('Hi Bob', { exact: true })).toHaveCount(0);

  // Screenshots at 390×844 and desktop size, light and dark; no sideways scrolling on the phone.
  const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for (const scheme of ['light', 'dark'] as const) {
    await bob.emulateMedia({ colorScheme: scheme });
    await alice.emulateMedia({ colorScheme: scheme });
    await expect(bobLog).toBeVisible();
    await noOverflow(bob);
    await bob.screenshot({ path: testInfo.outputPath(`chat-thread-phone-${scheme}.png`) });
    await alice.screenshot({ path: testInfo.outputPath(`chat-thread-desktop-${scheme}.png`) });
  }
  await bob.getByRole('button', { name: 'Back to chats' }).click();
  await alice.goto('/messages');
  await expect(bob.getByRole('list', { name: 'Chats' })).toBeVisible();
  await expect(alice.getByRole('list', { name: 'Chats' })).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await bob.emulateMedia({ colorScheme: scheme });
    await alice.emulateMedia({ colorScheme: scheme });
    await expect(bob.locator('.tabbar')).toBeVisible();
    await noOverflow(bob);
    await bob.screenshot({ path: testInfo.outputPath(`chat-list-phone-${scheme}.png`), fullPage: true });
    await alice.screenshot({ path: testInfo.outputPath(`chat-list-desktop-${scheme}.png`), fullPage: true });
  }
  await bob.emulateMedia({ colorScheme: 'light' });

  // The task came from the message, and reading the chat cleared the badge.
  await bob.goto('/tasks');
  await expect(bob.getByRole('button', { name: 'Edit Hi Bob' })).toBeVisible();
  await expect(badge(bob)).toHaveAccessibleDescription('');
});

test('synthetic phone keyboard sizing keeps typing visible without scrolling the page', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']], messages: Array.from({ length: 20 }, (_, index) => ['alice', 'bob', `Message ${index}`] as [Name, Name, string]) });
  const page = await phone(browser, f.bob);
  await page.goto(`/messages?with=${f.alice}`);
  const composer = page.getByRole('textbox', { name: 'Message Alice' });
  await expect(composer).toBeVisible();

  // iOS shrinks the visual viewport for the keyboard while keeping the layout viewport tall.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 360 });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(() => page.locator('.app').evaluate(element => element.getBoundingClientRect().height)).toBeLessThanOrEqual(360);
  await composer.focus();
  await composer.pressSequentially('A message with enough text to wrap onto another line.');
  await composer.press('Shift+Enter');
  await composer.pressSequentially('Another line while the keyboard is open.');
  await expect(composer).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect.poll(() => composer.evaluate(element => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(360);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('log', { name: 'Messages with Alice' })).toContainText('Another line while the keyboard is open.');
  await expect(composer).toHaveValue('');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.getByRole('button', { name: 'Back to chats' }).click();
  await expect(page.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible();
  await expect.poll(() => page.locator('.app').evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(844);
});

test('global chat: everyone posts, slurs are censored, the owner edits and removes with reasons', async ({ browser }, testInfo) => {
  const f = seed();
  const alice = await signedIn(browser, f.alice);
  await alice.goto('/messages');
  const groups = alice.getByRole('list', { name: 'Groups' });
  await expect(groups.getByRole('button', { name: 'Open Global chat' })).toBeVisible();
  await groups.getByRole('button', { name: 'Open Global chat' }).click();
  await expect(alice.getByText('Everyone on Quasar can read and post here.')).toBeVisible();
  const aliceComposer = alice.getByRole('textbox', { name: 'Message everyone' });
  const aliceLog = alice.getByRole('log', { name: 'Global chat messages' });

  // Swearing passes; a slur (even obfuscated) shows a notice and is stored censored.
  await aliceComposer.fill('this homework is bullshit');
  await aliceComposer.press('Enter');
  await expect(aliceLog.getByText('this homework is bullshit', { exact: true })).toBeVisible();
  await aliceComposer.fill('shut up r3tard');
  await expect(alice.getByRole('status').filter({ hasText: 'Slurs get censored before your message is sent.' })).toBeVisible();
  await aliceComposer.press('Enter');
  await expect(aliceLog.getByText('shut up ******', { exact: true })).toBeVisible();
  await expect(aliceLog.getByText(/r3tard/)).toHaveCount(0);

  // Bob (never a friend of Alice) reads the room with names, and the room counts as one unread chat.
  const bob = await phone(browser, f.bob);
  await bob.goto('/');
  await expect(badge(bob)).toHaveAccessibleDescription('1 unread chat', { timeout: 20_000 });
  await bob.goto('/messages?room=global');
  const bobLog = bob.getByRole('log', { name: 'Global chat messages' });
  await expect(bobLog).toContainText('this homework is bullshit');
  await expect(bobLog.getByText('Alice', { exact: true }).first()).toBeVisible();
  await expect(bob.locator('.tabbar')).toBeHidden();
  const bobComposer = bob.getByRole('textbox', { name: 'Message everyone' });
  await bobComposer.fill('hi from bob');
  await bob.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(bobLog.getByText('hi from bob', { exact: true })).toBeVisible();
  await expect(aliceLog.getByText('hi from bob', { exact: true })).toBeVisible({ timeout: 10_000 });

  // Bob cannot edit or remove Alice's message; Alice can delete her own.
  const bobSeesAlice = bobLog.getByRole('listitem').filter({ hasText: 'this homework is bullshit' });
  await bobSeesAlice.getByRole('button', { name: 'Message actions' }).click();
  await expect(bobSeesAlice.getByRole('button', { name: 'Add as task' })).toBeVisible();
  await expect(bobSeesAlice.getByRole('button', { name: /Edit|Remove|Delete/ })).toHaveCount(0);

  // The owner edits Bob's message and removes Alice's, each with a reason everyone sees.
  const owner = await signedIn(browser, f.owner);
  await owner.goto('/messages?room=global');
  const ownerLog = owner.getByRole('log', { name: 'Global chat messages' });
  await expect(owner.getByText('You moderate this room')).toBeVisible();
  const bobsMessage = ownerLog.getByRole('listitem').filter({ hasText: 'hi from bob' });
  await bobsMessage.hover();
  await bobsMessage.getByRole('button', { name: 'Message actions' }).click();
  await bobsMessage.getByRole('button', { name: 'Edit message' }).click();
  const edit = owner.getByRole('dialog', { name: 'Edit Bob’s message' });
  await edit.getByLabel('Message').fill('hi from bob (be nice)');
  await edit.getByLabel('Reason (optional, shown to everyone)').fill('tone');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toHaveCount(0);
  await expect(ownerLog.getByText('hi from bob (be nice)', { exact: true })).toBeVisible();
  await expect(ownerLog.getByText('Edited by the owner: tone')).toBeVisible();
  const alicesMessage = ownerLog.getByRole('listitem').filter({ hasText: 'this homework is bullshit' });
  await alicesMessage.hover();
  await alicesMessage.getByRole('button', { name: 'Message actions' }).click();
  await alicesMessage.getByRole('button', { name: 'Remove message' }).click();
  const remove = owner.getByRole('dialog', { name: 'Remove Alice’s message?' });
  await remove.getByLabel('Reason (optional, shown to everyone)').fill('keep it school-friendly');
  await remove.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(remove).toHaveCount(0);
  await expect(ownerLog.getByText('Removed by the owner: keep it school-friendly')).toBeVisible();

  // Both changes reach the others by polling, reason included.
  await expect(bobLog.getByText('hi from bob (be nice)', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(bobLog.getByText('Edited by the owner: tone')).toBeVisible();
  await expect(aliceLog.getByText('Removed by the owner: keep it school-friendly')).toBeVisible({ timeout: 10_000 });
  await expect(aliceLog.getByText('this homework is bullshit', { exact: true })).toHaveCount(0);

  for (const scheme of ['light', 'dark'] as const) {
    await bob.emulateMedia({ colorScheme: scheme });
    await owner.emulateMedia({ colorScheme: scheme });
    await bob.screenshot({ path: testInfo.outputPath(`global-chat-phone-${scheme}.png`) });
    await owner.screenshot({ path: testInfo.outputPath(`global-chat-desktop-${scheme}.png`) });
  }
});

test('school chat: the school’s members share a room beside the global chat, and other schools never see it', async ({ browser }, testInfo) => {
  const f = seed();
  // Dan is at another school, with its own room.
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  let dan = '', otherName = '', schoolName = '';
  try {
    const service = new Service(db, OWNER_EMAIL);
    dan = randomUUID();
    db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(dan, dan, `${dan}@example.com`, 'Dan', 'Dan Fullname', new Date().toISOString());
    otherName = `Other Prep ${dan.slice(0, 6)}`;
    const other = service.createSchool(dan, { name: otherName, location: 'Austin, TX', schedule: exampleSchedule });
    service.join(dan, { schoolId: other.id, choice: 'community', grade: '10' });
    schoolName = service.school(f.schoolId).name;
  } finally { db.close(); }

  // Alice finds the room under Global chat, with her school's name, and posts.
  const alice = await signedIn(browser, f.alice);
  await alice.goto('/messages');
  const groups = alice.getByRole('list', { name: 'Groups' });
  await expect(groups.getByRole('button', { name: 'Open Global chat' })).toBeVisible();
  await groups.getByRole('button', { name: `Open School chat, ${schoolName}` }).click();
  await expect(alice.getByText(`Everyone at ${schoolName} can read and post here, and nobody from other schools.`)).toBeVisible();
  const aliceLog = alice.getByRole('log', { name: `School chat messages, ${schoolName}` });
  const aliceComposer = alice.getByRole('textbox', { name: `Message everyone at ${schoolName}` });
  await aliceComposer.fill('who has the bio notes');
  await aliceComposer.press('Enter');
  await expect(aliceLog.getByText('who has the bio notes', { exact: true })).toBeVisible();

  // Bob, on a phone, sees the unread row, opens it, answers, and Alice gets the answer live.
  const bob = await phone(browser, f.bob);
  await bob.goto('/messages');
  const bobRow = bob.getByRole('button', { name: `Open School chat, ${schoolName}` });
  await expect(bobRow).toHaveAccessibleDescription(/1 unread message/, { timeout: 20_000 });
  await bobRow.click();
  await expect(bob).toHaveURL(/room=school/);
  const bobLog = bob.getByRole('log', { name: `School chat messages, ${schoolName}` });
  await expect(bobLog.getByText('who has the bio notes', { exact: true })).toBeVisible();
  await expect(bob.locator('.tabbar')).toBeHidden();
  await bob.getByRole('textbox', { name: `Message everyone at ${schoolName}` }).fill('i do, check the drive');
  await bob.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(aliceLog.getByText('i do, check the drive', { exact: true })).toBeVisible({ timeout: 10_000 });

  // The switch moves between the two rooms; school messages never show up in the global room.
  await bob.getByRole('radiogroup', { name: 'Room' }).getByRole('radio', { name: 'Global' }).click();
  await expect(bob).toHaveURL(/room=global/);
  const bobGlobal = bob.getByRole('log', { name: 'Global chat messages' });
  // Attached, not visible: run alone, the global room is empty and its log has no height.
  await expect(bobGlobal).toBeAttached();
  await expect(bobGlobal.getByText('who has the bio notes', { exact: true })).toHaveCount(0);
  for (const scheme of ['light', 'dark'] as const) {
    await bob.emulateMedia({ colorScheme: scheme });
    await bob.screenshot({ path: testInfo.outputPath(`school-chat-switch-global-phone-${scheme}.png`) });
  }
  await bob.getByRole('radiogroup', { name: 'Room' }).getByRole('radio', { name: 'School' }).click();
  await expect(bobLog.getByText('i do, check the drive', { exact: true })).toBeVisible();

  // The owner moderates the school room too.
  const owner = await signedIn(browser, f.owner);
  await owner.goto('/messages?room=school');
  const ownerLog = owner.getByRole('log', { name: `School chat messages, ${schoolName}` });
  await expect(owner.getByText('You moderate this room')).toBeVisible();
  const bobsMessage = ownerLog.getByRole('listitem').filter({ hasText: 'i do, check the drive' });
  await bobsMessage.hover();
  await bobsMessage.getByRole('button', { name: 'Message actions' }).click();
  await bobsMessage.getByRole('button', { name: 'Remove message' }).click();
  const remove = owner.getByRole('dialog', { name: 'Remove Bob’s message?' });
  await remove.getByLabel('Reason (optional, shown to everyone)').fill('no sharing answers');
  await remove.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(aliceLog.getByText('Removed by the owner: no sharing answers')).toBeVisible({ timeout: 10_000 });

  // Dan's school has its own room, which knows nothing of Alice's.
  const danPage = await signedIn(browser, dan);
  await danPage.goto('/messages?room=school');
  await expect(danPage.getByText(`Everyone at ${otherName} can read and post here, and nobody from other schools.`)).toBeVisible();
  await expect(danPage.getByText('who has the bio notes')).toHaveCount(0);

  // Cara, at Alice's school, has the room too, with the conversation in it.
  const cara = await signedIn(browser, f.cara);
  await cara.goto('/messages');
  await cara.getByRole('button', { name: `Open School chat, ${schoolName}` }).click();
  await expect(cara.getByRole('log', { name: `School chat messages, ${schoolName}` }).getByText('who has the bio notes', { exact: true })).toBeVisible();

  for (const scheme of ['light', 'dark'] as const) {
    await bob.emulateMedia({ colorScheme: scheme });
    await alice.emulateMedia({ colorScheme: scheme });
    await bob.screenshot({ path: testInfo.outputPath(`school-chat-phone-${scheme}.png`) });
    await alice.screenshot({ path: testInfo.outputPath(`school-chat-desktop-${scheme}.png`) });
  }
  await bob.emulateMedia({ colorScheme: 'light' });
  await bob.goto('/messages');
  await expect(bob.getByRole('button', { name: `Open School chat, ${schoolName}` })).toBeVisible();
  await bob.screenshot({ path: testInfo.outputPath('school-chat-list-phone-light.png') });
});

test('a blocked chat can be reopened: unblock sends a request, and acceptance brings the history back', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']], messages: [['alice', 'bob', 'see you at practice']] });
  const bob = await signedIn(browser, f.bob);
  await bob.goto(`/messages?with=${f.alice}`);
  await expect(bob.getByRole('log', { name: 'Messages with Alice' })).toContainText('see you at practice');
  await fromMenu(bob, 'Block Alice');
  await bob.getByRole('dialog', { name: 'Block Alice?' }).getByRole('button', { name: 'Block', exact: true }).click();
  const row = await expectClosedRow(bob, 'Alice', 'Unblock');
  await row.getByRole('button', { name: 'Unblock Alice and reopen the chat' }).click();
  await expect(bob.getByRole('status').filter({ hasText: 'Alice is unblocked. Friend request sent. The chat reopens when Alice accepts.' })).toBeVisible();
  // Until Alice answers, the row stays closed and now offers a plain friend request.
  await expectClosedRow(bob, 'Alice', 'Add friend');
  respondAs(f.alice, f.bob, true);
  // An acceptance is not a chat event, so the list learns of it from its fallback poll (30 s while the stream is live).
  await expect(bob.getByRole('button', { name: 'Open chat with Alice' })).toBeVisible({ timeout: 40_000 });
  await bob.getByRole('button', { name: 'Open chat with Alice' }).click();
  await expect(bob.getByRole('log', { name: 'Messages with Alice' })).toContainText('see you at practice');
  await expect(bob.getByRole('textbox', { name: 'Message Alice' })).toBeVisible();
});

test('a failed send keeps the text and retries without duplicating', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']] });
  const page = await signedIn(browser, f.alice);
  await page.goto(`/messages?with=${f.bob}`);
  const composer = page.getByRole('textbox', { name: 'Message Bob' });
  const log = page.getByRole('log', { name: 'Messages with Bob' });
  const thread = page.getByRole('region', { name: 'Chat with Bob' });
  await expect(composer).toBeEnabled();
  await expect(page.getByText('No messages yet.')).toBeVisible();

  // Network failure: one automatic retry, then "Not sent." with Retry; the text stays.
  await page.route(SEND, (route) => route.abort());
  await composer.fill('Math at 3?');
  await composer.press('Enter');
  const math = thread.getByRole('list', { name: 'Unsent messages' }).getByRole('listitem').filter({ hasText: 'Math at 3?' });
  await expect(notSent(math)).toBeVisible({ timeout: 20_000 });
  await expect(math.getByRole('button', { name: 'Discard' })).toBeVisible();
  await page.unroute(SEND);
  await math.getByRole('button', { name: 'Retry sending' }).click();
  await expect.poll(async () => (await thread.getByText('Sending…').count()) + (await notSent(thread).count()), { timeout: 15_000 }).toBe(0);
  await expect(log.getByText('Math at 3?', { exact: true })).toHaveCount(1);

  // Lost response: the server stores the message, the browser never sees the answer. The thread poll
  // (or the retry, which returns the stored row) reconciles it without pressing Retry.
  await page.route(SEND, async (route) => { await route.fetch(); await route.abort(); });
  await composer.fill('See you there');
  await composer.press('Enter');
  await expect(thread.getByText('See you there', { exact: true })).toBeVisible();
  await expect.poll(async () => (await thread.getByText('Sending…').count()) + (await notSent(thread).count()), { timeout: 15_000 }).toBe(0);
  await page.unroute(SEND);

  await page.reload();
  await expect(log.getByText('Math at 3?', { exact: true })).toHaveCount(1);
  await expect(log.getByText('See you there', { exact: true })).toHaveCount(1);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try { expect((db.prepare('SELECT count(*) AS n FROM chat_messages WHERE sender_id=?').get(f.alice) as { n: number }).n).toBe(2); }
  finally { db.close(); }

  const bob = await signedIn(browser, f.bob);
  await bob.goto(`/messages?with=${f.alice}`);
  const bobLog = bob.getByRole('log', { name: 'Messages with Alice' });
  await expect(bobLog.getByText('Math at 3?', { exact: true })).toHaveCount(1);
  await expect(bobLog.getByText('See you there', { exact: true })).toHaveCount(1);
});

test('offline shows the connect state and recovers', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob'], ['alice', 'cara']], messages: [['cara', 'alice', 'Are you going to practice?']] });
  const page = await signedIn(browser, f.alice);
  const context = page.context();
  await page.goto(`/messages?with=${f.bob}`);
  const composer = page.getByRole('textbox', { name: 'Message Bob' });
  const log = page.getByRole('log', { name: 'Messages with Bob' });
  const thread = page.getByRole('region', { name: 'Chat with Bob' });
  await expect(composer).toBeEnabled();
  await expect(badge(page)).toHaveAccessibleDescription('1 unread chat', { timeout: 20_000 });
  await composer.fill('Draft about lunch');

  await context.setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: 'You’re offline. Saved messages may be out of date. New messages load when you reconnect.' })).toBeVisible();
  await expect(page.getByText('Schedule and task changes stay saved')).toHaveCount(0);
  await expect(composer).toBeDisabled();
  await expect(composer).toHaveAttribute('placeholder', 'Offline');
  await expect(composer).toHaveValue('Draft about lunch');
  await expect(badge(page)).toHaveAccessibleDescription('');

  sendAs(f.bob, f.alice, 'Bob wrote while you were offline');

  await context.setOffline(false);
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue('Draft about lunch');
  await expect(log.getByText('Bob wrote while you were offline', { exact: true })).toBeVisible({ timeout: 20_000 });

  // D5: confirmed messages may persist only in the account-scoped received cache.
  await composer.fill('ZX-DEVICE-7');
  await composer.press('Enter');
  await expect(log.getByText('ZX-DEVICE-7', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(thread.getByText('Sending…')).toHaveCount(0, { timeout: 15_000 });
  sendAs(f.bob, f.alice, 'ZX-DEVICE-8');
  await expect(log.getByText('ZX-DEVICE-8', { exact: true })).toBeVisible({ timeout: 20_000 });

  const markers = ['ZX-DEVICE-7', 'ZX-DEVICE-8', 'Draft about lunch', 'Bob wrote while you were offline'];
  const found = await page.evaluate(async (needles: string[]) => {
    const hits: string[] = [];
    const check = (where: string, text: string) => { for (const needle of needles) if (text.includes(needle)) hits.push(`${where}: ${needle}`); };
    const blobs: Array<{ where: string; blob: Blob }> = [];
    const flatten = (where: string, value: unknown): string => {
      try {
        return JSON.stringify(value, (_key, entry: unknown) => {
          if (entry instanceof Blob) { blobs.push({ where, blob: entry }); return '[blob]'; }
          if (entry instanceof ArrayBuffer || ArrayBuffer.isView(entry)) return new TextDecoder().decode(entry instanceof ArrayBuffer ? entry : new Uint8Array(entry.buffer));
          return entry;
        }) ?? String(value);
      } catch { return String(value); }
    };
    const request = <T,>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

    // Every record of every object store in every IndexedDB database (whatsnext-offline-v1 included).
    const names = (await indexedDB.databases()).map((info) => info.name).filter((name): name is string => Boolean(name));
    for (const name of names) {
      const db = await request(indexedDB.open(name));
      try {
        for (const store of Array.from(db.objectStoreNames)) {
          const tx = db.transaction(store, 'readonly');
          const objects = tx.objectStore(store);
          const [keys, values] = await Promise.all([request(objects.getAllKeys()), request(objects.getAll())]);
          check(`indexedDB ${name}/${store} keys`, flatten(`${name}/${store}`, keys));
          check(`indexedDB ${name}/${store}`, flatten(`${name}/${store}`, values));
        }
      } finally { db.close(); }
    }
    for (const [label, storage] of [['localStorage', localStorage], ['sessionStorage', sessionStorage]] as const) {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index) ?? '';
        if (label === 'localStorage' && key.startsWith('quasar-received-v1:')) continue;
        check(label, `${key}=${storage.getItem(key) ?? ''}`);
      }
    }
    if (typeof caches !== 'undefined') {
      for (const cacheName of await caches.keys()) {
        const cache = await caches.open(cacheName);
        for (const entry of await cache.keys()) {
          check(`cache ${cacheName} url`, entry.url);
          const response = await cache.match(entry);
          if (response) check(`cache ${cacheName} ${entry.url}`, await response.text());
        }
      }
    }
    for (const { where, blob } of blobs) check(`indexedDB blob ${where}`, await blob.text());
    return { hits, databases: names };
  }, markers);
  expect(found.hits).toEqual([]);
  const saved = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('quasar-received-v1:')).map(key => localStorage.getItem(key)).join(''));
  expect(saved).toContain('ZX-DEVICE-8');
  expect(saved).not.toContain('Draft about lunch');
});

test('the harasser blocking first still leaves the victim a report path, and support sees only that chat', async ({ browser }) => {
  const threats = ['You think you are so smart', 'Everyone laughs at you', 'Watch out tomorrow'];
  const f = seed({
    friends: [['alice', 'bob'], ['bob', 'cara'], ['alice', 'cara']],
    messages: [...threats.map((text): [Name, Name, string] => ['bob', 'alice', text]), ['cara', 'alice', 'secret plans for the surprise party']],
  });

  // Bob blocks Alice first.
  const bob = await signedIn(browser, f.bob);
  await bob.goto(`/messages?with=${f.alice}`);
  await expect(bob.getByRole('log', { name: 'Messages with Alice' })).toContainText('Watch out tomorrow');
  await fromMenu(bob, 'Block Alice');
  await bob.getByRole('dialog', { name: 'Block Alice?' }).getByRole('button', { name: 'Block', exact: true }).click();
  await expect(bob.getByRole('status').filter({ hasText: 'Alice is blocked.' })).toBeVisible();
  await expectClosedRow(bob, 'Alice', 'Unblock');

  // Alice keeps a closed row with Report, and the report holds Bob's messages.
  const alice = await signedIn(browser, f.alice);
  await alice.goto('/messages');
  const closed = await expectClosedRow(alice, 'Bob');
  await closed.getByRole('button', { name: 'More options for Bob' }).click();
  await alice.getByRole('menuitem', { name: 'Report Bob' }).click();
  const report = alice.getByRole('dialog', { name: 'Report Bob' });
  await expect(report.getByRole('button', { name: 'Send report' })).toBeDisabled();
  await report.getByRole('radiogroup', { name: 'What’s wrong?' }).getByRole('radio', { name: 'Someone may be in danger' }).click();
  await expect(report.getByText('If someone is in immediate danger, call 911. For crisis support, call or text 988.')).toBeVisible();
  await expect(report.getByRole('checkbox', { name: 'Also block Bob' })).toHaveCount(0);
  await report.getByRole('textbox', { name: 'Anything else? (optional)' }).fill('He keeps threatening me after class.');
  await report.getByRole('button', { name: 'Send report' }).click();
  await expect(report).toHaveCount(0);
  await expect(alice.getByRole('status').filter({ hasText: 'Report sent to support.' })).toBeVisible();

  // Support sees this chat's snapshot only.
  const owner = await signedIn(browser, f.owner);
  await owner.goto('/admin');
  await expect(owner.getByRole('heading', { name: 'Member reports' })).toBeVisible();
  const reportCards = owner.locator('[data-slot="card"]').filter({ has: owner.getByRole('heading', { name: 'Member reports' }) }).locator('ul > li');
  await expect(reportCards.first()).toContainText('Danger');
  const card = owner.getByRole('listitem').filter({ hasText: f.emails.bob });
  await expect(card.getByText('Chat', { exact: true })).toBeVisible();
  await expect(card.getByText('Danger', { exact: true })).toBeVisible();
  await expect(card).toContainText('1 report · 0 removals · 0 pauses');
  await expect(owner.getByText('secret plans')).toHaveCount(0);
  await card.getByRole('button', { name: 'Show messages (3)' }).click();
  const evidence = card.getByRole('list', { name: 'Reported messages' });
  for (const text of threats) await expect(evidence).toContainText(text);
  await expect(evidence.getByRole('listitem')).toHaveCount(3);
  await expect(owner.getByText('secret plans')).toHaveCount(0);
  expect(await owner.content()).not.toContain('secret plans');

  await card.getByRole('button', { name: 'Pause messaging' }).click();
  const pause = owner.getByRole('dialog', { name: 'Pause Bob’s messaging' });
  await choose(pause.getByRole('combobox', { name: 'Pause length' }), '7 days');
  await pause.getByRole('textbox', { name: 'Reason (shown to the student)' }).fill('Threats in chat, reported as danger.');
  await pause.getByRole('button', { name: 'Pause messaging' }).click();
  await expect(pause).toHaveCount(0);
  await expect(owner.getByRole('heading', { name: 'Paused members' })).toBeVisible();
  const paused = owner.locator('[data-slot="card"]').filter({ has: owner.getByRole('heading', { name: 'Paused members' }) });
  const bobPaused = paused.getByRole('listitem').filter({ hasText: f.emails.bob });
  await expect(bobPaused).toContainText('Bob · until');
  await expect(bobPaused).not.toContainText('until lifted');
  await expect(bobPaused.getByRole('button', { name: 'Lift pause' })).toBeVisible();
  expect(await owner.content()).not.toContain('secret plans');

  // Bob can still read, but cannot send, even to Cara. He sees the reason and can appeal once (docs/CHAT.md §14).
  await bob.goto(`/messages?with=${f.cara}`);
  await expect(bob.getByText(/^Support paused your messaging until [^.]+\. Reason: Threats in chat, reported as danger\.$/)).toBeVisible({ timeout: 20_000 });
  await expect(bob.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  await expect(bob.getByRole('textbox', { name: 'Message Cara' })).toHaveCount(0);
  // The list banner and the thread both offer it; either sends one appeal, after which both show it was sent.
  await bob.getByRole('region', { name: 'Chat with Cara' }).getByRole('button', { name: 'Appeal' }).click();
  const appeal = bob.getByRole('dialog', { name: 'Appeal your messaging pause' });
  await appeal.getByRole('textbox', { name: 'Your appeal' }).fill('We sorted it out in person, it was a joke gone wrong.');
  await appeal.getByRole('button', { name: 'Send appeal' }).click();
  await expect(appeal).toHaveCount(0);
  await expect(bob.getByText('Appeal sent. Support will review it.').first()).toBeVisible({ timeout: 20_000 });
  await expect(bob.getByRole('button', { name: 'Appeal' })).toHaveCount(0, { timeout: 40_000 });

  // The owner sees the appeal in the inbox and lifts the pause from it; Bob can send again.
  await owner.reload();
  const inbox = owner.locator('[data-slot="card"]').filter({ has: owner.getByRole('heading', { name: 'Correction requests and appeals' }) });
  const appealCard = inbox.getByRole('listitem').filter({ hasText: 'We sorted it out in person' });
  await expect(appealCard.getByText('Appeal: messaging pause')).toBeVisible();
  await appealCard.getByRole('button', { name: 'Lift pause' }).click();
  await expect(appealCard).toHaveCount(0);
  await expect(owner.getByText('Nobody is paused.')).toBeVisible();
  await expect(bob.getByRole('textbox', { name: 'Message Cara' })).toBeVisible({ timeout: 20_000 });
});

test('friend groups: creating, formatting, typing, read receipts and the admin removing someone', async ({ browser }, testInfo) => {
  const f = seed({ friends: [['alice', 'bob'], ['alice', 'cara']] });
  const alice = await signedIn(browser, f.alice);
  await alice.goto('/messages');
  await alice.getByRole('button', { name: 'New group' }).click();
  const create = alice.getByRole('dialog', { name: 'New group' });
  await create.getByRole('textbox', { name: 'Group name' }).fill('Bio lab crew');
  await create.getByRole('checkbox', { name: 'Bob' }).check();
  await create.getByRole('checkbox', { name: 'Cara' }).check();
  await create.getByRole('button', { name: 'Create group' }).click();
  await expect(create).toHaveCount(0);
  await expect(alice.getByRole('status').filter({ hasText: 'Group “Bio lab crew” created.' })).toBeVisible();
  const aliceLog = alice.getByRole('log', { name: 'Messages in Bio lab crew' });
  await expect(alice.getByText('Only the people in Bio lab crew can read this.')).toBeVisible();
  await expect(alice.getByText('You’re the admin')).toBeVisible();

  // Formatting: the toolbar wraps the selection, and the bubble renders it (no raw asterisks).
  const composer = alice.getByRole('textbox', { name: 'Message Bio lab crew' });
  await alice.getByRole('button', { name: 'Formatting' }).click();
  await composer.fill('bring goggles tomorrow');
  await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(6, 13));
  const scrollBeforeFormatting = await alice.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  await alice.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Bold' }).click();
  await expect(composer).toHaveValue('bring **goggles** tomorrow');
  await expect(composer).toBeFocused();
  await expect.poll(() => composer.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([8, 15]);
  await expect.poll(() => alice.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(scrollBeforeFormatting);
  await composer.press('Enter');
  const sent = aliceLog.getByRole('listitem').filter({ hasText: 'bring goggles tomorrow' });
  await expect(sent.locator('strong', { hasText: 'goggles' })).toBeVisible();
  await expect(sent).not.toContainText('**');
  await expect(sent).toContainText('Sent', { timeout: 15_000 });

  // Bob (phone) opens the group from the list: the message is delivered, then read once he sees it.
  const bob = await phone(browser, f.bob);
  await bob.goto('/messages');
  await bob.getByRole('button', { name: 'Open group Bio lab crew' }).click();
  const bobLog = bob.getByRole('log', { name: 'Messages in Bio lab crew' });
  await expect(bobLog.locator('strong', { hasText: 'goggles' })).toBeVisible();
  await expect(bobLog.getByText('Alice', { exact: true }).first()).toBeVisible();
  await expect(sent).toContainText('Read by 1', { timeout: 20_000 });

  // Typing: Bob starts a message and Alice sees it within a couple of polls; sending clears it.
  const bobComposer = bob.getByRole('textbox', { name: 'Message Bio lab crew' });
  await bobComposer.fill('on it');
  await expect(alice.getByRole('status').filter({ hasText: 'Bob is typing…' })).toBeVisible({ timeout: 20_000 });
  await bob.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(aliceLog.getByText('on it', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(alice.getByRole('status').filter({ hasText: 'Bob is typing…' })).toHaveCount(0, { timeout: 20_000 });

  for (const scheme of ['light', 'dark'] as const) {
    await bob.emulateMedia({ colorScheme: scheme });
    await alice.emulateMedia({ colorScheme: scheme });
    await bob.screenshot({ path: testInfo.outputPath(`group-phone-${scheme}.png`) });
    await alice.screenshot({ path: testInfo.outputPath(`group-desktop-${scheme}.png`) });
  }

  // Cara can read but not manage; Alice removes her from the members sheet and Cara is told at the next poll.
  const cara = await signedIn(browser, f.cara);
  await cara.goto('/messages');
  await cara.getByRole('button', { name: 'Open group Bio lab crew' }).click();
  await expect(cara.getByRole('log', { name: 'Messages in Bio lab crew' })).toContainText('on it');
  await cara.getByRole('button', { name: 'More options', exact: true }).click();
  await expect(cara.getByRole('menuitem', { name: 'Rename group' })).toHaveCount(0);
  await cara.keyboard.press('Escape');
  await fromMenu(alice, /Members/);
  const members = alice.getByRole('dialog', { name: 'Bio lab crew' });
  await expect(members.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveCount(3);
  await members.getByRole('button', { name: 'Remove Cara from the group' }).click();
  await expect(members.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveCount(2);
  await alice.keyboard.press('Escape');
  await expect(cara.getByText('You’re not in this group anymore.')).toBeVisible({ timeout: 20_000 });
  await expect(cara.getByRole('textbox', { name: 'Message Bio lab crew' })).toHaveCount(0);
  await expect(alice.getByText('2 members')).toBeVisible();
});

test('reactions and replies: a tapback shows on both sides and toggles off, a reply quotes its target and jumps to it', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']], messages: [['bob', 'alice', 'Did you finish the pre-lab?'], ['bob', 'alice', 'Question 4 is weird']] });
  const alice = await signedIn(browser, f.alice);
  await alice.goto(`/messages?with=${f.bob}`);
  const aliceLog = alice.getByRole('log', { name: 'Messages with Bob' });
  const target = aliceLog.getByRole('listitem').filter({ hasText: 'Did you finish the pre-lab?' });
  await expect(target).toBeVisible();

  // React from the action sheet: the strip's toggle, then the pill under the bubble with the viewer in it.
  await target.hover();
  await target.getByRole('button', { name: 'Message actions' }).click();
  const heart = target.getByRole('button', { name: 'React with heart' });
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
  await heart.click();
  const myPill = target.getByRole('button', { name: '❤️ 1, you reacted' });
  await expect(myPill).toBeVisible();
  await expect(target.getByRole('button', { name: 'React with heart' })).toHaveCount(0);

  // Bob sees it after a poll, with the count but without "you reacted"; a second reaction from him makes it two.
  const bob = await phone(browser, f.bob);
  await bob.goto(`/messages?with=${f.alice}`);
  const bobLog = bob.getByRole('log', { name: 'Messages with Alice' });
  const bobsOwn = bobLog.getByRole('listitem').filter({ hasText: 'Did you finish the pre-lab?' });
  await expect(bobsOwn.getByRole('button', { name: '❤️ 1' })).toBeVisible({ timeout: 10_000 });
  await bobsOwn.getByRole('button', { name: '❤️ 1' }).click();
  await expect(bobsOwn.getByRole('button', { name: '❤️ 2, you reacted' })).toBeVisible();
  await expect(target.getByRole('button', { name: '❤️ 2, you reacted' })).toBeVisible({ timeout: 10_000 });

  // Tapping the pill toggles Alice's reaction off; Bob's stays.
  await target.getByRole('button', { name: '❤️ 2, you reacted' }).click();
  await expect(target.getByRole('button', { name: '❤️ 1' })).toBeVisible();
  await expect(bobsOwn.getByRole('button', { name: '❤️ 1, you reacted' })).toBeVisible({ timeout: 10_000 });

  // Reply from the action sheet: the composer shows the quote strip, the sent bubble carries the quote card.
  // The reply's quote repeats the target's text, so the reply is excluded by its own text (an open action sheet adds text too).
  const second = aliceLog.getByRole('listitem').filter({ hasText: 'Question 4 is weird', hasNotText: 'It wants grams' });
  await second.hover();
  await second.getByRole('button', { name: 'Message actions' }).click();
  await second.getByRole('button', { name: 'Reply to message' }).click();
  const strip = alice.getByRole('status').filter({ hasText: 'Question 4 is weird' });
  await expect(strip).toContainText('Bob');
  const composer = alice.getByRole('textbox', { name: 'Message Bob' });
  await expect(composer).toBeFocused();
  await composer.fill('It wants grams');
  await composer.press('Enter');
  await expect(strip).toHaveCount(0);
  const sent = aliceLog.getByRole('listitem').filter({ hasText: 'It wants grams' });
  const quote = sent.getByRole('button', { name: 'Quoted Bob: Question 4 is weird' });
  await expect(quote).toBeVisible({ timeout: 15_000 });
  await expect(bobLog.getByRole('listitem').filter({ hasText: 'It wants grams' }).getByRole('button', { name: 'Quoted You: Question 4 is weird' })).toBeVisible({ timeout: 10_000 });

  // Tapping the quote highlights the message it points at.
  await quote.click();
  await expect(second).toHaveAttribute('data-highlighted', 'true');
  await expect(second).not.toHaveAttribute('data-highlighted', 'true', { timeout: 5_000 });

  // Escape in the composer drops a pending reply without sending anything.
  await second.hover();
  await second.getByRole('button', { name: 'Message actions' }).click();
  await second.getByRole('button', { name: 'Reply to message' }).click();
  await expect(alice.getByRole('button', { name: 'Cancel reply' })).toBeVisible();
  await composer.press('Escape');
  await expect(alice.getByRole('button', { name: 'Cancel reply' })).toHaveCount(0);
});

test('instant delivery: a message reaches the other side through the event stream well under the poll interval', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']], messages: [['alice', 'bob', 'ready?']] });
  const alice = await signedIn(browser, f.alice);
  await alice.goto(`/messages?with=${f.bob}`);
  const bob = await phone(browser, f.bob);
  await bob.goto(`/messages?with=${f.alice}`);
  const bobLog = bob.getByRole('log', { name: 'Messages with Alice' });
  await expect(bobLog).toContainText('ready?');
  // Let both streams connect before timing anything.
  await alice.waitForTimeout(1_500);
  const composer = alice.getByRole('textbox', { name: 'Message Bob' });
  const latencies: number[] = [];
  for (const text of ['ping one', 'ping two', 'ping three']) {
    await composer.fill(text);
    const sentAt = Date.now();
    await composer.press('Enter');
    await expect(bobLog.getByText(text, { exact: true })).toBeVisible({ timeout: 5_000 });
    latencies.push(Date.now() - sentAt);
  }
  console.log(`event-stream delivery latency ms: ${latencies.join(', ')}`);
  // Polling alone would take up to 15 s while the stream is connected; the stream makes each hop sub-second.
  expect(Math.min(...latencies)).toBeLessThan(1_500);
  expect(Math.max(...latencies)).toBeLessThan(3_000);
});

test('a group message can be reported, and the snapshot names every sender', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob'], ['alice', 'cara']] });
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  let groupId: string;
  try {
    const groups = new GroupChatService(new Service(db, OWNER_EMAIL));
    groupId = groups.create(f.alice, { name: 'Study crew', memberIds: [f.bob, f.cara] }).id;
    groups.send(f.cara, groupId, randomUUID(), 'anyone have the notes?');
    groups.send(f.bob, groupId, randomUUID(), 'nobody wants you here');
  } finally { db.close(); }
  const alice = await signedIn(browser, f.alice);
  await alice.goto(`/messages?group=${groupId}`);
  const log = alice.getByRole('log', { name: 'Messages in Study crew' });
  const nasty = log.getByRole('listitem').filter({ hasText: 'nobody wants you here' });
  await nasty.hover();
  await nasty.getByRole('button', { name: 'Message actions' }).click();
  await nasty.getByRole('button', { name: 'Report message' }).click();
  const report = alice.getByRole('dialog', { name: 'Report message' });
  await expect(report).toContainText('from everyone in the group');
  await report.getByRole('radiogroup', { name: 'What’s wrong?' }).getByRole('radio', { name: 'Bullying or harassment' }).click();
  await report.getByRole('checkbox', { name: 'Also block Bob' }).uncheck();
  await report.getByRole('button', { name: 'Send report' }).click();
  await expect(report).toHaveCount(0);
  await expect(alice.getByRole('status').filter({ hasText: 'Report sent to support.' })).toBeVisible();

  const owner = await signedIn(browser, f.owner);
  await owner.goto('/admin');
  const card = owner.getByRole('listitem').filter({ hasText: f.emails.bob });
  await expect(card.getByText('Chat', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: /^Show messages/ }).click();
  const evidence = card.getByRole('list', { name: 'Reported messages' });
  await expect(evidence.getByRole('listitem').filter({ hasText: 'anyone have the notes?' })).toContainText('Cara');
  await expect(evidence.getByRole('listitem').filter({ hasText: 'nobody wants you here' })).toContainText('Reported message');
  // Hide message asks with the browser's confirm() (the admin page is owner-only, docs/CHAT.md §3.2).
  owner.on('dialog', (dialog) => void dialog.accept());
  await evidence.getByRole('listitem').filter({ hasText: 'nobody wants you here' }).getByRole('button', { name: 'Hide message' }).click();
  await expect(log.getByText('Hidden by support')).toBeVisible({ timeout: 20_000 });
});

test('reporting a message with block closes the chat identically for both', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']], messages: [['bob', 'alice', 'You are so annoying'], ['bob', 'alice', 'Nobody wants you at lunch']] });
  const bob = await signedIn(browser, f.bob);
  await bob.goto(`/messages?with=${f.alice}`);
  await expect(bob.getByRole('log', { name: 'Messages with Alice' })).toContainText('Nobody wants you at lunch');
  await expect(bob.getByRole('textbox', { name: 'Message Alice' })).toBeVisible();

  const alice = await signedIn(browser, f.alice);
  await alice.goto(`/messages?with=${f.bob}`);
  const second = alice.getByRole('log', { name: 'Messages with Bob' }).getByRole('listitem').filter({ hasText: 'Nobody wants you at lunch' });
  await second.hover();
  await second.getByRole('button', { name: 'Message actions' }).click();
  await second.getByRole('button', { name: 'Report message' }).click();
  const report = alice.getByRole('dialog', { name: 'Report message' });
  await report.getByRole('radiogroup', { name: 'What’s wrong?' }).getByRole('radio', { name: 'Bullying or harassment' }).click();
  await expect(report.getByRole('checkbox', { name: 'Also block Bob' })).toBeChecked();
  await report.getByRole('button', { name: 'Send report' }).click();
  await expect(alice.getByRole('status').filter({ hasText: 'Report sent. Bob is blocked.' })).toBeVisible();
  await expectClosedRow(alice, 'Bob', 'Unblock');

  // Bob's open thread closes at the next poll, and his row matches the harasser-blocked case.
  await expect(bob.getByText('This chat is closed.')).toBeVisible({ timeout: 20_000 });
  await expect(bob.getByRole('textbox', { name: 'Message Alice' })).toHaveCount(0);
  await bob.getByRole('button', { name: 'All chats' }).click();
  await expectClosedRow(bob, 'Alice');

  const owner = await signedIn(browser, f.owner);
  await owner.goto('/admin');
  const card = owner.getByRole('listitem').filter({ hasText: f.emails.bob });
  await expect(card.getByText('Chat', { exact: true })).toBeVisible();
  await expect(card.getByText('Bullying', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: /^Show messages/ }).click();
  const evidence = card.getByRole('list', { name: 'Reported messages' });
  await expect(evidence.getByRole('listitem').filter({ hasText: 'Nobody wants you at lunch' })).toContainText('Reported message');
  await expect(evidence.getByRole('listitem').filter({ hasText: 'You are so annoying' })).not.toContainText('Reported message');
});

test('image messages preview, send without captions, open full size and stay private', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']] });
  const alice = await signedIn(browser, f.alice);
  await alice.goto('/messages');
  await alice.getByRole('button', { name: 'Open chat with Bob' }).click();
  const { default: sharp } = await import('sharp');
  const photo = await sharp({ create: { width: 2000, height: 1200, channels: 3, background: '#3478ab' } }).png().toBuffer();
  await alice.getByLabel('Choose message image').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: photo });
  await expect(alice.getByAltText('Image to send')).toBeVisible();
  await alice.getByRole('button', { name: 'Remove image', exact: true }).click();
  await expect(alice.getByAltText('Image to send')).toHaveCount(0);
  await expect(alice.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await alice.getByLabel('Choose message image').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: photo });
  await expect(alice.getByAltText('Image to send')).toBeVisible();
  await alice.getByRole('button', { name: 'Send', exact: true }).click();
  const log = alice.getByRole('log', { name: 'Messages with Bob' });
  const image = log.getByAltText('Message attachment', { exact: true });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1600);
  const url = await image.getAttribute('src');
  await log.getByRole('button', { name: 'View image' }).click();
  await expect(alice.getByAltText('Message attachment, full size')).toBeVisible();
  await alice.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  const bob = await phone(browser, f.bob);
  await bob.goto('/messages');
  await bob.getByRole('button', { name: 'Open chat with Alice' }).click();
  await expect(bob.getByRole('log').getByAltText('Message attachment', { exact: true })).toBeVisible();
  expect((await bob.request.get(url!)).status()).toBe(200);
  const cara = await signedIn(browser, f.cara);
  expect((await cara.request.get(url!)).status()).toBe(404);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try { new CommunityService(new Service(db, OWNER_EMAIL)).block(f.bob, f.alice, true); } finally { db.close(); }
  expect((await bob.request.get(url!)).status()).toBe(404);
});

test('chat polish beta: a pasted image attaches, pills list who reacted, and a group caption lists who read', async ({ browser }, testInfo) => {
  const f = seed({ friends: [['alice', 'bob'], ['alice', 'cara']] });
  const key = 'chat-polish';
  // What `npm run beta -- create chat-polish --public` writes; Alice is in it, Bob is not.
  const listPath = join(dirname(process.env.E2E_DATABASE_PATH!), 'betas.json');
  const registry = readBetaRegistry(listPath);
  if (!registry.betas.some((beta) => beta.key === key)) writeBetaRegistry(createBeta(registry, { key, name: 'Chat polish', public: true }), listPath);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  let groupId: string;
  try {
    db.prepare('INSERT INTO beta_members(beta_key,user_id,joined_at) VALUES(?,?,?)').run(key, f.alice, new Date().toISOString());
    const groups = new GroupChatService(new Service(db, OWNER_EMAIL));
    groupId = groups.create(f.alice, { name: 'Lab crew', memberIds: [f.bob, f.cara] }).id;
    groups.send(f.bob, groupId, randomUUID(), 'Did anyone start the write-up?');
    const mine = groups.send(f.alice, groupId, randomUUID(), 'Meet at 3 in the library').message;
    groups.react(f.bob, groupId, mine.seq, '👍');
    groups.react(f.cara, groupId, mine.seq, '❤️');
    groups.read(f.bob, groupId, mine.seq);
  } finally { db.close(); }

  const alice = await signedIn(browser, f.alice);
  await alice.goto(`/messages?group=${groupId}`);
  const log = alice.getByRole('log', { name: 'Messages in Lab crew' });
  const sent = log.getByRole('listitem').filter({ hasText: 'Meet at 3 in the library' });

  // A pill names who is behind it and opens the list; Alice's own row takes her tapback off.
  await sent.getByRole('button', { name: '👍 1, Bob. Show who reacted' }).click();
  const reactions = alice.getByRole('dialog', { name: 'Reactions' });
  await expect(reactions.getByRole('listitem')).toHaveText([/Bob/, /Cara/]);
  await testInfo.attach('who-reacted', { body: await alice.screenshot(), contentType: 'image/png' });
  await alice.keyboard.press('Escape');
  await expect(reactions).toHaveCount(0);
  await sent.hover();
  await sent.getByRole('button', { name: 'Message actions' }).click();
  await sent.getByRole('button', { name: 'React with heart' }).click();
  await sent.getByRole('button', { name: '❤️ 2, Cara and you. Show who reacted' }).click();
  await reactions.getByRole('button', { name: 'You, heart. Remove your reaction' }).click();
  await expect(sent.getByRole('button', { name: '❤️ 1, Cara. Show who reacted' })).toBeVisible();

  // The caption under Alice's newest message opens who read it and who has not got it.
  await sent.getByRole('button', { name: 'Read by 1. Show who' }).click();
  const readers = alice.getByRole('dialog', { name: 'Read by' });
  await expect(readers.getByRole('region', { name: 'Read', exact: true })).toContainText('Bob');
  await expect(readers.getByRole('region', { name: 'Not delivered yet' })).toContainText('Cara');
  await testInfo.attach('read-by', { body: await alice.screenshot(), contentType: 'image/png' });
  await alice.keyboard.press('Escape');

  // Pasting a copied image attaches it; a paste that carries text stays a text paste.
  const composer = alice.getByRole('textbox', { name: 'Message Lab crew' });
  await composer.focus();
  const paste = (withText: boolean) => composer.evaluate(async (field, text) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 200;
    canvas.getContext('2d')!.fillRect(0, 0, 320, 200);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((result) => resolve(result!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'screenshot.png', { type: 'image/png' }));
    if (text) data.setData('text/plain', 'cells');
    return !field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, withText);
  expect(await paste(true)).toBe(false);
  await expect(alice.getByAltText('Image to send')).toHaveCount(0);
  expect(await paste(false)).toBe(true);
  await expect(alice.getByAltText('Image to send')).toBeVisible();
  await composer.press('Enter');
  await expect(log.getByAltText('Message attachment', { exact: true })).toBeVisible();

  // Bob is outside the beta: his pill still toggles his own reaction, and nothing opens a list.
  const bob = await signedIn(browser, f.bob);
  await bob.goto(`/messages?group=${groupId}`);
  const bobs = bob.getByRole('log', { name: 'Messages in Lab crew' }).getByRole('listitem').filter({ hasText: 'Meet at 3 in the library' });
  await bobs.getByRole('button', { name: '👍 1, you reacted' }).click();
  await expect(bobs.getByRole('button', { name: /👍/ })).toHaveCount(0);
  await expect(bob.getByRole('dialog', { name: 'Reactions' })).toHaveCount(0);
});

test('chat polish beta: mention, edit, more reactions, search, several images and a GIF that keeps moving', async ({ browser }, testInfo) => {
  const f = seed({ friends: [['alice', 'bob'], ['alice', 'cara']] });
  const key = 'chat-polish';
  const listPath = join(dirname(process.env.E2E_DATABASE_PATH!), 'betas.json');
  const registry = readBetaRegistry(listPath);
  if (!registry.betas.some((beta) => beta.key === key)) writeBetaRegistry(createBeta(registry, { key, name: 'Chat polish', public: true }), listPath);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  let groupId: string;
  try {
    db.prepare('INSERT OR IGNORE INTO beta_members(beta_key,user_id,joined_at) VALUES(?,?,?)').run(key, f.alice, new Date().toISOString());
    const groups = new GroupChatService(new Service(db, OWNER_EMAIL));
    groupId = groups.create(f.alice, { name: 'Lab crew', memberIds: [f.bob, f.cara] }).id;
    groups.send(f.bob, groupId, randomUUID(), 'Did anyone start the write-up?');
    groups.send(f.alice, groupId, randomUUID(), 'Meet at 3 in the libary');
  } finally { db.close(); }

  const alice = await signedIn(browser, f.alice);
  await alice.goto(`/messages?group=${groupId}`);
  const log = alice.getByRole('log', { name: 'Messages in Lab crew' });
  const composer = alice.getByRole('textbox', { name: 'Message Lab crew' });

  // Typing "@" and a few letters offers the members; Enter picks one instead of sending.
  await composer.fill('thanks @bo');
  const people = alice.getByRole('listbox', { name: 'People to mention' });
  await expect(people.getByRole('option')).toHaveText([/Bob$/]);
  await composer.press('Enter');
  await expect(composer).toHaveValue('thanks @Bob ');
  await composer.press('Enter');
  const thanks = log.getByRole('listitem').filter({ hasText: 'thanks @Bob' });
  await expect(thanks.locator('[data-mention="other"]')).toHaveText('@Bob');

  // Edit: the message's text goes into the composer, and the bubble says "Edited" with the first text behind it.
  const sent = log.getByRole('listitem').filter({ hasText: 'Meet at 3 in the libary' });
  await sent.hover();
  await sent.getByRole('button', { name: 'Message actions' }).click();
  await sent.getByRole('button', { name: 'Edit message' }).click();
  const editor = alice.getByRole('textbox', { name: 'Edit your message' });
  await expect(editor).toHaveValue('Meet at 3 in the libary');
  await expect(alice.getByRole('button', { name: 'Save edit' })).toBeDisabled();
  await editor.fill('Meet at 3 in the library');
  await testInfo.attach('editing', { body: await alice.screenshot(), contentType: 'image/png' });
  await editor.press('Enter');
  const fixed = log.getByRole('listitem').filter({ hasText: 'Meet at 3 in the library' });
  await expect(fixed).toContainText('Edited');
  await expect(composer).toHaveValue('');
  await fixed.getByRole('button', { name: 'See original' }).click();
  await expect(fixed).toContainText('Meet at 3 in the libary');

  // More reactions: the strip's "+" opens the rest.
  const first = log.getByRole('listitem').filter({ hasText: 'Did anyone start the write-up?' });
  await first.hover();
  await first.getByRole('button', { name: 'Message actions' }).click();
  await first.getByRole('button', { name: 'More reactions' }).click();
  await testInfo.attach('more-reactions', { body: await alice.screenshot(), contentType: 'image/png' });
  await first.getByRole('button', { name: 'React with fire' }).click();
  await expect(first.getByRole('button', { name: '🔥 1, you. Show who reacted' })).toBeVisible();

  // Search: a result jumps to its message.
  await alice.getByRole('button', { name: 'More options' }).click();
  await alice.getByRole('menuitem', { name: 'Search messages' }).click();
  const search = alice.getByRole('search', { name: 'Search messages' });
  await search.getByRole('searchbox', { name: 'Search this chat' }).fill('LIBRARY');
  await expect(search.getByRole('list', { name: 'Search results' }).getByRole('listitem')).toHaveCount(1);
  await testInfo.attach('search', { body: await alice.screenshot(), contentType: 'image/png' });
  await search.getByRole('button', { name: /Meet at 3 in the library/ }).click();
  await expect(log.locator('li[data-highlighted]')).toContainText('Meet at 3 in the library');
  await search.getByRole('searchbox').fill('zzzz');
  await expect(search).toContainText('Nothing matches “zzzz”.');
  await search.getByRole('button', { name: 'Done' }).click();
  await expect(search).toHaveCount(0);

  // Two pasted images wait together and go out as two messages, the text under the last.
  await composer.focus();
  const paste = () => composer.evaluate(async (field) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 200;
    canvas.getContext('2d')!.fillRect(0, 0, 320, 200);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((result) => resolve(result!), 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'one.png', { type: 'image/png' }));
    data.items.add(new File([blob], 'two.png', { type: 'image/png' }));
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await paste();
  await expect(alice.getByRole('list', { name: '2 images to send' }).getByRole('img')).toHaveCount(2);
  await composer.fill('both pages');
  await testInfo.attach('two-images', { body: await alice.screenshot(), contentType: 'image/png' });
  await composer.press('Enter');
  await expect(log.getByAltText('Message attachment', { exact: true })).toHaveCount(2);
  await expect(log.getByRole('listitem').filter({ hasText: 'both pages' }).getByAltText('Message attachment', { exact: true })).toHaveCount(1);

  // A GIF from the picker keeps its frames all the way to what the server serves back.
  const side = 32, frames = 3;
  const pixels = Buffer.alloc(side * side * frames * 3);
  for (let frame = 0; frame < frames; frame += 1) pixels.fill(frame * 100, frame * side * side * 3, (frame + 1) * side * side * 3);
  const gif = await sharp(pixels, { raw: { width: side, height: side * frames, channels: 3, pageHeight: side } }).gif({ delay: [90, 90, 90] }).toBuffer();
  await alice.getByLabel('Choose message image').setInputFiles({ name: 'wave.gif', mimeType: 'image/gif', buffer: gif });
  await expect(alice.getByAltText('Image to send')).toBeVisible();
  await composer.press('Enter');
  await expect(log.getByAltText('Message attachment', { exact: true })).toHaveCount(3);
  const url = await log.getByAltText('Message attachment', { exact: true }).last().getAttribute('src');
  const served = await alice.request.get(url!);
  expect(served.status()).toBe(200);
  expect((await sharp(await served.body(), { animated: true }).metadata()).pages).toBe(frames);

  // Bob is outside the beta: the edit still reads "Edited" for him, with no Edit of his own and the six reactions only.
  const bob = await signedIn(browser, f.bob);
  await bob.goto(`/messages?group=${groupId}`);
  const bobLog = bob.getByRole('log', { name: 'Messages in Lab crew' });
  await expect(bobLog.getByRole('listitem').filter({ hasText: 'Meet at 3 in the library' })).toContainText('Edited');
  const own = bobLog.getByRole('listitem').filter({ hasText: 'Did anyone start the write-up?' });
  await own.hover();
  await own.getByRole('button', { name: 'Message actions' }).click();
  await expect(own.getByRole('button', { name: 'React with heart' })).toBeVisible();
  await expect(own.getByRole('button', { name: 'More reactions' })).toHaveCount(0);
  await expect(own.getByRole('button', { name: 'Edit message' })).toHaveCount(0);
  await expect(bobLog.locator('[data-mention]')).toHaveCount(0);
});

test('chat polish beta: a phone thread undoes the page pan iOS makes for the keyboard, but not for a field in a dialog', async ({ browser }) => {
  const f = seed({ friends: [['alice', 'bob']], messages: Array.from({ length: 20 }, (_, index) => ['alice', 'bob', `Message ${index}`] as [Name, Name, string]) });
  const key = 'chat-polish';
  const listPath = join(dirname(process.env.E2E_DATABASE_PATH!), 'betas.json');
  const registry = readBetaRegistry(listPath);
  if (!registry.betas.some((beta) => beta.key === key)) writeBetaRegistry(createBeta(registry, { key, name: 'Chat polish', public: true }), listPath);
  const db = openDatabase(process.env.E2E_DATABASE_PATH!);
  try { db.prepare('INSERT OR IGNORE INTO beta_members(beta_key,user_id,joined_at) VALUES(?,?,?)').run(key, f.bob, new Date().toISOString()); } finally { db.close(); }

  const page = await phone(browser, f.bob);
  await page.goto(`/messages?with=${f.alice}`);
  const composer = page.getByRole('textbox', { name: 'Message Alice' });
  await expect(composer).toBeVisible();
  // iOS keeps the layout viewport tall under the keyboard and pans the page; a spacer gives this browser the same room to scroll.
  await page.evaluate(() => { const spacer = document.createElement('div'); spacer.id = 'pan-room'; spacer.style.height = '600px'; document.body.append(spacer); });
  await composer.focus();
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await composer.pressSequentially('still here');
  await page.evaluate(() => window.scrollTo(0, 450));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(composer).toBeFocused();

  // A focused control outside the thread (a dialog's field) keeps whatever pan the browser gave it.
  await page.evaluate(() => { const outside = document.createElement('button'); outside.id = 'outside-field'; document.body.append(outside); outside.focus(); window.scrollTo(0, 300); });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});
