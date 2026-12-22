"""The app in a real browser, against the real alert service code: python3 tools/tests/app_test.py [name ...]
Needs Node and Playwright with Chromium (pip install playwright && playwright install chromium); BROWSER=webkit runs it
in Safari's engine, BROWSER=firefox in Firefox. Nothing here touches the live service: the site and the service both run
on this machine, and any other address is blocked.
Each test is one thing that has gone wrong, or that people rely on."""
import atexit, http.server, json, os, subprocess, sys, threading, time, urllib.parse, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent.parent
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png",
         ".woff2": "font/woff2", ".webmanifest": "application/manifest+json"}


class Site(http.server.BaseHTTPRequestHandler):
    """The repository as GitHub Pages serves it, under /WOTD/. fault: how the site misbehaves for now."""
    fault = {"delay": 0, "down": False, "status": 0}
    replace = {}                       # path -> bytes, to serve something else than the file

    def do_GET(self):
        path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        f = Site.fault
        if f["down"]:
            self.connection.close(); return
        if f["delay"]:
            time.sleep(f["delay"])
        name = path[len("/WOTD/"):] or "index.html"
        file = ROOT / name
        body = Site.replace.get(name)
        ok = path.startswith("/WOTD/") and (body is not None or file.is_file()) and not f["status"]
        try:
            self.send_response(200 if ok else f["status"] or 404)
            self.send_header("Content-Type", TYPES.get(file.suffix, "application/octet-stream") if ok else "text/html")
            self.send_header("Cache-Control", "max-age=600"); self.end_headers()
            self.wfile.write((body if body is not None else file.read_bytes()) if ok else b"<h1>error</h1>")
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *a):
        pass


site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
threading.Thread(target=site.serve_forever, daemon=True).start()
ORIGIN = f"http://127.0.0.1:{site.server_port}"
BASE = ORIGIN + "/WOTD/"
probe = http.server.HTTPServer(("127.0.0.1", 0), Site); PORT = probe.server_port; probe.server_close()
SERVICE = f"http://127.0.0.1:{PORT}"
service = subprocess.Popen(["node", str(ROOT / "tools/tests/service.mjs"), str(PORT), ORIGIN + "/WOTD"], stdout=subprocess.PIPE)
atexit.register(service.terminate)            # also when a test stops the run
service.stdout.readline()
Site.replace["push/deployed.json"] = json.dumps({"worker_url": SERVICE, "vapid_public": json.loads((ROOT / "push/deployed.json").read_text())["vapid_public"]}).encode()


def control(path):
    with urllib.request.urlopen(SERVICE + path) as r:
        return json.loads(r.read())


# a reader with a level and `days` past words, as the app itself would have picked them
READER = """async ({days, prof}) => {
  const W = await (await fetch('words.json')).json(), t = WOTD.riyadhDate(), h = [];
  const p = Object.assign({v: 4, at: '2026-12-02T08:00:00.000Z', edge: 3.6, theta: 3.6, sigma: 0.6, theta0: 3.6, sigma0: 0.6, rated: [], targets: [], targetWords: [], used: [], skipped: [], requests: []}, prof || {});
  for (let i = days; i > 0; i--) { const d = WOTD.addDays(t, -i); h.push({date: d, id: WOTD.pickFor(d, W, p, h, {region: 'us'}), no: days + 1 - i, day: WOTD.dayNumber(W.start, d), theta: 3.6, region: 'us'}); }
  await WOTD.kvSet('profile', p); for (const x of h) await WOTD.historyAdd(x);
  return h.map(x => x.id);
}"""
# a phone that allows notifications and has a push service: headless browsers have neither
PUSH = """(() => {
  let perm = localStorage.getItem('test:perm') || 'default';
  Object.defineProperty(Notification, 'permission', {get: () => perm});
  Notification.requestPermission = async () => { perm = 'granted'; localStorage.setItem('test:perm', perm); return perm; };
  let sub = JSON.parse(localStorage.getItem('test:sub') || 'null');
  const make = s => s && ({endpoint: s, toJSON: () => ({endpoint: s, keys: {p256dh: 'BPk', auth: 'aa'}}), unsubscribe: async () => { sub = null; localStorage.removeItem('test:sub'); return true; }});
  PushManager.prototype.getSubscription = async () => make(sub);
  PushManager.prototype.subscribe = async () => { sub = 'https://web.push.apple.com/' + Math.random(); localStorage.setItem('test:sub', JSON.stringify(sub)); return make(sub); };
})()"""


