import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { openDatabase, type Db } from './db';
import { appRouter } from './router';
import { Service } from './service';
import { authFromSession, authOptions } from './auth';
import { issueGoogleCode, LinkIssue, pairGoogle } from './account-links';
import { mergeWorkspace } from './account-merge';
import { createWebgfaAccount, VerifyMailbox } from './webgfa';
import { connectOwner, issueOwnerCode, ownerAccess, updateOwnerAccess } from './owner-link';

let db: Db;
const id = randomUUID();
const web = { id: randomUUID(), username: 'verified', email: 'school@example.org', emailVerified: true, session: 'a'.repeat(64), signedAt: Date.now() };
const owner = { email: 'owner@example.org', sub: '12345' };
const main = () => createWebgfaAccount(db, web).userId;
const issue = () => issueOwnerCode(db, id, Date.now());
const connect = () => {
  const userId = main();
  const { code, email } = issue();
  connectOwner(db, userId, web, code, email);
  return userId;
};

beforeEach(() => {
  db = openDatabase(':memory:');
  vi.stubEnv('OWNER_EMAIL', owner.email);
  vi.stubEnv('OWNER_GOOGLE_SUB', owner.sub);
  vi.stubEnv('WEBGFA_OWNER_ID', web.id);
  db.prepare('INSERT INTO users(id,google_sub,email,created_at) VALUES(?,?,?,?)').run(id, owner.sub, owner.email, 'now');
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

it('requires a matching direct Google subject, even if a secondary sign-in shares the Quasar ID', async () => {
  const now = Date.now();
  for (const sub of [owner.sub, 'other']) {
    const callback = authOptions.callbacks!.session!;
    const session = await callback({ token: { sub, email: owner.email, epoch: 0, authAt: now, userId: id },
      session: { user: { id }, expires: new Date(now + 100000).toISOString() } } as unknown as Parameters<typeof callback>[0]);
    expect(authFromSession(db, session as import('next-auth').Session).userId).toBe(sub === owner.sub ? id : null);
  }
});

it('never opens owner data based only on a matching mailbox, even for the pin', () => {
  expect(() => createWebgfaAccount(db, { ...web, email: owner.email, emailVerified: false })).toThrow(VerifyMailbox);
  expect(() => createWebgfaAccount(db, { ...web, email: owner.email, id: randomUUID() })).toThrow(LinkIssue);
  const isolated = createWebgfaAccount(db, { ...web, email: owner.email });
  expect(isolated.created).toBe(true);
  expect(isolated.userId).not.toBe(id);
  expect(ownerAccess(db, isolated.userId, { ...web, email: owner.email })).toBeUndefined();
  expect(db.prepare('SELECT count(*) FROM verified_webgfa_signups').pluck().get()).toBe(0);
});

it('binds each code to the owner and their exact verified WebGFA account', () => {
  const key = main();
  expect(() => issueOwnerCode(db, id, Date.now() - 600001)).toThrow(LinkIssue);
  expect(() => issueGoogleCode(db, id, Date.now())).toThrow(LinkIssue);
  const { code, email } = issue();
  expect(() => pairGoogle(db, key, code, email, web.session)).toThrow(LinkIssue);
  for (const change of [{ emailVerified: false }, { id: randomUUID() }, { email: 'other@example.org' }, { username: 'other' }])
    expect(() => connectOwner(db, key, { ...web, ...change }, code, email)).toThrow(LinkIssue);
  expect(() => connectOwner(db, key, web, code, email, Date.now() + 600_000)).toThrow(LinkIssue);
  connectOwner(db, key, web, code, email);
  expect(() => connectOwner(db, key, web, code, email)).toThrow(LinkIssue);
  expect(ownerAccess(db, key, { ...web, session: 'b'.repeat(64) })).toBeUndefined();
  expect(ownerAccess(db, key, { ...web, emailVerified: false })).toBeUndefined();
  expect(ownerAccess(db, id, undefined, true)).toMatchObject({ current: id, limited: false });
  expect(db.prepare('SELECT count(*) FROM account_pairs').pluck().get()).toBe(0);
  expect(() => mergeWorkspace(db, { id: key, session: web.session, signedAt: web.signedAt }, key)).toThrow(LinkIssue);
});

it('restricts an active session to personal tasks and schedule, without changing direct owner access', async () => {
  const key = connect();
  const link = ownerAccess(db, key, web)!;
  expect(link.current).toBe(key);
  updateOwnerAccess(db, link, id);
  expect(ownerAccess(db, key, web)).toMatchObject({ current: id, limited: true });
  const service = new Service(db, '', '', true);
  const caller = appRouter.createCaller({ service, userId: id, authAt: null });
  expect(await caller.session()).toMatchObject({ isAdmin: false, adminReady: false, staff: null, limitedOwner: true });
  expect(await caller.workspace()).toMatchObject({ limitedOwner: true, staff: null, isAdmin: false, community: { classmates: [], statuses: [] } });
  await expect(caller.admin.security()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(caller.scheduleSignals.list()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(service.canEditSchool(id, 'school')).toBe(false);
  expect(new Service(db).isAdmin(id)).toBe(true);
  updateOwnerAccess(db, link, key);
  expect(ownerAccess(db, key, web)?.current).toBe(key);
  updateOwnerAccess(db, link);
  expect(ownerAccess(db, key, web)).toBeUndefined();
});

it.each(['owner', 'main', 'staff', 'expiry', 'pin'])('checks revocation on each request when changing %s', change => {
  const key = connect();
  if (change === 'staff') db.prepare("INSERT INTO staff_roles(user_id,role,granted_at) VALUES(?,'support','now')").run(key);
  else if (change === 'expiry') db.exec('UPDATE owner_workspace_access SET expires_at=0');
  else if (change === 'pin') vi.stubEnv('WEBGFA_OWNER_ID', randomUUID());
  else db.prepare('UPDATE users SET session_epoch=session_epoch+1 WHERE id=?').run(change === 'main' ? key : id);
  expect(ownerAccess(db, key, web)).toBeUndefined();
});
