#!/usr/bin/env python3
"""Build words.json, entries/ and calibration.json from data/.

- words.json is a small index the phone loads whole (to pick words and list them): id, term, kind, part of speech,
  frequency/band or level, region, meaning, British term/meaning if different, and a short hash of the full entry.
  Each full entry (examples, notes, IPA, ...) is in entries/<id>.json, fetched only when a phone shows that word,
  so the app stays small however long the list grows (about 0.2 KB per word in the index).
  The hash changes when the entry's text does, and phones then fetch it again. Difficulty and worthiness are only in the
  index: they move a little whenever words are added, and must not make phones drop their offline copies.

- Checks every entry has the fields the app needs, ids are unique, and spelling stays American.
- Adds each single word's word-family frequency ("fz", Zipf scale) and band (1 = most common .. 7 = rarest).
  The app picks daily words by band; see tools/freq.py for how frequency is counted.
- Gives each entry its sense ID ("sid", data/aliases.json; tools/migrate_ids.py), difficulty "b" on the level scale
  and Everyday worthiness "W" (tools/score.py), and runs the offline content checks (tools/check_content.py).
- Builds the level-test bank: every headword with its frequency and band (and the daily entry it matches, if any),
  plus the made-up words. Checks each band has enough words for an adaptive 20-card run.

Usage:  pip install wordfreq wn numpy  &&  python3 tools/build.py
"""
import hashlib, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from freq import family_zipf, band  # noqa: E402
from region import uk_version, american_left, to_uk, similarity  # noqa: E402
from wordfreq import zipf_frequency  # noqa: E402

START = "2026-12-10"          # day 1 (Riyadh date); used before the level test is taken, and for alert day numbers
REQUIRED = ["id", "term", "kind", "pos", "ipa", "ipa_uk", "register", "meaning", "pairs", "write", "speak", "confuse", "today",
            "etymology", "hook", "related", "respell"]          # the last four: entry schema v2 (docs/WRITER.md)
MIN_PER_BAND = {-2: 10, -1: 10, 0: 10, 1: 10, 2: 10, 3: 10, 4: 10, 5: 10, 6: 10, 7: 6}
TEST_LO = -2                       # the level test's easiest band (A1-A2 words)
INDEX_FIELDS = ["id", "sid", "term", "kind", "pos", "fz", "band", "level", "b", "W", "region", "meaning"]

# A word spelled the British way (-ise, -yse, -our, -re) is flagged when its American spelling is the more common one.
CANDIDATE = re.compile(r"\b\w+(?:is(?:e|es|ed|ing|ation|ations)|ys(?:e|es|ed|ing)|our(?:s|ed|ing|able)?|tre|tres)\b", re.I)

def american(word):
    w = word.lower()
    for a, b in (("isation", "ization"), ("ise", "ize"), ("ised", "ized"), ("ises", "izes"), ("ising", "izing"),
                 ("yse", "yze"), ("ysed", "yzed"), ("yses", "yzes"), ("ysing", "yzing"),
                 ("our", "or"), ("ours", "ors"), ("oured", "ored"), ("ouring", "oring"), ("ourable", "orable"), ("tre", "ter"), ("tres", "ters")):
        if w.endswith(a):
            return w[: -len(a)] + b
    return None

