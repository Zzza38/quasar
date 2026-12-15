import { siteOrigin } from './site';

/** The host of the one Quasar the owner runs. Instance watch's receiving side exists only there. */
export const REAL_SITE_HOST = 'getquasarapp.com';

/**
 * True when this server is the real site: its public origin (NEXTAUTH_URL, through siteOrigin) is https on
 * REAL_SITE_HOST. Every other server, copies included, answers /api/instances with a 404, refuses the owner's list of
 * copies, and never shows /admin → Copies.
 */
export function isRealSite(origin: string = siteOrigin()): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && url.hostname === REAL_SITE_HOST;
  } catch { return false; }
}
