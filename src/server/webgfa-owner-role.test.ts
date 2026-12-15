import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { openDatabase } from './db';
import { appRouter } from './router';
import { Service } from './service';

vi.mock('@/lib/base-path', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/base-path')>(), IN_WEBGFA: true,
}));

it('a permanent WebGFA owner login has member access, never a staff session', async () => {
  const db = openDatabase(':memory:');
  try {
    const userId = randomUUID();
    const service = new Service(db, 'owner@example.org', '12345');
    db.prepare("INSERT INTO users(id,google_sub,email,created_at) VALUES(?,'12345','owner@example.org','now')").run(userId);
    db.prepare("INSERT INTO webgfa_accounts VALUES('pin',?,'user','school@example.org','now')").run(userId);
    db.prepare("INSERT INTO owner_webgfa_merges VALUES(?,'pin','binding',1)").run(userId);
    const caller = appRouter.createCaller({ service, userId, authAt: Date.now() });
    expect(await caller.session()).toMatchObject({ isAdmin: false, staff: null, adminReady: false });
    expect(await caller.workspace()).toMatchObject({ isAdmin: false, staff: null });
    expect(await caller.workspace()).not.toHaveProperty('limitedOwner');
    expect(service.staffAccess(userId)).toBeNull();
    expect(service.canEditSchool(userId, 'school')).toBe(false);
    await expect(caller.admin.security()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller.notifications.status({ accountId: userId, endpoint: 'https://example.com' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  } finally { db.close(); }
});
