// The setup screen's other half: takes the folders the user picks, runs gta6-extract on the game and tells how far it is.
const fs = require('fs'), path = require('path'), os = require('os'), { spawn, execFile } = require('child_process');
const F = fs.promises, home = path.join(__dirname, '..'), KEEP = path.join(home, 'drip-route.json'), GAME = 'packs.rpf', EXE = 'gta6-extract.exe';
// The one release of the extractor that is fetched, and what its file must be
const FROM = 'https://github.com/BenjaminEmag/gta6-extractor/releases/download/v0.1.0/gta6-extract-v0.1.0-windows-x64.zip', SUM = '7cb6c7be2faa4f4d454a8610ac39f3779cd35267179147187c169ec3bab198c4';
const is = (p, kind) => F.stat(p).then(s => kind === 'dir' ? s.isDirectory() : s.isFile(), () => false);
let kept = {}; try { kept = JSON.parse(fs.readFileSync(KEEP, 'utf8')); } catch {}
const keep = o => { kept = { ...kept, ...o }; return F.writeFile(KEEP, JSON.stringify(kept, null, 1)); };

const SKIP = /^(windows|\$.*|system volume information|programdata|appdata|node_modules|\.git)$/i;
// The folder with the game's files in or under `top`, the folder that was picked: the nearest first
const look = async (top, depth, until = Date.now() + 15e3) => {
  let level = [top];
  for (let d = 0; d <= depth && level.length; d++) {
    const next = [];
    for (const p of level) {
      if (Date.now() > until) return;
      const l = await F.readdir(p, { withFileTypes: true }).catch(() => []);
      if (l.some(e => e.isFile() && e.name.toLowerCase() === GAME)) return p;
      for (const e of l) if (e.isDirectory() && !SKIP.test(e.name)) next.push(path.join(p, e.name));
    }
    level = next;
  }
};
const within = (a, b) => { const r = path.relative(a, b); return !r || !r.startsWith('..') && !path.isAbsolute(r); };
const folder = p => { p = String(p || '').trim().replace(/^"|"$/g, ''); return p && path.isAbsolute(p) && !p.includes('\0') ? path.resolve(p) : ''; };
// Where to save: a folder that holds other things gets a new one inside it
const place = async p => { const l = await F.readdir(p).catch(() => []); return l.length && !l.some(n => /^(work|jason|lucia)$/i.test(n)) ? path.join(p, 'gta6-export') : p; };
const room = async p => { for (;;) { try { const s = await F.statfs(p); return Math.floor(s.bavail * s.bsize / 1e9); } catch {} const up = path.dirname(p); if (up === p) return null; p = up; } };

// Windows' own folder window. Nothing from the page goes into the command.
let asking = false; const PICK = `[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -AssemblyName System.Windows.Forms;$o=New-Object Windows.Forms.Form -Property @{TopMost=$true;ShowInTaskbar=$false;Opacity=0};$o.Show();$d=New-Object Windows.Forms.FolderBrowserDialog;if($d.ShowDialog($o) -eq 'OK'){$d.SelectedPath};$o.Close()`;
const pick = () => asking ? Promise.reject(Error('A folder window is open already. It may be behind this one.')) : (asking = true, new Promise((ok, no) =>
  execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', PICK], { windowsHide: true }, (e, out) => { asking = false; e ? no(Error('The folder window did not open. Paste the folder instead.')) : ok(out.trim()); })));

const fetchTool = async say => {
  const exe = path.join(home, EXE); if (await is(exe)) return exe;
  say('Getting the extractor from GitHub');
  const a = await fetch(FROM).catch(() => 0); if (!a?.ok) throw Error('The extractor could not be downloaded. Check the internet connection, then try again.');
  const b = Buffer.from(await a.arrayBuffer());
  if (require('crypto').createHash('sha256').update(b).digest('hex') !== SUM) throw Error('The downloaded extractor is not the expected file, so it was not used.');
  const dir = await F.mkdtemp(path.join(os.tmpdir(), 'drip-route-')), zip = path.join(dir, 'tool.zip');
  try {
    await F.writeFile(zip, b);
    await new Promise((ok, no) => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir, EXE], e => e ? no(Error('The extractor could not be unpacked.')) : ok()));
    await F.copyFile(path.join(dir, EXE), exe);
  } finally { await F.rm(dir, { recursive: true, force: true }); }
  return exe;
};

