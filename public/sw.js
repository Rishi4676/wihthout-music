// App-shell-only service worker for PWA installability.
// IMPORTANT: Never caches audio streams, signed playback URLs, or private API responses.
const SHELL_CACHE = 'without-shell-v25';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        cache.addAll([
          '/favicon.svg',
          '/icon-192.png',
          '/icon-512.png',
          '/default-cover-512.png',
          '/manifest.webmanifest',
        ])
      )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Strictly skip cross-origin requests (Backblaze B2 / R2 audio, Firebase, Worker API)
  if (url.origin !== self.location.origin) return;
  // Never intercept Range requests or version.json (always fetch latest update metadata live)
  if (req.headers.has('range') || url.pathname === '/version.json') return;

  // Network-first for HTML navigations so users always get fresh deployments,
  // with a cached shell fallback if launched briefly offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            void caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Cache-first only for static app icons/manifest/default cover
  if (
    url.pathname === '/favicon.svg' ||
    url.pathname === '/icon-192.png' ||
    url.pathname === '/icon-512.png' ||
    url.pathname === '/default-cover-512.png' ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req))
    );
  }
});

// Focus or reopen WITHOUT when the user taps a background/reminder notification
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('/');
    })
  );
});
