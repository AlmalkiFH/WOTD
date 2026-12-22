/* Aptly profile sync: one profile, kept at the alert service under its profile code, live on every device that uses
   the code. Pure functions (tested in Node: tools/tests/sync.test.js); app.js does the storage and the network.

   The profile is a map of entries, key -> { v: value, t: ms when it last changed }. Every part that can change on its
   own is its own entry, so two devices that change different things never overwrite each other:
     level            the level test result and its settings (everything in the profile but the parts below)
     region           'us' | 'uk'
     reviewed         the last day the Review tab was opened
     h:<date>         that day's word { id, no, day, theta, region }
     f:<id>           a favourite                       r:<id>  a rating 'easy' | 'right' | 'obscure'
     u:<id>           "I used it" (the date)            s:<id>  a skipped word
     v:<id>           where the word stands in Review { n, due, on, ok } (pick.js reviewAnswer)
     q:<term>         a requested word { term, at }
   A removed thing stays as an entry with v = null, so the removal reaches the other devices too.
   Merging: for each key the later change wins. A device that has never synced sends its entries with t = 1, so when
   it joins a profile, the profile's own values win and only what it alone has is added.
   The service's storage can answer with a copy up to a minute old, or lose one: what this device knows and the answer
   lacks is kept here and sent again (missing), never dropped.

   Ratings: the level is replayed from the test result plus the ratings in order (pick.js relevel). `level.rated`
   keeps that order; a rating given on another device after the test (t > level.since) and not yet in it is added
   after, in time order, so no rating is lost when two devices rate at once. */
