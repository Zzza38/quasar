import { IN_WEBGFA } from '@/lib/base-path';
import { getDb } from '@/server/db';
import { requestEmailCode } from '@/server/email-signup';

// Limit code requests before any database or SMTP work. Production sits behind Cloudflare.
const requests = new Map<string, { until: number; count: number }>();
function allowed(headers: Headers) {
  const ip = headers.get('cf-connecting-ip')?.slice(0, 64) || 'local';
  const now = Date.now();
  const entry = requests.get(ip);
  if (entry && entry.until > now) return ++entry.count <= 10;
  if (requests.size >= 5000) {
    for (const [key, value] of requests) if (value.until <= now) requests.delete(key);
    if (requests.size >= 5000) return false;
  }
  requests.set(ip, { until: now + 600_000, count: 1 });
  return true;
}

export async function POST(request: Request) {
  if (IN_WEBGFA) return new Response(null, { status: 404 });
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      request.headers.get('origin') !== new URL(process.env.NEXTAUTH_URL || request.url).origin) {
    return new Response(null, { status: 403 });
  }
  if (!allowed(request.headers)) return Response.json({ error: 'Too many requests. Try again in ten minutes.' }, { status: 429 });
  const input = await request.json().catch(() => null);
  const { status, ...body } = await requestEmailCode(getDb(), input);
  return Response.json(body, { status });
}