class Phone:
    """One device: its own storage, the app open in it."""
    def __init__(self, browser, sw=False, push=False, **kw):
        self.ctx = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="allow" if sw else "block", **kw)
        self.ctx.route(lambda u: not u.startswith("http://127.0.0.1"), lambda r: r.abort())
        self.errors = []
        self.page = self.ctx.new_page()
        # Safari's engine also reports a request that a reload cut off, as "... due to access control checks."
        self.page.on("pageerror", lambda e: None if "due to access control checks" in str(e) else self.errors.append(str(e)))
        if push:
            self.ctx.add_init_script(PUSH)
        elif sw:                       # Playwright's Safari engine has no push service, and freezes when asked for a subscription
            self.ctx.add_init_script("if (window.PushManager) PushManager.prototype.getSubscription = async () => null")

    def go(self, hash_, wait=".page-title, .headword"):
        self.page.goto(BASE + "#/" + hash_)
        self.page.wait_for_selector(wait); self.page.wait_for_timeout(250)

    def reader(self, days=12, prof=None, settle=True):
        self.go("profile"); ids = self.page.evaluate(READER, {"days": days, "prof": prof})
        self.page.reload(); self.page.wait_for_selector(".page-title")
        if settle:
            self.synced()
        return ids

    def synced(self):
        """Wait until this device has nothing left to send."""
        self.page.wait_for_timeout(1300)
        for _ in range(40):
            if self.page.evaluate("""async () => { const X = AptlySync, b = JSON.parse(localStorage.getItem('wotd:syncBase') || 'null'); return !!(b && b.synced && !(b.resend || []).length); }"""):
                self.page.wait_for_timeout(1700); return
            self.page.wait_for_timeout(250)
        raise AssertionError("this device never synced")

    def back_from_background(self):
        self.page.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); self.page.wait_for_timeout(900)

    def kv(self, k):
        return self.page.evaluate("k => WOTD.kvGet(k)", k)

    def local(self, k):
        return json.loads(self.page.evaluate("k => localStorage.getItem('wotd:' + k)", k) or "null")

    def history(self):
        return self.page.evaluate("WOTD.historyAll()")

    def text(self, sel):
        return self.page.inner_text(sel).replace("\n", " ")

    def close(self):
        assert not self.errors, self.errors
        self.ctx.close()


def join(phone, code):
    phone.go("level"); phone.page.fill("#code-import-in", code); phone.page.click("#code-import button")
    phone.page.wait_for_selector(".toast.show"); phone.page.wait_for_timeout(600)


# ---------------------------------------------------------------- the tests
def first_visit_and_level_test(b):
    p = Phone(b); p.go("today")
    assert p.page.locator(".nudge-test").count() == 1 and p.page.inner_text("h1")
    p.go("level"); p.page.click("[data-test=start]")
    for i in range(20):
        p.page.wait_for_function("n => document.getElementById('deck-count').textContent.startsWith('Card ' + n + ' ')", arg=i + 1)
        p.page.wait_for_timeout(30); p.page.click("[data-ans=" + ("use" if i % 3 else "unknown") + "]")
    p.page.wait_for_selector(".lvl-code"); assert p.kv("profile")["theta"] is not None
    # quitting while the last card is still moving
    p.go("today"); p.go("level"); p.page.click("[data-test=start]")
    p.page.evaluate("() => { document.querySelector('[data-ans=know]').click(); document.querySelector('[data-test=quit]').click(); }")
    p.page.wait_for_timeout(500); p.close()


