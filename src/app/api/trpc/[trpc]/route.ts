import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { appRouter } from '@/server/router';
import { Service, type RequestInfo } from '@/server/service';
import { getDb } from '@/server/db';
import { mobileUser } from '@/server/mobile';
import { getAuth } from '@/server/auth';
import { logTrpcError } from '@/server/trpc-log';
import { bridgeOrigin } from '@/server/webgfa';
import { IN_WEBGFA, withBase } from '@/lib/base-path';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_BODY_BYTES = 5_000_000;
const tooLarge = () => new Response('Request too large', {status: 413});
/** Reads at most MAX_BODY_BYTES and cancels the stream past that, so a chunked body without Content-Length cannot grow unbounded. Null means too large. */
async function readCappedBody(req: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
}
/**
 * Where the request came from, for the owner's audit rows. The server only listens behind Cloudflare Tunnel
 * (docs/CLOUDFLARE.md), which sets CF-Connecting-IP; anything else (next dev, the tests) records no address.
 */
function requestInfo(req: Request): RequestInfo {
  return { ip: req.headers.get('cf-connecting-ip')?.slice(0, 64) || null, userAgent: req.headers.get('user-agent')?.slice(0, 300) || null };
}
async function handler(req: Request) {
  // Browsers mark a request another site started (a link, an <img>, a form) as cross-site. The app never does that to
  // its own API, so such a request is refused before its cookies can authorize anything, queries included.
  if (req.headers.get('sec-fetch-site') === 'cross-site') return new Response('Cross-site request', {status: 403});
  // Auth cookies must never authorize a cross-origin mutation. Inside WebGFA (docs/WEBGFA.md) the browser's origin is
  // WebGFA's, which WebGFA reports in x-webgfa-origin; that value counts only when the bridge secret matched.
  if (req.method !== 'GET') {
    const origin = req.headers.get('origin');
    const expected = IN_WEBGFA ? bridgeOrigin(req.headers) : process.env.NEXTAUTH_URL ? new URL(process.env.NEXTAUTH_URL).origin : new URL(req.url).origin;
    if (!origin || !expected || origin !== expected) return new Response('Invalid origin', {status: 403});
    if (!req.headers.get('content-type')?.startsWith('application/json')) return new Response('JSON required', {status: 415});
    if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) return tooLarge();
    // Content-Length is absent on chunked requests, so count the bytes actually read and hand tRPC that one bounded copy.
    const body = await readCappedBody(req);
    if (!body) return tooLarge();
    req = new Request(req.url, {method: req.method, headers: req.headers, body, signal: req.signal});
  }
  // Next hands route handlers the address without the base path, but accept it with one too, whichever arrives.
  const endpoint = new URL(req.url).pathname.startsWith(`${withBase('/api/trpc')}/`) ? withBase('/api/trpc') : '/api/trpc';
  return fetchRequestHandler({ endpoint, req, router: appRouter,
    createContext: async () => {
      const mobile = !IN_WEBGFA && req.headers.get('authorization')?.startsWith('Bearer quasar_');
      const { userId, authAt, limitedOwner } = mobile
        ? { userId: mobileUser(getDb(), req), authAt: null, limitedOwner: false }
        : await getAuth('workspace');
      const service = limitedOwner ? new Service(getDb(), '', '', true) : new Service(getDb());
      // authAt lets member procedures that staff can also use (the class directory, the lunch menu) apply the
      // support tools' recent sign-in rule (Service.canEditSchool).
      service.request = { ...requestInfo(req), authAt };
      return { userId, authAt, service };
    },
    // Procedure name and error code only: inputs may hold private schedule data.
    onError: logTrpcError,
    responseMeta: () => ({ headers: { 'Cache-Control': 'no-store' } })
  });
}
export { handler as GET, handler as POST };
