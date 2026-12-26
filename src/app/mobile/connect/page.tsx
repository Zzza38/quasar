import { notFound } from 'next/navigation';
import { z } from 'zod';
import { IN_WEBGFA } from '@/lib/base-path';
import { loginContext } from '@/server/auth';
import { appleProvider } from '@/server/apple-login';
import { getDb } from '@/server/db';
import { mobileMember, validProof } from '@/server/mobile';
import { Connect } from './connect';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign in to Quasar', robots: { index: false, follow: false }, referrer: 'no-referrer' as const };

export default async function ConnectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { state, challenge, provider, done } = await searchParams;
  if (IN_WEBGFA || typeof state !== 'string' || !z.uuid().safeParse(state).success || !validProof(challenge) ||
      (provider !== 'google' && provider !== 'apple') || (provider === 'apple' && !appleProvider())) notFound();
  const { userId } = done === '1' ? (await loginContext()).validate() : { userId: null };
  const db = getDb();
  const account = userId ? {
    id: userId, email: db.prepare('SELECT email FROM users WHERE id=?').pluck().get(userId) as string,
    member: mobileMember(db, userId),
  } : null;
  return <Connect provider={provider} challenge={challenge} state={state} account={account} returned={done === '1'} />;
}
