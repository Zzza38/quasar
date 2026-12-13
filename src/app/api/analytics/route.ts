import { createHash } from 'node:crypto';
import { analyticsBatchSchema } from '@/domain/analytics';
import { allowEvents, clientIp, optedOut, recordBatch } from '@/server/analytics';
import { getAuth } from '@/server/auth';
import { getDb } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** sendBeacon bodies are small; anything past this is not from the collector. */
const MAX_BODY_BYTES = 16 * 1024;
const noContent = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
const refuse = (status: number, message: string, headers?: Record<string, string>) => new Response(message, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

/** Reads at most MAX_BODY_BYTES as text; null when the body is larger. */
async function readCappedText(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size).toString('utf8');
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
}

/** The host this request was sent to: the Host header, else the URL's. */
function requestHost(request: Request): string {
  return (request.headers.get('host') || new URL(request.url).host).toLowerCase();
}

/**
 * Site analytics beacons (README "Analytics", src/domain/analytics.ts). The browser sends text/plain JSON with
 * navigator.sendBeacon, so there is no CORS preflight; a request another origin sends is refused by its Origin header.
 * Answers 204 for anything valid, even when the rate limit drops events, so the collector never retries.
 */
export async function POST(request: Request): Promise<Response> {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return refuse(403, 'Cross-site request');
  const origin = request.headers.get('origin');
  if (origin) {
    let host: string | null = null;
    try { host = new URL(origin).host.toLowerCase(); } catch { /* "null" or malformed */ }
    if (host !== requestHost(request)) return refuse(403, 'Invalid origin');
  }
  const text = await readCappedText(request);
  if (text === null) return refuse(413, 'Request too large');
  let body: unknown;
  try { body = JSON.parse(text); } catch { return refuse(400, 'Invalid JSON'); }
  const parsed = analyticsBatchSchema.safeParse(body);
  if (!parsed.success) return refuse(400, 'Invalid events');

  let userId: string | null = null;
  try { userId = (await getAuth()).userId; } catch { /* count it as signed out */ }
  const ip = clientIp(request.headers);
  const userAgent = request.headers.get('user-agent')?.slice(0, 500) ?? null;
  // The limit is kept in memory only; the address never reaches the database.
  const key = userId ? `account:${userId}` : ip ? `visitor:${createHash('sha256').update(`${ip}\u0000${userAgent ?? ''}`).digest('hex')}` : 'unknown';
  const allowed = allowEvents(key, parsed.data.events.length);
  if (allowed > 0) {
    try {
      recordBatch(getDb(), parsed.data.events.slice(0, allowed), { userId, ip, userAgent, optOut: optedOut(request.headers), host: requestHost(request) });
    } catch (error) {
      // recordBatch never throws; only opening the database can. The beacon is not worth a 500.
      console.error(`analytics: database unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return noContent();
}

const notAllowed = () => refuse(405, 'Method not allowed', { Allow: 'POST' });
export { notAllowed as GET, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE };
