#!/usr/bin/env python3
"""Build data/senses.jsonl.gz: the sense-level word bank.

The unit is a word sense, not a spelling: "table" (to postpone) and "table" (furniture) are separate candidates.
Every sense gets a stable ID  en:<lemma>:<pos>:<n>  (pos = n, v, adj, adv; n = its order in Open English WordNet
for that lemma and part of speech, 1 = first). The ID never changes when an entry's text is rewritten, so history
and schedules stay valid across refreshes. Phrases from data/entries.json get en:<id>:phrase:1.

One JSON object per line. Lemma-level features are repeated on each of the lemma's senses so every row stands alone:

  sid, lemma, pos, n, synset, lex          ID, OEWN synset, lexicographer file (noun.cognition, adj.all, ...)
  g, ex                                    WordNet's definition (<=160 chars) and whether it has an example
  nsen, nsen_pos                           senses of the lemma in all parts of speech / in this one
  fz, band                                 word-family Zipf frequency and app band 1-7 (tools/freq.py)
  pk, prev                                 word prevalence: share of people who know it, and its z score
  aoa, conc, syll, stress                  age of acquisition (years), concreteness 1-5, syllables, CMU stress
  dpos                                     the lemma's most frequent part of speech in film subtitles (SUBTLEX-US)
  cefr, work, uk                           CEFR list level, academic/business list, British spelling
  special, domain, transparent             specialist-only lexfiles, subject-labelled meaning, see-through form
  safe_tags                                safety tags found on ANY Wiktionary sense of the lemma (any POS)
  reg                                      register tags on this POS's first Wiktionary senses (archaic, dated, ...)
  obsolete                                 most of this POS's Wiktionary senses are obsolete or archaic
  ety, etyma, roots, eponym                etymology length (chars), source etyma [[lang, word]], affix parts, eponym
  topics                                   Wiktionary topics on this POS's first 3 senses (sensitive-topic flags)

Run:  python3 tools/build_senses.py      (first run downloads ~3.5 GB of Wiktionary into cache/, then reduces it)
"""
import csv, gzip, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from freq import family_zipf, band                                    # noqa: E402
from sources import (work_lists, us_to_uk, fetch, prevalence, aoa, concreteness, cmu, wikt_extract,  # noqa: E402
                     wikt_facts, SAFETY_TAGS, REGISTER_TAGS)
from build_bank import SPECIALIST, DOMAIN, DIRECTIONAL, transparent  # noqa: E402

OUT = ROOT / "data" / "senses.jsonl.gz"
POS = {"n": "n", "v": "v", "a": "adj", "s": "adj", "r": "adv"}
WIKT_POS = {"n": {"noun"}, "v": {"verb"}, "adj": {"adj"}, "adv": {"adv"}, "phrase": {"phrase", "verb", "noun", "adj", "adv", "prep_phrase", "intj"}}
MAX_RANK = 3              # senses kept per lemma and part of speech (later ones are rarely a good daily word)
FZ_MIN, FZ_MAX = 1.0, 5.0
EPONYM = re.compile(r"\b(named after|eponym|from the name of|after (the )?[A-Z][a-z]+ [A-Z][a-z]+)", re.I)

def cefr_levels():
    order = ["A1", "A2", "B1", "B2", "C1", "C2"]
    best = {}
    for name in ("cefrj", "octanove"):
        with open(fetch(name), encoding="utf-8") as f:
            for r in csv.DictReader(f):
                hw, lv = r["headword"].split("/")[0].strip().lower(), r["CEFR"].strip()
                if lv in order and (hw not in best or order.index(lv) < order.index(best[hw])):
                    best[hw] = lv
    return best

