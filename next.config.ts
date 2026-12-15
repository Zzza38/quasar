import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Tool mode (docs/WEBGFA.md): the same app built a second time to run as a tool inside WebGFA, under
 * /tools/quasar on WebGFA's origin. `QUASAR_WEBGFA_TOOL=1` must be set for both `next build` and `next start`, so the
 * server reads the tool build from its own distDir and a normal build in the same checkout is left alone.
 */
export const webgfaTool = process.env.QUASAR_WEBGFA_TOOL === "1";
export const WEBGFA_BASE_PATH = "/tools/quasar";

/**
 * Defense in depth on top of React's escaping. Next's inline runtime scripts and the theme-boot script in
 * layout.tsx need 'unsafe-inline' unless every page gets a per-request nonce from a proxy, which would force
 * dynamic rendering; see node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md ("Without
 * Nonces"). The rest still limits an injected script: no third-party script, fetch, frame, plugin or <base>,
 * and forms may only post to this origin. Google sign-in needs no form-action source: next-auth/react's signIn()
 * posts with fetch and then navigates, and NextAuth's built-in sign-in page (the one form that posted towards
 * Google) is never shown because authOptions.pages points at '/' (src/server/auth.ts).
 * Development adds 'unsafe-eval', which React uses for server error stacks.
 */
export function contentSecurityPolicyFor(tool: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // data: covers the timetable scan previews (canvas.toDataURL in scan-schedule.tsx) and inline SVG/icon data URLs.
    // Google profile pictures (docs/CHAT.md §13) are served from Google's CDN; uploaded ones from /api/avatars.
    "img-src 'self' data: https://*.googleusercontent.com",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // WebGFA shows its tools inside its own same-origin about:blank and iframe wrappers.
    tool ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
  ].join("; ");
}
export const contentSecurityPolicy = contentSecurityPolicyFor(webgfaTool);

/** Features the app never uses. The camera is left alone: the scan photo picker opens it through file-input capture. */
export const permissionsPolicy = "geolocation=(), microphone=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), browsing-topics=()";

export function securityHeadersFor(tool: boolean) {
  return [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "same-origin" },
    { key: "X-Frame-Options", value: tool ? "SAMEORIGIN" : "DENY" },
    { key: "Content-Security-Policy", value: contentSecurityPolicyFor(tool) },
    { key: "Permissions-Policy", value: permissionsPolicy },
    // Browsers ignore HSTS on plain-HTTP responses, so this only pins HTTPS once a visitor has reached the
    // HTTPS origin; the proxy must still redirect http:// to https:// (docs/OPERATIONS.md). Left out of
    // `next dev` so a development host is never pinned, and out of tool mode, where WebGFA owns its origin's policy.
    ...(isDev || tool ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
  ];
}
export const securityHeaders = securityHeadersFor(webgfaTool);

/**
 * A plain-HTTP visit is sent to the HTTPS address. The app only ever sits behind a proxy (Cloudflare Tunnel,
 * tailscale serve, Docker), which tells it the visitor's scheme in X-Forwarded-Proto, or CF-Visitor at Cloudflare's
 * edge. A direct request without those headers (next dev, the browser tests on 127.0.0.1) is left alone. Without
 * this, a search engine that discovers http://… sees a second copy of every page; Cloudflare's own "Always Use
 * HTTPS" switch does the same at the edge and should be on as well (docs/CLOUDFLARE.md).
 */
export const httpsRedirects = [
  { source: "/:path*", has: [{ type: "header" as const, key: "x-forwarded-proto", value: "http" }, { type: "host" as const, value: "(?<host>.*)" }], destination: "https://:host/:path*", permanent: true },
  { source: "/:path*", has: [{ type: "header" as const, key: "cf-visitor", value: '.*"scheme":"http".*' }, { type: "host" as const, value: "(?<host>.*)" }], destination: "https://:host/:path*", permanent: true },
];

/**
 * www.getquasarapp.com goes to the bare domain in one hop, before the HTTPS rule, so http://www… does not bounce
 * twice. Sign-in cookies and NEXTAUTH_URL are only valid on the bare domain, so www never serves pages itself.
 * The Cloudflare tunnel (quasar.yml) must route www to the app for this rule to see the request.
 */
export const wwwRedirects = [
  { source: "/:path*", has: [{ type: "host" as const, value: "www\\.getquasarapp\\.com" }], destination: "https://getquasarapp.com/:path*", permanent: true },
];

// Internal config rewrites preserve the public Host behind a loopback Cloudflare connector.
// Leave OAuth, APIs, and public assets reachable at the old address.
const movedPages = '/((?!api(?:/|$)|_next/|brand/|sw\\.js$|manifest\\.webmanifest$|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|robots\\.txt$|sitemap\\.xml$).*)';
const oldHost = [{ type: 'host' as const, value: 'quasar\\.ziona\\.dev' }];
const domainMoved = () => process.env.NEXTAUTH_URL === 'https://getquasarapp.com';

const config: NextConfig = {
  output: process.env.QUASAR_STANDALONE === '1' ? "standalone" : undefined,
  // Tool mode lives under WebGFA's /tools/quasar and builds into its own directory (see webgfaTool above).
  ...(webgfaTool ? { basePath: WEBGFA_BASE_PATH, distDir: ".next-webgfa" } : {}),
  // The base path for client code that builds URLs by hand (src/lib/base-path.ts); empty in the normal build.
  env: { NEXT_PUBLIC_QUASAR_BASE_PATH: webgfaTool ? WEBGFA_BASE_PATH : "" },
  serverExternalPackages: ["better-sqlite3", "sharp"],
  // The tailnet-only dev server is reached through tailscale serve.
  allowedDevOrigins: ["home-server.tail210f05.ts.net"],
  // WebGFA terminates HTTPS and owns its host, so tool mode has no scheme, www or domain-move rules.
  async redirects() {
    return isDev || webgfaTool ? [] : [...wwwRedirects, ...httpsRedirects];
  },
  async rewrites() {
    return { beforeFiles: !webgfaTool && domainMoved() ? [{ source: movedPages, has: oldHost, destination: '/moved' }] : [] };
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Rendered per request for the signed-in account (src/app/page.tsx, src/app/admin/page.tsx): never cached by a
      // browser or proxy. The service worker's own cache of the public, signed-out render is unaffected.
      { source: "/", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
      { source: "/(today|schedule|tasks|classes|school|people|messages)", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
      { source: "/admin", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
      // The weekly parent summary (src/app/summary/[token]): a private link, so it is never cached, never sends the
      // token on in a Referer, and is never indexed. Later rules win, so this overrides the site-wide Referrer-Policy.
      { source: "/summary/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }, { key: "Referrer-Policy", value: "no-referrer" }, { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }] },
      // Every API response but a profile picture or guide screenshot: /api/avatars and /api/guide-images set their own
      // headers (a year for a found image, since its URL never points at another; no-store for a miss or a signed-out
      // request), which a rule here would override.
      { source: "/api/:path((?!avatars/|guide-images/).*)", headers: [{ key: "Cache-Control", value: "no-store" }] },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      ...(!webgfaTool && domainMoved() ? [{ source: movedPages, has: oldHost, headers: [{ key: 'Cache-Control', value: 'private, no-store' }, { key: 'X-Robots-Tag', value: 'noindex, follow' }] }] : []),
    ];
  }
};
export default config;
