// Al-Islaam Admin PWA service worker (admin.alislaam.app only).
// Network passthrough, no caching: admin screens must never go stale.
// Its only job is installability (fetch handler) + standalone launch.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});
