import { randomBytes } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { personalScheduleSchema } from '@/domain/schedule';
import { SCHOOLOGY_BETA, SCHOOLOGY_RETURN_PARAM, matchSectionClass, schoologyItemKey } from '@/domain/schoology';
import { taskSchema } from '@/domain/task';
import { BetaService } from './betas';
import { decrypt, encrypt } from './calendar';
import { readEntity, writeEntity } from './entities';
import type { Service } from './service';

/**
 * "Connect Schoology" behind the `schoology-grades` beta: three-legged OAuth 1.0a against Schoology's API v1, then a
 * read-only summary of the member's grades. The consumer key is one Schoology API key (SCHOOLOGY_CONSUMER_KEY and
 * SCHOOLOGY_CONSUMER_SECRET); each member approves Quasar on Schoology and we keep only their access token, encrypted
 * like calendar links. Requests are signed with PLAINTEXT, which Schoology accepts over HTTPS.
 */

const API = 'https://api.schoology.com/v1';
/** How long a started connection may sit on Schoology's approval page. */
export const SCHOOLOGY_STATE_MS = 15 * 60_000;
const REQUEST_DEADLINE_MS = 15_000;
/** Graded sections missing from the member's section list that are looked up by id, per grade load. */
const MISSING_SECTION_LOOKUPS = 10;
/** How often the section index may be rebuilt while some imported task's assignment is still unknown. */
export const SCHOOLOGY_INDEX_EVERY_MS = 30 * 60_000;
/** Pages of 200 events or assignments read per section when indexing, and sections indexed. */
const INDEX_PAGES = 10;
const INDEX_SECTIONS = 40;

export const sectionClassSchema = z.object({ sectionId: z.string().regex(/^\d{1,20}$/), classId: z.string().min(1).max(100).nullable().or(z.literal('auto')) });
type RawSection = { id?: unknown; course_title?: unknown; section_title?: unknown };
const text = (value: unknown) => typeof value === 'string' ? value : '';

type FailCode = 'BAD_REQUEST' | 'FORBIDDEN' | 'PRECONDITION_FAILED' | 'SERVICE_UNAVAILABLE' | 'UNAUTHORIZED';
const fail = (code: FailCode, message: string): never => { throw new TRPCError({ code, message }); };

export type SchoologyFetch = (url: string, init: RequestInit) => Promise<Response>;
export type SchoologyConfig = { key: string; secret: string; host: string };
type Token = { token: string; secret: string };

/** Schoology may send the member back without the token; then the one this account started is used. */
export const schoologyFinishSchema = z.object({ oauthToken: z.string().trim().min(1).max(200).optional() });

