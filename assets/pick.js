/* WOTD shared logic, loaded by the page (index.html) and by the service worker (sw.js), so both always choose the
   same word. Pure functions first (testable in Node), then a small IndexedDB layer that both can open.

   Bands: 1 = most common ... 7 = rarest, each 0.4 Zipf wide (x2.5 in frequency); see tools/freq.py.
   Level test: an adaptive staircase, like an eye test. "I use it" moves the next card one band rarer,
   "I don't know it" one band more common, "I know it but don't use it" keeps the band. Most cards therefore land
   near your edge. The edge is the average band of the cards after a short warm-up; each made-up word you claim to
   know moves it half a band toward more common words.
   Daily pick: words you marked "know it, don't use it" come first; then words at your edge band and one band
   rarer, in list order; every fourth word is a phrase. Nothing you have seen or said you use comes back
   until everything else has been shown. */
(function (root) {
  'use strict';

  // ---------- dates (Riyadh has no daylight saving: UTC + 3 h) ----------
  function riyadhDate(now) { return new Date((now == null ? Date.now() : now) + 3 * 3600e3).toISOString().slice(0, 10); }
  function utcMs(s) { return Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)); }
  function addDays(s, n) { return new Date(utcMs(s) + n * 864e5).toISOString().slice(0, 10); }
  function dayNumber(start, date) { return Math.floor((utcMs(date) - utcMs(start)) / 864e5) + 1; }
  function entryForDay(words, n) { var N = words.entries.length; return words.entries[((Math.max(n, 1) - 1) % N + N) % N]; }

  // ---------- bands ----------
  var BANDS = 7;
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
  // the band the next real card is drawn from, worked out again from the answers (so undo is exact)
  function testBand(state) {
    var b = TEST.startBand;
    state.trials.forEach(function (t) {
      if (t.fake) return;
      if (t.a === 'use') b = Math.min(BANDS, b + 1);
      else if (t.a === 'unknown') b = Math.max(1, b - 1);
    });
    return b;
  }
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
    for (var d = 0; d <= BANDS && !best; d++) {
      var sides = d === 0 ? [want] : rnd() < 0.5 ? [want - d, want + d] : [want + d, want - d];
      sides.forEach(function (b) {
        if (best || b < 1 || b > BANDS) return;
        var pool = cal.bank.filter(function (x) { return x.band === b && !used[x.w]; });
        if (pool.length) best = pool[Math.floor(rnd() * pool.length)];
      });
    }
    return { w: best.w, band: best.band, want: want, id: best.id || null, fake: false };
  }
  function testAnswer(state, card, a) {
    state.trials.push({ w: card.w, band: card.band || null, want: card.want || card.band || null, id: card.id || null, fake: !!card.fake, a: a });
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
    var mean = counted.reduce(function (s, t) { return s + (t.want || t.band); }, 0) / Math.max(1, counted.length);
    var fakes = state.trials.filter(function (t) { return t.fake; });
    var claimed = fakes.filter(function (t) { return t.a !== 'unknown'; });
    var edge = clamp(mean - 0.5 * claimed.length, 1, BANDS);
    function pick(a, key) { return real.filter(function (t) { return t.a === a; }).map(function (t) { return t[key]; }).filter(Boolean); }
    return {
      v: 1, at: new Date().toISOString(), edge: Math.round(edge * 100) / 100, shift: 0,
      answers: state.trials.map(function (t) { return { w: t.w, band: t.band, a: t.a, fake: t.fake || undefined }; }),
      fakes: fakes.map(function (t) { return { w: t.w, a: t.a }; }), fakesClaimed: claimed.length,
      used: pick('use', 'id'), targets: pick('know', 'id'),
      targetWords: pick('know', 'w'), unknownWords: pick('unknown', 'w'), usedWords: pick('use', 'w'),
    };
  }

  // ---------- from level to daily words ----------
  function effectiveEdge(profile) { return clamp(profile.edge + (profile.shift || 0), 1, BANDS); }
  // the edge band and one band rarer; an edge halfway between two bands counts as the more common one
  function windowFor(profile) {
    var lo = clamp(Math.floor(effectiveEdge(profile) + 0.25), 1, BANDS - 1);
    return [lo, lo + 1];
  }
  function windowText(profile) {
    var w = windowFor(profile), hi = perMillion(bandFz(w[0]) + 0.2), lo = perMillion(bandFz(w[1]) - 0.2);
    function f(x) { return x >= 10 ? String(Math.round(x)) : x >= 1 ? (Math.round(x * 10) / 10).toString() : (Math.round(x * 100) / 100).toString(); }
    return { bands: w, from: f(lo), to: f(hi) };
  }

  function pickFor(date, words, profile, history) {
    var i, have = null;
    for (i = 0; i < history.length; i++) if (history[i].date === date) have = history[i];
    if (have) return have.id;
    var E = words.entries;
    if (!profile) return entryForDay(words, dayNumber(words.start, date)).id;   // before the level test: list order

    var seen = {}, used = {}, byId = {};
    history.forEach(function (h) { if (h.date < date && (!seen[h.id] || seen[h.id] < h.date)) seen[h.id] = h.date; });
    (profile.used || []).forEach(function (id) { used[id] = 1; });
    E.forEach(function (e) { byId[e.id] = e; });
    var before = history.filter(function (h) { return h.date < date; }).length;
    function fresh(e) { return e && !seen[e.id] && !used[e.id]; }
    var w = windowFor(profile), mid = w[0] + 0.5;
    var words_ = E.filter(function (e) { return e.kind === 'word' && fresh(e); });
    var phrases = E.filter(function (e) { return e.kind === 'phrase' && fresh(e); });

    if (before % 4 === 3 && phrases.length) return phrases[0].id;                  // every fourth day: a phrase
    var targets = (profile.targets || []).map(function (id) { return byId[id]; }).filter(fresh);
    if (targets.length) return targets[0].id;                                       // "know it, don't use it" first
    var inWindow = words_.filter(function (e) { return e.band >= w[0] && e.band <= w[1]; });
    if (inWindow.length) return inWindow[0].id;
    if (words_.length) {                                                            // window empty: nearest band
      return words_.slice().sort(function (a, b) { return Math.abs(a.band - mid) - Math.abs(b.band - mid); })[0].id;
    }
    if (phrases.length) return phrases[0].id;
    // everything has been shown: bring back the one seen longest ago, nearest your band
    var again = E.filter(function (e) { return !used[e.id]; });
    if (!again.length) again = E.slice();
    again.sort(function (a, b) {
      var sa = seen[a.id] || '', sb = seen[b.id] || '';
      if (sa !== sb) return sa < sb ? -1 : 1;
      return Math.abs((a.band || mid) - mid) - Math.abs((b.band || mid) - mid);
    });
    return again[0].id;
  }

  // ratings: three of the last four "too easy" move the level one band rarer; "too obscure", one band more common
  function driftFrom(log) {
    var last = log.slice(-4), easy = 0, obscure = 0;
    last.forEach(function (r) { if (r === 'easy') easy++; if (r === 'obscure') obscure++; });
    return easy >= 3 ? 1 : obscure >= 3 ? -1 : 0;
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
      r.onsuccess = function () { r.result.onversionchange = function () { r.result.close(); dbp = null; }; res(r.result); };
      r.onerror = function () { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  function req(store, mode, fn) {
    return openDb().then(function (db) {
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
  // today's word: read it if already chosen, otherwise choose and store it, all in one transaction
  function todayPick(words, now) {
    var date = riyadhDate(now);
    return openDb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction([H, KV], 'readwrite'), hs = tx.objectStore(H), out = null;
        var r1 = hs.getAll();
        r1.onsuccess = function () {
          var hist = r1.result || [];
          for (var i = 0; i < hist.length; i++) if (hist[i].date === date) { out = hist[i]; return; }
          var r2 = tx.objectStore(KV).get('profile');
          r2.onsuccess = function () {
            var prof = r2.result || null;
            out = { date: date, id: pickFor(date, words, prof, hist), no: hist.length + 1,
              day: dayNumber(words.start, date), level: prof ? windowFor(prof) : null };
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
    BANDS: BANDS, TEST: TEST, bandFz: bandFz, perMillion: perMillion,
    testStart: testStart, testBand: testBand, testNextCard: testNextCard, testAnswer: testAnswer, testUndo: testUndo,
    testDone: testDone, testResult: testResult,
    effectiveEdge: effectiveEdge, windowFor: windowFor, windowText: windowText, pickFor: pickFor, driftFrom: driftFrom,
    openDb: openDb, kvGet: kvGet, kvSet: kvSet, historyAll: historyAll, todayPick: todayPick,
  };
  root.WOTD = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
