// Minimaler Service Worker: nur da, damit die App installierbar bleibt.
// Alles geht ans Netz; HTML network-first, damit neue Builds sofort kommen.
self.addEventListener('install', (e) => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/sync/')) return;

  e.respondWith(
    fetch(req)
      .then((res) => res)
      .catch(async () => {
        const cache = await caches.open('daybook-shell');
        const hit = await cache.match(req, { ignoreSearch: true });
        if (hit) return hit;
        throw new Error('offline');
      }),
  );
});
