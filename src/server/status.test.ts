import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleSchedule } from '@/domain/example';
import { STATUS_BETA } from '@/domain/status';
import { openDatabase, type Db } from './db';
import { Service } from './service';
import { CommunityService } from './community';
import { appRouter } from './router';
import { EMPTY_BETA_REGISTRY, createBeta, removeBeta, writeBetaRegistry } from './beta-registry';
import { MANUAL_STATUS_MAX_MS, NOT_IN_STATUS_BETA, StatusService } from './status';

const databases: Db[] = [];
let directory = '';
let previousPath: string | undefined;
// Each test gets its own beta list, read the way the server reads it (BETAS_PATH).
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'quasar-status-')); previousPath = process.env.BETAS_PATH; process.env.BETAS_PATH = join(directory, 'betas.json'); });
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  rmSync(directory, { recursive: true, force: true });
  if (previousPath === undefined) delete process.env.BETAS_PATH; else process.env.BETAS_PATH = previousPath;
});

const NOW = new Date('2026-09-08T12:30:00Z');

function fixture() {
  const db = openDatabase(':memory:'); databases.push(db);
  const service = new Service(db, 'owner@example.com');
  const user = (name: string) => {
    const id = randomUUID();
    db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(id, id, `${id}@example.com`, name, `${name} Fullname`, new Date().toISOString());
    return id;
  };
  const me = user('Me'), friend = user('Friend'), schoolmate = user('Schoolmate'), pending = user('Pending'), mover = user('Mover'), outsider = user('Outsider');
  const school = service.createSchool(me, { name: 'Status High', location: 'Boston, MA', schedule: exampleSchedule });
  const other = service.createSchool(outsider, { name: 'Other High', location: 'Boston, MA', schedule: exampleSchedule });
  for (const id of [me, friend, schoolmate, pending, mover]) service.join(id, { schoolId: school.id, choice: 'community', grade: '10' });
  service.join(outsider, { schoolId: other.id, choice: 'community' });
  const community = new CommunityService(service);
  for (const id of [friend, mover]) { community.request(me, id); community.respond(id, me, true); }
  community.request(me, pending);
  // Mover stays a friend after moving to another school.
  db.prepare('UPDATE users SET school_id=? WHERE id=?').run(other.id, mover);
  writeBetaRegistry(createBeta(EMPTY_BETA_REGISTRY, { key: STATUS_BETA, name: 'Status indicators', code: 'STATUS-2026' }));
  const enroll = (...ids: string[]) => { for (const id of ids) db.prepare('INSERT OR IGNORE INTO beta_members(beta_key,user_id,joined_at) VALUES(?,?,?)').run(STATUS_BETA, id, NOW.toISOString()); };
  const status = new StatusService(service);
  const caller = (id: string) => appRouter.createCaller({ service, userId: id });
  const busyIn = (id: string, location = 'Library') => status.setManual(id, { availability: 'busy', location, until: null }, NOW);
  const shared = (viewer: string) => Object.fromEntries(status.forFriends(viewer, NOW).map(entry => [entry.id, entry]));
  return { db, service, community, status, caller, enroll, busyIn, shared, me, friend, schoolmate, pending, mover, outsider };
}

