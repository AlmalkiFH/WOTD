// Profile sync (assets/sync.js) and the alert service's /p/<code> (push/worker.js): node tools/tests/sync.test.js
// Each phone is simulated as the app keeps it: its own copy, synced the way app.js syncNow does.
const assert = require('assert');
const P = require('../../assets/pick.js'), X = require('../../assets/sync.js'), words = require('../../words.json');
const clone = o => JSON.parse(JSON.stringify(o));
const relevel = p => { P.migrate(p); return P.relevel(p, words); };
let clock = Date.UTC(2026, 11, 15, 9);
const tick = () => (clock += 1000);

async function main() {
  const { default: worker } = await import('../../push/worker.js');
  const kv = new Map(), env = { SITE: 'https://almalkifh.github.io/WOTD', SUBS: {
    get: async (k, t) => (kv.has(k) ? (t === 'json' ? JSON.parse(kv.get(k).v) : kv.get(k).v) : null),
    put: async (k, v, o) => kv.set(k, { v, m: o && o.metadata }), delete: async k => kv.delete(k),
    list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name, metadata: kv.get(name).m })), list_complete: true }),
  } };
  const call = async (path, body) => (await worker.fetch(new Request('https://w' + path, body ? { method: 'POST', body: JSON.stringify(body) } : {}), env)).json();

  // a phone: its storage (st) and the profile as it last synced (base)
  function phone(st) { return { st: clone(st), base: { synced: false, entries: {} } }; }
  async function sync(ph, code) {
    const now0 = tick(), sent = X.diff(X.values(ph.st, ph.base, now0), ph.base, now0);
    const res = await call('/p/' + code, { entries: sent, meta: X.meta(ph.st, X.merge(ph.base.entries, sent)) });
    const fin = X.merge(res.entries, {});
    ph.st = X.apply(fin, relevel); ph.base = { synced: true, entries: fin };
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
  const thetaA = A.st.profile.theta;

  // 1. the first sync keeps everything, and a second sync changes nothing
  await sync(A, 'pdx8cndn5j');
  assert.strictEqual(A.st.history.length, 12); assert.deepStrictEqual(A.st.favs.length, 2); assert.strictEqual(Object.keys(A.st.ratings).length, 2);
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
  await sync(A, 'pdx8cndn5j'); await sync(B, 'pdx8cndn5j'); await sync(A, 'pdx8cndn5j');
  for (const ph of [A, B]) {
    assert.ok(ph.st.favs.includes('piecemeal') && ph.st.favs.includes('leeway'), 'both favourites');
    assert.ok(!ph.st.favs.includes(st0.history[2].id), 'a favourite removed on one phone is removed on both');
    assert.strictEqual(ph.st.ratings.tenuous, 'obscure'); assert.strictEqual(ph.st.ratings['hinge-on'], 'right');
    assert.ok(ph.st.profile.rated.some(x => x.id === 'tenuous') && ph.st.profile.rated.some(x => x.id === 'hinge-on'), 'both ratings count');
    assert.ok(ph.st.profile.skipped.includes('corroborate') && ph.st.usedIt.candid);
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

  // 6. the service: bad input refused, summaries carry no code or history, status only counts
  assert.ok((await call('/p/pdx8cndn5j', { entries: { 'x:bad': { v: 1, t: 5 } } })).error);
  assert.ok((await call('/p/pdx8cndn5j', { entries: { 'f:candid': { v: 'x'.repeat(9000), t: 5 } } })).error);
  assert.ok((await call('/p/short', {})).error);
  const reader = (await call('/reader')).reader, levels = await call('/levels'), status = await call('/status');
  assert.strictEqual(reader.theta, 5.1); assert.ok(!JSON.stringify(reader).includes('pdx8') && !reader.entries);
  assert.strictEqual(levels.readers, 1); assert.strictEqual(status.profiles, 1); assert.ok(!JSON.stringify(status).includes('candid'));
  const got = await call('/p/pdx8cndn5j'); assert.deepStrictEqual(got.entries, A.base.entries);
  console.log('profile sync: first sync, join, 60 days of the same word, changes on both phones, later change wins, new test, service: OK');
}
main().catch(e => { console.error(e); process.exit(1); });
