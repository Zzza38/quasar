import { getUserId } from '@/server/auth';
import { getDb } from '@/server/db';
import { Service } from '@/server/service';
import { SchoologyService } from '@/server/schoology';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
  if (request.headers.get('sec-fetch-site') === 'cross-site') return new Response('Cross-site request', { status: 403, headers });
  const userId = await getUserId();
  if (!userId) return new Response('Sign in first', { status: 401, headers });
  const params = new URL(request.url).searchParams;
  try {
    const location = await new SchoologyService(new Service(getDb())).openItem(userId, params.get('item') ?? '', params.get('host') ?? '');
    return new Response(null, { status: 302, headers: { ...headers, Location: location } });
  } catch {
    return new Response('Invalid Schoology item', { status: 400, headers });
  }
}
