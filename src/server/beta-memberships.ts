import type { Db } from './db';
import type { BetaRegistry } from './beta-registry';

/** Delete ended memberships for every account. An unavailable registry is not evidence that a beta ended. */
export function removeRetiredBetaMemberships(db: Db, registry: BetaRegistry): number {
  if (!registry.retired.length) return 0;
  return db.prepare('DELETE FROM beta_members WHERE beta_key IN (SELECT value FROM json_each(?))')
    .run(JSON.stringify(registry.retired)).changes;
}

/**
 * Which of `userIds` are in beta `key`, for server code that changes what one member sees of another while a feature
 * is gated. A beta missing from the registry (never created, or removed) has no members.
 */
export function betaMembers(db: Db, registry: BetaRegistry, key: string, userIds: string[]): Set<string> {
  if (!userIds.length || !registry.betas.some(beta => beta.key === key)) return new Set();
  return new Set(db.prepare('SELECT user_id FROM beta_members WHERE beta_key=? AND user_id IN (SELECT value FROM json_each(?))')
    .pluck().all(key, JSON.stringify(userIds)) as string[]);
}
