#!/usr/bin/env python3
"""Write today's planned entries with the Claude API instead of a Claude session: the scale-up path.

Same inputs and outputs as the session in docs/REFILL.md step 4: reads refill/plan.json and docs/WRITER.md (the
brief, sent as the instructions), writes refill/incoming.json and refill/rejected.json, then has a second,
separate call fact-check the entries and applies its corrections (saved to refill/factcheck.json). After it:
`python3 tools/refill.py merge` and `node tools/tests/pick.test.js`, as usual.

  pip install anthropic && export ANTHROPIC_API_KEY=...
  python3 tools/write_api.py              # write and check today's plan
  python3 tools/write_api.py --dry-run    # save the request it would send (refill/api_request.json); no API call

Cost guide: roughly 5 cents per entry with Claude Sonnet 5.5 (Dec 2026 prices: $2 / $10 per million input / output
tokens), writing plus checking. The checker has no web access, so keep a weekly human or session spot-check.
"""
import json, os, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REFILL = ROOT / "refill"
MODEL = os.environ.get("WOTD_MODEL", "claude-sonnet-5-5")


def brief():
    return (ROOT / "docs/WRITER.md").read_text(encoding="utf-8")


def examples():
    entries = json.loads((ROOT / "data/entries.json").read_text(encoding="utf-8"))
    return [e for e in entries if e["kind"] == "word"][:3] + [e for e in entries if e["kind"] == "phrase"][:1]


def json_block(text):
    """The JSON object in a reply, with or without a ```json fence."""
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if m:
        return json.loads(m.group(1))
    return json.loads(text[text.index("{"): text.rindex("}") + 1])


def write_request(plan):
    return ("Today's plan (refill/plan.json) is below. Write the entries it asks for, following the brief exactly. "
            "Reply with one JSON object only: {\"entries\": [...], \"rejected\": [candidates you turned down as "
            "unsuitable]}.\n\nExisting entries, for style:\n" + json.dumps(examples(), ensure_ascii=False)
            + "\n\nPlan:\n" + json.dumps(plan, ensure_ascii=False))


def check_request(entries):
    return ("You did not write these entries. Fact-check them as the brief's fact-check section describes. Reply with "
            "one JSON object only: {\"corrections\": [{\"id\", \"field\", \"old\", \"new\", \"reason\", \"source\"}]}; "
            "`field` may be dotted, like confuse.note or uk.meaning.\n\n" + json.dumps(entries, ensure_ascii=False))


def apply(entries, corrections):
    """Set each corrected field (dotted paths allowed) to its new value; returns how many were applied."""
    by, done = {e.get("id"): e for e in entries}, 0
    for c in corrections:
        e, path = by.get(c.get("id")), str(c.get("field", "")).split(".")
        if not e or not path[0] or "new" not in c:
            continue
        obj, steps = e, [int(k) if k.isdigit() else k for k in path]          # pairs.0, related.1.w
        try:
            for k in steps[:-1]:
                obj = obj.setdefault(k, {}) if isinstance(obj, dict) else obj[k]
            obj[steps[-1]] = c["new"]
        except (AttributeError, IndexError, TypeError):
            print(f"correction skipped, no such field: {c.get('id')} {c.get('field')}")
            continue
        done += 1
    return done


def ask(client, system, user, max_tokens):
    # streamed: the SDK refuses a request this long otherwise
    with client.messages.stream(model=MODEL, max_tokens=max_tokens, system=system,
                                messages=[{"role": "user", "content": user}]) as s:
        r = s.get_final_message()
    if r.stop_reason == "max_tokens":
        sys.exit("The answer was cut off: plan fewer entries at a time (tools/refill.py plan --words N).")
    return "".join(getattr(b, "text", "") for b in r.content)


def main(client=None):
    plan = json.loads((REFILL / "plan.json").read_text(encoding="utf-8"))
    system = brief()
    if "--dry-run" in sys.argv:
        (REFILL / "api_request.json").write_text(json.dumps({"model": MODEL, "system": system, "user": write_request(plan)},
                                                            ensure_ascii=False, indent=1))
        print(f"dry run: {len(system)} + {len(write_request(plan))} characters saved to refill/api_request.json")
        return
    if client is None:
        import anthropic
        client = anthropic.Anthropic()
    out = json_block(ask(client, system, write_request(plan), 32000))
    entries, rejected = out.get("entries", []), out.get("rejected", [])
    fc = json_block(ask(client, system, check_request(entries), 16000))
    n = apply(entries, fc.get("corrections", []))
    (REFILL / "incoming.json").write_text(json.dumps(entries, ensure_ascii=False, indent=1), encoding="utf-8")
    (REFILL / "rejected.json").write_text(json.dumps(rejected, ensure_ascii=False), encoding="utf-8")
    (REFILL / "factcheck.json").write_text(json.dumps(fc, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"wrote {len(entries)} entries, applied {n} corrections, turned down {len(rejected)}; next: refill.py merge")


if __name__ == "__main__":
    main()
