# Aptly

One well-chosen English word or phrase a day, picked for your level, for use in writing and speech. Free, no account, no ads.

**https://almalkifh.github.io/WOTD/**

On an iPhone, open it in Safari, tap Share, then Add to Home Screen, and turn on the daily alert with the bell.

## What it does

- **Today.** A word or phrase near the edge of what you know: meaning, pronunciation, an example for writing and one for speech, what it goes with, what it gets confused with, where it comes from, and a way to use it today.
- **Your level.** A 20-swipe test places you on the CEFR scale (A1 to C2, then the native-speaker range). Rating words tunes it.
- **Review.** Words come back until you know them for good.
- **Library.** Saved words and everything you have had, with search.
- **American or British English**: spelling, pronunciation, voice and phrases.
- **Works offline**, sends one alert a day, and keeps several devices in step through a profile code.

## How the daily word is chosen

- **The level test** is adaptive: "I use it" moves the next card rarer, "I don't know it" more common, so most cards land near your edge. Two of the 20 are made-up words, and claiming to know one lowers the result. On 9,000 simulated people it lands within half a step of the true level 87–99 % of the time.
- **The scale.** A word's place is its word-family frequency, in steps of 0.4 Zipf (each step is 2.5 times rarer). You reach a CEFR level when you would recognise 80 % of its words: A1 at −0.5, A2 0.7, B1 1.5, B2 2.7, C1 4.1, C2 5.3, an average native speaker about 7 (`tools/cefr.py`).
- **Your level** is a number θ with an uncertainty σ. Each rating nudges it, less as it settles: "too easy" can only raise it, "too obscure" only lower it, and one rating moves it at most 0.3 steps.
- **The daily pick.** Every word you haven't had gets a weight that falls off with its distance from θ + 0.5. One is drawn with a random generator seeded by the date, so the page and the alert always name the same word. Words you asked for come first, and every fourth day is a phrase. Words you skipped or already use never come.
- **Before the test**, words come in list order.

## Review

A word first comes back 3 days after its day. Each time you know it the wait grows, to 10 days and then 30; knowing it after 30 days counts as learned. If you don't, it comes back in 2 days and starts again. A day shows up to three cards and three fill-the-gap questions, the most overdue words first, so a missed day loses nothing.

## Where things are

| Part | Files |
| --- | --- |
| The app | `index.html`, `assets/app.js`, `assets/style.css` |
| Level, daily pick, review schedule, storage | `assets/pick.js`, shared by the page and the service worker |
| Offline use and showing the alert | `sw.js` |
| Profile sync | `assets/sync.js` |
| Alert and profile service (Cloudflare Worker) | `push/worker.js`, `push/wrangler.toml` |
| Written entries, the source | `data/entries.json` |
| Written entries, as served | `words.json` (a small index), `entries/<id>.json` (one file per word) |
| Building and checking entries | `tools/build.py`, `tools/check_content.py` |
| Choosing what to write next | `tools/refill.py`, `docs/REFILL.md`, `docs/WRITER.md` |
| Candidate words | `data/bank.json` (29,500 words), `data/senses.jsonl.gz` (73,000 word senses) |
| Difficulty and worthiness of each sense | `tools/difficulty.py`, `tools/score.py`, `data/tracks.json` |
| American and British versions | `tools/region.py`, `data/us_uk.json` |
| Level test words | `data/calibration.json` |

`localStorage` keys start with `wotd:`, the database and caches are named `wotd…`, and the worker is `wotd-alerts`: the app's first name. They stay, because changing them would lose readers' data.

## New words

A scheduled Claude session follows [`docs/REFILL.md`](docs/REFILL.md): it reads which levels readers are at, plans what is missing (requested words first), writes entries to the brief in [`docs/WRITER.md`](docs/WRITER.md), has a second agent fact-check them, and merges them. Phones all pick from the same list by their own level, so the writing grows with the number of levels, not of readers.

By hand: add entries to `data/entries.json`, run `python3 tools/build.py` (needs `pip install wordfreq wn numpy`), and commit `data/`, `words.json` and `entries/`. Never reorder or remove entries.

## Profile and sync

Each device has a profile code (8 letters and digits). Enter it on another device, or on the welcome screen, and both share one profile: level, words, reviews, favourites, ratings, requests. Each thing merges on its own and the later change wins; what one device knows and the service lacks is sent again, never dropped. The profile is stored under its code with no name attached. "Delete from the service" in Profile removes it for every device; the words stay on the phone.

Anyone can read `GET /levels` (readers per level) and `GET /reader` (the last active reader's level, and requested words) on the service; both leave out codes and histories. They tell the planner what to write.

## Changing it

1. Make the change and run the tests: `sh tools/tests/all.sh`, then `python3 tools/tests/app_test.py` for the app in a browser (`BROWSER=webkit` for Safari's engine). All of it also runs on every push.
2. If anything in `index.html`, `sw.js` or `assets/` changed, run `python3 tools/release.py`: phones only take new files under a new version number.
3. Push to `main`. GitHub Pages publishes the app in a few minutes; a change in `push/` also deploys the worker. When the app needs something new from the worker, push the worker first.

| Workflow | What it does |
| --- | --- |
| `test.yml` | All tests, on every push and pull request |
| `nightly.yml` | Rebuilds the index, tests, and commits what changed; once a month also rebuilds the sense bank from fresh data |
| `deploy-alerts.yml` | Deploys the worker when `push/` changes; its first run creates the push keys and writes `push/deployed.json` |
| `alerts-status.yml` | By hand: subscribers, last alert, receipts, ratings |

## Sources

Built on open data: Open English WordNet, Wiktionary, wordfreq, word prevalence and age-of-acquisition norms, the CEFR-J and Octanove word lists, and others. Each one's licence and citation is in [`data/sources.json`](data/sources.json) and in the app under Profile. Entries are written for Aptly; no text is copied from the sources, and the build checks for it. The font is EB Garamond (SIL Open Font License, `assets/fonts/OFL-EB-Garamond.txt`).
