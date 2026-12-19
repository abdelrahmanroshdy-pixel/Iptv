// أجندة الخليل — service worker: offline app shell, API fallback, push notifications.
// Change VERSION whenever you change any app file, so phones pick up the new version.
const VERSION = 'v1';
const SHELL_CACHE = 'khalil-shell-' + VERSION;
const DATA_CACHE = 'khalil-data';
const SHELL = [
  '/', '/app.css', '/app.js', '/manifest.webmanifest',
  '/fonts/tajawal-500.woff2', '/fonts/tajawal-800.woff2',
  '/icons/icon-192.png', '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // weather etc. go straight to the network

  // Data: network first, the last copy when offline.
  if (url.pathname === '/api/entries') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(DATA_CACHE).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req).then((m) => m || new Response('{"entries":[],"offline":true}', { headers: { 'content-type': 'application/json' } })))
    );
    return;
  }
  if (url.pathname.startsWith('/api/')) return;

  // App shell: cache first. Every page address opens the same app.
  if (req.mode === 'navigate') {
    e.respondWith(caches.match('/').then((m) => m || fetch(req)));
    return;
  }
  e.respondWith(
    caches.match(req).then((m) => m || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(SHELL_CACHE).then((c) => c.put(req, copy)); }
      return res;
    }))
  );
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'أجندة الخليل', {
    body: d.body || '',
    icon: '/icons/icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: d.tag,
    data: { url: d.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) { c.postMessage({ open: url }); return c.focus(); }
      }
      return self.clients.openWindow(url);
    })
  );
});
