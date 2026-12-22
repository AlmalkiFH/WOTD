"""Checks for the daily top-up planner (tools/refill.py). Run: python3 tools/tests/refill_test.py"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import refill as R

w0 = {b: 0.0 for b in R.BANDS}
# seeding: the bands furthest from their seed get the quota, spread evenly between equally short bands
a = R.allocate(16, {1: 21, 2: 19, 3: 2, 4: 2, 5: 6, 6: 11, 7: 21}, w0)
assert a == {1: 6, 2: 4, 7: 6}, a
# nothing short: all by weight (one reader at band 4: half there, a quarter either side)
w, counts, _ = R.demand({"theta": 3.5, "source": "test"})
assert counts == {4: 1} and w[4] == 0.5 and w[3] == 0.25 and w[5] == 0.25, (counts, w)
a = R.allocate(8, {b: 0 for b in R.BANDS}, w)
assert a == {3: 2, 4: 4, 5: 2}, a
assert sum(R.allocate(13, {1: 3}, w).values()) == 13
# bands at the edges stay in range
w, _, _ = R.demand({"theta": 7.0, "source": "test"})
assert set(k for k, v in w.items() if v) == {6, 7}, w
# Wiktionary screening: alternative spellings and archaic-only words are dropped, ordinary words kept
ok = {"found": True, "labels": [], "senses": [{"gloss": "Irritable; bad-tempered.", "tags": [], "topics": []}]}
alt = {"found": True, "labels": [], "senses": [{"gloss": "Alternative spelling of crystallize", "tags": ["alt-of"], "topics": []}]}
old = {"found": True, "labels": ["archaic"], "senses": [{"gloss": "To shout.", "tags": ["archaic"], "topics": []}]}
assert not R.unsuitable(ok) and R.unsuitable(alt) and R.unsuitable(old)
# the mix of parts of speech: a list short of nouns gets mostly nouns, never only nouns, and a balanced one keeps its balance
assert R.mix(9, {"noun": 21, "adjective": 136, "verb": 79, "adverb": 7}) == {"noun": 6, "adverb": 3}, R.mix(9, {"noun": 21, "adjective": 136, "verb": 79, "adverb": 7})
have = {}
for _ in range(100):
    for p, n in R.mix(8, have).items():
        have[p] = have.get(p, 0) + n
assert all(abs(have[p] / 800 - share) < 0.01 for p, share in R.MIX.items()), have
# the shortlist follows the mix for two in three, skips unsuitable words, and stops when the checks run out
ranked = [(f"a{i}", "adjective") for i in range(20)] + [(f"n{i}", "noun") for i in range(20)]
s = R.shortlist(ranked, 9, {"noun": 2, "adjective": 1}, lambda w: w != "n0")
assert len(s) == 9 and "n0" not in s and 4 <= sum(w[0] == "n" for w in s) <= 6, s
assert R.shortlist(ranked, 9, {"noun": 1}, lambda w: None) == []
# the same phrase however it is typed
assert R.norm("Hedge your bets") == R.norm("hedge one\u2019s bets") and R.norm("take something at face value") == R.norm("take at face value")
print("refill planner: seeding share-out, reader weighting, edge bands, Wiktionary screening, mix of parts of speech, phrases typed differently: OK")
