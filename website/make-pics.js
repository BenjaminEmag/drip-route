// Makes the small shelf pictures ahead of time, so the site only has to hand them out: node website/make-pics.js [clothes folder]
// Run it again after new clothes were exported: it makes only what is missing or changed, and goes on where it was stopped.
// It opens the site in up to three hidden Chrome windows and writes what they draw to <clothes folder>/pics.
//   --pages=1    fewer windows at once    --first    only the first color of each card    --only=text    only ids with this in them
//   --max=100    stop after this many     --out=dir  another folder for the pictures      --debug=9341   fixed Chrome debugging ports
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), { createHash } = require('crypto');
const opt = n => { const a = process.argv.find(a => a === '--' + n || a.startsWith(`--${n}=`)); return a && (a.split('=').slice(1).join('=') || true); }, W = n => new Promise(r => setTimeout(r, n));
const home = path.join(__dirname, '..'), clothes = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) || ['gta6-export', 'clothes-export'].map(n => path.join(home, n)).find(p => fs.existsSync(p)) || path.join(home, 'gta6-export'));
const PORT = +process.env.PORT || 8772, out = path.resolve(opt('out') || path.join(clothes, 'pics')), index = path.join(out, 'index.json'), BATCH = 8;
const chrome = [process.env.CHROME, ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].flatMap(d => d ? [d + '/Google/Chrome/Application/chrome.exe', d + '/Microsoft/Edge/Application/msedge.exe'] : [])].find(p => p && fs.existsSync(p));
// index.json: id -> [name of the picture, mark of the way it is drawn, then path, size and time (in seconds) of each model on it]
const stat = p => { try { const s = fs.statSync(path.join(clothes, p)); return [p, s.size, Math.floor(s.mtimeMs / 1000)]; } catch { return [p, 0, 0]; } };
let pics = {}; try { pics = JSON.parse(fs.readFileSync(index, 'utf8')); } catch {}
const save = () => { fs.writeFileSync(index + '.new', JSON.stringify(pics)); fs.renameSync(index + '.new', index); };

async function page(n) { // one hidden window on the site: run(code) gives what the code returns
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drip-pics-')), port = opt('debug') ? +opt('debug') + n : 0;
  const ch = spawn(chrome, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + dir, '--window-size=700,500', '--no-first-run', '--enable-unsafe-webgpu', 'about:blank'], { stdio: 'ignore' });
  let at, tab; for (let i = 0; i < 80 && !tab; i++) { await W(250); try { at = port || fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; tab = (await (await fetch(`http://127.0.0.1:${at}/json`)).json()).find(x => x.type === 'page'); } catch {} }
  if (!tab) { ch.kill(); throw Error('Chrome did not start'); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl), wait = new Map(); let id = 0; await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = e => { const m = JSON.parse(e.data); wait.get(m.id)?.(m); wait.delete(m.id); };
  const send = (method, params = {}) => new Promise((ok, no) => { const t = setTimeout(() => no(Error('no answer from Chrome')), 180000); wait.set(++id, m => { clearTimeout(t); ok(m.result); }); ws.send(JSON.stringify({ id, method, params })); });
  const run = async code => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }); if (!r || r.exceptionDetails) throw Error(r?.exceptionDetails.exception?.description || 'the page failed'); return r.result.value; };
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); // the person on screen stands still: moving, they take three quarters of the time
  const load = async () => {
    await send('Page.navigate', { url: 'about:blank' }); await W(200); await send('Page.navigate', { url: `http://localhost:${PORT}/#pics` });
    for (let i = 0; i < 240; i++) { await W(500); if (await run(`return !!window.picList?.()&&!document.body.classList.contains('wait')&&!document.querySelector('.view').classList.contains('busy')`).catch(() => 0)) return; }
    throw Error('the site did not open');
  };
  const close = async () => { await Promise.race([send('Browser.close').catch(() => {}), W(2000)]); ch.kill(); await W(300); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} };
  try { await load(); } catch (e) { await close(); throw e; }
  return { run, load, close };
}

