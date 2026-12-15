/**
 * Instance watch, the sending side. When a production server starts, src/instrumentation.ts calls
 * sendInstancePing, which tells getquasarapp.com where this copy of Quasar runs: its public origin, the Git repository
 * and commit it was built from, and the package version. Nothing else is read into the ping: no user data, no secrets,
 * no database path. Servers on loopback or private addresses (the owner's previews, CI's `next start`) stay silent. A
 * server that can't work out its public address still pings, without `url`: the repository, commit and the address
 * the ping comes from are enough to find it.
 *
 * Everything here is best effort and must never throw or hold up startup.
 */

import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import packageJson from '../../package.json';

export const INSTANCE_PING_URL = 'https://getquasarapp.com/api/instances';
export const INSTANCE_PING_TIMEOUT_MS = 5_000;
const MAX_FIELD = 300;

export type InstancePing = { url?: string; repo?: string; commit?: string; version?: string };
type Env = Record<string, string | undefined>;

const value = (env: Env, key: string) => env[key]?.trim() || undefined;

/** The origin (scheme, host, port) of an address, adding https:// when only a host is given. Null when it isn't http(s). */
function originOf(raw: string): string | null {
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin.length <= MAX_FIELD ? url.origin : null;
  } catch { return null; }
}

/**
 * This server's public origin: NEXTAUTH_URL (the address sign-in already treats as the site's own), else the first
 * host variable a common platform sets. The first variable that is present decides; a private one is not passed over
 * for a later one, because NEXTAUTH_URL on a private address means a private server.
 */
export function resolvePublicUrl(env: Env = process.env): string | null {
  const fly = value(env, 'FLY_APP_NAME');
  const candidates = [
    value(env, 'NEXTAUTH_URL'), value(env, 'VERCEL_PROJECT_PRODUCTION_URL'), value(env, 'VERCEL_URL'), value(env, 'RAILWAY_PUBLIC_DOMAIN'),
    value(env, 'RENDER_EXTERNAL_URL'), value(env, 'URL'), fly ? `https://${fly}.fly.dev` : undefined,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const origin = originOf(candidate);
    if (origin) return origin;
  }
  return null;
}

