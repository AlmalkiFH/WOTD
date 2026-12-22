# Writer brief

How Aptly's entries are chosen, written and checked. Whoever writes them follows this file, today a scheduled Claude
session (docs/REFILL.md) and later, if Aptly outgrows it, the Claude API (tools/write_api.py) with this file as its
instructions. Keep it the single source: change the rules here, not in the scripts.

## The plan you write from

`refill/plan.json` says what to write today:

- `requests`: words readers asked for that aren't in the list yet, with Wiktionary data. Write all of them, unless a
  request is not real English or is offensive (say so in the report and add it to `refill/rejected.json`).
- `write.words`: how many words to write in each level band, and `candidates`: a shortlist per band from the word
  bank, best first (by Everyday worthiness W), each with WordNet's meaning (`g`), frequency (`fz`, `step`),
  Wiktionary data (IPA by accent, labels, senses) and `senses`: the word's meanings in the sense bank, each with a
  sense ID (`sid`, e.g. `en:tepid:adj:1`), its WordNet meaning, difficulty `b` and worthiness `W`. A `sensitive`
  list on a sense means it touches death, illness, religion, politics and the like: allowed, but choose another
  meaning or word when one is as good.
- `write.mix`: how many of those words to take from each part of speech. The whole list should come to about 45%
  nouns, 30% adjectives, 20% verbs and 5% adverbs; it started out mostly adjectives, so for now most new words are
  nouns. Keep to the mix across the run, not band by band, and depart from it only when the shortlists have no good
  candidate left (say so in the report). `usual_pos` on a candidate is how the word is mostly used.
- `write.phrases`: how many phrases to write in each band, chosen by you (see below).

Bands, by the CEFR word lists (tools/cefr.py): 1 = B1 words, 2 = B2, 3 = C1, 4 = C2, 5–7 = rarer than the C2 lists,
words educated native speakers know. Readers get words from their own band and the ones either side.

## Choosing words

Choose candidates a well-educated native speaker in a professional job really uses in an email, a report, a meeting
or a thoughtful conversation, and that a second-language speaker at that band might recognise but not use.

- Bands 1–2 (B1–B2): solid working words a learner needs to sound precise rather than basic (legitimate, modest,
  deliberate, reconcile). Not everyday basics, not narrow jargon.
- Bands 3–4 (C1–C2): the core of Aptly: abstract nouns, adjectives, verbs and adverbs that sharpen writing (leeway,
  predicament, tenuous, corroborate, piecemeal, tepid as in "a tepid response").
- Bands 5–7 (native range): rare but alive: words that still turn up in good journalism, reports and conversation
  (subterfuge, tetchy, cosset, ruminative). Not archaic, literary-only, or a fancy synonym nobody uses.
- Nouns: names for situations, qualities, acts and ideas that people argue, plan and complain about (caveat,
  conundrum, backlash, impasse), not things you can touch.

Turn down: technical or specialist terms, concrete everyday objects, plain inflections or see-through forms of
simpler words (un-, -ly, -ness of a common word), alternative spellings, archaic, literary-only, slang or offensive
words. Put the candidates you turned down because they are unsuitable (not merely unchosen) in
`refill/rejected.json` as a JSON array of words; they will not be proposed again. If a band's shortlist runs out of
good words, write fewer and say so.

## Choosing phrases

Idioms, phrasal verbs and fixed expressions with a Wiktionary entry, useful at work or in conversation, at the band
the plan asks for (set `"level"` to that band: 1 very common to 7 rare). Mix American-only, British-only and shared
phrases over a week; most should be used in both. Check a phrase exists:

```bash
python3 -c "import sys; sys.path.insert(0,'tools'); from sources import grounding; print(grounding('par for the course'))"
```

## Writing an entry

Write the day's entries as a JSON array in `refill/incoming.json`. Match the style of the existing entries in
`data/entries.json` (read ten of them first). One entry:

```json
{"id": "tepid", "sid": "en:tepid:adj:1", "term": "tepid", "kind": "word", "pos": "adjective", "ipa": "/ˈtɛpɪd/", "ipa_uk": "/ˈtɛpɪd/",
 "register": "neutral",
 "meaning": "Showing little enthusiasm or interest; also, only slightly warm.",
 "pairs": ["a tepid response", "tepid support", "tepid reception", "lukewarm"],
 "write": "The proposal received a tepid response from the steering committee.",
 "speak": "The reaction was pretty tepid, to be honest.",
 "confuse": {"with": "lukewarm", "note": "Lukewarm is the everyday word, for both water and enthusiasm. Tepid is a little more formal and is mostly used for lack of enthusiasm."},
 "today": "Describe a half-hearted response you got as tepid.",
 "etymology": "From Latin tepidus, 'lukewarm', from tepere, 'to be slightly warm'.",
 "hook": "Lets you call a reaction lukewarm without sounding casual: a tepid response.",
 "related": [{"w": "lukewarm", "rel": "synonym"}, {"w": "enthusiastic", "rel": "antonym"}],
 "respell": "TEP-id"}
```

