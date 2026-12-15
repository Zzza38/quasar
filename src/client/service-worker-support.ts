import { IN_WEBGFA } from '@/lib/base-path';

/**
 * The service worker keeps Next's static bundles for offline use. Development
 * bundles are not content-addressed, so a cached copy goes stale on every edit
 * and hydration breaks. Only production registers the worker; development
 * removes any worker and cache a previous production build left behind.
 *
 * The WebGFA tool build (docs/WEBGFA.md) never registers one, and never removes one either: it shares WebGFA's
 * origin, whose own workers (the proxy's and Messages') must be left alone. Offline use and push are unavailable there.
 */
export const serviceWorkerEnabled = process.env.NODE_ENV === 'production' && !IN_WEBGFA;

export async function removeStaleWorkers(): Promise<void> {
  if (serviceWorkerEnabled || IN_WEBGFA || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const registrations = await navigator.serviceWorker.getRegistrations().catch(() => []);
  await Promise.all(registrations.map((registration) => registration.unregister().catch(() => false)));
  if ('caches' in window) {
    const names = await caches.keys().catch(() => []);
    await Promise.all(names.filter((name) => name.startsWith('quasar-')).map((name) => caches.delete(name).catch(() => false)));
  }
}
