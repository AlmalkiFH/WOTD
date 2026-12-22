#!/usr/bin/env python3
"""Score every sense for each track: safety S, utility U, delight D, teachability T, currency F, worthiness W.

    W = S * (wU*U + wD*D + wT*T + wF*F)        weights per track in data/tracks.json

S (0 or 1) is a hard gate: 0 if ANY Wiktionary sense of the lemma, in any part of speech, is tagged vulgar,
offensive, derogatory, ethnic or slur, or the lemma is on the blocklist (LDNOOBW + data/blocklist.txt). Readers look
words up and see every meaning, so one bad sense rules out the spelling.
Sensitive topics (data/sensitive.txt: death, violence, illness, religion, politics, body, identity, substances) are
not banned: they are flagged `sens` and the review agent must clear them before a word can be a global word.

Subscores (raw, then rank-normalised to 0..1 inside each track's eligible pool so weights mean the same everywhere):
  U  Gaussian on Zipf around the track's centre (Everyday 3.5, Rare 1.9, width 0.6), times a spread proxy
     (general-meaning word class, academic/business list, CEFR list) standing in for genre dispersion
  D  etymology length, number of source etyma (a story with steps), eponym, pleasant length (2-4 syllables)
  T  share of the word's meanings this sense is likely to carry (1/n weights), an example exists, parsed roots
  F  1 minus register penalties: archaic 0.5, dated 0.3, obsolete -> not eligible
Not eligible for any track: specialist-only vocabulary, subject-labelled meanings, see-through forms of commoner
words, obsolete senses, S = 0. Written entries (data/aliases.json) are always scored and marked `ok` (approved).

score_all() returns the records and writes nothing; it takes a few seconds, so whoever needs scores (tools/build.py,
tools/refill.py) works them out afresh. The records themselves are not kept in git.
Run:  python3 tools/score.py       writes data/scores.jsonl.gz (git-ignored, one line per scored sense, to look through)
                                    and data/scores_summary.json (pool sizes per track)
"""
import gzip, json, math, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from sources import blocklist                    # noqa: E402
from difficulty import compute as difficulty, load_rows   # noqa: E402

PENALTY = {"archaic": 0.5, "dated": 0.3, "obsolete": 1.0, "nonstandard": 0.4, "dialectal": 0.3}

def sensitive_rules():
    rules = []
    for line in (ROOT / "data/sensitive.txt").read_text(encoding="utf-8").splitlines():
        line = line.split("#")[0].strip()
        if ":" not in line:
            continue
        topic, pats = line.split(":", 1)
        words, lex = set(), set()
        for p in pats.split(","):
            p = p.strip().lower()
            if p.startswith("lex:"):
                lex.add(p[4:])
            elif p:
                words.add(p)
        rules.append((topic.strip(), words, lex))
    return rules

def sensitive(r, rules):
    toks = set(re.findall(r"[a-z]+", (r.get("g") or "").lower())) | {t.lower() for t in r.get("topics") or []}
    if r["pos"] == "n":
        toks.add(r["lemma"])                     # "funeral" the noun, not "grave" the adjective
    return sorted({t for t, words, lex in rules if toks & words or r.get("lex") in lex})

def gauss(x, c, w):
    return math.exp(-0.5 * ((x - c) / w) ** 2)

GENERAL_LEX = {"noun.cognition", "noun.communication", "noun.act", "noun.attribute", "noun.state", "noun.feeling",
               "noun.event", "noun.motive", "noun.relation", "noun.process", "verb.cognition", "verb.communication",
               "verb.social", "verb.change", "verb.competition", "verb.emotion", "verb.possession", "verb.creation",
               "verb.perception", "verb.stative", "adj.all", "adv.all", "phrase"}

def spread(r):
    """Stand-in for the design's genre dispersion (seen in news, books and speech), which wordfreq doesn't expose:
    general-meaning word classes, academic/business word lists and the CEFR teaching lists all mark words people
    meet across many kinds of text rather than in one field."""
    return (0.4 * (r.get("lex") in GENERAL_LEX) + 0.3 * bool(r.get("work")) + 0.3 * bool(r.get("cefr")))

def raw_scores(r, track):
    U = gauss(r["fz"], track["u_center"], track["u_width"]) * (0.5 + 0.5 * spread(r))
    syll = r.get("syll") or 0
    sound = 1.0 if 2 <= syll <= 4 else 0.5 if syll else 0.6
    D = (0.45 * min(1.0, math.log1p(r.get("ety") or 0) / math.log1p(400))
         + 0.25 * min(1.0, len(r.get("etyma") or []) / 3) + 0.10 * (1.0 if r.get("eponym") else 0.0) + 0.20 * sound)
    n, m = r["n"], max(1, r.get("nsen_pos") or 1)
    harmonic = sum(1 / k for k in range(1, m + 1))
    share = (1 / n) / harmonic
    T = 0.55 * share + 0.20 * (1.0 if r.get("ex") else 0.0) + 0.25 * (1.0 if r.get("roots") else 0.0)
    F = max(0.0, 1.0 - max([PENALTY.get(t, 0.0) for t in r.get("reg") or []] + [0.0]))
    return {"U": U, "D": D, "T": T, "F": F}