(async () => {
  if (!chrome) throw Error('This needs Google Chrome or Microsoft Edge. Set CHROME to its .exe if it is somewhere else.');
  fs.mkdirSync(out, { recursive: true });
  const site = spawn(process.execPath, [path.join(__dirname, 'server.js'), clothes], { env: { ...process.env, PORT }, stdio: 'ignore' }); let gone = false; site.on('exit', () => gone = true);
  const open = []; let stop = false; process.on('SIGINT', () => { stop = true; });
  try {
    await W(700); if (gone) throw Error(`Port ${PORT} is in use. Set PORT to another number.`);
    open.push(await page(0));
    const [first, colors, ways] = await open[0].run('return window.picList().map(l=>l.map(id=>{const f=GameView.picFrom(id);return[id,f?.mark,f?.files]}).filter(x=>x[2]))');
    const every = [...first, ...colors, ...ways], seen = new Set(), have = new Set(fs.readdirSync(out)), stats = new Map(), now = p => stats.get(p) || stats.set(p, stat(p)).get(p);
    const fresh = ([id, mark, files]) => { const r = pics[id]; return r && r[1] === mark && have.has(r[0] + '.webp') && String(r.slice(2)) === String(files.flatMap(now)); };
    let todo = (opt('first') ? first : every).filter(x => !seen.has(x[0]) && seen.add(x[0]) && (!opt('only') || x[0].includes(opt('only')))); const all = todo.length;
    todo = todo.filter(x => !fresh(x)); console.log(`${all} pictures, ${all - todo.length} ready, ${todo.length} to make`); if (opt('max')) todo = todo.slice(0, +opt('max'));
    const total = todo.length, t0 = Date.now(), lost = []; let made = 0, bytes = 0, told = 0;
    const work = async p => {
      for (let n = 0; todo.length && !stop; n++) {
        if (n && n % 100 === 0) await p.load(); // a fresh start now and then keeps its memory small
        const part = todo.splice(0, BATCH), src = part.map(x => x[2].flatMap(stat)); let got;
        const draw = () => p.run(`if(${JSON.stringify(part.map(x => x[0]))}.some(id=>GameView.picFrom(id)?.look)&&!window.asLucia){window.asLucia=1;document.querySelector('[data-who=L]').click();await new Promise(r=>setTimeout(r,1500));for(let i=0;i<120&&document.querySelector('.view').classList.contains('busy');i++)await new Promise(r=>setTimeout(r,250))}const o=[];for(const id of ${JSON.stringify(part.map(x => x[0]))})o.push(await GameView.thumbOf(id,undefined,true).catch(()=>0));return o`);
        try { got = await draw(); } catch {}
        if (!got || got.every(u => !u)) { await p.load(); got = await draw(); }
        got.forEach((u, i) => {
          const b = /^data:image\/webp;base64,/.test(u || '') && Buffer.from(u.slice(23), 'base64'), [id, mark] = part[i]; if (!b?.length) return lost.push(id);
          const name = createHash('sha1').update(b).digest('hex').slice(0, 16); // named after what is on it, so a browser may keep it for good
          fs.writeFileSync(path.join(out, name + '.webp'), b); pics[id] = [name, mark, ...src[i]]; made++; bytes += b.length;
        });
        if (Date.now() - told > 10000) { told = Date.now(); save(); const each = (told - t0) / (made + lost.length); console.log(`${made} of ${total}, ${(1000 / each).toFixed(1)} a second, about ${Math.ceil(each * todo.length / 60000)} min left`); }
      }
    };
    const more = Math.min(+opt('pages') || 3, 3, Math.ceil(total / 40)) - 1; if (more > 0) open.push(...await Promise.all(Array.from({ length: more }, (_, i) => page(i + 1))));
    try { await Promise.all(open.map(work)); } finally { save(); }
    if (!stop && !opt('first') && !opt('only') && !opt('max')) { // all looked at: what no picture on the page uses any more goes
      const wanted = new Set(every.map(x => x[0])); for (const id in pics) if (!wanted.has(id)) delete pics[id]; save();
      const used = new Set(Object.values(pics).map(r => r[0] + '.webp')); for (const f of fs.readdirSync(out)) if (/^[0-9a-f]{16}\.webp$/.test(f) && !used.has(f)) fs.unlinkSync(path.join(out, f));
    }
    console.log(`${made} made in ${((Date.now() - t0) / 60000).toFixed(1)} min, ${(bytes / 1e6).toFixed(1)} MB.${lost.length ? ` ${lost.length} could not be drawn: ${lost.slice(0, 10).join(', ')}` : ''}${stop ? ' Stopped: run it again to go on.' : ''}`);
  } finally { await Promise.all(open.map(p => p.close())); site.kill(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
