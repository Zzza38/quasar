import type { Metadata } from 'next';
import { Admin, type AdminBoot } from '@/components/admin';
import { adminSignInAllowed } from '@/lib/admin-session';
import { getAuth } from '@/server/auth';
import { getDb } from '@/server/db';
import { BetaService } from '@/server/betas';
import { isRealSite } from '@/server/real-site';
import { Service } from '@/server/service';
import { notFound } from 'next/navigation';
import { IN_WEBGFA } from '@/lib/base-path';

// Rendered per request: the session cookie decides between the sign-in notice, the refusal and the support tools.
// Per request is also what lets the proxy's per-request CSP nonce (src/proxy.ts) reach Next's scripts here.
export const dynamic = 'force-dynamic';

/** Support tools for the owner and staff: nothing a search engine should list. */
export const metadata: Metadata = { robots: { index: false, follow: false }, alternates: { canonical: '/admin' } };

export default async function AdminPage() {
  // The support tools need a recent Google sign-in, which the WebGFA tool build never has (docs/WEBGFA.md).
  if (IN_WEBGFA) notFound();
  let initial: AdminBoot | undefined;
  try {
    const { userId, authAt } = await getAuth();
    const service = new Service(getDb());
    const isAdmin = !!userId && service.isAdmin(userId);
    const staff = userId ? service.staffAccess(userId) : null;
    initial = { accountId: userId, isAdmin, staff, adminReady: !!staff && adminSignInAllowed(authAt), betas: staff && userId ? new BetaService(service).joined(userId) : [], instanceWatch: isAdmin && isRealSite() };
  } catch {
    initial = undefined; // The client checks the session itself.
  }
  return <Admin initial={initial} />;
}
