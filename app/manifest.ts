import type { MetadataRoute } from 'next';

/* Makes Seva installable from the browser ("Add to Home screen") on Android, backlog C4.
   Placeholder icon until the real brand (D2). No service worker yet: the app needs a connection
   to be useful, and an offline cache that serves stale errand states would be worse than none. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Seva — errands done by trusted people nearby',
    short_name: 'Seva',
    description: 'Post an errand; a verified runner nearby picks it up. Pay them directly by UPI.',
    start_url: '/',
    display: 'standalone',
    background_color: '#0d0d0d',
    theme_color: '#0d0d0d',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
