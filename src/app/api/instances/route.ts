import { notFound } from 'next/navigation';
import { getDb } from '@/server/db';
import { instancesHandler } from '@/server/instances';
import { isRealSite } from '@/server/real-site';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Startup pings from Quasar servers (src/server/instances.ts), received only on the real site. Anywhere else every
 * method answers like a route that doesn't exist. One handler per process, so its rate limits persist.
 */
const receive = instancesHandler({ db: getDb });

export function POST(request: Request): Promise<Response> {
  if (!isRealSite()) notFound();
  return receive(request);
}

function notAllowed(): Response {
  if (!isRealSite()) notFound();
  return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
}
export { notAllowed as GET, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE };
