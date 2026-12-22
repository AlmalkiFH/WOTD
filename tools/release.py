#!/usr/bin/env python3
"""Give the app a new version number, everywhere it appears.

Phones keep the app's files under their version (?v=25, cache wotd-v25), so a change to index.html, sw.js or anything in
assets/ reaches them only with a new number. Run this once per release, then commit.

  python3 tools/release.py           next number, today's date
  python3 tools/release.py --check   say whether every place agrees (part of tools/tests/all.sh)
"""
import datetime, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = {"index.html": r"\?v=(\d+)", "sw.js": r"\?v=(\d+)|'wotd-v(\d+)'", "assets/app.js": r"var VERSION = '(\d+) · "}


def found():
    out = {}
    for name, rx in FILES.items():
        text = (ROOT / name).read_text(encoding="utf-8")
        out[name] = [int(next(g for g in m.groups() if g)) for m in re.finditer(rx, text)]
    return out


def main():
    now = found()
    numbers = {n for ns in now.values() for n in ns}
    if "--check" in sys.argv:
        if len(numbers) != 1 or not all(now.values()):
            sys.exit(f"the version numbers disagree: {now} (run tools/release.py)")
        print(f"version {numbers.pop()} in every file: OK")
        return
    new, day = max(numbers) + 1, datetime.date.today()
    for name in FILES:
        p = ROOT / name
        text = p.read_text(encoding="utf-8")
        text = re.sub(r"\?v=\d+", f"?v={new}", text) if name != "assets/app.js" else text
        text = re.sub(r"'wotd-v\d+'", f"'wotd-v{new}'", text)
        text = re.sub(r"(var VERSION = ')\d+ · [^']*'", rf"\g<1>{new} · {day.day} {day:%b %Y}'", text)
        p.write_text(text, encoding="utf-8")
    print(f"version {new}, {day.day} {day:%b %Y}")


if __name__ == "__main__":
    main()
