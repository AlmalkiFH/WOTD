"""Checks for the v2 data spine: sense bank, difficulty, scores, sense IDs and content checks.
Run: python3 tools/tests/bank_test.py   (needs numpy and wordfreq; reads data/, no downloads except the blocklist)"""
import gzip, json, math, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "tools"))

rows = [json.loads(l) for l in gzip.open(ROOT / "data/senses.jsonl.gz", "rt", encoding="utf-8")]
sids = [r["sid"] for r in rows]
assert len(sids) == len(set(sids)), "duplicate sense IDs"
assert all(re.fullmatch(r"en:[a-z0-9'-]+:(n|v|adj|adv|phrase):\d+", s) for s in sids), "malformed sense ID"
assert len(rows) > 50000, len(rows)

# every written entry has exactly one sense ID, and IDs are unique and present in the bank or scores
al = json.load(open(ROOT / "data/aliases.json"))
entries = json.load(open(ROOT / "data/entries.json", encoding="utf-8"))
assert set(al["by_slug"]) == {e["id"] for e in entries}, "an entry has no sense ID (run tools/build.py)"
assert len(set(al["by_slug"].values())) == len(al["by_slug"]), "two entries share a sense ID"
assert al["by_sid"] == {v: k for k, v in al["by_slug"].items()}

# difficulty: on the level scale, ordered sensibly, second senses harder than first
from difficulty import compute, p_know
b, rep = compute(rows)
assert rep["fallback"] == "ridge" and rep["heldout"]["auc_hard_ridge"] > rep["heldout"]["auc_hard_freq"], rep["heldout"]
assert -3 <= min(b.values()) and max(b.values()) <= 9
assert b["en:candid:adj:1"] < b["en:sanguine:adj:1"] < 7, (b["en:candid:adj:1"], b["en:sanguine:adj:1"])
assert b["en:table:n:1"] < b["en:table:v:1"]
for r in rows:
    if r["kind"] == "word" and r["n"] == 2:
        first = f"en:{r['lemma']}:{r['pos']}:1"
        assert b[r["sid"]] >= b[first], r["sid"]
        break
assert abs(p_know(3.0, 3.0) - 0.5) < 1e-9 and p_know(4.0, 3.0) > 0.85

# scores: safety gate holds, weights per track, W in 0..1, every entry scored and safe
from score import score_all
recs, summary = score_all()
tracks = {k: v for k, v in json.load(open(ROOT / "data/tracks.json")).items() if k != "note"}
for k, t in tracks.items():
    assert abs(sum(t["weights"].values()) - 1) < 1e-9, k
for r in recs.values():
    for k, s in (r.get("tracks") or {}).items():
        assert 0 <= s["W"] <= 1, r
        if r["S"] == 0:
            assert s["W"] == 0
written = [r for r in recs.values() if r.get("ok")]
assert len(written) == len(entries), (len(written), len(entries))
assert all(r["S"] == 1 for r in written), [r["ok"] for r in written if r["S"] == 0]
assert summary["tracks"]["everyday"]["pool"] > 10000 and summary["tracks"]["rare"]["pool"] > 1000

# content checks: every entry passes the offline checks; a copied definition is caught
from check_content import check, overlap
bad = {e["id"]: p for e in entries for p in [check(e, online=False)] if p}
assert not bad, bad
assert overlap("having a quality that thrusts itself into attention", ["having a quality that thrusts itself into attention"]) == 1.0
assert overlap("Most noticeable or important; standing out from the rest.", ["having a quality that thrusts itself into attention"]) == 0.0

print(f"bank: {len(rows)} senses, unique IDs; difficulty AUC {rep['heldout']['auc_hard_ridge']} vs frequency "
      f"{rep['heldout']['auc_hard_freq']}; scores: safety gate, weights, W range; {len(entries)} entries mapped, safe "
      f"and passing content checks: OK")
