// Checks for assets/pick.js: the level test on simulated people, the rating updates, and the daily pick rules.
// Run: node tools/tests/pick.test.js
const assert = require('assert');
const W = require('../../assets/pick.js');
const words = require('../../words.json');
const cal = require('../../calibration.json');
function rng(seed) { return () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296; }
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

// ---- 1. the level test on simulated people -----------------------------------------------------------------
function person(T, r, claimFake = 0.1) {
  const s = x => 1 / (1 + Math.exp(x / 0.45));
  return card => {
    if (card.fake) return r() < claimFake ? 'know' : 'unknown';
    const pk = s(card.band - (T + 0.75)), pu = s(card.band - (T - 0.75)), x = r();
    return x < pk * pu ? 'use' : x < pk ? 'know' : 'unknown';
  };
}
function runTest(answer, r) {
  const st = W.testStart(r);
  while (!W.testDone(st)) { const c = W.testNextCard(st, cal, r); W.testAnswer(st, c, answer(c)); }
  return { st, res: W.testResult(st) };
}
for (const T of [-1.5, -0.5, 0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5]) {   // beginners (A1-A2) to native speakers
  const errs = [];
  for (let i = 0; i < 1000; i++) { const r = rng(1000 * (T + 10) + i); errs.push(runTest(person(T, r), r).res.edge - T); }
  const within = errs.filter(e => Math.abs(e) <= 0.5).length / errs.length;
  console.log(`level test, true level ${T}: off by ${mean(errs) >= 0 ? '+' : ''}${mean(errs).toFixed(2)} on average, within half a step in ${(within * 100).toFixed(0)}% of 1000 runs`);
  assert(Math.abs(mean(errs)) < 0.6 && within > 0.5);
}
{
  const r = rng(7), st = W.testStart(r), shown = [];
  while (!W.testDone(st)) { const c = W.testNextCard(st, cal, r); shown.push(c.w); W.testAnswer(st, c, 'know'); }
  assert.strictEqual(st.trials.length, 20); assert.strictEqual(st.trials.filter(t => t.fake).length, 2);
  assert.strictEqual(new Set(shown).size, 20);
  const last = st.trials[19]; W.testUndo(st); assert.strictEqual(W.testNextCard(st, cal, r).w, last.w);
  const honest = runTest(c => c.fake ? 'unknown' : 'know', rng(9)).res, claims = runTest(() => 'know', rng(9)).res;
  assert.strictEqual(+(honest.edge - claims.edge).toFixed(2), 1);
  assert.strictEqual(honest.theta, honest.edge); assert.strictEqual(honest.sigma, 0.6);
  console.log('test structure: 20 cards, 2 made-up words, no repeats, undo, made-up-word penalty: OK');
}

