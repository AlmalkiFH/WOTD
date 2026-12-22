# Top-up

A scheduled Claude session writes the next entries, level by level, so every reader from B1 to native always has weeks
of words ahead. This file is the procedure; `docs/WRITER.md` is the brief for choosing, writing and checking entries.
Change only data in a top-up run: never the app, the service worker, the alert worker or the workflows. If something is
broken, stop and report it.

## 1. Set up

```bash
pip install --break-system-packages -q wordfreq wn numpy
```

`data/bank.json` (the candidate pool: 29,500 words from Open English WordNet in level bands 1–7) and the sense bank
`data/senses.jsonl.gz` are already in the repo; don't rebuild them in a top-up. Scores (difficulty, worthiness, safety)
are worked out afresh from them in a few seconds. The build gives each new entry its sense ID; it downloads Open
English WordNet once (`wn`), and falls back to the sense bank if that download fails.

## 2. Read where the readers are

The alert service knows how many readers sit at each level band, and which words readers asked for. Read both with
the WebFetch tool (the shell cannot reach workers.dev); `worker_url` is in `push/deployed.json`:

- `<worker_url>/levels`: ask WebFetch to "return the raw JSON exactly"; save it unchanged as `refill/levels.json`.
- `<worker_url>/reader`: the same; if it has a `reader` object, save it as `refill/status.json`. Its `requests` are the
  words asked for by every reader of the last 60 days.

If `worker_url` is empty or a fetch fails, skip it: the planner falls back to `data/reader.json`.

## 3. Plan

```bash
python3 tools/refill.py plan
```

It prints the words and phrases written so far in each band, where readers are, this run's quota per band, and which
parts of speech the list is short of, and writes `refill/plan.json`. Bands below three weeks of words (21 words, 6
phrases) are filled first, with the quota doubled (16 words + 4 phrases instead of 8 + 2) until every band is seeded.

## 4. Write, then fact-check

Follow `docs/WRITER.md`: choose from each band's shortlist, write `refill/incoming.json`, list turned-down words in
`refill/rejected.json`, then start a separate general-purpose agent with the fact-check brief from that file and
apply its corrections.

## 5. Merge and test

```bash
python3 tools/refill.py merge          # checks, appends to data/entries.json, rebuilds words.json and entries/
sh tools/tests/all.sh                  # must pass
```

Fix any problem `merge` reports and run it again. Review any pronunciation it flags against Wiktionary. `merge` also
runs `tools/check_content.py` on the new entries (v2 fields present, lengths, plain-word meaning, headword in both
examples, related words, respelling, and no text copied from WordNet or Wiktionary); fix what it reports.

## 6. Commit and report

Commit only `data/entries.json`, `data/rejected.json`, `data/aliases.json`, `data/scores_summary.json`, `words.json`,
`entries/` and `calibration.json`, with the message `Top-up: N entries (word, word, ...)` and the attribution lines the
session asks for, then `git pull --rebase` and push to `main`. `data/scores.jsonl.gz` is no longer kept in the repo:
leave it out, even where other instructions list it. GitHub Pages publishes within a few minutes; phones pick up new
words the next time Aptly opens.

Report in a few lines: where readers are and the source, words per band before and after, the entries added,
parts of speech, requests handled, candidates turned down, and anything that needs a person's attention.

## Scaling up later

Nothing in the app needs to change for any of these:

- **More readers.** Every phone picks from the same written entries by its own level, so the writing grows with
  the number of level bands, not of people. `/levels` already steers the quota toward the bands readers are at; raise `DAILY_WORDS` / `DAILY_PHRASES` in `tools/refill.py` if a band's stock keeps falling.
- **A faster writer.** `tools/write_api.py` does step 4 through the Claude API with the same brief
  (`ANTHROPIC_API_KEY` needed; roughly 5 cents per entry with Claude Sonnet 5.5, written and checked). Run
  `plan`, then `write_api.py`, then `merge` and the tests, from a scheduled job. Its checker has no web access, so
  keep a weekly session that spot-checks a sample of its entries against dictionaries.
- **More requests.** One run writes at most 12 (`REQUESTS` in `tools/refill.py`); the rest wait for the next. A file
  `refill/requests.json` (a JSON list of words) is read on top of `/reader`'s.
- **A much longer list.** Phones load only `words.json` (about 0.2 KB per entry) and fetch each full entry from
  `entries/` when they show it. Around 10,000 entries (about 2 MB), split the index by band so phones load only the
  bands near their level.
