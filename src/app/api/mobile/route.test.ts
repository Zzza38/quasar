import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '@/server/db';
import { Service } from '@/server/service';
import { exampleSchedule } from '@/domain/example';
import { POST } from './route';
import { POST as rpc } from '../trpc/[trpc]/route';
import { requestEmailCode } from '@/server/email-signup';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('nodemailer', () => ({ createTransport: () => ({ sendMail }) }));

let db: Db;
const userId = randomUUID();
const origin = 'https://example.org';
vi.mock('@/server/db', async load => ({ ...await load<typeof import('@/server/db')>(), getDb: () => db }));
vi.mock('@/server/auth', () => ({
  getUserId: async () => userId, loginContext: async () => ({ validate: () => ({ userId }) }),
  getAuth: async () => ({ userId: null, authAt: null }),
}));
vi.mock('@/server/beta-registry', async load => ({ ...await load<typeof import('@/server/beta-registry')>(),
  currentBetaRegistry: () => ({ betas: [{ key: 'mobile-app', name: 'Mobile' }], retired: [] }) }));

beforeEach(() => {
  vi.stubEnv('NEXTAUTH_URL', origin);
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,'Alex','Alex Doe','today')").run(userId, userId, 'test@example.org');
  const school = new Service(db).createSchool(userId, { name: 'Example High', location: 'Boston', schedule: exampleSchedule });
  new Service(db).join(userId, { schoolId: school.id, choice: 'community' });
  db.prepare("INSERT INTO beta_members VALUES('mobile-app',?,'today')").run(userId);
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

function post(body: object, token = '', path = 'mobile', from = origin) {
  return (path === 'mobile' ? POST : rpc)(new Request(origin + '/api/' + path, { method: 'POST',
    headers: { origin: from, 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body) }));
}
const issue = async () => (await (await post({ action: 'issue', accountId: userId })).json()).code;
const redeem = (code: string) => post({ action: 'redeem', code });
const connect = async () => (await (await redeem(await issue())).json()).token;

it('binds the browser handoff to the app, leaving manual codes separate', async () => {
  const verifier = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('hex');
  const authorize = (value: unknown) => post({ action: 'issue', accountId: userId, challenge: value });
  expect((await authorize('bad')).status).toBe(401);
  expect((await authorize(null)).status).toBe(401);
  const { code } = await (await authorize(challenge)).json();
  expect((await redeem(code)).status).toBe(401);
  expect((await post({ action: 'redeem', code, verifier: challenge })).status).toBe(401);
  const prove = () => post({ action: 'redeem', code, verifier });
  const { token } = await (await prove()).json();
  expect((await post({ action: 'workspace' }, token)).ok).toBe(true);
  expect((await prove()).status).toBe(401);
  const manual = await issue();
  expect((await post({ action: 'redeem', code: manual, verifier })).status).toBe(401);
  expect((await redeem(manual)).ok).toBe(true);
});

async function emailProof(email = 'test@example.org') {
  vi.stubEnv('GMAIL_USER', 'test@example.org');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'test');
  vi.stubEnv('NEXTAUTH_SECRET', 'test');
  const { challenge } = await requestEmailCode(db, { email });
  return { action: 'email', email, challenge, code: sendMail.mock.lastCall![0].text.match(/\d{6}/)[0] };
}

it('issues one revocable device session after email proof and mobile membership', async () => {
  db.prepare("UPDATE users SET google_sub='email:' || id WHERE id=?").run(userId);
  const proof = await emailProof();
  expect((await post({ ...proof, code: proof.code === '000000' ? '111111' : '000000' })).status).toBe(401);
  const { token } = await (await post(proof)).json();
  expect((await post(proof)).status).toBe(401);
  expect((await post({ action: 'workspace' }, token)).ok).toBe(true);
  db.exec('UPDATE users SET session_epoch=session_epoch+1');
  expect((await post({ action: 'workspace' }, token)).status).toBe(401);
});

it('does not authorize a Google account, a new address or a nonmember through mobile email', async () => {
  expect((await post(await emailProof())).status).toBe(403);
  expect((await post(await emailProof('new@example.org'))).status).toBe(403);
  expect(db.prepare('SELECT COUNT(*) FROM users').pluck().get()).toBe(1);
  db.exec("UPDATE users SET email='other@example.org', google_sub='email:' || id; DELETE FROM beta_members");
  expect((await post(await emailProof('other@example.org'))).status).toBe(403);
  expect(db.prepare('SELECT COUNT(*) FROM mobile_sessions').pluck().get()).toBe(0);
});

it('redeems once and syncs a real task through the same router as the website', async () => {
  const code = await issue();
  const { token } = await (await redeem(code)).json();
  expect((await redeem(code)).status).toBe(401);
  const id = randomUUID();
  const mutation = { mutationId: randomUUID(), accountId: userId, id, base: null, kind: 'task', clientVersion: 3, personalVersion: 3,
    data: { title: 'Homework', completed: false, dueDate: null, dueTime: null, classId: null, notes: '' } };
  expect((await post({ ...mutation, accountId: randomUUID() }, token, 'trpc/sync')).status).toBe(401);
  expect(await (await post(mutation, token, 'trpc/sync')).json()).toMatchObject({ result: { data: { status: 'applied' } } });
  expect(new Service(db).entity(userId, id)?.data.title).toBe('Homework');
  const workspace = await (await post({ action: 'workspace', date: exampleSchedule.anchorDate }, token)).json();
  expect(workspace.tasks[0].id).toBe(id);
  expect(workspace.selected.periods.length).toBeGreaterThan(0);
  expect((await post({ action: 'logout' }, token)).ok).toBe(true);
  expect((await post(mutation, token, 'trpc/sync')).status).toBe(401);
});
it('checks origin, account, expiry, replacement and remote disconnect', async () => {
  expect((await post({ action: 'issue', accountId: userId }, '', 'mobile', 'https://other.example')).status).toBe(403);
  expect((await post({ action: 'issue', accountId: randomUUID() })).status).toBe(401);
  const first = await issue(), second = await issue();
  expect((await redeem(first)).status).toBe(401);
  db.exec('UPDATE mobile_codes SET expires=0');
  expect((await redeem(second)).status).toBe(401);
  const token = await connect();
  await post({ action: 'revoke', accountId: userId });
  expect((await post({ action: 'workspace' }, token)).status).toBe(401);
});
it.each(['DELETE FROM beta_members', 'UPDATE users SET session_epoch=1', "UPDATE users SET suspended_at='today'"])('rejects codes and devices after %s', async sql => {
  const token = await connect(), code = await issue();
  db.exec(sql);
  expect((await redeem(code)).status).toBe(401);
  expect((await post({ action: 'workspace' }, token)).status).toBe(401);
  expect((await post({ action: 'issue', accountId: userId }, '', 'mobile', 'https://other.example')).status).toBe(403);
});
