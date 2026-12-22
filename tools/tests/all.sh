#!/bin/sh
# Every test that needs no browser (about 20 s). Needs Node, and Python with wordfreq and numpy.
# The app itself: python3 tools/tests/app_test.py (needs Playwright with Chromium).
set -e
cd "$(dirname "$0")/../.."
python3 tools/release.py --check
node tools/tests/pick.test.js
node tools/tests/sync.test.js
node tools/tests/worker.test.js
python3 tools/tests/refill_test.py
python3 tools/tests/bank_test.py
