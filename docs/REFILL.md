# Weekly top-up

Every week a scheduled Claude session adds about a week's worth of new entries, written for the reader's level and
variety of English, so the list never runs out. This file is the whole procedure. Change only data in a top-up run:
never the app, the service worker, the alert worker or the workflows. If something is broken, stop and report it.

## 1. Set up

```bash
pip install --break-system-packages -q wordfreq
```

`data/bank.json` (the candidate pool, ~21,000 words from Open English WordNet with frequency bands) is already in the
repo. Rebuild it only if `tools/build_bank.py` changed (`pip install wn rapidfuzz` first; it takes ~10 minutes).

## 2. Read the reader's level

The alert service keeps the reader's latest level, variety of English, requested words and history. Read it with the
WebFetch tool (the shell cannot reach workers.dev):

- URL: `<worker_url>/reader`, where `worker_url` is in `push/deployed.json`.
- Ask WebFetch to "return the raw JSON exactly". If you get JSON with a `reader` object, save it unchanged as
  `refill/status.json`. If `worker_url` is empty, the fetch fails, or `reader` is null, skip this step: the planner
  falls back to `data/reader.json`.

## 3. Plan

```bash
python3 tools/refill.py plan
```

It prints the reader's level, how many unseen entries are left near it ("stock", target 6 weeks), and how many to
write this week, and writes `refill/plan.json` with:

- `requests`: words the reader asked for that aren't in the list yet, with Wiktionary data. Write all of them,
  unless a request is not real English or is offensive (say so in the report).
- `candidates`: a shortlist of single words near the level (`step` 1 common to 7 rare), each with WordNet's meaning
  (`g`) and Wiktionary data (IPA by accent, labels, senses). Choose `write.words` of them.
- `write.phrases` and `phrase_guidance`: phrases to write. Pick them yourself.

### Choosing words

Choose the candidates a well-educated native speaker in a professional job would really use in an email, a report, a
meeting or a thoughtful conversation, and that a strong second-language speaker might know but not use. Prefer
adjectives, verbs and adverbs with abstract meanings (erratic, contemporaneous, tepid as in "a tepid response").
Turn down: technical or specialist terms, concrete everyday objects, plain inflections or "un-" forms of simple
words, archaic, literary-only, slang or offensive words. Put the candidates you turned down because they are
unsuitable (not merely unchosen) in `refill/rejected.json` as a JSON array of words; they will not be proposed again.

### Choosing phrases

Idioms, phrasal verbs and fixed expressions with a Wiktionary entry, at about the reader's step, useful at work or in
conversation. Follow `phrase_guidance` for how many should be specific to American or British English. Check that a
phrase exists in Wiktionary:

```bash
python3 -c "import sys; sys.path.insert(0,'tools'); from sources import grounding; print(grounding('par for the course'))"
```

## 4. Write the entries

Write them as a JSON array in `refill/incoming.json`. Match the style of the existing entries in
`data/entries.json` (read ten of them first). One entry:

```json
{"id": "tepid", "term": "tepid", "kind": "word", "pos": "adjective", "ipa": "/ˈtɛpɪd/", "ipa_uk": "/ˈtɛpɪd/",
 "register": "neutral",
 "meaning": "Showing little enthusiasm or interest; also, only slightly warm.",
 "pairs": ["a tepid response", "tepid support", "tepid reception", "lukewarm"],
 "write": "The proposal received a tepid response from the steering committee.",
 "speak": "The reaction was pretty tepid, to be honest.",
 "confuse": {"with": "lukewarm", "note": "Lukewarm is the everyday word, for both water and enthusiasm. Tepid is a little more formal and is mostly used for lack of enthusiasm."},
 "today": "Describe a half-hearted response you got as tepid."}
```

Rules:

- `id`: lowercase letters, digits and hyphens (`kick-into-the-long-grass`). `term` as a reader would look it up;
  phrases that take an object use "something" (`take something at face value`).
- `kind`: `word` or `phrase`. Phrases also need `"level"`: 1 (very common) to 7 (very rare); most are 3–5.
- `ipa`: General American, `ipa_uk`: British (RP), both in slashes, dictionary style (`ˈ` before the stressed
  syllable, `ː` for long vowels in British). Check them against Wiktionary's IPA in the plan.
- `register`: `formal`, `neutral` or `casual`.
- `meaning`: one or two lines of plain English. `pairs`: 3–4 genuine, common collocations.
- `write`: a natural sentence for work writing (emails, reports; process-plant and office settings are good).
  `speak`: a natural spoken sentence. Both must contain the term in a form the reader will recognise.
- `confuse`: the near-synonym a learner would otherwise reach for, and the real difference, in one or two sentences.
- `today`: a one-line prompt to use the word today. `say_note` (optional): a pronunciation tip.
- Write in **American spelling**. The British version is made automatically from VarCon. Add a `"uk"` object only
  where British usage really differs (meaning, form, a different example), as in `a-moot-point`, `preempt` and `table`.
- `"region": "us"` or `"uk"` for phrases mainly used in one variety (Wiktionary labels and usage guides decide);
  otherwise leave it out.
- Facts only: no invented usage claims. Every claim in `confuse.note` and `say_note` must be checkable in a
  dictionary or usage guide.

## 5. Fact-check (a separate agent)

Start a general-purpose agent that has not seen your work, with this brief: "Independently fact-check every entry in
`refill/incoming.json` (a vocabulary app's new entries, American English with British IPA in `ipa_uk`): meaning,
both IPAs, register, pairs (genuine collocations?), the `write` and `speak` sentences (natural, idiomatic, correct
use?), `confuse.note`, `say_note`, `region`, `level`, and any `uk` overrides. Verify against Merriam-Webster,
Cambridge (UK and US), Oxford Learner's, Collins or Wiktionary, opening the pages you rely on. Write corrections to
`refill/factcheck.json` as `{"corrections": [{"id", "field", "old", "new", "reason", "source"}]}`, only for real
errors or clearly unnatural text." Apply its corrections (or note why not).

## 6. Merge and test

```bash
python3 tools/refill.py merge          # checks, appends to data/entries.json, rebuilds words.json
node tools/tests/pick.test.js          # must pass
```

Fix any problem `merge` reports and run it again. Review any pronunciation it flags against Wiktionary.

## 7. Commit and report

Commit only `data/entries.json`, `data/rejected.json`, `words.json` and `calibration.json`, with the message
`Weekly top-up: N entries (word, word, ...)` and the attribution lines the session asks for, then push to `main`.
GitHub Pages publishes it within a few minutes; phones pick up the new list the next time WOTD opens.

Report in a few lines: the reader's level and source, stock before and after, the entries added, requests handled,
candidates turned down, and anything that needs a person's attention.
