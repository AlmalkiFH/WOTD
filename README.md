# WOTD

One well-chosen English word or phrase a day, for active use in writing and speech.
Live at **https://almalkifh.github.io/WOTD/**. Add it to the iPhone Home Screen, then tap the bell for the daily alert (12:30 PM Riyadh).

## How it fits together

| Part | File | What it does |
| --- | --- | --- |
| Word list (source) | `data/entries.json` | Written entries (American English + `ipa_uk`, optional `region`, `level`, `uk` overrides). Edit here or via the daily top-up. |
| Word list (served) | `words.json` + `entries/<id>.json` | Built from the source: a small index phones load whole (~0.2 KB per entry: term, meaning, level, region, hash) and one file per full entry, fetched when a word is shown and kept offline. |
| Word bank | `data/bank.json` | ~21,000 candidate words with frequency bands, from `tools/build_bank.py` (Open English WordNet, wordfreq, NAWL/BSL, VarCon). Future entries are chosen from it. |
| Daily top-up | `tools/refill.py`, `docs/REFILL.md`, `docs/WRITER.md` | A scheduled Claude session plans by level band (seed any band under three weeks of words, then follow where readers are), writes, fact-checks and merges. `tools/write_api.py` can take over the writing through the Claude API with the same brief. |
| American/British | `tools/region.py`, `data/us_uk.json` | British spellings made automatically (VarCon), plus hand-written overrides where usage differs. |
| Sense bank (v2) | `tools/build_senses.py` → `data/senses.jsonl.gz` | 73,000 word senses with stable IDs (`en:lemma:pos:n`), from Open English WordNet plus word prevalence, age of acquisition, concreteness, CMU syllables, CEFR lists and every Wiktionary sense's tags and etymology. Rebuilt weekly by the nightly workflow. |
| Difficulty (v2) | `tools/difficulty.py` → `data/difficulty_report.json` | Difficulty b per sense on the same level scale as θ: prevalence linked to frequency, pulled toward CEFR list levels, regression for the rest (held-out AUC 0.95 vs 0.84 for frequency alone). |
| Scores (v2) | `tools/score.py`, `data/tracks.json` → `data/scores.jsonl.gz` | Safety gate (any Wiktionary sense tagged vulgar/offensive/derogatory/slur, or on the blocklist), sensitive-topic flags, and worthiness W = U·D·T·F weighted per track (Everyday, Rare and lovely). |
| Sense IDs | `tools/migrate_ids.py` → `data/aliases.json` | Entry slug ↔ sense ID. The app keeps slugs; the planner and scorer use sense IDs. Never changed once given. |
| Content checks | `tools/check_content.py` | Schema v2 fields (etymology, hook, related, respell), lengths, plain-word meanings, headword in examples, and no text copied from WordNet or Wiktionary (60% trigram limit). |
| Sources manifest | `data/sources.json` | Every dataset, its licence and citation, for the attribution page. |
| Nightly job | `.github/workflows/nightly.yml` | Rebuilds scores and the index, runs every test, commits the result; on Sundays refetches the sources and rebuilds the sense bank. |
| Word list (built) | `words.json` | Made by `python3 tools/build.py`: checks fields and American spelling, adds word-family frequency (`fz`) and band (1 common … 7 rare). |
| Level test bank | `data/calibration.json` → `calibration.json` | ~155 headwords across 10 bands (−2 to 7: A1 words up to rare words natives know), plus made-up words (checked ≥3 letters from any of the 250,000 most common English words). |
| CEFR scale | `tools/cefr.py` → `data/cefr.json` → `words.json` `scale` | Where each CEFR level (A1–C2) and an average native speaker sit on the level scale, from the CEFR-J Wordlist 1.5 (Tono Laboratory, TUFS), the Octanove Vocabulary Profile C1/C2 (CC BY-SA 4.0) and Brysbaert et al. (2016). Only the numbers are stored. |
| Shared logic | `assets/pick.js` | Used by the page **and** the service worker: the adaptive 20-card test, the level → daily-word window, the daily pick, rating drift, IndexedDB. |
| App | `index.html`, `assets/app.js`, `assets/style.css` | Level test (swipe), Today, Review (3/10/30 days), Saved, Archive, Settings. Level and history in IndexedDB; favourites and ratings in localStorage (`wotd:` keys). |
| Profile sync | `assets/sync.js`, `/p/<code>` on the alert service | One profile per profile code: level, word history, favourites, ratings, "used it", review day, requests, skips, variety. Every device that enters the code shares it live (each thing merges on its own; the later change wins), and the Aptly Home Screen widget reads it. `node tools/tests/sync.test.js`. |
| Offline + alert display | `sw.js` | Caches the app. On the daily push it works out *your* word with `pick.js` and shows it, then sends a delivery receipt. |
| Alert service | `push/worker.js`, `push/wrangler.toml` | Cloudflare Worker `wotd-alerts`, separate from the ChE Mētis one. Sends the day's word at 09:30 UTC, stores ratings and the synced profiles. |
| Deploy | `.github/workflows/deploy-alerts.yml` | Deploys the worker on changes to `push/`; first run creates the push keys and writes `push/deployed.json`. |
| Status | `.github/workflows/alerts-status.yml` | Run by hand: subscribers, last day sent, receipts, ratings per entry. |

