// Aptly service worker: works offline after the first visit, and shows the daily alert.
// words.json (the index) and pages are network-first, so new words appear; full entries (entries/<id>.json?h=<hash>)
// never change under the same hash, so they are cache-first; other assets are cache-first, refreshed in the background.
// The alert names YOUR word: the push only wakes the phone, and the word is chosen here with the same code the page uses
// (assets/pick.js), from your level and history in IndexedDB. Your level never has to leave the phone for this.
importScripts('assets/pick.js?v=21');

const CACHE = 'wotd-v21';
const CORE = ['./', './index.html', './assets/style.css?v=21', './assets/app.js?v=21', './assets/pick.js?v=21', './words.json',
  './calibration.json', './manifest.webmanifest',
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
  const entry = new URL(req.url).pathname.includes('/entries/');
  if (entry) {                                  // a word's full entry: the hash in the URL changes when the entry does
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return r;
    })));
    return;
  }
  const fresh = req.mode === 'navigate' || req.url.includes('.json');
  if (fresh) {
    // ask the server every time (GitHub Pages lets browsers keep pages for 10 minutes), so updates show at once
    const live = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(req, { cache: 'no-cache' });
    e.respondWith(live.then(r => {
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

// The word list: fresh from the site if reachable (a new batch may have landed), otherwise the cached copy.
function wordsJson() {
  return fetch('./words.json', { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .catch(() => caches.match('./words.json', { ignoreSearch: true }).then(r => r ? r.json() : Promise.reject(new Error('no words'))));
}

// Daily alert: title = your word, body = its meaning. Tapping opens today's entry.
// After showing it, the phone sends a receipt so the alert service can confirm delivery.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = {}; }
  const daily = !!d.day;                        // the test alert has no day and is shown as sent
  const shown = (daily ? wordsJson().then(words => WOTD.todayPick(words).then(rec => {
    const line = words.entries.find(x => x.id === rec.id), entry = WOTD.view(line, rec.region);   // British if set
    if (!entry) throw new Error('unknown entry');
    // fetch today's full entry now, so tapping the alert opens it even with a weak signal
    const url = './entries/' + encodeURIComponent(line.id) + '.json?h=' + (line.h || '');
    caches.open(CACHE).then(c => c.match(url).then(hit => hit || fetch(url).then(r => r.ok && c.put(url, r)))).catch(() => {});
    return { title: entry.term, body: entry.meaning };
  })).catch(() => ({ title: 'Aptly', body: 'Your word for today is ready.' })) : Promise.resolve({ title: d.title || 'Aptly', body: d.body || '' }))
    .then(n => self.registration.showNotification(n.title, {
      body: n.body, icon: 'assets/icon-192.png', badge: 'assets/icon-192.png',
      tag: daily ? 'wotd-' + d.day : 'wotd-test', data: { url: d.url || './#/today' },
    }));
  const receipt = shown.then(() => d.ack && d.day ? self.registration.pushManager.getSubscription() : null)
    .then(s => s && fetch(d.ack, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: s.endpoint, day: d.day }) }))
    .catch(() => {});
  // today's word is now in the history: send the pick's inputs, so the Home Screen widget shows the same word
  const state = daily ? shown.then(() => Promise.all([WOTD.kvGet('client'), WOTD.kvGet('workerUrl'), WOTD.kvGet('profile'), WOTD.historyAll(), WOTD.kvGet('settings')]))
    .then(([client, url, profile, history, settings]) => client && url && fetch(url.replace(/\/$/, '') + '/pickstate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(WOTD.pickState(client, profile, history, settings || {})) }))
    .catch(() => {}) : null;
  e.waitUntil(Promise.all([shown, receipt, state]));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || './#/today', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if ('focus' in w) { if (w.navigate) w.navigate(url); return w.focus(); }
    return clients.openWindow(url);
  }));
});
