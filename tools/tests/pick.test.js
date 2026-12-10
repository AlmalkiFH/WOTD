// Checks for assets/pick.js: the level test's accuracy on simulated people, and the daily pick rules.
// Run: node tools/tests/pick.test.js
const assert = require('assert');
const W = require('../../assets/pick.js');
const words = require('../../words.json');
const cal = require('../../calibration.json');

// deterministic random numbers
function rng(seed) { return () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296; }

// ---- 1. the level test on simulated people ----------------------------------------------------------------
// A simulated person knows a word with a probability that falls with band around T + 0.75, and uses a known word
// with a probability that falls around T - 0.75; so at band T they are as likely to use it as not to know it.
function person(T, r, claimFake = 0.1) {
  const s = x => 1 / (1 + Math.exp(x / 0.45));
  return card => {
    if (card.fake) return r() < claimFake ? 'know' : 'unknown';
    const pk = s(card.band - (T + 0.75)), pu = s(card.band - (T - 0.75));
    const x = r();
    return x < pk * pu ? 'use' : x < pk ? 'know' : 'unknown';
  };
}
function runTest(answer, r) {
  const st = W.testStart(r);
  while (!W.testDone(st)) { const c = W.testNextCard(st, cal, r); W.testAnswer(st, c, answer(c)); }
  return { st, res: W.testResult(st) };
}
for (const T of [2.5, 3.5, 4.5, 5.5]) {
  const errs = [];
  for (let i = 0; i < 1000; i++) { const r = rng(1000 * T + i); errs.push(runTest(person(T, r), r).res.edge - T); }
  const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
  const within = errs.filter(e => Math.abs(e) <= 0.5).length / errs.length;
  console.log(`true edge ${T}: estimate off by ${mean >= 0 ? '+' : ''}${mean.toFixed(2)} bands on average; within ±0.5 band in ${(within * 100).toFixed(0)}% of 1000 runs`);
  assert(Math.abs(mean) < 0.6 && within > 0.5, 'level test too inaccurate at ' + T);
}

// structure: 20 cards, 2 made-up words, no word twice, undo brings the same card back
{
  const r = rng(7), st = W.testStart(r), shown = [];
  while (!W.testDone(st)) { const c = W.testNextCard(st, cal, r); shown.push(c.w); W.testAnswer(st, c, 'know'); }
  assert.strictEqual(st.trials.length, 20);
  assert.strictEqual(st.trials.filter(t => t.fake).length, 2);
  assert.strictEqual(new Set(shown).size, 20, 'a word repeated');
  const last = st.trials[19]; W.testUndo(st);
  assert.strictEqual(W.testNextCard(st, cal, r).w, last.w, 'undo should bring back the same card');
  const a = runTest(c => c.fake ? 'unknown' : 'use', rng(3)).res, b = runTest(() => 'unknown', rng(3)).res;
  assert(a.edge > 6 && b.edge < 1.6, `all "use" should give the rarest level (${a.edge}), all "don't know" the most common (${b.edge})`);
  const honest = runTest(c => c.fake ? 'unknown' : 'know', rng(9)).res, claims = runTest(c => 'know', rng(9)).res;
  assert.strictEqual(+(honest.edge - claims.edge).toFixed(2), 1, 'claiming both made-up words should cost one band');
  console.log('test structure: 20 cards, 2 made-up words, no repeats, undo, extremes and made-up-word penalty all OK');
}

// ---- 2. daily picks ------------------------------------------------------------------------------------------
function simulate(profile, days, start = '2026-12-11') {
  const hist = [];
  for (let d = 0; d < days; d++) {
    const date = W.addDays(start, d), id = W.pickFor(date, words, profile, hist);
    assert.strictEqual(W.pickFor(date, words, profile, hist.concat([{ date, id }])), id, 'same day must give the same word');
    hist.push({ date, id });
  }
  return hist.map(h => words.entries.find(e => e.id === h.id));
}
const byBand = es => es.reduce((m, e) => (m[e.kind === 'phrase' ? 'phrase' : 'b' + e.band] = (m[e.kind === 'phrase' ? 'phrase' : 'b' + e.band] || 0) + 1, m), {});
{
  const prof = { edge: 3.6, shift: 0, used: ['candid', 'wary'], targets: ['tacit', 'salient'] };
  const w = W.windowFor(prof);
  const seq = simulate(prof, 20);
  assert.deepStrictEqual(seq.slice(0, 2).map(e => e.id), ['tacit', 'salient'], '"know it, don\'t use it" words come first');
  assert(!seq.some(e => e.id === 'candid' || e.id === 'wary'), 'words you use never come');
  seq.forEach((e, i) => { if (i % 4 === 3) assert.strictEqual(e.kind, 'phrase', 'every fourth day a phrase'); });
  const firstWords = seq.filter(e => e.kind === 'word').slice(2, 10);
  assert(firstWords.every(e => e.band >= w[0] && e.band <= w[1]), 'words come from the window');
  console.log(`edge 3.6 -> window bands ${w.join('-')} (${W.windowText(prof).from}-${W.windowText(prof).to} per million words); first 20 days:`, byBand(seq));
}
{
  const prof = { edge: 5.2, shift: 0, used: [], targets: [] };
  const seq = simulate(prof, 80);
  assert.strictEqual(new Set(seq.slice(0, 60).map(e => e.id)).size, 60, 'no repeats until all 60 have been shown');
  console.log('edge 5.2 -> window', W.windowFor(prof).join('-'), '; first 12 days:', byBand(seq.slice(0, 12)), '; days 61-80 repeat the oldest first:', seq[60].id === seq[0].id);
}
// before the test: the shared list order
assert.strictEqual(W.pickFor('2026-12-10', words, null, []), words.entries[0].id);
assert.strictEqual(W.pickFor('2026-12-12', words, null, []), words.entries[2].id);
// ratings drift
assert.strictEqual(W.driftFrom(['right', 'easy', 'easy', 'easy']), 1);
assert.strictEqual(W.driftFrom(['obscure', 'right', 'obscure', 'obscure']), -1);
assert.strictEqual(W.driftFrom(['easy', 'right', 'easy', 'obscure']), 0);
assert.deepStrictEqual(W.windowFor({ edge: 4.5, shift: 1 }), [5, 6]);
assert.strictEqual(W.riyadhDate(Date.UTC(2026, 11, 10, 21, 30)), '2026-12-11');
console.log('daily pick rules, list order before the test, rating drift and Riyadh dates: all OK');
