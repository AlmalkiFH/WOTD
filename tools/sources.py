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
| Word prevalence (Brysbaert, Mandera, McCormick & Keuleers 2019) | share of people who know each of 61,858 words | research data, cite |
| Age of acquisition (Kuperman, Stadthagen-Gonzalez & Brysbaert 2012), Brysbaert's 2023 OSF file | AoA, syllables | research data, cite |
| Concreteness (Brysbaert, Warriner & Kuperman 2014) | 1 abstract .. 5 concrete | research data, cite |
| CMU Pronouncing Dictionary | US syllables and stress | BSD-style |
| Wiktionary English extract (kaikki.org, wiktextract) | every sense's tags, etymology, IPA, hyphenation | CC BY-SA 4.0 |
| List of Dirty, Naughty, Obscene and Otherwise Bad Words (LDNOOBW) | blocklist seed for the safety gate | CC BY 4.0 |

Licences, citations and versions for the attribution page are in data/sources.json (the manifest).
"""
import gzip, json, re, sys, time, urllib.error, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "cache"
# file names for downloads whose URL has no useful extension
NAMES = {"aoa": "aoa.xlsx", "prevalence": "prevalence.csv", "kaikki": "kaikki-en.jsonl", "ldnoobw": "ldnoobw.txt"}
URLS = {
    "prevalence": "https://raw.githubusercontent.com/skedwards88/word_lists/main/raw/brysbaert.txt",
    "aoa": "https://osf.io/download/6kauf/",
    "concreteness": "https://raw.githubusercontent.com/ArtsEngine/concreteness/master/Concreteness_ratings_Brysbaert_et_al_BRM.txt",
    "cmudict": "https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict",
    "kaikki": "https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl",
    "ldnoobw": "https://raw.githubusercontent.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words/master/en",
    "ipa_us": "https://raw.githubusercontent.com/open-dict-data/ipa-dict/master/data/en_US.txt",
    "ipa_uk": "https://raw.githubusercontent.com/open-dict-data/ipa-dict/master/data/en_UK.txt",
    "varcon": "https://raw.githubusercontent.com/en-wl/wordlist/master/varcon/varcon.txt",
    "nawl": "https://www.newgeneralservicelist.com/s/NAWL_12_stats.csv",
    "bsl": "https://www.newgeneralservicelist.com/s/BSL_120_stats.csv",
    "cefrj": "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/cefrj-vocabulary-profile-1.5.csv",
    "octanove": "https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/octanove-vocabulary-profile-c1c2-1.0.csv",
}

def fetch(name):
    """Download a source once; later calls read the cached copy. Large files stream to disk."""
    CACHE.mkdir(exist_ok=True)
    path = CACHE / NAMES.get(name, name + Path(urllib.parse.urlparse(URLS[name]).path).suffix)
    if not path.exists():
        tmp = path.with_suffix(path.suffix + ".part")
        with urllib.request.urlopen(URLS[name], timeout=120) as r, open(tmp, "wb") as f:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
        tmp.rename(path)
    return path

# ---------- psycholinguistic norms (lemma level) ----------
def prevalence():
    """word -> (Pknown, prevalence z). The mirror has no header: Word, Pknown, Nobs, Prevalence, FreqZipfUS."""
    out = {}
    for line in fetch("prevalence").read_text(encoding="utf-8").splitlines():
        p = line.strip().split(",")
        if len(p) >= 4:
            try:
                out[p[0].strip().lower()] = (float(p[1]), float(p[3]))
            except ValueError:
                pass
    return out

def aoa():
    """word -> {'aoa': years, 'syll': syllables, 'dpos': most frequent part of speech in SUBTLEX-US} (None if
    unknown). Kuperman AoA, from Brysbaert's 2023 file."""
    import pandas as pd
    df = pd.read_excel(fetch("aoa"), sheet_name=0)
    out = {}
    pos = {"Noun": "n", "Verb": "v", "Adjective": "adj", "Adverb": "adv"}
    for w, a, al, s, d in zip(df["Word"], df["AoA_Kup"], df["AoA_Kup_lem"], df["Nsyll"], df["Dom_PoS_SUBTLEX"]):
        if not isinstance(w, str):
            continue
        a = a if a == a else al                       # word rating, else the lemma's
        out[w.strip().lower()] = {"aoa": round(float(a), 2) if a == a else None,
                                  "syll": int(s) if s == s else None, "dpos": pos.get(d)}
    return out

def concreteness():
    """word -> mean concreteness 1 (abstract) .. 5 (concrete), single words only."""
    out = {}
    for i, line in enumerate(fetch("concreteness").read_text(encoding="utf-8").splitlines()):
        p = line.split("\t")
        if i == 0 or len(p) < 3 or p[1] != "0":
            continue
        try:
            out[p[0].strip().lower()] = float(p[2])
        except ValueError:
            pass
    return out

def cmu():
    """word -> (syllables, stress pattern) from the first CMU pronunciation."""
    out = {}
    for line in fetch("cmudict").read_text(encoding="utf-8", errors="replace").splitlines():
        p = line.split("#")[0].split()
        if not p or "(" in p[0]:
            continue
        stress = "".join(ch for ph in p[1:] for ch in ph if ch.isdigit())
        out.setdefault(p[0].lower(), (len(stress), stress))
    return out

