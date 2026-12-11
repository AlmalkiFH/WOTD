#!/usr/bin/env python3
"""Daily top-up of the WOTD word list. docs/REFILL.md is the procedure; docs/WRITER.md is the writing brief.

  python3 tools/refill.py plan [--words N] [--phrases N]   what to write today, level by level, with a shortlist
  python3 tools/refill.py merge                            check refill/incoming.json and add it to the list

The plan shares a day's writing over the seven level bands (1 = B1 words ... 4 = C2 ... 7 = rare words natives know):
  1. Requests first: words readers asked for that aren't written yet, on top of the quota.
  2. Seed: any band with fewer than SEED words (or SEED_PHRASES phrases) is filled first, emptiest first, so a new
     reader at any level has about three weeks of words on day one. While any band is short, the quota doubles.
  3. Follow readers: the rest goes where readers are: refill/levels.json (the alert service's GET /levels, how many
     readers sit at each band, no identities) or, failing that, the one reader in refill/status.json or
     data/reader.json. Each reader counts half for their own band and a quarter for each band either side.
Within a band, candidates come from data/bank.json, ordered by Everyday worthiness W (data/scores.jsonl.gz, made by
tools/score.py), with each word's senses (sense ID, meaning, difficulty b, W); words failing the safety gate are left
out. Each is checked against Wiktionary: words
Wiktionary marks archaic, obsolete, rare, slang or offensive, alternative spellings, and mostly specialist terms are
dropped before the writer sees them. Every phone picks from the same written entries, so a word written for one
reader is ready for every reader at that level: the writing grows with the number of levels, not of people.

The writer turns refill/plan.json into refill/incoming.json by docs/WRITER.md: today a scheduled Claude session;
later tools/write_api.py (the Claude API) with the same brief, without changing anything else.
"""
import json, re, subprocess, sys, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from sources import grounding          # noqa: E402
from region import similarity          # noqa: E402

REFILL = ROOT / "refill"
BANDS = range(1, 8)
SEED, SEED_PHRASES = 21, 6             # per band: three weeks of words, a phrase every fourth day
DAILY_WORDS, DAILY_PHRASES = 8, 2      # a normal day; doubled while any band is below its seed
SHORTLIST, LOOKUPS = 3, 60             # candidates offered per word to write (4 in band 7); Wiktionary checks per band
BAD_LABELS = {"archaic", "obsolete", "dated", "rare", "slang", "vulgar", "offensive", "derogatory"}
NOT_A_HEADWORD = re.compile(r"^(alternative (form|spelling)|misspelling|obsolete|archaic|nonstandard|eye dialect)", re.I)

def coord(e):
    if e.get("level") is not None:
        return e["level"]
    return (4.6 - e["fz"]) / 0.4 if e.get("fz") is not None else None

def band_of(c):
    return max(1, min(7, round(c)))

def reader():
    st = REFILL / "status.json"
    if st.exists():
        r = json.loads(st.read_text()).get("reader")
        if r:
            r["source"] = "alert service (GET /reader)"
            return r
    r = json.loads((ROOT / "data/reader.json").read_text())
    r["source"] = "data/reader.json (fallback)"
    return r

def demand(r):
    """band -> weight: where readers' daily words come from."""
    lv = REFILL / "levels.json"
    counts, source = {}, ""
    if lv.exists():
        counts = {int(k): v for k, v in (json.loads(lv.read_text()).get("bands") or {}).items() if v}
        source = "alert service (GET /levels)"
    if not counts:
        theta = float(4.0 if r.get("theta") is None else r["theta"])
        counts, source = {band_of(theta + 0.5): 1}, r["source"]
    w = {b: 0.0 for b in BANDS}
    for b, n in counts.items():
        for d, share in ((0, 0.5), (-1, 0.25), (1, 0.25)):
            w[max(1, min(7, b + d))] += n * share
    return w, counts, source

def allocate(total, short, weights):
    """Share `total` items: bands short of their seed first (most short first), the rest by weight."""
    alloc, left, short = {b: 0 for b in BANDS}, total, {b: n for b, n in short.items() if n > 0}
    while left and short:
        b = max(short, key=lambda k: (short[k], -k))
        alloc[b] += 1; short[b] -= 1; left -= 1
        if short[b] <= 0:
            del short[b]
    tw = sum(weights.values())
    if left and tw:
        raw = {b: left * w / tw for b, w in weights.items()}
        base = {b: int(v) for b, v in raw.items()}
        for b in sorted(raw, key=lambda k: raw[k] - base[k], reverse=True)[: left - sum(base.values())]:
            base[b] += 1
        for b, n in base.items():
            alloc[b] += n
    return {b: n for b, n in alloc.items() if n}

