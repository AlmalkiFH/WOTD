/* Aptly: one word or phrase a day, chosen for active use in writing and speech.
   The day's word is chosen on this phone (assets/pick.js) from your level, your history and your variety of English
   (American or British), all kept in IndexedDB so the service worker can name the same word in the 12:30 alert.
   Small things (favourites, ratings, words you've used, alert state) are kept in localStorage under
   "wotd:" keys, because ChE Mētis shares the same web address (almalkifh.github.io) and must never see or overwrite them. */
(function () {
  'use strict';
  var P = window.WOTD;
  var view = document.getElementById('view');
  var DATA = null, CAL = null, PUSH = null;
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
  // Find the term inside a sentence. Tries the whole term (first word may be inflected), then without its first word
  // (catches irregular forms such as "came to a head", "took ... at face value").
  var IRREG = { come: '(?:come|comes|coming|came)', take: '(?:take|takes|taking|taken|took)', fall: '(?:fall|falls|falling|fallen|fell)',
                bear: '(?:bear|bears|bearing|bore|borne)', slip: '(?:slip|slips|slipped|slipping)', kick: '(?:kick|kicks|kicked|kicking)' };
  function findTerm(sentence, term) {
    var words = term.split(' ').filter(function (w) { return w !== 'something' && w !== '...'; });
    function rx(ws) {
      var parts = ws.map(function (w, i) {
        var e = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]");
        if (i === 0 && IRREG[w]) e = IRREG[w];
        else if (i === 0 && w.length > 2) e = (w.length > 3 ? e.replace(/e$/, '') : e) + '[\\w-]*';
        return e;
      });
      var head = parts.shift(), gap = ws[0].length > 2 ? "\\s+(?:[\\w’']+\\s+){0,2}?" : '\\s+';
      return new RegExp('\\b' + head + (parts.length ? gap + parts.join('\\s+') : '') + '\\b', 'i');
    }
    var tries = [words]; if (words.length > 2) tries.push(words.slice(1));
    for (var i = 0; i < tries.length; i++) { var m = sentence.match(rx(tries[i])); if (m) return { i: m.index, n: m[0].length }; }
    return null;
  }
  function markTerm(sentence, term) {
    var m = findTerm(sentence, term);
    return m ? esc(sentence.slice(0, m.i)) + '<mark>' + esc(sentence.substr(m.i, m.n)) + '</mark>' + esc(sentence.slice(m.i + m.n)) : esc(sentence);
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
    var t = term.replace('...', '').trim();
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
        + '<div class="headword"><h1' + (v.term.length > 16 ? ' class="long"' : '') + '>' + esc(v.term) + '</h1></div>'
        + '<p class="meaning">' + esc(v.meaning) + '</p>'
        + '<p class="small muted">The examples and notes load when you’re back online.</p></article>';
    }
    var e = V(e0), favs = store.get('favs', []), fav = favs.indexOf(e.id) >= 0;
    var rating = store.get('r:' + e.id, null), used = usedIt()[e.id];
    var h = '<article class="entry"><p class="kicker">' + kicker(e, opts)
      + (rec ? '<span class="day">No. ' + rec.no + (opts.isToday ? '' : ', ' + esc(prettyDate(rec.date))) + '</span>' : '') + '</p>';
    h += '<div class="headword"><h1' + (e.term.length > 16 ? ' class="long"' : '') + '>' + esc(e.term).replace(/-/g, '-&#8288;') + '</h1>'
      + '<button class="star" type="button" data-fav="' + e.id + '" aria-pressed="' + fav + '" aria-label="Save to favourites">' + ICON.star + '</button></div>';
    h += '<p class="sound"><span class="ipa">' + esc(e.ipa) + '</span>'
      + (e.respell ? ' <span class="respell" title="Say it like this; the capitals are stressed">' + esc(e.respell) + '</span>' : '')
      + playBtn(e.term, 'Hear ' + e.term) + '</p>';
    if (e.say_note) h += '<p class="say-note">' + esc(e.say_note) + '</p>';
    h += '<div class="gram"><span><i class="pos">' + esc(e.pos) + '</i>, <span class="reg">' + esc(e.register) + '</span></span>' + freqFlair(e)
      + (e.region && e.region !== 'both' ? '<span class="region">' + (e.region === 'uk' ? FLAG.uk + 'British' : FLAG.us + 'American') + '</span>' : '') + '</div>';
    h += '<p class="meaning">' + esc(e.meaning) + '</p>';
    if (e.hook) h += '<p class="hook">' + esc(e.hook) + '</p>';
    h += '<section class="sec"><h2>' + ICON.pen + 'In writing</h2><p class="ex"><q>' + markTerm(e.write, e.term) + '</q></p></section>';
    h += '<section class="sec"><h2>' + ICON.talk + 'In speech</h2><p class="ex"><q>' + markTerm(e.speak, e.term) + '</q>' + playBtn(e.speak, 'Hear the sentence') + '</p>'
      + '<p class="wild"><a href="' + youglish(e.term) + '" target="_blank" rel="noopener">' + ICON.video + 'Hear it in real videos (' + (R() === 'uk' ? 'British' : 'American') + ' speakers)</a></p></section>';
    h += '<section class="sec"><h2>Goes with</h2><ul class="pairs">' + e.pairs.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul></section>';
    h += '<section class="sec confuse"><h2>Not to be confused with <span class="vs">' + esc(e.confuse.with) + '</span></h2><p>' + esc(e.confuse.note) + '</p></section>';
    h += relatedHTML(e);
    if (e.etymology) h += '<section class="sec origin"><h2>Where it comes from</h2><p>' + esc(e.etymology) + '</p>'
      + (e.mnemonic ? '<p class="mnemonic"><span>Remember it</span>' + esc(e.mnemonic) + '</p>' : '') + '</section>';
    h += '<section class="today-box"><h2>' + ICON.target + 'Use it today</h2><p>' + esc(e.today) + '</p>'
      + '<button class="used-btn' + (used ? ' on' : '') + '" type="button" data-used="' + e.id + '" aria-pressed="' + !!used + '">' + ICON.check
      + '<span>' + (used ? 'Used it ' + esc(prettyDate(used)) : 'I used it') + '</span></button></section>';
    h += '<section class="sec"><h2>This one was</h2><div class="rate" role="group" aria-label="Rate this entry">'
      + [['easy', 'Too easy'], ['right', 'Just right'], ['obscure', 'Too obscure']].map(function (r) {
        return '<button type="button" data-rate="' + r[0] + '" data-id="' + e.id + '" aria-pressed="' + (rating === r[0]) + '">' + r[1] + '</button>';
      }).join('') + '</div><p class="small muted rate-note">Each rating fine-tunes the level your words are chosen from.</p></section>';
    h += '<div class="entry-acts"><button class="btn" type="button" data-share="' + e.id + '">' + ICON.share + 'Share</button>'
      + (S.profile ? '<button class="btn" type="button" data-skip="' + e.id + '"' + (opts.isToday ? ' data-today="1"' : '') + '>' + ICON.skip + 'Skip this word</button>' : '') + '</div>';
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
        return id && id !== e.id ? '<a href="#/w/' + encodeURIComponent(id) + '">' + esc(r.w) + '</a>' : esc(r.w);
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
  function vToday() {
    return ensureToday().then(function (rec) {
      var id = (byId(rec.id) || P.entryForDay(DATA, rec.day)).id;
      return need([id]).then(function () { view.innerHTML = entryHTML(F(id), rec, { isToday: true }); cardImage(id); });
    });
  }
  function vWord(id) {
    var e = byId(id); if (!e) return vToday();
    var back = sessionStorage.getItem('wotd-back') || '#/library';
    return need([id]).then(function () {
      view.innerHTML = entryHTML(F(id), lastRec(id), { back: back, label: e.kind === 'phrase' ? 'Phrase' : 'Word' });
      cardImage(id);
    });
  }
  function reviewItems() {
    var t = today(), seen = {}, items = [], todayRec = histOn(t), todayId = todayRec && todayRec.id, used = usedIt();
    [[3, '3 days ago'], [10, '10 days ago'], [30, '30 days ago']].forEach(function (g) {
      var h = histOn(P.addDays(t, -g[0])); if (!h || seen[h.id] || h.id === todayId || !byId(h.id) || used[h.id]) return;
      seen[h.id] = 1; items.push({ e: F(h.id), when: g[1] });
    });
    var favs = store.get('favs', []).filter(function (id) { return !seen[id] && byId(id) && id !== todayId && !used[id]; });
    var k = S.history.length;
    for (var i = 0; items.length < 2 && i < favs.length; i++) {
      var id = favs[(k + i) % favs.length]; if (seen[id]) continue; seen[id] = 1;
      items.push({ e: F(id), when: 'From your favourites' });
    }
    return items;
  }
  // Fill-the-gap quiz: up to three of your past words, each in its own sentence with the word taken out
  function quizItems() {
    var t = today(), past = S.history.filter(function (h) { return h.date < t && byId(h.id); })
      .sort(function (a, b) { return a.date < b.date ? 1 : -1; }).map(function (h) { return V(F(h.id)); });
    var uniq = [], seen = {}; past.forEach(function (e) { if (!seen[e.id]) { seen[e.id] = 1; uniq.push(e); } });
    if (uniq.length < 3) return [];
    var rnd = (function (a) { return function () { a = (a * 1664525 + 1013904223) % 4294967296; return a / 4294967296; }; })(parseInt(t.replace(/-/g, ''), 10));
    var pool = uniq.slice(0, 12), qs = [];
    pool.slice().sort(function () { return rnd() - 0.5; }).forEach(function (e) {
      if (qs.length >= 3) return;
      var s = rnd() < 0.5 ? e.write : e.speak, m = s && findTerm(s, e.term); if (!m) return;
      var others = uniq.filter(function (x) { return x.id !== e.id && x.kind === e.kind; });
      if (others.length < 2) others = uniq.filter(function (x) { return x.id !== e.id; });
      var opts = [e.term].concat(others.sort(function () { return rnd() - 0.5; }).slice(0, 2).map(function (x) { return x.term; }));
      qs.push({ id: e.id, before: s.slice(0, m.i), after: s.slice(m.i + m.n), answer: e.term, opts: opts.sort(function () { return rnd() - 0.5; }) });
    });
    return qs;
  }
  function vReview() {
    return ensureToday().then(function () {
      // load the full entries the cards and the quiz need: today's review words, saved words, your 12 latest
      var t = today(), ids = reviewItems().map(function (it) { return it.e.id; });
      S.history.filter(function (h) { return h.date < t; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; })
        .forEach(function (h) { if (ids.length < 24 && ids.indexOf(h.id) < 0) ids.push(h.id); });
      return need(ids);
    }).then(function () {
      var items = reviewItems(), quiz = quizItems();
      store.set('reviewed', today()); paintDot(); scheduleSync();
      var h = '<h1 class="page-title">Review</h1>';
      if (items.length) h += '<p class="lede">Before you look, say the meaning and one sentence using it, out loud or in your head.</p>';
      else {
        var next = 4 - S.history.length;
        h += '<p class="lede">Nothing to review today.</p><p>Each word comes back here 3, 10 and 30 days after it first appears'
          + (next >= 1 ? ', starting ' + (next === 1 ? 'tomorrow' : 'in ' + next + ' days') : '') + '. Saved words come back here too; words you’ve marked “I used it” don’t need to.</p>';
      }
      items.forEach(function (it, i) {
        var e = V(it.e);
        h += '<article class="card" data-card="' + i + '"><p class="when">' + it.when + '</p><p class="t">' + esc(e.term) + '</p>'
          + '<p class="prompt">What does it mean, and what does it go with?</p>'
          + '<div class="back-side" hidden><p class="m">' + esc(e.meaning) + '</p>'
          + (e.pairs ? '<p><i class="run-in">Goes with</i> ' + esc(e.pairs.slice(0, 3).join('; ')) + '</p>' : '')
          + (e.speak ? '<p><q>' + markTerm(e.speak, e.term) + '</q></p>' : '') + '</div>'
          + '<div class="acts"><button class="btn primary" type="button" data-reveal="' + i + '">Show</button>'
          + '<a class="link" href="#/w/' + e.id + '" data-from="#/review">Full entry</a></div></article>';
      });
      if (quiz.length) {
        h += '<h2 class="sub-title">Fill the gap</h2>';
        quiz.forEach(function (q, i) {
          h += '<article class="card quiz" data-q="' + i + '"><p class="qs">' + esc(q.before) + '<span class="gap">_____</span>' + esc(q.after) + '</p><div class="qopts">'
            + q.opts.map(function (o) { return '<button type="button" class="qopt" data-qa="' + esc(o) + '" data-ok="' + (o === q.answer ? 1 : 0) + '">' + esc(o) + '</button>'; }).join('')
            + '</div></article>';
        });
      }
      view.innerHTML = h;
    });
  }
  function listHTML(rows) {
    if (!rows.length) return '';
    var used = usedIt();
    return '<ul class="list">' + rows.map(function (r) {
      var e = V(r.e);
      return '<li><a href="#/w/' + e.id + '" data-from="' + r.from + '"><span class="h"><span class="t">' + esc(e.term) + '</span>'
        + (used[e.id] ? '<span class="used-tag">' + ICON.check + 'used</span>' : '')
        + '<span class="d">' + esc(r.d) + '</span></span><span class="m">' + esc(e.meaning) + '</span></a></li>';
    }).join('') + '</ul>';
  }
  // ---------- library (saved + archive in two sub-tabs) ----------
  var libTab = 'saved';
  function vLibrary(sub) {
    if (sub === 'saved' || sub === 'archive') libTab = sub;
    return ensureToday().then(function () {
      var h = '<h1 class="page-title">Library</h1>'
        + '<div class="sub-tabs" id="lib-tabs">'
        + '<button type="button" class="sub-tab' + (libTab === 'saved' ? ' active' : '') + '" data-lib="saved">Saved</button>'
        + '<button type="button" class="sub-tab' + (libTab === 'archive' ? ' active' : '') + '" data-lib="archive">Archive</button></div>'
        + '<div id="lib-body">' + libBody() + '</div>';
      view.innerHTML = h;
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
      var r = lastRec(e.id); return { e: e, d: r ? prettyDate(r.date) : '', from: '#/library' };
    }));
  }
  function libArchiveHTML() {
    var rows = [], seen = {};
    S.history.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (h) {
      var e = byId(h.id); if (!e || seen[h.id]) return; seen[h.id] = 1;
      rows.push({ e: e, d: prettyDate(h.date), from: '#/library' });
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
    q.addEventListener('input', function () {
      var s = q.value.trim().toLowerCase(), shown = 0;
      [].forEach.call(document.querySelectorAll('#arch li'), function (li, i) {
        var e = V(F(archiveRows[i].e.id)), ok = !s || (e.term + ' ' + e.meaning + ' ' + (e.pairs || []).join(' ')).toLowerCase().indexOf(s) >= 0;
        li.hidden = !ok; if (ok) shown++;
      });
      document.getElementById('none').hidden = shown > 0;
    });
  }
  function wordList(label, ws) {
    if (!ws || !ws.length) return '';
    return '<p class="wl"><span class="wl-h">' + label + '</span> ' + ws.map(esc).join(', ') + '</p>';
  }
  function requestsHTML() {
    var reqs = (S.profile && S.profile.requests) || store.get('requests', []);
    if (!reqs.length) return '';
    var seen = {}; S.history.forEach(function (h) { seen[h.id] = 1; });
    return '<ul class="reqs">' + reqs.map(function (r, i) {
      var e = P.findEntry(DATA, r.term), st = !e ? 'waiting for the next top-up' : seen[e.id] ? 'done' : 'ready: it comes next';
      return '<li><span class="t">' + esc(r.term) + '</span><span class="st">' + st + '</span><button class="link" type="button" data-unreq="' + i + '" aria-label="Remove ' + esc(r.term) + '">Remove</button></li>';
    }).join('') + '</ul>';
  }
  function codeForm() {
    return '<form id="code-import" class="addw"><input type="text" id="code-import-in" maxlength="40" placeholder="e.g. R369 3VWV" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Profile code from another device"><button class="btn" type="submit">Use code</button></form>';
  }
  function vProfile() {
    var p = S.profile, nSeen = S.history.length, nUsed = Object.keys(usedIt()).length, nFav = store.get('favs', []).length;
    var h = '<h1 class="page-title">Profile</h1><p class="lede">' + nSeen + (nSeen === 1 ? ' word' : ' words') + ' so far, '
      + nUsed + ' used in real life, ' + nFav + ' saved.</p>';
    h += '<section class="set"><h2>Your level</h2>';
    if (p) {
      h += scaleHTML(p);
      var ready = P.stockFor(p, DATA, S.history, R());
      h += '<p class="small">' + (ready >= 14 ? 'About ' + Math.floor(ready / 7) + ' weeks of words are' : !ready ? 'No words are' : ready === 1 ? 'One day of words is' : ready + ' days of words are')
        + ' ready at your level' + (ready ? '' : ' yet') + '. New ones are written every day, for every level.</p>';
      h += '<details class="more"><summary>How the level works</summary><p class="small">CEFR is the scale TOEFL and IELTS scores map to, from A1 (beginner) to C2. You reach a level when you recognise about 80% of its words; the last cell is the native-speaker range.</p>';
      h += '<p class="small">Yours was set on ' + esc(prettyDate(p.at.slice(0, 10))) + ' from 20 swipes'
        + (p.ratings ? ' and tuned by ' + p.ratings + (p.ratings === 1 ? ' rating' : ' ratings') : '') + '. Each “too easy”, “just right” or “too obscure” moves it a little, less as it settles.</p>';
      h += wordList('Words you know but don’t use', p.targetWords) + '</details>';
      h += '<p class="acts"><a class="btn" href="#/level">Redo the 20 swipes</a></p>';
    } else {
      h += '<p>You haven’t taken the level test yet, so daily words follow the default order.</p><p class="acts"><a class="btn primary" href="#/level">Take the 20-swipe test</a></p>';
    }
    h += '</section>';
    h += '<section class="set"><h2>Add a word</h2><p class="small">Met a word you want to own? If it’s already in Aptly, it becomes your next word; if not, it is written up in the next daily top-up.</p>'
      + '<form class="addw" id="addw"><input type="text" id="addw-in" maxlength="40" placeholder="e.g. perfunctory" autocomplete="off" autocapitalize="none" aria-label="Word or phrase to add"><button class="btn" type="submit">Add</button></form>'
      + requestsHTML() + '</section>';
    h += '<section class="set"><h2>Your English</h2>' + regionSwitch()
      + '<p class="small">Sets spelling, pronunciation, voice and example sentences, and leaves out phrases only used in the other variety.</p></section>';
    h += '<section class="set"><h2>Daily alert</h2><p class="small">12:30 PM Riyadh time. Turn it on or off with the bell at the top.</p></section>';
    // one profile, one code: restores the profile on another device and keeps them in step; the widget follows it
    h += '<section class="set"><h2>Your profile code</h2>';
    if (S.code) h += '<div class="code-row"><p class="sync-code" id="profile-code">' + esc(X.showCode(S.code)) + '</p>'
      + '<button class="btn" type="button" data-copycode="1">Copy code</button></div>'
      + '<p class="small muted" id="sync-status">' + esc(syncedText()) + '</p>';
    h += '<p class="small">Enter it on another device and both stay in step: level, words, favourites, ratings, “used it” marks, requests and skips. The Home Screen widget follows it too. On iPhone, Safari and the Home Screen app keep separate data, so enter it in both.</p>'
      + '<p class="small">Your profile is kept at Aptly’s alert service under this code, with no name attached. Its level and requested words also guide which words get written.</p>'
      + '<p class="ask">Have a code from another device?</p>' + codeForm() + '<p class="small muted">An old 5-character seed code works here too.</p></section>';
    h += '<details class="more colophon"><summary>Version ' + VERSION + ' &middot; Sources and licences</summary>'
      + '<p>Aptly is free. Its words are written in-house; facts and scores come from these open sources:</p><ul>' + CREDITS.map(function (c) { return '<li>' + c + '</li>'; }).join('') + '</ul></details>';
    view.innerHTML = h;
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
      + (redo || !syncReady() ? '' : '<div class="sec"><h2>Already use Aptly on another device?</h2><p class="small">Enter your profile code instead of taking the test.</p>' + codeForm() + '</div>')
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
    T = null; document.body.classList.remove('deck-open');
    P.kvSet('profile', prof).then(reload).then(function () {
      sendProfile();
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
  function vLevel() { return loadCal().then(function () { T = null; vLevelIntro(); }); }

  // ---------- the profile, live on every device that uses its code (assets/sync.js, push/worker.js /p/<code>) ----------
  // This device keeps working on its own copy; a sync sends what changed here, the service merges it with what changed
  // elsewhere (the later change of each thing wins) and sends the whole profile back, which is then written here.
  // It runs a moment after every change, when the app comes to the front, and when the app starts.
  var X = window.AptlySync, SYNC = { busy: false, again: false, timer: null, last: store.get('syncLast', 0), error: null };
  function sendProfile() { scheduleSync(); }                     // the old name, kept for the places that change things
  function localState() {
    var ratings = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf('wotd:r:') === 0) { var v = JSON.parse(localStorage.getItem(k)); if (v) ratings[k.slice(7)] = v; }
      }
    } catch (_) {}
    return { profile: S.profile, history: S.history, region: R(), favs: store.get('favs', []), ratings: ratings, usedIt: usedIt(),
      reviewed: store.get('reviewed', null), requests: store.get('requests', []) };
  }
  function syncBase() { return store.get('syncBase', null) || { synced: false, entries: {} }; }
  function syncReady() { return !!(PUSH && PUSH.worker_url && S.code && DATA && X); }
  function relevelFn(p) { P.migrate(p); return P.relevel(p, DATA); }
  // force: also when nothing changed here (to fetch what changed on the other devices)
  function scheduleSync(ms, force) {
    if (!syncReady()) return;
    if (!force) { var b = syncBase(), now = Date.now(); if (b.synced && !Object.keys(X.diff(X.values(localState(), b, now), b, now)).length) return; }
    clearTimeout(SYNC.timer); SYNC.timer = setTimeout(syncNow, ms == null ? 1200 : ms);
  }
  function syncNow() {
    if (!syncReady()) return Promise.resolve();
    if (SYNC.busy) { SYNC.again = true; return Promise.resolve(); }
    SYNC.busy = true;
    var base = syncBase(), now0 = Date.now(), st0 = localState(), sent = X.diff(X.values(st0, base, now0), base, now0);
    var sentBase = { synced: base.synced, entries: X.merge(base.entries, sent) }, code = S.code;
    return fetch(PUSH.worker_url.replace(/\/$/, '') + '/p/' + code, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: sent, meta: X.meta(st0, sentBase.entries) }) })
      .then(function (r) { if (!r.ok) throw new Error('The profile service answered ' + r.status); return r.json(); })
      .then(function (res) {
        if (code !== S.code) return;                                       // the code was changed meanwhile
        // what changed here while the request was out is not lost: it goes on top, and out with the next sync
        var now1 = Date.now(), cur = localState(), during = X.diff(X.values(cur, sentBase, now1), sentBase, now1);
        var fin = X.merge(res.entries || {}, during), st = X.apply(fin, relevelFn), fb = { synced: true, entries: fin };
        var differs = !X.same(X.values(st, fb, now1), X.values(cur, fb, now1));
        store.set('syncBase', fb); SYNC.last = Date.now(); store.set('syncLast', SYNC.last); SYNC.error = null;
        if (Object.keys(during).length) SYNC.again = true;
        if (differs) return writeState(st).then(function () { if (!T) route(); });
      })
      .catch(function (e) { SYNC.error = String(e && e.message || e); })
      .then(function () { SYNC.busy = false; paintSync(); if (SYNC.again) { SYNC.again = false; scheduleSync(300, true); } });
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
    store.set('favs', st.favs); store.set('usedIt', st.usedIt);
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
    if (!syncReady()) { toast('The profile service can’t be reached right now. Try again in a moment.'); return Promise.resolve(); }
    return fetch(PUSH.worker_url.replace(/\/$/, '') + '/p/' + c).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (res) {
        if (!res.entries || !Object.keys(res.entries).length) { toast('No profile has that code. Check it and try again.'); return; }
        // today's word on this device was drawn without the profile: draw it again from the profile
        return P.historyDelete(today()).then(function () { return P.kvSet('code', c); }).then(function () {
          S.code = c; store.set('syncBase', { synced: false, entries: {} });
          return reload().then(syncNow).then(function () {
            route();
            toast(SYNC.error ? 'Profile code set. It will sync once the service can be reached.' : 'Profile restored. This device now shares it, and stays in step with the others.');
          });
        });
      })
      .catch(function () { toast('The profile service can’t be reached right now. Try again in a moment.'); });
  }
  function paintSync() { var el = document.getElementById('sync-status'); if (el) el.textContent = syncedText(); }
  function syncedText() {
    if (!syncReady()) return 'Sync is off: the profile service can’t be reached.';
    if (SYNC.error && !SYNC.last) return 'Not synced yet: ' + SYNC.error + '.';
    if (!SYNC.last) return 'Not synced yet.';
    var min = Math.round((Date.now() - SYNC.last) / 60000);
    return (SYNC.error ? 'Last synced ' : 'Synced ') + (min < 1 ? 'just now' : min < 60 ? min + ' min ago' : min < 1440 ? Math.round(min / 60) + ' h ago' : Math.round(min / 1440) + ' days ago') + '.';
  }

  // ---------- seed (portable jump-start) ----------
  // An old 5-character seed code (theta + region + that day's word index), still accepted by the profile code field.
  function decodeSeed(code) {
    if (!code || !DATA) return null;
    code = code.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (code.length !== 5) return null;
    var th = parseInt(code.slice(0, 2), 36);
    var rBit = code[2];
    var wIdx = parseInt(code.slice(3, 5), 36);
    if (isNaN(th) || isNaN(wIdx)) return null;
    var theta = th / 10;
    var region = rBit === '1' ? 'uk' : 'us';
    var entry = DATA.entries[wIdx] || null;
    return { theta: theta, region: region, wordId: entry ? entry.id : null, wordIdx: wIdx };
  }

  function applySeed(code) {
    var d = decodeSeed(code);
    if (!d) return Promise.resolve(false);
    // Build a minimal profile at the decoded theta
    var p = S.profile || P.testResult(P.testStart());    // base profile structure
    // the seed is the new starting point: ratings are counted from here (see P.setRating)
    p.theta = p.theta0 = p.edge = d.theta; p.sigma = p.sigma0 = 1; p.rated = []; p.seeded = today(); p.at = today();
    S.settings.region = d.region;
    S.profile = p;
    // Record today's word as seen so the app shows it
    var promises = [
      P.kvSet('profile', p),
      P.kvSet('settings', S.settings),
    ];
    if (d.wordId) {
      var rec = { id: d.wordId, date: today() };
      promises.push(P.historyAdd(rec));
    }
    return Promise.all(promises).then(reload).then(function () { sendProfile(); return true; });
  }

  // Cloud sync (history, favourites and ratings across devices) is parked: the seed code covers moving to a new
  // device. The full version is in git history (added in 4aa493f) if it comes back; the alert worker still has its /sync routes.

  // ---------- router ----------
  var routeSeq = 0;
  function route() {
    if (!DATA) return;
    var my = ++routeSeq;
    var h = location.hash.replace(/^#\/?/, ''), tab = h.split('/')[0] || 'today';
    if (synth) synth.cancel();
    if (tab !== 'level') { T = null; document.body.classList.remove('deck-open'); }
    // untested users now land on today with a subtle nudge instead of being redirected to #/level
    var p;
    if (tab === 'w') p = vWord(decodeURIComponent(h.split('/')[1] || ''));
    else if (tab === 'review') p = vReview();
    else if (tab === 'library') p = vLibrary(h.split('/')[1]);
    else if (tab === 'saved') { location.replace('#/library/saved'); return; }
    else if (tab === 'archive') { location.replace('#/library/archive'); return; }
    else if (tab === 'profile') p = vProfile();
    else if (tab === 'settings') { location.replace('#/profile'); return; }
    else if (tab === 'level') p = vLevel();
    else { tab = 'today'; p = vToday(); }
    var cur = tab === 'w' ? (sessionStorage.getItem('wotd-back') || '#/library').replace('#/', '') : tab === 'level' ? 'profile' : tab;
    [].forEach.call(document.querySelectorAll('.tabs a'), function (a) {
      if (a.dataset.tab === cur) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    Promise.resolve(p).then(function () { if (my === routeSeq) paintDot(); }).catch(function (err) {
      if (my === routeSeq) view.innerHTML = '<p class="empty">Something went wrong loading this page. Close Aptly and open it again.</p>';
      if (window.console) console.error(err);
    });
  }
  function paintDot() {
    var dot = document.getElementById('review-dot');
    if (dot) dot.hidden = !(DATA && store.get('reviewed', '') !== today() && reviewItems().length);
  }

  // ---------- interactions (one delegated listener) ----------
  view.addEventListener('click', function (ev) {
    var t = ev.target.closest('button, a'); if (!t) return;
    var d = t.dataset;
    if (d.say) { speak(d.say, t); return; }
    if (d.ans) { answer(d.ans); return; }
    if (d.test === 'start') { T = { st: P.testStart(), card: null, busy: false }; vLevelDeck(); return; }
    if (d.test === 'skip') { store.set('skipTest', true); location.hash = '#/today'; return; }
    if (d.test === 'quit') { ev.preventDefault(); T = null; document.body.classList.remove('deck-open'); if (S.profile) location.hash = '#/profile'; else route(); return; }
    if (d.test === 'undo') { if (T && !T.busy && T.st.trials.length) { P.testUndo(T.st); nextCard(); } return; }
    if (d.region) { setRegion(d.region, t); return; }
    if (d.lib) {
      libTab = d.lib;
      [].forEach.call(document.querySelectorAll('.sub-tab'), function (b) { b.classList.toggle('active', b.dataset.lib === libTab); });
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
    if (d.unreq != null) { removeRequest(+d.unreq); return; }
    if (d.qa != null) { quizAnswer(t); return; }
    if (d.reveal != null) { var card = t.closest('.card'); card.querySelector('.back-side').hidden = false; card.querySelector('.prompt').hidden = true; t.remove(); return; }
    if (d.from) sessionStorage.setItem('wotd-back', d.from);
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
    var inp = document.getElementById('addw-in'), term = inp.value.trim().replace(/\s+/g, ' ');
    if (!term || !/^[a-zA-Z' -]{2,40}$/.test(term)) { toast('Type a single word or a short phrase.'); return; }
    addRequest(term); inp.value = '';
  });

  function setRegion(r, btn) {
    if (r === R()) return;
    S.settings.region = r;
    P.kvSet('settings', S.settings).then(function () {
      [].forEach.call(btn.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.region === r)); });
      sendProfile();
      var tab = (location.hash.replace(/^#\/?/, '').split('/')[0] || 'today');
      if (tab === 'profile') vProfile();
      toast(r === 'uk' ? 'British English: spellings, pronunciation and phrases now follow British usage.' : 'American English: spellings, pronunciation and phrases now follow American usage.');
    });
  }
  function toggleUsed(id, btn) {
    var u = usedIt();
    if (u[id]) delete u[id]; else u[id] = today();
    store.set('usedIt', u); sendProfile();
    btn.classList.toggle('on', !!u[id]); btn.setAttribute('aria-pressed', String(!!u[id]));
    btn.querySelector('span').textContent = u[id] ? 'Used it ' + prettyDate(u[id]) : 'I used it';
    if (u[id]) toast('Nice. That’s ' + Object.keys(u).length + (Object.keys(u).length === 1 ? ' word' : ' words') + ' you’ve put to use. It leaves the review list.');
  }
  // ---------- share as a picture ----------
  // A 1080 x 1350 card (fits Instagram, WhatsApp and LinkedIn): the word, pronunciation, meaning and one example.
  // It is drawn as soon as an entry is shown, so tapping Share can hand the picture over at once (iPhones only allow
  // sharing files straight after a tap).
  var CARDS = {};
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
            font('600 ' + size); lines = wrap(x, e.term, IN);
            if (size <= 80 || (lines.length <= most && lines.every(function (l) { return x.measureText(l).width <= IN; }))) break;
            if (most === 1 && size <= 116 && e.term.indexOf(' ') > 0) { most = 2; size = 140; }
          }
          while (lines.length > 1 && bw > 300 && wrap(x, e.term, bw - 12).length === lines.length) bw -= 12;
          y += size * 0.72;
          wrap(x, e.term, bw).forEach(function (l, i) { if (i) y += size * 1.02; put(l, M, INK); });
          y += size * 0.25 + 62;
          font('44'); put(e.ipa, M, INK2); var w = x.measureText(e.ipa).width;
          font('italic 44'); put(e.pos, M + w + 26, MUTED);
          y += 40; if (draw) { x.fillStyle = RULE; x.fillRect(M, y, IN, 2); }
          y += 8; font('54'); wrap(x, e.meaning, IN).slice(0, 5).forEach(function (l) { y += 70; put(l, M, INK); });
          // the example, with the word itself in bold italic as in the app
          var s = e.write, m = findTerm(s, e.term) || { i: s.length, n: 0 }, sp = /\s$/.test(s.slice(0, m.i)) ? ' ' : '', px = M;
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
            font('44'); e.pairs.slice(0, k).forEach(function (p) { y += 57; put(p, M, INK2); });
          }
          return y;
        }
        var top = 196, bottom = H - 206, k = Math.min(3, (e.pairs || []).length);      // drop a collocation rather than cut one short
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
      }).catch(function () { return null; });
  }
  function shareText(e) { return e.term + ' — ' + e.meaning + (e.speak ? '\n“' + e.speak + '”' : ''); }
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
  function skipMenu(id, isToday, btn) {
    var box = btn.parentNode.querySelector('.skip-menu');
    if (box) { box.remove(); return; }
    box = document.createElement('div'); box.className = 'skip-menu';
    box.innerHTML = '<p class="small">Why skip it? It won’t come again either way.</p>'
      + '<button class="btn" type="button" data-skipwhy="know" data-skipid="' + id + '"' + (isToday ? ' data-skiptoday="1"' : '') + '>I already use it</button>'
      + '<button class="btn" type="button" data-skipwhy="useless" data-skipid="' + id + '"' + (isToday ? ' data-skiptoday="1"' : '') + '>Not useful to me</button>';
    btn.parentNode.appendChild(box);
  }
  function skip(id, why, isToday) {
    var p = S.profile; if (!p) return;
    p.skipped = (p.skipped || []).filter(function (x) { return x !== id; }).concat([id]);
    if (why === 'know') P.setRating(p, DATA, id, 'easy');            // "I already use it" counts as "too easy"
    P.kvSet('profile', p).then(function () { return isToday ? P.historyDelete(today()) : null; }).then(reload).then(function () {
      sendProfile();
      if (isToday) { toast('Skipped. Here’s another word for today.'); route(); }
      else toast('Skipped. It won’t come as a daily word.');
    });
  }
  function addRequest(term) {
    var e = P.findEntry(DATA, term), p = S.profile;
    var list = (p ? p.requests : store.get('requests', [])) || [];
    if (list.some(function (r) { return r.term.toLowerCase() === term.toLowerCase(); })) { toast('Already on your list.'); return; }
    list.push({ term: term, at: today() });
    var save = p ? (p.requests = list, P.kvSet('profile', p)) : (store.set('requests', list), Promise.resolve());
    save.then(reload).then(function () {
      sendProfile();
      var seen = e && S.history.some(function (h) { return h.id === e.id; });
      toast(!e ? 'Added. It will be written up in the next daily top-up, then come as a daily word.' : seen ? 'You’ve had that one already; it’s in your Library.' : 'It’s in Aptly: it will be your next daily word.');
      vProfile();
    });
  }
  function removeRequest(i) {
    var p = S.profile, list = (p ? p.requests : store.get('requests', [])) || [];
    list.splice(i, 1);
    var save = p ? (p.requests = list, P.kvSet('profile', p)) : (store.set('requests', list), Promise.resolve());
    save.then(reload).then(function () { sendProfile(); vProfile(); });
  }
  function quizAnswer(btn) {
    var card = btn.closest('.quiz'); if (card.classList.contains('done')) return;
    card.classList.add('done');
    [].forEach.call(card.querySelectorAll('.qopt'), function (b) { if (b.dataset.ok === '1') b.classList.add('right'); });
    if (btn.dataset.ok !== '1') btn.classList.add('wrong');
    var gap = card.querySelector('.gap'), ok = card.querySelector('.qopt.right');
    gap.textContent = ok ? ok.dataset.qa : ''; gap.classList.add('filled');
  }
  function rate(t) {
    var r = t.dataset.rate, eid = t.dataset.id, was = store.get('r:' + eid, null), now = was === r ? null : r;
    if (now) store.set('r:' + eid, now); else store.del('r:' + eid);
   
    [].forEach.call(t.parentNode.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.rate === now)); });
    if (PUSH && PUSH.worker_url) fetch(PUSH.worker_url.replace(/\/$/, '') + '/rate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: clientId(), id: eid, rating: now || 'none' }) }).catch(function () {});
    if (!S.profile) return;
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
  function topDate() { document.getElementById('top-date').textContent = prettyDate(today(), false).replace(/^(\w+) (\d+)$/, '$2 $1'); }
  var shownDate = null;
  // the index is fetched again when the app comes back after a few hours or on a new day, so new words show up
  var loadedAt = 0;
  function loadIndex() {
    return fetch('words.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (d) {
      DATA = d; IDX = null; loadedAt = Date.now();
      Object.keys(FULL).forEach(function (id) { var e = byId(id); if (!e || e.h !== FULL[id]._h) delete FULL[id]; });
    });
  }
  function refresh() {
    var stale = Date.now() - loadedAt > 3 * 3600e3 || today() !== shownDate;
    (stale ? loadIndex().catch(function () {}) : Promise.resolve()).then(reload).then(function () {
      var d = today(); if (d !== shownDate) { shownDate = d; topDate(); }
      var tab = (location.hash.replace(/^#\/?/, '').split('/')[0] || 'today');
      if (tab !== 'level') route();
    });
  }
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && DATA) { refresh(); scheduleSync(400, true); } });

  Promise.all([loadIndex(), reload().then(ensureCode)]).then(function () {
    return (S.profile && S.profile.theta0 == null) ? upgradeProfile() : null;
  }).then(function () {
    shownDate = today(); topDate(); route();
  }).catch(function (err) {
    view.innerHTML = '<p class="empty">Could not load the words. Check your connection and reopen Aptly.</p>';
    if (window.console) console.error(err);
  });

  // Updates: check for a new version every time the app comes to the front, and reload once when it takes over
  var VERSION = '24 · 16 Dec 2026';
  if ('serviceWorker' in navigator) {
    var hadController = !!navigator.serviceWorker.controller, reloaded = false;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
      document.addEventListener('visibilitychange', function () { if (!document.hidden) reg.update().catch(function () {}); });
    }).catch(function () {});
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (hadController && !reloaded && !T) { reloaded = true; location.reload(); }
    });
  }

  // ---------- daily alert (Web Push; on iPhone it works from the Home Screen app) ----------
  fetch('push/deployed.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (p) {
    if (p && p.worker_url && p.vapid_public) {
      PUSH = p; bellSetup(); paintSync(); scheduleSync(1000, true);
    }
    else bellPending();
  }).catch(bellPending);

  // the bell is always shown; until the alert service is live it explains that instead of offering a switch
  function bellPending() {
    var bell = document.getElementById('bell'), pop = document.getElementById('bell-pop');
    bell.hidden = false; bell.className = 'bell pending'; bell.setAttribute('aria-label', 'Daily alert: not available yet');
    bell.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!pop.hidden) { pop.hidden = true; bell.setAttribute('aria-expanded', 'false'); return; }
      pop.innerHTML = '<p class="bp-head">Daily alert: coming soon</p><p>The service that sends the 12:30 alert is still being set up. Once it is live, tap here to turn the alert on. Your daily word is ready in the app either way.</p>';
      pop.hidden = false; bell.setAttribute('aria-expanded', 'true');
    });
    document.addEventListener('click', function (e) { if (!pop.hidden && !pop.contains(e.target) && !bell.contains(e.target)) { pop.hidden = true; bell.setAttribute('aria-expanded', 'false'); } });
  }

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
      if (st === 'install') return open('<p class="bp-head">Daily alert</p><p>On iPhone, alerts work from the Home Screen app. Tap <b>Share</b>, then <b>Add to Home Screen</b>, and open Aptly from there.</p>');
      if (st === 'blocked') return open('<p class="bp-head">Alerts are blocked</p><p>Allow notifications for Aptly in your phone settings, then tap the bell again.</p>');
      if (st === 'off') return open('<p class="bp-head">Daily alert</p><p>Get the day’s word at 12:30 PM Riyadh time. Nothing else, and you can turn it off here any time.</p><p class="bp-acts"><button class="btn primary" type="button" data-a="on">Turn on</button></p>');
      open('<p class="bp-head">Daily alert is on</p><p>The day’s word arrives at 12:30 PM Riyadh time.</p><p class="bp-acts"><button class="btn" type="button" data-a="test">Send a test</button><button class="btn" type="button" data-a="off">Turn off</button></p>');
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
      if (s && Date.now() - (store.get('pushSync', 0) || 0) > 864e5) post('/subscribe', s.toJSON()).then(function () { store.set('pushSync', Date.now()); }).catch(function () {});
      paint();
    }).catch(function () {});
  }
})();
