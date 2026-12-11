#!/usr/bin/env python3
"""Difficulty b for every sense, on the app's level scale (the same steps as θ, −2 to 7).

The reader model (tools/cefr.py, assets/pick.js) is a one-parameter IRT curve:

    P(know | θ, b) = 1 / (1 + exp(-(θ - b) / 0.45)),   b_freq = c - 0.75,   c = (4.6 - Zipf) / 0.4

Frequency alone misjudges some words ("dinosaur" is rare in text but everyone knows it). Word prevalence (the share
of 220,000 people who knew each of 62,000 words; Brysbaert et al. 2019) measures knowing directly, so:

1. Linking. Prevalence z (probit of the share who know it) is put on the b scale by mean-sigma linking on the words
   that have both and are not at the ceiling (z < 2.5): b_prev = α − β·z. Words known by ≥ 99 % of people carry no
   prevalence information beyond "easy", so they keep b_freq, capped at b_prev(2.5).
2. Blend. Prevalence is measured on native speakers; Aptly's scale and readers include learners, who meet words
   through frequency. b = 0.6·b_prev + 0.4·b_freq where prevalence exists.
3. CEFR. Words on the CEFR teaching lists (CEFR-J A1-B2, Octanove C1-C2) are pulled halfway to where their level's
   words sit on the scale (data/cefr.json medians): those lists describe learners directly, and prevalence, measured
   on native speakers, cannot tell "rainy" (A1) from "candid" (B2) when 99% of natives know both.
4. Fallback. Words without prevalence get b from a ridge regression trained on the prevalence words (inputs: Zipf,
   age of acquisition, syllables, concreteness, see-through form, number of senses). It is used only if it beats
   frequency alone on held-out words (Spearman and AUC); otherwise b_freq.
5. Senses. The second sense of a word is harder than the first: +0.5; third and later: +1.0. Senses in a part of
   speech other than the word's main one count one place later. data/b_overrides.json sets b by hand where the
   rule is clearly wrong (an editor's call, noted there).
6. Phrases. b = level − 0.75 (the band the writer gave the phrase).

Run:  python3 tools/difficulty.py      (prints the report; writes data/difficulty_report.json)
"""
import gzip, json, math, sys
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
REC, BLUR = 0.75, 0.45
BLEND = 0.6
CEFR_W = 0.5
CEIL = 2.5
SENSE_OFFSET = {1: 0.0, 2: 0.5}
LO, HI = -3.0, 9.0

def step(fz):
    return (4.6 - fz) / 0.4

def load_rows():
    with gzip.open(ROOT / "data/senses.jsonl.gz", "rt", encoding="utf-8") as f:
        return [json.loads(l) for l in f]

def features(r):
    """Ridge inputs, with missing values imputed and flagged."""
    aoa = r.get("aoa")
    conc = r.get("conc")
    syll = r.get("syll") or max(1, round(len(r["lemma"]) / 3))
    return [r["fz"], aoa if aoa is not None else 11.0, 1.0 if aoa is None else 0.0, syll,
            conc if conc is not None else 2.6, 1.0 if conc is None else 0.0,
            1.0 if r.get("transparent") else 0.0, math.log1p(r.get("nsen") or 1)]

def ridge(X, y, lam=1.0):
    mu, sd = X.mean(0), X.std(0) + 1e-9
    Z = (X - mu) / sd
    A = Z.T @ Z + lam * np.eye(Z.shape[1])
    w = np.linalg.solve(A, Z.T @ (y - y.mean()))
    return lambda Xn: ((Xn - mu) / sd) @ w + y.mean()

def spearman(a, b):
    ra, rb = np.argsort(np.argsort(a)), np.argsort(np.argsort(b))
    return float(np.corrcoef(ra, rb)[0, 1])

def auc(score, label):
    """Probability that a random positive scores higher than a random negative (Mann-Whitney)."""
    score, label = np.asarray(score), np.asarray(label, bool)
    order = np.argsort(score)
    ranks = np.empty(len(score)); ranks[order] = np.arange(1, len(score) + 1)
    npos, nneg = label.sum(), (~label).sum()
    return float((ranks[label].sum() - npos * (npos + 1) / 2) / (npos * nneg)) if npos and nneg else float("nan")

