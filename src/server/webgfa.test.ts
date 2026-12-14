import { issueGoogleCode, LinkIssue, pairGoogle, selectedWorkspace, selectWorkspace } from './account-links';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type Db } from './db';
import { attachGoogleLogin, VerifyMailbox, authFromBridge, bridgeOrigin, createWebgfaAccount, parseUserHeader, readBridge, webgfaKey, webgfaState } from './webgfa';
import { Service } from './service';

const SECRET = 'a'.repeat(64);
const user = { username: 'quasar-preview-test', id: '750b05e1-2473-4dc4-ac54-4734b6acf706', email: 'owner@example.com' };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const bridgeHeaders = (extra: Record<string, string> = {}) => new Headers({ 'x-webgfa-bridge': SECRET, 'x-webgfa-origin': 'https://webgfa.ziona.dev', 'x-webgfa-user': encode(user), ...extra });
const tool = { tool: true, secret: SECRET };

let dir: string;
let db: Db;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'quasar-webgfa-')); db = openDatabase(join(dir, 'test.sqlite')); });
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true }); });

describe('the WebGFA bridge', () => {
  it('trusts the headers only in tool mode with the matching secret', () => {
    expect(readBridge(bridgeHeaders(), tool)).toEqual({ trusted: true, origin: 'https://webgfa.ziona.dev', user });
    expect(readBridge(bridgeHeaders({ 'x-webgfa-bridge': 'b'.repeat(64) }), tool)).toEqual({ trusted: false });
    expect(readBridge(bridgeHeaders({ 'x-webgfa-bridge': SECRET.slice(1) }), tool)).toEqual({ trusted: false });
    const missing = bridgeHeaders(); missing.delete('x-webgfa-bridge');
    expect(readBridge(missing, tool)).toEqual({ trusted: false });
  });

  it('matches nothing when the secret is empty or unset', () => {
    expect(readBridge(bridgeHeaders({ 'x-webgfa-bridge': '' }), { tool: true, secret: '' })).toEqual({ trusted: false });
    expect(readBridge(bridgeHeaders(), { tool: true, secret: undefined })).toEqual({ trusted: false });
  });

  it('ignores every x-webgfa header outside tool mode', () => {
    expect(readBridge(bridgeHeaders(), { tool: false, secret: SECRET })).toEqual({ trusted: false });
    expect(bridgeOrigin(bridgeHeaders(), { tool: false, secret: SECRET })).toBeNull();
    // The default is the build's mode, which is the normal one under test.
    expect(readBridge(bridgeHeaders(), { secret: SECRET })).toEqual({ trusted: false });
  });

  it('treats a malformed user header as a guest, never as someone', () => {
    for (const bad of ['', 'not base64!', encode({ username: 'x' }), encode({ username: 'x', created: null, admin: true }), encode({ username: '', created: null }),
      encode({ username: 'a\u0000b', created: null }), encode({ username: 7, created: null }), encode(['x', null]), Buffer.from('{').toString('base64url'), 'A'.repeat(3000)]) {
      expect(parseUserHeader(bad)).toBeNull();
      expect(readBridge(bridgeHeaders({ 'x-webgfa-user': bad }), tool)).toMatchObject({ trusted: true, user: null });
    }
    expect(parseUserHeader(encode({ ...user, email: 'bad' }))).toBeNull();
    expect(parseUserHeader(encode({ ...user, admin: true }))).toBeNull();
    expect(parseUserHeader(encode({ ...user, email: 'Owner@Example.com' }))).toEqual(user);
  });

  it('only reports an exact http(s) origin, and only when the secret matched', () => {
    expect(bridgeOrigin(bridgeHeaders(), tool)).toBe('https://webgfa.ziona.dev');
    expect(bridgeOrigin(bridgeHeaders({ 'x-webgfa-origin': 'https://webgfa.ziona.dev/' }), tool)).toBeNull();
    expect(bridgeOrigin(bridgeHeaders({ 'x-webgfa-origin': 'javascript:alert(1)' }), tool)).toBeNull();
    expect(bridgeOrigin(bridgeHeaders({ 'x-webgfa-bridge': 'wrong' }), tool)).toBeNull();
  });
});