def odd_addresses(b):
    p = Phone(b); p.reader(3, settle=False)
    for h in ("w/%E0%A4%A", "w/no-such-word", "nonsense", "archive", "settings"):
        p.page.goto("about:blank"); p.go(h)
        assert p.page.locator("h1").count() == 1, h
    assert p.page.evaluate("location.hash") == "#/profile"
    p.close()


def back_goes_where_you_came_from(b):
    p = Phone(b); ids = p.reader(12, settle=False); p.go("library/archive")
    term = p.page.evaluate("id => fetch('entries/' + id + '.json').then(r => r.json()).then(e => e.term)", ids[2])
    p.page.fill("#q", term); p.page.click("#arch li:not([hidden]) a"); p.page.wait_for_selector(".headword")
    assert p.page.get_attribute(".tabs a[aria-current]", "data-tab") == "library"
    linked = p.page.evaluate("""async () => { const W = await (await fetch('words.json')).json(), by = {}; W.entries.forEach(e => by[e.term.toLowerCase()] = e.id);
      for (const e of W.entries) { const f = await (await fetch('entries/' + e.id + '.json')).json(); for (const r of f.related || []) if (by[r.w.toLowerCase()] && by[r.w.toLowerCase()] !== e.id) return e.id; } }""")
    p.page.evaluate("id => { location.hash = '#/w/' + id }", linked); p.page.wait_for_selector(".related a")
    here = p.text("h1"); p.page.click(".related a"); p.page.wait_for_function("t => document.querySelector('h1').innerText !== t", arg=here)
    p.page.click(".back"); p.page.wait_for_function("t => document.querySelector('h1').innerText === t", arg=here)      # the word before, not the Library
    p.page.click(".back"); p.page.wait_for_timeout(300); p.page.click(".back"); p.page.wait_for_selector("#q")
    assert p.page.input_value("#q") == term and p.page.locator("#arch li:not([hidden])").count() == 1, "the search is still there"
    # a word opened from a link of its own (no page behind it) goes to the Library
    p.page.goto("about:blank"); q = Phone(b); q.go("w/" + ids[0]); q.page.click(".back"); q.page.wait_for_selector("#lib-tabs"); q.close(); p.close()


def a_slow_page_does_not_cover_the_next(b):
    p = Phone(b); p.reader(12, settle=False); p.go("profile"); Site.fault["delay"] = 1
    p.page.evaluate("() => { location.hash = '#/review'; setTimeout(() => { location.hash = '#/library'; }, 50); }")
    p.page.wait_for_selector("#lib-tabs"); p.page.wait_for_timeout(3000)
    assert p.page.inner_text("h1") == "Library"; p.close()


def returning_keeps_your_place(b):
    p = Phone(b); p.reader(12); p.go("review"); p.synced()
    p.page.locator("[data-reveal]").first.click(); p.page.evaluate("window.scrollTo(0, 200)"); p.page.wait_for_timeout(100)
    p.back_from_background()
    assert p.page.locator(".back-side:not([hidden])").count() == 1 and p.page.evaluate("scrollY") == 200, "an open card and the place are kept"
    p.go("profile"); p.page.fill("#addw-in", "perfunct"); p.back_from_background(); assert p.page.input_value("#addw-in") == "perfunct"
    p.close()


