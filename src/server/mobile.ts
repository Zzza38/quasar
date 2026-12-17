import { createHash } from 'node:crypto';
import type { Db } from './db';
import { currentBetaRegistry } from './beta-registry';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function mobileMember(db: Db, id: string) {
  return currentBetaRegistry().betas.some(b => b.key === 'mobile-app')
    && !!db.prepare("SELECT 1 FROM beta_members WHERE beta_key='mobile-app' AND user_id=?").get(id);
}

export function mobileToken(req: Request) {
  return /^Bearer (quasar_[\w-]{43})$/.exec(req.headers.get('authorization') ?? '')?.[1];
}

// Each device has its own revocable credential. It never supplies recent Google proof.
export function mobileUser(db: Db, req: Request): string | null {
  const token = mobileToken(req);
  if (!token) return null;
  const id = db.prepare(`SELECT u.id FROM mobile_sessions s JOIN users u ON u.id=s.user_id
    WHERE s.digest=? AND s.expires>? AND u.suspended_at IS NULL AND s.epoch=u.session_epoch`)
    .pluck().get(digest(token), Date.now()) as string | undefined;
  return id && mobileMember(db, id) ? id : null;
}
