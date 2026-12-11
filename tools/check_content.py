#!/usr/bin/env python3
"""Automatic checks on written entries (entry schema v2), run before any entry is merged and again by build.py.

Fails an entry when:
  - a required field is missing (v2 adds etymology, hook, related, respell)
  - `meaning` is over 25 words, `hook` or `mnemonic` over 25, `etymology` under 6 or over 45 words
  - `meaning` uses a word rarer than Zipf 3.0 (3.5 for level bands 1-2): definitions use plain words
  - `write` or `speak` doesn't contain the headword in a recognisable form
  - `related` isn't 2-3 real words, each tagged synonym, antonym or same root, none the headword itself
  - `respell` isn't plain syllables with the stressed one in capitals (SAN-gwin; for phrases, per word)
  - more than 60% of the word 3-grams in `meaning`, `etymology`, `hook` or `mnemonic` appear in a source text
    (WordNet's definitions, Wiktionary's glosses and etymology): our text is written in-house, never copied

Usage:
  python3 tools/check_content.py                    check data/entries.json
  python3 tools/check_content.py refill/incoming.json
  python3 tools/check_content.py --ids candid,tepid
Exit code 1 if any entry fails. Needs `wn` (oewn:2024) and wordfreq; Wiktionary pages are fetched once and cached.
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

V2_REQUIRED = ["etymology", "hook", "related", "respell"]
RELS = {"synonym", "antonym", "same root"}
MAX_OVERLAP = 0.60

def nwords(t):
    return len(re.findall(r"[A-Za-z0-9'’-]+", t or ""))

def syllables(word):
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return 0
    groups = re.findall(r"[aeiouy]+", w)
    n = len(groups)
    if w.endswith("e") and not w.endswith(("le", "ee")) and n > 1:
        n -= 1
    return max(1, n)

def fk_grade(text):
    sents = max(1, len(re.findall(r"[.!?;]+", text)) or 1)
    words = re.findall(r"[A-Za-z]+", text)
    if not words:
        return 0.0
    syl = sum(syllables(w) for w in words)
    return 0.39 * len(words) / sents + 11.8 * syl / len(words) - 15.59

IRREGULAR = {"come": ["came"], "take": ["took", "taken"], "fall": ["fell", "fallen"], "bear": ["bore", "borne"],
             "make": ["made"], "go": ["went", "gone"], "give": ["gave", "given"], "get": ["got", "gotten"],
             "keep": ["kept"], "hold": ["held"], "stand": ["stood"], "run": ["ran"], "sell": ["sold"], "tell": ["told"],
             "think": ["thought"], "bring": ["brought"], "catch": ["caught"], "lose": ["lost"], "pay": ["paid"],
             "lay": ["laid"], "hang": ["hung"], "draw": ["drew", "drawn"], "throw": ["threw", "thrown"],
             "break": ["broke", "broken"], "slip": ["slipped"], "kick": ["kicked"], "weigh": ["weighed"],
             "do": ["did", "done", "does"], "have": ["had", "has"], "be": ["is", "was", "were", "been", "are"],
             "drive": ["drove", "driven"], "rise": ["rose", "risen"], "shake": ["shook", "shaken"], "strike": ["struck"],
             "swear": ["swore", "sworn"], "tear": ["tore", "torn"], "wear": ["wore", "worn"], "win": ["won"],
             "forgo": ["forwent", "forgone"], "foresee": ["foresaw", "foreseen"], "spell": ["spelled", "spelt"],
             "one's": ["my", "your", "his", "her", "its", "our", "their", "own"]}

def forms(term):
    """Spellings that count as the headword appearing in an example."""
    t = term.lower()
    out = {t} | set(IRREGULAR.get(t, []))
    if " " not in t:
        stem = t[:-1] if t.endswith("e") else t
        out |= {t + "s", t + "es", t + "d", t + "ed", stem + "ing", t + "ing", t + "ly", t[:-1] + "ies", t[:-1] + "ied",
                t + t[-1] + "ed", t + t[-1] + "ing", t[:-1] + "ily", t[:-2] + "ly"}
    return out

def has_term(e, text):
    text = text.lower().replace("’", "'")
    term = e["term"].lower().replace("’", "'")
    if e.get("kind") == "phrase":
        # phrases: every content word of the phrase (minus 'something', 'someone', 'one's') must appear, any form
        core = [w for w in re.findall(r"[a-z']+", term) if w not in {"something", "someone", "one's", "ones", "a", "an", "the", "to", "of", "on", "in", "by", "with", "for", "at", "from"}]
        return all(any(f in text for f in forms(w)) for w in core) if core else term in text
    return any(re.search(r"\b" + re.escape(f) + r"\b", text) for f in forms(term))

RESPELL = re.compile(r"^[A-Za-z]+(?:-[A-Za-z]+)*(?: [A-Za-z]+(?:-[A-Za-z]+)*)*$")

def respell_ok(r):
    if not r or not RESPELL.match(r):
        return False
    syl = re.split(r"[- ]", r)
    return any(s.isupper() and len(s) > 1 or (len(s) == 1 and s.isupper()) for s in syl)

def trigrams(t):
    w = re.findall(r"[a-z]+", (t or "").lower())
    return {tuple(w[i:i + 3]) for i in range(len(w) - 2)}

def overlap(text, sources):
    mine = trigrams(text)
    if not mine:
        return 0.0
    src = set().union(*[trigrams(s) for s in sources]) if sources else set()
    return len(mine & src) / len(mine)

_WN = None
def wn_glosses(term):
    global _WN
    try:
        import wn
        if _WN is None:
            _WN = wn.Wordnet("oewn:2024")
        return [s.definition() or "" for w in _WN.words(term.lower()) for s in w.synsets()] + \
               [x for w in _WN.words(term.lower()) for s in w.synsets() for x in s.examples()]
    except Exception:
        return []

def source_texts(e):
    from sources import wiktionary
    out = wn_glosses(e["term"])
    for rec in wiktionary(e["term"], pause=0.2):
        out.append(rec.get("etymology_text") or "")
        for s in rec.get("senses", []) or []:
            out += s.get("glosses") or []
            out += [x.get("text", "") for x in s.get("examples", []) or [] if isinstance(x, dict)]
    return [t for t in out if t]

def check(e, online=True):
    """List of problems for one entry (empty = passes)."""
    from wordfreq import zipf_frequency
    p = []
    for k in V2_REQUIRED:
        if not e.get(k) and not (k == "respell" and e.get("kind") == "phrase"):
            p.append(f"missing {k}")                     # phrases need no respelling
    if nwords(e.get("meaning")) > 25:
        p.append(f"meaning has {nwords(e['meaning'])} words (max 25)")
    for k, lo, hi in (("hook", 4, 25), ("mnemonic", 3, 25), ("etymology", 6, 45)):
        if e.get(k) and not (lo <= nwords(e[k]) <= hi):
            p.append(f"{k} has {nwords(e[k])} words ({lo}-{hi})")
    # reading level of the definition: it must not lean on words rarer than Zipf 3.0 (about 1 per million words;
    # 3.5 for level bands 1-2). Grade formulas misjudge one-line definitions, so the words themselves are checked.
    lvl = e.get("level") or e.get("band")
    floor = 3.5 if lvl in (1, 2) else 3.0
    own = forms(e["term"].lower()) | set(re.findall(r"[a-z]+", e["term"].lower()))
    def zf(w):
        cands = [w] + [w[: -len(x)] + y for x, y in (("ies", "y"), ("es", ""), ("s", ""), ("ly", ""), ("ily", "y"),
                                                     ("ness", ""), ("ments", "ment"), ("ed", ""), ("ing", ""))
                       if w.endswith(x) and len(w) - len(x) >= 3]
        return max(zipf_frequency(c, "en") for c in cands)
    hard = sorted({w for w in re.findall(r"[a-z]+", (e.get("meaning") or "").lower())
                   if len(w) > 3 and w not in own and zf(w) < floor})
    if hard:
        p.append(f"meaning uses rare words: {', '.join(hard)}")
    for k in ("write", "speak"):
        if e.get(k) and not has_term(e, e[k]):
            p.append(f"{k} doesn't contain '{e['term']}'")
    rel = e.get("related") or []
    if rel and not (2 <= len(rel) <= 3):
        p.append("related needs 2-3 words")
    for r in rel:
        if not isinstance(r, dict) or r.get("rel") not in RELS or not r.get("w"):
            p.append(f"related item {r} needs w + rel (synonym, antonym, same root)")
        elif r["w"].lower() == e["term"].lower():
            p.append("related lists the headword itself")
        elif all(zipf_frequency(x, "en") == 0 for x in r["w"].lower().split()):
            p.append(f"related word '{r['w']}' isn't a known English word")
    if e.get("respell") and not respell_ok(e["respell"]):
        p.append(f"respell '{e['respell']}' should look like SAN-gwin (stressed syllable in capitals)")
    if online:
        src = source_texts(e)
        for k in ("meaning", "etymology", "hook", "mnemonic"):
            if e.get(k):
                o = overlap(e[k], src)
                if o > MAX_OVERLAP:
                    p.append(f"{k} overlaps source text {o:.0%} (max {MAX_OVERLAP:.0%}): rewrite in our own words")
    return p

def main(argv):
    path = ROOT / "data/entries.json"
    ids = None
    for a in argv:
        if a.startswith("--ids"):
            ids = set(a.split("=", 1)[1].split(",")) if "=" in a else None
        elif a.endswith(".json"):
            path = Path(a)
    if "--ids" in argv:
        ids = set(argv[argv.index("--ids") + 1].split(","))
    entries = json.loads(path.read_text(encoding="utf-8"))
    bad = 0
    for e in entries:
        if ids and e["id"] not in ids:
            continue
        probs = check(e)
        if probs:
            bad += 1
            print(f"{e['id']}: " + "; ".join(probs))
    n = len(entries) if not ids else len(ids)
    print(f"{n - bad} of {n} entries pass")
    return 1 if bad else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