def review_remembers_answers(b):
    p = Phone(b); ids = p.reader(12); p.go("review")
    cards = p.page.locator(".card[data-card]"); assert cards.count() == 3
    first, second = cards.nth(0).get_attribute("data-card"), cards.nth(1).get_attribute("data-card")
    assert first == ids[0], "the word that has waited longest comes first"
    for card, knew in ((0, "1"), (1, "0")):
        cards.nth(card).locator("[data-reveal]").click(); cards.nth(card).locator(f"[data-recall='{knew}']").click()
    assert "in 10 days" in cards.nth(0).inner_text() and "in 2 days" in cards.nth(1).inner_text()
    quiz = p.page.locator(".quiz").first; word = quiz.get_attribute("data-q")
    assert word not in (first, second); quiz.locator("[data-ok='0']").first.click()
    assert "in 2 days" in quiz.inner_text()
    p.page.locator(".card[data-card] a").first.click(); p.page.wait_for_selector(".headword"); p.page.click(".back"); p.page.wait_for_selector(".quiz")
    assert p.page.locator(".card[data-card]").count() == 3 and p.page.locator(".recall-note").count() == 3, "answers are still there after a visit to a word"
    rev = p.local("rev"); assert rev[first]["n"] == 1 and rev[second]["n"] == 0 and rev[word]["ok"] == 0
    p.synced(); q = Phone(b); join(q, p.kv("code")); assert q.local("rev") == rev, "and on another device"
    q.close(); p.close()


def ratings_and_skips_reach_other_devices(b):
    p = Phone(b); ids = p.reader(12); p.go("w/" + ids[3]); p.page.click("[data-skip]"); p.page.click("[data-skipwhy=know]"); p.page.wait_for_timeout(300)
    level = p.kv("profile")["theta"]; assert level > 3.6
    p.go("w/" + ids[4]); p.page.click("[data-rate=obscure]"); p.page.click(".star"); p.synced(); level = p.kv("profile")["theta"]
    q = Phone(b); join(q, p.kv("code")); got = q.kv("profile")
    assert got["theta"] == level and got["skipped"] == [ids[3]] and q.local("favs") == [ids[4]], got
    assert [h["id"] for h in q.history()][:12] == ids
    q.close(); p.close()


def lost_or_old_copy_at_the_service(b):
    p = Phone(b); ids = p.reader(12); p.go("w/candid"); p.page.click(".star"); p.synced(); code = p.kv("code")
    control("/__del?p:" + code); p.page.reload(); p.page.wait_for_selector(".headword"); p.synced()
    assert len(p.history()) >= 12 and p.local("favs") == ["candid"] and p.kv("profile")["theta"] == 3.6, "the phone keeps everything"
    assert "f:candid" in control("/__dump")["p:" + code], "and the service has it back"
    p.go("w/tenuous"); p.page.click(".star"); p.synced(); control("/__stale?1"); p.go("w/leeway"); p.page.click(".star"); p.page.wait_for_timeout(2500); control("/__stale?0")
    assert p.local("favs") == ["candid", "tenuous", "leeway"], p.local("favs"); p.synced()
    assert all("f:" + w in control("/__dump")["p:" + code] for w in ("candid", "tenuous", "leeway"))
    # the service is down for a moment: the change goes out by itself afterwards
    control("/__down?1"); p.go("w/tacit"); p.page.click(".star"); p.page.wait_for_timeout(2000); control("/__down?0")
    p.page.wait_for_timeout(9000); assert "f:tacit" in control("/__dump")["p:" + code]
    p.close()


def deleting_the_profile(b):
    p = Phone(b); p.reader(12); code = p.kv("code"); q = Phone(b); join(q, code)
    p.go("profile"); assert p.page.locator("#del-confirm").is_hidden()
    p.page.click("[data-delprofile=ask]"); p.page.click("[data-delprofile=yes]"); p.page.wait_for_selector("[data-synccode]")
    assert "piecemeal" not in control("/__dump")["p:" + code] and p.kv("code") is None and len(p.history()) >= 12
    q.back_from_background(); q.page.wait_for_timeout(1200); assert q.kv("code") is None and len(q.history()) >= 12, "the other device stops too, and keeps its words"
    assert "deleted" in control("/__dump")["p:" + code], "and does not bring it back"
    p.page.click("[data-synccode]"); p.page.wait_for_selector("#profile-code"); p.synced(); assert p.kv("code") not in (None, code)
    q.close(); p.close()