(function (root) {
  'use strict';
  var DERIVED = ['theta', 'sigma', 'ratings', 'rated', 'moved', 'skipped', 'requests', 'code', 'since'];
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function clean(o) { return o == null ? null : JSON.parse(JSON.stringify(o)); }
  // the kinds of entry this version knows. An entry of any other kind (from a newer version on another device) is left
  // as it is: not used, and never taken for something removed here
  var KNOWN = /^(level|region|reviewed|[hfrusvq]:.+)$/;
  var DATE = /^\d{4}-\d{2}-\d{2}$/;
  // a profile comes from the network: anything that isn't the shape this version writes is skipped, not shown
  function valid(kind, id, v) {
    if (kind === 'level') return typeof v === 'object' && !Array.isArray(v) && typeof v.at === 'string' && (v.theta0 == null || isFinite(v.theta0));
    if (kind === 'h') return DATE.test(id) && typeof v === 'object' && typeof v.id === 'string' && (v.no == null || typeof v.no === 'number');
    if (kind === 'r') return v === 'easy' || v === 'right' || v === 'obscure';
    if (kind === 'u') return typeof v === 'string' && DATE.test(v);
    if (kind === 'v') return typeof v === 'object' && typeof v.n === 'number' && (v.due == null || DATE.test(v.due));
    if (kind === 'q') return typeof v === 'object' && typeof v.term === 'string';
    return true;
  }

  // the order the level counts the ratings in: the level's own list, then ratings given since the test and not yet in
  // it (from another device), in time order. ratings: {id: r}; entries: the profile's entries (for the times)
  function ratedOrder(lv, ratings, entries) {
    var listed = {}, out = (lv.rated || []).filter(function (id) { listed[id] = 1; return ratings[id]; });
    var t = function (id) { var e = entries['r:' + id]; return e ? e.t : 0; };
    Object.keys(ratings).filter(function (id) { return !listed[id] && ratings[id] && t(id) > (lv.since || 0); })
      .sort(function (a, b) { return t(a) - t(b) || (a < b ? -1 : 1); }).forEach(function (id) { out.push(id); });
    return out;
  }

  // st: { profile, history, region, favs: [id], ratings: {id: r}, usedIt: {id: date}, reviews: {id: state}, reviewed, requests }
  // base: the profile as last synced ({ synced, entries }); now: Date.now()
  function values(st, base, now) {
    var v = {}, p = st.profile, b = base && base.entries && base.entries.level && base.entries.level.v;
    v.region = st.region === 'uk' ? 'uk' : 'us';
    if (st.reviewed) v.reviewed = st.reviewed;
    (st.history || []).forEach(function (h) {
      v['h:' + h.date] = clean({ id: h.id, no: h.no == null ? null : h.no, day: h.day == null ? null : h.day, theta: h.theta == null ? null : h.theta, region: h.region || null });
    });
    (st.favs || []).forEach(function (id) { v['f:' + id] = 1; });
    Object.keys(st.ratings || {}).forEach(function (id) { if (st.ratings[id]) v['r:' + id] = st.ratings[id]; });
    Object.keys(st.usedIt || {}).forEach(function (id) { if (st.usedIt[id]) v['u:' + id] = st.usedIt[id]; });
    Object.keys(st.reviews || {}).forEach(function (id) { if (st.reviews[id]) v['v:' + id] = clean(st.reviews[id]); });
    ((p ? p.requests : st.requests) || []).forEach(function (r) {
      var term = String(r && r.term != null ? r.term : r); v['q:' + term.toLowerCase()] = { term: term, at: (r && r.at) || null };
    });
    if (p) {
      (p.skipped || []).forEach(function (id) { v['s:' + id] = 1; });
      var lv = {};
      Object.keys(p).forEach(function (k) { if (DERIVED.indexOf(k) < 0 && p[k] !== undefined) lv[k] = p[k]; });
      lv.rated = (p.rated || []).map(function (x) { return x.id; });
      // a new test, a seed or a reset level starts the count of ratings again from now
      lv.since = b && b.at === p.at && b.theta0 === p.theta0 ? b.since : base && base.synced ? now : 1;
      // ratings this device took over from another one do not change the level: only its own new ratings do
      if (b && lv.since === b.since && same(lv.rated, ratedOrder(b, st.ratings || {}, base.entries))) lv.rated = b.rated || [];
      v.level = clean(lv);
    }
    return v;
  }

  // the entries that changed on this device since the last sync
  function diff(vals, base, now) {
    var out = {}, old = (base && base.entries) || {}, t = base && base.synced ? now : 1, keys = {};
    Object.keys(vals).forEach(function (k) { keys[k] = 1; });
    Object.keys(old).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) {
      var cur = vals[k] === undefined ? null : vals[k], was = old[k];
      if (was ? same(was.v, cur) : cur === null) return;
      if (vals[k] === undefined && !KNOWN.test(k)) return;
      out[k] = { v: cur, t: t };
    });
    return out;
  }

  // for each key the later change wins; on a tie the first map's value stays
  function merge(a, b) {
    var out = {}, k;
    for (k in a) out[k] = a[k];
    for (k in b) if (!out[k] || b[k].t > out[k].t) out[k] = b[k];
    return out;
  }

  // what this device knows (its last sync plus what it just sent) that the service's answer lacks, or has an older and
  // different value of: a stale or lost copy there. It goes out again with the next sync, with its own times.
  function missing(known, got) {
    var out = {};
    Object.keys(known).forEach(function (k) {
      if (!got[k] || (got[k].t < known[k].t && !same(got[k].v, known[k].v))) out[k] = known[k];
    });
    return out;
  }

  // the profile as this device stores it. relevel: pick.js relevel with the words list, or null to leave theta as it is
  function apply(entries, relevel) {
    var st = { profile: null, history: [], region: 'us', favs: [], ratings: {}, usedIt: {}, reviews: {}, reviewed: null, requests: [] };
    var favT = [], ratingT = {}, skipped = [], reqs = [];
    Object.keys(entries).forEach(function (k) {
      var e = entries[k], v = e.v, i = k.indexOf(':'), kind = i < 0 ? k : k.slice(0, i), id = i < 0 ? '' : k.slice(i + 1);
      if (v == null || !valid(kind, id, v)) return;
      if (k === 'region') st.region = v === 'uk' ? 'uk' : 'us';
      else if (k === 'reviewed') st.reviewed = String(v);
      else if (kind === 'h') st.history.push({ date: id, id: v.id, no: v.no, day: v.day, theta: v.theta, region: v.region });
      else if (kind === 'f') favT.push([e.t, id]);
      else if (kind === 'r') { st.ratings[id] = v; ratingT[id] = e.t; }
      else if (kind === 'u') st.usedIt[id] = v;
      else if (kind === 'v') st.reviews[id] = v;
      else if (kind === 's') skipped.push([e.t, id]);
      else if (kind === 'q') reqs.push([v.at || '', e.t, v]);
    });
    st.history.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    st.favs = favT.sort(function (a, b) { return a[0] - b[0]; }).map(function (x) { return x[1]; });
    st.requests = reqs.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]; }).map(function (x) { return { term: x[2].term, at: x[2].at }; });
    var lv = entries.level && entries.level.v;
    if (lv && valid('level', '', lv)) {
      var p = clean(lv);
      p.rated = ratedOrder(lv, st.ratings, entries).map(function (id) { return { id: id, r: st.ratings[id] }; });
      p.skipped = skipped.sort(function (a, b) { return a[0] - b[0]; }).map(function (x) { return x[1]; });
      p.requests = st.requests;
      delete p.since;
      st.profile = relevel ? relevel(p) : p;
    }
    return st;
  }

  // the summary the daily top-up reads (GET /levels, GET /reader): level and requests, no history
  // entries: the profile as this device sends it (its last sync plus its changes); t: how fresh the summary is, so a
  // device whose level is behind does not overwrite a newer summary
  function meta(st, entries) {
    var p = st.profile, t = 0;
    Object.keys(entries || {}).forEach(function (k) { if (/^(level|region|r:|q:)/.test(k) && entries[k].t > t) t = entries[k].t; });
    return { t: t, theta: p && typeof p.theta === 'number' ? Math.round(p.theta * 100) / 100 : null, region: st.region === 'uk' ? 'uk' : 'us',
      ratings: p ? (p.rated || []).length : 0, requests: ((p ? p.requests : st.requests) || []).map(function (r) { return r.term; }).slice(0, 25) };
  }

  // 8 letters and digits, no look-alikes (0 o 1 l i), so a code read aloud or retyped comes through
  // the code is the only key to a profile, so it is drawn from the browser's secure random numbers
  function secureRandom() { return root.crypto && root.crypto.getRandomValues ? root.crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296 : Math.random(); }
  function newCode(rnd) {
    var A = 'abcdefghjkmnpqrstuvwxyz23456789', s = ''; rnd = rnd || secureRandom;
    for (var i = 0; i < 8; i++) s += A[Math.floor(rnd() * A.length)];
    return s;
  }
  function showCode(c) { return String(c || '').toUpperCase().replace(/(.{4})(?=.)/g, '$1 '); }   // "PDX8 CNDN 5J"
  function readCode(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

  var api = { values: values, diff: diff, merge: merge, missing: missing, apply: apply, meta: meta, same: same, newCode: newCode, showCode: showCode, readCode: readCode };
  root.AptlySync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
