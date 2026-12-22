/* Aptly shared logic, loaded by the page (index.html) and by the service worker (sw.js), so both always choose the
   same word. Pure functions first (testable in Node), then a small IndexedDB layer that both can open.

   Bands: 1 = most common ... 7 = rarest, each 0.4 Zipf wide (x2.5 in frequency); see tools/freq.py.
   Level test: an adaptive staircase, like an eye test. "I use it" moves the next card one band rarer,
   "I don't know it" one band more common, "I know it but don't use it" keeps the band. Most cards therefore land
   near your edge. The edge is the average band of the cards after a short warm-up; each made-up word you claim to
   know moves it half a band toward more common words.
   Your level: a number theta on the 1-7 scale with an uncertainty sigma. The test sets it; every rating then nudges it
   (a Kalman-style update: big moves while uncertain, small ones once it has settled). "Too easy" can only raise it,
   "too obscure" only lower it, "just right" pulls it toward the word you rated.
   Daily pick ("carefully random"): every unseen entry for your variety of English gets a weight that falls off with its
   distance from your delivery point (theta + 0.5: your edge, leaning a little rarer), boosted for words you marked
   "know it, don't use it" and words you asked for; one is drawn at random with a generator seeded by the date, so the
   page and the alert always draw the same word. Every fourth day is a phrase. Nothing you have seen, skipped or said
   you use comes back until everything else has been shown. */
