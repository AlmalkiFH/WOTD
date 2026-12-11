#!/usr/bin/env python3
"""Map every written entry to a stable sense ID (en:<lemma>:<pos>:<n>) and write data/aliases.json.

Entries keep their slug IDs ("candid", "hinge-on") in the app, because readers' history, favourites and seed codes
are keyed by them. aliases.json maps both ways, so the planner and scorer can work in sense IDs while the phone keeps
working in slugs.

Words are matched to the Open English WordNet sense whose definition shares the most content words with the entry's
`meaning` (ties go to the earlier, commoner sense). Phrases, and words WordNet lacks, get en:<slug>:phrase:1 or
en:<lemma>:<pos>:1 with no synset.

Run:  python3 tools/migrate_ids.py         (prints the matches with both texts, for a quick human look)
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POS_OF = {"adjective": "adj", "verb": "v", "noun": "n", "adverb": "adv"}
WN_POS = {"adj": ("a", "s"), "v": ("v",), "n": ("n",), "adv": ("r",)}
STOP = set("a an the of to in on for with by or and as at be is are it its this that from not no any some one "
           "something someone especially very more most than also often usually being having".split())

def words(t):
    return {w for w in re.findall(r"[a-z]+", t.lower()) if w not in STOP and len(w) > 2}

def stem(w):
    for suf in ("ing", "ed", "es", "s", "ly"):
        if w.endswith(suf) and len(w) - len(suf) >= 4:
            return w[: -len(suf)]
    return w

def overlap(a, b):
    A, B = {stem(w) for w in words(a)}, {stem(w) for w in words(b)}
    return len(A & B) / (len(A) ** 0.5 * len(B) ** 0.5) if A and B else 0.0

def senses_for(en, lemma, pos):
    out = []
    for w in en.words(lemma):
        if w.pos in WN_POS[pos]:
            out.extend(w.senses())
    return out

def match(en, e):
    """(sid, synset, n, definition, score) for one entry."""
    if e.get("kind") == "phrase":
        return f"en:{e['id']}:phrase:1", None, 1, None, None
    lemma = e["term"].lower()
    first = (e.get("pos") or "").split(",")[0].strip()
    pos = POS_OF.get(first, "n")
    best = None
    for p in [pos] + [x for x in ("adj", "v", "n", "adv") if x != pos]:
        ss = senses_for(en, lemma, p)
        for i, s in enumerate(ss, start=1):
            d = s.synset().definition() or ""
            sc = overlap(e.get("meaning", ""), d + " " + " ".join(s.synset().lemmas())) - 0.02 * (i - 1)
            if best is None or sc > best[4]:
                best = (f"en:{lemma}:{p}:{i}", s.synset().id, i, d, sc)
        if best is not None:
            break                                    # stay in the entry's own part of speech when WordNet has it
    return best or (f"en:{lemma}:{pos}:1", None, 1, None, None)

def load_wn():
    """Open English WordNet through the `wn` package; None if it can't be installed or downloaded here (then the
    sense bank's own copy of the first senses is used, which covers nearly every word worth writing up)."""
    try:
        import wn
    except ImportError:
        return None
    try:
        return wn.Wordnet("oewn:2024")
    except Exception:
        try:
            wn.download("oewn:2024", progress_handler=None)
            return wn.Wordnet("oewn:2024")
        except Exception:
            return None

class _Bank:
    """Stand-in for `wn` built from data/senses.jsonl.gz: words(lemma) -> objects with .pos and .senses()."""
    def __init__(self):
        import gzip
        self.by = {}
        with gzip.open(ROOT / "data/senses.jsonl.gz", "rt", encoding="utf-8") as f:
            for line in f:
                r = json.loads(line)
                if r["kind"] == "word":
                    self.by.setdefault(r["lemma"], []).append(r)
    def words(self, lemma):
        wnpos = {"adj": "a", "v": "v", "n": "n", "adv": "r"}
        out = {}
        for r in sorted(self.by.get(lemma, []), key=lambda r: r["n"]):
            out.setdefault(r["pos"], []).append(r)
        return [_W(wnpos[p], rs) for p, rs in out.items()]

class _W:
    def __init__(self, pos, rows):
        self.pos, self.rows = pos, rows
    def senses(self):
        return [_S(r) for r in self.rows]

class _S:
    def __init__(self, r):
        self.r = r
    def synset(self):
        return self
    @property
    def id(self):
        return self.r["synset"]
    def definition(self):
        return self.r["g"]
    def lemmas(self):
        return [self.r["lemma"]]

def aliases(en=None, verbose=False):
    en = en or load_wn() or _Bank()
    entries = json.load(open(ROOT / "data/entries.json", encoding="utf-8"))
    old = {}
    p = ROOT / "data/aliases.json"
    if p.exists():
        old = json.load(open(p, encoding="utf-8")).get("by_slug", {})
    by_slug, detail = {}, []
    for e in entries:
        if e["id"] in old:                           # a sense ID, once given, never changes
            by_slug[e["id"]] = old[e["id"]]
            continue
        if re.fullmatch(r"en:[a-z0-9'-]+:(n|v|adj|adv|phrase):\d+", e.get("sid") or ""):
            by_slug[e["id"]] = e["sid"]             # the writer named the sense (from refill/plan.json)
            continue
        sid, syn, n, d, sc = match(en, e)
        by_slug[e["id"]] = sid
        detail.append((e["id"], sid, sc, e.get("meaning", ""), d))
    out = {"note": "Entry slug <-> sense ID. Never change a mapping once given; add new ones only.",
           "by_slug": by_slug, "by_sid": {v: k for k, v in by_slug.items()}}
    json.dump(out, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=1, sort_keys=True)
    if verbose:
        for slug, sid, sc, m, d in detail:
            flag = "  CHECK" if sc is not None and sc < 0.15 else ""
            print(f"{slug:28} {sid:32} {'' if sc is None else round(sc, 2)}{flag}\n    entry: {m}\n    wn:    {d}")
    return by_slug

if __name__ == "__main__":
    aliases(verbose=True)
