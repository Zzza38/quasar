import { TRPCError } from '@trpc/server';
import { IN_WEBGFA } from '@/lib/base-path';
import { getAuthValidator } from '@/server/auth';
import { getDb } from '@/server/db';
import { refuseUnsafePost, smallJson } from '@/server/request-checks';
import { Service } from '@/server/service';
import { toolbarChange, toolbarSnapshot } from '@/server/toolbar';
import { readBridge, webgfaState } from '@/server/webgfa';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

async function handle(req: Request) {
  if (!IN_WEBGFA) return json({ error: 'Not found' }, 404);
  const bridge = readBridge(req.headers);
  if (!bridge.trusted || req.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Invalid request.' }, 403);
  const writing = req.method === 'POST';
  const user = bridge.user;
  if (!user?.session) return writing ? json({ error: 'Sign in again.' }, 401) : json({ status: 'guest' });
  try {
    if (writing) {
      const denied = refuseUnsafePost(req, bridge.origin, 64_000);
      if (denied) return json({ error: await denied.text() }, denied.status);
    }
    const change = writing ? toolbarChange.safeParse(await smallJson(req, 64_000)) : null;
    if (change && !change.success) return json({ error: 'Check the task title, class, date and time.' }, 400);
    const validate = await getAuthValidator();
    const db = getDb();
    const read = db.transaction(() => {
      const { userId } = validate();
      if (!userId) {
        const state = webgfaState(db, bridge);
        if (writing) return json({ error: 'Reopen Quasar and check your account.' }, 403);
        return json({ status: state.kind === 'suspended' ? 'suspended' : 'setup', webgfaUsername: user.username });
      }
      return json(toolbarSnapshot(new Service(db), userId, user.username, change?.data, new Date(),
        !writing && new URL(req.url).searchParams.get('summary') === '1'));
    });
    return writing ? read.immediate() : read.deferred();
  } catch (error) {
    if (error instanceof TRPCError) {
      if (error.code === 'TOO_MANY_REQUESTS') return json({ error: 'Quasar has reached its daily save limit. Try again later.' }, 429);
      if (error.code === 'BAD_REQUEST' || error.code === 'CONFLICT') return json({ error: error.message }, error.code === 'CONFLICT' ? 409 : 400);
    }
    return json({ error: 'Quasar could not load your schedule or tasks. Try again.' }, 500);
  }
}
export { handle as GET, handle as POST };
