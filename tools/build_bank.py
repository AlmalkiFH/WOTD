#!/usr/bin/env python3
"""Build data/bank.json: the pool of candidate words that future entries are written from.

Every general-vocabulary single word in Open English WordNet, with:
  w      the word (American spelling)         uk     British spelling, if different (VarCon)
  pos    parts of speech (a adj, v verb, n noun, r adverb)
  fz, b  word-family frequency (Zipf) and difficulty band 1-7 (tools/freq.py)
  work   'nawl' (academic) or 'bsl' (business) when on those lists
  g      WordNet's short meaning, to ground the writer
  s      a priority score (work lists, adjectives/verbs/adverbs, many senses, general-meaning categories; lower
         for see-through forms of commoner words, higher for words on the CEFR teaching lists). Within a band, the
         daily writer works down this order.
Specialist vocabulary (plants, animals, anatomy, chemicals, places, units, ...) and inflected forms are left out.
Bands 1-7 are kept, so every reader from B1 to native level has words: band 1 only from Zipf 4.0 to 4.4 (B1 words,
not everyday ones), band 7 only down to Zipf 1.4 (rare, but still met in serious writing).
The final usefulness check happens when a word is written up (Wiktionary labels + the writer + the fact-checker);
words turned down there go to data/rejected.json and are not proposed again.

Run rarely (the sources are frozen or slow-moving):  python3 tools/build_bank.py
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from freq import family_zipf, band          # noqa: E402
from sources import work_lists, us_to_uk, fetch     # noqa: E402

SPECIALIST = {"noun.plant", "noun.animal", "noun.body", "noun.substance", "noun.food", "noun.location", "noun.object",
              "noun.quantity", "noun.shape"}
GENERAL = {"noun.cognition", "noun.communication", "noun.act", "noun.attribute", "noun.state", "noun.feeling",
           "noun.event", "noun.motive", "verb.cognition", "verb.communication", "verb.social", "verb.change", "verb.competition",
           "verb.emotion", "verb.possession", "verb.creation", "adj.all", "adv.all"}
# meanings that mark a specialist subject: these words are kept but ranked low
DOMAIN = re.compile(r"^\(?(of |in |used of )?(music|musical|botany|botanical|zoology|anatomy|anatomical|chemistry|chemical|physics|mathematics|"
                    r"mathematical|geometry|nautical|medicine|medical|pathology|law|legal|computer|computing|biology|biological|linguistics|"
                    r"grammar|grammatical|phonetics|chess|golf|baseball|football|cricket|tennis|military|heraldry|printing|"
                    r"astronomy|geology|meteorology|electronics|genetics|psychiatry|logic|theology|ecclesiastical|architecture)\b", re.I)
DIRECTIONAL = re.compile(r"(north|south|east|west).*|.*wards?|.*wise|bi(weekly|monthly|annual).*")
# a prefix or suffix on a much commoner word adds little to learn ('unclouded', 'meanly', 'lifelessly'): ranked low
PREFIXES = ("un", "non")
SUFFIXES = (("ically", "ic"), ("ably", "able"), ("ibly", "ible"), ("ily", "y"), ("lessly", "less"), ("ly", ""),
            ("ness", ""), ("less", ""), ("ful", ""))

def transparent(lemma, fz):
    for p in PREFIXES:
        if lemma.startswith(p) and len(lemma) - len(p) >= 4 and family_zipf(lemma[len(p):]) >= fz + 0.8:
            return True
    for suf, add in SUFFIXES:
        base = lemma[: -len(suf)] + add
        if lemma.endswith(suf) and len(base) >= 4 and family_zipf(base) >= fz + 0.6:
            return True
    return False

def main():
    import wn
    try:
        en = wn.Wordnet("oewn:2024")
    except Exception:
        wn.download("oewn:2024", progress_handler=None)
        en = wn.Wordnet("oewn:2024")
    work, uk = work_lists(), us_to_uk()
    # words that teaching lists put at a CEFR level (CEFR-J A1-B2, Octanove C1-C2) are proven useful: ranked higher
    import csv
    listed = set()
    for name in ("cefrj", "octanove"):
        with open(fetch(name), encoding="utf-8") as f:
            listed |= {r["headword"].split("/")[0].strip().lower() for r in csv.DictReader(f)}
    lemmas = {}
    for w in en.words():
        lemma = w.lemma()
        if not re.fullmatch(r"[a-z]{4,}", lemma):
            continue
        syns = w.synsets()
        lex = {s.lexfile() for s in syns}
        if lex and (lex <= SPECIALIST or lex <= {"adj.pert"} or lex <= SPECIALIST | {"adj.pert"}):
            continue                                    # specialist only, or only 'relating to X' adjectives
        if DIRECTIONAL.fullmatch(lemma):
            continue
        d = lemmas.setdefault(lemma, {"pos": set(), "lex": set(), "n": 0, "g": None})
        d["pos"].add(w.pos if w.pos != "s" else "a")
        d["lex"] |= lex
        d["n"] += len(syns)
        defs = [x.definition() for x in syns]
        d["dom"] = d.get("dom", 0) + sum(1 for x in defs if DOMAIN.search(x))
        if d["g"] is None and syns:
            d["g"] = syns[0].definition()
    verbs = {l for l, d in lemmas.items() if "v" in d["pos"]}
    uk_forms = set(uk.values()) - set(uk.keys())         # 'rationalise' when 'rationalize' is the American form
    out = []
    for lemma, d in lemmas.items():
        # inflected forms: 'abducting', 'abbreviated', 'abstracts' when the base verb/noun is there
        if (lemma.endswith("ing") and (lemma[:-3] in verbs or lemma[:-3] + "e" in verbs)) or \
           (lemma.endswith("ed") and (lemma[:-2] in verbs or lemma[:-1] in verbs)) or \
           (lemma.endswith("s") and lemma[:-1] in lemmas and not lemma.endswith("ss")):
            continue
        if lemma in uk_forms:
            continue
        fz = family_zipf(lemma)
        if fz <= 0:
            continue
        b = band(fz)
        if fz >= 4.4 or fz < 1.4:
            continue                                    # everyday words (A1-A2) and the very rarest are left out
        general = len(d["lex"] & GENERAL) / max(1, len(d["lex"]))
        domain = d.get("dom", 0) / max(1, d["n"])
        technical = bool(re.search(r"(ization|isation|ology|itis|osis|ectomy|meter|graph|ide|ase)$", lemma))
        concrete = d["lex"] and d["lex"] <= {"noun.artifact", "noun.object", "noun.phenomenon", "noun.substance", "noun.food"}
        score = (1 if lemma in work else 0) + 3 * general + (1.5 if d["pos"] & {"a", "v", "r"} else 0) \
            + min(d["n"], 6) / 3 - 3 * domain - (2 if technical else 0) - (1.5 if concrete else 0) \
            - (2.5 if transparent(lemma, fz) else 0) + (1.5 if lemma in listed else 0)
        item = {"w": lemma, "pos": "".join(sorted(d["pos"])), "fz": fz, "b": b, "g": (d["g"] or "")[:160], "s": round(score, 2)}
        if lemma in work:
            item["work"] = work[lemma]
        if lemma in uk:
            item["uk"] = uk[lemma]
        out.append(item)
    out.sort(key=lambda x: (x["b"], -x["s"], x["w"]))
    (ROOT / "data").mkdir(exist_ok=True)
    with open(ROOT / "data/bank.json", "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(x, ensure_ascii=False, separators=(",", ":")) for x in out) + "\n]\n")
    json.dump(uk, open(ROOT / "data/us_uk.json", "w"), ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    per = {k: sum(1 for x in out if x["b"] == k) for k in range(1, 8)}
    print(f"bank: {len(out)} candidate words; per band {per}; {sum(1 for x in out if 'work' in x)} on the work lists; "
          f"{len(uk)} American->British spellings")

if __name__ == "__main__":
    main()
