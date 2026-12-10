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
print("refill planner: seeding share-out, reader weighting, edge bands, Wiktionary screening: OK")