// ---- 2. ratings keep tuning the level -------------------------------------------------------------------------
// A reader whose comfortable point is T + 0.5 rates words: more than a step below it "too easy", more than a step
// above it "too obscure", otherwise "just right"; 15% of ratings are random. The level starts a full step off.
// Measured two ways: how close the level gets, and how often the reader says "just right" in days 21-30.
function simulateReader(T, start, n, seed, pool) {
  const r = rng(seed), prof = { at: 'sim' + seed, theta: start, sigma: 0.6, used: [], targets: [] }, hist = [];
  const path = [], said = [];
  for (let d = 0; d < n; d++) {
    const date = W.addDays('2027-01-01', d), id = W.pickFor(date, pool, prof, hist, { region: 'us' });
    hist.push({ date, id });
    const e = pool.entries.find(x => x.id === id), c = W.coord(e);
    let rating = c < T + 0.5 - 1 ? 'easy' : c > T + 0.5 + 1 ? 'obscure' : 'right';
    said.push(rating);
    if (r() < 0.15) rating = ['easy', 'right', 'obscure'][Math.floor(r() * 3)];
    W.updateLevel(prof, e, rating);
    path.push(prof.theta);
  }
  return { path, said };
}
// a large made-up pool (2,000 words spread evenly over the scale) isolates the method from today's small word list
const big = { start: '2026-12-10', entries: Array.from({ length: 2000 }, (_, i) => ({ id: 'w' + i, term: 'w' + i, kind: i % 4 ? 'word' : 'phrase', pos: ['adjective', 'verb', 'noun'][i % 3], fz: 4.6 - 0.4 * (1 + 6 * ((i * 0.618034) % 1)), level: i % 4 ? undefined : 1 + 6 * ((i * 0.618034) % 1) })) };
for (const [label, pool] of [['2,000-word test pool', big], ['the current list', words]]) {
  for (const [T, start] of [[4.3, 3.3], [4.3, 5.3], [5.0, 4.0]]) {
    const err10 = [], err30 = [], right = [];
    for (let s = 0; s < 200; s++) {
      const { path, said } = simulateReader(T, start, 30, 77 + s, pool);
      err10.push(Math.abs(path[9] - T)); err30.push(Math.abs(path[29] - T));
      right.push(said.slice(20).filter(x => x === 'right').length / 10);
    }
    console.log(`ratings (${label}): true level ${T}, test said ${start} -> off by ${mean(err10).toFixed(2)} after 10, ${mean(err30).toFixed(2)} after 30; "just right" in days 21-30: ${(mean(right) * 100).toFixed(0)}%`);
    if (pool === big) assert(mean(err30) < 0.35 && mean(right) > 0.75, 'method should converge on a large pool');
  }
}
{ // one-sided: "too easy" never lowers, "too obscure" never raises
  const p = { theta: 4, sigma: 0.6 };
  W.updateLevel(p, { fz: 4.2 }, 'easy');            // a very common word was too easy: no move down
  assert(p.theta >= 4);
  W.updateLevel(p, { fz: 1.8 }, 'obscure');         // a very rare word was too obscure: no move up
  assert(p.theta <= 4.0001);
  console.log('ratings are one-sided where they should be: OK');
}

// ---- 2b. the CEFR scale ------------------------------------------------------------------------------------------
{
  const S = words.scale, xs = [];
  for (let t = -2; t <= 7.001; t += 0.05) xs.push(W.cefrX(t, S));
  assert(xs.every((x, i) => i === 0 || x >= xs[i - 1]), 'the CEFR position never goes down as the level goes up');
  S.levels.forEach((l, i) => assert.strictEqual(+W.cefrX(l.theta, S).toFixed(6), i + 1, l.name + ' starts exactly where its words are 80% recognised'));
  const show = t => { const c = W.cefr(t, S); return `${t} ${c.code}${c.next ? ` (${Math.round(c.pct * 10) * 10}% to ${c.next})` : ''}`; };
  console.log('CEFR labels by level: ' + [-2, -0.5, 0.7, 1.5, 2.7, 3.3, 4.1, 4.6, 5.3, 6.95, 7].map(show).join('; '));
  assert.strictEqual(W.cefr(3.3, S).code, 'B2'); assert.strictEqual(W.cefr(3.3, S).next, 'C1');
  assert.strictEqual(W.cefr(7, S).code, 'Native-like'); assert.strictEqual(W.cefr(-2, S).code, 'Pre-A1');
  assert.strictEqual(W.dailyLevels({ theta: 3.3 }, S), 'C1\u2013C2');
  console.log(`daily words: level 0 -> ${W.dailyLevels({ theta: 0 }, S)}, 3.3 -> ${W.dailyLevels({ theta: 3.3 }, S)}, 6.9 -> ${W.dailyLevels({ theta: 6.9 }, S)}: OK`);
}

// ---- 2c. the split word data: a small index plus one file per entry ------------------------------------------------
{
  const fs = require('fs'), path = require('path'), crypto = require('crypto');
  const dir = path.join(__dirname, '../../entries');
  for (const e of words.entries) {
    const body = fs.readFileSync(path.join(dir, e.id + '.json'), 'utf8'), full = JSON.parse(body);
    assert.strictEqual(full.term, e.term); assert.strictEqual(full.meaning, e.meaning);
    assert.strictEqual(crypto.createHash('sha1').update(body).digest('hex').slice(0, 8), e.h, e.id + ': hash matches its file');
    assert(full.write && full.speak && full.pairs, e.id + ': full entry has its examples');
    assert(!('write' in e) && !('confuse' in e), e.id + ': the index stays small');
    assert(!('W' in full) && !('b' in full), e.id + ': scores stay out of the full entry (they change its hash, and phones drop their offline copy)');
  }
  assert.strictEqual(fs.readdirSync(dir).length, words.entries.length, 'no stray entry files');
  const kb = fs.statSync(path.join(__dirname, '../../words.json')).size / words.entries.length / 1024;
  console.log(`index: ${words.entries.length} entries, ${(kb * 1000).toFixed(0)} bytes each; every entry file present and matching: OK`);
  const prof = { theta: 3.3, sigma: 0.6, used: [], skipped: [] }, all = W.stockFor(prof, words, [], 'us');
  const first = words.entries.find(e => Math.abs(W.coord(e) - W.deliveryPoint(prof)) <= 1);
  assert.strictEqual(W.stockFor(prof, words, [{ date: '2026-12-10', id: first.id }], 'us'), all - 1, 'a seen word leaves the stock');
  assert.strictEqual(W.stockFor(Object.assign({}, prof, { skipped: [first.id] }), words, [], 'us'), all - 1, 'a skipped word too');
  console.log(`words ready near level 3.3: ${all}; seen and skipped words drop out: OK`);
}

