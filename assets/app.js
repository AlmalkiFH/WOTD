/* WOTD: one word or phrase a day, chosen for active use in writing and speech.
   Everything personal (favourites, your sentences, ratings, alert state) is kept on this phone under "wotd:" keys,
   because ChE Mētis shares the same web address (almalkifh.github.io) and must never see or overwrite it.
   The day's word is worked out from the Riyadh date, so the site, the alert and the archive always agree. */
(function () {
  'use strict';
  var TZ = 'Asia/Riyadh';
  var view = document.getElementById('view');
  var DATA = null, PUSH = null;

  // ---------- storage (prefixed; private browsing can throw) ----------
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

  // ---------- dates ----------
  function riyadhDate(d) {   // "YYYY-MM-DD" in Riyadh
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d || new Date());
  }
  function utcMs(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, n) { return new Date(utcMs(s) + n * 864e5).toISOString().slice(0, 10); }
  function dayNumber(s) { return Math.floor((utcMs(s) - utcMs(DATA.start)) / 864e5) + 1; }   // day 1 = start date
  function entryForDay(n) { var N = DATA.entries.length; return DATA.entries[((Math.max(n, 1) - 1) % N + N) % N]; }
  function dateOfDay(n) { return addDays(DATA.start, n - 1); }
  function prettyDate(s, long) {
    return new Date(utcMs(s)).toLocaleDateString('en-US', long
      ? { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }
      : { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }
  function today() { return dayNumber(riyadhDate()); }
  function byId(id) { for (var i = 0; i < DATA.entries.length; i++) if (DATA.entries[i].id === id) return DATA.entries[i]; return null; }
  function lastShown(id) {   // most recent day (up to today) an entry was the word of the day
    var N = DATA.entries.length, idx = DATA.entries.indexOf(byId(id)), t = today();
    if (idx < 0 || t < 1) return null;
    var n = idx + 1; while (n + N <= t) n += N;
    return n <= t ? n : null;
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
  function freqLine(z) {
    if (z == null) return '';
    var pm = Math.pow(10, z - 3);
    if (pm >= 1) { var r = pm >= 10 ? Math.round(pm) : Math.round(pm * 10) / 10; return 'About ' + r + (r === 1 ? ' use' : ' uses') + ' per million words of English.'; }
    return 'About 1 use in every ' + Math.round(1 / pm) + ' million words of English.';
  }
  var ICON = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4V5.5l-4.5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>',
  };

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
  function entryHTML(e, n, opts) {
    opts = opts || {};
    var favs = store.get('favs', []), fav = favs.indexOf(e.id) >= 0;
    var rating = store.get('r:' + e.id, null), mine = store.get('s:' + e.id, '');
    var h = '';
    if (opts.back) h += '<a class="back" href="' + opts.back + '">&larr; Back</a>';
    h += '<p class="kicker"><span>' + (opts.label || (e.kind === 'phrase' ? 'Phrase of the day' : 'Word of the day')) + '</span>'
      + (n ? '<span class="day">No. ' + n + (opts.isToday ? '' : ' &middot; ' + esc(prettyDate(dateOfDay(n)))) + '</span>' : '') + '</p>';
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
    if (!opts.compact) {
      h += '<section class="today-box"><h2 class="kicker">Use it today</h2><p>' + esc(e.today) + '</p></section>';
      h += '<section class="sec mine"><h2>Your sentence</h2><textarea data-mine="' + e.id + '" rows="3" placeholder="Write your own sentence with ' + esc(e.term) + '…">' + esc(mine) + '</textarea><p class="saved-at" data-saved-for="' + e.id + '">' + (mine ? 'Saved on this phone.' : '') + '</p></section>';
      h += '<section class="sec"><h2>This one was</h2><div class="rate" role="group" aria-label="Rate this entry">'
        + [['easy', 'Too easy'], ['right', 'Just right'], ['obscure', 'Too obscure']].map(function (r) {
          return '<button type="button" data-rate="' + r[0] + '" data-id="' + e.id + '" aria-pressed="' + (rating === r[0]) + '">' + r[1] + '</button>';
        }).join('') + '</div></section>';
      var f = freqLine(e.zipf); if (f) h += '<p class="freq">' + f + '</p>';
    }
    return h;
  }

  // ---------- views ----------
  function vToday() {
    var n = today();
    if (n < 1) n = 1;
    view.innerHTML = entryHTML(entryForDay(n), n, { isToday: true });
  }
  function vWord(id) {
    var e = byId(id); if (!e) return vToday();
    var n = lastShown(id);
    var back = sessionStorage.getItem('wotd-back') || '#/archive';
    view.innerHTML = entryHTML(e, n, { back: back, label: e.kind === 'phrase' ? 'Phrase' : 'Word' });
  }
  function reviewItems() {
    var t = today(), seen = {}, items = [];
    [[3, '3 days ago'], [10, '10 days ago'], [30, '30 days ago']].forEach(function (g) {
      var d = t - g[0]; if (d < 1) return;
      var e = entryForDay(d); if (seen[e.id] || e.id === entryForDay(t).id) return;
      seen[e.id] = 1; items.push({ e: e, when: g[1] });
    });
    // On quiet days, bring back up to two favourites, rotating by date
    var favs = store.get('favs', []).filter(function (id) { return !seen[id] && byId(id) && id !== entryForDay(t).id; });
    for (var i = 0; items.length < 2 && i < favs.length; i++) {
      var id = favs[(t + i) % favs.length]; if (seen[id]) continue; seen[id] = 1;
      items.push({ e: byId(id), when: 'From your favourites' });
    }
    return items;
  }
  function vReview() {
    var items = reviewItems(), t = today();
    store.set('reviewed', riyadhDate()); paintDot();
    var h = '<h1 class="page-title">Review</h1><p class="lede">Before you look, say the meaning and one sentence using it, out loud or in your head.</p>';
    if (!items.length) {
      var next = 4 - t; h += '<p class="empty">Nothing to review today. Each word comes back here 3, 10 and 30 days after it first appears'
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
    favs.sort(function (a, b) { return (lastShown(b.id) || 0) - (lastShown(a.id) || 0); });
    var h = '<h1 class="page-title">Saved</h1>';
    if (!favs.length) h += '<p class="empty">Tap the star on any word to keep it here. Saved words also come back in Review on quiet days.</p>';
    else h += '<p class="lede">' + favs.length + (favs.length === 1 ? ' word' : ' words') + ' saved on this phone.</p>' + listHTML(favs.map(function (e) {
      var n = lastShown(e.id); return { e: e, d: n ? prettyDate(dateOfDay(n)) : '', from: '#/saved' };
    }));
    view.innerHTML = h;
  }
  function vArchive() {
    var t = Math.max(today(), 1), rows = [], seen = {};
    for (var n = t; n >= 1; n--) { var e = entryForDay(n); if (seen[e.id]) continue; seen[e.id] = 1; rows.push({ e: e, d: prettyDate(dateOfDay(n)), from: '#/archive' }); }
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
  }

  // ---------- router ----------
  function route() {
    if (!DATA) return;
    var h = location.hash.replace(/^#\/?/, ''), tab = h.split('/')[0] || 'today';
    if (synth) synth.cancel();
    if (tab === 'w') vWord(decodeURIComponent(h.split('/')[1] || ''));
    else if (tab === 'review') vReview();
    else if (tab === 'saved') vSaved();
    else if (tab === 'archive') vArchive();
    else { tab = 'today'; vToday(); }
    var cur = tab === 'w' ? (sessionStorage.getItem('wotd-back') || '#/archive').replace('#/', '') : tab;
    [].forEach.call(document.querySelectorAll('.tabs a'), function (a) {
      if (a.dataset.tab === cur) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    paintDot();
  }
  function paintDot() {
    var dot = document.getElementById('review-dot');
    if (dot) dot.hidden = !(DATA && store.get('reviewed', '') !== riyadhDate() && reviewItems().length);
  }

  // ---------- interactions (one delegated listener) ----------
  var saveTimer = null;
  view.addEventListener('click', function (ev) {
    var t = ev.target.closest('button, a'); if (!t) return;
    if (t.dataset.say) { speak(t.dataset.say, t); return; }
    if (t.dataset.fav) {
      var favs = store.get('favs', []), id = t.dataset.fav, i = favs.indexOf(id);
      if (i >= 0) favs.splice(i, 1); else favs.push(id);
      store.set('favs', favs); t.setAttribute('aria-pressed', String(i < 0)); return;
    }
    if (t.dataset.rate) {
      var r = t.dataset.rate, eid = t.dataset.id, was = store.get('r:' + eid, null), now = was === r ? null : r;
      if (now) store.set('r:' + eid, now); else store.del('r:' + eid);
      [].forEach.call(t.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.rate === now)); });
      if (PUSH && PUSH.worker_url) fetch(PUSH.worker_url.replace(/\/$/, '') + '/rate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client: clientId(), id: eid, rating: now || 'none' }) }).catch(function () {});
      return;
    }
    if (t.dataset.reveal != null) {
      var card = t.closest('.card'); card.querySelector('.back-side').hidden = false; card.querySelector('.prompt').hidden = true; t.remove(); return;
    }
    if (t.dataset.from) sessionStorage.setItem('wotd-back', t.dataset.from);
  });
  view.addEventListener('input', function (ev) {
    var ta = ev.target; if (!ta.dataset || !ta.dataset.mine) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      var v = ta.value.trim(), note = view.querySelector('[data-saved-for="' + ta.dataset.mine + '"]');
      if (v) store.set('s:' + ta.dataset.mine, ta.value); else store.del('s:' + ta.dataset.mine);
      if (note) note.textContent = v ? 'Saved on this phone.' : '';
    }, 400);
  });

  // ---------- start ----------
  function topDate() { document.getElementById('top-date').textContent = prettyDate(riyadhDate(), false).replace(/^(\w+) (\d+)$/, '$2 $1'); }
  var shownDate = null;
  function refreshIfNewDay() { var d = riyadhDate(); if (d !== shownDate) { shownDate = d; topDate(); route(); } }
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && DATA) refreshIfNewDay(); });

  fetch('words.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (d) {
    DATA = d; shownDate = riyadhDate(); topDate(); route();
  }).catch(function () { view.innerHTML = '<p class="empty">Could not load the words. Check your connection and reopen WOTD.</p>'; });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});

  // ---------- daily alert (Web Push; on iPhone it works from the Home Screen app) ----------
  fetch('push/deployed.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (p) {
    if (p && p.worker_url && p.vapid_public) { PUSH = p; bellSetup(); }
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
