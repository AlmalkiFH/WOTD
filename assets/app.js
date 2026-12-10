/* WOTD: one word or phrase a day, chosen for active use in writing and speech.
   The day's word is chosen on this phone (assets/pick.js) from your level and your history, both kept in
   IndexedDB so the service worker can name the same word in the 12:30 alert. Small things (favourites, your
   sentences, ratings, alert state) are kept in localStorage under "wotd:" keys, because ChE Mētis shares the same
   web address (almalkifh.github.io) and must never see or overwrite them. */
(function () {
  'use strict';
  var P = window.WOTD;
  var view = document.getElementById('view');
  var DATA = null, CAL = null, PUSH = null;
  var S = { profile: null, history: [] };          // mirror of IndexedDB, reloaded when the app comes back

  // ---------- small storage (prefixed; private browsing can throw) ----------
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('wotd:' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set: function (k, v) { try { localStorage.setItem('wotd:' + k, JSON.stringify(v)); } catch (_) {} },
    del: function (k) { try { localStorage.removeItem('wotd:' + k); } catch (_) {} },
  };
  function clientId() {
    var id = store.get('client', null);
    if (!id) { id = 'c' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36); store.set('client', id); }
    return id;
  }

  // ---------- dates and history ----------
  function today() { return P.riyadhDate(); }
  function prettyDate(s, long) {
    var p = s.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return d.toLocaleDateString('en-US', long ? { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }
  function byId(id) { for (var i = 0; i < DATA.entries.length; i++) if (DATA.entries[i].id === id) return DATA.entries[i]; return null; }
  function histOn(date) { for (var i = 0; i < S.history.length; i++) if (S.history[i].date === date) return S.history[i]; return null; }
  function lastRec(id) {            // most recent day an entry was your word
    var best = null; S.history.forEach(function (h) { if (h.id === id && (!best || h.date > best.date)) best = h; }); return best;
  }
  function reload() {
    return Promise.all([P.kvGet('profile'), P.historyAll()]).then(function (r) { S.profile = r[0] || null; S.history = r[1]; });
  }
  function ensureToday() {
    return P.todayPick(DATA).then(function (rec) { return reload().then(function () { return rec; }); });
  }
  function loadCal() {
    if (CAL) return Promise.resolve(CAL);
    return fetch('calibration.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (c) { CAL = c; return c; });
  }

  // ---------- helpers ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // Mark the term inside an example sentence. Tries the whole term (first word may be inflected),
  // then without its first word (catches irregular forms: came to a head, took ... at face value).
  var IRREG = { come: '(?:come|comes|coming|came)', take: '(?:take|takes|taking|taken|took)', fall: '(?:fall|falls|falling|fallen|fell)' };
  function markTerm(sentence, term) {
    var words = term.split(' ').filter(function (w) { return w !== 'something' && w !== '...'; });
    function rx(ws) {
      var parts = ws.map(function (w, i) {
        var e = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]");
        if (i === 0 && IRREG[w]) e = IRREG[w];
        else if (i === 0 && w.length > 2) e = (w.length > 3 ? e.replace(/e$/, '') : e) + '\\w*';
        return e;
      });
      // after a verb, up to two words may sit before the rest ("take his excuse at face value")
      var head = parts.shift(), gap = ws[0].length > 2 ? "\\s+(?:[\\w’']+\\s+){0,2}?" : '\\s+';
      return new RegExp('\\b' + head + (parts.length ? gap + parts.join('\\s+') : '') + '\\b', 'i');
    }
    var tries = [words]; if (words.length > 2) tries.push(words.slice(1));
    var s = sentence;
    for (var i = 0; i < tries.length; i++) {
      var m = s.match(rx(tries[i]));
      if (m) return esc(s.slice(0, m.index)) + '<mark>' + esc(m[0]) + '</mark>' + esc(s.slice(m.index + m[0].length));
    }
    return esc(s);
  }
  function perMillionText(fz) {
    var pm = P.perMillion(fz);
    if (pm >= 1) { var r = pm >= 10 ? Math.round(pm) : Math.round(pm * 10) / 10; return 'about ' + r + (r === 1 ? ' use' : ' uses') + ' per million words'; }
    return 'about 1 use in every ' + Math.round(1 / pm) + ' million words';
  }
  var ICON = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4V5.5l-4.5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>',
  };
  var toastTimer = null;
  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 3200);
  }

  // ---------- speech (the phone's own American English voice) ----------
  var synth = window.speechSynthesis, voice = null;
  function pickVoice() {
    if (!synth) return;
    var vs = synth.getVoices().filter(function (v) { return /^en[-_]US/i.test(v.lang); });
    var pref = ['Samantha', 'Ava', 'Allison', 'Susan', 'Alex', 'Google US English', 'Microsoft Aria', 'Microsoft Jenny'];
    voice = null;
    for (var i = 0; i < pref.length && !voice; i++) for (var j = 0; j < vs.length; j++) if (vs[j].name.indexOf(pref[i]) === 0) { voice = vs[j]; break; }
    voice = voice || vs.filter(function (v) { return v.localService; })[0] || vs[0] || null;
  }
  if (synth) { pickVoice(); if ('onvoiceschanged' in synth) synth.onvoiceschanged = pickVoice; }
  function speak(text, btn) {
    if (!synth) return;
    synth.cancel();
    var u = new SpeechSynthesisUtterance(text.replace(/\.\.\./g, ''));
    u.lang = 'en-US'; u.rate = 0.9; if (voice) u.voice = voice;
    [].forEach.call(document.querySelectorAll('.play.speaking'), function (b) { b.classList.remove('speaking'); });
    if (btn) { btn.classList.add('speaking'); u.onend = u.onerror = function () { btn.classList.remove('speaking'); }; }
    synth.speak(u);
  }
  function playBtn(text, label) {
    if (!synth) return '';
    return '<button class="play" type="button" data-say="' + esc(text) + '" aria-label="' + esc(label) + '">' + ICON.play + '</button>';
  }

  // ---------- the entry ----------
  function entryHTML(e, rec, opts) {
    opts = opts || {};
    var favs = store.get('favs', []), fav = favs.indexOf(e.id) >= 0;
    var rating = store.get('r:' + e.id, null), mine = store.get('s:' + e.id, '');
    var h = '';
    if (opts.back) h += '<a class="back" href="' + opts.back + '">&larr; Back</a>';
    h += '<p class="kicker"><span>' + (opts.label || (e.kind === 'phrase' ? 'Phrase of the day' : 'Word of the day')) + '</span>'
      + (rec ? '<span class="day">No. ' + rec.no + (opts.isToday ? '' : ' &middot; ' + esc(prettyDate(rec.date))) + '</span>' : '') + '</p>';
    h += '<div class="headword"><h1' + (e.term.length > 16 ? ' class="long"' : '') + '>' + esc(e.term) + '</h1>'
      + '<button class="star" type="button" data-fav="' + e.id + '" aria-pressed="' + fav + '" aria-label="Save to favourites">' + ICON.star + '</button></div>';
    h += '<div class="sound">' + playBtn(e.term, 'Hear ' + e.term) + '<span class="ipa">' + esc(e.ipa) + '</span>'
      + '<span class="pos">' + esc(e.pos) + '</span><span class="reg">' + esc(e.register) + '</span></div>';
    if (e.say_note) h += '<p class="say-note">' + esc(e.say_note) + '</p>';
    h += '<p class="meaning">' + esc(e.meaning) + '</p>';
    h += '<section class="sec"><h2>In writing</h2><p class="ex"><q>' + markTerm(e.write, e.term) + '</q></p></section>';
    h += '<section class="sec"><h2>In speech</h2><p class="ex"><q>' + markTerm(e.speak, e.term) + '</q>' + playBtn(e.speak, 'Hear the sentence') + '</p></section>';
    h += '<section class="sec"><h2>Goes with</h2><ul class="pairs">' + e.pairs.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul></section>';
    h += '<section class="sec confuse"><h2>Not to be confused with <span class="vs">' + esc(e.confuse.with) + '</span></h2><p>' + esc(e.confuse.note) + '</p></section>';
    h += '<section class="today-box"><h2 class="kicker">Use it today</h2><p>' + esc(e.today) + '</p></section>';
    h += '<section class="sec mine"><h2>Your sentence</h2><textarea data-mine="' + e.id + '" rows="3" placeholder="Write your own sentence with ' + esc(e.term) + '…">' + esc(mine) + '</textarea><p class="saved-at" data-saved-for="' + e.id + '">' + (mine ? 'Saved on this phone.' : '') + '</p></section>';
    h += '<section class="sec"><h2>This one was</h2><div class="rate" role="group" aria-label="Rate this entry">'
      + [['easy', 'Too easy'], ['right', 'Just right'], ['obscure', 'Too obscure']].map(function (r) {
        return '<button type="button" data-rate="' + r[0] + '" data-id="' + e.id + '" aria-pressed="' + (rating === r[0]) + '">' + r[1] + '</button>';
      }).join('') + '</div></section>';
    if (e.fz != null) h += '<p class="freq">' + perMillionText(e.fz).replace(/^a/, 'A') + ' of English, counting all its forms.</p>';
    return h;
  }

  // ---------- the level scale (used in Settings and on the test result) ----------
  function scaleHTML(prof) {
    var w = P.windowFor(prof), E = P.effectiveEdge(prof), txt = P.windowText(prof), cells = '';
    for (var b = 1; b <= P.BANDS; b++) cells += '<span class="cell' + (b >= w[0] && b <= w[1] ? ' on' : '') + '"></span>';
    var left = ((E - 0.5) / P.BANDS) * 100;
    return '<div class="scale" role="img" aria-label="Your level: step ' + E.toFixed(1) + ' of 7. Daily words come from steps ' + w[0] + ' and ' + w[1] + '.">'
      + '<div class="cells">' + cells + '<span class="marker" style="left:' + left.toFixed(1) + '%"></span></div>'
      + '<div class="ends"><span>More common</span><span>Rarer</span></div></div>'
      + '<p class="scale-note">Daily words come from steps ' + w[0] + '&ndash;' + w[1] + ' of 7: words used about ' + txt.from + '&ndash;' + txt.to + ' times per million words of English.</p>';
  }

  // ---------- views ----------
  function vToday() {
    return ensureToday().then(function (rec) {
      var e = byId(rec.id) || P.entryForDay(DATA, rec.day);
      view.innerHTML = entryHTML(e, rec, { isToday: true });
    });
  }
  function vWord(id) {
    var e = byId(id); if (!e) return vToday();
    var back = sessionStorage.getItem('wotd-back') || '#/archive';
    view.innerHTML = entryHTML(e, lastRec(id), { back: back, label: e.kind === 'phrase' ? 'Phrase' : 'Word' });
  }
  function reviewItems() {
    var t = today(), seen = {}, items = [], todayRec = histOn(t), todayId = todayRec && todayRec.id;
    [[3, '3 days ago'], [10, '10 days ago'], [30, '30 days ago']].forEach(function (g) {
      var h = histOn(P.addDays(t, -g[0])); if (!h || seen[h.id] || h.id === todayId || !byId(h.id)) return;
      seen[h.id] = 1; items.push({ e: byId(h.id), when: g[1] });
    });
    // On quiet days, bring back up to two favourites, rotating by date
    var favs = store.get('favs', []).filter(function (id) { return !seen[id] && byId(id) && id !== todayId; });
    var k = S.history.length;
    for (var i = 0; items.length < 2 && i < favs.length; i++) {
      var id = favs[(k + i) % favs.length]; if (seen[id]) continue; seen[id] = 1;
      items.push({ e: byId(id), when: 'From your favourites' });
    }
    return items;
  }
  function vReview() {
    return ensureToday().then(function () {
      var items = reviewItems();
      store.set('reviewed', today()); paintDot();
      var h = '<h1 class="page-title">Review</h1><p class="lede">Before you look, say the meaning and one sentence using it, out loud or in your head.</p>';
      if (!items.length) {
        var next = 4 - S.history.length;
        h += '<p class="empty">Nothing to review today. Each word comes back here 3, 10 and 30 days after it first appears'
          + (next >= 1 ? ', starting ' + (next === 1 ? 'tomorrow' : 'in ' + next + ' days') : '') + '. Saved words come back here too.</p>';
      }
      items.forEach(function (it, i) {
        var e = it.e;
        h += '<article class="card" data-card="' + i + '"><p class="when">' + it.when + '</p><p class="t">' + esc(e.term) + '</p>'
          + '<p class="prompt">What does it mean, and what does it go with?</p>'
          + '<div class="back-side" hidden><p class="m">' + esc(e.meaning) + '</p><p><em>Goes with:</em> ' + esc(e.pairs.slice(0, 3).join(' · ')) + '</p>'
          + '<p><q>' + markTerm(e.speak, e.term) + '</q></p></div>'
          + '<div class="acts"><button class="btn primary" type="button" data-reveal="' + i + '">Show</button>'
          + '<a class="btn" href="#/w/' + e.id + '" data-from="#/review">Full entry</a></div></article>';
      });
      view.innerHTML = h;
    });
  }
  function listHTML(rows) {
    if (!rows.length) return '';
    return '<ul class="list">' + rows.map(function (r) {
      return '<li><a href="#/w/' + r.e.id + '" data-from="' + r.from + '"><span class="d">' + esc(r.d) + '</span><span class="t">' + esc(r.e.term) + '</span>'
        + '<span class="m">' + esc(r.e.meaning) + '</span></a></li>';
    }).join('') + '</ul>';
  }
  function vSaved() {
    var favs = store.get('favs', []).map(byId).filter(Boolean);
    favs.sort(function (a, b) { var ra = lastRec(a.id), rb = lastRec(b.id); return (rb ? rb.date : '') < (ra ? ra.date : '') ? -1 : 1; });
    var h = '<h1 class="page-title">Saved</h1>';
    if (!favs.length) h += '<p class="empty">Tap the star on any word to keep it here. Saved words also come back in Review on quiet days.</p>';
    else h += '<p class="lede">' + favs.length + (favs.length === 1 ? ' word' : ' words') + ' saved on this phone.</p>' + listHTML(favs.map(function (e) {
      var r = lastRec(e.id); return { e: e, d: r ? prettyDate(r.date) : '', from: '#/saved' };
    }));
    view.innerHTML = h;
  }
  function vArchive() {
    return ensureToday().then(function () {
      var rows = [], seen = {};
      S.history.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (h) {
        var e = byId(h.id); if (!e || seen[h.id]) return; seen[h.id] = 1;
        rows.push({ e: e, d: prettyDate(h.date), from: '#/archive' });
      });
      var h = '<h1 class="page-title">Archive</h1><p class="lede">' + rows.length + (rows.length === 1 ? ' entry' : ' entries') + ' so far, newest first.</p>'
        + '<input class="search" type="search" id="q" placeholder="Search words and meanings" autocomplete="off" aria-label="Search the archive">'
        + '<div id="arch">' + listHTML(rows) + '</div><p class="empty" id="none" hidden>No match.</p>';
      view.innerHTML = h;
      var q = document.getElementById('q');
      q.addEventListener('input', function () {
        var s = q.value.trim().toLowerCase(), shown = 0;
        [].forEach.call(document.querySelectorAll('#arch li'), function (li, i) {
          var e = rows[i].e, ok = !s || (e.term + ' ' + e.meaning + ' ' + e.pairs.join(' ')).toLowerCase().indexOf(s) >= 0;
          li.hidden = !ok; if (ok) shown++;
        });
        document.getElementById('none').hidden = shown > 0;
      });
    });
  }
  function wordList(label, ws) {
    if (!ws || !ws.length) return '';
    return '<p class="wl"><span class="wl-h">' + label + '</span> ' + ws.map(esc).join(', ') + '</p>';
  }
  function vSettings() {
    var p = S.profile, h = '<h1 class="page-title">Settings</h1>';
    h += '<section class="set"><h2>Your level</h2>';
    if (p) {
      h += scaleHTML(p);
      var shift = p.shift || 0;
      h += '<p class="small">Set on ' + esc(prettyDate(p.at.slice(0, 10))) + ' from 20 swipes'
        + (shift ? '; moved ' + Math.abs(shift) + (Math.abs(shift) === 1 ? ' step ' : ' steps ') + (shift > 0 ? 'rarer' : 'more common') + ' by your ratings' : '') + '.</p>';
      h += wordList('Know it, don’t use it:', p.targetWords) + wordList('Use it already:', p.usedWords);
      h += '<p><a class="btn primary" href="#/level">Redo the 20 swipes</a></p>';
    } else {
      h += '<p>You haven’t taken the level test yet, so daily words follow the default order.</p>'
        + '<p><a class="btn primary" href="#/level">Take the 20-swipe test</a></p>';
    }
    h += '</section>';
    h += '<section class="set"><h2>How it adjusts</h2><p class="small">Rate words as you go. Three “too easy” ratings out of four move your level a step rarer; three “too obscure”, a step more common. Redoing the test keeps your history and favourites, so no word repeats.</p></section>';
    h += '<section class="set"><h2>Daily alert</h2><p class="small">12:30 PM Riyadh time. Turn it on or off with the bell at the top.</p></section>';
    h += '<section class="set"><h2>On iPhone</h2><p class="small">Safari and the Home Screen app keep separate data, so take the test in the one you use: the Home Screen app is the one that gets alerts.</p></section>';
    h += '<p class="small muted">Your level, history, favourites and sentences are kept on this phone. Your level and ratings are also sent to the alert service, with no name attached, so new words can be written for your level.</p>';
    view.innerHTML = h;
  }

  // ---------- the 20-swipe level test ----------
  var T = null;          // { st, card, busy }
  function vLevelIntro() {
    var redo = !!S.profile;
    view.innerHTML = '<div class="intro">'
      + '<p class="kicker"><span>' + (redo ? 'Redo your level' : 'Welcome to WOTD') + '</span></p>'
      + '<h1 class="page-title">Find your level</h1>'
      + '<p class="lede">20 words, one at a time, with no meanings. Say how well you know each one. The cards adapt as you go, so most of them land near your edge: the words worth learning next.</p>'
      + '<ul class="legend">'
      + '<li><span class="k k-use">&rarr;</span><span><b>Swipe right</b> if you use it.</span></li>'
      + '<li><span class="k k-know">&uarr;</span><span><b>Swipe up</b> if you know it but don’t use it.</span></li>'
      + '<li><span class="k k-unk">&larr;</span><span><b>Swipe left</b> if you don’t know it.</span></li></ul>'
      + '<p class="small">Two of the 20 are made-up words, as in real vocabulary tests. Claiming to know one moves your level half a step toward more common words.</p>'
      + '<p class="acts"><button class="btn primary" type="button" data-test="start">Start</button>'
      + (redo ? '<a class="btn" href="#/settings">Cancel</a>' : '<button class="btn" type="button" data-test="skip">Not now</button>') + '</p></div>';
  }
  function vLevelDeck() {
    document.body.classList.add('deck-open');
    view.innerHTML = '<div class="deck">'
      + '<div class="deck-top"><a class="link" href="' + (S.profile ? '#/settings' : '#/level') + '" data-test="quit">Quit</a><span id="deck-count"></span><button class="link" type="button" data-test="undo" id="undo">Undo</button></div>'
      + '<div class="progress"><span id="deck-bar"></span></div>'
      + '<div class="stage" id="stage"></div>'
      + '<div class="deck-btns">'
      + '<button type="button" class="dbtn unk" data-ans="unknown"><span>&larr;</span>Don’t know</button>'
      + '<button type="button" class="dbtn know" data-ans="know"><span>&uarr;</span>Know it</button>'
      + '<button type="button" class="dbtn use" data-ans="use"><span>&rarr;</span>Use it</button></div></div>';
    nextCard();
  }
  function nextCard() {
    if (P.testDone(T.st)) return finishTest();
    T.card = P.testNextCard(T.st, CAL);
    var n = T.st.trials.length + 1;
    document.getElementById('deck-count').textContent = 'Card ' + n + ' of ' + P.TEST.cards;
    document.getElementById('deck-bar').style.width = ((n - 1) / P.TEST.cards * 100) + '%';
    document.getElementById('undo').disabled = !T.st.trials.length;
    var stage = document.getElementById('stage');
    stage.innerHTML = '<div class="swipe-card" id="card" tabindex="0" aria-label="' + esc(T.card.w) + '">'
      + '<span class="stamp s-use">Use it</span><span class="stamp s-unk">Don’t know</span><span class="stamp s-know">Know it</span>'
      + '<p class="sw-word' + (T.card.w.length > 12 ? ' long' : '') + '">' + esc(T.card.w) + '</p>'
      + (n === 1 ? '<p class="sw-hint">&larr; don’t know &nbsp;&middot;&nbsp; &uarr; know it &nbsp;&middot;&nbsp; use it &rarr;</p>' : '') + '</div>';
    T.busy = false;
    attachSwipe(document.getElementById('card'));
  }
  function answer(a) {
    if (!T || T.busy) return;
    T.busy = true;
    var card = document.getElementById('card');
    var to = a === 'use' ? 'translate(140%, 0) rotate(18deg)' : a === 'unknown' ? 'translate(-140%, 0) rotate(-18deg)' : 'translate(0, -120%)';
    card.style.transition = 'transform .22s ease-out, opacity .22s ease-out';
    card.style.transform = to; card.style.opacity = '0';
    P.testAnswer(T.st, T.card, a);
    setTimeout(nextCard, 200);
  }
  function attachSwipe(card) {
    var x0 = 0, y0 = 0, dx = 0, dy = 0, on = false, TH = 80;
    var sUse = card.querySelector('.s-use'), sUnk = card.querySelector('.s-unk'), sKnow = card.querySelector('.s-know');
    function dir() { return dx > TH ? 'use' : dx < -TH ? 'unknown' : (dy < -TH && Math.abs(dx) < TH) ? 'know' : null; }
    card.addEventListener('pointerdown', function (e) {
      if (T.busy) return; on = true; x0 = e.clientX; y0 = e.clientY; dx = dy = 0;
      card.setPointerCapture(e.pointerId); card.style.transition = 'none';
    });
    card.addEventListener('pointermove', function (e) {
      if (!on) return;
      dx = e.clientX - x0; dy = Math.min(0, e.clientY - y0) + Math.max(0, e.clientY - y0) * 0.25;
      card.style.transform = 'translate(' + dx + 'px,' + dy + 'px) rotate(' + (dx / 16) + 'deg)';
      sUse.style.opacity = Math.max(0, Math.min(1, dx / TH));
      sUnk.style.opacity = Math.max(0, Math.min(1, -dx / TH));
      sKnow.style.opacity = Math.abs(dx) < TH ? Math.max(0, Math.min(1, -dy / TH)) : 0;
    });
    function end() {
      if (!on) return; on = false;
      var d = dir();
      if (d) return answer(d);
      card.style.transition = 'transform .25s cubic-bezier(.2,.8,.3,1.2)'; card.style.transform = '';
      sUse.style.opacity = sUnk.style.opacity = sKnow.style.opacity = 0;
    }
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
  }
  function finishTest() {
    var prof = P.testResult(T.st), hadToday = !!histOn(today());
    T = null; document.body.classList.remove('deck-open');
    P.kvSet('profile', prof).then(reload).then(function () {
      store.set('ratelog', []);
      sendProfile();
      var fk = prof.fakes, claimed = prof.fakesClaimed;
      var h = '<p class="kicker"><span>Your level</span></p><h1 class="page-title">Done</h1>' + scaleHTML(prof);
      h += '<p class="small">' + (hadToday ? 'Today’s word stays as it is; your new level starts tomorrow.' : 'Your first word at this level is ready now.') + '</p>';
      h += '<p class="small">Made-up words: <i>' + fk.map(function (f) { return esc(f.w); }).join('</i> and <i>') + '</i>. '
        + (claimed ? 'You marked ' + (claimed === 1 ? 'one' : 'both') + ' as known, so your level moved ' + (claimed === 1 ? 'half a step' : 'one step') + ' toward more common words.' : 'You spotted both.') + '</p>';
      h += wordList('Know it, don’t use it (these come first):', prof.targetWords) + wordList('Don’t know:', prof.unknownWords) + wordList('Use it already (skipped):', prof.usedWords);
      h += '<p class="acts"><a class="btn primary" href="#/today">See today’s word</a><a class="btn" href="#/settings">Settings</a></p>';
      view.innerHTML = h; window.scrollTo(0, 0);
    });
  }
  function vLevel() {
    return loadCal().then(function () { T = null; vLevelIntro(); });
  }

  // ---------- level sync (so the next batch of words can be written for your level) ----------
  function sendProfile() {
    var p = S.profile; if (!p || !PUSH || !PUSH.worker_url) return;
    var stamp = p.at + '|' + (p.shift || 0); if (store.get('profileSent', '') === stamp) return;
    var w = P.windowFor(p);
    fetch(PUSH.worker_url.replace(/\/$/, '') + '/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: clientId(), at: p.at, edge: p.edge, shift: p.shift || 0, window: w, fakesClaimed: p.fakesClaimed,
        targetWords: p.targetWords, unknownWords: p.unknownWords, usedWords: p.usedWords, answers: p.answers }) })
      .then(function (r) { if (r.ok) store.set('profileSent', stamp); }).catch(function () {});
  }

  // ---------- router ----------
  var routeSeq = 0;
  function route() {
    if (!DATA) return;
    var my = ++routeSeq;
    var h = location.hash.replace(/^#\/?/, ''), tab = h.split('/')[0] || 'today';
    if (synth) synth.cancel();
    if (tab !== 'level') { T = null; document.body.classList.remove('deck-open'); }
    // first visit: offer the level test before the first word is chosen
    if (tab === 'today' && !S.profile && !store.get('skipTest', false) && !histOn(today())) { location.replace('#/level'); return; }
    var p;
    if (tab === 'w') p = vWord(decodeURIComponent(h.split('/')[1] || ''));
    else if (tab === 'review') p = vReview();
    else if (tab === 'saved') p = vSaved();
    else if (tab === 'archive') p = vArchive();
    else if (tab === 'settings') p = vSettings();
    else if (tab === 'level') p = vLevel();
    else { tab = 'today'; p = vToday(); }
    var cur = tab === 'w' ? (sessionStorage.getItem('wotd-back') || '#/archive').replace('#/', '') : tab === 'level' ? 'settings' : tab;
    [].forEach.call(document.querySelectorAll('.tabs a'), function (a) {
      if (a.dataset.tab === cur) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    var gear = document.getElementById('gear'); if (gear) gear.classList.toggle('on', cur === 'settings');
    window.scrollTo(0, 0);
    Promise.resolve(p).then(function () { if (my === routeSeq) paintDot(); }).catch(function (err) {
      if (my === routeSeq) view.innerHTML = '<p class="empty">Something went wrong loading this page. Close WOTD and open it again.</p>';
      if (window.console) console.error(err);
    });
  }
  function paintDot() {
    var dot = document.getElementById('review-dot');
    if (dot) dot.hidden = !(DATA && store.get('reviewed', '') !== today() && reviewItems().length);
  }

  // ---------- interactions (one delegated listener) ----------
  var saveTimer = null;
  view.addEventListener('click', function (ev) {
    var t = ev.target.closest('button, a'); if (!t) return;
    if (t.dataset.say) { speak(t.dataset.say, t); return; }
    if (t.dataset.ans) { answer(t.dataset.ans); return; }
    if (t.dataset.test === 'start') { T = { st: P.testStart(), card: null, busy: false }; vLevelDeck(); return; }
    if (t.dataset.test === 'skip') { store.set('skipTest', true); location.hash = '#/today'; return; }
    if (t.dataset.test === 'quit') {
      ev.preventDefault(); T = null; document.body.classList.remove('deck-open');
      if (S.profile) location.hash = '#/settings'; else route();
      return;
    }
    if (t.dataset.test === 'undo') { if (T && !T.busy && T.st.trials.length) { P.testUndo(T.st); nextCard(); } return; }
    if (t.dataset.fav) {
      var favs = store.get('favs', []), id = t.dataset.fav, i = favs.indexOf(id);
      if (i >= 0) favs.splice(i, 1); else favs.push(id);
      store.set('favs', favs); t.setAttribute('aria-pressed', String(i < 0)); return;
    }
    if (t.dataset.rate) { rate(t); return; }
    if (t.dataset.reveal != null) {
      var card = t.closest('.card'); card.querySelector('.back-side').hidden = false; card.querySelector('.prompt').hidden = true; t.remove(); return;
    }
    if (t.dataset.from) sessionStorage.setItem('wotd-back', t.dataset.from);
  });
  function rate(t) {
    var r = t.dataset.rate, eid = t.dataset.id, was = store.get('r:' + eid, null), now = was === r ? null : r;
    if (now) store.set('r:' + eid, now); else store.del('r:' + eid);
    [].forEach.call(t.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.rate === now)); });
    if (PUSH && PUSH.worker_url) fetch(PUSH.worker_url.replace(/\/$/, '') + '/rate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: clientId(), id: eid, rating: now || 'none' }) }).catch(function () {});
    if (!now) return;
    var log = store.get('ratelog', []); log.push(now); log = log.slice(-4); store.set('ratelog', log);
    var d = P.driftFrom(log); if (!d || !S.profile) return;
    var p = S.profile, before = p.shift || 0; p.shift = Math.max(-2, Math.min(2, before + d));
    store.set('ratelog', []);
    if (p.shift === before) return;
    P.kvSet('profile', p).then(reload).then(function () {
      sendProfile();
      toast('From your ratings, your level moved one step ' + (d > 0 ? 'rarer' : 'more common') + ', starting tomorrow.');
    });
  }
  view.addEventListener('input', function (ev) {
    var ta = ev.target; if (!ta.dataset || !ta.dataset.mine) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      var v = ta.value.trim(), note = view.querySelector('[data-saved-for="' + ta.dataset.mine + '"]');
      if (v) store.set('s:' + ta.dataset.mine, ta.value); else store.del('s:' + ta.dataset.mine);
      if (note) note.textContent = v ? 'Saved on this phone.' : '';
    }, 400);
  });
  document.addEventListener('keydown', function (e) {
    if (!T || !document.getElementById('card')) return;
    var a = { ArrowRight: 'use', ArrowLeft: 'unknown', ArrowUp: 'know' }[e.key];
    if (a) { e.preventDefault(); answer(a); }
  });

  // ---------- start ----------
  function topDate() { document.getElementById('top-date').textContent = prettyDate(today(), false).replace(/^(\w+) (\d+)$/, '$2 $1'); }
  var shownDate = null;
  function refresh() {
    reload().then(function () {
      var d = today();
      if (d !== shownDate) { shownDate = d; topDate(); }
      var tab = (location.hash.replace(/^#\/?/, '').split('/')[0] || 'today');
      if (tab !== 'level') route();          // never interrupt a test in progress
    });
  }
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && DATA) refresh(); });

  Promise.all([fetch('words.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }), reload()]).then(function (r) {
    DATA = r[0]; shownDate = today(); topDate(); route();
  }).catch(function (err) {
    view.innerHTML = '<p class="empty">Could not load the words. Check your connection and reopen WOTD.</p>';
    if (window.console) console.error(err);
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});

  // ---------- daily alert (Web Push; on iPhone it works from the Home Screen app) ----------
  fetch('push/deployed.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (p) {
    if (p && p.worker_url && p.vapid_public) { PUSH = p; bellSetup(); setTimeout(sendProfile, 1500); }
  }).catch(function () {});

  function bellSetup() {
    var bell = document.getElementById('bell'), pop = document.getElementById('bell-pop');
    var api = PUSH.worker_url.replace(/\/$/, ''), key = PUSH.vapid_public;
    var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    var sub = null, busy = false;
    if (!supported && !(ios && !standalone)) return;
    bell.hidden = false;
    function b2u(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); }
    function post(path, body) {
      return fetch(api + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r; });
    }
    function state() { if (ios && !standalone) return 'install'; if (Notification.permission === 'denied') return 'blocked'; return sub ? 'on' : 'off'; }
    function paint() {
      var st = state(); bell.className = 'bell ' + st;
      bell.setAttribute('aria-label', { on: 'Daily alert is on', off: 'Turn on the daily alert', blocked: 'Alerts are blocked', install: 'Daily alert' }[st]);
    }
    function open(html) { pop.innerHTML = html; pop.hidden = false; bell.setAttribute('aria-expanded', 'true'); }
    function close() { pop.hidden = true; bell.setAttribute('aria-expanded', 'false'); }
    document.addEventListener('click', function (e) { if (!pop.hidden && !pop.contains(e.target) && !bell.contains(e.target)) close(); });
    function menu() {
      var st = state();
      if (st === 'install') return open('<p class="bp-head">Daily alert</p><p>On iPhone, alerts work from the Home Screen app. Tap <b>Share</b>, then <b>Add to Home Screen</b>, and open WOTD from there.</p>');
      if (st === 'blocked') return open('<p class="bp-head">Alerts are blocked</p><p>Allow notifications for WOTD in your phone settings, then tap the bell again.</p>');
      if (st === 'off') return open('<p class="bp-head">Daily alert</p><p>Get the day\'s word at 12:30 PM Riyadh time. Nothing else, and you can turn it off here any time.</p><p class="bp-acts"><button class="btn primary" type="button" data-a="on">Turn on</button></p>');
      open('<p class="bp-head">Daily alert is on</p><p>The day\'s word arrives at 12:30 PM Riyadh time.</p><p class="bp-acts"><button class="btn" type="button" data-a="test">Send a test</button><button class="btn" type="button" data-a="off">Turn off</button></p>');
    }
    pop.addEventListener('click', function (e) {
      var t = e.target.closest('button[data-a]'); if (!t || busy) return;
      var a = t.dataset.a;
      if (a === 'on') { busy = true; t.textContent = 'Turning on…'; subscribe(); }
      if (a === 'off') { busy = true; t.textContent = 'Turning off…';
        post('/unsubscribe', { endpoint: sub.endpoint }).catch(function () {}).then(function () { return sub.unsubscribe(); })
          .then(function () { sub = null; busy = false; paint(); close(); }); }
      if (a === 'test') { t.disabled = true; t.textContent = 'Sending…';
        post('/test', { endpoint: sub.endpoint }).then(function () { t.textContent = 'Sent'; })
          .catch(function () { t.textContent = 'Try again shortly'; t.disabled = false; }); }
    });
    bell.addEventListener('click', function (e) { e.stopPropagation(); if (!pop.hidden) return close(); menu(); });
    function subscribe() {
      Notification.requestPermission().then(function (p) {
        if (p !== 'granted') { busy = false; paint(); menu(); return; }
        return navigator.serviceWorker.ready.then(function (reg) {
          return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b2u(key) });
        }).then(function (s) { return post('/subscribe', s.toJSON()).then(function () {
          store.set('pushSync', Date.now()); sub = s; busy = false; paint(); menu(); }); });
      }).catch(function () { busy = false; open('<p class="bp-head">Could not turn on the alert</p><p>Please try again in a moment.</p>'); });
    }
    paint();
    if (!supported || (ios && !standalone)) return;
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (s) {
      sub = s;
      // re-send the subscription at most once a day, so the alert service always has the phone's current push address
      if (s && Date.now() - (store.get('pushSync', 0) || 0) > 864e5) post('/subscribe', s.toJSON()).then(function () { store.set('pushSync', Date.now()); }).catch(function () {});
      paint();
    }).catch(function () {});
  }
})();