Rules:

- `id`: lowercase letters, digits and hyphens (`kick-into-the-long-grass`). `term` as a reader would look it up;
  phrases that take an object use "something" (`take something at face value`).
- `kind`: `word` or `phrase`. Phrases also need `"level"`: the band from the plan.
- `ipa`: General American, `ipa_uk`: British (RP), both in slashes, dictionary style (`ˈ` before the stressed
  syllable, `ː` for long vowels in British). Check them against Wiktionary's IPA in the plan.
- `register`: `formal`, `neutral` or `casual`.
- `meaning`: one or two lines of plain English, plainer still for bands 1–2. `pairs`: 3–4 genuine, common
  collocations.
- `write`: a natural sentence for work writing (emails, reports; process-plant and office settings are good).
  `speak`: a natural spoken sentence. Both must contain the term in a form the reader will recognise.
- `confuse`: the near-synonym a learner would otherwise reach for, and the real difference, in one or two sentences.
- `today`: a one-line prompt to use the word today. `say_note` (optional): a pronunciation tip.
- `sid`: the sense you wrote about, copied from the candidate's `senses` (`en:<word>:<pos>:<n>`). If none of the
  listed meanings is the one you wrote, leave `sid` out and the build will match one; never invent a number.
  Phrases need no `sid`.

Entry schema v2 (Aptly's design: every entry carries a short story and links, written in-house):

- `meaning`: 25 words at most, in plain words: nothing rarer than the word being defined (the build checks that
  no word in it is rarer than about one in a million words of text).
- `etymology`: one or two sentences, 6–45 words, on where the word comes from, in your own words. Take the facts
  from Wiktionary's etymology (in the plan's Wiktionary data, or the word's page) and a second source such as
  Etymonline; never copy their sentences (the build rejects text that shares over 60% of its word triples with
  the sources). Say "probably" or "origin uncertain" when the sources do. For phrases, explain the picture behind
  it (a golf score, a firework, a fishing net) only as far as a source supports.
- `hook`: one line, 4–25 words: why this word is worth knowing. A surprising origin, a trap it avoids, where
  people meet it. No hype, no exclamation marks.
- `related`: 2–3 items `{"w": word, "rel": "synonym" | "antonym" | "same root"}`. Synonyms and antonyms in the
  sense you wrote; a "same root" word must really share the root (check its etymology).
- `mnemonic` (optional): a short memory aid, 3–25 words, only when a good one exists.
- `respell` (words only): plain-English respelling, syllables joined by hyphens, the stressed one in capitals:
  `KAN-did`, `AN-uh-dyn`, `in-KOH-it`. Match the American IPA.
- Write in **American spelling**. The British version is made automatically from VarCon. Add a `"uk"` object only
  where British usage really differs (meaning, form, a different example), as in `a-moot-point`, `preempt` and `table`.
- `"region": "us"` or `"uk"` for phrases mainly used in one variety (Wiktionary labels and usage guides decide);
  otherwise leave it out.
- Facts only: no invented usage claims. Every claim in `confuse.note` and `say_note` must be checkable in a
  dictionary or usage guide.

## Fact-check (always by someone who did not write the entries)

Brief for the checker: "Independently fact-check every entry in `refill/incoming.json` (a vocabulary app's new
entries, American English with British IPA in `ipa_uk`): meaning, both IPAs, register, pairs (genuine
collocations?), the `write` and `speak` sentences (natural, idiomatic, correct use?), `confuse.note`, `say_note`,
`region`, `level`, any `uk` overrides, and the v2 fields: every claim in `etymology` and `hook`, each `related`
word and its relation (a 'same root' word must really share the root), `mnemonic`, and `respell` against the IPA. Verify against Merriam-Webster, Cambridge (UK and US), Oxford Learner's,
Collins or Wiktionary, opening the pages you rely on. Write corrections to `refill/factcheck.json` as
`{"corrections": [{"id", "field", "old", "new", "reason", "source"}]}`, only for real errors or clearly unnatural
text." Apply its corrections (or note why not). So far about 1 entry in 7 has needed one: never skip this step.
