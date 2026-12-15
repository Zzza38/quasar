'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useReportWebVitals } from 'next/web-vitals';
import {
  createErrorGate, createEventQueue, createPageTracker, errorEvent, isStandalone, pageForLocation, referrerHost, rejectionReason, sendBatch, vitalEvent,
} from '@/client/analytics';

/*
 * Browser side of site analytics (README "Analytics"). One queue, one page tracker and one error gate live for the
 * whole page load, so React running an effect twice (Strict Mode) or the Next router remounting cannot double count.
 */
const queue = createEventQueue({ deliver: (json) => sendBatch(json) });
const pages = createPageTracker();
const errors = createErrorGate();

function currentPage() {
  return pages.current ?? pageForLocation(window.location);
}

function trackPage() {
  const page = pageForLocation(window.location);
  const visit = pages.visit(page);
  if (!visit) return;
  const standalone = isStandalone({ matchMedia: window.matchMedia?.bind(window), navigator: navigator as { standalone?: boolean } });
  const referrer = visit === 'entry' ? referrerHost(document.referrer, window.location.hostname) : undefined;
  queue.add({ t: 'view', page, entry: visit === 'entry', standalone, ...(referrer ? { referrer } : {}) });
}

// A module-level function: Next calls a new callback with every metric so far, so a changing one would report twice.
// Each vital is measured once per page load, but Next subscribes inside an effect, so Strict Mode (development) or a
// remount would subscribe again and report every metric twice under a new id. The first report of each name wins.
const reportedVitals = new Set<string>();
function reportVital(metric: { name: string; value: number }) {
  try {
    if (reportedVitals.has(metric.name)) return;
    reportedVitals.add(metric.name);
    const event = vitalEvent(currentPage(), metric.name, metric.value);
    if (event) queue.add(event);
  } catch { /* analytics never breaks the page */ }
}

/** Counts how Quasar is used: page views, installs, errors and loading speed. Renders nothing. */
export function AnalyticsBeacon() {
  // Next patches history.pushState and replaceState, so the pathname follows the app's own view switching, Back and
  // Forward, and the rewrite of an old #view address, without any polling. Query-only changes keep the same pathname.
  const pathname = usePathname();
  useReportWebVitals(reportVital);

  useEffect(() => {
    try { trackPage(); } catch { /* analytics never breaks the page */ }
  }, [pathname]);

  useEffect(() => {
    const origin = window.location.origin;
    const report = (raw: Parameters<typeof errorEvent>[0]) => {
      try {
        const event = errorEvent(raw, currentPage(), origin, errors);
        if (event) queue.add(event);
      } catch { /* analytics never breaks the page */ }
    };
    const onError = (event: ErrorEvent) => report({ kind: 'error', message: event.message || '', filename: event.filename, line: event.lineno, column: event.colno });
    const onRejection = (event: PromiseRejectionEvent) => report({ kind: 'rejection', ...rejectionReason(event.reason) });
    const onInstalled = () => { queue.add({ t: 'install' }); queue.flush(); };
    const onHidden = () => { if (document.visibilityState === 'hidden') queue.flush(); };
    const onPageHide = () => queue.flush();
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, []);

  return null;
}
