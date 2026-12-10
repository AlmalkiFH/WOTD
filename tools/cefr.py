"""Put the CEFR levels (A1-C2) and native speakers on the app's level scale. Writes data/cefr.json.

The app measures one thing: how far down the frequency list your word knowledge reaches. Its level (theta) is in
steps of 0.4 Zipf, step = (4.6 - family Zipf) / 0.4, so a higher step means rarer words. To say what a step means for
anyone from a beginner to a native speaker, this script places each CEFR level on that scale with open word lists
tagged by level:

| CEFR-J Wordlist 1.5 (Tono Laboratory, TUFS) | A1-B2, 7,799 entries | free for research and commercial use, cited |
| Octanove Vocabulary Profile C1/C2 1.0 (Octanove Labs) | C1-C2, 2,136 entries | CC BY-SA 4.0 |

You reach a level when you recognise 80% of its words. The reader model is the one the level test assumes
(tools/tests/pick.test.js): you recognise words up to about theta + 0.75 and use them up to about theta - 0.75, each
edge blurred over 0.45 step. So for each level we find the theta at which the model recognises 80% of its words.

Native speakers: Brysbaert et al. (2016, Frontiers in Psychology) put the average 20-year-old American at 42,000
lemmas (27,000 for the lowest 5%). Ranking Open English WordNet's single-word lemmas by family frequency, the
42,000th sits at the step below; that is the average native's recognition edge, and their theta is 0.75 lower.
Rough by nature (a different word list moves it by half a step or so), so the app only uses it to mark where the
native range begins.

Only the resulting numbers are stored; the lists themselves are not copied into the app.
Run: python3 tools/cefr.py   (needs wordfreq and wn with oewn:2024; downloads the two lists into cache/)
"""
import csv, json, math, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from freq import family_zipf  # noqa: E402
from sources import fetch, ROOT  # noqa: E402

LEVELS = [("A1", "Beginner"), ("A2", "Elementary"), ("B1", "Intermediate"),
          ("B2", "Upper intermediate"), ("C1", "Advanced"), ("C2", "Proficient")]
REC, BLUR, CRITERION = 0.75, 0.45, 0.80
NATIVE_LEMMAS, NATIVE_LOW5 = 42000, 27000


def step(fz):
    return (4.6 - fz) / 0.4


def level_words():
    """headword -> easiest level it is listed at (single words only)."""
    order = [n for n, _ in LEVELS]
    best = {}
    for name in ("cefrj", "octanove"):
        with open(fetch(name), encoding="utf-8") as f:
            for r in csv.DictReader(f):
                hw, lv = r["headword"].split("/")[0].strip().lower(), r["CEFR"].strip()
                if " " in hw or not hw.isalpha() or lv not in order:
                    continue
                if hw not in best or order.index(lv) < order.index(best[hw]):
                    best[hw] = lv
    return best


def recognised(theta, steps):
    return sum(1 / (1 + math.exp((c - (theta + REC)) / BLUR)) for c in steps) / len(steps)


def theta_for(steps, target=CRITERION):
    lo, hi = -8.0, 14.0
    for _ in range(60):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if recognised(mid, steps) < target else (lo, mid)
    return round((lo + hi) / 2, 2)


def native_points():
    import wn
    ew = wn.Wordnet("oewn:2024")
    lemmas = {w.lemma() for w in ew.words() if w.lemma().isalpha() and w.lemma().islower()}
    fz = sorted((family_zipf(x) for x in lemmas), reverse=True)
    avg, low = step(fz[NATIVE_LEMMAS - 1]), step(fz[NATIVE_LOW5 - 1])
    return {"theta": round(avg - REC, 2), "low5_theta": round(low - REC, 2), "lemmas": NATIVE_LEMMAS,
            "wordnet_lemmas": len(lemmas)}


def main():
    words = level_words()
    out = []
    for name, desc in LEVELS:
        steps = sorted(step(family_zipf(w)) for w, lv in words.items() if lv == name)
        out.append({"name": name, "desc": desc, "words": len(steps),
                    "median": round(steps[len(steps) // 2], 2), "theta": theta_for(steps)})
    native = native_points()
    data = {
        "note": "CEFR levels on the step scale (step = (4.6 - family Zipf) / 0.4). theta: the level at which a reader "
                "recognises 80% of that level's words (CEFR-J Wordlist 1.5, Tono Laboratory TUFS; Octanove Vocabulary "
                "Profile C1/C2 1.0, CC BY-SA 4.0). median: where that level's words sit. native: average 20-year-old "
                "native speaker (Brysbaert et al. 2016: 42,000 lemmas), placed with Open English WordNet. "
                "Made by tools/cefr.py.",
        "criterion": CRITERION, "levels": out, "native": native,
    }
    (ROOT / "data/cefr.json").write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
    for lv in out:
        print(f"{lv['name']}: {lv['words']} words, median step {lv['median']:5.2f}, reached at level {lv['theta']:5.2f}")
    print(f"native: average at level {native['theta']}, lowest 5% at {native['low5_theta']}")


if __name__ == "__main__":
    main()
