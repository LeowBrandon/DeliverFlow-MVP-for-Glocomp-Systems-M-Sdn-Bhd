// Caches the driver shell so a repeat visit opens without a network round trip.
// API calls are never cached - every delivery must come from the server.
const CACHE = 'deliverflow-pod-v1';
const SHELL = ['/pod-manifest.webmanifest', '/pod-icon-192.png', '/pod-icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Never serve a cached delivery, link check or submission response.
  if (url.pathname.startsWith('/api/pod/') || url.pathname.startsWith('/api/pod-media/')) return;
  if (request.mode === 'navigate') {
    // Offline fallback: show a friendly message rather than the browser error.
    event.respondWith(fetch(request).catch(() => new Response(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<body style="font:16px system-ui;padding:24px;color:#404040">' +
      '<h1 style="color:#007c93">You are offline</h1>' +
      '<p>Reconnect and open the delivery link again.</p>',
      {headers: {'Content-Type': 'text/html'}})));
    return;
  }
  return;
});