// ---- 3. daily picks ----------------------------------------------------------------------------------------------
function run(profile, days, region = 'us', start = '2026-12-11') {
  const hist = [];
  for (let d = 0; d < days; d++) {
    const date = W.addDays(start, d), id = W.pickFor(date, words, profile, hist, { region });
    assert.strictEqual(W.pickFor(date, words, profile, hist.concat([{ date, id }]), { region }), id);
    assert.strictEqual(W.pickFor(date, words, JSON.parse(JSON.stringify(profile)), hist, { region }), id, 'same inputs, same word');
    hist.push({ date, id });
  }
  return hist.map(h => words.entries.find(e => e.id === h.id));
}
{
  const prof = { at: 'a', theta: 4.0, sigma: 0.6, used: ['candid', 'wary'], targets: ['tacit', 'salient'], skipped: ['tenuous'],
                 requests: [{ term: 'pre-empt' }] };
  const us = run(prof, 40, 'us'), uk = run(prof, 40, 'uk');
  assert.strictEqual(us[0].id, 'preempt', 'a requested word comes first (British spelling matched)');
  assert(!us.some(e => ['candid', 'wary', 'tenuous'].includes(e.id)), 'used and skipped words never come');
  us.forEach((e, i) => { if (i % 4 === 3) assert.strictEqual(e.kind, 'phrase'); });
  assert(!us.some(e => e.region === 'uk') && !uk.some(e => e.region === 'us'), 'each variety only gets its own regional entries');
  assert.strictEqual(new Set(us.map(e => e.id)).size, 40, 'no repeats');
  const mu = W.deliveryPoint(prof), cs = us.filter(e => e.kind === 'word').slice(0, 15).map(W.coord);
  console.log(`picks around level 4.0 (delivery point ${mu}): first 15 words average step ${mean(cs).toFixed(2)}, range ${Math.min(...cs).toFixed(1)}-${Math.max(...cs).toFixed(1)}; targets in first 10: ${us.slice(0, 10).filter(e => ['tacit', 'salient'].includes(e.id)).length}/2`);
  assert(Math.abs(mean(cs) - mu) < 0.8);
  console.log('UK reader, first 12:', uk.slice(0, 12).map(e => (e.uk && e.uk.term) || e.term).join(', '));
}
{ // exhaustion: after every entry for the region is seen, the oldest comes back
  const prof = { at: 'b', theta: 4.0, sigma: 0.6 };
  const n = words.entries.filter(e => W.regionOk(e, 'us')).length;
  const seq = run(prof, n + 3, 'us');
  assert.strictEqual(new Set(seq.slice(0, n).map(e => e.id)).size, n);
  assert.strictEqual(seq[n].id, seq[0].id);
  console.log(`exhaustion: all ${n} American entries shown once, then the oldest returns: OK`);
}
assert.strictEqual(W.pickFor('2026-12-10', words, null, [], { region: 'us' }), words.entries.filter(e => W.regionOk(e, 'us'))[0].id);
assert.strictEqual(W.migrate({ edge: 4.5, shift: 1 }).theta, 5.5);
assert.deepStrictEqual(W.windowFor({ theta: 4.0 }), [4, 5]);
assert.strictEqual(W.riyadhDate(Date.UTC(2026, 11, 10, 21, 30)), '2026-12-11');
console.log('list order before the test, old-profile migration, Riyadh dates: OK');
{ // toggling a rating on and off, or changing it, never counts a word twice
  const fresh = () => W.migrate({ at: 't', theta: 4.0, sigma: 0.6, theta0: 4.0, sigma0: 0.6, rated: [] });
  const once = W.setRating(fresh(), words, 'corroborate', 'obscure').theta;
  const p = fresh();
  for (let i = 0; i < 10; i++) { W.setRating(p, words, 'corroborate', 'obscure'); W.setRating(p, words, 'corroborate', null); }
  assert.strictEqual(p.theta, 4.0, 'ten on/off cycles leave the level where it started');
  W.setRating(p, words, 'corroborate', 'obscure');
  assert.strictEqual(p.theta, once, 'on again = counted once');
  W.setRating(p, words, 'corroborate', 'right'); W.setRating(p, words, 'corroborate', 'obscure');
  assert.strictEqual(p.theta, once, 'changing and changing back = counted once');
  assert.strictEqual(p.ratings, 1);
  const old = W.migrate({ edge: 4.2, theta: 4.6, sigma: 0.4 });     // a profile from before this fix keeps its level
  assert.strictEqual(old.theta0, 4.6); assert.deepStrictEqual(old.rated, []);
  console.log(`ratings toggled on/off 10 times: level unchanged (4.0); on once: ${once}; changed and back: same; old profiles keep their level: OK`);
}

