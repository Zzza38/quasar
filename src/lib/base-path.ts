/**
 * Where the app is mounted. Empty for getquasarapp.com; `/tools/quasar` in the WebGFA tool build (docs/WEBGFA.md),
 * set through next.config.ts `env` so it is inlined into both the server and the client bundles.
 *
 * Next adds the base path itself to `<Link>`, `next/navigation` and its own assets. Everything that builds a URL by
 * hand (fetch, EventSource, `location.assign`, `history.pushState`, `<img src>`, server-made avatar URLs) goes through
 * `withBase`, and everything that reads `location.pathname` goes through `withoutBase`.
 */
export const BASE_PATH: string = process.env.NEXT_PUBLIC_QUASAR_BASE_PATH ?? '';

/** True in the WebGFA tool build: auth comes from WebGFA, and there is no service worker, Google sign-in or sign-out. */
export const IN_WEBGFA = BASE_PATH !== '';

/** A root-relative app path (`/api/trpc`, `/help`) as the browser must request it. Other strings pass through. */
export function withBase(path: string, base = BASE_PATH): string {
  if (!base || !path.startsWith('/') || path.startsWith('//')) return path;
  if (path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`)) return path;
  return path === '/' ? base : `${base}${path}`;
}

/** The app path a browser pathname names, with the base path removed (`/tools/quasar/tasks` → `/tasks`). */
export function withoutBase(pathname: string, base = BASE_PATH): string {
  if (!base) return pathname;
  if (pathname === base) return '/';
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
}