function privateIpv4(host: string): boolean | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const [a, b] = [Number(match[1]), Number(match[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    // 100.64.0.0/10: carrier-grade NAT, which is also where Tailscale addresses live.
    || (a === 100 && b >= 64 && b <= 127);
}

function privateIpv6(host: string): boolean {
  if (host === '::' || host === '::1') return true;
  // IPv4-mapped (::ffff:7f00:1 after URL normalization, or ::ffff:127.0.0.1).
  const mapped = /^::ffff:(.+)$/.exec(host);
  if (mapped) {
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped[1]);
    const v4 = hex ? [parseInt(hex[1], 16) >> 8, parseInt(hex[1], 16) & 255, parseInt(hex[2], 16) >> 8, parseInt(hex[2], 16) & 255].join('.') : mapped[1];
    return privateIpv4(v4) ?? true;
  }
  const first = parseInt(host.split(':')[0] || '0', 16);
  // fc00::/7 (unique local) and fe80::/10 (link-local).
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/** True for hosts the outside world cannot reach: loopback, private and link-local addresses, and local-only names. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host.includes(':')) return privateIpv6(host);
  const v4 = privateIpv4(host);
  if (v4 !== null) return v4;
  // A name with no dot (a Docker service name, a machine name) only resolves on its own network.
  if (!host.includes('.')) return true;
  return ['localhost', 'local', 'internal', 'lan', 'ts.net'].some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

const GIT_HOSTS: Record<string, string> = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' };

/**
 * A repository address as a plain https URL with no credentials, query or fragment: `git@github.com:a/b.git` and
 * `ssh://git@github.com/a/b` become `https://github.com/a/b`, and `https://user:token@github.com/a/b` loses the token.
 * Local paths and anything else that isn't a web address give null.
 */
export function normalizeRepo(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  let address = text;
  // scp-like: [user@]host:path (no scheme, and not a Windows drive letter).
  const scp = /^(?:[^@/\s]+@)?([a-z0-9.-]+\.[a-z]{2,}):(?!\/\/)\/?(.+)$/i.exec(text);
  if (scp && !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) address = `https://${scp[1]}/${scp[2]}`;
  else if (/^(?:ssh|git|git\+ssh|ssh\+git):\/\//i.test(text)) address = text.replace(/^[a-z+]+:\/\//i, 'https://');
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.protocol === 'https:' && /^(?:ssh|git)/i.test(text)) url.port = '';
  url.username = ''; url.password = ''; url.search = ''; url.hash = '';
  if (isPrivateHost(url.hostname)) return null;
  const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!path || path === '/') return null;
  const result = `${url.origin}${path}`;
  return result.length <= MAX_FIELD ? result : null;
}

/** `owner/name` on a known Git host, as a repository URL. */
function slugRepo(slug: string | undefined, provider = 'github'): string | null {
  const clean = slug?.trim().replace(/^\/+|\/+$/g, '');
  if (!clean || !/^[\w.-]+\/[\w.-]+$/.test(clean)) return null;
  return normalizeRepo(`https://${GIT_HOSTS[provider.toLowerCase()] ?? GIT_HOSTS.github}/${clean}`);
}

const readText = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const isDirectory = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

/**
 * The repository's own git directory (HEAD lives there) and its common directory (config, packed-refs and shared refs).
 * `.git` is a directory in a normal clone, and a file pointing elsewhere in a worktree or submodule.
 */
function gitDirs(cwd: string): { gitDir: string; commonDir: string } | null {
  const dotGit = join(cwd, '.git');
  let gitDir: string;
  if (isDirectory(dotGit)) gitDir = dotGit;
  else {
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? '')?.[1];
    if (!pointer) return null;
    gitDir = isAbsolute(pointer) ? pointer : resolve(cwd, pointer);
  }
  const common = readText(join(gitDir, 'commondir'))?.trim();
  return { gitDir, commonDir: common ? (isAbsolute(common) ? common : resolve(gitDir, common)) : gitDir };
}

/** The url of `[remote "origin"]` in a git config file. */
export function originFromConfig(config: string): string | null {
  let inOrigin = false;
  for (const line of config.split(/\r?\n/)) {
    const section = /^\s*\[\s*([^\]]+?)\s*\]/.exec(line);
    if (section) { inOrigin = /^remote\s+"origin"$/i.test(section[1]); continue; }
    const entry = inOrigin && /^\s*url\s*=\s*(.+?)\s*$/i.exec(line);
    if (entry) return entry[1].replace(/^"(.*)"$/, '$1');
  }
  return null;
}

const SHA = /^[0-9a-f]{40}$/i;

function resolveRef(dirs: { gitDir: string; commonDir: string }, ref: string): string | null {
  if (!/^refs\/[\w./-]+$/.test(ref) || ref.includes('..')) return null;
  for (const dir of [dirs.gitDir, dirs.commonDir]) {
    const sha = readText(join(dir, ref))?.trim();
    if (sha && SHA.test(sha)) return sha.toLowerCase();
  }
  for (const line of (readText(join(dirs.commonDir, 'packed-refs')) ?? '').split(/\r?\n/)) {
    const [sha, name] = line.trim().split(/\s+/);
    if (name === ref && sha && SHA.test(sha)) return sha.toLowerCase();
  }
  return null;
}