def compute(rows):
    """Returns ({sid: b}, report)."""
    lem = {}
    for r in rows:
        if r["kind"] == "word":
            lem.setdefault(r["lemma"], r)
    L = list(lem.values())
    bfreq = np.array([step(r["fz"]) - REC for r in L])
    has = np.array([r.get("prev") is not None for r in L])
    z = np.array([r["prev"] if r.get("prev") is not None else np.nan for r in L])
    mid = has & (z < CEIL)
    # 1. mean-sigma linking of prevalence z onto the b scale (higher z = better known = lower b)
    beta = float(bfreq[mid].std() / z[mid].std())
    alpha = float(bfreq[mid].mean() + beta * z[mid].mean())
    bprev = alpha - beta * z
    bceil = alpha - beta * CEIL
    b_lemma = np.where(has & (z >= CEIL), np.minimum(bfreq, bceil), np.where(has, BLEND * bprev + (1 - BLEND) * bfreq, np.nan))
    # 3. ridge fallback, trained to predict the prevalence-based b; tested on 20% held out
    X = np.array([features(r) for r in L])
    target = np.where(has, b_lemma, np.nan)
    idx = np.where(has)[0]
    rng = np.random.default_rng(7)
    test = rng.random(len(idx)) < 0.2
    tr, te = idx[~test], idx[test]
    model = ridge(X[tr], target[tr])
    freq_only = ridge(X[tr][:, :1], target[tr])
    pred, pred_f = model(X[te]), freq_only(X[te][:, :1])
    # "hard" = known by fewer than 90% of people (a word worth teaching to most readers)
    hard = np.array([L[i]["pk"] < 0.90 for i in te])
    rep = {"lemmas": len(L), "with_prevalence": int(has.sum()), "linking": {"alpha": round(alpha, 3), "beta": round(beta, 3),
           "ceiling_b": round(float(bceil), 3)},
           "heldout": {"n": int(len(te)),
                       "spearman_ridge": round(spearman(pred, target[te]), 3), "spearman_freq": round(spearman(pred_f, target[te]), 3),
                       "auc_hard_ridge": round(auc(pred, hard), 3), "auc_hard_freq": round(auc(pred_f, hard), 3),
                       "mae_ridge": round(float(np.abs(pred - target[te]).mean()), 3),
                       "mae_freq": round(float(np.abs(pred_f - target[te]).mean()), 3)}}
    use_ridge = rep["heldout"]["auc_hard_ridge"] > rep["heldout"]["auc_hard_freq"] and \
        rep["heldout"]["spearman_ridge"] > rep["heldout"]["spearman_freq"]
    rep["fallback"] = "ridge" if use_ridge else "frequency"
    full = ridge(X[idx], target[idx]) if use_ridge else None
    b_fill = full(X) if use_ridge else bfreq
    b_lemma = np.where(has, b_lemma, b_fill)
    # 3b. learners: a word on the CEFR teaching lists sits where that level's words sit (data/cefr.json medians)
    med = {l["name"]: l["median"] - REC for l in json.load(open(ROOT / "data/cefr.json"))["levels"]}
    bc = np.array([med.get(r.get("cefr"), np.nan) for r in L])
    b_lemma = np.where(np.isnan(bc), b_lemma, CEFR_W * bc + (1 - CEFR_W) * b_lemma)
    rep["cefr_listed"] = int((~np.isnan(bc)).sum())
    by_lemma = {r["lemma"]: float(np.clip(b, LO, HI)) for r, b in zip(L, b_lemma)}
    # the lemma's main part of speech = its most frequent one in SUBTLEX-US, else the one with most WordNet senses; meanings in another part of speech count
    # as later senses ("table" the verb comes after "table" the noun)
    npos = {}
    for r in rows:
        if r["kind"] == "word":
            npos.setdefault(r["lemma"], {})[r["pos"]] = r.get("nsen_pos") or 1
    dpos = {r["lemma"]: r.get("dpos") for r in rows if r["kind"] == "word"}
    main_pos = {l: dpos[l] if dpos.get(l) in d else max(d, key=lambda p: (d[p], p == "n")) for l, d in npos.items()}
    over = json.load(open(ROOT / "data/b_overrides.json"))["b"] if (ROOT / "data/b_overrides.json").exists() else {}
    out = {}
    for r in rows:
        if r["kind"] == "phrase":
            b = float(r.get("band") or step(r["fz"])) - REC
        else:
            rank = r["n"] + (1 if r["pos"] != main_pos[r["lemma"]] else 0)
            b = by_lemma[r["lemma"]] + SENSE_OFFSET.get(rank, 1.0)
        if r["sid"] in over:
            b = over[r["sid"]]
        out[r["sid"]] = round(float(np.clip(b, LO, HI)), 2)
    rep["overrides"] = len([k for k in over if k in out])
    vals = np.array(list(out.values()))
    rep["b_quantiles"] = {q: round(float(np.quantile(vals, q / 100)), 2) for q in (5, 25, 50, 75, 95)}
    return out, rep

def p_know(theta, b):
    return 1 / (1 + math.exp(-(theta - b) / BLUR))

def main():
    rows = load_rows()
    b, rep = compute(rows)
    # sanity examples: a word everyone knows despite low frequency, and a frequent-but-hard one
    ex = {}
    for sid in ("en:dinosaur:n:1", "en:candid:adj:1", "en:sanguine:adj:1", "en:table:v:1", "en:table:n:1",
                "en:petrichor:n:1", "en:tepid:adj:1", "en:ubiquitous:adj:1"):
        if sid in b:
            ex[sid] = b[sid]
    rep["examples"] = ex
    json.dump(rep, open(ROOT / "data/difficulty_report.json", "w"), indent=1)
    print(json.dumps(rep, indent=1))
    h = rep["heldout"]
    if h["auc_hard_ridge"] <= h["auc_hard_freq"]:
        print("NOTE: the regression did not beat frequency alone; words without prevalence use frequency.")

if __name__ == "__main__":
    main()
