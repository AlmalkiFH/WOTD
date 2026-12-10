"""American and British English: spelling conversion and pronunciation checks.

Entries are written in American English. The British version of each text field is made here by swapping
spellings with VarCon's American -> British list (data/us_uk.json, built by tools/build_bank.py), plus any
hand-written overrides in the entry's "uk" object (for real differences in meaning or usage, not just spelling).
"""
import json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# spellings that depend on meaning, so they are never swapped automatically
AMBIGUOUS = {
    "check", "checks", "checked", "checking", "program", "programs", "programmed", "programming", "tire", "tires", "tired",
    "tiring", "curb", "curbs", "curbed", "draft", "drafts", "drafted", "drafting", "story", "stories", "meter", "meters",
    "practice", "practices", "license", "licenses", "licensed", "licensing", "disk", "disks", "analog", "inquiry",
    "inquiries", "ax", "axes", "jail", "jails", "pajamas", "mold", "molds", "molded", "molding", "plow", "plows", "aging",
    # style, not spelling: British English uses both forms
    "among", "amid", "while", "learned", "spelled", "burned", "dreamed", "leaned", "leaped", "smelled", "spilled", "spoiled",
}
EXTRA = {"preempt": "pre-empt", "preempts": "pre-empts", "preempted": "pre-empted", "preempting": "pre-empting",
         "preemptive": "pre-emptive", "preemptively": "pre-emptively"}

_map = None
def us_uk():
    global _map
    if _map is None:
        path = ROOT / "data/us_uk.json"
        m = json.loads(path.read_text()) if path.exists() else {}
        _map = {k: v for k, v in m.items() if k not in AMBIGUOUS}
        _map.update(EXTRA)
    return _map

WORD = re.compile(r"[A-Za-z]+(?:-[A-Za-z]+)*")

def to_uk(text):
    """Swap American spellings for British ones in a piece of text, keeping capitals."""
    m = us_uk()
    def sub(mt):
        w = mt.group(0)
        lo = w.lower()
        if lo not in m:
            return w
        uk = m[lo]
        if w.isupper():
            return uk.upper()
        if w[0].isupper():
            return uk[0].upper() + uk[1:]
        return uk
    return WORD.sub(sub, text)

def american_left(text):
    """American spellings still present in a British text (for the build's check)."""
    m = us_uk()
    return sorted({w for w in WORD.findall(text) if w.lower() in m})

TEXT_FIELDS = ("term", "meaning", "write", "speak", "today", "say_note")

def uk_version(e):
    """The fields of an entry that differ in British English (spelling swaps + hand-written overrides)."""
    over = e.get("uk", {})
    out = {}
    for f in TEXT_FIELDS:
        if f in over:
            v = over[f]
        elif e.get(f):
            v = to_uk(e[f])
        else:
            continue
        if v != e.get(f):
            out[f] = v
    pairs = over.get("pairs") or [to_uk(p) for p in e.get("pairs", [])]
    if pairs != e.get("pairs"):
        out["pairs"] = pairs
    conf = over.get("confuse") or {"with": to_uk(e["confuse"]["with"]), "note": to_uk(e["confuse"]["note"])}
    if conf != e.get("confuse"):
        out["confuse"] = conf
    if e.get("ipa_uk") and e["ipa_uk"] != e.get("ipa"):
        out["ipa"] = e["ipa_uk"]
    return out

# ---------- pronunciation check ----------
_SUBS = [("d͡ʒ", "dʒ"), ("t͡ʃ", "tʃ"), ("ɹ", "r"), ("ɫ", "l"), ("ɚ", "ər"), ("ɝ", "ɜr"), ("ɐ", "ə"), ("ɜː", "ɜ"),
         ("ɑː", "ɑ"), ("ɔː", "ɔ"), ("iː", "i"), ("uː", "u"), ("e", "ɛ"), ("ɪə", "ɪə"), ("l̩", "əl"), ("n̩", "ən"), ("m̩", "əm")]
def skeleton(ipa):
    s = ipa.strip("/[] ")
    for a, b in _SUBS:
        s = s.replace(a, b)
    s = re.sub(r"[ˈˌ.ːˑ()\-‿ ]|\.\.\.", "", s)
    s = s.replace("ɾ", "t").replace("ʔ", "t")
    return s

def similarity(a, b):
    from difflib import SequenceMatcher
    return SequenceMatcher(None, skeleton(a), skeleton(b)).ratio()
