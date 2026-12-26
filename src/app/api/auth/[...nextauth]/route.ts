import { IN_WEBGFA } from '@/lib/base-path';
import NextAuth from 'next-auth';
import type { NextRequest } from 'next/server';
import { appleCookies } from '@/server/apple-login';
import { authOptions } from '@/server/auth';
export const runtime = 'nodejs';
async function handler(req: NextRequest, context: { params: Promise<{ nextauth: string[] }> }) {
  if (IN_WEBGFA) return new Response('Not found', { status: 404 });
  const [, provider] = (await context.params).nextauth;
  return NextAuth(req, context, provider === 'apple' ? { ...authOptions, cookies: appleCookies } : authOptions);
}
export { handler as GET, handler as POST };
