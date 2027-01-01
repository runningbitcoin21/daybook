// Service Worker: App-Hülle offline verfügbar halten.
// Regeln: Sync-API immer ans Netz (frische Daten bzw. Fehler), Hülle aus dem
// Cache, sobald das Netz fehlt. HTML network-first, damit neue Builds ankommen.
const SHELL = 'daybook-shell-v10';
const SHELL_FILES = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-180.png', '/icon-maskable-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(SHELL_FILES))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/sync/')) return;
  // Next-Kanal (/next/): nie in den Stable-SW-Cache mischen (eigene Assets/Hashes, sonst schwarzer Screen).
  if (url.pathname === '/next' || url.pathname.startsWith('/next/')) return;

  const isNavigation = req.mode === 'navigate';
  const isAsset = url.pathname.startsWith('/assets/');

  if (isAsset) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            // Nur echte 200er cachen — 404/HTML-Fehlantworten nicht festhalten.
            // CSS mitcachen: HTML + JS + CSS müssen als Tripel zusammenpassen.
            const ct = res.headers.get('content-type') ?? '';
            if (res.ok && (ct.includes('javascript') || ct.includes('text/css'))) {
              const copy = res.clone();
              void caches.open(SHELL).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  e.respondWith(
    // Navigation immer frisch vom Server (kein HTTP-Cache-Altbau).
    fetch(req, isNavigation ? { cache: 'no-store' } : undefined)
      .then((res) => {
        if (res.ok && (isNavigation || SHELL_FILES.includes(url.pathname))) {
          const copy = res.clone();
          void caches.open(SHELL).then((c) => c.put(isNavigation ? '/index.html' : req, copy));
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(isNavigation ? '/index.html' : req, { ignoreSearch: true });
        if (hit) return hit;
        throw new Error('offline');
      }),
  );
});

// Erinnerungen: Push zeigt eine Meldung, Tippen öffnet die App.
self.addEventListener('push', (event) => {
  void caches.open('push-log').then((c) => c.put('/push-hit', new Response(String(Date.now()))));
  let data = {};
  try {
    data = event.data ? event.data.json() : data;
  } catch {
    /* Text-Payload */
  }
  event.waitUntil(
    (async () => {
      let title = data.title || '';
      let body = data.body || '';
      if (data.id && !title) {
        try {
          const c = await caches.open('daybook-reminders');
          const hit = await c.match(`/__reminder/${encodeURIComponent(data.id)}`);
          if (hit) {
            const meta = await hit.json();
            title = meta.title || '';
          }
        } catch { /* fall through */ }
      }
      await self.registration.showNotification(title || 'Aufgabe fällig', {
        body: body || (title ? '' : 'Erinnerung'),
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: data.id || 'daybook',
        data: { url: '/?pane=tasks' },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const hit = list.find((c) => c.url.includes(location.origin));
      if (hit) {
        hit.focus();
        hit.navigate(url);
        return undefined;
      }
      return self.clients.openWindow(url);
    }),
  );
});