def entries_problems(entries):
    ids, problems = set(), []
    for i, e in enumerate(entries, 1):
        for k in REQUIRED:
            if not e.get(k) and not (k == "respell" and e.get("kind") == "phrase"):
                problems.append(f"#{i} {e.get('id')}: missing {k}")
        if e.get("id") in ids:
            problems.append(f"#{i}: duplicate id {e['id']}")
        ids.add(e.get("id"))
        if e.get("register") not in ("formal", "neutral", "casual"):
            problems.append(f"#{i} {e['id']}: register must be formal, neutral or casual")
        if e.get("kind") not in ("word", "phrase"):
            problems.append(f"#{i} {e['id']}: kind must be word or phrase")
        if not isinstance(e.get("confuse"), dict) or not e["confuse"].get("with") or not e["confuse"].get("note"):
            problems.append(f"#{i} {e['id']}: confuse needs with + note")
        if e.get("region", "both") not in ("both", "us", "uk"):
            problems.append(f"#{i} {e['id']}: region must be both, us or uk")
        if e.get("level") is not None and not (1 <= e["level"] <= 7):
            problems.append(f"#{i} {e['id']}: level must be 1-7")
        if e.get("kind") == "phrase" and e.get("level") is None:
            problems.append(f"#{i} {e['id']}: phrases need a level (1-7)")
        text = " ".join([e.get("meaning", ""), e.get("write", ""), e.get("speak", ""), e.get("today", ""),
                         (e.get("confuse") or {}).get("note", "")])
        if e.get("id"):
            from check_content import check
            problems += [f"#{i} {e['id']}: {x}" for x in check(e, online=False) if not x.startswith("missing ")]
        if "British" not in text:
            for m in CANDIDATE.finditer(text):
                us = american(m.group(0))
                if us and zipf_frequency(us, "en") > zipf_frequency(m.group(0), "en"):
                    problems.append(f"#{i} {e['id']}: British spelling? '{m.group(0)}' (American: {us})")
    return problems

def ipa_warnings(entries):
    """Compare each IPA with Wiktionary's (when it is in the local cache); print the ones that look different."""
    sys.path.insert(0, str(ROOT / "tools"))
    cache = ROOT / "cache/wiktionary"
    if not cache.exists():
        return []
    from sources import grounding
    out = []
    for e in entries:
        if e["kind"] != "word":
            continue
        safe = re.sub(r"[^a-z0-9]+", "_", e["term"].lower()).strip("_")
        if not (cache / f"{safe}.jsonl").exists():
            continue
        g = grounding(e["term"])
        for mine, refs, label in ((e["ipa"], g["ipa_us"], "US"), (e["ipa_uk"], g["ipa_uk"], "UK")):
            if refs and max(similarity(mine, r) for r in refs) < 0.75:
                out.append(f"  {e['id']}: {label} {mine} vs Wiktionary {refs[:2]}")
    return out

