#!/usr/bin/env python3
"""Weekly top-up of the WOTD word list. See docs/REFILL.md for the whole procedure.

  python3 tools/refill.py plan     work out how many entries to write this week and shortlist candidates
  python3 tools/refill.py merge    check the entries written into refill/incoming.json and add them to the list

plan reads the reader's level from refill/status.json (the alert service's GET /reader, saved by the session) or,
if that is missing, from data/reader.json. It counts the unseen entries near the reader's level ("stock"), decides
how many to write so about six weeks stay in stock, and shortlists candidate words from data/bank.json near the
level, drawn at random with more weight on useful-looking words, each checked against Wiktionary (kaikki.org):
words that Wiktionary marks archaic, obsolete, rare, slang or offensive, or that are mostly specialist terms, are
dropped before the writer sees them. Words the reader asked for come first.
"""
import json, math, random, re, subprocess, sys, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from sources import grounding          # noqa: E402
from region import similarity          # noqa: E402

REFILL = ROOT / "refill"
STOCK_WEEKS, PER_WEEK, MAX_BATCH = 6, 7, 14
BAD_LABELS = {"archaic", "obsolete", "dated", "rare", "slang", "vulgar", "offensive", "derogatory"}

def coord(e):
    if e.get("level") is not None:
        return e["level"]
    return (4.6 - e["fz"]) / 0.4 if e.get("fz") is not None else None

def reader():
    st = REFILL / "status.json"
    if st.exists():
        r = json.loads(st.read_text()).get("reader")
        if r:
            r["source"] = "alert service (GET /reader)"
            return r
    r = json.loads((ROOT / "data/reader.json").read_text())
    r["source"] = "data/reader.json (fallback)"
    return r

