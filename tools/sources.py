"""Open data sources for the WOTD word bank. Each is downloaded once into cache/ (git-ignored) and parsed here.

| Source | Gives | Licence |
| Open English WordNet 2024 (via the `wn` package) | general-vocabulary headwords, part of speech, short meaning | CC BY 4.0 |
| wordfreq (Robyn Speer; data frozen at 2021) | how common each word is (Zipf) | data CC BY-SA 4.0 |
| NAWL 1.2 and BSL 1.2 (Browne & Culligan) | academic and business words, flagged as work-relevant | CC BY-SA 4.0 |
| ipa-dict (open-dict-data) en_US / en_UK | reference pronunciations for checking | MIT |
| VarCon (Kevin Atkinson, SCOWL) | American <-> British spellings | permissive (see varcon README) |
| Wiktionary via kaikki.org (per word, at refill time) | IPA by accent, US/UK usage labels, senses | CC BY-SA 4.0 |
| CEFR-J Wordlist 1.5 (Tono Laboratory, TUFS), via Open Language Profiles | A1-B2 levels (tools/cefr.py only) | free, cite |
| Octanove Vocabulary Profile C1/C2 1.0, via Open Language Profiles | C1-C2 levels (tools/cefr.py only) | CC BY-SA 4.0 |
"""
import json, re, time, urllib.request, urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "cache"
URLS = {
    "ipa_us": "https://raw.githubusercontent.com/open-dict-data/ipa-dict/master/data/en_US.txt",
    "ipa_uk": "https://raw.githubusercontent.com/open-dict-data/ipa-dict/master/data/en_UK.txt",
    "varcon": "https://raw.githubusercontent.com/en-wl/wordlist/master/varcon/varcon.txt",
    "nawl": "https://www.newgeneralservicelist.com/s/NAWL_12_stats.csv",
    "bsl": "https://www.newgeneralservicelist.com/s/BSL_120_stats.csv",
    "cefrj": "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/cefrj-vocabulary-profile-1.5.csv",
    "octanove": "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/octanove-vocabulary-profile-c1c2-1.0.csv",
}

def fetch(name):
    """Download a source once; later calls read the cached copy."""
    CACHE.mkdir(exist_ok=True)
    path = CACHE / (name + Path(urllib.parse.urlparse(URLS[name]).path).suffix)
    if not path.exists():
        with urllib.request.urlopen(URLS[name], timeout=60) as r:
            path.write_bytes(r.read())
    return path

def ipa_dict(name):
    """word -> list of IPA strings (as given by ipa-dict; used for checking, not for display)."""
    out = {}
    for line in fetch(name).read_text(encoding="utf-8").splitlines():
        if "\t" not in line:
            continue
        w, ipas = line.split("\t", 1)
        out[w.lower()] = [x.strip().strip("/") for x in ipas.split(",")]
    return out

def work_lists():
    """word -> 'nawl' / 'bsl' for the academic and business lists."""
    out = {}
    for name in ("nawl", "bsl"):
        for i, line in enumerate(fetch(name).read_text(encoding="utf-8-sig").splitlines()):
            if i == 0 or not line.strip():
                continue
            w = line.split(",")[0].strip().lower()
            if re.fullmatch(r"[a-z]+", w):
                out.setdefault(w, name)
    return out

def us_to_uk(max_level=70):
    """American -> British spelling for common words (VarCon 'A' -> 'B'), e.g. analyze -> analyse, color -> colour."""
    out = {}
    level = 0
    for line in fetch("varcon").read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("#"):
            m = re.search(r"\(level (\d+)\)", line)
            level = int(m.group(1)) if m else 0
            continue
        if not line.strip() or level > max_level:
            continue
        line = line.split("|")[0]
        us = uk = None
        for part in line.split("/"):
            if ":" not in part:
                continue
            tags, word = part.split(":", 1)
            word, tags = word.strip(), tags.split()
            if "A" in tags and us is None:      # plain 'A' = the main American spelling (Av/AV are variants)
                us = word
            if "B" in tags and uk is None:      # plain 'B' = the main British (-ise) spelling
                uk = word
        if us and uk and us != uk and " " not in us and us.islower():
            out[us] = uk
    return out

# ---------- Wiktionary (kaikki.org), fetched per word and cached ----------
def wiktionary(term, pause=0.4):
    """All English entries for a word or phrase from kaikki.org (Wiktionary, machine-readable). Cached."""
    d = CACHE / "wiktionary"; d.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r"[^a-z0-9]+", "_", term.lower()).strip("_")
    path = d / f"{safe}.jsonl"
    if not path.exists():
        t = term.strip()
        a, ab = t[0].lower(), t[:2].lower() if len(t) > 1 else t[0].lower()
        url = "https://kaikki.org/dictionary/English/meaning/{}/{}/{}.jsonl".format(
            urllib.parse.quote(a), urllib.parse.quote(ab), urllib.parse.quote(t))
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                path.write_bytes(r.read())
        except Exception:
            path.write_text("")
        time.sleep(pause)
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            pass
    return out

US_TAGS = {"General-American", "US", "GA"}
UK_TAGS = {"Received-Pronunciation", "UK", "British", "RP"}

def grounding(term):
    """What Wiktionary says about a word: IPA by accent, US/UK usage labels, first senses (for the writer and checker)."""
    ipa_us, ipa_uk, labels, senses, pos = [], [], set(), [], []
    for e in wiktionary(term):
        pos.append(e.get("pos"))
        for s in e.get("sounds", []):
            ipa, tags = s.get("ipa"), set(s.get("tags", []))
            if not ipa:
                continue
            if tags & US_TAGS and ipa not in ipa_us:
                ipa_us.append(ipa)
            if tags & UK_TAGS and ipa not in ipa_uk:
                ipa_uk.append(ipa)
            if not tags and ipa not in ipa_us:      # untagged = same in both
                ipa_us.append(ipa); ipa_uk.append(ipa)
        for i, s in enumerate(e.get("senses", [])):
            tags = s.get("tags", []) or []
            regional = [t for t in tags if t in REGION_TAGS]
            if i < 4:
                labels.update(t for t in tags if t in STYLE_TAGS)
            g = (s.get("glosses") or [""])[0]
            if g and (len(senses) < 6 or regional) and len(senses) < 12:
                senses.append({"pos": e.get("pos"), "gloss": g[:200], "tags": tags, "topics": s.get("topics", []) or []})
    regions = sorted({t for s in senses for t in s["tags"] if t in REGION_TAGS})
    return {"term": term, "found": bool(pos), "pos": sorted(set(p for p in pos if p)), "ipa_us": ipa_us[:3], "ipa_uk": ipa_uk[:3],
            "labels": sorted(labels), "regions": regions, "senses": senses}

REGION_TAGS = {"US", "British", "UK", "Canada", "Australia", "Ireland", "Scotland", "India", "New-Zealand"}
STYLE_TAGS = {"chiefly", "dated", "archaic", "obsolete", "formal", "informal", "slang", "rare", "idiomatic", "colloquial", "literary", "derogatory", "offensive", "vulgar"}
