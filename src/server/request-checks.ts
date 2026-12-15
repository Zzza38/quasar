/**
 * The checks every state-changing JSON endpoint shares with the tRPC route: the browser did not mark it cross-site,
 * `Origin` is the expected origin, the body is declared JSON and small. Null when the request passes, else the refusal.
 */
export function refuseUnsafePost(req: Request, expectedOrigin: string | null, maxBytes = 10_000): Response | null {
  if (req.headers.get('sec-fetch-site') === 'cross-site') return new Response('Cross-site request', { status: 403 });
  const origin = req.headers.get('origin');
  if (!expectedOrigin || !origin || origin !== expectedOrigin) return new Response('Invalid origin', { status: 403 });
  if (!req.headers.get('content-type')?.startsWith('application/json')) return new Response('JSON required', { status: 415 });
  if (Number(req.headers.get('content-length')) > maxBytes) return new Response('Request too large', { status: 413 });
  return null;
}

/** Parses a small JSON body; null when it is too large or not JSON. */
export async function smallJson(req: Request, maxBytes = 10_000): Promise<unknown> {
  const text = await req.text();
  if (text.length > maxBytes) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