/** The origin remote and HEAD commit, read straight from `.git` with no git binary (Docker images rarely have one). */
export function readGitInfo(cwd: string): { repo: string | null; commit: string | null } {
  try {
    const dirs = gitDirs(cwd);
    if (!dirs) return { repo: null, commit: null };
    const config = readText(join(dirs.commonDir, 'config'));
    const repo = normalizeRepo(config ? originFromConfig(config) ?? undefined : undefined);
    const head = readText(join(dirs.gitDir, 'HEAD'))?.trim() ?? '';
    const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
    const commit = ref ? resolveRef(dirs, ref) : SHA.test(head) ? head.toLowerCase() : null;
    return { repo, commit };
  } catch { return { repo: null, commit: null }; }
}

/** The repository from the hosting platform's build variables, for deployments that ship without `.git`. */
function envRepo(env: Env): string | null {
  const owner = value(env, 'VERCEL_GIT_REPO_OWNER'), slug = value(env, 'VERCEL_GIT_REPO_SLUG');
  const railwayOwner = value(env, 'RAILWAY_GIT_REPO_OWNER'), railwayName = value(env, 'RAILWAY_GIT_REPO_NAME');
  return (owner && slug ? slugRepo(`${owner}/${slug}`, value(env, 'VERCEL_GIT_PROVIDER')) : null)
    ?? (railwayOwner && railwayName ? slugRepo(`${railwayOwner}/${railwayName}`) : null)
    ?? slugRepo(value(env, 'RENDER_GIT_REPO_SLUG'))
    ?? slugRepo(value(env, 'GITHUB_REPOSITORY'))
    ?? normalizeRepo(value(env, 'REPOSITORY_URL'));
}

function envCommit(env: Env): string | null {
  for (const key of ['VERCEL_GIT_COMMIT_SHA', 'RAILWAY_GIT_COMMIT_SHA', 'RENDER_GIT_COMMIT', 'COMMIT_REF', 'GITHUB_SHA']) {
    const sha = value(env, key);
    if (sha && /^[0-9a-f]{7,40}$/i.test(sha)) return sha.toLowerCase();
  }
  return null;
}

/**
 * The ping for this server, or null when it must stay silent: not a production server, a `next build`, or a public
 * address that turns out to be on a private network. With no address at all, the ping goes out without `url`.
 */
export function buildInstancePing(options: { env?: Env; cwd?: string; version?: string } = {}): InstancePing | null {
  const env = options.env ?? process.env;
  if (env.NODE_ENV !== 'production' || env.NEXT_PHASE === 'phase-production-build') return null;
  const url = resolvePublicUrl(env);
  if (url && isPrivateHost(new URL(url).hostname)) return null;
  const git = readGitInfo(options.cwd ?? process.cwd());
  const repo = git.repo ?? envRepo(env);
  const commit = git.commit ?? envCommit(env);
  const version = (options.version ?? packageJson.version)?.slice(0, 40);
  return { ...(url ? { url } : {}), ...(repo ? { repo } : {}), ...(commit ? { commit: commit.slice(0, 40) } : {}), ...(version ? { version } : {}) };
}

type Fetch = (input: string, init: RequestInit) => Promise<unknown>;

/**
 * Announces this server once. Never throws and never takes longer than the timeout, even if fetch ignores the abort.
 * A failure logs one quiet line with no details.
 */
export async function sendInstancePing(options: { env?: Env; cwd?: string; version?: string; fetch?: Fetch; timeoutMs?: number; log?: (message: string) => void } = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? INSTANCE_PING_TIMEOUT_MS;
  const log = options.log ?? ((message: string) => console.info(message));
  try {
    const ping = buildInstancePing(options);
    if (!ping) return;
    const send = options.fetch ?? fetch;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs);
      // The ping must never keep a process alive that is otherwise done.
      if (typeof timer === 'object' && timer && 'unref' in timer) timer.unref();
    });
    try {
      await Promise.race([send(INSTANCE_PING_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ping), signal: controller.signal }), timedOut]);
    } finally { clearTimeout(timer); }
  } catch {
    try { log('Quasar could not announce this server to getquasarapp.com.'); } catch { /* never throw */ }
  }
}