def plan():
    REFILL.mkdir(exist_ok=True)
    words = json.loads((ROOT / "words.json").read_text())
    entries = words["entries"]
    bank = json.loads((ROOT / "data/bank.json").read_text())
    rejected = set(json.loads((ROOT / "data/rejected.json").read_text())) if (ROOT / "data/rejected.json").exists() else set()
    cal = json.loads((ROOT / "calibration.json").read_text())
    r = reader()
    theta, region = float(4.0 if r.get("theta") is None else r["theta"]), r.get("region", "us")
    mu = min(7, theta + 0.5)
    seen = set(r.get("seen", [])) | set(r.get("skipped", []))
    mine = [e for e in entries if e.get("region", "both") in ("both", region)]
    stock = [e for e in mine if e["id"] not in seen and coord(e) is not None and abs(coord(e) - mu) <= 1.0]
    target = STOCK_WEEKS * PER_WEEK
    n = max(PER_WEEK, min(MAX_BATCH, target - len(stock)))
    have_terms = {e["term"].lower() for e in entries} | {e.get("uk", {}).get("term", "").lower() for e in entries}
    requests = [t for t in r.get("requests", []) if t.lower() not in have_terms]
    n_phrases = round(n * 0.3)
    n_words = max(0, n - n_phrases - len(requests))

    # candidates near the level: weight = closeness to the delivery point x usefulness score; drawn without replacement
    rnd = random.Random(datetime.date.today().isoformat())
    pool = [b for b in bank if b["w"] not in have_terms and b["w"] not in rejected and b["w"] not in cal["fakes"]
            and abs((4.6 - b["fz"]) / 0.4 - mu) <= 1.5]
    def weight(b):
        c = (4.6 - b["fz"]) / 0.4
        return math.exp(-((c - mu) ** 2) / (2 * 0.7 ** 2)) * math.exp(b["s"] / 2)
    shortlist, tries = [], 0
    want = min(25, max(3 * n_words, 12))
    while len(shortlist) < want and pool and tries < 6 * want + 40:
        tries += 1
        ws = [weight(b) for b in pool]
        x, acc = rnd.random() * sum(ws), 0
        for i, w in enumerate(ws):
            acc += w
            if acc >= x:
                b = pool.pop(i)
                break
        g = grounding(b["w"])
        main = g["senses"][:4]
        bad = (not g["found"]) or (set(g["labels"]) & BAD_LABELS and len(main) <= 2) or \
              (main and sum(1 for s in main if s.get("topics")) > len(main) / 2)
        if bad:
            continue
        b = dict(b, wiktionary=g, step=round((4.6 - b["fz"]) / 0.4, 2))
        shortlist.append(b)
    req_ground = [{"term": t, "wiktionary": grounding(t)} for t in requests]
    out = {
        "date": datetime.date.today().isoformat(), "reader": {k: r.get(k) for k in ("theta", "sigma", "region", "ratings", "source")},
        "delivery_point": round(mu, 2), "stock_near_level": len(stock), "stock_target": target,
        "write": {"total": n + len(requests), "requested": len(requests), "words": n_words, "phrases": n_phrases},
        "requests": req_ground, "candidates": shortlist,
        "phrase_guidance": f"Write {n_phrases} phrases near step {round(mu)}: idioms, phrasal verbs or fixed expressions a professional would "
                           f"use in emails, meetings or conversation. At least one should be specific to {'British' if region == 'uk' else 'American'} "
                           f"English (set its region), the rest used in both. Each must have a Wiktionary entry.",
    }
    (REFILL / "plan.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(f"reader: level {theta} ({r['source']}), {region.upper()} English; delivery point {mu:.2f}")
    print(f"stock near the level: {len(stock)} unseen entries (target {target}) -> write {n + len(requests)} this week: "
          f"{len(requests)} requested, {n_words} words, {n_phrases} phrases")
    print(f"shortlist ({len(shortlist)}): " + ", ".join(f"{b['w']} ({b['step']})" for b in shortlist))
    print("plan written to refill/plan.json")

REQUIRED = ["id", "term", "kind", "pos", "ipa", "ipa_uk", "register", "meaning", "pairs", "write", "speak", "confuse", "today"]

def merge():
    inc = REFILL / "incoming.json"
    if not inc.exists():
        sys.exit("refill/incoming.json not found")
    new = json.loads(inc.read_text())
    path = ROOT / "data/entries.json"
    entries = json.loads(path.read_text())
    ids = {e["id"] for e in entries}
    terms = {e["term"].lower() for e in entries}
    problems, warnings = [], []
    for e in new:
        for k in REQUIRED:
            if not e.get(k):
                problems.append(f"{e.get('id')}: missing {k}")
        if e.get("id") in ids or e.get("term", "").lower() in terms:
            problems.append(f"{e.get('id')}: already in the list")
        if not re.fullmatch(r"[a-z0-9-]{1,60}", e.get("id", "")):
            problems.append(f"{e.get('id')}: id must be lowercase letters, digits and hyphens")
        if e.get("kind") == "phrase" and not e.get("level"):
            problems.append(f"{e.get('id')}: phrases need a level (1-7)")
        if e.get("kind") == "word":
            g = grounding(e["term"])
            for mine, refs, label in ((e.get("ipa", ""), g["ipa_us"], "US"), (e.get("ipa_uk", ""), g["ipa_uk"], "UK")):
                if refs and max(similarity(mine, x) for x in refs) < 0.75:
                    warnings.append(f"{e['id']}: {label} IPA {mine} differs from Wiktionary {refs[:2]}")
        ids.add(e.get("id")); terms.add(e.get("term", "").lower())
    if problems:
        print("\n".join(problems)); sys.exit(1)
    entries.extend(new)
    path.write_text("[\n" + ",\n\n".join(json.dumps(e, ensure_ascii=False) for e in entries) + "\n]\n")
    rej_in = REFILL / "rejected.json"
    if rej_in.exists():
        rp = ROOT / "data/rejected.json"
        rej = set(json.loads(rp.read_text())) if rp.exists() else set()
        rej |= set(json.loads(rej_in.read_text()))
        rp.write_text(json.dumps(sorted(rej), ensure_ascii=False, indent=0) + "\n")
    res = subprocess.run([sys.executable, str(ROOT / "tools/build.py")], capture_output=True, text=True)
    print(res.stdout + res.stderr)
    if res.returncode:
        # roll back so a failed build never leaves a half-merged list
        path.write_text("[\n" + ",\n\n".join(json.dumps(e, ensure_ascii=False) for e in entries[: len(entries) - len(new)]) + "\n]\n")
        sys.exit("build failed; entries.json restored")
    if warnings:
        print("check these pronunciations:\n  " + "\n  ".join(warnings))
    print(f"merged {len(new)} entries")

if __name__ == "__main__":
    {"plan": plan, "merge": merge}.get(sys.argv[1] if len(sys.argv) > 1 else "", lambda: sys.exit(__doc__))()
