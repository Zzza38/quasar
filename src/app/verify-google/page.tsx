import { ownerMerged, ownerTarget } from '@/server/owner-link';
import { notFound } from 'next/navigation';
import { IN_WEBGFA } from '@/lib/base-path';
import { loginContext } from '@/server/auth';
import { getDb } from '@/server/db';
import { VerifyGoogle } from '@/components/account-link';

export const dynamic = 'force-dynamic';
export const metadata = { robots: { index: false, follow: false } };

export default async function VerifyGooglePage() {
  if (IN_WEBGFA) notFound();
  const { validate, directOwner } = await loginContext();
  const { userId, authAt } = validate();
  const email = userId && authAt && Date.now() - authAt < 600_000
    ? getDb().prepare('SELECT email FROM users WHERE id=?').pluck().get(userId) as string : null;
  return <VerifyGoogle ownerMerged={!!userId && directOwner && ownerMerged(getDb(), userId)} email={email} owner={directOwner} ownerTarget={email && directOwner ? ownerTarget(getDb())?.username : undefined} />;
}
