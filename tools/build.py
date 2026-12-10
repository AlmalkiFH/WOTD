#!/usr/bin/env python3
"""Build words.json and calibration.json from data/.

- Checks every entry has the fields the app needs, ids are unique, and spelling stays American.
- Adds each single word's word-family frequency ("fz", Zipf scale) and band (1 = most common .. 7 = rarest).
  The app picks daily words by band; see tools/freq.py for how frequency is counted.
- Builds the level-test bank: every headword with its frequency and band (and the daily entry it matches, if any),
  plus the made-up words. Checks each band has enough words for an adaptive 20-card run.

Usage:  pip install wordfreq  &&  python3 tools/build.py
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from freq import family_zipf, band  # noqa: E402
from wordfreq import zipf_frequency  # noqa: E402

START = "2026-12-10"          # day 1 (Riyadh date); used before the level test is taken, and for alert day numbers
REQUIRED = ["id", "term", "kind", "pos", "ipa", "register", "meaning", "pairs", "write", "speak", "confuse", "today"]
MIN_PER_BAND = {1: 6, 2: 10, 3: 10, 4: 10, 5: 10, 6: 10, 7: 6}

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
            if not e.get(k):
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
        text = " ".join([e.get("meaning", ""), e.get("write", ""), e.get("speak", ""), e.get("today", ""),
                         (e.get("confuse") or {}).get("note", "")])
        if "British" not in text:
            for m in CANDIDATE.finditer(text):
                us = american(m.group(0))
                if us and zipf_frequency(us, "en") > zipf_frequency(m.group(0), "en"):
                    problems.append(f"#{i} {e['id']}: British spelling? '{m.group(0)}' (American: {us})")
    return problems

def main():
    entries = json.loads((ROOT / "data/entries.json").read_text(encoding="utf-8"))
    problems = entries_problems(entries)
    for e in entries:
        e.pop("zipf", None)
        if e["kind"] == "word":
            e["fz"] = family_zipf(e.get("freq_forms") or e["term"])
            e["band"] = band(e["fz"])

    cal = json.loads((ROOT / "data/calibration.json").read_text(encoding="utf-8"))
    pool = {e["term"].lower(): e for e in entries if e["kind"] == "word"}
    bank, seen = [], set()
    for w in cal["words"]:
        if w in seen:
            problems.append(f"calibration: duplicate {w}")
        seen.add(w)
        if w in pool:                      # same frequency and band as the daily entry
            item = {"w": w, "fz": pool[w]["fz"], "band": pool[w]["band"], "id": pool[w]["id"]}
        else:
            fz = family_zipf(w)
            item = {"w": w, "fz": fz, "band": band(fz)}
        bank.append(item)
    counts = {b: sum(1 for x in bank if x["band"] == b) for b in range(1, 8)}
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
    out = {"start": START, "tz": "Asia/Riyadh", "count": len(entries), "entries": entries}
    (ROOT / "words.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (ROOT / "calibration.json").write_text(json.dumps({"version": 1, "bank": bank, "fakes": cal["fakes"]},
                                                     ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    words = [e for e in entries if e["kind"] == "word"]
    per = {b: sum(1 for e in words if e["band"] == b) for b in range(1, 8)}
    print(f"words.json: {len(entries)} entries ({len(words)} words, {len(entries) - len(words)} phrases); words per band {per}")
    print(f"calibration.json: {len(bank)} headwords, per band {counts}; {len(cal['fakes'])} made-up words")

if __name__ == "__main__":
    main()
