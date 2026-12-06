// Resturant - Hub Service Worker — Lock-Screen Kitchen Push Alerts + PWA Installability
const CACHE_NAME = 'resturant-hub-v1';
const APP_SHELL_ASSETS = [
  '/manifest.webmanifest',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

// Network-first fetch handler so live API/SSE calls are never stale, while assets stay available offline
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (APP_SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req)),
    );
  }
});

// OS-level lock-screen push notification handler (fires even when screen is off or browser is closed)
self.addEventListener('push', (event) => {
  let payload = {
    title: 'New Kitchen Order — Resturant - Hub',
    body: 'A guest just placed a new order.',
    tag: 'kitchen-order',
    url: '/dashboard?tab=kds',
    requireInteraction: true,
    vibrate: [300, 120, 300, 120, 450],
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: payload.tag || 'kitchen-order',
        renotify: true,
        silent: false,
        requireInteraction: payload.requireInteraction !== false,
        vibrate: Array.isArray(payload.vibrate) ? payload.vibrate : [300, 120, 300, 120, 450],
        data: {
          url: payload.url || '/dashboard?tab=kds',
          orderId: payload.orderId || null,
        },
        actions: [
          { action: 'open-kds', title: 'Open Kitchen Orders' },
        ],
      }),
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((windowClients) => {
          for (const client of windowClients) {
            client.postMessage({ type: 'KITCHEN_ORDER_PUSH', payload });
          }
        })
        .catch(() => undefined),
    ]),
  );
});

// Tap notification on lock screen -> focus existing tab or open Kitchen Orders directly
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/dashboard?tab=kds';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client && !client.url.includes('tab=kds')) {
            return client.navigate(targetUrl).catch(() => client);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
