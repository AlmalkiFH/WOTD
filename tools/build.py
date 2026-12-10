#!/usr/bin/env python3
"""Build words.json from data/entries.json.

- Checks every entry has the fields the app needs, ids are unique, and spelling stays American.
- Adds each single word's Zipf frequency (wordfreq), shown in the app as "about N uses per million words".
- Writes words.json: {"start": first day (Riyadh date), "tz", "count", "entries": [...]} in day order.

Usage:  pip install wordfreq  &&  python3 tools/build.py
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
START = "2026-12-10"          # day 1; the app and the alert service both count days from here in Riyadh time
REQUIRED = ["id", "term", "kind", "pos", "ipa", "register", "meaning", "pairs", "write", "speak", "confuse", "today"]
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

def main():
    entries = json.loads((ROOT / "data/entries.json").read_text(encoding="utf-8"))
    try:
        from wordfreq import zipf_frequency
    except ImportError:
        zipf_frequency = None
        print("note: wordfreq not installed; frequencies left as they are", file=sys.stderr)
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
        if zipf_frequency and "British" not in text:
            for m in CANDIDATE.finditer(text):
                us = american(m.group(0))
                if us and zipf_frequency(us, "en") > zipf_frequency(m.group(0), "en"):
                    problems.append(f"#{i} {e['id']}: British spelling? '{m.group(0)}' (American: {us})")
        if zipf_frequency and e.get("kind") == "word":
            e["zipf"] = round(zipf_frequency(e["term"], "en"), 2)
    if problems:
        print("\n".join(problems)); sys.exit(1)
    out = {"start": START, "tz": "Asia/Riyadh", "count": len(entries), "entries": entries}
    (ROOT / "words.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    words = sum(e["kind"] == "word" for e in entries)
    print(f"words.json: {len(entries)} entries ({words} words, {len(entries) - words} phrases), day 1 = {START}")

if __name__ == "__main__":
    main()
