import { IN_WEBGFA } from '@/lib/base-path';
import NextAuth from 'next-auth';
import { authOptions } from '@/server/auth';
export const runtime = 'nodejs';
const handler = IN_WEBGFA ? () => new Response('Not found', { status: 404 }) : NextAuth(authOptions);
export { handler as GET, handler as POST };
