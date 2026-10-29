import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { randomUUID } from 'node:crypto';
import { openDatabase, type Db } from './db';
import { Service } from './service';
import { SchoologyService, schoologyAuthorization, schoologyConfig, summarizeGrades, type SchoologyConfig, type SchoologyFetch } from './schoology';

const databases: Db[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); vi.useRealTimers(); });
const SECRET = 'test-only-secret-that-is-at-least-32-characters';
const config: SchoologyConfig = { key: 'app-key', secret: 'app&secret', host: 'school.schoology.com' };
const form = (body: string) => new Response(body, { status: 200 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const grades = { section: [
  { section_id: '11', final_grade: [{ period_id: 'p1', grade: 88 }, { period_id: 'p2', grade: '93.456' }], period: [{ assignment: [{ grade: 9 }, { grade: null }, { grade: 'A' }] }] },
  { section_id: '22', final_grade: [], period: [] },
] };
const sections = { section: [{ id: '11', course_title: 'Biology', section_title: 'Section 2' }, { id: '22', course_title: 'Art', section_title: '' }] };

function schoologyServer(overrides: Partial<Record<string, () => Response>> = {}): Mock<SchoologyFetch> {
  return vi.fn<SchoologyFetch>(async (url) => {
    const path = new URL(url).pathname.replace('/v1/', '');
    const route = overrides[path];
    if (route) return route();
    if (path === 'oauth/request_token') return form('oauth_token=req-token&oauth_token_secret=req-secret&xoauth_token_ttl=3600');
    if (path === 'oauth/access_token') return form('oauth_token=acc-token&oauth_token_secret=acc-secret');
    if (path === 'users/me') return new Response(null, { status: 303, headers: { location: 'https://api.schoology.com/v1/users/4242' } });
    if (path === 'users/4242') return json({ uid: 4242, name_display: 'Sam Student' });
    if (path === 'users/4242/grades') return json(grades);
    if (path === 'users/4242/sections') return json(sections);
    return json({}, 404);
  });
}

function fixture(options: { inBeta?: boolean; fetcher?: Mock<SchoologyFetch>; config?: SchoologyConfig | null } = {}) {
  const db = openDatabase(':memory:'); databases.push(db);
  const service = new Service(db, 'owner@example.com');
  const id = randomUUID();
  db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(id, id, `${id}@example.com`, 'Student', 'Student Name', new Date().toISOString());
  const fetcher = options.fetcher ?? schoologyServer();
  const schoology = new SchoologyService(service, { config: options.config === undefined ? config : options.config, fetcher, secret: SECRET, inBeta: () => options.inBeta ?? true, origin: 'https://quasar.example' });
  return { db, student: id, schoology, fetcher };
}
const header = (fetcher: Mock<SchoologyFetch>, path: string) => {
  const call = fetcher.mock.calls.find(([url]) => url.endsWith(path))!;
  return String((call[1].headers as Record<string, string>).Authorization);
};

describe('Connect Schoology', () => {
  it('reads its settings and signs requests with PLAINTEXT', () => {
    expect(schoologyConfig({})).toBeNull();
    expect(schoologyConfig({ SCHOOLOGY_CONSUMER_KEY: 'k', SCHOOLOGY_CONSUMER_SECRET: 's' })).toEqual({ key: 'k', secret: 's', host: 'app.schoology.com' });
    expect(schoologyConfig({ SCHOOLOGY_CONSUMER_KEY: 'k', SCHOOLOGY_CONSUMER_SECRET: 's', SCHOOLOGY_HOST: 'https://fa.schoology.com/' })?.host).toBe('fa.schoology.com');
    const value = schoologyAuthorization(config, { token: 't', secret: 'x y' });
    expect(value).toMatch(/^OAuth realm="Schoology API", oauth_consumer_key="app-key", /);
    expect(value).toContain('oauth_token="t"');
    // The signature is consumer secret & token secret, each escaped, then escaped again as a header value.
    expect(value).toContain(`oauth_signature="${encodeURIComponent('app%26secret&x%20y')}"`);
    expect(schoologyAuthorization(config, null)).toContain('oauth_token=""');
  });

  it('connects through the approval page and returns a grade summary', async () => {
    const { db, student, schoology, fetcher } = fixture();
    const { url } = await schoology.start(student);
    const approval = new URL(url);
    expect(approval.origin).toBe('https://school.schoology.com');
    expect(approval.pathname).toBe('/oauth/authorize');
    expect(approval.searchParams.get('oauth_token')).toBe('req-token');
    expect(approval.searchParams.has('oauth_callback')).toBe(false);
    expect(approval.searchParams.get('return_url')).toBe('quasar.example/classes?schoology=return');
    expect(JSON.stringify(db.prepare('SELECT * FROM schoology_oauth_states').all())).not.toContain('req-secret');

    const result = await schoology.finish(student, { oauthToken: 'req-token' });
    expect(header(fetcher, 'oauth/access_token')).toContain('oauth_token="req-token"');
    expect(header(fetcher, 'oauth/access_token')).toContain(encodeURIComponent('app%26secret&req-secret'));
    expect(header(fetcher, 'users/4242/grades')).toContain('oauth_token="acc-token"');
    expect(result).toEqual({ name: 'Sam Student', classes: [
      { title: 'Art', grade: null, graded: 0 },
      { title: 'Biology: Section 2', grade: '93.5%', graded: 2 },
    ] });
    expect(schoology.status(student)).toMatchObject({ beta: true, available: true, connected: { name: 'Sam Student' } });
    const stored = JSON.stringify(db.prepare('SELECT * FROM schoology_connections').all());
    expect(stored).not.toContain('acc-secret');
    expect(stored).not.toContain('acc-token');
    expect(db.prepare('SELECT count(*) n FROM schoology_oauth_states').get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) n FROM audit_log WHERE action='schoology.connect'").get()).toEqual({ n: 1 });
  });

  it('refuses a token it did not start, or one that sat too long', async () => {
    const { student, schoology } = fixture();
    await schoology.start(student);
    await expect(schoology.finish(student, { oauthToken: 'someone-else' })).rejects.toThrow('expired');
    // Nothing started at all.
    await expect(schoology.finish(student, {})).rejects.toThrow('expired');
    // The failed try used up the handshake, so the right token no longer works either.
    await expect(schoology.finish(student, { oauthToken: 'req-token' })).rejects.toThrow('expired');
    vi.useFakeTimers({ toFake: ['Date'] });
    await schoology.start(student);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await expect(schoology.finish(student, { oauthToken: 'req-token' })).rejects.toThrow('expired');
  });

  it('finishes from the started handshake when Schoology sends no token back', async () => {
    const { student, schoology, fetcher } = fixture();
    await schoology.start(student);
    await expect(schoology.finish(student, {})).resolves.toMatchObject({ name: 'Sam Student' });
    expect(header(fetcher, 'oauth/access_token')).toContain('oauth_token="req-token"');
  });

  it('names graded sections missing from the section list, without disconnecting on a refused lookup', async () => {
    const withSiblings = { section: [...grades.section,
      { section_id: '33', final_grade: [{ grade: 100 }], period: [] },
      { section_id: '44', final_grade: [{ grade: 90 }], period: [] }] };
    const fetcher = schoologyServer({
      'users/4242/grades': () => json(withSiblings),
      'sections/33': () => json({ id: '33', course_title: 'Foundations of Wellness', section_title: 'Foundations of Wellness' }),
      'sections/44': () => json({}, 403),
    });
    const { student, schoology } = fixture({ fetcher });
    await schoology.start(student);
    const result = await schoology.finish(student, { oauthToken: 'req-token' });
    expect(result.classes.map(entry => entry.title)).toEqual(['Art', 'Biology: Section 2', 'Foundations of Wellness', 'Untitled class']);
    expect(schoology.status(student)).toMatchObject({ connected: { name: 'Sam Student' } });
  });

  it('drops the connection when Schoology revokes it', async () => {
    let revoked = false;
    const fetcher = schoologyServer({ 'users/4242/grades': () => revoked ? json({}, 401) : json(grades) });
    const { student, schoology } = fixture({ fetcher });
    await schoology.start(student);
    await schoology.finish(student, { oauthToken: 'req-token' });
    revoked = true;
    await expect(schoology.grades(student)).rejects.toThrow('Connect it again');
    expect(schoology.status(student)).toMatchObject({ connected: null });
  });

  it('stays closed outside the beta and without a key', async () => {
    const outside = fixture({ inBeta: false });
    expect(outside.schoology.status(outside.student)).toEqual({ beta: false });
    await expect(outside.schoology.start(outside.student)).rejects.toThrow('beta');
    const unset = fixture({ config: null });
    expect(unset.schoology.status(unset.student)).toMatchObject({ available: false });
    await expect(unset.schoology.start(unset.student)).rejects.toThrow('not set up');
  });

  it('summarizes letter grades and odd responses without crashing', () => {
    expect(summarizeGrades({ section: [{ section_id: 1, final_grade: [{ grade: 'B+' }] }] }, {})).toEqual([{ title: 'Untitled class', grade: 'B+', graded: 0 }]);
    expect(summarizeGrades(null, null)).toEqual([]);
  });
});