def unsuitable(g):
    main = g["senses"][:4]
    first = " ".join(s["gloss"] for s in main[:2])
    return (not g["found"]) or (set(g["labels"]) & BAD_LABELS and len(main) <= 2) or \
        (main and sum(1 for s in main if s.get("topics")) > len(main) / 2) or \
        bool(main and NOT_A_HEADWORD.match(main[0]["gloss"])) or \
        any(t in ("alt-of", "misspelling", "form-of") for s in main[:1] for t in s.get("tags", [])) or \
        "Alternative form of" in first[:40]

def arg(name, default):
    if name in sys.argv:
        return int(sys.argv[sys.argv.index(name) + 1])
    return default

def plan():
    REFILL.mkdir(exist_ok=True)
    words = json.loads((ROOT / "words.json").read_text())
    entries = words["entries"]
    bank = json.loads((ROOT / "data/bank.json").read_text())
    rejected = set(json.loads((ROOT / "data/rejected.json").read_text())) if (ROOT / "data/rejected.json").exists() else set()
    fakes = set(json.loads((ROOT / "calibration.json").read_text())["fakes"])
    r = reader()
    weights, readers, source = demand(r)

    stock_w = {b: sum(1 for e in entries if e["kind"] == "word" and coord(e) is not None and band_of(coord(e)) == b) for b in BANDS}
    stock_p = {b: sum(1 for e in entries if e["kind"] == "phrase" and coord(e) is not None and band_of(coord(e)) == b) for b in BANDS}
    seeding = any(stock_w[b] < SEED for b in BANDS) or any(stock_p[b] < SEED_PHRASES for b in BANDS)
    n_words = arg("--words", DAILY_WORDS * (2 if seeding else 1))
    n_phrases = arg("--phrases", DAILY_PHRASES * (2 if seeding else 1))
    alloc_w = allocate(n_words, {b: SEED - stock_w[b] for b in BANDS}, weights)
    alloc_p = allocate(n_phrases, {b: SEED_PHRASES - stock_p[b] for b in BANDS}, weights)

    have = {e["term"].lower() for e in entries} | {e.get("uk", {}).get("term", "").lower() for e in entries}
    asked = list(r.get("requests", []))
    if (REFILL / "requests.json").exists():                 # the scale-up path: every reader's requests, pooled
        asked += json.loads((REFILL / "requests.json").read_text())
    requests = []
    for t in asked:
        t = (t.get("term") if isinstance(t, dict) else t or "").strip()
        if t and t.lower() not in have and t.lower() not in [x.lower() for x in requests]:
            requests.append(t)

    # v2: each candidate carries its senses from the sense bank (sense ID, WordNet meaning, difficulty b, Everyday
    # worthiness W); words that fail the safety gate are dropped, and each band's list is ordered by W
    import gzip
    gloss, sc = {}, {}
    with gzip.open(ROOT / "data/senses.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            gloss[row["sid"]] = row["g"]
    with gzip.open(ROOT / "data/scores.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            rec = json.loads(line)
            sc.setdefault(rec["lemma"], []).append(rec)
    def senses_of(w):
        out = []
        for rec in sorted(sc.get(w, []), key=lambda r: -((r.get("tracks") or {}).get("everyday", {}).get("W", -1))):
            ev = (rec.get("tracks") or {}).get("everyday")
            out.append({"sid": rec["sid"], "meaning": gloss.get(rec["sid"], ""), "b": rec["b"],
                        "W": ev["W"] if ev else None, "sensitive": rec.get("sens", [])})
        return out
    blocked = {w for w, recs in sc.items() if any(r["S"] == 0 for r in recs)}
    def best_w(x):
        # best Everyday W among the word's senses; sensitive-topic senses count 0.3 less, and the old bank priority
        # (professional usefulness, tools/build_bank.py) breaks near-ties
        ss = [s["W"] - (0.3 if s["sensitive"] else 0) for s in senses_of(x["w"]) if s["W"] is not None]
        return (max(ss) if ss else -1) + 0.02 * x.get("s", 0)
    bank = sorted(bank, key=lambda x: (x["b"], -best_w(x)))

    candidates, looked = {}, 0
    for b, n in sorted(alloc_w.items()):
        want, out, tries = n * (SHORTLIST + (1 if b == 7 else 0)), [], 0
        for x in bank:                                      # within each band, best Everyday worthiness first
            if x["b"] != b or x["w"] in have or x["w"] in rejected or x["w"] in fakes or x["w"] in blocked:
                continue
            if len(out) >= want or tries >= LOOKUPS:
                break
            tries += 1; looked += 1
            g = grounding(x["w"])
            if unsuitable(g):
                continue
            out.append(dict(x, wiktionary=g, step=round((4.6 - x["fz"]) / 0.4, 2), senses=senses_of(x["w"])[:4]))
        candidates[str(b)] = out

    out = {
        "date": datetime.date.today().isoformat(),
        "readers": {"source": source, "bands": {str(k): v for k, v in sorted(readers.items())}},
        "stock": {"words": {str(b): stock_w[b] for b in BANDS}, "phrases": {str(b): stock_p[b] for b in BANDS}},
        "seed": {"words": SEED, "phrases": SEED_PHRASES, "seeding": seeding},
        "write": {"total": n_words + n_phrases + len(requests), "requested": len(requests),
                  "words": {str(b): n for b, n in sorted(alloc_w.items())},
                  "phrases": {str(b): n for b, n in sorted(alloc_p.items())}},
        "requests": [{"term": t, "wiktionary": grounding(t)} for t in requests],
        "candidates": candidates,
        "phrase_guidance": "For each band in write.phrases, write that many idioms, phrasal verbs or fixed expressions "
                           "at that level (set \"level\" to the band). Across a week, mix American-only, British-only "
                           "and shared phrases; most should be used in both varieties. Each must have a Wiktionary entry.",
    }
    (REFILL / "plan.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(f"readers: {source}; bands {out['readers']['bands']}")
    print("written so far, words per band: " + ", ".join(f"{b}: {stock_w[b]}" for b in BANDS)
          + "; phrases: " + ", ".join(f"{b}: {stock_p[b]}" for b in BANDS))
    print(f"{'seeding (quota doubled): ' if seeding else ''}write {out['write']['total']} today: {len(requests)} requested, "
          f"words {out['write']['words']}, phrases {out['write']['phrases']}")
    for b, xs in candidates.items():
        print(f"band {b} shortlist ({len(xs)}): " + ", ".join(x["w"] for x in xs))
    print(f"({looked} Wiktionary checks) plan written to refill/plan.json")

REQUIRED = ["id", "term", "kind", "pos", "ipa", "ipa_uk", "register", "meaning", "pairs", "write", "speak", "confuse", "today",
            "etymology", "hook", "related", "respell"]

def merge():
    inc = REFILL / "incoming.json"
    if not inc.exists():
        sys.exit("refill/incoming.json not found")
    new = json.loads(inc.read_text())
    path = ROOT / "data/entries.json"
    entries = json.loads(path.read_text())
    ids = {e["id"] for e in entries}
    terms = {e["term"].lower() for e in entries}
    problems, warnings = [], []
    for e in new:
        for k in REQUIRED:
            if not e.get(k) and not (k == "respell" and e.get("kind") == "phrase"):
                problems.append(f"{e.get('id')}: missing {k}")
        if e.get("id") in ids or e.get("term", "").lower() in terms:
            problems.append(f"{e.get('id')}: already in the list")
        if not re.fullmatch(r"[a-z0-9-]{1,60}", e.get("id", "")):
            problems.append(f"{e.get('id')}: id must be lowercase letters, digits and hyphens")
        if e.get("kind") == "phrase" and not e.get("level"):
            problems.append(f"{e.get('id')}: phrases need a level (1-7)")
        if e.get("kind") == "word":
            g = grounding(e["term"])
            for mine, refs, label in ((e.get("ipa", ""), g["ipa_us"], "US"), (e.get("ipa_uk", ""), g["ipa_uk"], "UK")):
                if refs and max(similarity(mine, x) for x in refs) < 0.75:
                    warnings.append(f"{e['id']}: {label} IPA {mine} differs from Wiktionary {refs[:2]}")
        if e.get("id") and e.get("term"):
            from check_content import check
            problems += [f"{e['id']}: {x}" for x in check(e, online=True)]   # lengths, headword, overlap with sources
        ids.add(e.get("id")); terms.add(e.get("term", "").lower())
    if problems:
        print("\n".join(problems)); sys.exit(1)
    entries.extend(new)
    path.write_text("[\n" + ",\n\n".join(json.dumps(e, ensure_ascii=False) for e in entries) + "\n]\n")
    rej_in = REFILL / "rejected.json"
    if rej_in.exists():
        rp = ROOT / "data/rejected.json"
        rej = set(json.loads(rp.read_text())) if rp.exists() else set()
        rej |= set(json.loads(rej_in.read_text()))
        rp.write_text(json.dumps(sorted(rej), ensure_ascii=False, indent=0) + "\n")
    res = subprocess.run([sys.executable, str(ROOT / "tools/build.py")], capture_output=True, text=True)
    print(res.stdout + res.stderr)
    if res.returncode:
        # roll back so a failed build never leaves a half-merged list
        path.write_text("[\n" + ",\n\n".join(json.dumps(e, ensure_ascii=False) for e in entries[: len(entries) - len(new)]) + "\n]\n")
        sys.exit("build failed; entries.json restored")
    if warnings:
        print("check these pronunciations:\n  " + "\n  ".join(warnings))
    print(f"merged {len(new)} entries")

if __name__ == "__main__":
    {"plan": plan, "merge": merge}.get(sys.argv[1] if len(sys.argv) > 1 else "", lambda: sys.exit(__doc__))()