def a_look_around_leaves_nothing(b):
    kept = lambda: [k for k in control("/__dump") if k.startswith("p:")]
    p = Phone(b); p.go("today")
    for h in ("review", "library/archive", "w/candid", "level", "today"):
        p.go(h)
    p.page.wait_for_timeout(1500); p.back_from_background(); p.page.wait_for_timeout(1500); assert kept() == [], "a visit is not registered"
    p.go("profile"); p.synced(); assert len(kept()) == 1 and "Synced" in p.text("#sync-status"), "the code that Profile shows works elsewhere"
    p.close(); control("/__clear")
    for act in ("p.go('today'); p.page.click('.star')", "p.go('today'); p.page.click('[data-rate=easy]')", "p.go('today'); p.page.click('[data-used]')"):
        p = Phone(b); exec(act); p.synced(); assert len(kept()) == 1, act; p.close(); control("/__clear")
    # on the second day too
    p = Phone(b); p.go("today"); p.page.evaluate("WOTD.historyAdd({date: WOTD.addDays(WOTD.riyadhDate(), -1), id: 'candid', no: 1, day: 1, theta: 3.6, region: 'us'})")
    p.page.reload(); p.page.wait_for_selector(".headword"); p.synced(); assert len(kept()) == 1; p.close()


def codes(b):
    p = Phone(b); p.reader(12); p.go("profile")
    p.page.fill("#code-import-in", "HELLO"); p.page.click("#code-import button"); p.page.wait_for_timeout(300)
    assert "not valid" in p.text("#toast") and p.kv("profile")["theta"] == 3.6
    p.page.fill("#code-import-in", "0Y006"); p.page.click("#code-import button"); p.page.wait_for_timeout(500)
    assert p.kv("profile")["theta"] == 3.4; p.go("today"); assert "undefined" not in p.text("#view") and "No. 13" in p.page.text_content(".kicker")
    p.close()


def asking_for_words(b):
    p = Phone(b); p.reader(12, {"skipped": ["tenuous"]}); p.go("profile")
    uk = p.page.evaluate("fetch('words.json').then(r => r.json()).then(W => W.entries.find(e => e.region === 'uk'))")
    nxt = """async () => { const W = await (await fetch('words.json')).json(), p = await WOTD.kvGet('profile'), h = await WOTD.historyAll(); return WOTD.pickFor(WOTD.addDays(WOTD.riyadhDate(), 1), W, p, h, {region: 'us'}); }"""
    p.page.fill("#addw-in", "tenuous"); p.page.click("#addw button"); p.page.wait_for_selector(".reqs"); assert p.page.evaluate(nxt) == "tenuous", "asking takes back a skip"
    p.page.click("[data-unreq]"); p.page.wait_for_selector(".reqs", state="detached")
    p.page.fill("#addw-in", uk["term"]); p.page.click("#addw button"); p.page.wait_for_selector(".reqs"); assert p.page.evaluate(nxt) == uk["id"], "a British phrase asked for by an American reader"
    p.page.fill("#addw-in", "hedge one’s bets"); p.page.click("#addw button"); p.page.wait_for_function("document.querySelectorAll('.reqs li').length === 2")
    p.close()


