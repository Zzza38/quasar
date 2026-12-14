import { headers } from 'next/headers';
import { IN_WEBGFA } from '@/lib/base-path';
import { getDb } from '@/server/db';
import { json, refuseUnsafePost, smallJson } from '@/server/request-checks';
import { LinkIssue } from '@/server/account-links';
import { VerifyMailbox, createWebgfaAccount, readBridge, webgfaState, type WebgfaState } from '@/server/webgfa';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const publicState = (state: WebgfaState) => state.kind === 'linked' ? { status: 'linked' as const } : state.kind === 'guest' ? { status: 'guest' as const } : { status: state.kind, username: state.username };

/** Where this WebGFA visitor stands, for the tool's signed-out screens (src/components/webgfa.tsx). Tool build only. */
export async function GET(req: Request) {
  if (!IN_WEBGFA) return new Response('Not found', { status: 404 });
  if (req.headers.get('sec-fetch-site') === 'cross-site') return new Response('Cross-site request', { status: 403 });
  const bridge = readBridge(await headers());
  if (!bridge.trusted) return json({ status: 'guest' }, 403);
  return json(publicState(webgfaState(getDb(), bridge)));
}

/** Creates the Quasar account for the signed-in WebGFA account. Idempotent: a double click or a second tab gets the same one. */
export async function POST(req: Request) {
  if (!IN_WEBGFA) return new Response('Not found', { status: 404 });
  const bridge = readBridge(await headers());
  if (!bridge.trusted) return new Response('Not from WebGFA', { status: 403 });
  const refused = refuseUnsafePost(req, bridge.origin);
  if (refused) return refused;
  const body = await smallJson(req);
  if (!body || typeof body !== 'object' || (body as { action?: unknown }).action !== 'create') return json({ error: 'Unknown request' }, 400);
  if (!bridge.user) return json({ status: 'guest' }, 401);
  const db = getDb();
  try {
    createWebgfaAccount(db, bridge.user);
  } catch (error) {
    if (error instanceof VerifyMailbox) return json({ status: 'verify' }, 409);
    if (error instanceof LinkIssue) return json({ error: error.message }, 409);
    throw error;
  }
  return json(publicState(webgfaState(db, bridge)));
}
