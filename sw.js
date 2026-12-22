// Aptly service worker: works offline after the first visit, and shows the daily alert.
// - Pages and the .json files (words.json is the index) come from the site, so new words appear at once. If the site
//   fails, or takes more than a few seconds on a weak signal, the saved copy is used and refreshed in the background.
// - Full entries (entries/<id>.json?h=<hash>) never change under the same hash, so the saved copy comes first. They have
//   a cache of their own that updates of the app leave alone, so words you have opened stay readable offline.
// - The app's own files carry a version (?v=) and are cached with it.
// The alert names YOUR word: the push only wakes the phone, and the word is chosen here with the same code the page uses
// (assets/pick.js), from the level and history on this phone.
importScripts('assets/pick.js?v=25');

const CACHE = 'wotd-v25', ENTRIES = 'wotd-entries';
const CORE = ['./', './index.html', './assets/style.css?v=25', './assets/app.js?v=25', './assets/pick.js?v=25', './assets/sync.js?v=25', './words.json',
  './calibration.json', './manifest.webmanifest', './push/deployed.json',
  './assets/fonts/eb-garamond.woff2', './assets/fonts/eb-garamond-italic.woff2', './assets/fonts/eb-garamond-latin-ext.woff2',
  './assets/fonts/eb-garamond-greek.woff2'];                     // Greek: the θ of the pronunciations
const SLOW = 4000;                              // ms to wait for the site before showing the saved copy

self.addEventListener('install', e => {
  // no-cache: ask the site whether each file changed, instead of trusting the browser's 10-minute copy of the last version
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const entries = await caches.open(ENTRIES);
    for (const name of await caches.keys()) {
      if (!name.startsWith('wotd-') || name === CACHE || name === ENTRIES) continue;
      const old = await caches.open(name);      // up to version 24, opened words were kept with the app's files: move them
      for (const req of await old.keys()) if (isEntry(new URL(req.url))) await entries.put(req, await old.match(req));
      await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

const isEntry = url => url.pathname.includes('/entries/');
const save = async (req, r) => { const copy = r.clone(); await (await caches.open(CACHE)).put(req, copy); };
const saved = async req => (await caches.open(CACHE)).match(req, { ignoreSearch: true });

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  if (isEntry(url)) { e.respondWith(entry(req)); return; }
  if (req.mode === 'navigate' || url.pathname.endsWith('.json')) {
    // GitHub Pages lets browsers keep files for 10 minutes: no-cache asks the site every time, so updates show at once
    const net = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(req, { cache: 'no-cache' });
    e.waitUntil(net.then(r => (r.ok ? save(req, r) : null)).catch(() => {}));
    e.respondWith(siteFirst(net, () => saved(req).then(r => r || (req.mode === 'navigate' ? saved('./index.html') : undefined)), SLOW));
    return;
  }
  e.respondWith(caches.match(req).then(hit => {
    if (hit && (url.searchParams.has('v') || url.pathname.endsWith('.woff2'))) return hit;      // never changes under this name
    const net = fetch(req);
    e.waitUntil(net.then(r => (r.ok ? save(req, r) : null)).catch(() => {}));
    return hit || net;
  }));
});

// the site's answer, or the saved copy when the site is unreachable, answers with an error, or takes too long
function siteFirst(net, copy, ms) {
  return new Promise((res, rej) => {
    const timer = setTimeout(() => copy().then(r => { if (r) res(r); }).catch(() => {}), ms);
    net.then(async r => { clearTimeout(timer); res(r.ok ? r : (await copy()) || r); })
      .catch(async err => { clearTimeout(timer); const r = await copy().catch(() => null); if (r) res(r); else rej(err); });
  });
}

// a word's full entry: the saved copy, else the site's; offline, an earlier version of the entry if there is one
async function entry(req) {
  const c = await caches.open(ENTRIES), hit = await c.match(req);
  if (hit) return hit;
  let r = null, err = null;
  try { r = await fetch(req); } catch (x) { err = x; }
  if (r && r.ok) {
    const copy = r.clone();
    await c.delete(req, { ignoreSearch: true }); await c.put(req, copy);
    return r;
  }
  const before = await c.match(req, { ignoreSearch: true });
  if (before) return before;
  if (r) return r;
  throw err;
}

// The word list: fresh from the site if reachable (new words may have landed), otherwise the saved copy.
function wordsJson() {
  const net = fetch('./words.json', { cache: 'no-cache' });
  return siteFirst(net, () => saved('./words.json'), 8000).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
}

// Daily alert: title = your word, body = its meaning. Tapping opens today's entry.
// After showing it, the phone sends a receipt so the alert service can confirm delivery.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = {}; }
  const daily = !!d.day;                        // the test alert has no day and is shown as sent
  const shown = (daily ? wordsJson().then(words => WOTD.todayPick(words).then(rec => {
    const line = words.entries.find(x => x.id === rec.id), entryView = WOTD.view(line, rec.region);   // British if set
    if (!entryView) throw new Error('unknown entry');
    // fetch today's full entry now, so tapping the alert opens it even with a weak signal
    e.waitUntil(entry(new Request('./entries/' + encodeURIComponent(line.id) + '.json?h=' + (line.h || ''))).catch(() => {}));
    return { title: entryView.term, body: entryView.meaning };
  })).catch(() => ({ title: 'Aptly', body: 'Your word for today is ready.' })) : Promise.resolve({ title: d.title || 'Aptly', body: d.body || '' }))
    .then(n => self.registration.showNotification(n.title, {
      body: n.body, icon: 'assets/icon-192.png', badge: 'assets/icon-192.png',
      tag: daily ? 'wotd-' + d.day : 'wotd-test', data: { url: d.url || './#/today' },
    }));
  const receipt = shown.then(() => d.ack && d.day ? self.registration.pushManager.getSubscription() : null)
    .then(s => s && post(d.ack, { endpoint: s.endpoint, day: d.day }))
    .catch(() => {});
  e.waitUntil(Promise.all([shown, receipt]));
});
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// The browser replaced this phone's push address: tell the alert service, or the alerts would quietly stop.
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    const r = await siteFirst(fetch('./push/deployed.json', { cache: 'no-cache' }), () => saved('./push/deployed.json'), 8000), at = await r.json();
    const sub = e.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: at.vapid_public });
    await post(at.worker_url + '/subscribe', sub.toJSON());
    if (e.oldSubscription && e.oldSubscription.endpoint !== sub.endpoint) await post(at.worker_url + '/unsubscribe', { endpoint: e.oldSubscription.endpoint });
  })().catch(() => {}));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data && e.notification.data.url || './#/today', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    // only Aptly's own windows: another app on the same address (almalkifh.github.io) must not be the one that opens
    for (const w of ws) if (w.url.startsWith(self.registration.scope) && 'focus' in w) { if (w.navigate) w.navigate(url).catch(() => {}); return w.focus(); }
    return clients.openWindow(url);
  }));
});