def in_track(r, t, b):
    if t.get("b_min") is not None and b < t["b_min"]:
        return False
    lo, hi = t["fz"]
    if not (lo <= r["fz"] <= hi) or r["pos"] not in t["pos"] or r["n"] > t["max_sense"]:
        return False
    if r.get("pk") is None and t.get("pk_required"):
        return False
    if r.get("pk") is not None and not (t["pk"][0] <= r["pk"] <= t["pk"][1]):
        return False
    if t.get("min_ety") and (r.get("ety") or 0) < t["min_ety"]:
        return False
    return True

def ranknorm(vals):
    order = sorted(range(len(vals)), key=lambda i: vals[i])
    out = [0.0] * len(vals)
    i = 0
    while i < len(order):                         # ties share the mean rank
        j = i
        while j + 1 < len(order) and vals[order[j + 1]] == vals[order[i]]:
            j += 1
        for k in range(i, j + 1):
            out[order[k]] = ((i + j) / 2) / max(1, len(vals) - 1)
        i = j + 1
    return out

def score_all():
    """Score every sense; returns {sid: record}. Written entries the bank lacks are added as unchecked rows."""
    from build_senses import entry_row
    rows = load_rows()
    have = {r["sid"] for r in rows}
    al_slug = json.load(open(ROOT / "data/aliases.json"))["by_slug"]
    entries = {e["id"]: e for e in json.load(open(ROOT / "data/entries.json", encoding="utf-8"))}
    for slug, sid in al_slug.items():
        if sid not in have and slug in entries:
            rows.append(entry_row(entries[slug], sid))
    b, rep = difficulty(rows)
    tracks = {k: v for k, v in json.load(open(ROOT / "data/tracks.json")).items() if k != "note"}
    al = json.load(open(ROOT / "data/aliases.json"))["by_sid"]
    block, rules = blocklist(), sensitive_rules()
    out, pools = {}, {k: [] for k in tracks}
    for r in rows:
        written = r["sid"] in al
        S = 0 if (r.get("safe_tags") or r["lemma"] in block) else 1
        excluded = r.get("special") or r.get("domain") or r.get("transparent") or r.get("obsolete") or S == 0
        sens = sensitive(r, rules)
        rec = {"sid": r["sid"], "lemma": r["lemma"], "pos": r["pos"], "b": b[r["sid"]], "S": S, "fz": r["fz"]}
        if sens:
            rec["sens"] = sens
        if r.get("safe_tags"):
            rec["safe_tags"] = r["safe_tags"]
        if written:
            rec["ok"] = al[r["sid"]]                  # approved content exists: the entry's slug
        for k, t in tracks.items():
            if (in_track(r, t, rec["b"]) and not excluded) or (written and S and r["pos"] in t["pos"] and k == "everyday"):
                pools[k].append((r, rec))
        if r.get("unchecked"):
            rec["unchecked"] = True                   # no Wiktionary facts yet: safety checked by the review agent
        if written or not excluded:
            out[r["sid"]] = rec
    summary = {"senses_in": len(rows), "scored": len(out), "difficulty": rep, "tracks": {}}
    for k, t in tracks.items():
        pool = pools[k]
        raws = [raw_scores(r, t) for r, _ in pool]
        norm = {s: ranknorm([x[s] for x in raws]) for s in "UDTF"}
        for i, (r, rec) in enumerate(pool):
            sub = {s: round(norm[s][i], 3) for s in "UDTF"}
            W = rec["S"] * sum(t["weights"][s] * sub[s] for s in "UDTF")
            rec.setdefault("tracks", {})[k] = {**sub, "W": round(W, 3)}
        approved = sum(1 for _, rec in pool if rec.get("ok"))
        summary["tracks"][k] = {"name": t["name"], "pool": len(pool), "approved": approved,
                                "sensitive": sum(1 for _, rec in pool if rec.get("sens")),
                                "years_until_repeat_at_pool": round(len(pool) / 365, 1),
                                "approved_days": approved}
    summary["blocked_lemmas"] = len({r["lemma"] for r in rows if r.get("safe_tags") or r["lemma"] in block})
    return out, summary

def write_summary(summary):
    (ROOT / "data/scores_summary.json").write_text(json.dumps(summary, indent=1) + "\n", encoding="utf-8")

def main():
    out, summary = score_all()
    with gzip.open(ROOT / "data/scores.jsonl.gz", "wt", encoding="utf-8") as f:
        f.writelines(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n" for rec in out.values())
    write_summary(summary)
    print(json.dumps({k: v for k, v in summary.items() if k != "difficulty"}, indent=1))

if __name__ == "__main__":
    main()