const KINDS = ['clothes', 'hair', 'designs'], SIZES = [512, 1024, 2048, 0];
let job = null, child = null;
const line = t => {
  t = t.trim(); if (!t || !job) return; job.log.push(t); if (job.log.length > 200) job.log.shift();
  const pc = t.match(/(\d+)%/), of = t.match(/(\d+) of (\d+)/); job.now = t; job.part = pc ? +pc[1] / 100 : of && +of[2] ? Math.min(1, of[1] / of[2]) : null;
};
const start = async (o, use) => {
  if (job?.on) throw Error('It is running already.');
  const game = folder(o.game), out = folder(o.out), what = KINDS.filter(k => o.what?.includes(k));
  if (!game || !await is(path.join(game, GAME))) throw Error('Choose the game folder first.');
  if (!out) throw Error('Choose where to save first.');
  if (within(game, out) || within(out, game)) throw Error('Save outside the game folder.');
  if (!what.length) throw Error('Choose at least one thing to take.');
  const size = SIZES.includes(o.size) ? o.size : 1024, j = job = { on: true, began: Date.now(), log: [], now: 'Starting', part: null };
  (async () => {
    await keep({ game, out }); const exe = await fetchTool(line); if (!j.on) return;
    await F.mkdir(out, { recursive: true });
    const code = await new Promise((ok, no) => {
      child = spawn(exe, [...what, 'bodies', '--game', game, '--out', out, '--textures', String(size)], { cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const s of [child.stdout, child.stderr]) { let rest = ''; s.setEncoding('utf8'); s.on('data', d => { const l = (rest + d).split(/[\r\n]+/); rest = l.pop(); l.forEach(line); }); s.on('end', () => line(rest)); }
      child.on('error', () => no(Error('The extractor did not start. Windows or a virus scanner may have blocked it.'))); child.on('close', ok);
    });
    if (j.stopped) return;
    if (code !== 0 && code !== 3) throw Error(j.log.findLast(t => /^Stopped/.test(t)) || 'The extractor stopped early.');
    j.done = true; j.some = code === 3; use(out);
  })().catch(e => { if (!j.stopped) j.error = e.message; }).finally(() => { j.on = false; j.took = Date.now() - j.began; child = null; });
};
const stop = () => { if (job?.on) { job.stopped = true; job.on = false; child?.kill(); } };
process.on('exit', () => child?.kill());
for (const s of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(s, () => process.exit()); // the black window was closed: the extractor goes with it

const ACTS = {
  state: async (o, use, now) => ({ game: kept.game || '', out: kept.out || now, room: await room(kept.out || now), tool: await is(path.join(home, EXE)), job: job && { on: job.on, now: job.now, part: job.part, log: job.log.slice(-40), done: job.done, some: job.some, error: job.error, stopped: job.stopped, ms: job.took || Date.now() - job.began } }),
  pick: async () => ({ path: await pick() }),
  game: async o => { const p = folder(o.path); if (!p || !await is(p, 'dir')) throw Error('That folder does not exist.'); const g = await look(p, 7); if (!g) throw Error(`The game is not in that folder. Choose the one that holds ${GAME}.`); return { game: g }; },
  out: async o => { const p = folder(o.path); if (!p) throw Error('Give the whole path, such as D:\\gta6-export.'); if (!await is(path.parse(p).root, 'dir')) throw Error('That drive does not exist.'); const out = await place(p); return { out, room: await room(out) }; },
  // clothes taken out before
  use: async o => { const p = folder(o.path); if (!p || !await is(path.join(p, 'jason'), 'dir') && !await is(path.join(p, 'lucia'), 'dir')) throw Error('There are no clothes in that folder.'); await keep({ out: p }); use_(o, p); return { out: p }; },
  start: async (o, use) => { await start(o, use); return {}; },
  stop: async () => { stop(); return {}; },
};
let use_ = () => {};
// Answers /setup/<name>. Only the page itself may ask: another site cannot send this header or this origin.
exports.kept = () => kept.out;
exports.answer = (q, r, url, now, use) => {
  const say = (code, o) => { r.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); r.end(JSON.stringify(o)); };
  const act = Object.hasOwn(ACTS, q.url.slice(7)) && ACTS[q.url.slice(7)];
  if (!act || q.method !== 'POST' || q.headers['x-drip-route'] !== '1' || q.headers.origin !== url.slice(0, -1)) { r.writeHead(403); return r.end(); }
  let t = ''; q.setEncoding('utf8'); q.on('data', d => { t += d; if (t.length > 1e4) q.destroy(); });
  q.on('end', () => { let o; try { o = JSON.parse(t || '{}') || {}; } catch { return say(400, { error: 'Not understood.' }); } use_ = (_, p) => use(p); act(o, use, now).then(x => say(200, x), e => say(400, { error: e.message })); });
};
