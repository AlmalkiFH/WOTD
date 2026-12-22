/* Aptly: one word or phrase a day, chosen for active use in writing and speech.
   The day's word is chosen on this phone (assets/pick.js) from your level, your history and your variety of English
   (American or British), all kept in IndexedDB so the service worker can name the same word in the 12:30 alert.
   Small things (favourites, ratings, words you've used, alert state) are kept in localStorage under
   "wotd:" keys, because ChE Mētis shares the same web address (almalkifh.github.io) and must never see or overwrite them. */
(function () {
  'use strict';
  var P = window.WOTD;
  var view = document.getElementById('view');
  var DATA = null, CAL = null, PUSH = null, PUSHFAIL = false;       // PUSH: the alert service's address and key
  var S = { profile: null, history: [], settings: { region: 'us' }, code: null };   // mirror of IndexedDB; code: the profile code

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

  // ---------- region, dates and history ----------
  function R() { return S.settings.region === 'uk' ? 'uk' : 'us'; }
  function V(e) { return P.view(e, R()); }
  function today() { return P.riyadhDate(); }
  function prettyDate(s, long) {
    var p = s.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return d.toLocaleDateString(R() === 'uk' ? 'en-GB' : 'en-US', long ? { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }
  // words.json is a small index (term, meaning, level, region); each word's full entry is entries/<id>.json, fetched
  // when it is shown and kept by the service worker for offline use. The hash in the URL refetches a corrected entry.
  var IDX = null, FULL = {};
  function byId(id) {
    if (!IDX) { IDX = {}; DATA.entries.forEach(function (e) { IDX[e.id] = e; }); }
    return IDX[id] || null;
  }
  function F(id) { return FULL[id] || byId(id); }            // the full entry if loaded, else its index line
  function need(ids) {
    var miss = ids.filter(function (id, i) { return id && !FULL[id] && byId(id) && ids.indexOf(id) === i; });
    return Promise.all(miss.map(function (id) {
      return fetch('entries/' + encodeURIComponent(id) + '.json?h=' + (byId(id).h || ''))
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (x) { x._h = byId(id).h; FULL[id] = x; }).catch(function () {});   // offline and never opened: the index line will do
    }));
  }
  function histOn(date) { for (var i = 0; i < S.history.length; i++) if (S.history[i].date === date) return S.history[i]; return null; }
  function lastRec(id) { var best = null; S.history.forEach(function (h) { if (h.id === id && (!best || h.date > best.date)) best = h; }); return best; }
  function reload() {
    return Promise.all([P.kvGet('profile'), P.historyAll(), P.kvGet('settings')]).then(function (r) {
      S.profile = r[0] || null; S.history = r[1]; S.settings = r[2] || { region: 'us' };
      if (S.profile && S.profile.theta0 == null) { if (DATA) return upgradeProfile(); }
      else if (S.profile) P.migrate(S.profile);
    });
  }
  // Profiles from before version 6 kept a running level, which a rating tapped on and off could push again and again.
  // Rebuild it once from the test result plus the ratings shown on this phone (one per word), then save.
  function upgradeProfile() {
    var p = S.profile, rated = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('wotd:r:') === 0) { var v = JSON.parse(localStorage.getItem(k)); if (v) rated.push({ id: k.slice(7), r: v }); }
      }
    } catch (_) {}
    p.theta0 = p.edge != null ? p.edge : (p.theta != null ? p.theta : 4); p.sigma0 = 0.6; p.rated = rated;
    P.relevel(p, DATA);
    return P.kvSet('profile', p);
  }
  function ensureToday() { return P.todayPick(DATA).then(function (rec) { return reload().then(function () { scheduleSync(); return rec; }); }); }
  function saveProfile() { return P.kvSet('profile', S.profile).then(reload).then(function () { scheduleSync(); }); }
  function loadCal() {
    if (CAL) return Promise.resolve(CAL);
    return fetch('calibration.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (c) { CAL = c; return c; });
  }
  function usedIt() { return store.get('usedIt', {}); }          // id -> date you said you used it

  // ---------- helpers ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // the entries are typed with straight quotes; the page sets them as print does (one character for one, so places in
  // the text stay the same). Codes, links and comparisons use the text as typed.
  function curl(s) {
    return String(s).replace(/(^|[\s(\[\u2018\u2014])"/g, '$1\u201c').replace(/"/g, '\u201d')
      .replace(/(^|[\s(\[\u201c\u2014])'(?!\d0s|(?:em|til|tis|twas|cause)\b)/gi, '$1\u2018').replace(/'/g, '\u2019');
  }
  function tx(s) { return esc(curl(s)); }
  function markTerm(sentence, term) {
    var m = P.findTerm(sentence, term), c = curl(sentence);
    return m ? esc(c.slice(0, m.i)) + '<mark>' + esc(c.substr(m.i, m.n)) + '</mark>' + esc(c.slice(m.i + m.n)) : esc(c);
  }
  function perMillionText(fz) {
    var pm = P.perMillion(fz);
    if (pm >= 1) { var r = pm >= 10 ? Math.round(pm) : Math.round(pm * 10) / 10; return 'about ' + r + (r === 1 ? ' use' : ' uses') + ' per million words'; }
    return 'about 1 use in every ' + Math.round(1 / pm) + ' million words';
  }
  // how common a word is, as a chip beside the part of speech: four bars, filled by commonness; tap for the number
  function freqFlair(e) {
    var lv, tip;
    if (e.fz != null) {
      lv = e.fz >= 4 ? 4 : e.fz >= 3 ? 3 : e.fz >= 2 ? 2 : 1;           // Zipf 4 = 10 per million, 2 = 0.1
      tip = perMillionText(e.fz).replace(/^a/, 'A') + ' of English, counting all its forms.';
    } else if (e.level != null) {
      lv = e.level <= 2 ? 4 : e.level <= 4 ? 3 : e.level <= 6 ? 2 : 1;
      tip = ['', 'A very common', 'A very common', 'A common', 'A common', 'An uncommon', 'An uncommon', 'A rare'][e.level] + ' phrase in English.';
    } else return '';
    var name = ['', 'Rare', 'Uncommon', 'Common', 'Everyday'][lv], bars = '';
    for (var i = 1; i <= 4; i++) bars += '<rect x="' + (i * 4.5 - 4.5) + '" y="' + (13 - i * 3) + '" width="3" height="' + (i * 3) + '" rx="1"' + (i <= lv ? '' : ' class="off"') + '/>';
    return '<button type="button" class="freq-chip" data-freq="' + esc(tip) + '" title="' + esc(tip) + '" aria-label="' + esc(name + '. ' + tip) + '">'
      + '<svg viewBox="0 0 17 13" aria-hidden="true">' + bars + '</svg>' + name + '</button>';
  }
  // YouGlish finds the word in real YouTube clips, filtered to American or British speakers
  function youglish(term) {
    var t = term.replace('...', '').replace(/\bone's\b/, 'your').trim();      // people say "cut your losses", not "one's"
    if (/\bsomething\b/.test(t)) { var parts = t.split(/\s*\bsomething\b\s*/); t = parts[0].length >= parts[1].length ? parts[0] : parts[1]; }
    return 'https://youglish.com/pronounce/' + encodeURIComponent(t.trim()) + '/english/' + R();
  }
  var ICON = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 4V5.5l-4.5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4M6 12v7h12v-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    skip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l7 6-7 6zM16 6v12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    video: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="6" width="17" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 9.5v5l4.5-2.5z" fill="currentColor"/></svg>',
    arrow: '<svg class="arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5.5M11 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pen: '<svg class="hi" viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 4.5l4 4L9 19H5v-4zM13.5 6.5l4 4"/></svg>',
    talk: '<svg class="hi" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5h14A1.5 1.5 0 0 1 20.5 7v8a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z"/></svg>',
    target: '<svg class="hi" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1.2" class="fill"/></svg>',
  };
  var toastTimer = null;
  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 3400);
  }

  // ---------- speech (the phone's own voice, American or British) ----------
  var synth = window.speechSynthesis;
  function pickVoice() {
    if (!synth) return null;
    var uk = R() === 'uk', re = uk ? /^en[-_](GB|UK)/i : /^en[-_]US/i;
    var vs = synth.getVoices().filter(function (v) { return re.test(v.lang); });
    var pref = uk ? ['Daniel', 'Kate', 'Serena', 'Arthur', 'Martha', 'Stephanie', 'Google UK English', 'Microsoft Libby', 'Microsoft Ryan', 'Microsoft Sonia']
                  : ['Samantha', 'Ava', 'Allison', 'Susan', 'Alex', 'Google US English', 'Microsoft Aria', 'Microsoft Jenny'];
    for (var i = 0; i < pref.length; i++) for (var j = 0; j < vs.length; j++) if (vs[j].name.indexOf(pref[i]) === 0) return vs[j];
    return vs.filter(function (v) { return v.localService; })[0] || vs[0] || null;
  }
  if (synth && 'onvoiceschanged' in synth) synth.onvoiceschanged = function () {};
  function speak(text, btn) {
    if (!synth) return;
    synth.cancel();
    var u = new SpeechSynthesisUtterance(text.replace(/\.\.\./g, ''));
    var v = pickVoice(); u.lang = R() === 'uk' ? 'en-GB' : 'en-US'; u.rate = 0.9; if (v) u.voice = v;
    [].forEach.call(document.querySelectorAll('.play.speaking'), function (b) { b.classList.remove('speaking'); });
    if (btn) { btn.classList.add('speaking'); u.onend = u.onerror = function () { btn.classList.remove('speaking'); }; }
    synth.speak(u);
  }
  function playBtn(text, label) {
    if (!synth) return '';
    return '<button class="play" type="button" data-say="' + esc(text) + '" aria-label="' + esc(label) + '">' + ICON.play + '</button>';
  }

  // what the word goes with; many phrases also list themselves, which says nothing
  function goesWith(e) { return (e.pairs || []).filter(function (p) { return p.toLowerCase() !== e.term.toLowerCase(); }); }

  // ---------- the entry ----------
  // the line above the headword: what today's entry is, or the way back
  function kicker(e, opts) {
    return opts.back ? '<a class="back" href="' + opts.back + '">' + ICON.arrow + 'Back</a>'
      : '<span>' + (e.kind === 'phrase' ? 'Phrase of the day' : 'Word of the day') + '</span>';
  }
  function entryHTML(e0, rec, opts) {
    opts = opts || {};
    if (!e0.write) {                       // offline and this word was never opened: the index line is all we have
      var v = V(e0);
      return '<article class="entry"><p class="kicker">' + kicker(v, opts) + '</p>'
        + '<div class="headword"><h1' + (v.term.length > 16 ? ' class="long"' : '') + '>' + tx(v.term) + '</h1></div>'
        + '<p class="meaning">' + tx(v.meaning) + '</p>'
        + '<p class="small muted">The examples and notes load when you’re back online.</p></article>';
    }
    var e = V(e0), favs = store.get('favs', []), fav = favs.indexOf(e.id) >= 0;
    var rating = store.get('r:' + e.id, null), used = usedIt()[e.id];
    var h = '<article class="entry"><p class="kicker">' + kicker(e, opts)
      + (rec ? '<span class="day">' + (rec.no ? 'No. ' + esc(rec.no) : '') + (opts.isToday ? '' : (rec.no ? ', ' : '') + esc(prettyDate(rec.date))) + '</span>' : '') + '</p>';
    h += '<div class="headword"><h1' + (e.term.length > 16 ? ' class="long"' : '') + '>' + tx(e.term).replace(/-/g, '-&#8288;') + '</h1>'
      + '<button class="star" type="button" data-fav="' + e.id + '" aria-pressed="' + fav + '" aria-label="Save to favourites">' + ICON.star + '</button></div>';
    h += '<p class="sound"><span class="ipa">' + esc(e.ipa) + '</span>'
      + (e.respell ? ' <span class="respell" title="Say it like this; the capitals are stressed">' + esc(e.respell) + '</span>' : '')
      + playBtn(e.term, 'Hear ' + e.term) + '</p>';
    if (e.say_note) h += '<p class="say-note">' + tx(e.say_note) + '</p>';
    h += '<div class="gram"><span><i class="pos">' + esc(e.pos) + '</i>, <span class="reg">' + esc(e.register) + '</span></span>' + freqFlair(e)
      + (e.region && e.region !== 'both' ? '<span class="region">' + (e.region === 'uk' ? FLAG.uk + 'British' : FLAG.us + 'American') + '</span>' : '') + '</div>';
    h += '<p class="meaning">' + tx(e.meaning) + '</p>';
    if (e.hook) h += '<p class="hook">' + tx(e.hook) + '</p>';
    h += '<section class="sec"><h2>' + ICON.pen + 'In writing</h2><p class="ex"><q>' + markTerm(e.write, e.term) + '</q></p></section>';
    h += '<section class="sec"><h2>' + ICON.talk + 'In speech</h2><p class="ex"><q>' + markTerm(e.speak, e.term) + '</q>' + playBtn(e.speak, 'Hear the sentence') + '</p>'
      + '<p class="wild"><a href="' + youglish(e.term) + '" target="_blank" rel="noopener">' + ICON.video + 'Hear it in real videos (' + (R() === 'uk' ? 'British' : 'American') + ' speakers)</a></p></section>';
    if (goesWith(e).length) h += '<section class="sec"><h2>Goes with</h2><ul class="pairs">' + goesWith(e).map(function (p) { return '<li>' + tx(p) + '</li>'; }).join('') + '</ul></section>';
    h += '<section class="sec confuse"><h2>Not to be confused with <span class="vs">' + tx(e.confuse.with) + '</span></h2><p>' + tx(e.confuse.note) + '</p></section>';
    h += relatedHTML(e);
    if (e.etymology) h += '<section class="sec origin"><h2>Where it comes from</h2><p>' + tx(e.etymology) + '</p>'
      + (e.mnemonic ? '<p class="mnemonic"><span>Remember it</span>' + tx(e.mnemonic) + '</p>' : '') + '</section>';
    h += '<section class="today-box"><h2>' + ICON.target + 'Use it today</h2><p>' + tx(e.today) + '</p>'
      + '<button class="used-btn' + (used ? ' on' : '') + '" type="button" data-used="' + e.id + '" aria-pressed="' + !!used + '">' + ICON.check
      + '<span>' + (used ? 'Used it ' + esc(prettyDate(used)) : 'I used it') + '</span></button></section>';
    h += '<section class="sec"><h2>This one was</h2><div class="rate" role="group" aria-label="Rate this entry">'
      + [['easy', 'Too easy'], ['right', 'Just right'], ['obscure', 'Too obscure']].map(function (r) {
        return '<button type="button" data-rate="' + r[0] + '" data-id="' + e.id + '" aria-pressed="' + (rating === r[0]) + '">' + r[1] + '</button>';
      }).join('') + '</div><p class="small muted rate-note">Each rating fine-tunes the level your words are chosen from.</p></section>';
    h += '<div class="entry-acts"><button class="btn" type="button" data-share="' + e.id + '">' + ICON.share + 'Share</button>'
      + (S.profile ? '<button class="btn" type="button" data-skip="' + e.id + '"' + (opts.isToday ? ' data-today="1"' : '') + ' aria-expanded="false">' + ICON.skip + 'Skip this word</button>' : '') + '</div>';
    if (!S.profile) h += '<p class="small muted nudge-test">Words are in default order. <a href="#/level">Take the 20-swipe test</a> to match them to your level.</p>';
    return h + '</article>';
  }

  // related words, grouped by kind; a word that is also in Aptly links to its entry
  function relatedHTML(e) {
    var rel = e.related || [];
    if (!rel.length) return '';
    var byTerm = {};
    (DATA ? DATA.entries : []).forEach(function (x) { byTerm[x.term.toLowerCase()] = x.id; });
    var groups = [['synonym', 'Similar'], ['antonym', 'Opposite'], ['same root', 'Same root']], h = '';
    groups.forEach(function (g) {
      var ws = rel.filter(function (r) { return r.rel === g[0]; });
      if (!ws.length) return;
      h += '<li><span class="rel-kind">' + g[1] + '</span> <span>' + ws.map(function (r) {
        var id = byTerm[String(r.w).toLowerCase()];
        return id && id !== e.id ? '<a href="#/w/' + encodeURIComponent(id) + '">' + tx(r.w) + '</a>' : tx(r.w);
      }).join(', ') + '</span></li>';
    });
    return '<section class="sec related"><h2>Related</h2><ul>' + h + '</ul></section>';
  }

  var CREDITS = [
    'Open English WordNet 2024 (McCrae et al.), CC BY 4.0: meanings and senses.',
    'Wiktionary, via kaikki.org (Ylonen 2022), CC BY-SA 4.0: usage labels and word origins; no text is copied.',
    'wordfreq 3 (Speer 2022), CC BY-SA 4.0: word frequency.',
    'Word prevalence norms for 62,000 English lemmas (Brysbaert, Mandera, McCormick &amp; Keuleers 2019, <i>Behavior Research Methods</i> 51): how widely words are known.',
    'Age-of-acquisition ratings for 30,000 English words (Kuperman, Stadthagen-Gonzalez &amp; Brysbaert 2012, <i>Behavior Research Methods</i> 44).',
    'Concreteness ratings for 40 thousand English lemmas (Brysbaert, Warriner &amp; Kuperman 2014, <i>Behavior Research Methods</i> 46).',
    'How many words do we know? (Brysbaert, Stevens, Mandera &amp; Keuleers 2016, <i>Frontiers in Psychology</i> 7): the native-speaker range.',
    'CEFR-J Wordlist 1.5 (Tono Laboratory, TUFS) and Octanove Vocabulary Profile C1/C2 (CC BY-SA 4.0): CEFR levels.',
    'NAWL 1.2 and BSL 1.2 (Browne &amp; Culligan), CC BY-SA 4.0: academic and business words.',
    'CMU Pronouncing Dictionary (BSD); ipa-dict (MIT); VarCon (SCOWL): syllables, pronunciation checks, British spellings.',
    'List of Dirty, Naughty, Obscene and Otherwise Bad Words (LDNOOBW), CC BY 4.0: safety screening.',
    'EB Garamond font, SIL Open Font License.'
  ];

  // ---------- the level scale ----------
  // Your level on the CEFR scale (A1 to C2, then the native-speaker range), the scale TOEFL and IELTS map to. Levels
  // you have reached are filled; the one you are working through is filled part way.
  var CELLS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'Native'];
  function levelOf(prof) { return DATA && DATA.scale ? P.cefr(P.effectiveEdge(prof), DATA.scale) : null; }
  function towards(c) {
    if (!c.next) return '';
    var pct = Math.min(90, Math.round(c.pct * 10) * 10);
    return pct ? 'about ' + pct + '% of the way to ' + c.next : 'next: ' + c.next;
  }
  function levelText(c) { var t = towards(c); return c.code + (t ? ', ' + t : ''); }
  function scaleHTML(prof) {
    var c = levelOf(prof); if (!c) return '';
    var x = Math.min(c.x, 7), txt = P.windowText(prof), daily = P.dailyLevels(prof, DATA.scale), cells = '';
    // the marker sits inside the cell you are working through (not on the shared scale, which the gaps between cells
    // would throw off), at how far through that level you are
    var now = Math.min(CELLS.length - 1, Math.floor(x));
    CELLS.forEach(function (n, i) {
      var f = Math.max(0, Math.min(1, x - i));
      cells += '<span class="cell-wrap' + (i === now ? ' now' : '') + '"><span class="cell"><i style="width:' + Math.round(f * 100) + '%"></i></span>'
        + (i === now ? '<span class="marker" style="left:clamp(3px, ' + (f * 100).toFixed(1) + '%, calc(100% - 3px))"></span>' : '') + '</span>';
    });
    // the word list is written for advanced learners; say so if your level is well below where it starts
    var easiest = Math.min.apply(null, DATA.entries.map(P.coord).filter(function (v) { return v != null; }));
    var below = P.deliveryPoint(prof) < easiest - 0.75;
    return '<div class="lvl"><p class="lvl-code">' + esc(c.code) + '</p><p class="lvl-desc">' + esc(c.desc)
      + (!towards(c) ? '' : c.pct < 0.05 ? '. Next: ' + esc(c.next) : ', ' + esc(towards(c))) + '</p></div>'
      + '<div class="scale" role="img" aria-label="Your level: ' + esc(levelText(c)) + '.">'
      + '<div class="cells">' + cells + '</div>'
      + '<div class="labels">' + CELLS.map(function (n) { return '<span>' + n + '</span>'; }).join('') + '</div></div>'
      + '<p class="scale-note">Daily words: ' + (daily.indexOf('beyond') >= 0 ? 'rarer than the C2 word lists' : daily + ' level')
      + ', used about ' + txt.from + '&ndash;&#8288;' + txt.to + ' times per million words of English.</p>'
      + (below ? '<p class="small">Aptly’s word list starts at about ' + P.wordLevel(easiest, DATA.scale) + ', so for now your words will be harder than this.</p>' : '');
  }
  var FLAG = { us: '<span class="flag" aria-hidden="true">🇺🇸</span>', uk: '<span class="flag" aria-hidden="true">🇬🇧</span>' };
  function regionSwitch() {
    var r = R();
    return '<div class="seg" role="group" aria-label="Variety of English">'
      + '<button type="button" data-region="us" aria-pressed="' + (r === 'us') + '">' + FLAG.us + 'American</button>'
      + '<button type="button" data-region="uk" aria-pressed="' + (r === 'uk') + '">' + FLAG.uk + 'British</button></div>';
  }

  // ---------- views ----------
  // Each view is built once its data is in. If you have moved on meanwhile (a slow signal), it must not appear over the
  // page you are on now: every view keeps the number of its visit (routeSeq) and shows itself only if that still holds.
  function vToday() {
    var visit = routeSeq;
    return ensureToday().then(function (rec) {
      var id = (byId(rec.id) || P.entryForDay(DATA, rec.day)).id;
      return need([id]).then(function () { if (visit !== routeSeq) return; view.innerHTML = entryHTML(F(id), rec, { isToday: true }) + '<div id="alert-here">' + alertLine() + '</div>'; cardSoon(id); });
    });
  }
  function vWord(id) {
    var e = byId(id), visit = routeSeq; if (!e) return vToday();
    return need([id]).then(function () {
      if (visit !== routeSeq) return;
      view.innerHTML = entryHTML(F(id), lastRec(id), { back: here.tab === 'today' || here.tab === 'review' ? '#/' + here.tab : '#/library', label: e.kind === 'phrase' ? 'Phrase' : 'Word' });
      document.title = V(e).term + ' \u00b7 Aptly';
      cardSoon(id);
    });
  }

  // ---------- review ----------
  // Which words are due, what is asked each day and when a word comes back after your answer is worked out in pick.js
  // (reviewDay, reviewAnswer). Your answers are kept in wotd:rev { id: state } and synced with the profile.
  function reviews() { return store.get('rev', {}); }
  function leaveOut() {                      // words that have no place in Review: today's, the ones you use, the ones you skipped
    var out = {}, r = histOn(today()); if (r) out[r.id] = 1;
    Object.keys(usedIt()).concat((S.profile && S.profile.skipped) || []).forEach(function (id) { out[id] = 1; });
    return out;
  }
  // the day's cards and questions are fixed the first time they are needed, so an answer or a sync does not shuffle the
  // rest. wotd:revDay (this device only) = { d: the day, cards: [id], ask: [id], quiz: { id: the answer you tapped } }
  function reviewDay() {
    var t = today(), r = store.get('revDay', null);
    if (r && r.d === t && r.cards && r.ask) return r;
    var out = leaveOut(), plan = P.reviewDay(S.history.filter(function (h) { return byId(h.id); }), reviews(), t, out), cards = plan.cards;
    // on a quiet day, saved words fill up to two
    var favs = store.get('favs', []).filter(function (id) { return byId(id) && !out[id] && cards.indexOf(id) < 0 && plan.ask.indexOf(id) < 0; });
    for (var i = 0; cards.length < 2 && i < favs.length; i++) cards.push(favs[(S.history.length + i) % favs.length]);
    r = { d: t, cards: cards, ask: plan.ask, quiz: {} };
    if (cards.length || plan.ask.length) store.set('revDay', r);
    return r;
  }
  function reviewItems() {
    var t = today(), out = leaveOut(), rev = reviews();
    return reviewDay().cards.filter(function (id) { return byId(id) && !out[id]; }).map(function (id) {
      var h = lastRec(id), n = h ? P.daysBetween(h.date, t) : 0, st = rev[id];
      return { id: id, when: n > 0 ? n + (n === 1 ? ' day ago' : ' days ago') : 'From your favourites', done: st && st.on === t ? st : null };
    });
  }
  function inDays(date) { var n = P.daysBetween(today(), date); return n <= 0 ? 'today' : n === 1 ? 'tomorrow' : 'in ' + n + ' days'; }
  function recallText(st) {
    return !st.ok ? 'It comes back ' + inDays(st.due) + '.' : st.due === null ? 'Learned: you still knew it a month on, so it stops coming back.' : 'Good. It comes back ' + inDays(st.due) + '.';
  }
  function setReview(id, ok) {
    var rev = reviews(), h = lastRec(id), t = today();
    rev[id] = P.reviewAnswer(P.reviewState(h ? h.date : t, rev[id]), ok, t);
    store.set('rev', rev); scheduleSync(); paintDot();
    var c = document.getElementById('coming'); if (c) c.innerHTML = comingHTML();
    return rev[id];
  }
  // the next few words to come back, with when
  function comingHTML() {
    var t = today(), day = reviewDay(), rev = reviews(), shown = {}, q = P.reviewQueue(S.history, rev, t, leaveOut());
    day.cards.concat(day.ask).forEach(function (id) { if (!(rev[id] && rev[id].on === t)) shown[id] = 1; });       // still on this page, not answered yet
    var rows = q.due.filter(function (x) { return !shown[x.id]; }).map(function (x) { return { id: x.id, due: P.addDays(t, 1) }; })
      .concat(q.coming.filter(function (x) { return !shown[x.id]; }));
    var now = histOn(t);                       // today's word, unless it has come back from long ago with a schedule of its own
    if (now && !rev[now.id] && !usedIt()[now.id]) rows.push({ id: now.id, due: P.addDays(t, P.WAITS[0]) });
    rows = rows.filter(function (x) { return byId(x.id); }).sort(function (a, b) { return a.due < b.due ? -1 : a.due > b.due ? 1 : 0; }).slice(0, 4);
    if (!rows.length) return '';
    return '<h2 class="sub-title">Coming up</h2><ul class="upnext">' + rows.map(function (x) {
      return '<li><a href="#/w/' + x.id + '"><span class="t">' + tx(V(byId(x.id)).term) + '</span><span class="d">' + inDays(x.due) + '</span></a></li>';
    }).join('') + '</ul>';
  }
  // Fill-the-gap questions: the day's words (never the ones on its cards, which give them away), each in its own sentence
  // with the word taken out. Wrong answers that would also be right (its synonyms) are left out. A right answer counts
  // as knowing the word, a wrong one brings it back sooner.
  function quizItems() {
    var t = today(), uniq = [], seen = {};
    S.history.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (h) { if (h.date < t && byId(h.id) && !seen[h.id]) { seen[h.id] = 1; uniq.push(V(byId(h.id))); } });
    if (uniq.length < 3) return [];
    var out = leaveOut();
    return reviewDay().ask.filter(function (id) { return !out[id]; }).map(function (id) {
      var e = byId(id) && V(F(id)), rnd = P.rng('quiz|' + t + '|' + id);        // the same question all day
      function shuffle(a) { for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)), x = a[i]; a[i] = a[j]; a[j] = x; } return a; }
      var ex = e && e.write && e.speak ? shuffle([e.write, e.speak]).map(function (s) { return { s: s, at: P.findTerm(s, e.term) }; }).filter(function (x) { return x.at; })[0] : null;
      if (!ex) return null;                                                      // offline and never opened, or the word can't be found in it
      var same = (e.related || []).filter(function (r) { return r.rel === 'synonym'; }).map(function (r) { return String(r.w).toLowerCase(); });
      function far(x) { return x.kind !== e.kind ? 2 : x.pos !== e.pos ? 1 : 0; }           // an adjective among adjectives
      var others = shuffle(uniq.filter(function (x) { return x.id !== e.id && same.indexOf(x.term.toLowerCase()) < 0; }))
        .sort(function (a, b) { return far(a) - far(b); }).slice(0, 2).map(function (x) { return x.term; });
      var c = curl(ex.s);
      return others.length ? { id: id, before: c.slice(0, ex.at.i), after: c.slice(ex.at.i + ex.at.n), gone: c.substr(ex.at.i, ex.at.n), answer: e.term, opts: shuffle([e.term].concat(others)) } : null;
    }).filter(Boolean);
  }
  function vReview() {
    var visit = routeSeq;
    return ensureToday().then(function () {
      return need(reviewDay().cards.concat(reviewDay().ask));
    }).then(function () {
      if (visit !== routeSeq) return;
      var items = reviewItems(), quiz = quizItems(), answered = reviewDay().quiz || {};
      store.set('reviewed', today()); paintDot(); scheduleSync();
      var h = '<h1 class="page-title">Review</h1>';
      h += items.length ? '<p class="lede">Before you look, say the meaning and one sentence using it, out loud or in your head.</p>'
        : '<p class="lede">Nothing to review today.</p><p>A word first comes back here 3 days after its day, then 10 and 30 days later for as long as you know it. Saved words fill the quiet days; words you’ve marked “I used it” don’t need to.</p>'
        + '<ol class="steps" aria-hidden="true"><li>3 days</li><li>10 days</li><li>30 days</li></ol>';
      items.forEach(function (it) {
        var e = V(F(it.id)), full = '<a class="btn" href="#/w/' + e.id + '">Full entry</a>';
        h += '<article class="card" data-card="' + e.id + '"><p class="when">' + it.when + '</p><p class="t">' + tx(e.term) + '</p>'
          + '<p class="prompt"' + (it.done ? ' hidden' : '') + '>What does it mean, and what does it go with?</p>'
          + '<div class="back-side"' + (it.done ? '' : ' hidden') + '><p class="m">' + tx(e.meaning) + '</p>'
          + (goesWith(e).length ? '<p><i class="run-in">Goes with</i> ' + tx(goesWith(e).slice(0, 3).join('; ')) + '</p>' : '')
          + (e.speak ? '<p><q>' + markTerm(e.speak, e.term) + '</q></p>' : '') + '</div>'
          + (it.done ? recallNote(it.done, e.id) : '<div class="acts"><button class="btn primary" type="button" data-reveal="' + e.id + '">Show</button>' + full + '</div>') + '</article>';
      });
      if (quiz.length) {
        h += '<h2 class="sub-title">Fill the gap</h2>';
        quiz.forEach(function (q) {
          h += '<article class="card quiz" data-q="' + q.id + '"><p class="qs">' + esc(q.before) + '<span class="gap" data-gone="' + esc(q.gone) + '">_____</span>' + esc(q.after) + '</p><div class="qopts">'
            + q.opts.map(function (o) { return '<button type="button" class="qopt" data-qa="' + esc(o) + '" data-ok="' + (o === q.answer ? 1 : 0) + '">' + tx(o) + '</button>'; }).join('')
            + '</div></article>';
        });
      }
      view.innerHTML = h + '<div id="coming">' + comingHTML() + '</div>';
      quiz.forEach(function (q) { if (answered[q.id]) showQuiz(view.querySelector('[data-q="' + q.id + '"]'), answered[q.id]); });
    });
  }
  function recallNote(st, id) { return '<p class="recall-note">' + recallText(st) + ' <a href="#/w/' + id + '">Full entry</a></p>'; }
  function reveal(card) {
    var id = card.dataset.card, acts = card.querySelector('.acts');
    card.querySelector('.back-side').hidden = false; card.querySelector('.prompt').hidden = true;
    acts.className = 'acts recall'; acts.setAttribute('role', 'group'); acts.setAttribute('aria-label', 'Did you know it?');
    acts.innerHTML = '<button class="btn" type="button" data-recall="0">Not yet</button><button class="btn" type="button" data-recall="1">Knew it</button><a class="btn" href="#/w/' + id + '">Full entry</a>';
    acts.tabIndex = -1; acts.focus({ preventScroll: true });                   // the pressed button is gone: stay in the card
  }
  function recall(card, ok) {
    card.querySelector('.acts').outerHTML = recallNote(setReview(card.dataset.card, ok), card.dataset.card);
    focusNote(card);
  }
  function focusNote(card) { var n = card.querySelector('.recall-note'); if (n) { n.tabIndex = -1; n.focus({ preventScroll: true }); } }
  function listHTML(rows) {
    if (!rows.length) return '';
    var used = usedIt();
    return '<ul class="list">' + rows.map(function (r) {
      var e = V(r.e);
      return '<li><a href="#/w/' + e.id + '"><span class="h"><span class="t">' + tx(e.term) + '</span>'
        + (used[e.id] ? '<span class="used-tag">' + ICON.check + 'used</span>' : '')
        + '<span class="d">' + esc(r.d) + '</span></span><span class="m">' + tx(e.meaning) + '</span></a></li>';
    }).join('') + '</ul>';
  }
  // ---------- library (saved + archive in two sub-tabs) ----------
  var libTab = 'saved', libQuery = '';
  function vLibrary(sub, back) {
    if (sub === 'saved' || sub === 'archive') libTab = sub;
    if (!back) libQuery = '';
    function tab(id, name) {
      var on = libTab === id;
      return '<button type="button" role="tab" class="sub-tab' + (on ? ' active' : '') + '" data-lib="' + id + '" aria-selected="' + on + '" aria-controls="lib-body">' + name + '</button>';
    }
    var visit = routeSeq;
    return ensureToday().then(function () {
      if (visit !== routeSeq) return;
      view.innerHTML = '<h1 class="page-title">Library</h1><div class="sub-tabs" id="lib-tabs" role="tablist" aria-label="Library">' + tab('saved', 'Saved') + tab('archive', 'Archive') + '</div>'
        + '<div id="lib-body" role="tabpanel">' + libBody() + '</div>';
      if (libTab === 'archive') bindArchiveSearch();
    });
  }
  function libBody() {
    if (libTab === 'saved') return libSavedHTML();
    return libArchiveHTML();
  }
  function libSavedHTML() {
    var favs = store.get('favs', []).map(byId).filter(Boolean);
    favs.sort(function (a, b) { var ra = lastRec(a.id), rb = lastRec(b.id); return (rb ? rb.date : '') < (ra ? ra.date : '') ? -1 : 1; });
    if (!favs.length) return '<p class="empty">Tap the star ' + ICON.star + ' beside any word to keep it here. Saved words also come back in Review on quiet days.</p>';
    return '<p class="lede">' + favs.length + (favs.length === 1 ? ' word' : ' words') + ' saved.</p>' + listHTML(favs.map(function (e) {
      var r = lastRec(e.id); return { e: e, d: r ? prettyDate(r.date) : '' };
    }));
  }
  function libArchiveHTML() {
    var rows = [], seen = {};
    S.history.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (h) {
      var e = byId(h.id); if (!e || seen[h.id]) return; seen[h.id] = 1;
      rows.push({ e: e, d: prettyDate(h.date) });
    });
    archiveRows = rows;
    var nUsed = rows.filter(function (r) { return usedIt()[r.e.id]; }).length;
    return '<p class="lede">' + rows.length + (rows.length === 1 ? ' entry' : ' entries') + ' so far'
      + (nUsed ? ', ' + nUsed + ' put to use' : '') + '.</p>'
      + '<input class="search" type="search" id="q" placeholder="Search words and meanings" autocomplete="off" aria-label="Search the archive">'
      + '<div id="arch">' + listHTML(rows) + '</div><p class="empty" id="none" hidden>No match among the words you’ve had. You can ask for one in <a href="#/profile">Profile</a>.</p>';
  }
  var archiveRows = [];
  function bindArchiveSearch() {
    var q = document.getElementById('q'); if (!q) return;
    function filter() {
      libQuery = q.value;
      var s = q.value.trim().toLowerCase().replace(/[\u2018\u2019]/g, "'"), shown = 0;
      [].forEach.call(document.querySelectorAll('#arch li'), function (li, i) {
        var e = V(F(archiveRows[i].e.id)), ok = !s || (e.term + ' ' + e.meaning + ' ' + (e.pairs || []).join(' ')).toLowerCase().indexOf(s) >= 0;
        li.hidden = !ok; if (ok) shown++;
      });
      document.getElementById('none').hidden = shown > 0 || !archiveRows.length;
    }
    q.addEventListener('input', filter);
    if (libQuery) { q.value = libQuery; filter(); }
  }
  function wordList(label, ws) {
    if (!ws || !ws.length) return '';
    return '<p class="wl"><span class="wl-h">' + label + '</span> ' + ws.map(tx).join(', ') + '</p>';
  }
  function requests() { return (S.profile ? S.profile.requests : store.get('requests', [])) || []; }
  function saveRequests(list) {
    if (!S.profile) { store.set('requests', list); return Promise.resolve(); }
    S.profile.requests = list; return P.kvSet('profile', S.profile);
  }
  function requestsHTML() {
    var reqs = requests(), seen = {}, skipped = {}, next = false;
    if (!reqs.length) return '';
    S.history.forEach(function (h) { seen[h.id] = 1; });
    ((S.profile && S.profile.skipped) || []).forEach(function (id) { skipped[id] = 1; });
    return '<ul class="reqs">' + reqs.map(function (r) {
      var e = P.findEntry(DATA, r.term), st = !e ? 'waiting to be written' : seen[e.id] ? 'done' : skipped[e.id] ? 'skipped' : !S.profile ? 'ready: take the level test first' : next ? 'ready' : 'ready: it comes next';
      if (st.indexOf('ready') === 0) next = true;
      return '<li><span class="t">' + tx(r.term) + '</span><span class="st">' + st + '</span><button class="link" type="button" data-unreq="' + esc(r.term) + '" aria-label="Remove ' + esc(r.term) + '">Remove</button></li>';
    }).join('') + '</ul>';
  }
  function codeForm() {
    return '<form id="code-import" class="addw"><input type="text" id="code-import-in" maxlength="40" placeholder="e.g. R369 3VWV" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Profile code from another device"><button class="btn" type="submit">Use code</button></form>';
  }
  function vProfile() {
    var p = S.profile, nSeen = S.history.length, nUsed = Object.keys(usedIt()).length, nFav = store.get('favs', []).length, nLearned = P.reviewQueue(S.history, reviews(), today(), {}).learned;
    var h = '<h1 class="page-title">Profile</h1><p class="lede">' + nSeen + (nSeen === 1 ? ' word' : ' words') + ' so far, '
      + nUsed + ' used in real life, ' + (nLearned ? nLearned + ' learned, ' : '') + nFav + ' saved.</p>';
    h += '<section class="set"><h2>Your level</h2>';
    if (p) {
      h += scaleHTML(p);
      var ready = P.stockFor(p, DATA, S.history, R());
      h += '<p class="small">' + (ready >= 14 ? 'About ' + Math.floor(ready / 7) + ' weeks of words are' : !ready ? 'No words are' : ready === 1 ? 'One day of words is' : ready + ' days of words are')
        + ' ready at your level' + (ready ? '' : ' yet') + '. New ones are added regularly, for every level.</p>';
      h += '<details class="more"><summary>How the level works</summary><p class="small">CEFR is the scale TOEFL and IELTS scores map to, from A1 (beginner) to C2. You reach a level when you recognise about 80% of its words; the last cell is the native-speaker range.</p>';
      h += '<p class="small">Yours was set on ' + esc(prettyDate(p.at.slice(0, 10))) + (p.seeded ? ' from a seed code' : ' from 20 swipes')
        + (p.ratings ? ' and tuned by ' + p.ratings + (p.ratings === 1 ? ' rating' : ' ratings') : '') + '. Each “too easy”, “just right” or “too obscure” moves it a little, less as it settles.</p>';
      h += wordList('Words you know but don’t use', p.targetWords) + '</details>';
      h += '<p class="acts"><a class="btn" href="#/level">Redo the 20 swipes</a></p>';
    } else {
      h += '<p>You haven’t taken the level test yet, so daily words follow the default order.</p><p class="acts"><a class="btn primary" href="#/level">Take the 20-swipe test</a></p>';
    }
    h += '</section>';
    h += '<section class="set"><h2>Add a word</h2><p class="small">Met a word you want to own? If it’s already in Aptly, it becomes your next word; if not, it is written up with the next new words.</p>'
      + '<form class="addw" id="addw"><input type="text" id="addw-in" maxlength="40" placeholder="e.g. perfunctory" autocomplete="off" autocapitalize="none" aria-label="Word or phrase to add"><button class="btn" type="submit">Add</button></form>'
      + requestsHTML() + '</section>';
    h += '<section class="set"><h2>Your English</h2>' + regionSwitch()
      + '<p class="small">Sets spelling, pronunciation, voice and example sentences, and leaves out phrases only used in the other variety.</p></section>';
    if (alertState() !== 'none') h += '<section class="set"><h2>Daily alert</h2><p class="small">' + alertTime() + ', every day. Turn it on or off with the bell at the top.</p></section>';
    // one profile, one code: restores the profile on another device and keeps them in step; the widget follows it
    h += '<section class="set"><h2>' + (S.code ? 'Your profile code' : 'Your profile') + '</h2>';
    if (S.code) h += '<div class="code-row"><p class="sync-code" id="profile-code">' + esc(X.showCode(S.code)) + '</p>'
      + '<button class="btn" type="button" data-copycode="1">Copy code</button></div>'
      + '<p class="small muted" id="sync-status">' + esc(syncedText()) + '</p>'
      + '<p class="small">Enter it on another device and both stay in step: level, words, reviews, favourites, ratings, “used it” marks, requests and skips. The Home Screen widget follows it too. On iPhone, Safari and the Home Screen app keep separate data, so enter it in both.</p>'
      + '<p class="small">Your profile is kept at Aptly’s alert service under this code, with no name attached. Its level and requested words also guide which new words are written.</p>'
      + '<p class="acts"><button class="link danger" type="button" data-delprofile="ask">Delete from the service</button></p>'
      + '<div class="confirm" id="del-confirm" role="group" aria-label="Delete this profile?" hidden><p class="small">Deletes this profile from Aptly’s service, for every device that uses its code. Your words and level stay on this device, and no longer sync.</p>'
      + '<button class="btn danger" type="button" data-delprofile="yes">Delete</button><button class="btn" type="button" data-delprofile="no">Keep it</button></div>';
    else h += '<p class="small">Your profile is only on this device. Turn on sync to get a code that restores it on another device and keeps them in step. On iPhone, Safari and the Home Screen app keep separate data.</p><p class="acts"><button class="btn" type="button" data-synccode="1">Turn on sync</button></p>';
    h += '<p class="ask">Have a code from another device?</p>' + codeForm() + '<p class="small muted">An old 5-character seed code works here too.</p></section>';
    h += '<details class="more colophon"><summary>Version ' + VERSION + ' &middot; Sources and licences</summary>'
      + '<p>Aptly is free. Its words are written in-house; facts and scores come from these open sources:</p><ul>' + CREDITS.map(function (c) { return '<li>' + c + '</li>'; }).join('') + '</ul></details>';
    view.innerHTML = h;
    if (S.code && !syncBase().synced) scheduleSync(0);                 // the code on this page has to work on the other device
  }

  // ---------- the 20-swipe level test ----------
  var T = null;
  function vLevelIntro() {
    var redo = !!S.profile;
    view.innerHTML = '<div class="intro">'
      + '<p class="kicker"><span>' + (redo ? 'Redo your level' : 'Welcome to Aptly') + '</span></p>'
      + '<h1 class="page-title">Find your level</h1>'
      + '<p class="lede">20 words, one at a time, with no meanings. Say how well you know each one. The cards adapt as you go, so most of them land near your edge: the words worth learning next.</p>'
      + '<ul class="legend">'
      + '<li><span class="k k-use">' + ICON.arrow + '</span><span><b>Swipe right</b> if you use it.</span></li>'
      + '<li><span class="k k-know">' + ICON.arrow + '</span><span><b>Swipe up</b> if you know it but don’t use it.</span></li>'
      + '<li><span class="k k-unk">' + ICON.arrow + '</span><span><b>Swipe left</b> if you don’t know it.</span></li></ul>'
      + '<p class="small">Two of the 20 are made-up words, as in real vocabulary tests. Claiming to know one lowers your level a little, to allow for guessing.</p>'
      + '<div class="field"><span>Your English</span>' + regionSwitch() + '</div>'
      + '<p class="acts"><button class="btn primary" type="button" data-test="start">Start</button>'
      + (redo ? '<a class="btn" href="#/profile">Cancel</a>' : '<button class="btn" type="button" data-test="skip">Not now</button>') + '</p>'
      + (redo ? '' : '<div class="sec"><h2>Already use Aptly on another device?</h2><p class="small">Enter your profile code instead of taking the test.</p>' + codeForm() + '</div>')
      + '</div>';
  }
  function vLevelDeck() {
    document.body.classList.add('deck-open');
    view.innerHTML = '<div class="deck">'
      + '<div class="deck-top"><a class="link" href="' + (S.profile ? '#/profile' : '#/level') + '" data-test="quit">Quit</a><span id="deck-count"></span><button class="link" type="button" data-test="undo" id="undo">Undo</button></div>'
      + '<div class="progress"><span id="deck-bar"></span></div>'
      + '<div class="stage" id="stage"></div>'
      + '<div class="deck-btns">'
      + '<button type="button" class="dbtn unk" data-ans="unknown"><span>' + ICON.arrow + '</span>Don’t know</button>'
      + '<button type="button" class="dbtn know" data-ans="know"><span>' + ICON.arrow + '</span>Know it</button>'
      + '<button type="button" class="dbtn use" data-ans="use"><span>' + ICON.arrow + '</span>Use it</button></div></div>';
    nextCard();
  }
  function cardWord(c) {   // British spelling on the card when set to British English
    if (R() !== 'uk' || c.fake) return c.w;
    var b = CAL.bank.filter(function (x) { return x.w === c.w; })[0];
    return (b && b.uk) || c.w;
  }
  function nextCard() {
    if (!T) return;                       // you quit while the last card was still moving
    if (P.testDone(T.st)) return finishTest();
    T.card = P.testNextCard(T.st, CAL);
    var n = T.st.trials.length + 1, w = cardWord(T.card);
    document.getElementById('deck-count').textContent = 'Card ' + n + ' of ' + P.TEST.cards;
    document.getElementById('deck-bar').style.width = ((n - 1) / P.TEST.cards * 100) + '%';
    document.getElementById('undo').disabled = !T.st.trials.length;
    document.getElementById('stage').innerHTML = '<div class="swipe-card" id="card" tabindex="0" aria-label="' + esc(w) + '">'
      + '<span class="stamp s-use">Use it</span><span class="stamp s-unk">Don’t know</span><span class="stamp s-know">Know it</span>'
      + '<h1 class="sw-word' + (w.length > 12 ? ' long' : '') + '">' + esc(w) + '</h1>'
      + (n === 1 ? '<p class="sw-hint">Swipe the card, or use the buttons</p>' : '') + '</div>';
    T.busy = false;
    attachSwipe(document.getElementById('card'));
  }
  function answer(a) {
    if (!T || T.busy) return;
    T.busy = true;
    var card = document.getElementById('card');
    card.style.transition = 'transform .22s ease-out, opacity .22s ease-out';
    card.style.transform = a === 'use' ? 'translate(140%, 0) rotate(18deg)' : a === 'unknown' ? 'translate(-140%, 0) rotate(-18deg)' : 'translate(0, -120%)';
    card.style.opacity = '0';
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
      var d = dir(); if (d) return answer(d);
      card.style.transition = 'transform .25s cubic-bezier(.2,.8,.3,1.2)'; card.style.transform = '';
      sUse.style.opacity = sUnk.style.opacity = sKnow.style.opacity = 0;
    }
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
  }
  function finishTest() {
    var prof = P.testResult(T.st), hadToday = !!histOn(today()), old = S.profile;
    if (old) { prof.skipped = old.skipped || []; prof.requests = old.requests || []; }   // keep your skips and requests
    else prof.requests = store.get('requests', []);
    T = null; document.body.classList.remove('deck-open'); var visit = routeSeq;
    P.kvSet('profile', prof).then(reload).then(function () {
      scheduleSync(); if (visit !== routeSeq) return;
      var fk = prof.fakes, claimed = prof.fakesClaimed;
      var h = '<h1 class="page-title">Your level</h1>' + scaleHTML(prof);
      h += '<p class="small">' + (hadToday ? 'Today’s word stays as it is; your new level starts tomorrow.' : 'Your first word at this level is ready now.')
        + ' From here, every rating you give fine-tunes it.</p>';
      h += '<p class="small">Made-up words: <i>' + fk.map(function (f) { return esc(f.w); }).join('</i> and <i>') + '</i>. '
        + (claimed ? 'You marked ' + (claimed === 1 ? 'one' : 'both') + ' as known, so your level was lowered ' + (claimed === 1 ? 'a little' : 'a bit more') + ' to allow for guessing.' : 'You spotted both.') + '</p>';
      h += wordList('Know it, don’t use it (these come first)', prof.targetWords) + wordList('Don’t know', prof.unknownWords) + wordList('Use it already (skipped)', prof.usedWords);
      h += '<p class="acts"><a class="btn primary" href="#/today">See today’s word</a><a class="btn" href="#/profile">Profile</a></p>';
      view.innerHTML = h; window.scrollTo(0, 0);
    });
  }
  function vLevel() { var visit = routeSeq; return loadCal().then(function () { if (visit !== routeSeq) return; T = null; vLevelIntro(); }); }

  // ---------- the profile, live on every device that uses its code (assets/sync.js, push/worker.js /p/<code>) ----------
  // This device keeps working on its own copy; a sync sends what changed here, the service merges it with what changed
  // elsewhere (the later change of each thing wins) and sends the whole profile back, which is then written here.
  // It runs a moment after every change, when the app comes to the front, and when the app starts. Nothing this device
  // knows is dropped because the service's answer lacks it (its storage can be a minute behind): it is sent again.
  // "Delete from the service" turns the sync off (wotd:syncOff); the words and the level stay on this device.
  var X = window.AptlySync, SYNC = { busy: false, run: null, again: false, timer: null, last: store.get('syncLast', 0), error: null, fails: 0, repairs: 0 };
  function api(path, body) {
    return fetch(PUSH.worker_url.replace(/\/$/, '') + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok || (r.status === 410 && j.deleted)) return j;
          throw new Error('the profile service answered ' + r.status);
        });
      }, function () { throw new Error('the profile service can’t be reached'); });
  }
  function localState() {
    var ratings = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('wotd:r:') === 0) { var v = JSON.parse(localStorage.getItem(k)); if (v) ratings[k.slice(7)] = v; }
      }
    } catch (_) {}
    return { profile: S.profile, history: S.history, region: R(), favs: store.get('favs', []), ratings: ratings, usedIt: usedIt(), reviews: reviews(),
      reviewed: store.get('reviewed', null), requests: store.get('requests', []) };
  }
  function syncBase() { return store.get('syncBase', null) || { synced: false, entries: {} }; }
  function serviceReady() { return !!(PUSH && DATA && X); }
  function syncReady() { return serviceReady() && !!S.code; }
  // someone who only looks around leaves nothing at the service: a profile starts there with a level, a saved, rated or
  // used word, a review, a request or a second day, and when Profile is opened, which shows its code
  function begun() {
    if (store.get('syncBase', null) || S.profile || S.history.length > 1 || pageOf() === 'profile') return true;
    var st = localState();
    return [st.favs, st.ratings, st.usedIt, st.reviews, st.requests].some(function (x) { return Object.keys(x).length > 0; });
  }
  function relevelFn(p) { P.migrate(p); return P.relevel(p, DATA); }
  // force: also when nothing changed here (to fetch what changed on the other devices)
  function scheduleSync(ms, force) {
    if (!syncReady() || !begun()) return;
    if (!force) { var b = syncBase(), now = Date.now(); if (b.synced && !Object.keys(X.diff(X.values(localState(), b, now), b, now)).length) return; }
    clearTimeout(SYNC.timer); SYNC.timer = setTimeout(syncNow, ms == null ? 1200 : ms);
  }
  function syncNow() {
    if (!syncReady() || !begun()) return Promise.resolve();
    if (SYNC.busy) { SYNC.again = true; return SYNC.run; }
    SYNC.busy = true; clearTimeout(SYNC.timer);
    var base = syncBase(), now0 = Date.now(), st0 = localState(), again = {}, code = S.code;
    (base.resend || []).forEach(function (k) { if (base.entries[k]) again[k] = base.entries[k]; });      // what the last answer lacked
    var sent = X.merge(again, X.diff(X.values(st0, base, now0), base, now0));
    var known = { synced: base.synced, entries: X.merge(base.entries, sent) };
    SYNC.run = api('/p/' + code, { entries: sent, meta: X.meta(st0, known.entries) }).then(function (res) {
      if (code !== S.code) return;                                       // the code was changed meanwhile
      if (res.deleted) return stopSync().then(function () { toast('This profile was deleted at the service. Your words and level are still on this device.'); });
      // what changed here while the request was out is not lost: it goes on top, and out with the next sync
      var got = res.entries || {}, now1 = Date.now(), cur = localState(), during = X.diff(X.values(cur, known, now1), known, now1);
      var lost = Object.keys(X.missing(known.entries, got)).filter(function (k) { return (res.ignored || []).indexOf(k) < 0; });
      var fin = X.merge(X.merge(got, known.entries), during), st = X.apply(fin, relevelFn), fb = { synced: true, entries: fin };
      if (lost.length) fb.resend = lost;
      var differs = !X.same(X.values(st, fb, now1), X.values(cur, fb, now1));
      store.set('syncBase', fb); SYNC.last = Date.now(); store.set('syncLast', SYNC.last); SYNC.error = null; SYNC.fails = 0;
      SYNC.repairs = lost.length ? SYNC.repairs + 1 : 0;
      if (Object.keys(during).length || (lost.length && SYNC.repairs <= 3)) SYNC.again = true;
      if (differs) return writeState(st).then(rerender);
    }).catch(function (e) { SYNC.error = String(e && e.message || e); SYNC.fails++; }).then(function () {
      SYNC.busy = false; paintSync();
      if (SYNC.again && !SYNC.error) { SYNC.again = false; scheduleSync(1500, true); }        // the service stores a profile at most once a second
      else if (SYNC.error && SYNC.fails < 5 && !document.hidden) { SYNC.timer = setTimeout(syncNow, 8000 * Math.pow(2, SYNC.fails - 1)); }     // 8 s, 16 s, 32 s, 64 s
    });
    return SYNC.run;
  }
  // stop keeping this profile at the service: you deleted it there, here or on another device
  function stopSync() {
    clearTimeout(SYNC.timer); SYNC.again = false; SYNC.last = 0; SYNC.error = null;
    store.set('syncOff', true); store.del('syncBase'); store.del('syncLast'); S.code = null;
    return P.kvSet('code', null).then(function () { if (pageOf() === 'profile') route({ keep: true }); });
  }
  function startSync() {
    store.del('syncOff'); store.set('syncBase', { synced: false, entries: {} });
    return P.kvSet('code', X.newCode()).then(ensureCode).then(function () { scheduleSync(0, true); route({ keep: true }); });      // the old code was deleted
  }
  function deleteProfile() {
    if (!syncReady()) { toast('The profile service can’t be reached right now. Try again in a moment.'); return Promise.resolve(); }
    return api('/p/' + S.code + '/delete', {}).then(function (r) { if (!r.deleted) throw new Error(); return stopSync(); })
      .then(function () { toast('Deleted. Your words and level are still on this device.'); }, function () { toast('It could not be deleted right now. Try again in a moment.'); });
  }
  // write a synced profile into this device's storage
  function writeState(st) {
    var ops = [], have = {}, want = {};
    if (st.profile) ops.push(P.kvSet('profile', st.profile));
    if (st.region !== R()) { S.settings.region = st.region; ops.push(P.kvSet('settings', S.settings)); }
    S.history.forEach(function (h) { have[h.date] = h; });
    st.history.forEach(function (h) { want[h.date] = h; });
    Object.keys(have).forEach(function (d) { if (!want[d]) ops.push(P.historyDelete(d)); });
    st.history.forEach(function (h) {
      var o = have[h.date];
      if (!o || o.id !== h.id || o.no !== h.no || o.day !== h.day || o.theta !== h.theta || o.region !== h.region)
        ops.push(P.historyAdd({ date: h.date, id: h.id, no: h.no, day: h.day, theta: h.theta, region: h.region }));
    });
    store.set('favs', st.favs); store.set('usedIt', st.usedIt); store.set('rev', st.reviews);
    if (st.reviewed) store.set('reviewed', st.reviewed); else store.del('reviewed');
    if (!st.profile) store.set('requests', st.requests);
    var keep = {}; Object.keys(st.ratings).forEach(function (id) { keep[id] = 1; store.set('r:' + id, st.ratings[id]); });
    try {
      var gone = [];
      for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf('wotd:r:') === 0 && !keep[k.slice(7)]) gone.push(k); }
      gone.forEach(function (k) { localStorage.removeItem(k); });
    } catch (_) {}
    return Promise.all(ops).then(reload).then(paintDot);
  }
  // this device's profile code: kept in IndexedDB; a profile from before the sync had it in the profile itself
  function ensureCode() {
    if (store.get('syncOff', false)) { S.code = null; return Promise.resolve(); }
    return P.kvGet('code').then(function (c) {
      if (!c) { c = (S.profile && S.profile.code) || X.newCode(); return P.kvSet('code', c).then(function () { return c; }); }
      return c;
    }).then(function (c) { S.code = c; });
  }
  // take up a profile from another device: its code, or a 5-character seed code from before
  function useCode(raw) {
    var c = X.readCode(raw);
    if (c.length === 5) return applySeed(c.toUpperCase()).then(function (ok) {
      if (!ok) return toast('That seed code is not valid. Check it and try again.');
      route(); toast('Seed applied: your level is set. Your profile code stays as it is.');
    });
    if (!/^[a-z0-9]{8,40}$/.test(c)) { toast('Enter the profile code as shown on your other device.'); return Promise.resolve(); }
    if (c === S.code) { toast('This device already uses that profile.'); return Promise.resolve(); }
    if (!serviceReady()) { toast('The profile service can’t be reached right now. Try again in a moment.'); return Promise.resolve(); }
    return api('/p/' + c).then(function (res) {
      if (res.deleted) { toast('That profile was deleted.'); return; }
      if (!res.entries || !Object.keys(res.entries).length) { toast('No profile has that code. Check it and try again.'); return; }
      // today's word on this device was drawn without the profile: draw it again from the profile
      return P.historyDelete(today()).then(function () { return P.kvSet('code', c); }).then(function () {
        S.code = c; store.del('syncOff'); store.del('revDay'); store.set('syncBase', { synced: false, entries: {} });
        return reload().then(syncNow).then(function () { return syncBase().synced ? null : syncNow(); });      // the first may have been one already under way for the old code
      }).then(function () {
        route();
        toast(SYNC.error ? 'Profile code set. It will sync once the service can be reached.' : 'Profile restored. This device now shares it, and stays in step with the others.');
      });
    }).catch(function () { toast('The profile service can’t be reached right now. Try again in a moment.'); });
  }
  function paintSync() { var el = document.getElementById('sync-status'); if (el) el.textContent = syncedText(); }
  function syncedText() {
    if (!PUSH) return PUSHFAIL ? 'Not synced: the profile service can’t be reached right now.' : 'Checking…';
    if (SYNC.error && !SYNC.last) return 'Not synced yet: ' + SYNC.error + '.';
    if (!SYNC.last) return 'Not synced yet.';
    var min = Math.round((Date.now() - SYNC.last) / 60000);
    return (SYNC.error ? 'Last synced ' : 'Synced ') + (min < 1 ? 'just now' : min < 60 ? min + ' min ago' : min < 1440 ? Math.round(min / 60) + ' h ago' : Math.round(min / 1440) + ' days ago') + '.';
  }

  // ---------- seed (portable jump-start) ----------
  // An old 5-character seed code (level x 10 in base 36, variety, that day's word), still accepted by the profile code field.
  function decodeSeed(code) {
    code = String(code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (!DATA || code.length !== 5) return null;
    var theta = parseInt(code.slice(0, 2), 36) / 10, entry = DATA.entries[parseInt(code.slice(3), 36)];
    if (!(theta >= 0 && theta <= P.BANDS) || !/[01]/.test(code[2]) || !entry) return null;
    return { theta: theta, region: code[2] === '1' ? 'uk' : 'us', wordId: entry.id };
  }
  function applySeed(code) {
    var d = decodeSeed(code), t = today(), had = histOn(t);
    if (!d) return Promise.resolve(false);
    var p = S.profile || P.testResult(P.testStart());
    // the seed is the new starting point: ratings are counted from here (see P.setRating)
    p.theta = p.theta0 = p.edge = d.theta; p.sigma = p.sigma0 = 1; p.rated = []; p.seeded = t; p.at = t;
    S.settings.region = d.region; S.profile = p;
    return Promise.all([P.kvSet('profile', p), P.kvSet('settings', S.settings),
      P.historyAdd({ date: t, id: d.wordId, no: had ? had.no : S.history.length + 1, day: P.dayNumber(DATA.start, t), theta: d.theta, region: d.region })])
      .then(reload).then(function () { scheduleSync(); return true; });
  }

  // ---------- router ----------
  // Every page you open in the app gets { n: how many of Aptly's pages are behind it, tab: the tab it was opened from }
  // in the browser's history, so Back goes to the page you came from (a word, a search in the Library, Review), at the
  // place you left it.
  var TABS = ['today', 'review', 'library', 'profile'], NAMES = { review: 'Review', library: 'Library', profile: 'Profile', level: 'Find your level' };
  var routeSeq = 0, here = { n: 0, tab: 'today' }, places = {}, shownHash = '';
  function hashParts() { return location.hash.replace(/^#\/?/, '').split('/'); }
  function pageOf() { return hashParts()[0] || 'today'; }
  function remember(st, url) { here = st; try { history.replaceState(st, '', url); } catch (_) {} }
  function onHash() {
    var st = history.state, back = !!(st && typeof st.n === 'number'), page = pageOf();
    if (back) here = st; else remember({ n: here.n + 1, tab: TABS.indexOf(page) >= 0 ? page : here.tab });
    shownHash = location.hash;
    route({ moved: true, y: back ? places[shownHash] || 0 : 0, back: back });
  }
  // opts: moved (you went to this page), y (where to scroll), back, keep (the same page again: same place, no animation)
  function route(opts) {
    if (!DATA) return;
    opts = opts || {};
    var my = ++routeSeq, parts = hashParts(), tab = parts[0] || 'today', y = opts.keep ? window.scrollY : opts.y || 0, p;
    var moved = { saved: 'library/saved', archive: 'library/archive', settings: 'profile' }[tab];      // addresses from earlier versions
    if (moved) { remember({ n: here.n, tab: moved.split('/')[0] }, '#/' + moved); shownHash = location.hash; return route(opts); }
    if (synth && !opts.keep) synth.cancel();
    var open = opts.keep ? [].map.call(view.querySelectorAll('details'), function (x) { return x.open; }) : [];
    if (tab !== 'level') { T = null; document.body.classList.remove('deck-open'); }
    view.classList.toggle('still', !!opts.keep);
    document.title = NAMES[tab] ? NAMES[tab] + ' \u00b7 Aptly' : 'Aptly';
    // untested users now land on today with a subtle nudge instead of being redirected to #/level
    if (tab === 'w') { var id = ''; try { id = decodeURIComponent(parts[1] || ''); } catch (_) {} p = vWord(id); }
    else if (tab === 'review') p = vReview();
    else if (tab === 'library') p = vLibrary(parts[1], opts.back || opts.keep);
    else if (tab === 'profile') p = vProfile();
    else if (tab === 'level') p = vLevel();
    else { tab = 'today'; p = vToday(); }
    var cur = tab === 'w' ? here.tab : tab === 'level' ? 'profile' : tab;
    [].forEach.call(document.querySelectorAll('.tabs a'), function (a) {
      if (a.dataset.tab === cur) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    Promise.resolve(p).then(function () {
      if (my !== routeSeq) return;
      [].forEach.call(view.querySelectorAll('details'), function (x, i) { if (open[i]) x.open = true; });
      window.scrollTo(0, y); paintDot();
      if (opts.moved) view.focus({ preventScroll: true });               // so a screen reader starts at the new page
    }).catch(function (err) {
      if (my === routeSeq) view.innerHTML = '<p class="empty">Something went wrong loading this page.</p><p class="acts"><button class="btn" type="button" data-reload="1">Try again</button></p>';
      if (window.console) console.error(err);
    });
  }
  // in the middle of something: the level test, typing, or a review card you have opened and not answered
  function midway() {
    var a = document.activeElement;
    return !!T || (a && a.tagName === 'INPUT' && view.contains(a) && !!a.value) || !!view.querySelector('[data-recall]');
  }
  // the same page again after something changed underneath it (new words, another device)
  function rerender() { if (!midway() && pageOf() !== 'level') route({ keep: true }); }
  function paintDot() {
    var dot = document.getElementById('review-dot');
    if (dot) dot.hidden = !(DATA && store.get('reviewed', '') !== today() && reviewItems().some(function (it) { return !it.done; }));
  }

  // ---------- interactions (one delegated listener) ----------
  view.addEventListener('click', function (ev) {
    var t = ev.target.closest('button, a'); if (!t) return;
    var d = t.dataset;
    if (t.classList.contains('back')) { if (here.n > 0) { ev.preventDefault(); history.back(); } return; }
    if (d.say) { speak(d.say, t); return; }
    if (d.ans) { answer(d.ans); return; }
    if (d.test === 'start') { T = { st: P.testStart(), card: null, busy: false }; vLevelDeck(); return; }
    if (d.test === 'skip') { location.hash = '#/today'; return; }
    if (d.test === 'quit') { ev.preventDefault(); T = null; document.body.classList.remove('deck-open'); if (S.profile) location.hash = '#/profile'; else route(); return; }
    if (d.test === 'undo') { if (T && !T.busy && T.st.trials.length) { P.testUndo(T.st); nextCard(); } return; }
    if (d.region) { setRegion(d.region, t); return; }
    if (d.lib) {
      libTab = d.lib;
      [].forEach.call(document.querySelectorAll('.sub-tab'), function (b) { var on = b.dataset.lib === libTab; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
      remember(here, '#/library/' + libTab); shownHash = location.hash; libQuery = '';       // so Back returns to this tab
      var body = document.getElementById('lib-body'); if (body) { body.innerHTML = libBody(); if (libTab === 'archive') bindArchiveSearch(); }
      return;
    }
    if (d.copycode) {
      var txt = X.showCode(S.code);
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function () { toast('Profile code copied.'); }, function () { toast('Your profile code: ' + txt); });
      return;
    }
    if (d.fav) {
      var favs = store.get('favs', []), i = favs.indexOf(d.fav);
      if (i >= 0) favs.splice(i, 1); else favs.push(d.fav);
      store.set('favs', favs); t.setAttribute('aria-pressed', String(i < 0)); scheduleSync(); return;
    }
    if (d.used) { toggleUsed(d.used, t); return; }
    if (d.share) { share(d.share); return; }
    if (d.skip) { skipMenu(d.skip, !!d.today, t); return; }
    if (d.skipwhy) { skip(d.skipid, d.skipwhy, !!d.skiptoday); return; }
    if (d.rate) { rate(t); return; }
    if (d.freq) { toast(d.freq); return; }
    if (d.unreq != null) { removeRequest(d.unreq); return; }
    if (d.recall != null) { recall(t.closest('.card'), d.recall === '1'); return; }
    if (d.bell) { ev.stopPropagation(); alertFromToday(t); return; }
    if (d.bellno) { store.set('alertNo', today()); var line = t.closest('.alert-line'); if (line) line.remove(); return; }
    if (d.synccode) { startSync(); return; }
    if (d.delprofile) {
      if (d.delprofile === 'yes') { t.disabled = true; deleteProfile().then(function () { t.disabled = false; }); return; }
      var box = document.getElementById('del-confirm'); if (box) { box.hidden = d.delprofile !== 'ask'; if (!box.hidden) box.querySelector('button').focus(); }
      return;
    }
    if (d.reload) { location.reload(); return; }
    if (d.qa != null) { quizAnswer(t); return; }
    if (d.reveal != null) { reveal(t.closest('.card')); return; }
  });
  view.addEventListener('submit', function (ev) {
    if (ev.target.id === 'code-import') {
      ev.preventDefault();
      var btn0 = ev.target.querySelector('button'); btn0.disabled = true;
      useCode(document.getElementById('code-import-in').value).then(function () { btn0.disabled = false; });
      return;
    }
    if (ev.target.id !== 'addw') return;
    ev.preventDefault();
    var inp = document.getElementById('addw-in'), term = inp.value.trim().replace(/\s+/g, ' ').replace(/[‘’]/g, "'");     // phones type a curly apostrophe
    if (!term || !/^[a-zA-Z' -]{2,40}$/.test(term)) { toast('Type a single word or a short phrase.'); return; }
    addRequest(term); inp.value = '';
  });

  function setRegion(r, btn) {
    if (r === R()) return;
    S.settings.region = r;
    P.kvSet('settings', S.settings).then(function () {
      [].forEach.call(btn.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.region === r)); });
      scheduleSync(); topDate();
      if (pageOf() === 'profile') route({ keep: true });
      toast(r === 'uk' ? 'British English: spellings, pronunciation and phrases now follow British usage.' : 'American English: spellings, pronunciation and phrases now follow American usage.');
    });
  }
  function toggleUsed(id, btn) {
    var u = usedIt();
    if (u[id]) delete u[id]; else u[id] = today();
    store.set('usedIt', u); scheduleSync();
    btn.classList.toggle('on', !!u[id]); btn.setAttribute('aria-pressed', String(!!u[id]));
    btn.querySelector('span').textContent = u[id] ? 'Used it ' + prettyDate(u[id]) : 'I used it';
    if (u[id]) toast('Nice. That’s ' + Object.keys(u).length + (Object.keys(u).length === 1 ? ' word' : ' words') + ' you’ve put to use. It leaves the review list.');
  }
  // ---------- share as a picture ----------
  // A 1080 x 1350 card (fits Instagram, WhatsApp and LinkedIn): the word, pronunciation, meaning and one example.
  // It is drawn as soon as an entry is shown, so tapping Share can hand the picture over at once (iPhones only allow
  // sharing files straight after a tap).
  var CARDS = {}, cardTimer = null;
  function cardSoon(id) { clearTimeout(cardTimer); cardTimer = setTimeout(function () { cardImage(id); }, 700); }      // after the page has settled
  function wrap(ctx, text, maxW) {
    var words = String(text).split(/\s+/), lines = [], line = '';
    words.forEach(function (w) {
      var t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
    });
    if (line) lines.push(line);
    return lines;
  }
  function cardImage(id) {
    var key = id + '|' + R();
    if (CARDS[key] || !document.createElement('canvas').toBlob) return Promise.resolve(CARDS[key] || null);
    var e = V(F(id)); if (!e.write) return Promise.resolve(null);
    var serif = '"EB Garamond", "EB Garamond Greek", Georgia, serif';
    // the IPA comes from font files of its own, each asked for by name (Safari loads only the first match of a list)
    return (document.fonts ? Promise.all([['600 40px "EB Garamond"', 'a'], ['italic 40px "EB Garamond"', 'a'], ['40px "EB Garamond"', 'a'], ['40px "EB Garamond"', e.ipa], ['40px "EB Garamond Greek"', e.ipa]]
      .map(function (f) { return document.fonts.load(f[0], f[1]); })).catch(function () {}) : Promise.resolve())
      .then(function () {
        var W = 1080, H = 1350, M = 90, IN = W - 2 * M, INK = '#1E1A14', INK2 = '#4A4235', MUTED = '#675D4B', RED = '#8E2B1F', RULE = '#D8CEB6';
        var c = document.createElement('canvas'); c.width = W; c.height = H;
        var x = c.getContext('2d'); x.textBaseline = 'alphabetic';
        function font(f) { x.font = f + 'px ' + serif; }
        x.fillStyle = '#F6F1E4'; x.fillRect(0, 0, W, H);
        x.fillStyle = RED; x.fillRect(0, 0, W, 14);
        font('500 42'); x.fillText(e.kind === 'phrase' ? 'Phrase of the day' : 'Word of the day', M, 138);
        // the entry, set once to measure it and once to draw it; k: how many of its collocations are shown
        function block(draw, y, k) {
          function put(t, px, col) { if (draw) { x.fillStyle = col; x.fillText(t, px, y); } }
          // the headword: as large as it goes on one line; a phrase that would get small there takes two even lines
          var size = 176, most = 1, lines, bw = IN;
          for (;; size -= 4) {
            font('600 ' + size); lines = wrap(x, curl(e.term), IN);
            if (size <= 80 || (lines.length <= most && lines.every(function (l) { return x.measureText(l).width <= IN; }))) break;
            if (most === 1 && size <= 116 && e.term.indexOf(' ') > 0) { most = 2; size = 140; }
          }
          while (lines.length > 1 && bw > 300 && wrap(x, curl(e.term), bw - 12).length === lines.length) bw -= 12;
          y += size * 0.72;
          wrap(x, curl(e.term), bw).forEach(function (l, i) { if (i) y += size * 1.02; put(l, M, INK); });
          y += size * 0.25 + 62;
          font('44'); put(e.ipa, M, INK2); var w = x.measureText(e.ipa).width;
          font('italic 44'); put(e.pos, M + w + 26, MUTED);
          y += 40; if (draw) { x.fillStyle = RULE; x.fillRect(M, y, IN, 2); }
          y += 8; font('54'); wrap(x, curl(e.meaning), IN).slice(0, 5).forEach(function (l) { y += 70; put(l, M, INK); });
          // the example, with the word itself in bold italic as in the app
          var s = curl(e.write), m = P.findTerm(e.write, e.term) || { i: s.length, n: 0 }, sp = /\s$/.test(s.slice(0, m.i)) ? ' ' : '', px = M;
          y += 96;
          [['“' + s.slice(0, m.i).replace(/\s+$/, ''), '46', INK2], [sp + s.substr(m.i, m.n), 'italic 600 46', INK], [s.slice(m.i + m.n) + '”', '46', INK2]].forEach(function (run) {
            font(run[1]);
            run[0].split(/(?=\s)/).forEach(function (t) {
              if (px > M && /^\s/.test(t) && px + x.measureText(t).width > W - M) { px = M; y += 61; t = t.slice(1); }
              put(t, px, run[2]); px += x.measureText(t).width;
            });
          });
          if (k) {
            y += 88; font('600 38'); put('Goes with', M, MUTED); y += 4;
            font('44'); goesWith(e).slice(0, k).forEach(function (p) { y += 57; put(curl(p), M, INK2); });
          }
          return y;
        }
        var top = 196, bottom = H - 206, k = Math.min(3, goesWith(e).length);      // drop a collocation rather than cut one short
        while (k && top + block(false, 0, k) > bottom) k--;
        block(true, top + Math.max(0, (bottom - top - block(false, 0, k)) * 0.36), k);
        x.fillStyle = RULE; x.fillRect(M, H - 152, IN, 2);
        font('600 50'); x.fillStyle = INK; x.fillText('Aptly', M, H - 80);
        var aw = x.measureText('Aptly').width; x.fillStyle = RED; x.fillText('.', M + aw, H - 80);
        font('38'); x.fillStyle = MUTED; x.textAlign = 'right';
        x.fillText(location.host + location.pathname.replace(/index\.html$/, '').replace(/\/$/, ''), W - M, H - 80);
        return new Promise(function (ok) { c.toBlob(ok, 'image/png'); });
      }).then(function (blob) {
        if (!blob) return null;
        CARDS[key] = new File([blob], e.term.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '-aptly.png', { type: 'image/png' });
        return CARDS[key];
      }).catch(function (err) { if (window.console) console.error(err); return null; });       // Share then sends the text
  }
  function shareText(e) { return curl(e.term + ' — ' + e.meaning) + (e.speak ? '\n“' + curl(e.speak) + '”' : ''); }
  function share(id) {
    var e = V(F(id)), file = CARDS[id + '|' + R()];
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: e.term }).catch(function () {});
      return;
    }
    if (file) {                                   // no picture sharing here (most desktop browsers): save it instead
      var a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      toast('Picture saved. Share it from your downloads.');
      return;
    }
    var text = shareText(e);
    if (navigator.share) { navigator.share({ title: e.term, text: text }).catch(function () {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast('Copied, ready to paste.'); }).catch(function () { toast(text); });
    else toast(text);
  }
  function closeSkip() {
    var box = document.querySelector('.skip-menu'); if (!box) return false;
    var btn = box.parentNode.querySelector('[data-skip]'); box.remove(); if (btn) btn.setAttribute('aria-expanded', 'false');
    return btn || true;
  }
  function skipMenu(id, isToday, btn) {
    if (closeSkip()) return;
    var box = document.createElement('div'), more = '" data-skipid="' + id + '"' + (isToday ? ' data-skiptoday="1"' : '');
    box.className = 'skip-menu'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Why skip it?');
    box.innerHTML = '<p class="small">Why skip it? It won’t come again either way.</p>'
      + '<button class="btn" type="button" data-skipwhy="know' + more + '>I already use it</button>'
      + '<button class="btn" type="button" data-skipwhy="useless' + more + '>Not useful to me</button>';
    btn.parentNode.appendChild(box); btn.setAttribute('aria-expanded', 'true');
  }
  document.addEventListener('click', function (e) { if (!e.target.closest('.skip-menu, [data-skip]')) closeSkip(); });
  document.addEventListener('keydown', function (e) { if (e.key !== 'Escape') return; var btn = closeSkip(); if (btn && btn.focus) btn.focus(); });
  function skip(id, why, isToday) {
    var p = S.profile; if (!p) return;
    p.skipped = (p.skipped || []).filter(function (x) { return x !== id; }).concat([id]);
    if (why === 'know') { store.set('r:' + id, 'easy'); P.setRating(p, DATA, id, 'easy'); }       // "I already use it" counts as "too easy"
    P.kvSet('profile', p).then(function () { return isToday ? P.historyDelete(today()) : null; }).then(reload).then(function () {
      scheduleSync();
      if (isToday) { toast('Skipped. Here’s another word for today.'); route(); }
      else { toast('Skipped. It won’t come back.'); route({ keep: true }); }
    });
  }
  function addRequest(term) {
    var e = P.findEntry(DATA, term), p = S.profile, list = requests();
    if (list.some(function (r) { return r.term.toLowerCase() === term.toLowerCase(); })) { toast('Already on your list.'); return; }
    if (e && p) p.skipped = (p.skipped || []).filter(function (id) { return id !== e.id; });       // asking for a word takes back an earlier skip
    saveRequests(list.concat([{ term: term, at: today() }])).then(reload).then(function () {
      scheduleSync();
      var seen = e && S.history.some(function (h) { return h.id === e.id; });
      toast(!e ? 'Added. It will be written up with the next new words, then come as a daily word.' : seen ? 'You’ve had that one already; it’s in your Library.'
        : p ? 'It’s in Aptly: it will be your next daily word.' : 'It’s in Aptly. Take the level test and it comes first.');
      route({ keep: true });
    });
  }
  function removeRequest(term) {
    saveRequests(requests().filter(function (r) { return r.term !== term; })).then(reload).then(function () { scheduleSync(); route({ keep: true }); });
  }
  function quizAnswer(btn) {
    var card = btn.closest('.quiz'), id = card.dataset.q; if (card.classList.contains('done')) return;
    var day = reviewDay(); day.quiz = day.quiz || {}; day.quiz[id] = btn.dataset.qa; store.set('revDay', day);
    setReview(id, btn.dataset.ok === '1');
    showQuiz(card, btn.dataset.qa); focusNote(card);
  }
  function showQuiz(card, chosen) {
    var ok = null; card.classList.add('done');
    [].forEach.call(card.querySelectorAll('.qopt'), function (b) {
      if (b.dataset.ok === '1') { b.classList.add('right'); ok = b; } else if (b.dataset.qa === chosen) b.classList.add('wrong');
      b.disabled = true;
    });
    var gap = card.querySelector('.gap'), good = ok && ok.dataset.qa === chosen;
    gap.textContent = gap.dataset.gone; gap.classList.add('filled');            // "took his excuse at face value", as in the sentence
    var st = reviews()[card.dataset.q];
    card.insertAdjacentHTML('beforeend', '<p class="recall-note">' + (good ? 'Right. ' : 'Not this time. ') + (st ? recallText(st).replace('Good. ', '') : '') + '</p>');
  }
  function rate(t) {
    var r = t.dataset.rate, eid = t.dataset.id, was = store.get('r:' + eid, null), now = was === r ? null : r;
    if (now) store.set('r:' + eid, now); else store.del('r:' + eid);
    [].forEach.call(t.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.rate === now)); });
    if (PUSH) api('/rate', { client: clientId(), id: eid, rating: now || 'none' }).catch(function () {});
    if (!S.profile) { scheduleSync(); return; }
    // one rating per word counts: setting, changing or removing it recomputes the level from the start
    var before = P.effectiveEdge(S.profile);
    P.setRating(S.profile, DATA, eid, now);
    var after = P.effectiveEdge(S.profile);
    saveProfile().then(function () {
      if (Math.abs(after - before) < 0.05) return;
      var lv = levelOf(S.profile), t = lv ? levelText(lv) : '';
      toast(now ? 'Level nudged ' + (after > before ? 'up' : 'down') + (t ? ': ' + t : '') + '. It shapes tomorrow’s word.'
                : 'Rating removed. Level back to ' + (t || 'where it was') + '.');
    });
  }
  document.addEventListener('keydown', function (e) {
    if (!T || !document.getElementById('card')) return;
    var a = { ArrowRight: 'use', ArrowLeft: 'unknown', ArrowUp: 'know' }[e.key];
    if (a) { e.preventDefault(); answer(a); }
  });

  // ---------- start ----------
  function topDate() { document.getElementById('top-date').textContent = prettyDate(today(), false); }
  var shownDate = null;
  // the index is fetched again when the app comes back after a few hours or on a new day, so new words show up
  var loadedAt = 0, loadedText = '', started = false;
  function loadIndex() {
    return fetch('words.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('words.json: ' + r.status); return r.text(); }).then(function (t) {
      var d = t === loadedText ? null : JSON.parse(t);
      if (d && !(d.entries && d.entries.length)) throw new Error('words.json is empty');
      loadedAt = Date.now(); if (!d) return;
      loadedText = t; DATA = d; IDX = null;
      Object.keys(FULL).forEach(function (id) { var e = byId(id); if (!e || e.h !== FULL[id]._h) delete FULL[id]; });
    });
  }
  function stateKey() { return JSON.stringify([shownDate, loadedText.length, DATA.count, S.profile, S.history, S.settings]); }
  // back from the background: the page is shown again only if something changed (a new day, new words, another device)
  function refresh() {
    var stale = Date.now() - loadedAt > 3 * 3600e3 || today() !== shownDate, before = stateKey();
    (stale ? loadIndex().catch(function () {}) : Promise.resolve()).then(reload).then(function () {
      var newDay = today() !== shownDate; if (newDay) { shownDate = today(); topDate(); }
      if (newDay && pageOf() === 'today') route();                  // the new word, from the top
      else if (stateKey() !== before) rerender(); else paintDot();
    }).catch(function (err) { if (window.console) console.error(err); });
  }
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';       // route() puts you back where you were
  try { places = JSON.parse(sessionStorage.getItem('wotd:places')) || {}; } catch (_) {}      // also after an update, or the phone, reloads the app
  window.addEventListener('pagehide', function () { try { sessionStorage.setItem('wotd:places', JSON.stringify(places)); } catch (_) {} });
  window.addEventListener('scroll', function () { if (!T) places[shownHash] = window.scrollY; }, { passive: true });
  window.addEventListener('hashchange', onHash);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || !started) return;
    refresh(); if (PUSH) scheduleSync(400, true); else loadPush();
  });
  window.addEventListener('online', function () { if (!started) return; if (PUSH) scheduleSync(500, true); else loadPush(); });
  // a tap on the tab you are on goes back to the top, as in other phone apps
  document.querySelector('.tabs').addEventListener('click', function (ev) {
    var a = ev.target.closest('a'); if (a && a.getAttribute('href') === location.hash) window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  Promise.all([loadIndex(), reload().then(ensureCode)]).then(function () {
    return (S.profile && S.profile.theta0 == null) ? upgradeProfile() : null;
  }).then(function () {
    var again = history.state && typeof history.state.n === 'number';
    if (again) here = history.state;
    else remember({ n: 0, tab: TABS.indexOf(pageOf()) >= 0 ? pageOf() : pageOf() === 'w' ? 'library' : 'today' });
    started = true; shownHash = location.hash; shownDate = today(); topDate(); route({ y: again ? places[shownHash] : 0 });
    if (PUSH) scheduleSync(1000, true);                      // whichever comes last, the words or the service's address, starts the first sync
  }).catch(function (err) {
    view.innerHTML = '<p class="empty">Could not load the words. Check your connection.</p><p class="acts"><button class="btn" type="button" data-reload="1">Try again</button></p>';
    if (window.console) console.error(err);
  });

  // Updates: look for a new version every time the app comes to the front, and reload once when it takes over; if you
  // are in the middle of something, the next time you come back to the app
  var VERSION = '26 · 22 Dec 2026';
  if ('serviceWorker' in navigator) {
    var hadController = !!navigator.serviceWorker.controller, update = false;
    var takeOver = function () { if (update && !midway()) { update = false; location.reload(); } };
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
      document.addEventListener('visibilitychange', function () { if (document.hidden) return; takeOver(); if (reg) reg.update().catch(function () {}); });
    }).catch(function () {});
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (hadController) { update = true; takeOver(); } hadController = true;
    });
  }

  // ---------- daily alert (Web Push; on iPhone it works from the Home Screen app) ----------
  var bell = document.getElementById('bell'), pop = document.getElementById('bell-pop');
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var STANDALONE = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  var PUSHABLE = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  var ALERT = { sub: null, known: false, busy: false };       // this device's push address, and whether we have looked yet

  // pending: the alert service's address could not be read; install: an iPhone browser, where alerts need the Home
  // Screen app; none: this browser has no alerts
  function alertState() {
    if (IOS && !STANDALONE) return 'install';
    if (!PUSHABLE) return 'none';
    if (!PUSH) return 'pending';
    if (Notification.permission === 'denied') return 'blocked';
    return ALERT.sub ? 'on' : 'off';
  }
  // it goes out at 09:30 UTC (12:30 PM in Riyadh), shown in this device's own time
  function alertTime() {
    var d = new Date(); d.setUTCHours(9, 30, 0, 0);
    return d.toLocaleTimeString(R() === 'uk' ? 'en-GB' : 'en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ');
  }
  function paintBell() {
    var st = alertState();
    bell.hidden = st === 'none'; bell.className = 'bell ' + st;
    bell.setAttribute('aria-label', { on: 'Daily alert is on', off: 'Turn on the daily alert', blocked: 'Alerts are blocked', install: 'Daily alert', pending: 'Daily alert' }[st] || '');
    var el = document.getElementById('alert-here'); if (el) el.innerHTML = alertLine();
  }
  // one line on Today while the alert is off; "Not now" hides it for two months
  function alertLine() {
    var st = alertState(), no = store.get('alertNo', null);
    if (!(st === 'install' || (st === 'off' && ALERT.known)) || (no && P.daysBetween(no, today()) < 60)) return '';
    return '<p class="alert-line">' + (st === 'off' ? '<button class="link" type="button" data-bell="1">Turn on the ' + alertTime() + ' alert</button> to get each day’s word without opening Aptly.'
      : '<button class="link" type="button" data-bell="1">Add Aptly to your Home Screen</button> to get each day’s word as an alert.')
      + ' <button class="link" type="button" data-bellno="1">Not now</button></p>';
  }
  function openPop(html) { pop.innerHTML = html; pop.hidden = false; bell.setAttribute('aria-expanded', 'true'); }
  function closePop() { pop.hidden = true; bell.setAttribute('aria-expanded', 'false'); }
  function menu() {
    var st = alertState();
    openPop(st === 'install' ? '<p class="bp-head">Daily alert</p><p>On iPhone, alerts work from the Home Screen app. Tap <b>Share</b>, then <b>Add to Home Screen</b>, and open Aptly from there.</p>'
      : st === 'pending' ? '<p class="bp-head">Daily alert</p><p>The alert service can’t be reached right now. Check your connection and open Aptly again. Your daily word is here either way.</p>'
      : st === 'blocked' ? '<p class="bp-head">Alerts are blocked</p><p>Allow notifications for Aptly in your phone settings, then tap the bell again.</p>'
      : st === 'off' ? '<p class="bp-head">Daily alert</p><p>Get the day’s word at ' + alertTime() + '. Nothing else, and you can turn it off here any time.</p><p class="bp-acts"><button class="btn primary" type="button" data-a="on">Turn on</button></p>'
      : '<p class="bp-head">Daily alert is on</p><p>The day’s word arrives at ' + alertTime() + '.</p><p class="bp-acts"><button class="btn" type="button" data-a="test">Send a test</button><button class="btn" type="button" data-a="off">Turn off</button></p>');
  }
  bell.addEventListener('click', function (e) { e.stopPropagation(); if (!pop.hidden) closePop(); else menu(); });
  document.addEventListener('click', function (e) { if (!pop.hidden && !pop.contains(e.target) && !bell.contains(e.target)) closePop(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !pop.hidden) { closePop(); bell.focus(); } });
  pop.addEventListener('click', function (e) {
    var t = e.target.closest('button[data-a]'), a = t && t.dataset.a; if (!t || ALERT.busy) return;
    if (a === 'on') { t.textContent = 'Turning on…'; alertOn(); }
    if (a === 'off') { t.textContent = 'Turning off…'; alertOff(); }
    if (a === 'test') { t.disabled = true; t.textContent = 'Sending…';
      api('/test', { endpoint: ALERT.sub.endpoint }).then(function () { t.textContent = 'Sent'; })
        .catch(function () { t.textContent = 'Try again shortly'; t.disabled = false; }); }
  });
  function alertFromToday(btn) { if (alertState() !== 'off') { menu(); return; } if (ALERT.busy) return; btn.textContent = 'Turning on…'; alertOn(); }

  function keyBytes(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); }
  // ask the browser for a push address. One made with an earlier key of the service is refused: drop it and ask again
  function newAddress() {
    return navigator.serviceWorker.ready.then(function (reg) {
      var o = { userVisibleOnly: true, applicationServerKey: keyBytes(PUSH.vapid_public) };
      return reg.pushManager.subscribe(o).catch(function (err) {
        return reg.pushManager.getSubscription().then(function (old) {
          if (!old) throw err;
          return old.unsubscribe().then(function () { return reg.pushManager.subscribe(o); });
        });
      });
    });
  }
  function register(sub) {            // tell the alert service this device's address
    return api('/subscribe', sub.toJSON()).then(function () { ALERT.sub = sub; store.set('pushSync', Date.now()); store.set('alertOn', true); });
  }
  function alertOn() {
    ALERT.busy = true;
    Notification.requestPermission().then(function (p) { return p === 'granted' ? newAddress().then(register) : null; })
      .then(function () { ALERT.busy = false; ALERT.known = true; paintBell(); menu(); })
      .catch(function () { ALERT.busy = false; paintBell(); openPop('<p class="bp-head">Could not turn on the alert</p><p>Please try again in a moment.</p>'); });
  }
  function alertOff() {
    var sub = ALERT.sub; ALERT.busy = true; store.del('alertOn');
    api('/unsubscribe', { endpoint: sub.endpoint }).catch(function () {}).then(function () { return sub.unsubscribe(); }).catch(function () {})
      .then(function () { ALERT.sub = null; ALERT.busy = false; paintBell(); closePop(); });
  }
  // the alert as this device has it. If it was on and the phone has dropped the address, get a new one; and tell the
  // service again once a day, in case it lost it.
  function checkAlert() {
    paintBell();
    if (!PUSHABLE || (IOS && !STANDALONE)) return;
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      ALERT.sub = sub; ALERT.known = true; paintBell();
      if (sub) { store.set('alertOn', true); if (Date.now() - (store.get('pushSync', 0) || 0) > 864e5) return register(sub); }
      else if (store.get('alertOn', false) && Notification.permission === 'granted') return newAddress().then(register).then(paintBell);
    }).catch(function () {});
  }

  // the alert service's address and push key; asked for again when the app comes back, if it could not be read
  function loadPush() {
    return fetch('push/deployed.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (p) {
      if (!(p && p.worker_url && p.vapid_public)) throw new Error('no alert service');
      if (PUSH) return;
      PUSH = p; PUSHFAIL = false; paintSync(); checkAlert();
      if (started) scheduleSync(1000, true);
    }).catch(function () { PUSHFAIL = true; paintBell(); paintSync(); });
  }
  loadPush();
  // ask the browser not to clear this app's storage when space runs low (the installed app only: some browsers ask the reader)
  if (STANDALONE && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
})();
