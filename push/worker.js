// WOTD alert service (Cloudflare Worker, ES module). Copied from the ChE Mētis alert worker and kept separate from it,
// with its own subscriber list (KV) and its own push keys, so neither can affect the other.
// Bindings: KV namespace SUBS; secrets VAPID_PUBLIC, VAPID_PRIVATE (base64url raw keys), VAPID_SUBJECT;
// vars SITE (https://almalkifh.github.io/WOTD) and ALERTS_URL (this worker's own address, for delivery receipts).
// Cron: every 5 min from 09:30 to 09:55 UTC (12:30–12:55 Riyadh). The first run of the day sends; later runs finish
// any remaining batches, or retry if the site could not be read.
//   POST /subscribe    body = PushSubscription JSON          -> stores it
//   POST /unsubscribe  body = { endpoint }                   -> removes it
//   POST /ack          body = { endpoint, day }              -> the phone's receipt: the alert reached it
//   POST /test         body = { endpoint }                   -> a test alert to that phone (once per 5 min)
//   POST /rate         body = { client, id, rating }         -> too easy / just right / too obscure, per entry
//   POST /profile      body = { client, theta, region, ... } -> your level, variety of English, requests and history,
//                                                              so the daily top-up writes new words for you
//   POST /pickstate    body = { client, region, history, profile } -> what this phone's daily pick is made from
//   GET  /pickstate?c= -> that, for the Aptly Home Screen widget, which runs the same pickFor and shows the same word
//   GET  /reader       -> the most recent profile only, compact (read by the daily top-up)
//   GET  /levels       -> readers per level band, last 30 days, counts only (the daily top-up writes where readers are)
//   GET  /status       -> subscribers, last day sent, delivery receipts, ratings
// Only push-service hosts are accepted as endpoints, so the list cannot be abused to send requests elsewhere.

const ALLOWED_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.notify\.windows\.com$/,
  /^updates\.push\.services\.mozilla\.com$/, /\.push\.services\.mozilla\.com$/];

const enc = new TextEncoder();
const b64u = {
  enc(buf) { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(str) { str = str.replace(/-/g, '+').replace(/_/g, '/'); while (str.length % 4) str += '=';
    return Uint8Array.from(atob(str), c => c.charCodeAt(0)); },
};
const concat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
async function hkdf(salt, ikm, info, len) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, len);
}