## How the daily word is chosen

- **Level test (20 cards, adaptive).** Right = I use it, up = I know it but don't use it, left = I don't know it. "Use" moves the next card rarer, "don't know" more common, "know" keeps the band, so most cards land near your edge. Steps are two bands until the answers first turn round (within the 4 warm-up cards), then one band, so a beginner reaches the A1–A2 bands and a native speaker the rarest band in time. The edge is the average band after the warm-up; each made-up word claimed moves it half a band toward common words. On 9,000 simulated people from beginners (−1.5) to native speakers (6.5) the estimate lands within ±0.5 band 87–99 % of the time (`node tools/tests/pick.test.js`).
- **What the level means (CEFR).** Bands line up with the CEFR word lists: the middle of the A1 words sits at about −1.3, A2 −0.1, B1 0.9, B2 1.9, C1 3.1, C2 4.2; bands 5–7 are rarer than the C2 lists. You reach a level when you recognise 80 % of its words (under the reader model the test assumes): A1 at −0.5, A2 0.7, B1 1.5, B2 2.7, C1 4.1, C2 5.3; an average 20-year-old native speaker is at about 7.0 (42,000 lemmas, Brysbaert et al. 2016, placed with Open English WordNet). The app shows the CEFR label, progress to the next level, and an A1 → Native bar; the internal number is not shown.
- **Your level** is a number (θ, −2 to 7) with an uncertainty (σ). The test sets it; every first rating of a word nudges it, Kalman-style: "too easy" can only raise it, "too obscure" only lower it, "just right" pulls it toward that word; one rating moves it at most 0.3 steps. On simulated readers whose test was a full step off, it settles within ~0.2 steps after ~30 ratings when enough words exist near the level, with "just right" ~82 % of the time (the ceiling is ~85 % because picks are deliberately spread).
- **Daily pick ("carefully random").** Every unseen entry for your variety of English gets a weight that falls off with its distance from your delivery point (θ + 0.5), ×4 for "know it, don't use it" words; words you asked for come first. One is drawn with a generator seeded by the date, so the page and the 12:30 alert always draw the same word. Every fourth day is a phrase. Skipped words and words you use never come back; everything else returns only after all have been shown.
- **American or British** (Settings): spelling, IPA, voice, real-video links (YouGlish) and examples follow your choice, and phrases tagged for the other variety are left out.
- **Before the test** (or if skipped): list order, `entries[(day - 1) mod count]`, day 1 = `START` in `tools/build.py` (2026-12-10, Riyadh).
- The alert service only wakes the phone at 12:30 Riyadh; it also stores the test result (`POST /profile`, no name or device id in `/status`) so new batches can be written for your level.

## Daily top-up

A scheduled task runs every evening (Riyadh) and follows [`docs/REFILL.md`](docs/REFILL.md): requested words first, then any level band with under three weeks of words (21 words, 6 phrases), then the bands readers are at (`GET /levels` on the alert service: counts only). Candidates come from `data/bank.json` (~29,500 words, bands 1–7, best first). Every phone picks from the same written entries by its own level, so the writing grows with the number of levels, not of readers. It commits only data files. [`docs/WRITER.md`](docs/WRITER.md) is the writing and fact-check brief; "Scaling up later" in REFILL.md covers the Claude API writer, pooled requests and splitting the index.

## Adding a batch of words by hand

1. Append entries to `data/entries.json` (same fields as the others; every entry is fact-checked before it goes in).
2. `pip install wordfreq && python3 tools/build.py`
3. Commit `data/entries.json`, `words.json` and `entries/`. Never reorder or remove past entries: that would change which word belongs to which day.

Word choice: follow [`docs/WRITER.md`](docs/WRITER.md); `python3 tools/refill.py plan` says which bands need words most. The build prints how many words each band holds.

Fonts: EB Garamond (SIL Open Font License, `assets/fonts/OFL-EB-Garamond.txt`).

## Profile and sync

The Profile page shows one **profile code** (8 letters and digits). Entering it on another device, or on the welcome screen instead of the level test, takes up that profile; from then on both devices stay in step. An old 5-character seed code is still accepted in the same field. The alert service keeps each profile under `p:<code>` with a level summary (`meta`: level, variety, requests) that `GET /levels` and `GET /reader` read for the daily top-up; `GET /status` shows counts only.
