// The alert service's daily send (push/worker.js) against an in-memory store: node tools/tests/worker.test.js
// A phone subscribes, the cron runs, the message is decrypted the way a phone would, and the ways a run can fail are tried.
const assert = require('assert');
const { webcrypto: C } = require('crypto');
const words = require('../../words.json');
const enc = new TextEncoder(), dec = new TextDecoder();
const b64u = buf => Buffer.from(buf).toString('base64url'), un = s => new Uint8Array(Buffer.from(s, 'base64url'));

async function phone(n) {        // a push subscription, with the phone's side of the keys
  const k = await C.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']), auth = C.getRandomValues(new Uint8Array(16));
  const pub = new Uint8Array(await C.subtle.exportKey('raw', k.publicKey));
  return { sub: { endpoint: 'https://web.push.apple.com/' + n, keys: { p256dh: b64u(pub), auth: b64u(auth) } }, key: k.privateKey, pub, auth };
}
async function hmac(key, data) { return new Uint8Array(await C.subtle.sign('HMAC', await C.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data)); }
const cat = (...a) => new Uint8Array(Buffer.concat(a.map(x => Buffer.from(x))));
async function open(ph, body) {  // RFC 8291, the receiving side
  const salt = body.slice(0, 16), len = body[20], as = body.slice(21, 21 + len), ct = body.slice(21 + len);
  const ecdh = new Uint8Array(await C.subtle.deriveBits({ name: 'ECDH', public: await C.subtle.importKey('raw', as, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, ph.key, 256));
  const ikm = (await hmac(await hmac(ph.auth, ecdh), cat(enc.encode('WebPush: info\0'), ph.pub, as, [1]))).slice(0, 32), prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(enc.encode('Content-Encoding: aes128gcm\0'), [1]))).slice(0, 16), nonce = (await hmac(prk, cat(enc.encode('Content-Encoding: nonce\0'), [1]))).slice(0, 12);
  const plain = new Uint8Array(await C.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await C.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
  return JSON.parse(dec.decode(plain.slice(0, plain.lastIndexOf(2))));
}

async function main() {
  const { default: worker, tick } = await import('../../push/worker.js');
  const vk = await C.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']), jwk = await C.subtle.exportKey('jwk', vk.privateKey);
  const kv = new Map(); let failList = false;
  const env = { SITE: 'https://almalkifh.github.io/WOTD', ALERTS_URL: 'https://w', VAPID_PRIVATE: jwk.d, VAPID_SUBJECT: 'https://almalkifh.github.io/WOTD/',
    VAPID_PUBLIC: b64u(new Uint8Array(await C.subtle.exportKey('raw', vk.publicKey))), SUBS: {
      get: async (k, t) => (kv.has(k) ? (t === 'json' ? JSON.parse(kv.get(k).v) : kv.get(k).v) : null),
      getWithMetadata: async k => ({ value: kv.has(k) ? kv.get(k).v : null, metadata: (kv.has(k) && kv.get(k).m) || null }),
      put: async (k, v, o) => { kv.set(k, { v, m: o && o.metadata }); }, delete: async k => { kv.delete(k); },
      list: async ({ prefix, limit, cursor }) => {
        if (failList) throw new Error('KV list failed');
        const all = [...kv.keys()].filter(k => k.startsWith(prefix)).sort(), from = Number(cursor || 0), to = from + (limit || 1000);
        return { keys: all.slice(from, to).map(name => ({ name, metadata: kv.get(name).m })), list_complete: to >= all.length, cursor: String(to) };
      } } };
  let site = true, sent = [], status = {};
  global.fetch = async (url, o) => {
    if (String(url).includes('/words.json')) return site ? new Response(JSON.stringify(words)) : new Response('', { status: 503 });
    sent.push({ url: String(url), headers: o.headers, body: new Uint8Array(o.body) }); return new Response('', { status: status[url] || 201 });
  };
  const post = async (path, body) => { const r = await worker.fetch(new Request('https://w' + path, { method: 'POST', body: JSON.stringify(body) }), env); return { status: r.status, ...(await r.json()) }; };
  const at = (d, h = 9, m = 30) => Date.UTC(2026, 11, d, h, m), day = d => d - 9;       // Dec 10 is day 1

  const A = await phone('a'), B = await phone('b');
  assert.ok((await post('/subscribe', A.sub)).ok); assert.ok((await post('/subscribe', B.sub)).ok);
  assert.strictEqual((await post('/subscribe', { ...A.sub, endpoint: 'https://evil.example/x' })).status, 400, 'only push services are accepted');

  // 1. the daily run reaches both phones once, and a phone can read the message
  let r = await tick(env, at(20)); assert.deepStrictEqual([r.day, r.sent, r.done], [day(20), 2, true]);
  const msg = await open(A, sent.find(x => x.url.endsWith('/a')).body);
  assert.strictEqual(msg.day, day(20)); assert.strictEqual(msg.url, env.SITE + '/#/today'); assert.strictEqual(msg.ack, 'https://w/ack'); assert.ok(msg.title && msg.body);
  assert.match(sent[0].headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/); assert.strictEqual(sent[0].headers['Content-Encoding'], 'aes128gcm');
  sent = []; assert.strictEqual((await tick(env, at(20, 9, 35))).already_sent, day(20)); assert.strictEqual(sent.length, 0, 'the later runs send nothing again');
  assert.ok((await post('/ack', { endpoint: A.sub.endpoint, day: day(20) })).ok);
  assert.strictEqual((await (await worker.fetch(new Request('https://w/status'), env)).json()).delivery.received, 1);

  // 2. the site can't be read at 12:30: the run five minutes later sends
  site = false; assert.ok((await tick(env, at(21))).error); site = true;
  assert.strictEqual((await tick(env, at(21, 9, 35))).sent, 2);

  // 3. a run that dies after claiming the day: the next one still sends (it used to lose that day's alert)
  sent = []; failList = true; await assert.rejects(() => tick(env, at(22))); failList = false;
  assert.strictEqual((await tick(env, at(22, 9, 35))).sent, 2); assert.strictEqual(sent.length, 2);
  assert.strictEqual((await tick(env, at(22, 9, 40))).already_sent, day(22));

  // 4. a job left over from another day does not hold up today's (it used to be sent instead)
  kv.set('job', { v: JSON.stringify({ day: day(22), date: '2026-12-22', term: 'x', cursor: null, sent: 0, removed: 0, payload: '{"day":13}' }) });
  sent = []; r = await tick(env, at(23)); assert.strictEqual(r.day, day(23)); assert.strictEqual((await open(B, sent.find(x => x.url.endsWith('/b')).body)).day, day(23));

  // 5. a phone that has removed the app is taken off the list; more phones than one batch are finished by later runs
  status[A.sub.endpoint] = 410; r = await tick(env, at(24)); assert.deepStrictEqual([r.sent, r.removed], [1, 1]);
  assert.strictEqual([...kv.keys()].filter(k => k.startsWith('sub:')).length, 1);
  for (let i = 0; i < 30; i++) await post('/subscribe', (await phone('m' + i)).sub);
  sent = []; r = await tick(env, at(25)); assert.strictEqual(r.done, false); r = await tick(env, at(25, 9, 35)); assert.strictEqual(r.done, true);
  assert.strictEqual(new Set(sent.map(x => x.url)).size, 31); assert.strictEqual(sent.length, 31, 'each phone once');

  // 6. the test alert carries the app's name, at most once in five minutes
  sent = []; assert.ok((await post('/test', { endpoint: B.sub.endpoint })).ok); assert.strictEqual((await open(B, sent[0].body)).title, 'Aptly');
  assert.strictEqual((await post('/test', { endpoint: B.sub.endpoint })).status, 429);
  console.log('alert service: subscribe, daily send once, message readable by the phone, receipts, site down, a run that dies, a stale job, removed phones, batches, test alert: OK');
}
main().catch(e => { console.error(e); process.exit(1); });