def lemma_wikt(recs, pos):
    """Wiktionary facts for one lemma: safety tags over every sense of every POS; register and etymology for `pos`."""
    safe = set()
    for r in recs:
        for s in r["senses"]:
            safe |= (set(s["t"]) | set(s["c"])) & SAFETY_TAGS
    mine = [r for r in recs if r["pos"] in WIKT_POS[pos]] or recs
    first = [s for r in mine for s in r["senses"]][:4]
    topics = {c for s in first[:3] for c in s["c"]}             # topics of this POS's main senses only
    reg = sorted({t for s in first for t in s["t"] if t in REGISTER_TAGS})
    allsen = [s for r in mine for s in r["senses"]]
    old = sum(1 for s in allsen if {"obsolete", "archaic"} & set(s["t"]))
    ety = max(mine, key=lambda r: len(r["ety"])) if mine else {"ety": "", "etyma": [], "roots": []}
    return {"safe_tags": sorted(safe), "topics": sorted(topics)[:8], "reg": reg,
            "obsolete": bool(allsen) and old / len(allsen) > 0.5,
            "ety": len(ety["ety"]), "etyma": ety.get("etyma", [])[:4], "roots": ety.get("roots", [])[:4],
            "eponym": bool(EPONYM.search(ety["ety"])),
            "hy": next((r["hy"] for r in mine if r.get("hy")), None)}

def entry_row(e, sid, wk=None):
    """A bank row for a written entry whose sense the bank lacks (phrases; words written after the last bank build).
    Without Wiktionary facts (wk=None) the row is marked `unchecked`: the review agent checks its safety by hand."""
    _, lemma, pos, n = sid.split(":")
    term = e["term"].lower()
    w = lemma_wikt(wk.get(term, []), pos if pos in WIKT_POS else "phrase") if wk is not None else \
        {"safe_tags": [], "topics": [], "reg": [], "obsolete": False, "ety": 0, "etyma": [], "roots": [], "eponym": False}
    core = re.sub(r"\b(something|someone|one's|ones)\b", " ", term).split()
    fz = e.get("fz") or family_zipf(max(core, key=len) if core else term)
    row = {"sid": sid, "lemma": term if pos == "phrase" else lemma, "kind": "phrase" if pos == "phrase" else "word",
           "pos": pos, "n": int(n), "synset": None, "lex": "phrase" if pos == "phrase" else None,
           "g": e.get("meaning", "")[:160], "ex": True, "nsen_pos": 1, "domain": False, "fz": fz,
           "band": e.get("level") or band(fz), "pk": None, "prev": None, "aoa": None, "dpos": None, "conc": None,
           "syll": None, "stress": None, "cefr": None, "work": None, "uk": None, "special": False,
           "transparent": False, "nsen": 1, **{k: v for k, v in w.items() if k != "hy"}}
    if wk is None:
        row["unchecked"] = True
    return row

