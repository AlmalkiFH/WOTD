// Aptly alert service (Cloudflare Worker "wotd-alerts", ES module). Copied from the ChE Mētis alert worker and kept
// separate from it, with its own subscriber list (KV) and its own push keys, so neither can affect the other.
// Bindings: KV namespace SUBS; rate limits READS and WRITES (wrangler.toml); secrets VAPID_PUBLIC, VAPID_PRIVATE
// (base64url raw keys), VAPID_SUBJECT; vars SITE (https://almalkifh.github.io/WOTD) and ALERTS_URL (this worker's own
// address, for delivery receipts).
// Cron: every 5 min from 09:30 to 09:55 UTC (12:30–12:55 Riyadh). The first run of the day sends; later runs finish
// any remaining batches, or retry if the site could not be read.
//   POST /subscribe        body = PushSubscription JSON      -> stores it
//   POST /unsubscribe      body = { endpoint }               -> removes it
//   POST /ack              body = { endpoint, day }          -> the phone's receipt: the alert reached it
//   POST /test             body = { endpoint }               -> a test alert to that phone (once per 5 min)
//   POST /rate             body = { client, id, rating }     -> too easy / just right / too obscure, per entry
//   GET  /p/<code>         -> a profile: every entry of it (assets/sync.js)
//   POST /p/<code>         body = { entries, meta }          -> merges the entries (the later change of each wins), keeps
//                                                               the level summary, returns the merged profile; an entry it
//                                                               can't take is listed in `ignored`, the rest go in
//   POST /p/<code>/delete  -> deletes the profile; the code then answers 410, so no other device brings it back
//   GET  /reader           -> the last active reader's level, and the words asked for by every reader of the last 60 days,
//                             no codes or history (daily top-up)
//   GET  /levels           -> readers per level band, last 30 days, counts only (the daily top-up writes where readers are)
//   GET  /status           -> subscribers, last day sent, delivery receipts, ratings, counts of profiles (no contents)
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
  const today = riyadhDate(now), last = Number(await env.SUBS.get('lastday') || 0);
  const pending = await env.SUBS.get('job', 'json');
  if (pending && pending.date === today) {                            // finish today's batches first
    if (last < pending.day) await env.SUBS.put('lastday', String(pending.day));
    return sendBatch(env, pending);
  }
  if (pending) await env.SUBS.delete('job');                          // left over from another day: never hold up today's
  const r = await fetch(`${env.SITE}/words.json?t=${now}`, { cf: { cacheTtl: 0 } });
  if (!r.ok) return { error: `site ${r.status}` };                    // not claimed: the next run retries
  const words = await r.json();
  const n = dayNumber(words.start, today);
  if (n < 1) return { before_start: words.start };
  if (n <= last) return { already_sent: last };
  const e = entryFor(words, n);
  const job = { day: n, date: today, term: e.term, cursor: null, sent: 0, removed: 0, payload: JSON.stringify(alertFor(e, n, env)) };
  await env.SUBS.put('job', JSON.stringify(job));                      // saved first: if this run dies, the next one sends it
  await env.SUBS.put('lastday', String(n));                            // the day is claimed, so it is sent once
  return sendBatch(env, job);
}

const cors = env => ({ 'Access-Control-Allow-Origin': new URL(env.SITE).origin, 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
const json = (env, obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: cors(env) });

async function listAll(env, prefix) {
  const out = []; let cursor;
  do { const p = await env.SUBS.list({ prefix, cursor }); out.push(...p.keys); cursor = p.list_complete ? null : p.cursor; } while (cursor);
  return out;
}

// Too many requests from one address? Counted by Cloudflare per minute and per location (limits in wrangler.toml), to
// keep one address from using up the free plan's daily storage writes and lists, or guessing codes.
async function tooMany(env, name, req) {
  if (!env[name]) return false;                                        // not set up (tests)
  const ip = req.headers.get('CF-Connecting-IP') || 'none';
  const key = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;     // an IPv6 home or phone has a whole /64
  try { return !(await env[name].limit({ key })).success; } catch { return false; }
}

// keys of a profile entry (assets/sync.js)
const ENTRY_KEY = /^(level|region|reviewed|h:\d{4}-\d{2}-\d{2}|[frusv]:[a-z0-9-]{1,60}|q:[a-z' -]{1,60})$/;
const ENTRY_MAX = 8192, PROFILE_MAX = 1048576, BODY_MAX = 1200000;
// a time from a phone whose clock runs ahead counts as now, so its changes can't outrank everyone's until then
const entryTime = (t, now) => (t > now + 6e4 ? now : t);
const goodEntry = e => !!e && typeof e === 'object' && typeof e.t === 'number' && Number.isFinite(e.t) && e.t >= 0 &&
  JSON.stringify(e.v === undefined ? null : e.v).length <= ENTRY_MAX;
// the level summary is also kept in the key's metadata (1 KB at most), so counting readers doesn't read every profile
const summary = rec => ({ updated: rec.updated, ...(rec.meta ? { theta: rec.meta.theta, region: rec.meta.region, ratings: rec.meta.ratings, asks: (rec.meta.requests || []).length } : {}) });
// the readers active in the last `days` days, most recent first: their level summary only (withAsks: and the words they asked for)
async function readersSince(env, days, withAsks, keys) {
  const since = new Date(Date.now() - days * 864e5).toISOString(), out = [];
  for (const k of keys || await listAll(env, 'p:')) {
    const m = k.metadata;
    if (!m || m.deleted || !(m.updated >= since)) continue;
    if (m.asks !== undefined && !(withAsks && m.asks)) { out.push({ theta: m.theta, region: m.region, ratings: m.ratings, requests: [], received: m.updated }); continue; }
    const rec = await env.SUBS.get(k.name, 'json');                    // it asked for words, or was saved before the summary was in the metadata
    if (rec && rec.meta) out.push({ theta: rec.meta.theta, region: rec.meta.region, ratings: rec.meta.ratings, requests: rec.meta.requests || [], received: rec.updated });
  }
  return out.sort((a, b) => (a.received < b.received ? 1 : -1));
}

export { tick };
export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) {                                                        // e.g. the storage's daily limit: say so in a form the app can read
      console.error(e); return json(env, { error: 'the service could not finish this; try again later' }, 503);
    }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(tick(env)); },
};

