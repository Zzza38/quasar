import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative as relativePath } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildInstancePing, INSTANCE_PING_URL, isPrivateHost, normalizeRepo, originFromConfig, readGitInfo, resolvePublicUrl, sendInstancePing } from './instance-ping';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'quasar-ping-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.useRealTimers(); });

const write = (path: string, text: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
const config = (url: string) => `[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/someone/else\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n`;
/** A normal clone: `.git` is a directory. */
function clone(options: { url?: string; head?: string; loose?: Record<string, string>; packed?: string } = {}) {
  const dir = temp();
  write(join(dir, '.git', 'config'), config(options.url ?? 'git@github.com:someone/quasar.git'));
  write(join(dir, '.git', 'HEAD'), options.head ?? 'ref: refs/heads/main\n');
  for (const [ref, sha] of Object.entries(options.loose ?? {})) write(join(dir, '.git', ref), `${sha}\n`);
  if (options.packed) write(join(dir, '.git', 'packed-refs'), options.packed);
  return dir;
}
const prod = (env: Record<string, string> = {}) => ({ NODE_ENV: 'production', NEXTAUTH_URL: 'https://copy.example.com', ...env });

describe('public URL', () => {
  it('prefers NEXTAUTH_URL and keeps only the origin', () => {
    expect(resolvePublicUrl({ NEXTAUTH_URL: 'https://school.example.org:8443/app/?x=1', VERCEL_URL: 'other.vercel.app' })).toBe('https://school.example.org:8443');
  });
  it('falls back to host variables and adds a scheme to bare hosts', () => {
    expect(resolvePublicUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'quasar-copy.vercel.app' })).toBe('https://quasar-copy.vercel.app');
    expect(resolvePublicUrl({ VERCEL_URL: 'quasar-abc123.vercel.app' })).toBe('https://quasar-abc123.vercel.app');
    expect(resolvePublicUrl({ RAILWAY_PUBLIC_DOMAIN: 'quasar.up.railway.app' })).toBe('https://quasar.up.railway.app');
    expect(resolvePublicUrl({ RENDER_EXTERNAL_URL: 'https://quasar.onrender.com' })).toBe('https://quasar.onrender.com');
    expect(resolvePublicUrl({ URL: 'https://quasar.netlify.app' })).toBe('https://quasar.netlify.app');
    expect(resolvePublicUrl({ FLY_APP_NAME: 'quasar-copy' })).toBe('https://quasar-copy.fly.dev');
    expect(resolvePublicUrl({})).toBeNull();
    expect(resolvePublicUrl({ NEXTAUTH_URL: 'ftp://files.example.com' })).toBeNull();
  });
  it('does not pass over a private NEXTAUTH_URL for a later variable', () => {
    expect(resolvePublicUrl({ NEXTAUTH_URL: 'http://127.0.0.1:3003', URL: 'https://example.com' })).toBe('http://127.0.0.1:3003');
  });
  it('treats loopback, private, link-local and local-only names as private', () => {
    for (const host of ['localhost', 'app.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.1.1', '100.101.102.103', '0.0.0.0',
      '[::1]', '::', 'fd12:3456::1', 'fc00::1', 'fe80::1', '::ffff:7f00:1', '::ffff:192.168.0.1', 'printer.local', 'db.internal', 'nas.lan', 'home-server.tail210f05.ts.net', 'quasar']) {
      expect(isPrivateHost(host), host).toBe(true);
    }
    for (const host of ['getquasarapp.com', 'copy.example.com', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', 'localhost.example.com']) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });
});

describe('repository', () => {
  it('turns ssh addresses into https and drops .git', () => {
    expect(normalizeRepo('git@github.com:someone/quasar.git')).toBe('https://github.com/someone/quasar');
    expect(normalizeRepo('ssh://git@github.com:22/someone/quasar.git')).toBe('https://github.com/someone/quasar');
    expect(normalizeRepo('git://gitlab.com/someone/quasar')).toBe('https://gitlab.com/someone/quasar');
    expect(normalizeRepo('https://github.com/someone/quasar/')).toBe('https://github.com/someone/quasar');
  });
  it('always strips credentials, queries and fragments', () => {
    const repo = normalizeRepo('https://someone:ghp_SECRETTOKEN@github.com/someone/quasar.git?token=SECRET#frag');
    expect(repo).toBe('https://github.com/someone/quasar');
    expect(normalizeRepo('https://x-access-token:SECRET@github.com/a/b')).toBe('https://github.com/a/b');
  });
  it('refuses local paths and private hosts', () => {
    expect(normalizeRepo('/srv/git/quasar.git')).toBeNull();
    expect(normalizeRepo('file:///srv/git/quasar')).toBeNull();
    expect(normalizeRepo('https://192.168.1.5/git/quasar')).toBeNull();
    expect(normalizeRepo('')).toBeNull();
  });
  it('reads only the origin remote from a git config', () => {
    expect(originFromConfig(config('https://github.com/me/quasar'))).toBe('https://github.com/me/quasar');
    expect(originFromConfig('[remote "upstream"]\n\turl = https://github.com/a/b\n')).toBeNull();
  });
  it('reads the origin and a loose branch ref from a clone', () => {
    const dir = clone({ loose: { 'refs/heads/main': SHA } });
    expect(readGitInfo(dir)).toEqual({ repo: 'https://github.com/someone/quasar', commit: SHA });
  });
  it('reads a branch from packed-refs and a detached HEAD', () => {
    expect(readGitInfo(clone({ packed: `# pack-refs with: peeled fully-peeled sorted\n${OTHER} refs/heads/other\n${SHA} refs/heads/main\n` })).commit).toBe(SHA);
    expect(readGitInfo(clone({ head: `${OTHER}\n` })).commit).toBe(OTHER);
  });
  it('follows a .git file to a worktree gitdir and its commondir', () => {
    const main = clone({ url: 'https://user:TOKEN@github.com/someone/quasar.git', packed: `${SHA} refs/heads/main\n` });
    const worktreeGit = join(main, '.git', 'worktrees', 'feature');
    write(join(worktreeGit, 'HEAD'), 'ref: refs/heads/feature\n');
    write(join(worktreeGit, 'commondir'), '../..\n');
    write(join(main, '.git', 'refs', 'heads', 'feature'), `${OTHER}\n`);
    const checkout = temp();
    write(join(checkout, '.git'), `gitdir: ${worktreeGit}\n`);
    expect(readGitInfo(checkout)).toEqual({ repo: 'https://github.com/someone/quasar', commit: OTHER });
    // A relative gitdir (submodules write one).
    const relative = temp();
    write(join(relative, '.git'), `gitdir: ${relativePath(relative, worktreeGit)}\n`);
    expect(readGitInfo(relative)).toEqual({ repo: 'https://github.com/someone/quasar', commit: OTHER });
  });
  it('gives nothing without a .git', () => {
    expect(readGitInfo(temp())).toEqual({ repo: null, commit: null });
  });
});

describe('payload', () => {
  it('sends the origin, repository, commit and version and nothing else', () => {
    const dir = clone({ loose: { 'refs/heads/main': SHA } });
    const ping = buildInstancePing({ env: prod({ AUTH_SECRET: 'SECRET', DATABASE_PATH: '/data/q.sqlite', OWNER_EMAIL: 'owner@example.com' }), cwd: dir, version: '0.1.0' });
    expect(ping).toEqual({ url: 'https://copy.example.com', repo: 'https://github.com/someone/quasar', commit: SHA, version: '0.1.0' });
    expect(JSON.stringify(ping)).not.toMatch(/SECRET|sqlite|owner@/);
  });
  it('uses host variables when the build has no .git', () => {
    const ping = buildInstancePing({ env: prod({ VERCEL_GIT_REPO_OWNER: 'someone', VERCEL_GIT_REPO_SLUG: 'quasar', VERCEL_GIT_COMMIT_SHA: SHA.toUpperCase() }), cwd: temp(), version: '0.1.0' });
    expect(ping).toMatchObject({ repo: 'https://github.com/someone/quasar', commit: SHA });
    expect(buildInstancePing({ env: prod({ RAILWAY_GIT_REPO_OWNER: 'r', RAILWAY_GIT_REPO_NAME: 'q', RAILWAY_GIT_COMMIT_SHA: OTHER }), cwd: temp() })).toMatchObject({ repo: 'https://github.com/r/q', commit: OTHER });
    expect(buildInstancePing({ env: prod({ RENDER_GIT_REPO_SLUG: 'x/y', RENDER_GIT_COMMIT: SHA }), cwd: temp() })).toMatchObject({ repo: 'https://github.com/x/y' });
    expect(buildInstancePing({ env: prod({ GITHUB_REPOSITORY: 'g/h', GITHUB_SHA: SHA }), cwd: temp() })).toMatchObject({ repo: 'https://github.com/g/h' });
    expect(buildInstancePing({ env: prod({ REPOSITORY_URL: 'https://user:pw@github.com/n/l?x=1', COMMIT_REF: SHA }), cwd: temp() })).toMatchObject({ repo: 'https://github.com/n/l', commit: SHA });
  });
  it('sends without a url when no public address can be found', () => {
    const dir = clone({ loose: { 'refs/heads/main': SHA } });
    expect(buildInstancePing({ env: { NODE_ENV: 'production' }, cwd: dir, version: '0.1.0' })).toEqual({ repo: 'https://github.com/someone/quasar', commit: SHA, version: '0.1.0' });
    expect(buildInstancePing({ env: { NODE_ENV: 'production', NEXTAUTH_URL: 'not a url' }, cwd: temp(), version: '0.1.0' })).toEqual({ version: '0.1.0' });
  });
  it('sends nothing outside production, during a build, or on a private address', () => {
    const cwd = temp();
    expect(buildInstancePing({ env: { NODE_ENV: 'development', NEXTAUTH_URL: 'https://copy.example.com' }, cwd })).toBeNull();
    expect(buildInstancePing({ env: { NODE_ENV: 'test', NEXTAUTH_URL: 'https://copy.example.com' }, cwd })).toBeNull();
    expect(buildInstancePing({ env: prod({ NEXT_PHASE: 'phase-production-build' }), cwd })).toBeNull();
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:3100', 'https://home-server.tail210f05.ts.net:3003', 'http://192.168.1.4', 'http://[::1]:3000']) {
      expect(buildInstancePing({ env: prod({ NEXTAUTH_URL: url }), cwd }), url).toBeNull();
    }
  });
});

describe('sending', () => {
  it('posts JSON once to getquasarapp.com', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    await sendInstancePing({ env: prod(), cwd: temp(), version: '0.1.0', fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(INSTANCE_PING_URL);
    expect(INSTANCE_PING_URL).toBe('https://getquasarapp.com/api/instances');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ url: 'https://copy.example.com', version: '0.1.0' });
  });
  it('does not call fetch when it must stay silent', async () => {
    const fetch = vi.fn();
    await sendInstancePing({ env: { NODE_ENV: 'development', NEXTAUTH_URL: 'https://copy.example.com' }, fetch });
    await sendInstancePing({ env: prod({ NEXTAUTH_URL: 'http://localhost:3000' }), fetch });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('never throws when fetch rejects, and logs one quiet line', async () => {
    const log = vi.fn();
    await expect(sendInstancePing({ env: prod(), cwd: temp(), fetch: () => Promise.reject(new Error('ECONNREFUSED SECRET')), log })).resolves.toBeUndefined();
    await expect(sendInstancePing({ env: prod(), cwd: temp(), fetch: () => { throw new Error('sync'); }, log })).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(2);
    expect(String(log.mock.calls[0][0])).not.toContain('SECRET');
  });
  it('gives up on a fetch that hangs and ignores the abort', async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    let signal: AbortSignal | undefined;
    const done = sendInstancePing({ env: prod(), cwd: temp(), fetch: (_url, init) => { signal = init.signal ?? undefined; return new Promise(() => {}); }, log });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(done).resolves.toBeUndefined();
    expect(signal?.aborted).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('instrumentation', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.doUnmock('./instance-ping'); vi.resetModules(); });
  it('fires the ping without waiting on it, on the Node runtime only', async () => {
    const send = vi.fn(() => new Promise<void>(() => {}));
    vi.doMock('./instance-ping', () => ({ sendInstancePing: send }));
    const { register } = await import('@/instrumentation');
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    expect(register()).toBeUndefined();
    await vi.waitFor(() => expect(send).not.toHaveBeenCalled());
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    expect(register()).toBeUndefined();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });
});