def small_things(b):
    p = Phone(b); p.go("today"); word = p.text("h1"); p.go("review")
    assert word in p.text("#coming") and "in 3 days" in p.text("#coming"), "from the first day, Review shows what is coming"
    p.go("w/a-tall-order"); assert "a tall order" not in [x.strip() for x in p.page.locator(".pairs li").all_inner_texts()], "a phrase is not its own collocation"
    p.reader(12); p.go("today"); p.page.click("[data-skip]"); assert p.page.get_attribute("[data-skip]", "aria-expanded") == "true"
    p.page.keyboard.press("Escape"); assert p.page.locator(".skip-menu").count() == 0 and p.page.evaluate("document.activeElement.dataset.skip"), "Escape closes the menu"
    p.page.click("[data-skip]"); p.page.click("h1"); assert p.page.locator(".skip-menu").count() == 0
    p.go("review"); q = p.page.locator(".quiz").first; gone = q.locator(".gap").get_attribute("data-gone"); q.locator("[data-ok='1']").click()
    full = p.page.evaluate("id => fetch('entries/' + id + '.json').then(r => r.json())", q.get_attribute("data-q"))
    typed = lambda t: t.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    assert q.locator(".gap").inner_text() == gone and typed(q.locator(".qs").inner_text()) in (full["write"], full["speak"]), "the sentence is whole again"
    assert p.page.evaluate("document.activeElement.className") == "recall-note"
    # an iPhone types a curly apostrophe, and the page prints one
    p.page.evaluate("WOTD.historyAdd({date: '2026-12-01', id: 'hedge-ones-bets', no: 1, day: 1, theta: 3.6, region: 'us'})"); p.page.reload(); p.go("library/archive")
    for typed_as in ("one\u2019s bets", "one's bets"):
        p.page.fill("#q", typed_as); assert p.page.locator("#arch li:visible .t").all_inner_texts() == ["hedge one\u2019s bets"], typed_as
    assert "'" not in p.text("#arch")
    # another device changes something while a note is open on this one
    p.synced(); other = Phone(b); join(other, p.kv("code")); p.go("profile"); p.page.click("details.more summary")
    other.go("w/candid"); other.page.click(".star"); other.synced(); p.back_from_background(); p.page.wait_for_timeout(1200)
    assert "1 saved" in p.text(".lede") and p.page.evaluate("document.querySelector('details.more').open"), "the page is up to date and the note still open"
    other.close(); p.close()


def daily_alert(b):
    p = Phone(b, sw=True, push=True); p.reader(3, settle=False); p.go("today"); p.page.wait_for_selector(".alert-line")
    p.page.click("[data-bell]"); p.page.wait_for_selector("#bell.on"); assert p.page.locator(".alert-line").count() == 0
    assert sum(k.startswith("sub:") for k in control("/__dump")) == 1
    # the phone dropped its address: a new one is asked for quietly
    p.page.evaluate("localStorage.removeItem('test:sub')"); p.page.reload(); p.page.wait_for_selector(".headword"); p.page.wait_for_timeout(1200)
    assert p.page.evaluate("document.getElementById('bell').className") == "bell on"
    p.page.click("#bell"); p.page.click("[data-a=off]"); p.page.wait_for_selector("#bell.off"); p.page.reload(); p.page.wait_for_selector(".alert-line")
    assert p.page.evaluate("document.getElementById('bell').className") == "bell off", "turned off stays off"
    p.page.click("[data-bellno]"); p.page.reload(); p.page.wait_for_selector(".headword"); p.page.wait_for_timeout(1000); assert p.page.locator(".alert-line").count() == 0
    p.close()


