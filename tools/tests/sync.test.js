// Profile sync (assets/sync.js) and the alert service's /p/<code> (push/worker.js): node tools/tests/sync.test.js
// Each phone is simulated as the app keeps it: its own copy, synced the way app.js syncNow does.
const assert = require('assert');
const P = require('../../assets/pick.js'), X = require('../../assets/sync.js'), words = require('../../words.json');
const clone = o => JSON.parse(JSON.stringify(o));
const relevel = p => { P.migrate(p); return P.relevel(p, words); };
let clock = Date.UTC(2026, 11, 15, 9);
const tick = () => (clock += 1000);
const realNow = Date.now;
Date.now = () => clock;                       // the service and the phones share the test's clock

// the service's storage (Cloudflare KV) in memory. stale: reads answer from before the last write, as another location can
function storage() {
  const kv = new Map(), old = new Map(), self = { kv, stale: false };
  const at = k => (self.stale && old.has(k) ? old.get(k) : kv.get(k));
  self.SUBS = {
    get: async (k, t) => { const x = at(k); return x ? (t === 'json' ? JSON.parse(x.v) : x.v) : null; },
    getWithMetadata: async k => { const x = at(k); return { value: x ? x.v : null, metadata: (x && x.m) || null }; },
    put: async (k, v, o) => {
      assert.ok(!(o && o.metadata) || JSON.stringify(o.metadata).length <= 1024, 'KV refuses metadata over 1 KB');
      if (kv.has(k)) old.set(k, kv.get(k)); kv.set(k, { v, m: o && o.metadata });
    },
    delete: async k => kv.delete(k),
    list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name, metadata: kv.get(name).m })), list_complete: true }),
  };
  return self;
}

