// Serves the site and its clothes to this computer only: http://localhost:8770
// Setting up (setup.js) runs the extractor; the rest only reads. "Drip Route.cmd" starts it; so does: node website/server.js [clothes folder]
process.env.UV_THREADPOOL_SIZE ||= 12; // files read at once
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const PORT = +process.env.PORT || 8770, URL_ = `http://localhost:${PORT}/`, home = path.join(__dirname, '..');
const setup = require('./setup.js');
let clothes = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) || setup.kept() || ['gta6-export', 'clothes-export'].map(n => path.join(home, n)).find(p => fs.existsSync(p)) || path.join(home, 'gta6-export'));
const TYPE = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.csv': 'text/csv; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.glb': 'model/gltf-binary' };
// Another clothes folder, once it is set up
const use = p => { clothes = p; LIST = path.join(p, 'pics', 'index.json'); list = null; kept = {}; };
// What may be asked for: the page's own files, and the parts of the clothes folder the page uses
const SITE = /^(index\.html|setup\.html|viewer\.js|catalog\.js|fonts\/[\w.-]+)$/, PARTS = /^(closet\.json|catalog\.json|rules\.json|spots\.json|pics\/(index\.json|[0-9a-f]{16}\.webp)|(jason|lucia|designs|scalp|cuts|look|poses)(\/.*)?)$/;
// What comes with the site, for a clothes folder that has none of its own: item names, prices and shops, and where each tattoo sits
const OWN = /^(catalog|spots)\.json$/, part = p => { const f = path.join(clothes, p); return OWN.test(p) && !fs.existsSync(f) ? path.join(__dirname, 'data', p) : f; };
const find = p => {
  if (/(^|[\\/])\.\.([\\/]|$)|[\\:\0]/.test(p)) return;
  if (p.startsWith('clothes/')) { const q = p.slice(8); return PARTS.test(q) ? part(q) : undefined; }
  p ||= 'index.html'; return SITE.test(p) ? path.join(__dirname, p) : undefined;
};
// The list of ready pictures (make-pics.js) as the page gets it: id -> name and mark. A picture whose model was changed since is left out, so the page draws it anew
let LIST = path.join(clothes, 'pics', 'index.json'), HOLD = 'private, max-age=31536000, immutable'; // a picture is named after what is on it: it never changes
const ready = async () => {
  const all = JSON.parse(await fs.promises.readFile(LIST, 'utf8')), at = new Map(), out = {};
  const same = p => at.get(p) || at.set(p, (async () => { const f = find('clothes/' + p), s = f && await fs.promises.stat(f).catch(() => 0); return s ? s.size + ':' + Math.floor(s.mtimeMs / 1000) : ''; })()).get(p);
  await Promise.all(Object.entries(all).map(async ([id, [name, mark, ...src]]) => { for (let i = 0; i < src.length; i += 3) if (await same(src[i]) !== src[i + 1] + ':' + src[i + 2]) return; out[id] = name + mark; }));
  return zlib.gzipSync(JSON.stringify(Object.fromEntries(Object.keys(all).filter(id => out[id]).map(id => [id, out[id]]))), { level: 4 });
};
// It looks at every model on the disk, so it is worked out when the site starts, and again after each time it was asked for.
let list, asked = 0; const lately = () => { const old = list; if (!old || Date.now() - asked > 2000) { asked = Date.now(); const fresh = ready(); list = old ? fresh.catch(() => old) : fresh; fresh.catch(() => list = null); } return old || list; };
// All the small files the page starts with, in one: { files: name -> text, dirs: folder -> names, heads: default look -> the names of its meshes }
const SMALL = ['catalog.json', 'rules.json', 'jason/clothes.csv', 'lucia/clothes.csv', 'designs/designs.csv', 'poses/poses.json', 'look/look.json'], DIRS = ['jason/', 'lucia/', 'scalp/jason/', 'scalp/lucia/'], HEADS = ['jason/00_default_look.glb', 'lucia/00_default_look.glb'];
let kept = {}; const closet = async () => {
  const now = (await Promise.all([...SMALL, ...DIRS, ...HEADS].map(p => fs.promises.stat(part(p)).then(s => s.size + ':' + s.mtimeMs, () => '')))).join(); if (kept.now === now) return kept.b;
  const out = { files: {}, dirs: {}, heads: {} }, no = () => {};
  await Promise.all([...SMALL.map(p => fs.promises.readFile(part(p), 'utf8').then(t => out.files[p] = t, no)), ...DIRS.map(p => fs.promises.readdir(path.join(clothes, p)).then(l => out.dirs[p] = l, no)),
    ...HEADS.map(async p => { const h = await fs.promises.open(path.join(clothes, p)); try { const a = Buffer.alloc(20); await h.read(a, 0, 20, 0); const b = Buffer.alloc(a.readUInt32LE(12)); await h.read(b, 0, b.length, 20); out.heads[p] = [...new Set((JSON.parse(b).meshes || []).map(m => (m.name || '').split('/')[0]))].filter(Boolean); } finally { await h.close(); } }).map(p => p.catch(no))]);
  const b = Buffer.from(JSON.stringify(out)); kept = { now, b }; return kept.b;
};
// Faster copies of some files (make-fast.js), on whichever disk: used as long as the file they were made from is the same.
const FAST = process.env.DRIP_FAST || [path.join(process.env.LOCALAPPDATA || home, 'Drip Route', 'fast'), path.join(clothes, 'fast')].find(p => fs.existsSync(path.join(p, 'index.json')));
let fast = {}; try { if (FAST) fast = JSON.parse(fs.readFileSync(path.join(FAST, 'index.json'), 'utf8')); } catch {}
const quick = (file, s) => { const e = fast[path.relative(clothes, file).replaceAll('\\', '/')]; return e && e[1] === s.size && e[2] === Math.floor(s.mtimeMs / 1000) ? [path.join(FAST, e[0]), e[3]] : null; };
// The shelf pictures all in one file, held in memory: a shelf then asks nothing of the disk.
let shelf = null; if (fast['pics/']) fs.readFile(path.join(FAST, 'pics.bin'), (e, b) => { if (!e && b.length === fast['pics/'].size) shelf = b; });
// Text, scripts and models go out gzipped to a browser that takes it: a compressed copy is made when a file is first asked for and kept in memory, the
// longest unused ones making room. Pictures and fonts are compressed already. Models go as they are: on one computer it saves no time.
const WRAP = /\.(html|js|json|csv|txt)$/i, ROOM = 250e6, wraps = new Map(), takes = q => /\bgzip\b(?!\s*;\s*q=0(\.0*)?\s*(,|$))/i.test(q.headers['accept-encoding'] || ''); let held = 0;
const tag = (s, zip) => `"${s.size}-${Math.round(s.mtimeMs)}${zip ? '-gz' : ''}"`;
const wrap = (file, mark) => {
  let w = wraps.get(file); if (w) wraps.delete(file);
  if (w?.mark !== mark) {
    held -= w?.size || 0; const n = w = { mark, size: 0 }; w.b = fs.promises.readFile(file).then(b => new Promise((ok, no) => zlib.gzip(b, { level: 1 }, (e, z) => e ? no(e) : ok(z.length < b.length * .9 ? z : null))));
    w.b.then(z => { if (wraps.get(file) !== n) return; held += n.size = z?.length || 0; for (const [f, o] of wraps) { if (held <= ROOM) break; if (o !== n && o.size) { wraps.delete(f); held -= o.size; } } }, () => wraps.get(file) === n && wraps.delete(file));
  }
  wraps.set(file, w); return w.b;
};
const open = () => process.argv.includes('--open') && require('child_process').exec(`start "" "${URL_}"`);
http.createServer((q, r) => {
  const end = (code, head = {}) => { r.writeHead(code, head); r.end(); };
  if (!/^(GET|HEAD)$/.test(q.method) && !(q.method === 'POST' && q.url.startsWith('/setup/'))) return end(403);
  if (q.headers.host === `127.0.0.1:${PORT}`) return end(302, { location: URL_ }); // one address, so saved looks stay in one place
  if (q.headers.host !== `localhost:${PORT}`) return end(403);
  if (q.url.startsWith('/setup/')) return setup.answer(q, r, URL_, clothes, use);
  let file; try { file = find(decodeURIComponent(q.url.split('?')[0]).slice(1)); } catch {}
  if (!file) return end(404);
  const all = file === LIST ? lately : file === path.join(clothes, 'closet.json') ? closet : null;
  if (all) return all().then(b => {
    let zip = all === lately; if (zip && !takes(q)) { b = zlib.gunzipSync(b); zip = false; }
    const head = { 'cache-control': 'no-cache', vary: 'accept-encoding', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin', etag: `"${require('crypto').createHash('sha1').update(b).digest('hex')}"` };
    if (q.headers['if-none-match'] === head.etag) return end(304, head);
    r.writeHead(200, { ...head, 'content-type': TYPE['.json'], ...(zip ? { 'content-encoding': 'gzip' } : {}), 'content-length': b.length }); r.end(q.method === 'HEAD' ? undefined : b);
  }, () => end(404));
  const pic = shelf && path.dirname(file) === path.dirname(LIST) && fast['pics/'].at[path.basename(file, '.webp')];
  if (pic) { r.writeHead(200, { 'cache-control': HOLD, 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin', 'content-type': TYPE['.webp'], 'content-length': pic[1] }); return r.end(q.method === 'HEAD' ? undefined : shelf.subarray(pic[0], pic[0] + pic[1])); }
  fs.stat(file, (e, s) => {
    if (e) return end(404);
    const head = { 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' };
    if (file.startsWith(clothes)) head['cross-origin-resource-policy'] = 'same-origin'; // the page itself may be looked for by the old one, opened as a file
    if (path.dirname(file) === path.dirname(LIST)) head['cache-control'] = HOLD;
    if (s.isDirectory()) return fs.readdir(file, (e, l) => { if (e) return end(404); r.writeHead(200, { ...head, 'content-type': 'application/json' }); r.end(JSON.stringify(l)); });
    const near = quick(file, s), small = WRAP.test(file) && takes(q) && !q.headers.range; if (WRAP.test(file)) head.vary = 'accept-encoding';
    head.etag = tag(s, small); head['last-modified'] = s.mtime.toUTCString();
    const had = q.headers['if-none-match']; if (had === tag(s) || had === tag(s, 1)) return end(304, { ...head, etag: had });
    // large pieces: the clothes may be on a slow disk
    const type = TYPE[path.extname(file).toLowerCase()] || 'application/octet-stream', send = (file, size, spare) => {
      const f = fs.createReadStream(file, { highWaterMark: 1 << 20 }); r.on('close', () => f.destroy());
      f.on('error', () => spare && !r.headersSent ? spare() : r.destroy());
      f.on('open', () => { r.writeHead(200, { ...head, 'content-type': type, 'content-length': size }); if (q.method === 'HEAD') { r.end(); return f.destroy(); } f.pipe(r); });
    };
    const plain = () => near ? send(near[0], near[1], () => send(file, s.size)) : send(file, s.size); if (!small) return plain();
    wrap(near ? near[0] : file, head.etag).catch(() => null).then(z => { if (r.destroyed) return; if (!z) { head.etag = tag(s); return plain(); } r.writeHead(200, { ...head, 'content-type': type, 'content-encoding': 'gzip', 'content-length': z.length }); r.end(q.method === 'HEAD' ? undefined : z); });
  });
}).on('error', e => { if (e.code !== 'EADDRINUSE') throw e; console.log('Drip Route is already running.'); open(); })
  .listen(PORT, '127.0.0.1', () => {
    lately().catch(() => {}); closet().catch(() => {});
    console.log(`Drip Route is running at ${URL_}\nClose this window to stop it.`);
    open();
  });