def offline_and_weak_signal(b):
    p = Phone(b, sw=True); ids = p.reader(5, settle=False); p.page.evaluate("navigator.serviceWorker.ready"); p.page.wait_for_timeout(800); p.page.reload()
    p.go("w/" + ids[0]); assert p.page.locator(".ex").count() == 2
    f = Site.fault
    f["down"] = True; p.page.reload(); p.page.wait_for_selector(".ex"); assert p.page.locator(".ex").count() == 2, "an opened word reads offline"
    f["down"] = False; f["status"] = 503; p.page.reload(); p.page.wait_for_selector(".ex"); f["status"] = 0
    f["delay"] = 9; t = time.time(); p.page.reload(); p.page.wait_for_selector(".ex", timeout=20000); took = time.time() - t; f["delay"] = 0
    assert took < 13, f"a weak signal shows the saved copy instead of waiting ({took:.0f} s)"
    # a new version of the app keeps the words you have opened
    p.page.wait_for_timeout(9500); sw = (ROOT / "sw.js").read_text(encoding="utf-8")
    now = sw.split("const CACHE = 'wotd-v")[1].split("'")[0]; Site.replace["sw.js"] = sw.replace(f"'wotd-v{now}'", "'wotd-v999'").encode()
    p.page.evaluate("navigator.serviceWorker.getRegistration().then(r => r.update())"); p.page.wait_for_timeout(2500); del Site.replace["sw.js"]
    names = p.page.evaluate("caches.keys()"); assert "wotd-v999" in names and f"wotd-v{now}" not in names, names
    f["down"] = True; p.page.reload(); p.page.wait_for_selector(".ex"); assert p.page.locator(".ex").count() == 2; f["down"] = False
    p.close()


def database_connection_lost(b):
    p = Phone(b); p.reader(3, settle=False); p.go("today"); p.page.evaluate("WOTD.openDb().then(db => db.close())")
    assert p.kv("profile")["theta"] == 3.6; p.page.evaluate("WOTD.openDb().then(db => db.close())"); p.back_from_background(); p.go("library/archive")
    assert p.page.locator("#arch li").count() == 4; p.close()


def every_page_is_accessible(b):
    axe = next((x for x in (ROOT / "node_modules/axe-core/axe.min.js", Path("/tmp/axe/node_modules/axe-core/axe.min.js")) if x.exists()), None)
    if not axe:
        print("  (axe-core not installed: skipped)"); return
    for scheme in ("light", "dark"):
        p = Phone(b, color_scheme=scheme); ids = p.reader(12, {"requests": [{"term": "zeal", "at": "2026-12-20"}]}, settle=False)
        p.page.evaluate("ids => localStorage.setItem('wotd:favs', JSON.stringify(ids))", ids[:2])
        for h in ("today", "w/" + ids[1], "review", "library/saved", "library/archive", "profile", "level"):
            p.go(h); p.page.wait_for_timeout(500); p.page.evaluate(axe.read_text(encoding="utf-8"))
            bad = p.page.evaluate("axe.run().then(r => r.violations.filter(v => ['serious', 'critical'].includes(v.impact)).map(v => [v.id, v.nodes.length, v.nodes[0].target.join(' '), (v.nodes[0].any[0] || {}).message]))")
            assert not bad, (scheme, h, bad)
        p.close()


TESTS = [first_visit_and_level_test, odd_addresses, back_goes_where_you_came_from, a_slow_page_does_not_cover_the_next, returning_keeps_your_place, review_remembers_answers,
         ratings_and_skips_reach_other_devices, lost_or_old_copy_at_the_service, deleting_the_profile, a_look_around_leaves_nothing, codes, asking_for_words, small_things, daily_alert,
         offline_and_weak_signal, database_connection_lost, every_page_is_accessible]

if __name__ == "__main__":
    want = sys.argv[1:]; failed = []
    with sync_playwright() as pw:
        browser = getattr(pw, os.environ.get("BROWSER", "chromium")).launch()
        for t in TESTS:
            if want and t.__name__ not in want:
                continue
            control("/__clear"); Site.fault.update(delay=0, down=False, status=0); start = time.time()
            try:
                t(browser); print(f"ok    {t.__name__} ({time.time() - start:.0f} s)", flush=True)
            except Exception as e:
                failed.append(t.__name__); print(f"FAIL  {t.__name__}: {type(e).__name__}: {str(e)[:900]}", flush=True)
                if want:
                    raise
        browser.close()
    site.shutdown()
    print("app in the browser: " + (f"{len(failed)} failed: {', '.join(failed)}" if failed else "all OK"))
    sys.exit(1 if failed else 0)