export function schoologyConfig(env: Record<string, string | undefined> = process.env): SchoologyConfig | null {
  const key = env.SCHOOLOGY_CONSUMER_KEY?.trim(), secret = env.SCHOOLOGY_CONSUMER_SECRET?.trim();
  if (!key || !secret) return null;
  return { key, secret, host: env.SCHOOLOGY_HOST?.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') || 'app.schoology.com' };
}

/** The Authorization header for one request. A fresh nonce each time, as Schoology rejects a reused one. */
export function schoologyAuthorization(config: SchoologyConfig, token: Token | null): string {
  const enc = encodeURIComponent;
  const fields = {
    oauth_consumer_key: config.key, oauth_nonce: randomBytes(12).toString('hex'), oauth_signature_method: 'PLAINTEXT',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_token: token?.token ?? '', oauth_version: '1.0',
  };
  const signature = `${enc(config.secret)}&${enc(token?.secret ?? '')}`;
  return `OAuth realm="Schoology API", ${Object.entries(fields).map(([name, value]) => `${name}="${enc(value)}"`).join(', ')}, oauth_signature="${enc(signature)}"`;
}

export type SchoologyClass = { title: string; grade: string | null; graded: number };

/** One class's grade from users/{uid}/grades: the latest grading period's final grade, and how many assignments have a score. */
export function summarizeGrades(grades: unknown, sections: unknown): SchoologyClass[] {
  const titles = new Map<string, string>();
  for (const section of (sections as { section?: { id?: unknown; course_title?: unknown; section_title?: unknown }[] })?.section ?? []) {
    const course = typeof section.course_title === 'string' ? section.course_title : '';
    const part = typeof section.section_title === 'string' ? section.section_title : '';
    titles.set(String(section.id), course && part && !course.includes(part) ? `${course}: ${part}` : course || part || 'Untitled class');
  }
  return ((grades as { section?: { section_id?: unknown; final_grade?: { grade?: unknown }[]; period?: { assignment?: { grade?: unknown }[] }[] }[] })?.section ?? []).map(section => {
    const finals = (section.final_grade ?? []).map(entry => entry.grade).filter(grade => grade !== null && grade !== undefined && grade !== '');
    const last = finals.at(-1);
    const graded = (section.period ?? []).flatMap(period => period.assignment ?? []).filter(item => item.grade !== null && item.grade !== undefined && item.grade !== '').length;
    const numeric = typeof last === 'number' || (typeof last === 'string' && /^\d+(\.\d+)?$/.test(last));
    return { title: titles.get(String(section.section_id)) ?? 'Untitled class', grade: last === undefined ? null : numeric ? `${Math.round(Number(last) * 10) / 10}%` : String(last), graded };
  }).sort((a, b) => a.title.localeCompare(b.title));
}

export class SchoologyService {
  constructor(
    private readonly service: Service,
    private readonly options: { config?: SchoologyConfig | null; fetcher?: SchoologyFetch; secret?: string; inBeta?: (userId: string) => boolean; origin?: string; now?: () => Date } = {},
  ) {}
  private now(): Date { return this.options.now ? this.options.now() : new Date(); }
  private get db() { return this.service.db; }
  private config(): SchoologyConfig | null { return this.options.config === undefined ? schoologyConfig() : this.options.config; }
  private requireConfig(): SchoologyConfig {
    return this.config() ?? fail('PRECONDITION_FAILED', 'Connecting Schoology is not set up on this server.');
  }
  private secret(): string {
    const secret = this.options.secret ?? process.env.NEXTAUTH_SECRET ?? '';
    if (secret.length < 32) fail('PRECONDITION_FAILED', 'Connecting Schoology is not set up on this server.');
    return secret;
  }
  private inBeta(userId: string): boolean {
    return this.options.inBeta ? this.options.inBeta(userId) : new BetaService(this.service).joined(userId).some(beta => beta.key === SCHOOLOGY_BETA);
  }
  private requireBeta(userId: string): void {
    this.service.user(userId);
    if (!this.inBeta(userId)) fail('FORBIDDEN', 'Schoology grades are in a beta. Join it in Account to use them.');
  }

  /** Sends a signed request, re-signing on each redirect (users/me answers 303 and a reused nonce is refused). */
  private async call(url: string, token: Token | null): Promise<Response> {
    const config = this.requireConfig();
    const fetcher = this.options.fetcher ?? fetch;
    for (let hop = 0; hop < 3; hop++) {
      let response: Response;
      try {
        response = await fetcher(url, { headers: { Authorization: schoologyAuthorization(config, token), Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_DEADLINE_MS) });
      } catch { return fail('SERVICE_UNAVAILABLE', 'Couldn’t reach Schoology. Try again in a minute.'); }
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) { url = new URL(location, url).toString(); continue; }
      return response;
    }
    return fail('SERVICE_UNAVAILABLE', 'Schoology kept redirecting. Try again in a minute.');
  }
  private async tokenFrom(response: Response, what: string): Promise<Token> {
    if (!response.ok) {
      console.error(`[schoology] ${what} returned HTTP ${response.status}`);
      fail(response.status === 401 ? 'BAD_REQUEST' : 'SERVICE_UNAVAILABLE', 'Schoology didn’t accept the connection. Start it again from Classes.');
    }
    const body = new URLSearchParams(await response.text());
    const token = body.get('oauth_token'), secret = body.get('oauth_token_secret');
    return token && secret ? { token, secret } : fail('SERVICE_UNAVAILABLE', 'Schoology didn’t send a token back. Try again.');
  }
  private async json(userId: string, path: string, token: Token): Promise<unknown> {
    const response = await this.call(`${API}/${path}`, token);
    if (response.status === 401 || response.status === 403) {
      this.db.prepare('DELETE FROM schoology_connections WHERE user_id=?').run(userId);
      fail('UNAUTHORIZED', 'Schoology no longer lets Quasar in. Connect it again.');
    }
    if (!response.ok) { console.error(`[schoology] ${path.split('?')[0].replace(/\d+/g, ':id')} returned HTTP ${response.status}`); fail('SERVICE_UNAVAILABLE', 'Schoology didn’t answer. Try again in a minute.'); }
    return response.json().catch(() => fail('SERVICE_UNAVAILABLE', 'Schoology sent something Quasar couldn’t read.'));
  }
  private connection(userId: string) {
    return this.db.prepare('SELECT token_encrypted, schoology_uid, name, connected_at FROM schoology_connections WHERE user_id=?').get(userId) as { token_encrypted: string; schoology_uid: string; name: string; connected_at: string } | undefined;
  }

  status(userId: string) {
    this.service.user(userId);
    if (!this.inBeta(userId)) return { beta: false as const };
    const row = this.connection(userId);
    return { beta: true as const, available: this.config() !== null, connected: row ? { name: row.name, connectedAt: row.connected_at } : null };
  }

  /** Step one: a request token from Schoology, kept on the server with its secret, and the page where the member approves it. */
  async start(userId: string): Promise<{ url: string }> {
    this.requireBeta(userId);
    const config = this.requireConfig();
    const origin = (this.options.origin ?? process.env.NEXTAUTH_URL ?? '').replace(/\/+$/, '');
    if (!/^https?:\/\//.test(origin)) fail('PRECONDITION_FAILED', 'Connecting Schoology is not set up on this server.');
    const request = await this.tokenFrom(await this.call(`${API}/oauth/request_token`, null), 'request_token');
    this.db.prepare(`INSERT INTO schoology_oauth_states(user_id,request_token,secret_encrypted,created_at) VALUES(?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET request_token=excluded.request_token,secret_encrypted=excluded.secret_encrypted,created_at=excluded.created_at`)
      .run(userId, request.token, encrypt(request.secret, this.secret()), new Date().toISOString());
    const url = new URL(`https://${config.host}/oauth/authorize`);
    // Schoology reads `return_url`, written without the scheme ("example.com/path?query"). A full URL there, the
    // documented `oauth_callback`, or both parameters together all end on "no valid return URL found" (tried 2026-10-29).
    const back = new URL(`${origin}/classes?${SCHOOLOGY_RETURN_PARAM}=return`);
    url.search = new URLSearchParams({ oauth_token: request.token, return_url: `${back.host}${back.pathname}${back.search}` }).toString();
    return { url: url.toString() };
  }

  /** Step two, after Schoology sends the member back: swap the approved request token for an access token and read their grades. */
  async finish(userId: string, raw: z.input<typeof schoologyFinishSchema>) {
    this.requireBeta(userId);
    const input = schoologyFinishSchema.parse(raw);
    const row = this.db.prepare('SELECT request_token, secret_encrypted, created_at FROM schoology_oauth_states WHERE user_id=?').get(userId) as { request_token: string; secret_encrypted: string; created_at: string } | undefined;
    this.db.prepare('DELETE FROM schoology_oauth_states WHERE user_id=?').run(userId);
    if (!row || (input.oauthToken !== undefined && row.request_token !== input.oauthToken) || Date.now() - Date.parse(row.created_at) > SCHOOLOGY_STATE_MS) fail('BAD_REQUEST', 'That Schoology connection expired. Start it again from Classes.');
    let requestSecret: string;
    try { requestSecret = decrypt(row!.secret_encrypted, this.secret()); } catch { return fail('BAD_REQUEST', 'That Schoology connection expired. Start it again from Classes.'); }
    const access = await this.tokenFrom(await this.call(`${API}/oauth/access_token`, { token: row!.request_token, secret: requestSecret }), 'access_token');
    const me = await this.json(userId, 'users/me', access) as { uid?: unknown; id?: unknown; name_display?: unknown; name_first?: unknown; name_last?: unknown };
    const uid = String(me.uid ?? me.id ?? '');
    if (!/^\d+$/.test(uid)) fail('SERVICE_UNAVAILABLE', 'Schoology didn’t say who you are. Try again.');
    const name = typeof me.name_display === 'string' && me.name_display ? me.name_display : [me.name_first, me.name_last].filter(part => typeof part === 'string' && part).join(' ') || 'your Schoology account';
    this.db.prepare(`INSERT INTO schoology_connections(user_id,token_encrypted,schoology_uid,name,connected_at) VALUES(?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET token_encrypted=excluded.token_encrypted,schoology_uid=excluded.schoology_uid,name=excluded.name,connected_at=excluded.connected_at`)
      .run(userId, encrypt(JSON.stringify(access), this.secret()), uid, name, new Date().toISOString());
    this.service.audit(userId, 'schoology.connect', null, {});
    return this.grades(userId);
  }

  private token(userId: string, row: { token_encrypted: string }): Token {
    try { return JSON.parse(decrypt(row.token_encrypted, this.secret())) as Token; } catch { return fail('UNAUTHORIZED', 'Connect Schoology again: the saved connection can’t be read.'); }
  }

  /** The member's grades and every section they're in, including graded sections their section list leaves out. */
  private async gradesAndSections(userId: string, row: { schoology_uid: string }, token: Token): Promise<{ grades: unknown; sections: RawSection[] }> {
    const [grades, listed] = await Promise.all([this.json(userId, `users/${row.schoology_uid}/grades`, token), this.json(userId, `users/${row.schoology_uid}/sections`, token)]);
    // A graded section can be missing from the member's section list (a linked sibling section of a listed course),
    // so look those up one by one. A failed lookup just leaves the class untitled.
    const known = new Set(((listed as { section?: { id?: unknown }[] })?.section ?? []).map(section => String(section.id)));
    const missing = [...new Set(((grades as { section?: { section_id?: unknown }[] })?.section ?? []).map(section => String(section.section_id)))]
      .filter(id => /^\d+$/.test(id) && !known.has(id)).slice(0, MISSING_SECTION_LOOKUPS);
    const extra = await Promise.all(missing.map(id => this.call(`${API}/sections/${id}`, token)
      .then(response => response.ok ? response.json() as Promise<unknown> : null).catch(() => null)));
    return { grades, sections: [...((listed as { section?: RawSection[] })?.section ?? []), ...(extra.filter(Boolean) as RawSection[])] };
  }

  /** The member's classes with their current grade, read live from Schoology (nothing about grades is stored). */
  async grades(userId: string): Promise<{ name: string; classes: SchoologyClass[] }> {
    this.requireBeta(userId);
    const row = this.connection(userId) ?? fail('BAD_REQUEST', 'Connect Schoology first.');
    const { grades, sections } = await this.gradesAndSections(userId, row, this.token(userId, row));
    return { name: row.name, classes: summarizeGrades(grades, { section: sections }) };
  }

  /**
   * Which section every assignment and event the member can see belongs to, read section by section (Schoology has no
   * lookup by assignment id). A section that refuses (403) or fails is skipped; it never disconnects the member.
   */
  private async index(userId: string, row: { schoology_uid: string; token_encrypted: string }): Promise<void> {
    const token = this.token(userId, row);
    const { sections } = await this.gradesAndSections(userId, row, token);
    const unique = [...new Map(sections.filter(section => /^\d{1,20}$/.test(String(section.id))).map(section => [String(section.id), section])).values()].slice(0, INDEX_SECTIONS);
    const items = new Map<string, string>();
    for (const section of unique) {
      const id = String(section.id);
      for (const [path, field] of [['events', 'event'], ['assignments', 'assignment']] as const) {
        let url: string | null = `${API}/sections/${id}/${path}?limit=200`;
        for (let page = 0; url && page < INDEX_PAGES; page++) {
          const response: Response | null = await this.call(url, token).catch(() => null);
          if (!response?.ok) break;
          const body = await response.json().catch(() => null) as { links?: { next?: unknown } } & Record<string, unknown> | null;
          for (const entry of (body?.[field] as { id?: unknown; assignment_id?: unknown }[] | undefined) ?? []) {
            if (/^\d{1,20}$/.test(String(entry.id))) items.set(`${field}:${entry.id}`, id);
            if (field === 'event' && /^\d{1,20}$/.test(String(entry.assignment_id ?? ''))) items.set(`assignment:${entry.assignment_id}`, id);
          }
          const next = body?.links?.next;
          url = typeof next === 'string' && next.startsWith(`${API}/`) ? next : null;
        }
      }
    }
    this.db.transaction(() => {
      const item = this.db.prepare('INSERT INTO schoology_items(user_id,item_key,section_id) VALUES(?,?,?) ON CONFLICT(user_id,item_key) DO UPDATE SET section_id=excluded.section_id');
      for (const [key, sectionId] of items) item.run(userId, key, sectionId);
      const titles = this.db.prepare(`INSERT INTO schoology_sections(user_id,section_id,course_title,section_title) VALUES(?,?,?,?)
        ON CONFLICT(user_id,section_id) DO UPDATE SET course_title=excluded.course_title,section_title=excluded.section_title`);
      for (const section of unique) titles.run(userId, String(section.id), text(section.course_title).slice(0, 300), text(section.section_title).slice(0, 300));
      this.db.prepare('UPDATE schoology_connections SET indexed_at=? WHERE user_id=?').run(this.now().toISOString(), userId);
    }).immediate();
  }

  private personalClasses(userId: string): { id: string; name: string }[] {
    const entity = readEntity(this.db, userId, 'personal');
    const parsed = entity && !entity.deleted ? personalScheduleSchema.safeParse(entity.data) : null;
    return parsed?.success ? parsed.data.classes.map(entry => ({ id: entry.id, name: entry.name })) : [];
  }

  /** Each indexed section with the class its tasks go to: the member's choice when they made one, else a name match. */
  private sectionClasses(userId: string) {
    const classes = this.personalClasses(userId);
    const rows = this.db.prepare('SELECT section_id, course_title, section_title, class_id, chosen FROM schoology_sections WHERE user_id=? ORDER BY course_title, section_title')
      .all(userId) as { section_id: string; course_title: string; section_title: string; class_id: string | null; chosen: number }[];
    return { classes, sections: rows.map(row => {
      const auto = matchSectionClass({ courseTitle: row.course_title, sectionTitle: row.section_title }, classes);
      const chosen = row.chosen === 1;
      const classId = chosen ? (row.class_id && classes.some(entry => entry.id === row.class_id) ? row.class_id : null) : auto;
      return { sectionId: row.section_id, title: [row.course_title, row.section_title].filter(Boolean).filter((part, index, all) => index === 0 || !all[0].includes(part)).join(': ') || 'Untitled class', classId, auto, chosen };
    }) };
  }

  /** Imported tasks that came from Schoology and have no class yet. */
  private untagged(userId: string): { id: string; key: string }[] {
    const rows = this.db.prepare(`SELECT id, data FROM entities WHERE owner_id=? AND kind='task' AND deleted=0
      AND json_extract(data,'$.imported') IS NOT NULL AND json_extract(data,'$.classId') IS NULL`).all(userId) as { id: string; data: string }[];
    return rows.flatMap(row => {
      const key = schoologyItemKey(JSON.parse(row.data) as { notes?: string; imported?: { url?: string | null } });
      return key ? [{ id: row.id, key }] : [];
    });
  }

  /**
   * Puts the class on imported Schoology tasks that have none, from the section each one is in. Rebuilds the section
   * index at most every SCHOOLOGY_INDEX_EVERY_MS, and only while some task's assignment is unknown. Tasks change at
   * version+1 on the server, like a calendar refresh, and clients pick them up on their next sync. Quietly does
   * nothing outside the beta or without a connection, so the worker can call it for anyone.
   */
  async tagClasses(userId: string): Promise<{ tagged: number }> {
    const row = this.db.prepare('SELECT token_encrypted, schoology_uid, indexed_at FROM schoology_connections WHERE user_id=?').get(userId) as { token_encrypted: string; schoology_uid: string; indexed_at: string | null } | undefined;
    if (!row || !this.config() || !this.inBeta(userId)) return { tagged: 0 };
    const pending = this.untagged(userId);
    if (pending.length === 0) return { tagged: 0 };
    const known = this.db.prepare('SELECT 1 FROM schoology_items WHERE user_id=? AND item_key=?');
    const stale = !row.indexed_at || this.now().getTime() - Date.parse(row.indexed_at) >= SCHOOLOGY_INDEX_EVERY_MS;
    if (stale && pending.some(task => !known.get(userId, task.key))) await this.index(userId, row);
    return { tagged: this.applyTags(userId) };
  }

  private applyTags(userId: string): number {
    return this.db.transaction(() => {
      const { sections } = this.sectionClasses(userId);
      const classFor = new Map(sections.map(section => [section.sectionId, section.classId]));
      const sectionOf = this.db.prepare('SELECT section_id FROM schoology_items WHERE user_id=? AND item_key=?');
      const remember = this.db.prepare('INSERT INTO schoology_task_tags(user_id,entity_id,section_id,class_id) VALUES(?,?,?,?) ON CONFLICT(user_id,entity_id) DO UPDATE SET section_id=excluded.section_id,class_id=excluded.class_id');
      let tagged = 0;
      for (const task of this.untagged(userId)) {
        const sectionId = (sectionOf.get(userId, task.key) as { section_id: string } | undefined)?.section_id;
        const classId = sectionId ? classFor.get(sectionId) : null;
        if (!sectionId || !classId) continue;
        const entity = readEntity(this.db, userId, task.id);
        const parsed = entity && !entity.deleted ? taskSchema.safeParse({ ...entity.data, classId }) : null;
        if (!entity || !parsed?.success || entity.data.classId) continue;
        writeEntity(this.db, userId, { ...entity, version: entity.version + 1, data: parsed.data });
        remember.run(userId, task.id, sectionId, classId);
        tagged++;
      }
      return tagged;
    }).immediate();
  }

  /** The sections Quasar knows about and where their tasks go, for the "Tasks from Schoology go to" list. */
  sections(userId: string) {
    this.requireBeta(userId);
    return this.sectionClasses(userId);
  }

  /**
   * The member's correction: send a section's tasks to `classId`, to no class (null), or back to the name match
   * ('auto'). Tasks this tagged that still carry the old class move with it; tasks the member changed stay put.
   */
  setSectionClass(userId: string, raw: z.input<typeof sectionClassSchema>) {
    this.requireBeta(userId);
    const input = sectionClassSchema.parse(raw);
    this.db.transaction(() => {
      const { classes, sections } = this.sectionClasses(userId);
      if (!sections.some(section => section.sectionId === input.sectionId)) fail('BAD_REQUEST', 'Quasar doesn’t know that Schoology class. Refresh and try again.');
      if (typeof input.classId === 'string' && input.classId !== 'auto' && !classes.some(entry => entry.id === input.classId)) fail('BAD_REQUEST', 'That class was removed. Pick another one.');
      if (input.classId === 'auto') this.db.prepare('UPDATE schoology_sections SET class_id=NULL, chosen=0 WHERE user_id=? AND section_id=?').run(userId, input.sectionId);
      else this.db.prepare('UPDATE schoology_sections SET class_id=?, chosen=1 WHERE user_id=? AND section_id=?').run(input.classId, userId, input.sectionId);
      const next = this.sectionClasses(userId).sections.find(section => section.sectionId === input.sectionId)!.classId;
      const tags = this.db.prepare('SELECT entity_id, class_id FROM schoology_task_tags WHERE user_id=? AND section_id=?').all(userId, input.sectionId) as { entity_id: string; class_id: string }[];
      for (const tag of tags) {
        if (tag.class_id === next) continue;
        const entity = readEntity(this.db, userId, tag.entity_id);
        if (!entity || entity.deleted || entity.data.classId !== tag.class_id) { this.db.prepare('DELETE FROM schoology_task_tags WHERE user_id=? AND entity_id=?').run(userId, tag.entity_id); continue; }
        const parsed = taskSchema.safeParse({ ...entity.data, classId: next });
        if (!parsed.success) continue;
        writeEntity(this.db, userId, { ...entity, version: entity.version + 1, data: parsed.data });
        if (next) this.db.prepare('UPDATE schoology_task_tags SET class_id=? WHERE user_id=? AND entity_id=?').run(next, userId, tag.entity_id);
        else this.db.prepare('DELETE FROM schoology_task_tags WHERE user_id=? AND entity_id=?').run(userId, tag.entity_id);
      }
    }).immediate();
    this.applyTags(userId);
    return this.sectionClasses(userId);
  }

  /** The worker's pass over every connected member (each one quietly skipped outside the beta). */
  async tagAll(): Promise<{ failed: number }> {
    let failed = 0;
    for (const { user_id: userId } of this.db.prepare('SELECT user_id FROM schoology_connections').all() as { user_id: string }[]) {
      try { await this.tagClasses(userId); } catch { failed++; }
    }
    return { failed };
  }

  disconnect(userId: string) {
    this.service.user(userId);
    this.db.prepare('DELETE FROM schoology_connections WHERE user_id=?').run(userId);
    this.db.prepare('DELETE FROM schoology_oauth_states WHERE user_id=?').run(userId);
    // The assignment index goes too; section choices and task tags stay so reconnecting keeps them.
    this.db.prepare('DELETE FROM schoology_items WHERE user_id=?').run(userId);
    this.service.audit(userId, 'schoology.disconnect', null, {});
    return this.status(userId);
  }
}