async function handle(req, env) {
  const { pathname } = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
  if (await tooMany(env, req.method === 'POST' ? 'WRITES' : 'READS', req)) return json(env, { error: 'too many requests; try again in a minute' }, 429);
  if (Number(req.headers.get('Content-Length') || 0) > BODY_MAX) return json(env, { error: 'too large' }, 413);
  if (req.method === 'GET' && pathname === '/status') {
    // counts only: no profile, code or word history is listed here
    const subs = await listAll(env, 'sub:');
    const lastday = Number(await env.SUBS.get('lastday') || 0);
    const acks = (await listAll(env, `ack:${lastday}:`)).map(k => k.metadata && k.metadata.at).sort();
    const ratings = {};
    for (const k of await listAll(env, 'rate:')) {
      const id = k.name.split(':')[1], r = k.metadata && k.metadata.r; if (!r) continue;
      ratings[id] = ratings[id] || { easy: 0, right: 0, obscure: 0 }; ratings[id][r] = (ratings[id][r] || 0) + 1;
    }
    const profiles = await listAll(env, 'p:'), readers = await readersSince(env, 30, false, profiles);
    return json(env, { subscribers: subs.length, lastday, sending: !!(await env.SUBS.get('job')), lastsend: await env.SUBS.get('lastsend', 'json'),
      delivery: { day: lastday, received: acks.length, first_received: acks[0] || null, last_received: acks[acks.length - 1] || null },
      ratings, profiles: profiles.filter(k => !(k.metadata && k.metadata.deleted)).length, active_30_days: readers.length });
  }
  if (req.method === 'GET' && pathname === '/levels') {
    // how many readers sit at each level band (where their daily words come from), active in the last 30 days.
    // Counts only: the daily writer shares out its writing by these, so the list grows where readers are.
    const since = new Date(Date.now() - 30 * 864e5).toISOString(), bands = {};
    const readers = (await readersSince(env, 30)).filter(m => typeof m.theta === 'number');
    for (const m of readers) { const b = String(Math.max(1, Math.min(7, Math.round(m.theta + 0.5)))); bands[b] = (bands[b] || 0) + 1; }
    return json(env, { readers: readers.length, since, bands });
  }
  if (req.method === 'GET' && pathname === '/reader') {
    // the last active reader who has a level, and every recent reader's requested words, with no code, no history and
    // no hint of who asked for what (the daily top-up writes them all)
    const readers = await readersSince(env, 3650, true), since = new Date(Date.now() - 60 * 864e5).toISOString();
    const one = readers.find(m => typeof m.theta === 'number') || readers[0];
    const asked = new Map();
    for (const m of readers) if (m.received >= since) for (const w of m.requests) if (!asked.has(w.toLowerCase())) asked.set(w.toLowerCase(), w);
    return json(env, { reader: one ? { ...one, requests: [...asked.values()].slice(0, 60) } : null });
  }
  if (req.method === 'GET' && pathname === '/pickstate') {
    // read-only, for the move to /p/<code>: what a phone sent before version 23, until it opens version 23 once
    const c = new URL(req.url).searchParams.get('c') || '';
    if (!/^[a-z0-9]{8,40}$/.test(c)) return json(env, { error: 'bad request' }, 400);
    return json(env, { state: await env.SUBS.get(`pickstate:${c}`, 'json') });
  }
  // ---- Profiles: one per profile code, live on every device that uses the code (assets/sync.js) ----
  const pm = pathname.match(/^\/p\/([a-z0-9]{8,40})(\/delete)?$/);
  if (pm) {
    const key = `p:${pm[1]}`, rec = (await env.SUBS.get(key, 'json')) || { entries: {} };
    if (rec.deleted) return json(env, { error: 'deleted', deleted: rec.deleted }, 410);
    if (pm[2]) {
      if (req.method !== 'POST') return json(env, { error: 'not found' }, 404);
      const at = new Date().toISOString();
      // a note that it was deleted stays for a year, so a phone that still has the code stops instead of sending it all back
      if (rec.updated) await env.SUBS.put(key, JSON.stringify({ deleted: at }), { metadata: { updated: at, deleted: 1 }, expirationTtl: 365 * 86400 });
      await env.SUBS.delete(`pickstate:${pm[1]}`);
      return json(env, { ok: true, deleted: at });
    }
    if (req.method === 'GET') return json(env, { entries: rec.entries, updated: rec.updated || null });
    if (req.method !== 'POST') return json(env, { error: 'not found' }, 404);
    let body; try { body = await req.json(); } catch { return json(env, { error: 'bad json' }, 400); }
    const incoming = body && body.entries && typeof body.entries === 'object' ? body.entries : {};
    const merged = { ...rec.entries }, ignored = [], now = Date.now(); let changed = false;
    for (const [k, e] of Object.entries(incoming)) {
      if (!ENTRY_KEY.test(k) || !goodEntry(e)) { ignored.push(k); continue; }     // one bad entry must not hold up the rest
      const t = entryTime(e.t, now);
      if (!merged[k] || t > merged[k].t) { merged[k] = { v: e.v === undefined ? null : e.v, t }; changed = true; }
    }
    const m = body && body.meta && typeof body.meta === 'object' ? body.meta : null, mt = m ? entryTime(Number(m.t) || 0, now) : 0;
    const fresh = m && (!rec.meta || !(rec.meta.t > mt));                 // an older summary does not replace a newer one
    const meta = fresh ? { t: mt, theta: typeof m.theta === 'number' && m.theta >= -2 && m.theta <= 7 ? m.theta : null, region: m.region === 'uk' ? 'uk' : 'us',
      ratings: Math.max(0, Math.min(100000, Number(m.ratings) || 0)),
      requests: (Array.isArray(m.requests) ? m.requests : []).map(String).filter(w => /^[a-z' -]{1,40}$/i.test(w)).slice(0, 25) } : rec.meta || null;
    if (changed || JSON.stringify(meta) !== JSON.stringify(rec.meta || null)) {
      const out = { entries: merged, meta, updated: new Date().toISOString() };
      const blob = JSON.stringify(out);
      if (blob.length > PROFILE_MAX) return json(env, { error: 'profile too large' }, 400);
      await env.SUBS.put(key, blob, { metadata: summary(out) });
      return json(env, { entries: merged, updated: out.updated, ...(ignored.length ? { ignored } : {}) });
    }
    return json(env, { entries: merged, updated: rec.updated || null, ...(ignored.length ? { ignored } : {}) });
  }
  if (req.method !== 'POST') return json(env, { error: 'not found' }, 404);
  let body; try { body = await req.json(); } catch { return json(env, { error: 'bad json' }, 400); }
  if (pathname === '/rate') {
    const { client, id, rating } = body || {};
    if (!/^[a-z0-9]{8,40}$/.test(String(client)) || !/^[a-z0-9-]{1,60}$/.test(String(id))) return json(env, { error: 'bad request' }, 400);
    const k = `rate:${id}:${client}`;
    if (rating === 'none') { await env.SUBS.delete(k); return json(env, { ok: true }); }
    if (!['easy', 'right', 'obscure'].includes(rating)) return json(env, { error: 'bad rating' }, 400);
    await env.SUBS.put(k, '1', { metadata: { r: rating, at: new Date().toISOString() } });
    return json(env, { ok: true });
  }
  let host; try { host = new URL(body && body.endpoint).hostname; } catch { return json(env, { error: 'bad endpoint' }, 400); }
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
    const payload = JSON.stringify({ title: 'Aptly', body: 'Test alert: the daily word will arrive like this.', url: env.SITE + '/#/today' });
    const r = await sendOne(rec.metadata, payload, env, await vapidAuth(rec.metadata.endpoint, env), 'wotd-test');
    return json(env, { ok: r.ok, status: r.status }, r.ok ? 200 : 502);
  }
  return json(env, { error: 'not found' }, 404);
}
