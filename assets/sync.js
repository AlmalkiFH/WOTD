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
     q:<term>         a requested word { term, at }
   A removed thing stays as an entry with v = null, so the removal reaches the other devices too.
   Merging: for each key the later change wins. A device that has never synced sends its entries with t = 1, so when
   it joins a profile, the profile's own values win and only what it alone has is added.

   Ratings: the level is replayed from the test result plus the ratings in order (pick.js relevel). `level.rated`
   keeps that order; a rating given on another device after the test (t > level.since) and not yet in it is added
   after, in time order, so no rating is lost when two devices rate at once. */
(function (root) {
  'use strict';
  var DERIVED = ['theta', 'sigma', 'ratings', 'rated', 'moved', 'skipped', 'requests', 'code', 'since'];
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function clean(o) { return o == null ? null : JSON.parse(JSON.stringify(o)); }

  // the order the level counts the ratings in: the level's own list, then ratings given since the test and not yet in
  // it (from another device), in time order. ratings: {id: r}; entries: the profile's entries (for the times)
  function ratedOrder(lv, ratings, entries) {
    var listed = {}, out = (lv.rated || []).filter(function (id) { listed[id] = 1; return ratings[id]; });
    var t = function (id) { var e = entries['r:' + id]; return e ? e.t : 0; };
    Object.keys(ratings).filter(function (id) { return !listed[id] && ratings[id] && t(id) > (lv.since || 0); })
      .sort(function (a, b) { return t(a) - t(b) || (a < b ? -1 : 1); }).forEach(function (id) { out.push(id); });
    return out;
  }

  // st: { profile, history, region, favs: [id], ratings: {id: r}, usedIt: {id: date}, reviewed, requests }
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

  // the profile as this device stores it. relevel: pick.js relevel with the words list, or null to leave theta as it is
  function apply(entries, relevel) {
    var st = { profile: null, history: [], region: 'us', favs: [], ratings: {}, usedIt: {}, reviewed: null, requests: [] };
    var favT = [], ratingT = {}, skipped = [], reqs = [];
    Object.keys(entries).forEach(function (k) {
      var e = entries[k], v = e.v, i = k.indexOf(':'), kind = i < 0 ? k : k.slice(0, i), id = i < 0 ? '' : k.slice(i + 1);
      if (v == null) return;
      if (k === 'region') st.region = v === 'uk' ? 'uk' : 'us';
      else if (k === 'reviewed') st.reviewed = v;
      else if (kind === 'h') st.history.push({ date: id, id: v.id, no: v.no, day: v.day, theta: v.theta, region: v.region });
      else if (kind === 'f') favT.push([e.t, id]);
      else if (kind === 'r') { st.ratings[id] = v; ratingT[id] = e.t; }
      else if (kind === 'u') st.usedIt[id] = v;
      else if (kind === 's') skipped.push([e.t, id]);
      else if (kind === 'q') reqs.push([v.at || '', e.t, v]);
    });
    st.history.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    st.favs = favT.sort(function (a, b) { return a[0] - b[0]; }).map(function (x) { return x[1]; });
    st.requests = reqs.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]; }).map(function (x) { return { term: x[2].term, at: x[2].at }; });
    var lv = entries.level && entries.level.v;
    if (lv) {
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
  function newCode(rnd) {
    var A = 'abcdefghjkmnpqrstuvwxyz23456789', s = ''; rnd = rnd || Math.random;
    for (var i = 0; i < 8; i++) s += A[Math.floor(rnd() * A.length)];
    return s;
  }
  function showCode(c) { return String(c || '').toUpperCase().replace(/(.{4})(?=.)/g, '$1 '); }   // "PDX8 CNDN 5J"
  function readCode(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

  var api = { values: values, diff: diff, merge: merge, apply: apply, meta: meta, same: same, newCode: newCode, showCode: showCode, readCode: readCode };
  root.AptlySync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