(function (root) {
  'use strict';

  // ---------- dates (Riyadh has no daylight saving: UTC + 3 h) ----------
  function riyadhDate(now) { return new Date((now == null ? Date.now() : now) + 3 * 3600e3).toISOString().slice(0, 10); }
  function utcMs(s) { return Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)); }
  function addDays(s, n) { return new Date(utcMs(s) + n * 864e5).toISOString().slice(0, 10); }
  function dayNumber(start, date) { return Math.floor((utcMs(date) - utcMs(start)) / 864e5) + 1; }
  function entryForDay(words, n) { var N = words.entries.length; return words.entries[((Math.max(n, 1) - 1) % N + N) % N]; }

  // ---------- bands ----------
  var BANDS = 7, MIN_BAND = -2;       // the test reaches down to -2 (A1-A2 words); entries and the bank use 1-7
  function bandFz(band) { return 4.6 - 0.4 * band; }                 // middle of a band, on the Zipf scale
  function perMillion(fz) { return Math.pow(10, fz - 3); }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }

  // ---------- level test ----------
  var TEST = { cards: 20, fakes: 2, startBand: 3, warmup: 4 };

  function testStart(rnd) {
    rnd = rnd || Math.random;
    // made-up words go somewhere in cards 6-18, never next to each other
    var a = 5 + Math.floor(rnd() * 6), b = a + 3 + Math.floor(rnd() * (17 - a - 3 + 1));
    return { v: 1, trials: [], fakeSlots: [a, Math.min(b, 17)], band: TEST.startBand, redo: null };
  }
  // the band the next real card is drawn from, worked out again from the answers (so undo is exact). Steps are two
  // bands until your answers first turn round (or the warm-up ends), so a beginner or a native speaker reaches their
  // level within the warm-up; one band after that.
  function testBand(state) {
    var b = TEST.startBand, n = 0, dir = 0, turned = false;
    state.trials.forEach(function (t) {
      if (t.fake) return;
      var d = t.a === 'use' ? 1 : t.a === 'unknown' ? -1 : 0;
      if (d && dir && d !== dir) turned = true;
      if (d) dir = d;
      var size = !turned && n < TEST.warmup ? 2 : 1;
      n++;
      if (d) b = clamp(b + d * size, MIN_BAND, BANDS);
    });
    return b;
  }
  function num(x) { return typeof x === 'number' && isFinite(x) ? x : null; }   // band 0 is a real band
  function testNextCard(state, cal, rnd) {
    rnd = rnd || Math.random;
    if (state.redo) return state.redo;                       // after an undo, the same card comes back
    var i = state.trials.length, used = {};
    state.trials.forEach(function (t) { used[t.w] = 1; });
    if (state.fakeSlots.indexOf(i) >= 0) {
      var fakes = cal.fakes.filter(function (f) { return !used[f]; });
      return { w: fakes[Math.floor(rnd() * fakes.length)], fake: true };
    }
    var want = testBand(state), best = null;
    // the band itself first; if its words have run out, a neighbouring band (either side, at random)
    for (var d = 0; d <= BANDS - MIN_BAND && !best; d++) {
      var sides = d === 0 ? [want] : rnd() < 0.5 ? [want - d, want + d] : [want + d, want - d];
      sides.forEach(function (b) {
        if (best || b < MIN_BAND || b > BANDS) return;
        var pool = cal.bank.filter(function (x) { return x.band === b && !used[x.w]; });
        if (pool.length) best = pool[Math.floor(rnd() * pool.length)];
      });
    }
    return { w: best.w, band: best.band, want: want, id: best.id || null, fake: false };
  }
  function testAnswer(state, card, a) {
    var band = num(card.band), want = num(card.want);
    state.trials.push({ w: card.w, band: band, want: want != null ? want : band, id: card.id || null, fake: !!card.fake, a: a });
    state.redo = null;
  }
  function testUndo(state) {
    var t = state.trials.pop(); if (!t) return;
    state.redo = { w: t.w, band: t.band, want: t.want, id: t.id, fake: t.fake };
  }
  function testDone(state) { return state.trials.length >= TEST.cards; }
  function testResult(state) {
    var real = state.trials.filter(function (t) { return !t.fake; });
    var counted = real.slice(Math.min(TEST.warmup, Math.max(0, real.length - 4)));
    // the staircase's level for each card (normally the card's own band; differs only if that band ran out of words)
    var mean = counted.reduce(function (s, t) { return s + (num(t.want) != null ? t.want : t.band); }, 0) / Math.max(1, counted.length);
    var fakes = state.trials.filter(function (t) { return t.fake; });
    var claimed = fakes.filter(function (t) { return t.a !== 'unknown'; });
    var edge = clamp(mean - 0.5 * claimed.length, MIN_BAND, BANDS);
    function pick(a, key) { return real.filter(function (t) { return t.a === a; }).map(function (t) { return t[key]; }).filter(Boolean); }
    return {
      v: 4, at: new Date().toISOString(), edge: Math.round(edge * 100) / 100, theta: Math.round(edge * 100) / 100, sigma: 0.6,
      theta0: Math.round(edge * 100) / 100, sigma0: 0.6, rated: [],
      answers: state.trials.map(function (t) { return { w: t.w, band: t.band, a: t.a, fake: t.fake || undefined }; }),
      fakes: fakes.map(function (t) { return { w: t.w, a: t.a }; }), fakesClaimed: claimed.length,
      used: pick('use', 'id'), targets: pick('know', 'id'),
      targetWords: pick('know', 'w'), unknownWords: pick('unknown', 'w'), usedWords: pick('use', 'w'),
    };
  }

  // ---------- from level to daily words ----------
  // An entry's place on the 1-7 scale: its frequency band as a continuous number, or a hand-set level (phrases).
  function coord(e) { return e.level != null ? e.level : e.fz != null ? (4.6 - e.fz) / 0.4 : null; }
  function migrate(p) {
    if (p && p.theta == null) { p.theta = clamp((num(p.edge) != null ? p.edge : 4) + (p.shift || 0), MIN_BAND, BANDS); p.sigma = 0.6; }
    // the level is always worked out again from its starting point plus your ratings (one per word), so taking a
    // rating off, putting it back or changing it can never count a word twice
    if (p && p.theta0 == null) { p.theta0 = p.theta; p.sigma0 = p.sigma || 0.6; p.rated = []; }
    return p;
  }
  function relevel(profile, words) {
    var p = migrate(profile), byId = {}, tmp = { theta: p.theta0, sigma: p.sigma0 };
    words.entries.forEach(function (e) { byId[e.id] = e; });
    (p.rated || []).forEach(function (x) { if (byId[x.id]) updateLevel(tmp, byId[x.id], x.r); });
    p.theta = tmp.theta; p.sigma = tmp.sigma; p.ratings = (p.rated || []).length;
    return p;
  }
  // set (or, with r = null, remove) your rating of one word, then recompute the level
  function setRating(profile, words, id, r) {
    var p = migrate(profile);
    // if the level was set directly (a seed code, a hand change) since the ratings were counted, start the count
    // again from the level as it stands, so a rating can never undo that change
    var check = relevel(JSON.parse(JSON.stringify(p)), words);
    if (Math.abs(check.theta - p.theta) > 0.01) { p.theta0 = p.theta; p.sigma0 = p.sigma || 0.6; p.rated = []; }
    var list = (p.rated || []).slice(), i = -1;
    for (var k = 0; k < list.length; k++) if (list[k].id === id) i = k;
    if (!r) { if (i >= 0) list.splice(i, 1); }
    else if (i >= 0) list[i] = { id: id, r: r };       // a changed rating keeps its place in the order
    else list.push({ id: id, r: r });
    p.rated = list;
    return relevel(p, words);
  }
  function effectiveEdge(profile) { return clamp(migrate(profile).theta, MIN_BAND, BANDS); }
  function deliveryPoint(profile) { return clamp(effectiveEdge(profile) + 0.5, MIN_BAND, BANDS); }
  // the steps shown as "your range": about +-0.75 around the delivery point
  function windowFor(profile) {
    var mu = deliveryPoint(profile);
    return [clamp(Math.round(mu - 0.5), MIN_BAND, BANDS), clamp(Math.round(mu + 0.5), MIN_BAND, BANDS)];
  }
  function windowText(profile) {
    var mu = deliveryPoint(profile), hi = perMillion(4.6 - 0.4 * (mu - 0.75)), lo = perMillion(4.6 - 0.4 * (mu + 0.75));
    function f(x) { return x >= 10 ? String(Math.round(x)) : x >= 1 ? (Math.round(x * 10) / 10).toString() : (Math.round(x * 100) / 100).toString(); }
    return { bands: windowFor(profile), from: f(lo), to: f(hi) };
  }

  // ---------- CEFR: the level in terms anyone can read, from beginner to native speaker ----------
  // scale = words.json "scale" (data/cefr.json, made by tools/cefr.py): for each CEFR level, the level at which you
  // recognise 80% of its words, and where an average native speaker sits. Position x: 1 = A1 reached, 2 = A2, ...
  // 6 = C2, 7 = average native speaker; straight lines between, extended one level's width either side.
  function cefrX(theta, scale) {
    var pts = scale.levels.map(function (l, i) { return [l.theta, i + 1]; }).concat([[scale.native.theta, 7]]);
    var n = pts.length, x = 0;
    if (theta <= pts[0][0]) x = 1 - (pts[0][0] - theta) / (pts[1][0] - pts[0][0]);
    else if (theta >= pts[n - 1][0]) x = 7 + (theta - pts[n - 1][0]) / (pts[n - 1][0] - pts[n - 2][0]);
    else for (var i = 0; i < n - 1; i++) if (theta < pts[i + 1][0]) { x = pts[i][1] + (theta - pts[i][0]) / (pts[i + 1][0] - pts[i][0]); break; }
    return clamp(x, 0, 8);
  }
  function cefr(theta, scale) {
    var x = cefrX(theta, scale), n = Math.floor(x), f = x - n, L = scale.levels;
    if (n >= 7) return { x: x, code: 'Native-like', desc: 'Native-speaker range', next: null, pct: null };
    if (n === 0) return { x: x, code: 'Pre-A1', desc: 'Starter', next: 'A1', pct: f };
    if (n === 6) return { x: x, code: 'C2', desc: L[5].desc, next: 'the native-speaker range', pct: f };
    return { x: x, code: L[n - 1].name + (f >= 0.5 ? '+' : ''), desc: L[n - 1].desc, next: L[n].name, pct: f };
  }
  // the CEFR level whose words sit nearest a step (judged by the middle of each level's words)
  function wordLevel(c, scale) {
    var L = scale.levels, k = L.length;
    for (var i = 0; i < k - 1; i++) if (c < (L[i].median + L[i + 1].median) / 2) return L[i].name;
    return c < L[k - 1].median + (L[k - 1].median - L[k - 2].median) / 2 ? L[k - 1].name : 'beyond C2';
  }
  // unseen entries near your level (within a step of where your daily words come from): what the daily writer
  // keeps topped up. Words you skipped or already use don't count.
  function stockFor(profile, words, history, region) {
    var mu = deliveryPoint(profile), seen = {}, out = {};
    (history || []).forEach(function (h) { seen[h.id] = 1; });
    (profile.used || []).concat(profile.skipped || []).forEach(function (id) { out[id] = 1; });
    return words.entries.filter(function (e) {
      var c = coord(e);
      return regionOk(e, region || 'us') && !seen[e.id] && !out[e.id] && c != null && Math.abs(c - mu) <= 1;
    }).length;
  }
  // the CEFR level of the words you get each day, e.g. "C1–C2"
  function dailyLevels(profile, scale) {
    var mu = deliveryPoint(profile), a = wordLevel(mu - 0.5, scale), b = wordLevel(mu + 0.5, scale);
    return a === b ? a : a + '\u2013' + b;
  }

  // A rating moves your level (Kalman-style: big moves while the level is uncertain, small ones once it has settled).
  // "Just right" on a word at step c pulls your level toward c - 0.5 (so that word would sit at your delivery point);
  // "too easy" can only raise it (toward c + 0.75), "too obscure" only lower it (toward c - 1.75). A single rating
  // moves the level at most 0.3 steps, and half as far when the word was far from where the level says it should be,
  // so one odd rating can't throw it off.
  var R2 = 0.49, Q = 0.004, SIGMA_MIN = 0.25, MAX_MOVE = 0.3;
  function updateLevel(profile, e, rating) {
    var p = migrate(profile), c = coord(e);
    if (c == null || ['easy', 'right', 'obscure'].indexOf(rating) < 0) return p;
    var target = rating === 'easy' ? c + 0.75 : rating === 'obscure' ? c - 1.75 : c - 0.5;
    var s2 = p.sigma * p.sigma, k = s2 / (s2 + R2), before = p.theta;
    if (Math.abs(c - (p.theta + 0.5)) > 1.25) k /= 2;
    var move = k * (target - p.theta);
    if ((rating === 'easy' && move < 0) || (rating === 'obscure' && move > 0)) move = 0;
    p.theta = Math.round(clamp(p.theta + clamp(move, -MAX_MOVE, MAX_MOVE), MIN_BAND, BANDS) * 1000) / 1000;
    p.sigma = Math.max(SIGMA_MIN, Math.sqrt((1 - k) * s2 + Q));
    p.ratings = (p.ratings || 0) + 1;
    p.moved = Math.round((p.theta - before) * 100) / 100;
    return p;
  }

  // seeded random numbers, so the page and the service worker draw the same word for a date
  function hash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function mulberry32(a) { return function () { a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  var SPREAD = 0.7;          // how far from your level a pick may wander (in steps)
  function weightOf(e, mu, ctx) {
    var c = coord(e), w = c == null ? 0.3 : Math.exp(-((c - mu) * (c - mu)) / (2 * SPREAD * SPREAD));
    if (ctx.targets[e.id]) w *= 4;                          // "know it, don't use it" in the level test
    if (ctx.lastPos && e.pos === ctx.lastPos) w *= 0.7;     // a little variety from day to day
    return w;
  }
  function regionOk(e, region) { return !e.region || e.region === 'both' || e.region === region; }
  // "hedge your bets" and "hedge one's bets" are the same phrase; phones type a curly apostrophe
  function norm(t) {
    return String(t || '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[^a-z' ]+/g, ' ')
      .replace(/\b(my|your|his|her|its|our|their)\b/g, "one's").replace(/\s+/g, ' ').trim();
  }
  function findEntry(words, term) {
    var t = norm(term);
    for (var i = 0; i < words.entries.length; i++) {
      var e = words.entries[i];
      if (norm(e.term) === t || (e.uk && norm(e.uk.term) === t) || norm(e.term).replace(/ something| \.\.\./g, '') === t) return e;
    }
    return null;
  }

  function pickFor(date, words, profile, history, settings) {
    var i, have = null, region = (settings && settings.region) || 'us';
    for (i = 0; i < history.length; i++) if (history[i].date === date) have = history[i];
    if (have) return have.id;
    var E = words.entries.filter(function (e) { return regionOk(e, region); });
    if (!profile) {                                                            // before the level test: list order
      var n = dayNumber(words.start, date), N = E.length;
      return E[((Math.max(n, 1) - 1) % N + N) % N].id;
    }
    migrate(profile);
    var seen = {}, out = {}, byId = {}, targets = {};
    var past = history.filter(function (h) { return h.date < date; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    past.forEach(function (h) { seen[h.id] = h.date; });
    (profile.used || []).concat(profile.skipped || []).forEach(function (id) { out[id] = 1; });
    (profile.targets || []).forEach(function (id) { targets[id] = 1; });
    E.forEach(function (e) { byId[e.id] = e; });
    function fresh(e) { return e && !seen[e.id] && !out[e.id]; }
    var last = past.length ? byId[past[past.length - 1].id] : null;

    // words you asked for, oldest request first. Asking wins over your variety of English and over "I use it" in the
    // level test; a word you skipped after asking for it stays skipped
    var skipped = {}; (profile.skipped || []).forEach(function (id) { skipped[id] = 1; });
    var reqs = (profile.requests || []).map(function (r) { return findEntry(words, r.term || r); })
      .filter(function (e) { return e && !seen[e.id] && !skipped[e.id]; });
    if (reqs.length) return reqs[0].id;

    var mu = deliveryPoint(profile), ctx = { targets: targets, lastPos: last && last.pos };
    var phrases = E.filter(function (e) { return e.kind === 'phrase' && fresh(e); });
    var wordsOk = E.filter(function (e) { return e.kind === 'word' && fresh(e); });
    var pool = (past.length % 4 === 3 && phrases.length) ? phrases : wordsOk.length ? wordsOk : phrases;
    if (pool.length) {
      var weights = pool.map(function (e) { return weightOf(e, mu, ctx); }), total = weights.reduce(function (a, b) { return a + b; }, 0);
      if (total < 1e-6) {                                                      // nothing near your level: the nearest
        return pool.slice().sort(function (a, b) { return Math.abs((coord(a) || mu) - mu) - Math.abs((coord(b) || mu) - mu); })[0].id;
      }
      var r = mulberry32(hash(date + '|' + region + '|' + (profile.at || '')))() * total;
      for (i = 0; i < pool.length; i++) { r -= weights[i]; if (r <= 0) return pool[i].id; }
      return pool[pool.length - 1].id;
    }
    // everything has been shown: bring back the one seen longest ago, nearest your level
    var again = E.filter(function (e) { return !out[e.id]; });
    if (!again.length) again = E.slice();
    again.sort(function (a, b) {
      var sa = seen[a.id] || '', sb = seen[b.id] || '';
      if (sa !== sb) return sa < sb ? -1 : 1;
      return Math.abs((coord(a) || mu) - mu) - Math.abs((coord(b) || mu) - mu);
    });
    return again[0].id;
  }

  // ---------- the term inside a sentence (the highlight and the fill-the-gap quiz) ----------
  // Where the term is in a sentence. Tries the whole term (its first word may be inflected: "bore the brunt", "ratified";
  // "one's" may be any owner: "cut our losses"; "is" may be 's: "the jury's still out"), then without its first word.
  var IRREG = {};
  ('be is are am was were been being|bear bore borne|begin began begun|bind bound|bite bit bitten|bleed bled|blow blew blown|break broke broken|breed bred|bring brought|build built|buy bought|catch caught|'
    + 'choose chose chosen|cling clung|come came|creep crept|deal dealt|dig dug|do does doing did done|draw drew drawn|drink drank drunk|drive drove driven|eat ate eaten|fall fell fallen|feed fed|feel felt|'
    + 'fight fought|find found|flee fled|fling flung|fly flew flown|forbid forbade forbidden|freeze froze frozen|get got gotten|give gave given|go goes going went gone|grind ground|grow grew grown|hang hung|'
    + 'have has had|hear heard|hide hid hidden|hold held|keep kept|kneel knelt|know knew known|lay laid|lead led|leave left|lend lent|lie lay lain lying|light lit|lose lost|make made|mean meant|meet met|pay paid|'
    + 'ride rode ridden|ring rang rung|rise rose risen|run ran|say said|see saw seen|seek sought|sell sold|send sent|shake shook shaken|shine shone|shoot shot|shrink shrank shrunk|sing sang sung|sink sank sunk|'
    + 'sit sat|sleep slept|slide slid|speak spoke spoken|spend spent|spin spun|spring sprang sprung|stand stood|steal stole stolen|stick stuck|sting stung|stride strode|strike struck stricken|swear swore sworn|'
    + 'sweep swept|swim swam swum|swing swung|take took taken|teach taught|tear tore torn|tell told|think thought|throw threw thrown|tread trod trodden|wake woke woken|wear wore worn|weave wove woven|weep wept|'
    + 'win won|wind wound|wring wrung|write wrote written').split('|').forEach(function (l) { var f = l.split(' '); IRREG[f[0]] = f.slice(1); });
  function irregular(w) {        // also with a prefix: overtake, withdraw, forgo, uphold
    var m = IRREG[w] ? ['', '', w] : w.match(/^(over|under|with|up|fore|for|mis|out|par|be|re)([a-z]{2,})$/);
    return m && IRREG[m[2]] ? IRREG[m[2]].map(function (f) { return m[1] + f; }).join('|') : '';
  }
  function findTerm(sentence, term) {
    var words = term.split(' ').filter(function (w) { return w !== 'something' && w !== '...'; });
    function first(w, e) {
      if (w.length > 2) e = /[^aeiou]y$/i.test(w) ? e.slice(0, -1) + '(?:y|ie)[\\w-]*' : (w.length > 3 ? e.replace(/e$/, '') : e) + '[\\w-]*';
      var irr = irregular(w.toLowerCase()); return irr ? '(?:' + e + '|' + irr + ')' : e;
    }
    function rx(ws) {
      var out = '';
      ws.forEach(function (w, i) {
        var e = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]");
        var gap = !i ? '\\b' : i === 1 && ws[0].length > 2 ? "\\s+(?:[\\w’']+\\s+){0,2}?" : '\\s+';
        if (i && w === 'is') out += '(?:' + gap + "(?:is|was)|['’]s)";
        else out += gap + (w === "one's" ? "(?:one['’]s|my|your|his|her|its|our|their)" : i ? e : first(w, e));
      });
      return new RegExp(out + '\\b', 'i');
    }
    var tries = [words]; if (words.length > 2) tries.push(words.slice(1));
    for (var i = 0; i < tries.length; i++) { var m = sentence.match(rx(tries[i])); if (m) return { i: m.index, n: m[0].length }; }
    return null;
  }

  // ---------- review: when a word comes back ----------
  // A word first comes back 3 days after its day. Each time you know it the wait grows, to 10 days and then 30; knowing
  // it after the 30-day wait counts as learned and it stops coming back. If you don't, it comes back in 2 days and
  // starts again. A review you miss is not lost: the word stays due until you answer.
  // One word's state: { n: times known in a row, due: date or null once learned, on: day of the last answer, ok: 1 | 0 }
  var WAITS = [3, 10, 30], AGAIN = 2;
  function daysBetween(a, b) { return Math.round((utcMs(b) - utcMs(a)) / 864e5); }
  function reviewState(first, st) { return st && typeof st.n === 'number' ? st : { n: 0, due: addDays(first, WAITS[0]), on: null, ok: null }; }
  function reviewAnswer(st, ok, date) {
    if (!ok) return { n: 0, due: addDays(date, AGAIN), on: date, ok: 0 };
    if (st.due === null || st.due > date) return { n: st.n, due: st.due, on: date, ok: 1 };      // seen early: the wait stands
    var n = st.n + 1;
    return { n: n, due: n < WAITS.length ? addDays(date, WAITS[n]) : null, on: date, ok: 1 };
  }
  // the words waiting for review on a date: due (the ones slipping fastest first: days late against the wait they were
  // on), coming (by date), and how many are learned. out: ids to leave out (today's word, words you use or skipped).
  function reviewQueue(history, reviews, date, out) {
    var first = {}, due = [], coming = [], learned = 0; reviews = reviews || {}; out = out || {};
    history.forEach(function (h) { if (h.date < date && (!first[h.id] || h.date > first[h.id])) first[h.id] = h.date; });
    Object.keys(reviews).forEach(function (id) { if (!first[id]) first[id] = reviews[id].on || date; });
    Object.keys(first).forEach(function (id) {
      var st = reviewState(first[id], reviews[id]);
      if (st.due === null) { learned++; return; }
      if (out[id]) return;
      var x = { id: id, first: first[id], n: st.n, due: st.due, wait: st.on && !st.ok ? AGAIN : WAITS[Math.min(st.n, WAITS.length - 1)] };
      if (st.due > date) coming.push(x); else { x.late = (daysBetween(st.due, date) + 1) / x.wait; due.push(x); }
    });
    due.sort(function (a, b) { return b.late - a.late || (a.first < b.first ? -1 : a.first > b.first ? 1 : a.id < b.id ? -1 : 1); });
    coming.sort(function (a, b) { return a.due < b.due ? -1 : a.due > b.due ? 1 : a.first < b.first ? -1 : 1; });
    return { due: due, coming: coming, learned: learned };
  }
  // one day's review: up to 3 cards (the most overdue words) and 3 fill-the-gap questions (the next ones waiting, then
  // some of the latest 12 words; none until there are 3 words to choose between). One new word a day needs about 4
  // answers a day to be learned, so 6 keep the queue short.
  var CARDS = 3, ASKS = 3;
  function reviewDay(history, reviews, date, out) {
    var due = reviewQueue(history, reviews, date, out).due.map(function (x) { return x.id; }), cards = due.slice(0, CARDS), ask = due.slice(CARDS, CARDS + ASKS);
    var rnd = mulberry32(hash('ask|' + date)), seen = {}, recent = [];
    cards.concat(ask).forEach(function (id) { seen[id] = 1; });
    history.filter(function (h) { return h.date < date; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (h) {
      if (recent.length < 12 && !seen[h.id] && !(out && out[h.id])) { seen[h.id] = 1; recent.push(h.id); }
    });
    if (Object.keys(seen).length < 3) return { cards: cards, ask: [] };
    while (ask.length < ASKS && recent.length) ask.push(recent.splice(Math.floor(rnd() * recent.length), 1)[0]);
    return { cards: cards, ask: ask };
  }

  // ---------- IndexedDB (shared by the page and the service worker) ----------
  var DB = 'wotd', H = 'history', KV = 'kv', dbp = null;
  function openDb() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      var r = root.indexedDB.open(DB, 1);
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains(H)) db.createObjectStore(H, { keyPath: 'date' });
        if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
      };
      r.onsuccess = function () {
        r.result.onversionchange = function () { r.result.close(); dbp = null; };
        r.result.onclose = function () { dbp = null; };
        res(r.result);
      };
      r.onerror = function () { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  // iPhones can drop the connection while the app is in the background: then open it again and try once more
  // (each call is one transaction, so a failed one has changed nothing)
  function withDb(fn) {
    return openDb().then(fn).catch(function () { dbp = null; return openDb().then(fn); });
  }
  function req(store, mode, fn) {
    return withDb(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(store, mode), out;
        var r = fn(tx.objectStore(store));
        if (r) r.onsuccess = function () { out = r.result; };
        tx.oncomplete = function () { res(out); };
        tx.onerror = tx.onabort = function () { rej(tx.error); };
      });
    });
  }
  function kvGet(k) { return req(KV, 'readonly', function (s) { return s.get(k); }); }
  function kvSet(k, v) { return req(KV, 'readwrite', function (s) { return s.put(v, k); }); }
  function historyAll() { return req(H, 'readonly', function (s) { return s.getAll(); }).then(function (a) { return a || []; }); }
  function historyDelete(date) { return req(H, 'readwrite', function (s) { return s.delete(date); }); }
  function historyAdd(entry) { return req(H, 'readwrite', function (s) { return s.put(entry); }); }
  // an entry as shown to a reader of American or British English (British spellings and overrides from the build)
  function view(e, region) {
    if (region !== 'uk' || !e || !e.uk) return e;
    var v = {}, k; for (k in e) v[k] = e[k]; for (k in e.uk) v[k] = e.uk[k]; return v;
  }
  // today's word: read it if already chosen, otherwise choose and store it, all in one transaction
  function todayPick(words, now) {
    var date = riyadhDate(now);
    return withDb(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction([H, KV], 'readwrite'), hs = tx.objectStore(H), out = null;
        var r1 = hs.getAll();
        r1.onsuccess = function () {
          var hist = r1.result || [];
          for (var i = 0; i < hist.length; i++) if (hist[i].date === date) { out = hist[i]; return; }
          var kv = tx.objectStore(KV), r2 = kv.get('profile'), r3 = kv.get('settings');
          r3.onsuccess = function () {
            var prof = r2.result || null, set = r3.result || {};
            out = { date: date, id: pickFor(date, words, prof, hist, set), no: hist.length + 1,
              day: dayNumber(words.start, date), theta: prof ? Math.round(effectiveEdge(prof) * 100) / 100 : null, region: set.region || 'us' };
            hs.put(out);
          };
        };
        tx.oncomplete = function () { res(out); };
        tx.onerror = tx.onabort = function () { rej(tx.error); };
      });
    });
  }

  var api = {
    riyadhDate: riyadhDate, addDays: addDays, dayNumber: dayNumber, entryForDay: entryForDay,
    BANDS: BANDS, MIN_BAND: MIN_BAND, TEST: TEST, cefr: cefr, cefrX: cefrX, wordLevel: wordLevel, dailyLevels: dailyLevels, stockFor: stockFor, bandFz: bandFz, perMillion: perMillion,
    testStart: testStart, testBand: testBand, testNextCard: testNextCard, testAnswer: testAnswer, testUndo: testUndo,
    testDone: testDone, testResult: testResult,
    effectiveEdge: effectiveEdge, deliveryPoint: deliveryPoint, windowFor: windowFor, windowText: windowText,
    coord: coord, migrate: migrate, updateLevel: updateLevel, relevel: relevel, setRating: setRating, weightOf: weightOf, regionOk: regionOk, findEntry: findEntry,
    pickFor: pickFor, findTerm: findTerm, WAITS: WAITS, daysBetween: daysBetween, reviewState: reviewState, reviewAnswer: reviewAnswer, reviewQueue: reviewQueue, reviewDay: reviewDay, rng: function (s) { return mulberry32(hash(s)); },
    openDb: openDb, kvGet: kvGet, kvSet: kvSet, historyAll: historyAll, historyAdd: historyAdd, historyDelete: historyDelete, todayPick: todayPick, view: view,
  };
  root.WOTD = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