describe('WebGFA accounts', () => {
  it('creates one account per WebGFA account, however often it is asked', () => {
    const first = createWebgfaAccount(db, user);
    const again = createWebgfaAccount(db, { ...user, email: 'changed@example.com' });
    expect(first.created).toBe(true);
    expect(again).toEqual({ userId: first.userId, created: false });
    expect(db.prepare('SELECT count(*) n FROM users').get()).toEqual({ n: 1 });
    const row = db.prepare('SELECT google_sub, email, google_name, google_picture FROM users WHERE id=?').get(first.userId) as Record<string, string>;
    expect(row.google_sub).toMatch(/^webgfa:[0-9a-f-]{36}$/);
    expect(row).toMatchObject({ email: '', google_name: 'quasar-preview-test', google_picture: '' });
    expect(db.prepare('SELECT webgfa_key, username FROM webgfa_accounts').get()).toEqual({ webgfa_key: webgfaKey(user), username: user.username });
  });

  it('keeps a deleted WebGFA account apart from a new one that reuses its name', () => {
    const old = createWebgfaAccount(db, user);
    const reused = createWebgfaAccount(db, { ...user, id: '7af94eb6-dcfe-4d36-bcea-fb0b7641fa12' });
    expect(reused.userId).not.toBe(old.userId);
  });

  it('signs in the linked account, and treats guests, new and suspended accounts as signed out', () => {
    const trusted = readBridge(bridgeHeaders(), tool);
    expect(webgfaState(db, trusted)).toEqual({ kind: 'new', username: user.username });
    expect(authFromBridge(db, trusted)).toEqual({ userId: null, authAt: null });
    const { userId } = createWebgfaAccount(db, user);
    expect(authFromBridge(db, trusted)).toEqual({ userId, authAt: null });
    expect(authFromBridge(db, readBridge(bridgeHeaders({ 'x-webgfa-bridge': 'wrong' }), tool))).toEqual({ userId: null, authAt: null });
    const guest = bridgeHeaders(); guest.delete('x-webgfa-user');
    expect(webgfaState(db, readBridge(guest, tool))).toEqual({ kind: 'guest' });
    db.prepare("UPDATE users SET suspended_at='now' WHERE id=?").run(userId);
    expect(webgfaState(db, trusted)).toEqual({ kind: 'suspended', username: user.username });
    expect(authFromBridge(db, trusted)).toEqual({ userId: null, authAt: null });
  });

  it('works with the screens that read email and google_sub', () => {
    const { userId } = createWebgfaAccount(db, user);
    const service = new Service(db, 'owner@example.com', '');
    expect(service.isAdmin(userId)).toBe(false);
    const me = service.user(userId);
    expect(me).toMatchObject({ email: '', webgfaUsername: user.username, webgfaEmail: user.email, suggestedNames: { displayName: 'quasar-preview-test', fullName: 'quasar-preview-test' } });
  });
});

