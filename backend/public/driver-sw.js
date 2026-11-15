// App-shell cache only. The API is never cached, so the driver always sees
// current data when there is a connection, and never sees stale data when there is.
const SHELL = 'df-driver-shell-v1';
const ASSETS = ['/api/driver-app', '/api/driver-icon-192.png', '/api/driver-icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  // Drop older shells so a deploy does not leave two versions live.
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== SHELL).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // API calls always go to the network. No offline queueing of photos yet.
  if (url.pathname.startsWith('/api/')) return;
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request).then(r => r ?? caches.match('/api/driver-app')))
  );
});