describe('who sees a status', () => {
  it('shares it with accepted friends only, never schoolmates, pending requests or strangers', () => {
    const f = fixture();
    f.enroll(f.me, f.friend, f.schoolmate, f.pending, f.outsider);
    for (const id of [f.friend, f.schoolmate, f.pending, f.outsider]) f.busyIn(id);
    expect(Object.keys(f.shared(f.me))).toEqual([f.friend]);
    // The other way round: the schoolmate, the pending requester and the stranger see nothing of me.
    f.busyIn(f.me);
    for (const viewer of [f.schoolmate, f.pending, f.outsider]) expect(f.status.forFriends(viewer, NOW)).toEqual([]);
    expect(Object.keys(f.shared(f.friend))).toEqual([f.me]);
  });

  it('needs both the viewer and the friend in the beta while it is gated', () => {
    const f = fixture();
    f.enroll(f.friend);
    f.busyIn(f.friend);
    expect(f.status.forFriends(f.me, NOW)).toEqual([]);
    expect(f.service.workspace(f.me).community.statuses).toEqual([]);
    expect(f.service.workspace(f.me).status).toBeNull();
    f.enroll(f.me);
    expect(f.shared(f.me)[f.friend]).toMatchObject({ manual: { availability: 'busy', location: 'Library', until: null } });
    // Leaving the beta stops sharing at once.
    f.db.prepare('DELETE FROM beta_members WHERE user_id=?').run(f.friend);
    expect(f.status.forFriends(f.me, NOW)).toEqual([]);
  });

  it('shares nothing once the beta is gone from the list', () => {
    const f = fixture();
    f.enroll(f.me, f.friend);
    f.busyIn(f.friend);
    writeBetaRegistry(removeBeta(createBeta(EMPTY_BETA_REGISTRY, { key: STATUS_BETA, name: 'Status indicators', code: 'STATUS-2026' }), STATUS_BETA));
    expect(f.status.forFriends(f.me, NOW)).toEqual([]);
  });

  it('ends with the friendship or a block', () => {
    const f = fixture();
    f.enroll(f.me, f.friend);
    f.busyIn(f.friend);
    expect(Object.keys(f.shared(f.me))).toEqual([f.friend]);
    f.db.prepare('INSERT INTO blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)').run(f.friend, f.me, NOW.toISOString());
    expect(f.status.forFriends(f.me, NOW)).toEqual([]);
    f.db.prepare('DELETE FROM blocks').run();
    f.community.remove(f.me, f.friend);
    expect(f.status.forFriends(f.me, NOW)).toEqual([]);
  });

  it('shares the automatic rules with a friend at the same school, and only the manual status across schools', () => {
    const f = fixture();
    f.enroll(f.me, f.friend, f.mover);
    const rules = { B: { availability: 'busy' as const, location: 'Library' } };
    f.status.saveSettings(f.friend, { auto: true, rules }, NOW);
    f.status.saveSettings(f.mover, { auto: true, rules }, NOW);
    // A friend who never touched their settings still shares the automatic status, with the defaults.
    expect(f.shared(f.me)[f.friend]).toEqual({ id: f.friend, auto: true, rules, manual: null });
    // The friend at another school shares nothing until they set a status by hand, and then only that.
    expect(f.shared(f.me)[f.mover]).toBeUndefined();
    f.busyIn(f.mover, 'Off campus');
    expect(f.shared(f.me)[f.mover]).toEqual({ id: f.mover, auto: false, rules: {}, manual: { availability: 'busy', location: 'Off campus', until: null } });
    // Automatic off: no rules go out.
    f.status.saveSettings(f.friend, { auto: false, rules }, NOW);
    expect(f.shared(f.me)[f.friend]).toBeUndefined();
  });

  it('hides an invisible friend completely and strips the text of an invisible rule', () => {
    const f = fixture();
    f.enroll(f.me, f.friend);
    f.status.saveSettings(f.friend, { auto: true, rules: { lunch: { availability: 'invisible', location: 'Behind the gym' } } }, NOW);
    expect(f.shared(f.me)[f.friend]!.rules).toEqual({ lunch: { availability: 'invisible', location: '' } });
    expect(JSON.stringify(f.service.workspace(f.me))).not.toContain('Behind the gym');
    f.status.setManual(f.friend, { availability: 'invisible', location: 'Secret spot', until: null }, NOW);
    expect(f.status.forFriends(f.me, NOW)).toEqual([]);
    expect(f.status.own(f.friend, NOW)!.manual).toEqual({ availability: 'invisible', location: '', until: null });
  });

  it('drops a manual status once it ends', () => {
    const f = fixture();
    f.enroll(f.me, f.friend);
    f.status.saveSettings(f.friend, { auto: false, rules: {} }, NOW);
    f.status.setManual(f.friend, { availability: 'away', location: 'Gym', until: new Date(NOW.getTime() + 3_600_000).toISOString() }, NOW);
    expect(f.shared(f.me)[f.friend]!.manual).toMatchObject({ availability: 'away' });
    const later = new Date(NOW.getTime() + 3_600_001);
    expect(f.status.forFriends(f.me, later)).toEqual([]);
    expect(f.status.own(f.friend, later)!.manual).toBeNull();
  });
});

describe('setting a status', () => {
  it('censors slurs in custom text and refuses text over 40 characters', async () => {
    const f = fixture();
    f.enroll(f.me, f.friend);
    expect(f.status.setManual(f.friend, { availability: 'available', location: '  the  faggot  corner ', until: null }, NOW).manual!.location).toBe('the ****** corner');
    expect(f.status.saveSettings(f.friend, { auto: true, rules: { B: { availability: 'busy', location: 'retard lounge' } } }, NOW).rules.B!.location).toBe('****** lounge');
    expect(JSON.stringify(f.shared(f.me))).not.toMatch(/faggot|retard/);
    await expect(f.caller(f.friend).status.set({ accountId: f.friend, availability: 'busy', location: 'x'.repeat(41), until: null })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses an end in the past or more than a week out', () => {
    const f = fixture();
    f.enroll(f.me);
    expect(() => f.status.setManual(f.me, { availability: 'busy', location: '', until: new Date(NOW.getTime() - 1).toISOString() }, NOW)).toThrow('already passed');
    expect(() => f.status.setManual(f.me, { availability: 'busy', location: '', until: new Date(NOW.getTime() + MANUAL_STATUS_MAX_MS + 1).toISOString() }, NOW)).toThrow('up to a week');
  });

  it('needs the beta, and the signed-in account, to change anything', async () => {
    const f = fixture();
    await expect(f.caller(f.me).status.set({ accountId: f.me, availability: 'busy', location: '', until: null })).rejects.toMatchObject({ code: 'FORBIDDEN', message: NOT_IN_STATUS_BETA });
    f.enroll(f.me);
    await expect(f.caller(f.friend).status.set({ accountId: f.me, availability: 'busy', location: '', until: null })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(await f.caller(f.me).status.set({ accountId: f.me, availability: 'busy', location: 'Gym', until: null })).toMatchObject({ manual: { location: 'Gym' } });
    expect(await f.caller(f.me).status.clear({ accountId: f.me })).toMatchObject({ manual: null, auto: true });
    expect(await f.caller(f.me).status.settings({ accountId: f.me, auto: false, rules: {} })).toMatchObject({ auto: false });
    expect(f.service.workspace(f.me).status).toMatchObject({ auto: false, manual: null });
  });
});
