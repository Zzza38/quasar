import { cache } from 'react';
import type { InitialBoot } from '@/components/use-workspace';
import { signInErrorMessage, signInReturnPath } from '@/lib/sign-in';
import { getAuth } from '@/server/auth';
import { getDb } from '@/server/db';
import { Service } from '@/server/service';
import { BetaService } from '@/server/betas';
import { siteOrigin } from '@/server/site';
import { headers } from 'next/headers';
import { IN_WEBGFA } from '@/lib/base-path';
import { readBridge, webgfaState } from '@/server/webgfa';

export type SearchParams = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined): string | null => (Array.isArray(value) ? value[0] ?? null : value ?? null);

/** Share the validated session between homepage metadata and the first render of the app. */
const bootAuth = cache(() => getAuth('workspace'));
export const bootUserId = async () => (await bootAuth()).userId;

/** The query string a page was requested with, for the client's route state. */
export function queryOf(searchParams: SearchParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, entry);
  return params.toString();
}

/**
 * The first paint is the real screen. The server reads the session cookie and renders either the landing page (with
 * NextAuth's `?error` and `?callbackUrl` already read) or the account's workspace, so no API round trip stands
 * between the HTML and the app. The client then opens its device store, which adds this device's waiting changes,
 * and keeps syncing as before (useWorkspace in src/components/use-workspace.ts). The service worker caches a
 * separate neutral offline shell, which restores the device copy without flashing the signed-out page.
 */
export async function initialBoot(searchParams: SearchParams): Promise<InitialBoot> {
  const renderedAt = Date.now();
  try {
    const { userId, limitedOwner } = await bootAuth();
    if (!userId && IN_WEBGFA) {
      // The tool's own signed-out screens (docs/WEBGFA.md): a WebGFA guest, an account to create, or a suspended one.
      const state = webgfaState(getDb(), readBridge(await headers()));
      const screen = state.kind === 'new' || state.kind === 'suspended' ? state.kind : 'guest';
      return { kind: 'webgfa', screen, username: state.kind === 'guest' || state.kind === 'linked' ? null : state.username, renderedAt };
    }
    if (!userId) {
      return { kind: 'signed-out', signInError: signInErrorMessage(first(searchParams.error)), callbackPath: signInReturnPath(first(searchParams.callbackUrl), siteOrigin()), renderedAt };
    }
    const service = limitedOwner ? new Service(getDb(), '', '', true) : new Service(getDb());
    // `?beta=off` leaves every beta (README "Running a beta"). It runs here, before any client code, so it still works
    // when a beta breaks the page badly enough that the Account sheet can't open.
    if (!limitedOwner && first(searchParams.beta) === 'off') new BetaService(service).leaveAll(userId);
    return { kind: 'workspace', workspace: service.workspace(userId, { legacyTasks: false }), renderedAt };
  } catch {
    // The client boots the way it always did: device cache first, then the session check and the workspace.
    return { kind: 'none', renderedAt };
  }
}
