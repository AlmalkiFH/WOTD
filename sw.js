// WOTD service worker: works offline after the first visit, and shows the daily alert.
// words.json and pages are network-first (so new batches of words appear); assets are cache-first, refreshed in the background.
const CACHE = 'wotd-v1';
const CORE = ['./', './index.html', './assets/style.css?v=1', './assets/app.js?v=1', './words.json', './manifest.webmanifest',
  './assets/fonts/eb-garamond.woff2', './assets/fonts/eb-garamond-italic.woff2', './assets/fonts/eb-garamond-latin-ext.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('wotd-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (!new URL(req.url).pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  const fresh = req.mode === 'navigate' || req.url.includes('.json');
  if (fresh) {
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return r;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html'))));
  } else {
    e.respondWith(caches.match(req).then(hit => {
      const net = fetch(req).then(r => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return r;
      }).catch(() => hit);
      return hit || net;
    }));
  }
});

// Daily alert: title = the word, body = its meaning. Tapping opens today's entry.
// After showing it, the phone sends a receipt so the alert service can confirm delivery.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data && e.data.text() }; }
  const shown = self.registration.showNotification(d.title || 'WOTD', {
    body: d.body || 'Your word for today is ready.', icon: 'assets/icon-192.png', badge: 'assets/icon-192.png',
    tag: d.day ? 'wotd-' + d.day : 'wotd', data: { url: d.url || './#/today' },
  });
  const receipt = shown.then(() => d.ack && d.day ? self.registration.pushManager.getSubscription() : null)
    .then(s => s && fetch(d.ack, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: s.endpoint, day: d.day }) }))
    .catch(() => {});
  e.waitUntil(Promise.all([shown, receipt]));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || './#/today', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if ('focus' in w) { if (w.navigate) w.navigate(url); return w.focus(); }
    return clients.openWindow(url);
  }));
});
