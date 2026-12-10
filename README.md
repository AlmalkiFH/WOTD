# WOTD

One well-chosen English word or phrase a day, for active use in writing and speech.
Live at **https://almalkifh.github.io/WOTD/**. Add it to the iPhone Home Screen, then tap the bell for the daily alert (12:30 PM Riyadh).

## How it fits together

| Part | File | What it does |
| --- | --- | --- |
| Word list (source) | `data/entries.json` | One object per day, in order. Edit here. |
| Word list (built) | `words.json` | Made by `python3 tools/build.py`: checks fields and American spelling, adds word frequency, sets day 1. |
| App | `index.html`, `assets/app.js`, `assets/style.css` | Today, Review (3/10/30 days), Saved, Archive. Favourites, sentences and ratings stay on the phone (`wotd:` keys). |
| Offline + alert display | `sw.js` | Caches the app; shows the push alert and sends a delivery receipt. |
| Alert service | `push/worker.js`, `push/wrangler.toml` | Cloudflare Worker `wotd-alerts`, separate from the ChE Mētis one. Sends the day's word at 09:30 UTC, stores ratings. |
| Deploy | `.github/workflows/deploy-alerts.yml` | Deploys the worker on changes to `push/`; first run creates the push keys and writes `push/deployed.json`. |
| Status | `.github/workflows/alerts-status.yml` | Run by hand: subscribers, last day sent, receipts, ratings per entry. |

The day's entry is `entries[(day - 1) mod count]`, where day 1 is `START` in `tools/build.py` (2026-12-10, Riyadh date). The app and the worker use the same rule, so they always agree. After the last entry the list starts again.

## Adding a batch of words

1. Append entries to `data/entries.json` (same fields as the others; every entry is fact-checked before it goes in).
2. `pip install wordfreq && python3 tools/build.py`
3. Commit `data/entries.json` and `words.json`. Never reorder or remove past entries: that would change which word belongs to which day.

Word choice: roughly Zipf 2.5–4.0 on the wordfreq scale (about 0.3 to 10 uses per million words), kept only if a professional native speaker would use it in an email, a meeting or a conversation. About 70 % single words, 30 % phrases.

Fonts: EB Garamond (SIL Open Font License, `assets/fonts/OFL-EB-Garamond.txt`).
