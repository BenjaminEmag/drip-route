// Makes faster copies of what the page needs first, for server.js to serve in place of the originals (which stay as they are):
//   node website/make-fast.js <clothes folder> [folder for the copies]
// Run it again after new clothes or pictures: only what changed is made anew. Stopping it at any time is fine. The copies go best on a fast disk;
// without a folder named they go to a folder named fast beside the clothes, where the server looks for them. Deleting that folder is safe.
//  - the default looks without the hundreds of face shapes the page never uses (a quarter of the size, same picture)
//  - plain copies of what every visit reads: their hair and pictures, look/, poses/, scalp/ and cuts/
//  - all shelf pictures in one file
const fs = require('fs'), path = require('path'), [from, to = path.join(process.argv[2] || '.', 'fast')] = process.argv.slice(2);
if (!from || !fs.existsSync(path.join(from, 'jason'))) { console.log('Which clothes folder? node website/make-fast.js "D:/.../gta6-export"'); process.exit(1); }
fs.mkdirSync(path.join(to, 'files'), { recursive: true });
const LIST = path.join(to, 'index.json'); let list = {}; try { list = JSON.parse(fs.readFileSync(LIST, 'utf8')); } catch {}
const write = (p, b) => { fs.writeFileSync(p + '.part', b); fs.renameSync(p + '.part', p); }, save = () => write(LIST, JSON.stringify(list));
const VERSION = 1, stamp = s => [s.size, Math.floor(s.mtimeMs / 1000)];
const glbOf = b => { const n = b.readUInt32LE(12); return { doc: JSON.parse(b.subarray(20, 20 + n)), bin: b.subarray(28 + n) }; };
// The shapes viewer.js mixes into the resting face or blinks with (CALM and atRest there): keep these in step.
const USED = /^face_\d+_[lr]_(eyelid_close|eyelid_close_mid|eye_squint|innerbrow_lower|brow_in)$/;
function lean(b) {
  const { doc, bin } = glbOf(b);
  for (const m of doc.meshes || []) {
    const names = m.extras?.targetNames; if (!m.primitives.some(p => p.targets)) continue; if (!names) return b;
    const keep = names.map((n, i) => USED.test(n) ? i : -1).filter(i => i >= 0); if (!keep.length) keep.push(0); // (one is left, so that the page still sees a face)
    for (const p of m.primitives) if (p.targets) p.targets = keep.map(i => p.targets[i]);
    m.extras.targetNames = keep.map(i => names[i]); if (m.weights) m.weights = keep.map(i => m.weights[i]);
  }
  // Only the numbers still asked for are written, in the order they were in.
  const acc = new Map(), view = new Map(), use = (map, i) => map.get(i) ?? map.set(i, 0).get(i), each = f => {
    for (const m of doc.meshes || []) for (const p of m.primitives) { for (const t of [p.attributes, ...(p.targets || [])]) for (const k in t) t[k] = f(t[k]); if (p.indices !== undefined) p.indices = f(p.indices); }
    for (const s of doc.skins || []) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = f(s.inverseBindMatrices);
    for (const a of doc.animations || []) for (const s of a.samplers) { s.input = f(s.input); s.output = f(s.output); }
  };
  each(i => (use(acc, i), i)); [...acc.keys()].sort((a, b) => a - b).forEach((i, n) => acc.set(i, n)); each(i => acc.get(i)); doc.accessors = doc.accessors.filter((_, i) => acc.has(i));
  const views = f => { for (const a of doc.accessors) { if (a.bufferView !== undefined) a.bufferView = f(a.bufferView); if (a.sparse) for (const k of ['indices', 'values']) a.sparse[k].bufferView = f(a.sparse[k].bufferView); } for (const m of doc.images || []) if (m.bufferView !== undefined) m.bufferView = f(m.bufferView); };
  if (JSON.stringify(doc.bufferViews).includes('extensions')) return b;
  views(i => (use(view, i), i)); [...view.keys()].sort((a, b) => a - b).forEach((i, n) => view.set(i, n)); views(i => view.get(i));
  const parts = []; let at = 0; doc.bufferViews = doc.bufferViews.filter((_, i) => view.has(i)).map(v => { const b = bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength), pad = -b.length & 3, w = { ...v, byteOffset: at }; parts.push(b, Buffer.alloc(pad)); at += b.length + pad; return w; });
  doc.buffers = [{ byteLength: at }]; let j = Buffer.from(JSON.stringify(doc)); j = Buffer.concat([j, Buffer.alloc(-j.length & 3, 32)]);
  const h = Buffer.alloc(20), c = Buffer.alloc(8); h.write('glTF'); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + j.length + at, 8); h.writeUInt32LE(j.length, 12); h.write('JSON', 16); c.writeUInt32LE(at); c.write('BIN\0', 4); return Buffer.concat([h, j, c, ...parts]);
}
const names = d => { try { return fs.readdirSync(path.join(from, d), { withFileTypes: true }).filter(e => e.isFile()).map(e => d + '/' + e.name); } catch { return []; } };
const jobs = new Map(); for (const d of ['look', 'poses', 'scalp/jason', 'scalp/lucia', 'cuts']) for (const f of names(d)) if (!/\.(part\d*|csv)$/.test(f)) jobs.set(f, null);
for (const w of ['jason', 'lucia']) for (const f of names(w)) if (/\/00_default_look(_hair_\d+)?\.glb$/i.test(f)) {
  jobs.set(f, /look\.glb$/i.test(f) ? lean : null); for (const m of glbOf(fs.readFileSync(path.join(from, f))).doc.images || []) if (m.uri && !m.uri.startsWith('data:')) jobs.set(path.posix.normalize(w + '/' + decodeURIComponent(m.uri).replaceAll('\\', '/')), null);
}
let made = 0, size = 0, n = 0; const t0 = Date.now();
for (const [f, how] of jobs) {
  let s; try { s = fs.statSync(path.join(from, f)); } catch { delete list[f]; continue; }
  const e = list[f], [a, b] = stamp(s), ok = e && e[1] === a && e[2] === b && e[4] === VERSION && fs.existsSync(path.join(to, e[0])); if (!ok) {
    let d = fs.readFileSync(path.join(from, f)); if (how) d = how(d); const name = 'files/' + f.replace(/[^\w.-]/g, '_'); fs.mkdirSync(path.dirname(path.join(to, name)), { recursive: true });
    delete list[f]; write(path.join(to, name), d); list[f] = [name, a, b, d.length, VERSION]; if (++made % 50 === 0) { save(); console.log(`${made} made, ${++n && jobs.size} in all`); }
  }
  size += list[f][3];
}
for (const f of Object.keys(list)) if (f !== 'pics/' && !jobs.has(f)) { fs.rmSync(path.join(to, list[f][0]), { force: true }); delete list[f]; }
save();
// The pictures: named after what is on them, so one that is already in stays right.
const pics = names('pics').filter(f => /[0-9a-f]{16}\.webp$/.test(f)), had = list['pics/'], same = had && had.n === pics.length && pics.every(f => had.at[path.basename(f, '.webp')]) && fs.existsSync(path.join(to, 'pics.bin'));
if (!same && pics.length) {
  const at = {}, parts = []; let sum = 0; for (const f of pics) { const b = fs.readFileSync(path.join(from, f)); at[path.basename(f, '.webp')] = [sum, b.length]; parts.push(b); sum += b.length; }
  write(path.join(to, 'pics.bin'), Buffer.concat(parts)); list['pics/'] = { n: pics.length, size: sum, at }; save();
}
console.log(`Ready: ${jobs.size} files (${Math.round(size / 1e6)} MB, ${made} new) and ${pics.length} pictures${same ? '' : ' (new)'} in ${to}, ${Math.round((Date.now() - t0) / 1000)} s`);