async function main() {
  const { default: worker } = await import('../../push/worker.js');
  const db = storage(), env = { SITE: 'https://almalkifh.github.io/WOTD', SUBS: db.SUBS };
  const ask = (path, body) => worker.fetch(new Request('https://w' + path, body ? { method: 'POST', body: JSON.stringify(body) } : {}), env);
  const call = async (path, body) => (await ask(path, body)).json();

  // a phone: its storage (st) and the profile as it last synced (base)
  function phone(st) { return { st: Object.assign({ reviews: {} }, clone(st)), base: { synced: false, entries: {} } }; }
  async function sync(ph, code) {
    const now0 = tick(), diff = X.diff(X.values(ph.st, ph.base, now0), ph.base, now0), again = {};
    (ph.base.resend || []).forEach(k => { if (ph.base.entries[k]) again[k] = ph.base.entries[k]; });
    const sent = X.merge(again, diff), known = X.merge(ph.base.entries, sent);
    const res = await call('/p/' + code, { entries: sent, meta: X.meta(ph.st, known) });
    const lost = Object.keys(X.missing(known, res.entries)).filter(k => !(res.ignored || []).includes(k));
    const fin = X.merge(res.entries, known);
    ph.st = X.apply(fin, relevel); ph.base = { synced: true, entries: fin, resend: lost };
    return { sent: Object.keys(sent), lost };
  }
  // what the app does on a change: change the storage, as app.js does
  const rate = (ph, id, r) => { if (r) ph.st.ratings[id] = r; else delete ph.st.ratings[id]; if (ph.st.profile) relevel(P.setRating(ph.st.profile, words, id, r)); };
  const fav = (ph, id) => { const i = ph.st.favs.indexOf(id); if (i >= 0) ph.st.favs.splice(i, 1); else ph.st.favs.push(id); };

  // a profile as a phone has it before the sync: a test, 12 days of words, some favourites, ratings, skips, requests
  const prof = P.testResult(P.testStart(() => 0.3)); prof.theta = prof.theta0 = 3.6; prof.at = '2026-12-02T08:00:00.000Z';
  const st0 = { profile: prof, history: [], region: 'us', favs: [], ratings: {}, usedIt: {}, reviewed: '2026-12-13', requests: [] };
  let d = '2026-12-03';
  for (let i = 0; i < 12; i++) { st0.history.push({ date: d, id: P.pickFor(d, words, clone(prof), st0.history, { region: 'us' }), no: i + 1, day: P.dayNumber(words.start, d), theta: 3.6, region: 'us' }); d = P.addDays(d, 1); }
  const A = phone(st0);
  A.st.favs = [st0.history[2].id, st0.history[5].id]; rate(A, st0.history[1].id, 'easy'); rate(A, st0.history[3].id, 'right');
  A.st.usedIt[st0.history[4].id] = '2026-12-10'; A.st.profile.skipped = [st0.history[6].id]; A.st.profile.requests = [{ term: 'sanguine', at: '2026-12-11' }];
  A.st.reviews[st0.history[0].id] = P.reviewAnswer(P.reviewState(st0.history[0].date), 1, '2026-12-06');
  const thetaA = A.st.profile.theta;

  // 1. the first sync keeps everything, and a second sync changes nothing
  await sync(A, 'pdx8cndn5j');
  assert.strictEqual(A.st.history.length, 12); assert.deepStrictEqual(A.st.favs.length, 2); assert.strictEqual(Object.keys(A.st.ratings).length, 2);
  assert.deepStrictEqual(A.st.reviews[st0.history[0].id], { n: 1, due: '2026-12-16', on: '2026-12-06', ok: 1 }, 'the review schedule is kept');
  assert.ok(Math.abs(A.st.profile.theta - thetaA) < 1e-9, 'level unchanged by the first sync');
  const n1 = A.base.entries; await sync(A, 'pdx8cndn5j'); assert.deepStrictEqual(A.base.entries, n1, 'a sync with no change changes nothing');
  assert.strictEqual(Object.keys(X.diff(X.values(A.st, A.base, tick()), A.base, clock)).length, 0, 'stable after apply');

  // 2. a new phone with its own draw of today joins: the profile wins, and it then picks the same words as A
  const B = phone({ profile: null, history: [{ date: '2026-12-15', id: 'candid', no: 1, day: 6, theta: null, region: 'us' }], region: 'uk', favs: ['tenuous'], ratings: {}, usedIt: {}, reviewed: null, requests: [] });
  B.st.history = [];   // useCode() drops this device's own draw of today before it joins
  await sync(B, 'pdx8cndn5j');
  assert.strictEqual(B.st.region, 'us', 'the profile’s variety wins'); assert.ok(B.st.favs.includes('tenuous'), 'what only the new phone had is kept');
  assert.ok(Math.abs(B.st.profile.theta - A.st.profile.theta) < 1e-9, 'same level');
  await sync(A, 'pdx8cndn5j');
  let day = '2026-12-15';
  for (let i = 0; i < 60; i++) {
    const a = P.pickFor(day, words, clone(A.st.profile), A.st.history, { region: A.st.region }), b = P.pickFor(day, words, clone(B.st.profile), B.st.history, { region: B.st.region });
    assert.strictEqual(a, b, 'same word on ' + day);
    [A, B].forEach(ph => ph.st.history.push({ date: day, id: a, no: ph.st.history.length + 1, day: 0, theta: null, region: 'us' }));
    day = P.addDays(day, 1);
  }
  await sync(A, 'pdx8cndn5j'); await sync(B, 'pdx8cndn5j'); await sync(A, 'pdx8cndn5j');

  // 3. both change different things before either syncs: nothing is lost, and the level counts both ratings
  fav(A, 'piecemeal'); rate(A, 'tenuous', 'obscure'); fav(B, 'leeway'); rate(B, 'hinge-on', 'right'); fav(B, A.st.favs[0]);
  B.st.usedIt['candid'] = '2026-12-15'; A.st.profile.skipped.push('corroborate');
  A.st.reviews.tacit = P.reviewAnswer({ n: 1, due: '2026-12-15' }, 1, '2026-12-15'); B.st.reviews.leeway = P.reviewAnswer({ n: 1, due: '2026-12-15' }, 0, '2026-12-15');
  await sync(A, 'pdx8cndn5j'); await sync(B, 'pdx8cndn5j'); await sync(A, 'pdx8cndn5j');
  for (const ph of [A, B]) {
    assert.ok(ph.st.favs.includes('piecemeal') && ph.st.favs.includes('leeway'), 'both favourites');
    assert.ok(!ph.st.favs.includes(st0.history[2].id), 'a favourite removed on one phone is removed on both');
    assert.strictEqual(ph.st.ratings.tenuous, 'obscure'); assert.strictEqual(ph.st.ratings['hinge-on'], 'right');
    assert.ok(ph.st.profile.rated.some(x => x.id === 'tenuous') && ph.st.profile.rated.some(x => x.id === 'hinge-on'), 'both ratings count');
    assert.ok(ph.st.profile.skipped.includes('corroborate') && ph.st.usedIt.candid);
    assert.strictEqual(ph.st.reviews.tacit.due, '2027-01-14'); assert.strictEqual(ph.st.reviews.leeway.due, '2026-12-17', 'both reviews');
  }
  assert.deepStrictEqual(A.st, B.st, 'both phones hold the same profile');

  // 4. the same thing changed on both: the later change wins; a rating removed later stays removed
  rate(A, 'tenuous', 'right'); tick(); rate(B, 'tenuous', null);
  await sync(A, 'pdx8cndn5j'); await sync(B, 'pdx8cndn5j'); await sync(A, 'pdx8cndn5j');
  assert.strictEqual(A.st.ratings.tenuous, undefined); assert.ok(!A.st.profile.rated.some(x => x.id === 'tenuous')); assert.deepStrictEqual(A.st, B.st);

  // 5. a new level test on one phone: ratings from before it stop counting on both, as on one phone
  const before = A.st.profile.rated.length; assert.ok(before > 0);
  const p2 = P.testResult(P.testStart(() => 0.7)); p2.theta = p2.theta0 = 5.1; p2.at = '2026-12-15T12:00:00.000Z'; p2.skipped = A.st.profile.skipped; p2.requests = A.st.profile.requests;
  A.st.profile = p2;
  await sync(A, 'pdx8cndn5j'); await sync(B, 'pdx8cndn5j');
  assert.strictEqual(B.st.profile.rated.length, 0); assert.strictEqual(B.st.profile.theta, 5.1); assert.ok(Object.keys(B.st.ratings).length > 0, 'the ratings themselves stay');

  // 6. the service: bad input kept out without holding up the rest, summaries carry no code or history, status only counts
  const mixed = await call('/p/pdx8cndn5j', { entries: { 'x:bad': { v: 1, t: 5 }, 'f:candid': { v: 'x'.repeat(9000), t: 5 }, 'f:ok-one': { v: 1, t: clock } } });
  assert.deepStrictEqual(mixed.ignored.sort(), ['f:candid', 'x:bad']); assert.ok(mixed.entries['f:ok-one'] && !mixed.entries['x:bad']);
  assert.ok((await call('/p/short', {})).error);
  const reader = (await call('/reader')).reader, levels = await call('/levels'), status = await call('/status');
  assert.strictEqual(reader.theta, 5.1); assert.ok(!JSON.stringify(reader).includes('pdx8') && !reader.entries);
  assert.strictEqual(levels.readers, 1); assert.strictEqual(status.profiles, 1); assert.ok(!JSON.stringify(status).includes('candid'));
  await sync(A, 'pdx8cndn5j'); const got = await call('/p/pdx8cndn5j'); assert.deepStrictEqual(got.entries, A.base.entries);

  // 7. the service answers from an old copy, or has lost the profile: the phone keeps everything and sends it again.
  // (Before December 22, 2026, a lost profile emptied the phone.)
  await sync(B, 'pdx8cndn5j'); const full = clone(A.st);
  fav(A, 'mollify'); await sync(A, 'pdx8cndn5j'); db.stale = true; fav(A, 'wistful');
  const s1 = await sync(A, 'pdx8cndn5j'); db.stale = false;
  assert.ok(A.st.favs.includes('mollify') && A.st.favs.includes('wistful'), 'nothing is dropped after a stale answer');
  assert.deepStrictEqual(s1.lost, ['f:mollify']); const s2 = await sync(A, 'pdx8cndn5j'); assert.ok(s2.sent.includes('f:mollify') && !s2.lost.length, 'and what was missing is sent again, once');
  await sync(B, 'pdx8cndn5j'); assert.ok(B.st.favs.includes('mollify') && B.st.favs.includes('wistful'));
  db.kv.delete('p:pdx8cndn5j'); await sync(A, 'pdx8cndn5j');
  assert.strictEqual(A.st.history.length, full.history.length, 'the words stay on the phone'); assert.strictEqual(A.st.profile.theta, full.profile.theta);
  await sync(A, 'pdx8cndn5j'); assert.deepStrictEqual((await call('/p/pdx8cndn5j')).entries, A.base.entries, 'and the profile is back at the service');

  // 8. an entry of a kind this version doesn't know (a newer version on another device) is left alone, not removed
  const newer = clone(A.base); newer.entries['z:later'] = { v: 1, t: clock };
  assert.ok(!('z:later' in X.diff(X.values(A.st, newer, tick()), newer, clock)), 'an unknown kind is not taken for a removal');
  // and nonsense in a profile is not used
  const odd = X.apply(Object.assign({}, A.base.entries, { 'h:2026-12-01': { v: { id: 'candid', no: '<b>1</b>' }, t: 9 }, 'r:candid': { v: 'loved', t: 9 }, 'u:tacit': { v: { x: 1 }, t: 9 } }), relevel);
  assert.ok(!odd.history.some(h => h.date === '2026-12-01') && !odd.ratings.candid && !odd.usedIt.tacit);

  // 9. a phone whose clock is days ahead does not outrank everyone's later changes
  const ahead = await call('/p/pdx8cndn5j', { entries: { 'f:zest': { v: 1, t: clock + 5 * 864e5 } } });
  assert.ok(ahead.entries['f:zest'].t <= clock);
  assert.ok(!Object.keys(X.missing({ 'f:zest': { v: 1, t: clock + 5 * 864e5 } }, ahead.entries)).length, 'the same value with an earlier time is not sent again and again');

  // 10. every reader's requests reach the top-up, and a visitor without a level does not hide the last reader who has one
  await call('/p/secondreader', { entries: { region: { v: 'uk', t: 5 } }, meta: { t: 5, theta: 2.2, region: 'uk', ratings: 0, requests: ['jejune', 'Sanguine'] } }); tick();
  await call('/p/justlooking', { entries: { region: { v: 'us', t: 5 } }, meta: { t: 5, theta: null, region: 'us', ratings: 0, requests: [] } });
  const all = (await call('/reader')).reader;
  assert.strictEqual(all.theta, 2.2); assert.deepStrictEqual(all.requests.map(x => x.toLowerCase()).sort(), ['jejune', 'sanguine']);
  assert.deepStrictEqual((await call('/levels')).bands, { 3: 1, 6: 1 });

  // 11. deleting a profile: it is gone, and another device that still has the code is told so instead of bringing it back
  assert.ok((await call('/p/pdx8cndn5j/delete', {})).ok);
  const gone = await ask('/p/pdx8cndn5j', { entries: { 'f:candid': { v: 1, t: clock } } });
  assert.strictEqual(gone.status, 410); assert.strictEqual((await ask('/p/pdx8cndn5j')).status, 410);
  assert.strictEqual((await call('/status')).profiles, 2); assert.ok(![...db.kv.values()].some(x => x.v.includes('piecemeal')), 'nothing of it is left');

  // 12. too many requests from one address
  let n = 0; env.WRITES = { limit: async ({ key }) => ({ success: key === '1.2.3.4' ? ++n <= 3 : true }) };
  const from = ip => worker.fetch(new Request('https://w/p/secondreader', { method: 'POST', body: '{}', headers: { 'CF-Connecting-IP': ip } }), env);
  for (let i = 0; i < 3; i++) assert.strictEqual((await from('1.2.3.4')).status, 200);
  const no = await from('1.2.3.4'); assert.strictEqual(no.status, 429); assert.ok(no.headers.get('access-control-allow-origin'), 'the app can read the refusal');
  assert.strictEqual((await from('5.6.7.8')).status, 200);
  // and a storage failure (the free plan's daily limit) is answered, not dropped
  env.SUBS = Object.assign({}, db.SUBS, { put: async () => { throw new Error('KV PUT failed: 429 Too Many Requests'); } });
  const say = console.error; console.error = () => {};                  // the service logs it; that is expected here
  const full5 = await worker.fetch(new Request('https://w/p/thirdreader', { method: 'POST', body: JSON.stringify({ entries: { region: { v: 'us', t: 9 } } }) }), env).catch(e => ({ status: String(e) }));
  console.error = say; assert.strictEqual(full5.status, 503);

  Date.now = realNow;
  console.log('profile sync: first sync, join, 60 days of the same word, changes on both phones, later change wins, new test, review schedule, stale and lost copies, unknown kinds, wrong clocks, pooled requests, deletion, limits: OK');
}
main().catch(e => { console.error(e); process.exit(1); });
