import type { MetadataRoute } from 'next';
import { IN_WEBGFA, withBase } from '@/lib/base-path';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Quasar',
    short_name: 'Quasar',
    description: 'Your next class and everything you need to do.',
    start_url: withBase('/'),
    // Inside WebGFA (docs/WEBGFA.md) Quasar is a page of WebGFA's site with no offline copy, so it is not offered as an app.
    ...(IN_WEBGFA ? { scope: withBase('/'), display: 'browser' as const } : { display: 'standalone' as const }),
    background_color: '#0b0d12',
    theme_color: '#0b0d12',
    icons: [
      { src: withBase('/brand/icon-192.png'), sizes: '192x192', type: 'image/png' },
      { src: withBase('/brand/icon-512.png'), sizes: '512x512', type: 'image/png' },
      { src: withBase('/brand/icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
