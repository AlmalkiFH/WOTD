// The real alert service (push/worker.js) on localhost with an in-memory store, for the browser tests (app_test.py).
// node tools/tests/service.mjs <port> <site url>. Test controls: /__dump, /__clear, /__del?<key>, /__stale?1|0 (reads
// answer from before the last write, as Cloudflare KV can for a minute), /__down?1|0.
import http from 'node:http';
import worker from '../../push/worker.js';
const port = +process.argv[2], kv = new Map(), old = new Map();
let stale = false, down = false;
const at = k => (stale && old.has(k) ? old.get(k) : kv.get(k));
const SUBS = {
  get: async (k, t) => { const x = at(k); return x ? (t === 'json' ? JSON.parse(x.v) : x.v) : null; },
  getWithMetadata: async k => { const x = at(k); return { value: x ? x.v : null, metadata: (x && x.m) || null }; },
  put: async (k, v, o) => { if (kv.has(k)) old.set(k, kv.get(k)); kv.set(k, { v, m: o && o.metadata }); },
  delete: async k => { kv.delete(k); old.delete(k); },
  list: async ({ prefix }) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name, metadata: kv.get(name).m })), list_complete: true }),
};
http.createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  const [path, q] = req.url.split('?'), say = x => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
  if (path === '/__dump') return say(Object.fromEntries([...kv].map(([k, x]) => [k, x.v])));
  if (path === '/__clear') { kv.clear(); old.clear(); stale = down = false; return say(1); }
  if (path === '/__del') { kv.delete(decodeURIComponent(q)); old.delete(decodeURIComponent(q)); return say(1); }
  if (path === '/__stale') { stale = q === '1'; return say(1); }
  if (path === '/__down') { down = q === '1'; return say(1); }
  if (down) { req.socket.destroy(); return; }
  const r = await worker.fetch(new Request('https://service' + req.url, { method: req.method, headers: { 'Content-Type': 'application/json' }, body: req.method === 'POST' ? Buffer.concat(parts) : undefined }),
    { SITE: process.argv[3], SUBS });
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, '127.0.0.1', () => console.log('ready'));