describe('verified Google connections', () => {
  const verified = { ...user, email: 'student@example.org', emailVerified: true };
  const google = (id: string, email: string) => db.prepare(
    'INSERT INTO users(id,google_sub,email,google_name,google_picture,created_at) VALUES(?,?,?,?,?,?)'
  ).run(id, id, email, 'Preserved', '', new Date().toISOString());

  it('keeps email-only beta accounts out of Google linking', () => {
    google('email:101', verified.email);
    expect(() => createWebgfaAccount(db, verified)).toThrow(LinkIssue);
    expect(db.prepare('SELECT * FROM webgfa_accounts').all()).toHaveLength(0);
  });

  it('reuses only a verified, unique Google match and keeps the original profile', () => {
    google('101', 'Student@example.org');
    expect(() => createWebgfaAccount(db, { ...verified, emailVerified: false })).toThrow(VerifyMailbox);
    expect(createWebgfaAccount(db, verified)).toEqual({ userId: '101', created: false });
    expect(db.prepare('SELECT google_name FROM users').all()).toEqual([{ google_name: 'Preserved' }]);
    expect(() => createWebgfaAccount(db, { ...verified, id: 'another' })).toThrow(LinkIssue);
  });

  it('refuses suspended and ambiguous matches', () => {
    google('101', verified.email);
    db.exec("UPDATE users SET suspended_at='now'");
    expect(() => createWebgfaAccount(db, verified)).toThrow(LinkIssue);
    db.exec('UPDATE users SET suspended_at=NULL');
    google('102', verified.email);
    expect(() => createWebgfaAccount(db, verified)).toThrow(LinkIssue);
  });

  it.each([false,true])('handles Google joining later with WebGFA verification %s', emailVerified => {
    const { userId } = createWebgfaAccount(db, { ...verified, emailVerified });
    attachGoogleLogin(db, '101', verified.email);
    const id = db.prepare("SELECT id FROM users WHERE google_sub='101'").pluck().get();
    expect(id).toBe(emailVerified ? userId : undefined);
  });

  it.each(['email', 'subject', 'staff'])('explains a protected Google sign-in by %s only to its recent login', protection => {
    google('101', verified.email);
    if (protection === 'email') vi.stubEnv('OWNER_EMAIL', 'Student@example.org');
    if (protection === 'subject') vi.stubEnv('OWNER_GOOGLE_SUB', '101');
    if (protection === 'staff') db.exec("INSERT INTO staff_roles(user_id,role,granted_at) VALUES('101','support','today')");
    const now = Date.now();
    expect(() => issueGoogleCode(db, '101', now, now)).toThrow(/owner and staff.*Choose another Google account/);
    expect(() => issueGoogleCode(db, '101', now - 610000, now)).toThrow(/Sign in with Google again/);
    expect(() => pairGoogle(db, '101', 'bad', verified.email, 'session')).toThrow('This account cannot be connected.');
    expect(db.prepare('SELECT count(*) FROM google_pair_codes').pluck().get()).toBe(0);
  });

  it('gives different instructions for email-only and already connected sign-ins', () => {
    google('email:101', 'other@example.org');
    google('102', verified.email);
    createWebgfaAccount(db, verified);
    const now = Date.now();
    expect(() => issueGoogleCode(db, 'email:101', now, now)).toThrow(/need a Google sign-in/);
    expect(() => issueGoogleCode(db, '102', now, now)).toThrow(/already connected.*Choose another Google account/);
    expect(db.prepare('SELECT count(*) FROM google_pair_codes').pluck().get()).toBe(0);
  });

  it('requires recent proof from the right account and rejects expired or revoked codes', () => {
    const { userId } = createWebgfaAccount(db, verified);
    google('102', 'other@example.org');
    const now = Date.now();
    expect(() => issueGoogleCode(db, '102', now - 610000, now)).toThrow(LinkIssue);
    const { code, email } = issueGoogleCode(db, '102', now, now);
    expect(() => pairGoogle(db, userId, code, verified.email, 's', now)).toThrow(LinkIssue);
    expect(() => pairGoogle(db, userId, code, email, 's', now + 600000)).toThrow(LinkIssue);
    db.exec("UPDATE users SET session_epoch=1 WHERE id='102'");
    expect(() => pairGoogle(db, userId, code, email, 's', now)).toThrow(LinkIssue);
  });

  it('preserves both accounts, isolates sessions, rejects reuse and checks revocation on switches', () => {
    google('101', verified.email);
    createWebgfaAccount(db, verified);
    google('102', 'other@example.org');
    const now = Date.now();
    const { code, email } = issueGoogleCode(db, '102', now, now);
    pairGoogle(db, '101', code, email, 'initiator', now);
    expect(() => pairGoogle(db, '101', code, email, 'initiator', now)).toThrow(LinkIssue);
    expect(selectedWorkspace(db, '102', 'old', now - 1)).toBe('102');
    expect(selectedWorkspace(db, '102', 'fresh', now + 1)).toBe('101');
    expect(() => selectWorkspace(db, '101', 'old', now - 1, '102')).toThrow(LinkIssue);
    selectWorkspace(db, '101', 'initiator', now - 1, '102');
    expect(selectedWorkspace(db, '101', 'initiator', now - 1)).toBe('102');
    expect(selectedWorkspace(db, '101', 'elsewhere', now + 1)).toBe('101');
    db.exec("UPDATE users SET session_epoch=1 WHERE id='102'");
    expect(selectedWorkspace(db, '101', 'initiator', now - 1)).toBe('101');
    expect(() => selectWorkspace(db, '101', 'fresh', now + 1, '102')).toThrow(LinkIssue);
    expect(db.prepare('SELECT count(*) FROM users').pluck().get()).toBe(2);
  });
});

it('keeps privileged Google logins out of the bridge and secondary verification', () => {
  db.prepare("INSERT INTO users(id,google_sub,email,created_at) VALUES('staff','102',?,?)").run(user.email, new Date().toISOString());
  db.exec("INSERT INTO staff_roles(user_id,role,granted_at) VALUES('staff','support','today')");
  expect(() => createWebgfaAccount(db, { ...user, emailVerified: true })).toThrow(LinkIssue);
  expect(() => issueGoogleCode(db, 'staff', Date.now())).toThrow(LinkIssue);
});