def main():
    entries = json.loads((ROOT / "data/entries.json").read_text(encoding="utf-8"))
    problems = entries_problems(entries)
    for e in entries:
        e.pop("zipf", None)
        if e["kind"] == "word" and e.get("level") is None:
            e["fz"] = family_zipf(e.get("freq_forms") or e["term"])
            e["band"] = band(e["fz"])
        elif e.get("level") is not None:
            e["band"] = e["level"]
        e.pop("freq_forms", None)
        e.setdefault("region", "both")
        # British version: spelling swaps plus hand-written overrides; the app shows these when set to British English
        uk = uk_version(e)
        for f in ("term", "meaning", "write", "speak", "today", "say_note"):
            if f in uk and "American" not in uk[f]:
                left = american_left(uk[f])
                if left:
                    problems.append(f"{e['id']}: British {f} still has American spelling {left}")
        e.pop("uk", None)
        if uk:
            e["uk"] = uk
        e.pop("ipa_uk", None)

    cal = json.loads((ROOT / "data/calibration.json").read_text(encoding="utf-8"))
    pool = {e["term"].lower(): e for e in entries if e["kind"] == "word"}
    bank, seen = [], set()
    for w in cal["words"]:
        if w in seen:
            problems.append(f"calibration: duplicate {w}")
        seen.add(w)
        if w in pool:                      # same frequency and band as the daily entry
            item = {"w": w, "fz": pool[w]["fz"], "band": band(pool[w]["fz"], TEST_LO), "id": pool[w]["id"]}
        else:
            fz = family_zipf(w)
            item = {"w": w, "fz": fz, "band": band(fz, TEST_LO)}
        if to_uk(w) != w:
            item["uk"] = to_uk(w)
        bank.append(item)
    counts = {b: sum(1 for x in bank if x["band"] == b) for b in range(TEST_LO, 8)}
    for b, need in MIN_PER_BAND.items():
        if counts[b] < need:
            problems.append(f"calibration: band {b} has {counts[b]} words, needs {need}")
    for f in cal["fakes"]:
        if zipf_frequency(f, "en") > 0:
            problems.append(f"calibration: fake word '{f}' is a real word")
    if len(cal["fakes"]) < 6:
        problems.append("calibration: needs at least 6 fake words")

    if problems:
        print("\n".join(problems)); sys.exit(1)
    # sense IDs (new entries get one; existing ones never change), then difficulty b and Everyday worthiness W
    from migrate_ids import aliases
    sids = aliases()
    slug_of = {}
    for slug, sid in sids.items():
        if sid in slug_of:
            problems.append(f"{slug}: has the same sense ID as {slug_of[sid]} ({sid}): the same meaning is in the list twice, or one ID is wrong")
        slug_of[sid] = slug
    from score import score_all, write_summary
    recs, summary = score_all()
    write_summary(summary)
    for e in entries:
        e["sid"] = sids[e["id"]]
        r = recs.get(e["sid"], {})
        if "b" in r:
            e["b"] = r["b"]
        w = (r.get("tracks") or {}).get("everyday", {}).get("W")
        if w is not None:
            e["W"] = w
        if r.get("S") == 0:
            problems.append(f"{e['id']}: fails the safety gate ({', '.join(r.get('safe_tags') or ['blocklist'])})")
    if problems:
        print("\n".join(problems)); sys.exit(1)
    warn = ipa_warnings(json.loads((ROOT / "data/entries.json").read_text(encoding="utf-8")))
    if warn:
        print("IPA differs from Wiktionary (check these):\n" + "\n".join(warn))
    cefr = json.loads((ROOT / "data/cefr.json").read_text(encoding="utf-8"))   # made by tools/cefr.py
    scale = {"levels": [{k: lv[k] for k in ("name", "desc", "median", "theta")} for lv in cefr["levels"]],
             "native": {"theta": cefr["native"]["theta"]}}
    # one file per full entry; the index carries what lists and picks need, plus a hash so a changed entry is refetched
    edir = ROOT / "entries"
    edir.mkdir(exist_ok=True)
    index, keep = [], set()
    for e in entries:
        body = json.dumps({k: v for k, v in e.items() if k not in ("b", "W")}, ensure_ascii=False, separators=(",", ":"))
        f = edir / f"{e['id']}.json"
        if not f.exists() or f.read_text(encoding="utf-8") != body:
            f.write_text(body, encoding="utf-8")
        keep.add(f.name)
        item = {k: e[k] for k in INDEX_FIELDS if e.get(k) is not None}
        uk = {k: e["uk"][k] for k in ("term", "meaning") if k in e.get("uk", {})}
        if uk:
            item["uk"] = uk
        item["h"] = hashlib.sha1(body.encode("utf-8")).hexdigest()[:8]
        index.append(item)
    for f in edir.glob("*.json"):
        if f.name not in keep:
            f.unlink()                     # an entry taken out of the list
    out = {"start": START, "tz": "Asia/Riyadh", "count": len(entries), "scale": scale, "entries": index}
    (ROOT / "words.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (ROOT / "calibration.json").write_text(json.dumps({"version": 1, "bank": bank, "fakes": cal["fakes"]},
                                                     ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    words = [e for e in entries if e["kind"] == "word"]
    per = {b: sum(1 for e in words if e["band"] == b) for b in range(1, 8)}
    reg = {r: sum(1 for e in entries if e["region"] == r) for r in ("both", "us", "uk")}
    size = (ROOT / "words.json").stat().st_size
    print(f"words.json: {len(entries)} entries ({len(words)} words, {len(entries) - len(words)} phrases), {size // 1024} KB index "
          f"+ entries/; words per band {per}; region {reg}")
    print(f"calibration.json: {len(bank)} headwords, per band {counts}; {len(cal['fakes'])} made-up words")

if __name__ == "__main__":
    main()