// a level set directly (a seed code) is the new starting point: the next rating must not fall back to the old test
// result. Bug seen 11 Dec 2026: seed 0Y006 (level 3.4) then one rating dropped the reader to their old A-level test.
{
  const p = W.testResult(W.testStart(() => 0.5));
  p.theta0 = p.theta = p.edge = 0.5; p.rated = [{ id: words.entries[0].id, r: 'obscure' }];   // an old A2 test + a rating
  p.theta = p.edge = 3.4; p.sigma = 1;                     // the seed as the old code applied it (theta only)
  W.setRating(p, words, words.entries[5].id, 'easy');
  assert.ok(p.theta >= 3.4, 'a rating after a seed fell back to the old level: ' + p.theta);
  console.log(`seed then rating: level stays from the seed (3.4 -> ${p.theta}): OK`);
}

// ---- 4. asking for a word ------------------------------------------------------------------------------------------
{
  const uk = words.entries.find(e => e.region === 'uk'), prof = o => Object.assign({ at: 'r', theta: 4, sigma: 0.6, theta0: 4, sigma0: 0.6, rated: [], used: [], skipped: [], requests: [] }, o);
  const next = p => W.pickFor('2027-02-01', words, p, [], { region: 'us' });
  assert.strictEqual(next(prof({ requests: [{ term: uk.term }] })), uk.id, 'asked for, so it comes whatever the variety');
  assert.strictEqual(next(prof({ requests: [{ term: 'candid' }], used: ['candid'] })), 'candid', 'asked for after "I use it" in the test');
  assert.notStrictEqual(next(prof({ requests: [{ term: 'candid' }], skipped: ['candid'] })), 'candid', 'skipped after asking: it stays away');
  for (const t of ['hedge your bets', 'Hedge one\u2019s bets', "hedge one's bets"]) assert.strictEqual(W.findEntry(words, t).id, 'hedge-ones-bets', t);
  console.log('requests: other variety, used and skipped words, phrases typed differently: OK');
}

// ---- 5. the word inside its own example sentences (highlight and quiz) ----------------------------------------------
{
  const fs = require('fs'), path = require('path'), miss = [];
  let n = 0;
  for (const e of words.entries) {
    const full = JSON.parse(fs.readFileSync(path.join(__dirname, '../../entries', e.id + '.json'), 'utf8'));
    for (const v of [W.view(full, 'us'), W.view(full, 'uk')]) for (const s of [v.write, v.speak]) { n++; if (!W.findTerm(s, v.term)) miss.push(v.term + ': ' + s); }
  }
  if (miss.length) console.log('not found in their own sentences (no highlight, no quiz question):\n  ' + miss.join('\n  '));
  assert(miss.length <= n * 0.01, 'nearly every word is found in its own examples');
  const hit = (s, t) => { const m = W.findTerm(s, t); return m && s.substr(m.i, m.n); };
  assert.strictEqual(hit('We cut our losses and left.', "cut one's losses"), 'cut our losses');
  assert.strictEqual(hit('The board has ratified it.', 'ratify'), 'ratified');
  assert.strictEqual(hit('She threw down the gauntlet.', 'throw down the gauntlet'), 'threw down the gauntlet');
  assert.strictEqual(hit('The jury\u2019s still out.', 'the jury is still out'), 'The jury\u2019s still out');
  assert.strictEqual(hit('He took his excuse at face value.', 'take something at face value'), 'took his excuse at face value');
  assert.strictEqual(hit('They overtook us.', 'overtake'), 'overtook'); assert.strictEqual(hit('Nothing here.', 'tepid'), null);
  console.log(`examples: the word is found in ${n - miss.length} of ${n} of its own sentences; irregular, possessive and contracted forms: OK`);
}