// RFC 8291 (aes128gcm) payload encryption
export async function encryptPayload(sub, payload) {
  const uaPub = b64u.dec(sub.keys.p256dh), auth = b64u.dec(sub.keys.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(auth, ecdh, concat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(enc.encode(payload), new Uint8Array([2]));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const rs = new Uint8Array([0, 0, 16, 0]);                 // record size 4096
  return concat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

// RFC 8292 VAPID JWT (ES256)
export async function vapidAuth(endpoint, env) {
  const aud = new URL(endpoint).origin;
  const pub = b64u.dec(env.VAPID_PUBLIC);
  const jwk = { kty: 'EC', crv: 'P-256', d: env.VAPID_PRIVATE, x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33, 65)) };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u.enc(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u.enc(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u.enc(sig)}, k=${env.VAPID_PUBLIC}`;
}

// Free-plan budget: one invocation may make ~50 outgoing requests, so each run sends to at most BATCH phones
// and the next run continues from a saved cursor.
const BATCH = 25;
const topicFor = label => b64u.enc(enc.encode(label)).slice(0, 32);   // Apple rejects a Topic that isn't base64url

async function sendOne(sub, payload, env, auth, label = 'wotd') {
  const body = await encryptPayload(sub, payload);
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
      TTL: '43200', Urgency: 'normal', Topic: topicFor(label) },
    body,
  });
}

const keyFor = async endpoint => 'sub:' + b64u.enc(await crypto.subtle.digest('SHA-256', enc.encode(endpoint))).slice(0, 32);

async function sendBatch(env, job) {
  const page = await env.SUBS.list({ prefix: 'sub:', limit: BATCH, cursor: job.cursor || undefined });
  const auths = {};
  let sent = 0, removed = 0;
  for (const k of page.keys) {
    const sub = k.metadata; if (!sub || !sub.endpoint) continue;
    try {
      const aud = new URL(sub.endpoint).origin;
      auths[aud] = auths[aud] || await vapidAuth(sub.endpoint, env);
      const r = await sendOne(sub, job.payload, env, auths[aud], `wotd-${job.day}`);
      job.codes = job.codes || {}; job.codes[r.status] = (job.codes[r.status] || 0) + 1;
      if (!r.ok && !job.err) job.err = (r.status + ' ' + (await r.text()).slice(0, 200));
      if (r.status === 404 || r.status === 410) { (job.dead = job.dead || []).push(k.name); removed++; }
      else if (r.ok) sent++;
    } catch (e) { job.err = job.err || ('exception ' + String(e).slice(0, 200)); }
  }
  job.sent = (job.sent || 0) + sent; job.removed = (job.removed || 0) + removed;
  if (page.list_complete) {
    for (const name of job.dead || []) await env.SUBS.delete(name);
    const rep = { day: job.day, term: job.term, at: new Date().toISOString(), sent: job.sent, removed: job.removed, codes: job.codes || {}, err: job.err || null };
    await env.SUBS.put('lastsend', JSON.stringify(rep));
    await env.SUBS.delete('job'); return { done: true, ...rep };
  }
  job.cursor = page.cursor; await env.SUBS.put('job', JSON.stringify(job));
  return { done: false, sent: job.sent };
}

// Riyadh has no daylight saving: its date is UTC + 3 h.
export const riyadhDate = (now = Date.now()) => new Date(now + 3 * 3600e3).toISOString().slice(0, 10);
export function dayNumber(start, date) {
  const ms = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.floor((ms(date) - ms(start)) / 864e5) + 1;
}
export function entryFor(words, n) { const N = words.entries.length; return words.entries[((n - 1) % N + N) % N]; }
export function alertFor(e, n, env) {
  return { title: e.term, body: e.meaning, url: `${env.SITE}/#/today`, day: n, ack: env.ALERTS_URL ? `${env.ALERTS_URL}/ack` : undefined };
}

async function tick(env, now = Date.now()) {
  const pending = await env.SUBS.get('job', 'json');
  if (pending) return sendBatch(env, pending);                        // finish today's batches first
  const r = await fetch(`${env.SITE}/words.json?t=${now}`, { cf: { cacheTtl: 0 } });
  if (!r.ok) return { error: `site ${r.status}` };                    // not claimed: the next run retries
  const words = await r.json();
  const n = dayNumber(words.start, riyadhDate(now));
  if (n < 1) return { before_start: words.start };
  const last = Number(await env.SUBS.get('lastday') || 0);
  if (n <= last) return { already_sent: last };
  const e = entryFor(words, n);
  await env.SUBS.put('lastday', String(n));                            // claim the day before sending, so it is sent once
  return sendBatch(env, { day: n, term: e.term, cursor: null, sent: 0, removed: 0, payload: JSON.stringify(alertFor(e, n, env)) });
}

const cors = env => ({ 'Access-Control-Allow-Origin': new URL(env.SITE).origin, 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', 'Content-Type': 'application/json' });
const json = (env, obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: cors(env) });

async function listAll(env, prefix) {
  const out = []; let cursor;
  do { const p = await env.SUBS.list({ prefix, cursor }); out.push(...p.keys); cursor = p.list_complete ? null : p.cursor; } while (cursor);
  return out;
}

export { tick };
export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
    if (req.method === 'GET' && pathname === '/status') {
      const subs = await listAll(env, 'sub:');
      const lastday = Number(await env.SUBS.get('lastday') || 0);
      const acks = (await listAll(env, `ack:${lastday}:`)).map(k => k.metadata && k.metadata.at).sort();
      const ratings = {};
      for (const k of await listAll(env, 'rate:')) {
        const id = k.name.split(':')[1], r = k.metadata && k.metadata.r; if (!r) continue;
        ratings[id] = ratings[id] || { easy: 0, right: 0, obscure: 0 }; ratings[id][r] = (ratings[id][r] || 0) + 1;
      }
      const profiles = [];
      for (const k of await listAll(env, 'profile:')) { const p = await env.SUBS.get(k.name, 'json'); if (p) profiles.push(p); }
      profiles.sort((a, b) => (a.received < b.received ? 1 : -1));
      return json(env, { subscribers: subs.length, lastday, sending: !!(await env.SUBS.get('job')), lastsend: await env.SUBS.get('lastsend', 'json'),
        delivery: { day: lastday, received: acks.length, first_received: acks[0] || null, last_received: acks[acks.length - 1] || null },
        ratings, profiles });
    }
    if (req.method === 'GET' && pathname === '/levels') {
      // how many readers sit at each level band (where their daily words come from), active in the last 30 days.
      // Counts only: the daily writer shares out its writing by these, so the list grows where readers are.
      const since = new Date(Date.now() - 30 * 864e5).toISOString(), bands = {};
      let readers = 0;
      for (const k of await listAll(env, 'profile:')) {
        const p = await env.SUBS.get(k.name, 'json');
        if (!p || !(p.received >= since) || typeof p.theta !== 'number') continue;
        const b = String(Math.max(1, Math.min(7, Math.round(p.theta + 0.5))));
        bands[b] = (bands[b] || 0) + 1; readers++;
      }
      return json(env, { readers, since, bands });
    }
    if (req.method === 'GET' && pathname === '/reader') {
      let best = null;
      for (const k of await listAll(env, 'profile:')) { const p = await env.SUBS.get(k.name, 'json'); if (p && (!best || p.received > best.received)) best = p; }
      if (!best) return json(env, { reader: null });
      const { answers, unknownWords, usedWords, ...compact } = best;
      return json(env, { reader: compact });
    }
    if (req.method === 'GET' && pathname === '/pickstate') {
      // the inputs of one phone's daily pick (pick.js pickFor), read by the Aptly Home Screen widget, which runs the
      // same pickFor on them and so shows the same word. Found only by the phone's random client code.
      const c = new URL(req.url).searchParams.get('c') || '';
      if (!/^[a-z0-9]{8,40}$/.test(c)) return json(env, { error: 'bad request' }, 400);
      return json(env, { state: await env.SUBS.get(`pickstate:${c}`, 'json') });
    }
    if (req.method !== 'POST') return json(env, { error: 'not found' }, 404);
    let body; try { body = await req.json(); } catch { return json(env, { error: 'bad json' }, 400); }
    if (pathname === '/profile') {
      const b = body || {}, words = a => (Array.isArray(a) ? a : []).filter(w => /^[a-z' -]{1,40}$/i.test(String(w))).slice(0, 25);
      const ids = (a, n = 300) => (Array.isArray(a) ? a : []).filter(x => /^[a-z0-9-]{1,60}$/.test(String(x))).slice(-n);
      if (!/^[a-z0-9]{8,40}$/.test(String(b.client)) || typeof b.edge !== 'number' || b.edge < -2 || b.edge > 7) return json(env, { error: 'bad request' }, 400);
      const p = {   // no client id is stored in the value, so /status (and the repo copy of it) carries no identifier
        received: new Date().toISOString(), taken: String(b.at || '').slice(0, 30), edge: Math.round(b.edge * 100) / 100,
        shift: Math.max(-2, Math.min(2, Number(b.shift) || 0)), window: (Array.isArray(b.window) ? b.window : []).slice(0, 2).map(Number),
        fakesClaimed: Math.max(0, Math.min(2, Number(b.fakesClaimed) || 0)),
        theta: Math.round(Math.max(-2, Math.min(7, Number.isFinite(Number(b.theta)) ? Number(b.theta) : b.edge)) * 100) / 100, sigma: Math.round((Number(b.sigma) || 0.6) * 100) / 100,
        ratings: Math.max(0, Math.min(100000, Number(b.ratings) || 0)), region: b.region === 'uk' ? 'uk' : 'us',
        requests: words(b.requests), skipped: ids(b.skipped), usedIt: ids(b.usedIt), seen: ids(b.seen, 1000),
        targetWords: words(b.targetWords), unknownWords: words(b.unknownWords), usedWords: words(b.usedWords),
        answers: (Array.isArray(b.answers) ? b.answers : []).slice(0, 20).map(x => ({ w: String(x.w).slice(0, 40), band: Number.isFinite(Number(x.band)) && x.band !== null ? Number(x.band) : null, a: String(x.a).slice(0, 10), fake: !!x.fake })),
      };
      await env.SUBS.put(`profile:${b.client}`, JSON.stringify(p));
      return json(env, { ok: true });
    }
    if (pathname === '/pickstate') {
      // kept exactly as pickFor reads it: `at` seeds the draw, so it is stored as sent
      const b = body || {}, p = b.profile, slug = x => /^[a-z0-9-]{1,60}$/.test(String(x));
      if (!/^[a-z0-9]{8,40}$/.test(String(b.client))) return json(env, { error: 'bad request' }, 400);
      const ids = (a, n) => (Array.isArray(a) ? a : []).map(String).filter(slug).slice(-n);
      const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
      const history = (Array.isArray(b.history) ? b.history : [])
        .filter(h => h && /^\d{4}-\d{2}-\d{2}$/.test(String(h.date)) && slug(h.id)).map(h => ({ date: String(h.date), id: String(h.id) })).slice(-3000);
      const profile = p && typeof p === 'object' ? {
        at: p.at == null ? null : String(p.at).slice(0, 40), theta: num(p.theta), edge: num(p.edge), shift: num(p.shift),
        used: ids(p.used, 1000), skipped: ids(p.skipped, 3000), targets: ids(p.targets, 1000),
        requests: (Array.isArray(p.requests) ? p.requests : []).slice(0, 50)
          .map(r => ({ term: String(r && typeof r === 'object' ? r.term : r).slice(0, 60) })).filter(r => /^[a-z' -]{1,60}$/i.test(r.term)),
      } : null;
      await env.SUBS.put(`pickstate:${b.client}`, JSON.stringify({ received: new Date().toISOString(), region: b.region === 'uk' ? 'uk' : 'us', history, profile }));
      return json(env, { ok: true });
    }
    // ---- Sync: lightweight cloud state so multiple devices share one experience ----
    // POST /sync/link  { client }         -> returns { syncId } (creates or retrieves the sync code for this client)
    // POST /sync/push  { syncId, state }  -> uploads the full app state
    // GET  /sync/pull?id=XXXXXX           -> downloads the latest state
    // POST /sync/join  { syncId, client } -> links another device to the same syncId
    if (req.method === 'GET' && pathname === '/sync/pull') {
      const id = new URL(req.url).searchParams.get('id');
      if (!id || !/^[A-Z0-9]{6}$/.test(id)) return json(env, { error: 'bad sync id' }, 400);
      const state = await env.SUBS.get(`sync:${id}`, 'json');
      if (!state) return json(env, { error: 'not found' }, 404);
      return json(env, { ok: true, state });
    }
    if (pathname === '/sync/link') {
      const { client } = body || {};
      if (!/^[a-z0-9]{8,40}$/.test(String(client))) return json(env, { error: 'bad client' }, 400);
      // Check if this client already has a sync id
      let syncId = await env.SUBS.get(`syncmap:${client}`);
      if (syncId) return json(env, { ok: true, syncId });
      // Generate a new 6-char code
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I to avoid confusion
      for (let attempt = 0; attempt < 10; attempt++) {
        syncId = '';
        const bytes = crypto.getRandomValues(new Uint8Array(6));
        for (let i = 0; i < 6; i++) syncId += chars[bytes[i] % chars.length];
        if (!(await env.SUBS.get(`sync:${syncId}`))) break; // unique
      }
      await env.SUBS.put(`syncmap:${client}`, syncId);
      await env.SUBS.put(`sync:${syncId}`, JSON.stringify({ updated: new Date().toISOString() }));
      return json(env, { ok: true, syncId, created: true });
    }
    if (pathname === '/sync/join') {
      const { syncId, client } = body || {};
      if (!/^[A-Z0-9]{6}$/.test(String(syncId))) return json(env, { error: 'bad sync id' }, 400);
      if (!/^[a-z0-9]{8,40}$/.test(String(client))) return json(env, { error: 'bad client' }, 400);
      const existing = await env.SUBS.get(`sync:${syncId}`);
      if (!existing) return json(env, { error: 'sync id not found' }, 404);
      await env.SUBS.put(`syncmap:${client}`, syncId);
      return json(env, { ok: true, syncId });
    }
    if (pathname === '/sync/push') {
      const { syncId, state } = body || {};
      if (!/^[A-Z0-9]{6}$/.test(String(syncId))) return json(env, { error: 'bad sync id' }, 400);
      if (!state || typeof state !== 'object') return json(env, { error: 'bad state' }, 400);
      // Size guard: max ~256 KB
      const blob = JSON.stringify({ ...state, updated: new Date().toISOString() });
      if (blob.length > 262144) return json(env, { error: 'state too large' }, 400);
      await env.SUBS.put(`sync:${syncId}`, blob);
      return json(env, { ok: true, updated: new Date().toISOString() });
    }
    if (pathname === '/rate') {
      const { client, id, rating } = body || {};
      if (!/^[a-z0-9]{8,40}$/.test(String(client)) || !/^[a-z0-9-]{1,60}$/.test(String(id))) return json(env, { error: 'bad request' }, 400);
      const k = `rate:${id}:${client}`;
      if (rating === 'none') { await env.SUBS.delete(k); return json(env, { ok: true }); }
      if (!['easy', 'right', 'obscure'].includes(rating)) return json(env, { error: 'bad rating' }, 400);
      await env.SUBS.put(k, '1', { metadata: { r: rating, at: new Date().toISOString() } });
      return json(env, { ok: true });
    }
    let host; try { host = new URL(body.endpoint).hostname; } catch { return json(env, { error: 'bad endpoint' }, 400); }
    if (!ALLOWED_HOSTS.some(rx => rx.test(host))) return json(env, { error: 'endpoint not allowed' }, 400);
    const k = await keyFor(body.endpoint);
    if (pathname === '/subscribe') {
      if (!body.keys || !body.keys.p256dh || !body.keys.auth) return json(env, { error: 'missing keys' }, 400);
      const sub = { endpoint: body.endpoint, keys: { p256dh: body.keys.p256dh, auth: body.keys.auth } };
      if (JSON.stringify(sub).length > 1000) return json(env, { error: 'too large' }, 400);
      await env.SUBS.put(k, '1', { metadata: sub });
      return json(env, { ok: true });
    }
    if (pathname === '/unsubscribe') { await env.SUBS.delete(k); return json(env, { ok: true }); }
    if (pathname === '/ack') {
      const day = Number(body.day), max = Number(await env.SUBS.get('lastday') || 0);
      if (!Number.isInteger(day) || day < 1 || day > max) return json(env, { error: 'bad day' }, 400);
      const ak = `ack:${day}:${k}`;
      if (await env.SUBS.get(ak)) return json(env, { ok: true, dup: true });
      if (!(await env.SUBS.getWithMetadata(k)).metadata) return json(env, { error: 'not subscribed' }, 404);
      await env.SUBS.put(ak, '1', { metadata: { at: new Date().toISOString() }, expirationTtl: 60 * 864e2 });
      return json(env, { ok: true });
    }
    if (pathname === '/test') {
      const rec = await env.SUBS.getWithMetadata(k);
      if (!rec.metadata) return json(env, { error: 'not subscribed' }, 404);
      if (await env.SUBS.get('t:' + k)) return json(env, { error: 'wait a few minutes' }, 429);
      await env.SUBS.put('t:' + k, '1', { expirationTtl: 300 });
      const payload = JSON.stringify({ title: 'WOTD', body: 'Test alert: the daily word will arrive like this.', url: env.SITE + '/#/today' });
      const r = await sendOne(rec.metadata, payload, env, await vapidAuth(rec.metadata.endpoint, env), 'wotd-test');
      return json(env, { ok: r.ok, status: r.status }, r.ok ? 200 : 502);
    }
    return json(env, { error: 'not found' }, 404);
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(tick(env)); },
};
