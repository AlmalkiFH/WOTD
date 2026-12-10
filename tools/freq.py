"""Word-family frequency on the Zipf scale (wordfreq).

A word's base form alone undercounts verbs and nouns: "stymie" scores 2.2, but "stymied" is the form people
actually meet. So a word's frequency here is the sum over its inflected forms (plural, -ed, -ing, third person),
which is closer to how often a reader runs into it. Generated forms that are not real words add nothing.

Zipf 3 = about 1 use per million words; each step of 1 is ten times more or less common.
"""
import math
from wordfreq import word_frequency

# Bands used by the app. Band 1 = most common, band 7 = rarest. Each band is 0.4 Zipf wide (x2.5 in frequency).
#   1: >= 4.0   2: 3.6-4.0   3: 3.2-3.6   4: 2.8-3.2   5: 2.4-2.8   6: 2.0-2.4   7: < 2.0
# The level test also uses three easier bands for beginners (lo=-2):  0: 4.4-4.8   -1: 4.8-5.2   -2: >= 5.2
# Roughly, by the CEFR word lists (tools/cefr.py): bands -2..-1 hold A1-A2 words, 0 A2-B1, 1 B1, 2 B2, 3 C1, 4 C2,
# 5-7 words past the C2 lists that native speakers know.
def band(fz, lo=1):
    k = math.ceil((4.4 - fz) / 0.4 - 1e-9)
    return max(lo, min(7, k))

IRREGULAR = {
    "forgo": ["forgoes", "forgoing", "forwent", "forgone"],
}

def forms(word):
    w = word.lower()
    out = {w, w + "s", w + "es", w + "d", w + "ed", w + "ing"}
    if w.endswith("e"):
        out |= {w[:-1] + "ing", w[:-1] + "ed"}
    if w.endswith("y") and len(w) > 2 and w[-2] not in "aeiou":
        out |= {w[:-1] + "ies", w[:-1] + "ied"}
    if len(w) >= 3 and w[-1] in "bdglmnprt" and w[-2] in "aeiou" and w[-3] not in "aeiou":
        out |= {w + w[-1] + "ed", w + w[-1] + "ing"}       # vet -> vetted, dispel -> dispelled
    out |= set(IRREGULAR.get(w, []))
    return out

def family_zipf(word, extra=()):
    """Zipf of the word family; `extra` lists more forms, `word` may be a list of forms to use instead."""
    fs = set(word) if isinstance(word, (list, tuple)) else forms(word)
    fs |= set(extra)
    total = sum(word_frequency(f, "en") for f in fs)
    return round(math.log10(total * 1e9), 2) if total > 0 else 0.0