def blocklist():
    """Words that may never be a daily word: the LDNOOBW list (single words) plus data/blocklist.txt."""
    out = {l.strip().lower() for l in fetch("ldnoobw").read_text(encoding="utf-8").splitlines() if l.strip() and " " not in l.strip()}
    p = ROOT / "data" / "blocklist.txt"
    if p.exists():
        out |= {l.split("#")[0].strip().lower() for l in p.read_text(encoding="utf-8").splitlines() if l.split("#")[0].strip()}
    return out

# ---------- Wiktionary, whole English extract, reduced to the facts the scorer needs ----------
WIKT = ROOT / "cache" / "wikt_facts.jsonl.gz"
SAFETY_TAGS = {"vulgar", "offensive", "derogatory", "ethnic", "slur"}          # the design's hard gate
REGISTER_TAGS = {"archaic", "obsolete", "dated", "rare", "literary", "formal", "informal", "colloquial", "slang",
                 "poetic", "humorous", "euphemistic", "jargon", "nonstandard", "dialectal", "historical"}
ROOT_TEMPLATES = {"affix", "af", "prefix", "pre", "suffix", "suf", "compound", "com", "confix", "con", "root"}
EARLIER = {"inh", "inherited", "der", "derived", "bor", "borrowed", "lbor", "learned borrowing", "slbor", "calque", "cal",
           "inh+", "der+", "bor+", "lbor+"}

def wikt_extract(lemmas=None):
    """Stream the full kaikki.org English file once and keep, per lemma and part of speech: every sense's tags and
    topics, the etymology (text, root/affix parts, source languages), US/UK IPA and hyphenation. Written to
    cache/wikt_facts.jsonl.gz (about 1% of the 3.4 GB download). `lemmas`: only keep these (lowercase)."""
    if WIKT.exists():
        return WIKT
    src = fetch("kaikki")
    tmp = WIKT.with_suffix(".part")
    with open(src, encoding="utf-8") as f, gzip.open(tmp, "wt", encoding="utf-8") as out:
        for line in f:
            try:
                e = json.loads(line)
            except ValueError:
                continue
            w = (e.get("word") or "").strip()
            if not w or e.get("lang_code") != "en" or (lemmas is not None and w.lower() not in lemmas):
                continue
            senses = []
            for s in e.get("senses", []) or []:
                if "form-of" in (s.get("tags") or []) or s.get("form_of") or s.get("alt_of"):
                    continue
                senses.append({"t": sorted(set(s.get("tags") or [])), "c": sorted(set(s.get("topics") or []) | set(s.get("raw_tags") or [])),
                               "g": ((s.get("glosses") or [""])[0])[:160]})
            if not senses:
                continue
            roots, etyma, pie = [], [], []
            for t in e.get("etymology_templates") or []:
                name, args = t.get("name"), t.get("args") or {}
                if name == "root":
                    pie += [v for k, v in sorted(args.items()) if k.isdigit() and int(k) >= 3 and v]
                elif name in ROOT_TEMPLATES:
                    roots += [v for k, v in sorted(args.items()) if k.isdigit() and k != "1" and v]
                elif name in EARLIER and args.get("2"):
                    etyma.append([args["2"], args.get("3") or ""])
            ipa_us, ipa_uk = [], []
            for s in e.get("sounds") or []:
                ipa, tags = s.get("ipa"), set(s.get("tags") or [])
                if not ipa:
                    continue
                if tags & US_TAGS or not tags:
                    ipa_us.append(ipa)
                if tags & UK_TAGS or not tags:
                    ipa_uk.append(ipa)
            hy = [h.get("parts") for h in (e.get("hyphenations") or []) if isinstance(h, dict) and h.get("parts")]
            if not hy and e.get("hyphenation"):
                hy = [e["hyphenation"][0].split("-") if isinstance(e["hyphenation"][0], str) else e["hyphenation"][0]]
            out.write(json.dumps({"w": w, "pos": e.get("pos"), "senses": senses,
                                  "ety": (e.get("etymology_text") or "")[:400], "roots": roots[:6],
                                  "etyma": etyma[:6], "pie": pie[:3],
                                  "us": ipa_us[:2], "uk": ipa_uk[:2], "hy": hy[0] if hy else None},
                                 ensure_ascii=False) + "\n")
    tmp.rename(WIKT)
    return WIKT

def wikt_facts():
    """lemma (lowercase) -> list of the per-POS records written by wikt_extract()."""
    out = {}
    with gzip.open(wikt_extract(), "rt", encoding="utf-8") as f:
        for line in f:
            r = json.loads(line)
            out.setdefault(r["w"].lower(), []).append(r)
    return out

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
        for wait in (0, 2, 6):                             # a dropped connection must not pass for "not in Wiktionary"
            time.sleep(wait)
            try:
                with urllib.request.urlopen(url, timeout=30) as r:
                    path.write_bytes(r.read())
                break
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    path.write_text("")                     # no such entry: remembered
                    break
            except Exception:
                pass
        time.sleep(pause)
        if not path.exists():
            print(f"(Wiktionary could not be read for '{term}')", file=sys.stderr)
            return []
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
