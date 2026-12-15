'use client';

import { usePathname } from 'next/navigation';
import { IN_WEBGFA } from '@/lib/base-path';
import { AnalyticsBeacon } from './analytics-beacon';
import { ModMenu } from './mod-menu';

export function PageExtras() {
  const path = usePathname();
  if (IN_WEBGFA && path === '/toolbar-block') return null;
  return <><AnalyticsBeacon /><ModMenu /></>;
}