def main():
    import wn
    try:
        en = wn.Wordnet("oewn:2024")
    except Exception:
        wn.download("oewn:2024", progress_handler=None)
        en = wn.Wordnet("oewn:2024")
    work, uk = work_lists(), us_to_uk()
    uk_forms = set(uk.values()) - set(uk.keys())
    prev, ages, conc, pron, cefr = prevalence(), aoa(), concreteness(), cmu(), cefr_levels()

    # 1. lemmas and their OEWN senses, grouped by part of speech
    lemmas = {}
    for w in en.words():
        lemma = w.lemma()
        if not re.fullmatch(r"[a-z]{3,}", lemma) or DIRECTIONAL.fullmatch(lemma) or lemma in uk_forms:
            continue
        pos = POS[w.pos]
        d = lemmas.setdefault(lemma, {})
        d.setdefault(pos, []).extend(w.senses())
    verbs = {l for l, d in lemmas.items() if "v" in d}
    keep = {}
    for lemma, d in lemmas.items():
        if (lemma.endswith("ing") and (lemma[:-3] in verbs or lemma[:-3] + "e" in verbs)) or \
           (lemma.endswith("ed") and (lemma[:-2] in verbs or lemma[:-1] in verbs)) or \
           (lemma.endswith("s") and lemma[:-1] in lemmas and not lemma.endswith("ss")):
            continue                                                  # inflected forms
        fz = family_zipf(lemma)
        if FZ_MIN <= fz <= FZ_MAX:
            keep[lemma] = (d, fz)
    print(f"lemmas kept: {len(keep)}", flush=True)

    # 2. Wiktionary facts for those lemmas (and the phrases already written)
    entries = json.load(open(ROOT / "data/entries.json", encoding="utf-8"))
    phrases = {e["term"].lower() for e in entries if e.get("kind") == "phrase"}
    wikt_extract(set(keep) | phrases | {e["term"].lower() for e in entries})
    wk = wikt_facts()

    # senses already written up are always kept, whatever their rank
    al = json.load(open(ROOT / "data/aliases.json", encoding="utf-8"))["by_slug"] if (ROOT / "data/aliases.json").exists() else {}
    need = {}
    for sid in al.values():
        _, lemma, pos, n = sid.split(":")
        if pos != "phrase":
            need[(lemma, pos)] = max(need.get((lemma, pos), 0), int(n))
            if lemma not in keep and lemma in lemmas:
                keep[lemma] = (lemmas[lemma], family_zipf(lemma))
    rows = []
    for lemma, (d, fz) in sorted(keep.items()):
        nsen = sum(len(v) for v in d.values())
        lex_all = {s.synset().lexfile() for v in d.values() for s in v}
        special = bool(lex_all) and lex_all <= (SPECIALIST | {"adj.pert"})
        pk = prev.get(lemma)
        a = ages.get(lemma, {})
        c = pron.get(lemma)
        base = {"fz": fz, "band": band(fz), "pk": pk[0] if pk else None, "prev": pk[1] if pk else None,
                "aoa": a.get("aoa"), "dpos": a.get("dpos"), "conc": conc.get(lemma), "syll": (c[0] if c else a.get("syll")),
                "stress": c[1] if c else None, "cefr": cefr.get(lemma), "work": work.get(lemma), "uk": uk.get(lemma),
                "special": special, "transparent": transparent(lemma, fz), "nsen": nsen}
        for pos, senses in sorted(d.items()):
            w = lemma_wikt(wk.get(lemma, []), pos)
            if base["syll"] is None and w["hy"]:
                base["syll"] = len(w["hy"])
            for i, s in enumerate(senses[:max(MAX_RANK, need.get((lemma, pos), 0))], start=1):
                syn = s.synset()
                g = syn.definition() or ""
                rows.append({"sid": f"en:{lemma}:{pos}:{i}", "lemma": lemma, "kind": "word", "pos": pos, "n": i,
                             "synset": syn.id, "lex": syn.lexfile(), "g": g[:160], "ex": bool(syn.examples()),
                             "nsen_pos": len(senses), "domain": bool(DOMAIN.search(g)), **base,
                             **{k: v for k, v in w.items() if k != "hy"}})
    # 3. phrases already written (OEWN has few idioms): one sense each, features from frequency and Wiktionary
    for e in entries:
        if e.get("kind") == "phrase":
            rows.append(entry_row(e, al.get(e["id"]) or f"en:{e['id']}:phrase:1", wk))
    body = "".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in rows).encode("utf-8")
    # written only when the content changed: the same content compresses to different bytes on another machine
    if not OUT.exists() or gzip.decompress(OUT.read_bytes()) != body:
        OUT.write_bytes(gzip.compress(body, mtime=0))
    n_words = len({r["lemma"] for r in rows if r["kind"] == "word"})
    print(f"senses: {len(rows)} ({n_words} lemmas); with prevalence {sum(1 for r in rows if r['pk'] is not None)}; "
          f"with AoA {sum(1 for r in rows if r['aoa'] is not None)}; safety-tagged lemmas "
          f"{len({r['lemma'] for r in rows if r['safe_tags']})}; obsolete senses {sum(1 for r in rows if r['obsolete'])}")

if __name__ == "__main__":
    main()