// ---- 6. review: answers set when a word comes back --------------------------------------------------------------------
{
  const S = W.reviewState, A = W.reviewAnswer, first = '2027-01-01';
  assert.strictEqual(S(first).due, '2027-01-04', 'first after 3 days');
  let st = A(S(first), 1, '2027-01-04'); assert.deepStrictEqual([st.n, st.due], [1, '2027-01-14']);
  st = A(st, 1, '2027-01-16'); assert.deepStrictEqual([st.n, st.due], [2, '2027-02-15'], 'the wait runs from the day you answered');
  const lapse = A(st, 0, '2027-02-15'); assert.deepStrictEqual([lapse.n, lapse.due], [0, '2027-02-17'], 'forgotten: back in 2 days, from the start');
  st = A(st, 1, '2027-02-15'); assert.strictEqual(st.due, null, 'known after the 30-day wait: learned');
  assert.deepStrictEqual(A(A(S(first), 1, '2027-01-04'), 1, '2027-01-04').due, '2027-01-14', 'answering twice in a day counts once');
  const hist = [['a', '2027-01-01'], ['b', '2027-01-05'], ['c', '2027-01-09'], ['d', '2027-01-10'], ['today', '2027-01-12']].map(([id, date]) => ({ id, date }));
  const ids = q => q.due.map(x => x.id), q = W.reviewQueue(hist, {}, '2027-01-12', { today: 1 });
  assert.deepStrictEqual(ids(q), ['a', 'b', 'c'], 'a missed review waits; the longest overdue first'); assert.deepStrictEqual(q.coming.map(x => x.id), ['d']);
  const r = { a: A(S(hist[0].date), 1, '2027-01-04'), b: { n: 3, due: null, on: '2027-01-08', ok: 1 } }, q2 = W.reviewQueue(hist, r, '2027-01-12', { c: 1, today: 1 });
  assert.deepStrictEqual([ids(q2), q2.coming.map(x => x.id), q2.learned], [[], ['d', 'a'], 1], 'answered, learned and left-out words are not due');
  const d1 = W.reviewDay(hist, {}, '2027-01-12', { today: 1 }); assert.deepStrictEqual([d1.cards, d1.ask], [['a', 'b', 'c'], ['d']], 'cards first, then questions; never today\u2019s word');
  assert.deepStrictEqual(W.reviewDay(hist, {}, '2027-01-12', { today: 1 }), d1, 'the same all day');
  // a year of one word a day, known 85% of the time, reviewed three days in four: the queue stays short and words get learned
  const rnd = rng(11), h = [], rev = {}; let day = '2027-01-01', worst = 0;
  for (let i = 0; i < 365; i++, day = W.addDays(day, 1)) {
    worst = Math.max(worst, W.reviewQueue(h, rev, day, {}).due.length);
    const plan = W.reviewDay(h, rev, day, {});
    if (rnd() < 0.75) plan.cards.concat(plan.ask).forEach(id => { rev[id] = A(S(h.find(x => x.id === id).date, rev[id]), rnd() < 0.85 ? 1 : 0, day); });
    h.push({ id: 'w' + i, date: day });
  }
  const end = W.reviewQueue(h, rev, day, {}); assert(end.learned > 200 && worst < 60, `${end.learned} learned, up to ${worst} waiting`);
  console.log(`review: schedule, lapses, missed days: OK; a year of words, reviewed three days in four: ${end.learned} of 365 learned, ${end.due.length} waiting (at most ${worst})`);
}
