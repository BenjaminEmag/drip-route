// Reads OpenVI exports (GLB + textures) picked by the user, splits them into garments, and layers them in 3D.
// Everything stays in this browser (IndexedDB). Rebuild ../viewer.js after editing: see README.
import * as THREE from 'three/webgpu';
import { texture, uv, uniform, vec4, positionLocal, attribute, sRGBTransferOETF, mix, pow, min, select, vec2, atan, acos, smoothstep } from 'three/tsl';
import { PLACES, paint, soften } from './place.js';
import { nearby, weigh, covered, Cubes, Floats, Grid, Ids } from './near.js';
import { film, frameNo, settled, tables, Skin, Eye, Hair, take, loadTables, mapAt, strand, sway, flow, jewelNode, clothNode } from './look.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const isFit = t => /^[mf][a-z]\d$/.test(t);
const starts = (w, table) => {
  let best = null;
  for (const [stem, slot] of table) if (w.startsWith(stem) && (!best || stem.length > best[0].length)) best = [stem, slot];
  return best;
};
// Garment word -> rack slot. Longest match wins (sweatshirt before shirt).
const SLOTS = [['tshirt', 'top'], ['shirt', 'top'], ['sweatshirt', 'top'], ['hoodie', 'top'], ['tanktop', 'top'], ['blouse', 'top'], ['bodice', 'top'], ['tapepasties', 'under'], ['bra', 'under'], ['basetops', 'top'],
  ['jacket', 'out'], ['coat', 'out'], ['blazer', 'out'], ['cardigan', 'out'], ['vest', 'out'], ['gilet', 'out'],
  ['pants', 'bot'], ['shorts', 'bot'], ['skirt', 'bot'], ['undies', 'under'], ['apronwaist', 'other'], ['towelshower', 'bot'], ['costumebondage', 'full'], ['costumeanimal', 'full'], ['lingerieteddy', 'full'], ['leggings', 'bot'], ['basebottoms', 'bot'],
  ['boots', 'shoe'], ['shoes', 'shoe'], ['sneakers', 'shoe'], ['sandals', 'shoe'], ['heels', 'shoe'],
  ['fullbody', 'full'], ['dress', 'full'], ['jumpsuit', 'full'], ['overalls', 'full'], ['swimsuit', 'full'], ['bodysuit', 'full'], ['lingeriebodysuit', 'full'],
  ['hat', 'hat'], ['cap', 'hat'], ['helmet', 'hat'], ['beanie', 'hat'], ['bandana', 'hat'], ['hairaccs', 'hat'], ['headphones', 'hat'], ['fittedshowercap', 'hat'], ['shades', 'eye'], ['specs', 'eye'], ['goggles', 'eye'], ['wrap', 'mask'], ['socks', 'sock'], ['rings', 'ring'], ['teethaccs', 'teeth'], ['fingernails', 'nail'], ['toenails', 'toe'], ['bodychains', 'neck'], ['neckwear', 'neck'], ['sunglasses', 'eye'], ['glasses', 'eye'],
  ['necklace', 'neck'], ['chain', 'neck'], ['watch', 'wrist'], ['bracelet', 'brace'], ['backpack', 'bag'], ['bag', 'bag'], ['glove', 'glove'], ['mask', 'mask'], ['earring', 'ear'], ['piercing', 'pierce'], ['tattooprojection', 'tat']];
const BODY = /^(head(?!phones)|hand|feet|eyes|eyecaps|teeth(?!accs)|body(?!suit|chain)|hair(?!accs)|wigs|beard|chin|chops|mustache|stubble|brows|lashes|legacyped|legacyhead)/;
const FACE = { beard: /^(beard|chin|chops|mustache|stubble)/ }; // words of the hair a picked style replaces

function describe(draw) {
  const t = draw.toLowerCase().split('_'), at = t.findIndex(isFit);
  const word = at > 0 ? t[at - 1] : t[0], hit = BODY.test(word) ? null : starts(word, SLOTS);
  const words = hit && word.length > hit[0].length ? hit[0] + ' ' + word.slice(hit[0].length) : word;
  return { slot: BODY.test(word) ? 'body' : hit ? hit[1] : 'other', fit: at >= 0 ? t[at] : '', num: at >= 0 ? t[at + 1] || '' : '', label: words[0].toUpperCase() + words.slice(1) };
}

// ---- storage
let dbp;
const db = () => dbp ||= new Promise((ok, no) => {
  const r = indexedDB.open('outfit-game-files', 2);
  r.onupgradeneeded = () => { for (const s of ['packs', 'thumbs']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const tx = async (mode, f, name = 'packs') => {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(name, mode), r = f(t.objectStore(name));
    t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error);
  });
};

// ---- GLB reading
const norm = p => { const o = []; for (const s of p.replace(/\\/g, '/').split('/')) s === '..' ? o.pop() : s && s !== '.' && o.push(s); return o.join('/'); };
const uris = buf => {
  const v = new DataView(buf);
  if (buf.byteLength < 20 || v.getUint32(0, true) !== 0x46546C67) throw Error('not a GLB file');
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, v.getUint32(12, true))));
  return (doc.images || []).map(i => i.uri).filter(u => u && !u.startsWith('data:'));
};
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Pictures finer than the screen can show only cost memory: shine maps go to 2048, and everything on a piece smaller than a hand (rings, studs, chains) to 1024.
function trim(root) {
  const most = new Map(), size = new THREE.Vector3();
  for (const o of meshes(root)) {
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const small = o.geometry.boundingBox.getSize(size).multiply(o.scale).length() < .2;
    for (const m of [].concat(o.material)) for (const k in m) if (m[k]?.isTexture) most.set(m[k], Math.max(most.get(m[k]) || 0, small ? 1024 : /^(metalness|roughness|ao)Map$/.test(k) ? 2048 : 1e5));
  }
  return () => Promise.all([...most].map(async ([t, top]) => {
    const b = t.source.data, w = Math.max(b?.width || 0, b?.height || 0); if (!(b instanceof ImageBitmap) || w <= top || t.source.trimmed) return;
    t.source.trimmed = true; const f = top / w;
    t.source.data = await createImageBitmap(b, { resizeWidth: Math.round(b.width * f), resizeHeight: Math.round(b.height * f), resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); b.close(); t.needsUpdate = true;
  }));
}
// Bone weights as fractions that add up to one.
function evenWeights(g) {
  const a = g.attributes.skinWeight; if (!a || a.array instanceof Float32Array) return; const w = new Float32Array(a.count * 4);
  for (let i = 0; i < a.count; i++) { const sum = a.getX(i) + a.getY(i) + a.getZ(i) + a.getW(i) || 1; for (let c = 0; c < 4; c++) w[i * 4 + c] = a.getComponent(i, c) / sum; }
  g.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4));
}
// The shape first, its pictures (`tex`: promises of files) when they are here: `root.userData.full` waits for them. Until then each is a blank dot, not to be drawn.
async function parse(blob, tex, late) {
  const m = new THREE.LoadingManager(); m.setURLModifier(u => /^(blob|data):/.test(u) ? u : BLANK);
  {
    const { scene: root, parser: { json, cache } } = await new GLTFLoader(m).parseAsync(await blob.arrayBuffer(), ''), from = new Map();
    for (const [i, t] of (json.textures || []).entries()) { const got = await cache.get('texture:' + i), u = json.images[t.source]?.uri; if (got && u && !u.startsWith('data:')) from.set(got.source, tex[norm(decodeURIComponent(u)).toLowerCase()]); }
    // Heads bring hundreds of face shapes that are never used here: a lot of memory, and more than WebGPU takes.
    // One mix of them is kept: stored, a face has its eyes wide open and no expression at all.
    for (const o of meshes(root)) if (o.morphTargetInfluences) { atRest(o); o.geometry.morphAttributes = {}; o.morphTargetInfluences = undefined; o.morphTargetDictionary = undefined; o.geometry.boundingBox = o.geometry.boundingSphere = null; }
    // The loader rounds the bone weights back to 1/255 after scaling them to a sum of one. A sum that is off by 1/255 moves a point 2 to 3 mm at the
    // head or hands: nothing on a coat, but it turns a 7 mm ring into spikes. Kept as fractions they stay exact.
    for (const o of meshes(root)) if (o.isSkinnedMesh) evenWeights(o.geometry);
    for (const o of meshes(root)) o.userData.shade = /shader(\d+)/.exec([o.material].flat()[0]?.name || '')?.[1]; // which of the garment's materials it wears
    dangles(root);
    for (const o of meshes(root)) if (o.isSkinnedMesh) gather(o.geometry, o.skeleton.bones);
    const cut = trim(root), all = new Set(meshes(root).flatMap(o => [].concat(o.material)).flatMap(m => Object.values(m).filter(t => t?.isTexture)));
    root.userData.full = Promise.all([...from].map(async ([s, f]) => { const b = (f = await f) && await createImageBitmap(f, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(() => null); if (b) { s.data?.close?.(); s.data = b; } }))
      .then(cut).then(() => { for (const t of all) root.userData.gone ? t.source.data?.close?.() : t.needsUpdate = true; });
    if (!late) await root.userData.full; return root;
  }
}
// The exporter names every mesh "<drawable>/<part>"; three keeps that in userData.name.
const drawOf = o => { for (let n = o; n; n = n.parent) { const s = n.userData?.name; if (s && s.includes('/')) return s.slice(0, s.indexOf('/')); } return ''; };
const strandOf = o => { for (let n = o; n; n = n.parent) if (n.userData?.name) return n.userData.name.split('/')[0]; return o.name || ''; }; // strand files carry the bare name, without a part behind it
const meshes = root => { const l = []; root.traverse(o => (o.isMesh || o.isLine || o.isPoints) && l.push(o)); return l; };
const free = root => (root.userData.gone = 1, root.traverse(o => {
  o.geometry?.dispose(); o.skeleton?.dispose();
  const skin = o.userData.plain?.map; if (skin && !skin.userData.shared) { skin.source.data?.close?.(); skin.dispose(); } // (the material wears the inked copy)
  for (const m of [].concat(o.material || [])) { for (const k in m) if (m[k]?.isTexture && !m[k].userData.shared) { m[k].source.data?.close?.(); m[k].dispose(); } m.dispose(); }
}));

// The resting face, from the head's own shapes. How much of each is not in the files (in the game the animation decides): set by eye after its official pictures.
const CALM = { eyelid_close: .2, eye_squint: .25, innerbrow_lower: .3, brow_in: .15 };
function atRest(o) {
  const g = o.geometry, names = o.morphTargetDictionary || {}, moved = new Set(), was = g.attributes.position.array.slice();
  for (const [name, i] of Object.entries(names)) {
    const m = /^face_\d+_[lr]_(.+)$/.exec(name), w = m && CALM[m[1]] * (/brow/.test(m[1]) && /_fr1_/i.test(drawOf(o)) ? .3 : 1); if (!w || moved.has(name.replace(/^face_\d+_/, ''))) continue; moved.add(name.replace(/^face_\d+_/, '')); // (later ones of the same name are corrections for other mixes)
    for (const k of ['position', 'normal']) { const d = g.morphAttributes[k]?.[i], a = g.attributes[k]; if (d && a) for (let n = 0; n < a.count; n++) a.setXYZ(n, a.getX(n) + d.getX(n) * w, a.getY(n) + d.getY(n) * w, a.getZ(n) + d.getZ(n) * w); }
  }
  // The rest of the way to shut eyes, for blinking: the lids' own shape, and the one that carries them round the eyeball halfway.
  const shut = { ix: [], go: [], mid: [] }, of = re => ['l', 'r'].map(e => Object.keys(names).find(n => re.test(n) && n.split('_')[2] === e)).map(n => g.morphAttributes.position?.[names[n]]).filter(Boolean), lids = of(/^face_\d+_[lr]_eyelid_close$/), half = of(/^face_\d+_[lr]_eyelid_close_mid$/), sum = (l, n) => l.reduce((v, d) => [v[0] + d.getX(n), v[1] + d.getY(n), v[2] + d.getZ(n)], [0, 0, 0]);
  const squint = of(/^face_\d+_[lr]_eye_squint$/), slack = CALM.eye_squint / (1 - CALM.eyelid_close); // (the squint lets go as they shut)
  if (lids.length) for (let n = 0; n < g.attributes.position.count; n++) { const c = sum(squint, n), a = sum(lids, n).map((d, i) => d - c[i] * slack), b = sum(half, n); if (Math.abs(a[0]) + Math.abs(a[1]) + Math.abs(a[2]) + Math.abs(b[0]) + Math.abs(b[1]) + Math.abs(b[2]) > 1e-5) { shut.ix.push(n); shut.go.push(...a); shut.mid.push(...b); } }
  if (shut.ix.length) g.userData.shut = shut;
  if (!moved.size) return; if (g.attributes.normal) g.normalizeNormals();
  const now = g.attributes.position.array, far = []; for (let n = 0; n < now.length; n += 3) far.push(was[n], was[n + 1], was[n + 2], now[n] - was[n], now[n + 1] - was[n + 1], now[n + 2] - was[n + 2]); g.userData.shift = far;
}
// Brows, lashes and beard are strands of their own: they go along with the skin next to them.
function withFace(roots) {
  const face = roots.filter(r => !r.userData.hair).flatMap(meshes).find(o => o.geometry.userData.shift); if (!face) return;
  const size = .012, v = V(), w = V(), q = face.geometry.userData.shift, turn = new THREE.Matrix3().setFromMatrix4(face.matrixWorld), skin = new Float64Array(q.length);
  for (let i = 0; i < q.length; i += 6) { v.set(q[i], q[i + 1], q[i + 2]).applyMatrix4(face.matrixWorld).toArray(skin, i); w.set(q[i + 3], q[i + 4], q[i + 5]).applyMatrix3(turn).toArray(skin, i + 3); }
  const grid = new Grid([skin], size, 6), { data: sk, start } = grid;
  const lid = face.geometry.userData.shut, edge = [], at = face.geometry.attributes.position;
  if (lid) { const b = new THREE.Box3(), place = new Map(lid.ix.map((n, i) => [n, i])); for (const n of lid.ix) b.expandByPoint(v.fromBufferAttribute(at, n));
    for (let n = 0; n < at.count; n++) if (b.containsPoint(v.fromBufferAttribute(at, n))) { const i = place.get(n), of = l => i === undefined ? V() : V().fromArray(l, i * 3).applyMatrix3(turn), d = of(lid.go), m = of(lid.mid); v.applyMatrix4(face.matrixWorld); edge.push([v.x, v.y, v.z, d.x, d.y, d.z, m.x, m.y, m.z]); } }
  const rim = new Cubes(.015); edge.forEach((t, i) => rim.add(t[0], t[1], t[2], i));
  for (const o of roots.filter(r => r.userData.hair).flatMap(meshes)) {
    // Each lash goes as one piece with the skin at its root when the lid shuts.
    if (edge.length && !o.geometry.userData.shut && /(^|_)lashes/i.test(strandOf(o))) { o.updateWorldMatrix(true, false); const p = o.geometry.attributes.position, back = new THREE.Matrix3().setFromMatrix4(o.matrixWorld.clone().invert()), mine = { ix: [], go: [], mid: [] };
      const boss = Int32Array.from({ length: p.count }, (_, i) => i), top = i => { while (boss[i] !== i) i = boss[i] = boss[boss[i]]; return i; }, ix = o.geometry.index?.array, step = o.isMesh ? 3 : 2, n = ix ? ix.length : p.count, root = new Map();
      for (let i = 0; i + step <= n; i += step) for (let k = 1; k < step; k++) { const a = top(ix ? ix[i] : i), c = top(ix ? ix[i + k] : i + k); if (a !== c) boss[c] = a; }
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); const id = top(i), r = root.get(id) || root.set(id, { best: .015 ** 2, hit: null }).get(id); let best = r.best, hit = -1; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) for (const j of rim.get(v.x + a * .015, v.y + b * .015, v.z + c * .015) || []) { const t = edge[j], d = (t[0] - v.x) ** 2 + (t[1] - v.y) ** 2 + (t[2] - v.z) ** 2; if (d < best || d === best && j < hit) { best = d; hit = j; } } if (hit >= 0) { r.best = best; r.hit = edge[hit]; r.at = v.toArray(); } }
      // (a root in the fold of the lid goes with the lid's edge just beside it)
      for (const q of root.values()) if (q.hit) { const reach = (Math.sqrt(q.best) + .0016) ** 2, go = t => Math.hypot(t[3], t[4], t[5]); for (const t of edge) if ((t[0] - q.at[0]) ** 2 + (t[1] - q.at[1]) ** 2 + (t[2] - q.at[2]) ** 2 < reach && go(t) > go(q.hit)) q.hit = t; }
      for (let i = 0; i < p.count; i++) { const hit = root.get(top(i)).hit; if (hit && (hit[3] || hit[4] || hit[5])) { mine.ix.push(i); mine.go.push(...V(hit[3], hit[4], hit[5]).applyMatrix3(back).toArray()); mine.mid.push(...V(hit[6], hit[7], hit[8]).applyMatrix3(back).toArray()); } }
      if (mine.ix.length) o.geometry.userData.shut = mine; }
    if (o.userData.faced || !/(^|_)(brows|lashes|beard|mustache|stubble|chin|chops)/i.test(strandOf(o))) continue; o.userData.faced = 1; o.updateWorldMatrix(true, false);
    const p = o.geometry.attributes.position, back = o.matrixWorld.clone().invert(); let any = 0;
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); let best = size * size, hit = -1; const { x, y, z } = v;
      for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) { const at = grid.cube(x + a * size, y + b * size, z + c * size); if (at >= 0) for (let j = start[at], end = start[at + 1]; j < end; j += 6) { const d = (sk[j] - x) ** 2 + (sk[j + 1] - y) ** 2 + (sk[j + 2] - z) ** 2; if (d < best) { best = d; hit = j; } } }
      if (hit >= 0 && Math.abs(sk[hit + 3]) + Math.abs(sk[hit + 4]) + Math.abs(sk[hit + 5]) > 5e-5) { v.x += sk[hit + 3]; v.y += sk[hit + 4]; v.z += sk[hit + 5]; v.applyMatrix4(back); p.setXYZ(i, v.x, v.y, v.z); any = 1; } }
    if (any) p.needsUpdate = true;
  }
}
// ---- skin, eyes and hair have their own shading: see look.js
// Which way each strand runs: from the file, or else along the longest side of each sliver of hair.
function strandWay(g) {
  if (g.attributes.along) return; const at = g.attributes.position, n = at.count, w = new Float32Array(n * 3), t = g.attributes.tangent;
  if (t) for (let i = 0; i < n; i++) { w[i * 3] = t.getX(i); w[i * 3 + 1] = t.getY(i); w[i * 3 + 2] = t.getZ(i); }
  else {
    const ix = g.index?.array, m = ix ? ix.length : n, P = i => [at.getX(i), at.getY(i), at.getZ(i)];
    for (let f = 0; f + 2 < m; f += 3) {
      const id = [0, 1, 2].map(k => ix ? ix[f + k] : f + k), q = id.map(P); let best = 0, e;
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) { const d = [0, 1, 2].map(k => q[b][k] - q[a][k]), z = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]; if (z > best) { best = z; e = id[b] > id[a] ? d : d.map(x => -x); } }
      if (e) for (const i of id) for (let k = 0; k < 3; k++) w[i * 3 + k] += e[k] / Math.sqrt(best);
    }
  }
  g.setAttribute('along', new THREE.BufferAttribute(w, 3));
  // Strand ribbons: every two points are the two edges of one strand (the 4th tangent number says which). Keep the way to the
  // middle, so the ribbon can be turned to the eye. All zero: not a ribbon, drawn as it is.
  const mid = new Float32Array(n * 4);
  if (t && t.itemSize === 4) for (let i = 0; i + 1 < n; i += 2) {
    const a = t.getW(i), b = t.getW(i + 1); if (a * b >= 0) continue;
    const x = (at.getX(i + 1) - at.getX(i)) / 2, y = (at.getY(i + 1) - at.getY(i)) / 2, z = (at.getZ(i + 1) - at.getZ(i)) / 2;
    mid.set([x, y, z, Math.sign(a), -x, -y, -z, Math.sign(b)], i * 4);
  }
  g.setAttribute('mid', new THREE.BufferAttribute(mid, 4));
}
// Body skin whose shine map the export left out: colour picture -> the game's shine and pore maps (in the export's look folder).
let look = null, looking = null; // (asked for as soon as the clothes are open, so it is here when the first skin is)
const lookFor = d => looking?.d === d ? looking.p : (looking = { d, p: loadTables(f => fileAt(f, d)).then(l => Object.assign(l, { disk: d }), () => ({ disk: d, skins: {} })) }).p;
const skinMaps = o => { const got = look?.skins[/([0-9a-f]{16})/.exec([].concat(o.material)[0].map?.name || '')?.[1]]; return got?.spec?.png && got.spec2?.png ? got : null; };
const taken = new WeakMap(); // a file's material -> the one that replaced it (pieces can share one)
async function dress(roots) {
  const read = f => fileAt(f); if (disk && look?.disk !== disk) look = await lookFor(disk);
  const jobs = [];
  for (const r of roots) for (const o of meshes(r)) {
    const m = o.material, d = drawOf(o); if (taken.has(m)) { o.material = taken.get(m); if (o.material.isHairMaterial) strandWay(o.geometry); continue; }
    if (Array.isArray(m) || m.userData.dressed || !m.isMeshStandardMaterial) continue; m.userData.dressed = true;
    if (o.isMesh && r.userData.hair && !m.map) { strandWay(o.geometry); o.material = take(Hair, m); o.material.side = THREE.DoubleSide; o.material.vertexColors = !!o.geometry.attributes.color; }
    else if (!r.userData.hair && m.userData.eye_shader) o.material = take(Eye, m);
    else if (!r.userData.hair && /(^|_)(head|hand|feet|body)_/i.test(d) && !/eyes|teeth|lash/i.test(d)) {
      const k = o.material = take(Skin, m), own = m.userData.skin_spec; k.specMap = m.roughnessMap; k.gloss = 1 + (own?.fresnel || 0);
      const got = !own && skinMaps(o); if (!own) k.roughness = .6; // the usual shine of body skin, where its own map is not known (Lucia's arms)
      if (got) jobs.push(Promise.all([mapAt(read, got.spec.png), mapAt(read, got.spec2.png), ...look.pores.map(n => mapAt(read, n))]).then(([a, b, n, c]) => { k.specMap = a; k.maskMap = b; k.poreMap = n; k.toneMap = c; k.pores = 1; k.needsUpdate = true; }, () => {}));
    }
    if (o.material !== m) taken.set(m, o.material);
  }
  await Promise.all(jobs);
}

// ---- light: what surrounds the person (for reflections and soft light), the sun or lamp that throws the shadow, and one from behind
// sky: colours from above, at eye level and below; lamps: [turn, height, size, colour, strength] in those surroundings.
// Day and sunset are the game's own numbers for sunny weather, from its timecycle (look.json, `daylight`): colour and strength of the sun, colour of
// the sky, the sun's height, and how much light the surroundings throw back. A sun of strength 1 lights with 3, as in the SixNG viewer.
// Not in that data, so chosen: how bright the sky is beside the sun (a real clear sky's: a fifth of the noon sun, less as it sinks), the evening
// colour of the horizon, and the exposure (`bright`), set by the game's official pictures.
const SKY = .19, FLOOR = .38; // what a noon sky sends down, and the share of all light a light floor sends back
function outdoors({ sun, power, up, sky, air, bounce, turn, haze, glow }, more) {
  const s = new THREE.Color(...sun), k = new THREE.Color(...sky), l = k.r * .2126 + k.g * .7152 + k.b * .0722, E = power * 3, level = E * Math.sin(up * Math.PI / 180) / Math.PI;
  const top = k.clone().lerp(new THREE.Color(l, l, l), .3).multiplyScalar(SKY * air), rimmed = top.clone().multiplyScalar(1.1).lerp(new THREE.Color(haze).multiplyScalar(SKY * air * 1.6), glow);
  const low = s.clone().multiplyScalar(level).add(top).multiplyScalar(FLOOR);
  return { sky: [top, rimmed, low], power: 1, lamps: [[turn, up, .45, s, power * .6]], env: 1, key: [s, E, turn, up], fill: level * .15 * bounce * Math.PI, ...more };
}
const LIGHTS = {
  studio: { env: .36, key: [0xfffaf2, 3.7, 32, 40], rim: [0xffffff, 1.8], shade: .4, fill: .3, bright: .92 },
  // 5 pm
  day: outdoors({ sun: [1, .825, .587], power: .602, up: 36, sky: [.864, .925, 1], air: .75, bounce: .5, turn: 46, haze: 0xffffff, glow: .1 }, { rim: [0xdfeaff, .2], shade: .62, bright: 2.25 }),
  // 7 pm
  sunset: outdoors({ sun: [1, .555, .176], power: .264, up: 13, sky: [.938, .957, 1], air: .4, bounce: .5, turn: 68, haze: 0xff8f86, glow: .7 }, { rim: [0xff8f9c, .3], shade: .5, bright: 5.8 }),
  indoor: { sky: [0xc9b8a4, 0x958371, 0x5a4d42], power: .75, lamps: [[20, 72, .42, 0xffe2bc, 8], [-120, 35, .4, 0xffdcb4, 5], [150, 25, .5, 0xdfe8ff, 4]], env: .46, key: [0xffdfb6, 3.7, 24, 50], rim: [0xffe6c6, 1], shade: .42, fill: .42, bright: .92 },
  // 11 pm: the game's moon from behind; the street lamp in front, the signs and the glow of the town are chosen.
  night: { sky: [0x2c3858, 0x343a5c, 0x1e1c24], power: .8, lamps: [[-75, 18, .3, 0xff4fb0, 6], [80, 22, .3, 0x38c8ff, 6], [180, 30, .3, 0xffb870, 4]], env: .65, key: [0xffcca0, 3.1, -34, 18], rim: [new THREE.Color(.5, .6, 1), 2.2], shade: .6, fill: .32, bright: .86 },
};
let key, rim, sky, bounce, ground, lit = { mode: 'studio', turn: 0, shadow: true };
const around = new Map(); // light -> its surroundings, ready for reflections
const toward = (turn, up, far = 1) => new THREE.Vector3(Math.sin(rad(turn)) * Math.cos(rad(up)), Math.sin(rad(up)), Math.cos(rad(turn)) * Math.cos(rad(up))).multiplyScalar(far);
function dome(up, mid, low) {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false }), h = positionLocal.normalize().y, [a, b, c] = [up, mid, low].map(x => uniform(x));
  m.colorNode = select(h.greaterThan(0), mix(b, a, pow(h.max(0), .55)), mix(b, c, min(h.mul(-5).max(0), 1))); return m;
}
// The bay, painted for the hour of the light: `sharp` for what it throws on the person, out of focus for what is seen behind them.
const views = new Map(), hourOf = mode => PLACES[mode] ? mode : 'day', atBay = () => sett.kind === 'bay' && !indoors; let indoors = false; // item pictures are always taken in the studio
const airOf = L => L.env * (atBay() ? PLACES[hourOf(lit.mode)].air : 1); // how strong the light from all round is, against the sun
const gainOf = mode => 1.15 / LIGHTS[mode].bright; // as bright on screen as it is painted
function view(hour, sharp) {
  const id = hour + (sharp ? '|sharp' : ''); if (views.has(id)) return views.get(id);
  const cv = views.get(hour + '|picture') || paint(hour); views.set(hour + '|picture', cv); const t = new THREE.CanvasTexture(sharp ? cv : soften(cv, 3.5)); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.wrapS = THREE.RepeatWrapping; views.set(id, t); return t;
}
function roundabout(t, gain, far) { // a ball seen from inside: the picture's left edge is where the person looks
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false }), d = positionLocal.normalize(); m.colorNode = texture(t, vec2(atan(d.x, d.z).div(Math.PI * 2).add(1).fract(), acos(d.y.clamp(-1, 1)).div(Math.PI))).rgb.mul(gain);
  const o = new THREE.Mesh(new THREE.SphereGeometry(far, 48, 32), m); o.frustumCulled = false; o.renderOrder = -9; return o;
}
function surroundings(mode) {
  const bay = atBay(), name = mode + (bay ? '|bay' : ''); if (around.has(name)) return around.get(name);
  const L = LIGHTS[mode], pm = new THREE.PMREMGenerator(gl); let sc;
  if (bay) {
    sc = new THREE.Scene(); sc.add(roundabout(view(hourOf(mode), true), gainOf(mode), 20));
    for (const [turn, high, size, colour, strength] of L.lamps || []) { const m = new THREE.Mesh(new THREE.SphereGeometry(size * 10, 20, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(colour).multiplyScalar(strength * (L.lamps.length > 1 ? .5 : 1)) })); m.position.copy(toward(turn, high, 15)); sc.add(m); }
  } else if (!L.sky) sc = new RoomEnvironment();
  else {
    sc = new THREE.Scene();
    const [up, mid, low] = L.sky.map(c => new THREE.Color(c).multiplyScalar(L.power));
    sc.add(new THREE.Mesh(new THREE.SphereGeometry(20, 32, 24), dome(up, mid, low)));
    for (const [turn, high, size, colour, strength] of L.lamps) { const m = new THREE.Mesh(new THREE.SphereGeometry(size * 10, 20, 14), new THREE.MeshBasicMaterial({ color: new THREE.Color(colour).multiplyScalar(strength) })); m.position.copy(toward(turn, high, 15)); sc.add(m); }
  }
  const map = pm.fromScene(sc, L.sky || bay ? 0 : .04).texture; pm.dispose(); sc.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); around.set(name, map); return map;
}
// The colour and strength of what the surroundings send down, for the still picture's light from above: dome and lamps, weighed as a level surface sees them.
function above(L) {
  if (!L.sky) return new THREE.Color(1, 1, 1);
  const c = new THREE.Color(L.sky[1]).lerp(new THREE.Color(L.sky[0]), .784).multiplyScalar(L.power);
  for (const [, high, size, colour, strength] of L.lamps) c.add(new THREE.Color(colour).multiplyScalar(strength * (size / 1.5) ** 2 * Math.sin(rad(high))));
  return c;
}
// Lights the person: `mode` one of LIGHTS, `turn` how far the light is turned round them (degrees), `shadow` on or off.
function setLight(to = {}) {
  lit = { ...lit, ...to }; if (!LIGHTS[lit.mode]) lit.mode = 'studio'; if (!awake) return;
  if (atBay() && stage3?.userData.hour && stage3.userData.hour !== lit.mode) return setBackdrop();
  const L = LIGHTS[lit.mode], at = key.target.position;
  scene.environment = surroundings(lit.mode); scene.environmentIntensity = airOf(L); scene.environmentRotation.set(0, rad(lit.turn), 0);
  key.color.set(L.key[0]); key.intensity = L.key[1] * (atBay() ? PLACES[hourOf(lit.mode)].beam : 1); key.position.copy(at).add(toward(L.key[2] + lit.turn, L.key[3], 4.5)); key.castShadow = lit.shadow;
  rim.color.set(L.rim[0]); rim.intensity = L.rim[1]; rim.position.copy(at).add(toward(L.key[2] + lit.turn + 165, 32, 4)); rim.target = key.target; sky.target = key.target; sky.intensity = 0;
  // Light the floor and wall throw back: from below, in their colours. It keeps faces under a hat readable.
  const wall = stage3 ? new THREE.Color(atBay() ? PLACES[hourOf(lit.mode)].path : sett.colour) : new THREE.Color(0xd8cfc6), white = new THREE.Color(0xffffff);
  bounce.color.copy(white).lerp(wall, .3).multiplyScalar(.55); bounce.groundColor.copy(new THREE.Color(0xf3e2d2)).lerp(wall, .25).multiply(white.lerp(key.color, .5)); bounce.intensity = L.fill;
  gl.toneMappingExposure = L.bright;
  ground.material.opacity = L.shade; ground.visible = lit.shadow && !!shown && !stage3; if (stage3) stage3.visible = !!shown; dirty = true;
}
// Puts the floor under the feet, and the light round the person. See-through things (lashes, lenses) throw no shadow.
function settle() {
  if (!shown) return;
  const all = shown.roots.flatMap(meshes).filter(o => o.visible);
  for (const o of all) { const solid = [].concat(o.material).every(m => !m.transparent || m.alphaTest > 0); o.castShadow = o.isMesh && solid; o.receiveShadow = o.isMesh; }
  const low = all.filter(o => o.isMesh && drawOf(o) && (describe(drawOf(o)).slot === 'shoe' || /(^|_)feet_/i.test(drawOf(o)))), b = box(low.length ? low : all); if (b.isEmpty()) return;
  foot = new THREE.Vector3((b.min.x + b.max.x) / 2, b.min.y - .002, (b.min.z + b.max.z) / 2); wide = reach(); if (aside) return;
  ground.position.copy(foot); key.target.position.set(ground.position.x, b.min.y + .92, ground.position.z); setLight();
}

// ---- the set behind the person: a wall and floor that take the light and shadows, always facing the camera
const SETS = { bay: 1, paper: 1, stucco: 1, tile: 1, brick: 1, wood: 1, concrete: 1 };
let stage3, sett = { kind: 'stucco', colour: '#e8a08c' };
// Repeating soft noise, 0..1, from a few layers of blurred grids.
function noise(n, cells, layers = 4, seed = 1) {
  const out = new Float32Array(n * n); let amp = 1, sum = 0, s = seed * 7919; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let l = 0; l < layers; l++, amp *= .55, cells *= 2) {
    const g = Float32Array.from({ length: cells * cells }, rnd), k = cells / n; sum += amp;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const u = x * k, v = y * k, i = u | 0, j = v | 0, a = u - i, b = v - j, p = a * a * (3 - 2 * a), q = b * b * (3 - 2 * b), I = (i + 1) % cells, J = (j + 1) % cells; out[y * n + x] += amp * ((g[j * cells + i] * (1 - p) + g[j * cells + I] * p) * (1 - q) + (g[J * cells + i] * (1 - p) + g[J * cells + I] * p) * q); }
  }
  for (let i = 0; i < out.length; i++) out[i] /= sum; return out;
}
// A surfaceOf drawn point by point: f gives [shade, height, roughness] for each spot of a square `metres` wide.
function surfaceOf(metres, f, bump) {
  const n = 1024, mk = () => { const c = document.createElement('canvas'); c.width = c.height = n; const x = c.getContext('2d'); return [c, x, x.createImageData(n, n)]; }, A = mk(), B = mk(), R = mk();
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const v = f(x, y, y * n + x, n); [A, B, R].forEach((t, k) => { const d = t[2].data, o = (y * n + x) * 4, z = Math.max(0, Math.min(1, v[k])) * 255; d[o] = d[o + 1] = d[o + 2] = z; d[o + 3] = 255; }); }
  const tex = ([c, x, d], srgb) => { x.putImageData(d, 0, 0); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  return { map: tex(A, 1), bumpMap: tex(B), roughnessMap: tex(R), roughness: 1, bumpScale: bump, metres };
}
const cell = (i, j) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };
const cement = (tone, joint) => { const a = noise(1024, 5, 6, 3), b = noise(1024, 128, 2, 9); return surfaceOf(2, (x, y, i, n) => { const d = joint ? Math.min(x, n - x, y, n - y) : 99, g = d < 4 ? 0 : 1; return [tone * (.84 + a[i] * .3 + (b[i] - .5) * .12) * (g ? 1 : .55), (a[i] * .3 + b[i] * .3 + .4) * g, .86]; }, 1.2); };
const MAKE = {
  paper: () => [null, null],
  stucco: () => { const a = noise(1024, 90, 3, 5), b = noise(1024, 4, 4, 2); return [surfaceOf(1.8, (x, y, i) => [.84 + b[i] * .2, a[i] * .7 + b[i] * .3, .92], 1.5), cement(.86, true)]; },
  tile: () => {
    const b = noise(1024, 6, 3, 4), one = (count, gap) => (x, y, i, n) => { const s = n / count, u = x % s, v = y % s, d = Math.min(u, s - u, v, s - v), t = cell(x / s | 0, y / s | 0); return d < gap ? [.93, .2, .9] : [.8 + t * .17 + b[i] * .05, Math.min(1, .55 + (d - gap) * .09) + (t - .5) * .02, .16 + b[i] * .12]; };
    return [surfaceOf(1.2, one(12, 3), 2.4), surfaceOf(1.6, one(4, 3), 1.4)];
  },
  brick: () => { const a = noise(1024, 48, 4, 6), b = noise(1024, 5, 4, 8); return [surfaceOf(1.6, (x, y, i, n) => { const H = n / 20, W = n / 7, r = y / H | 0, X = (x + (r % 2) * W / 2) % n, u = X % W, v = y % H, d = Math.min(u, W - u, v, H - v), t = cell(X / W | 0, r); return d < 4 ? [.74 + a[i] * .1, .15 + a[i] * .15, .95] : [.74 + t * .18 + b[i] * .14, Math.min(1, .5 + (d - 4) * .06) + a[i] * .22, .84]; }, 5), cement(.72)]; },
  wood: () => {
    const g = noise(1024, 6, 5, 11), f = noise(1024, 64, 2, 12), one = (count, along) => (x, y, i, n) => { const s = n / count, c = along ? y : x, l = along ? x : y, k = c / s | 0, d = Math.min(c % s, s - c % s), t = cell(k, 5), G = g[((l >> 3) + (t * 900 | 0)) % n * n + (c * 2 % n)], F = f[((l >> 4) % n) * n + c]; return d < 2 ? [.3, 0, .9] : [.66 + t * .16 + G * .22 + F * .06, .7 + G * .2, .55 + G * .25]; };
    return [surfaceOf(1.6, one(10), 2.4), surfaceOf(1.6, one(10, 1), 2)];
  },
  concrete: () => { const a = noise(1024, 3, 6, 21), b = noise(1024, 90, 2, 22); return [surfaceOf(2.4, (x, y, i, n) => { const s = n / 2, d = Math.min(x % s, s - x % s, y % s, s - y % s), h = Math.hypot(x % s - s / 2 - (x % s < s / 2 ? -150 : 150), y % s - s / 2 - (y % s < s / 2 ? -150 : 150)); return d < 3 ? [.5, .2, .9] : h < 12 ? [.42, 0, .9] : [.72 + a[i] * .36 + (b[i] - .5) * .08, .7 + b[i] * .2, .72 + a[i] * .2]; }, 1.6), cement(.8)]; },
};
const cut = new Map();
function setBackdrop(to = {}) {
  sett = { ...sett, ...to }; if (!awake) return;
  if (stage3) { scene.remove(stage3); stage3.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); stage3 = null; }
  if (atBay()) {
    stage3 = new THREE.Group(); stage3.userData.hour = lit.mode; const ball = roundabout(view(hourOf(lit.mode)), gainOf(lit.mode) * PLACES[hourOf(lit.mode)].seen, 60); ball.position.y = 1.2; stage3.add(ball); stage3.userData.ball = ball;
    // The walk underfoot fades into the painted one.
    if (!cut.has('walk')) cut.set('walk', cement(.86, true)); const { metres, ...look } = cut.get('walk'), m = new THREE.MeshStandardNodeMaterial({ ...look, color: new THREE.Color(PLACES[hourOf(lit.mode)].path).multiplyScalar(.8), transparent: true, depthWrite: false });
    const g = new THREE.CircleGeometry(16, 96).rotateX(-Math.PI / 2), q = g.attributes.position, u = g.attributes.uv; for (let i = 0; i < q.count; i++) u.setXY(i, q.getX(i) / metres, q.getZ(i) / metres);
    m.opacityNode = smoothstep(13, 3.5, positionLocal.xz.length()); const floor = new THREE.Mesh(g, m); floor.receiveShadow = true; floor.renderOrder = -8; stage3.add(floor); scene.add(stage3);
  } else if (SETS[sett.kind]) {
    const colour = new THREE.Color(sett.colour), paper = sett.kind === 'paper', W = 26, H = 9, back = 1.75, round = paper ? 1.1 : .001, line = []; stage3 = new THREE.Group();
    if (!cut.has(sett.kind)) cut.set(sett.kind, MAKE[sett.kind]());
    const looks = cut.get(sett.kind), sheet = (pts, look, c) => {
      const at = [], uv = [], nor = [], ix = []; let run = 0;
      pts.forEach(([z, y, nz, ny], i) => { if (i) run += Math.hypot(z - pts[i - 1][0], y - pts[i - 1][1]); for (const x of [-W / 2, W / 2]) { at.push(x, y, z); nor.push(0, ny, nz); uv.push(x / (look?.metres || 1), run / (look?.metres || 1)); } if (i) { const k = i * 2; ix.push(k - 2, k - 1, k, k - 1, k + 1, k); } });
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
      const { metres, ...m } = look || { roughness: .95 }, o = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: c.clone().multiplyScalar(.62), envMapIntensity: .9, side: THREE.DoubleSide, ...m })); o.receiveShadow = true; stage3.add(o);
    };
    if (paper) { line.push([14, 0, 0, 1]); for (let i = 0; i <= 24; i++) { const a = i / 24 * Math.PI / 2; line.push([-back - .6 + round - Math.sin(a) * round, round - Math.cos(a) * round, Math.sin(a), Math.cos(a)]); } line.push([-back - .6, H, 1, 0]); sheet(line, null, colour); }
    else { sheet([[14, 0, 0, 1], [-back, 0, 0, 1]], looks[1], sett.kind === 'tile' ? colour.clone().lerp(new THREE.Color(0xffffff), .55) : sett.kind === 'wood' ? new THREE.Color(0xb98d63) : new THREE.Color(0xc9c4bb)); sheet([[-back, 0, 1, 0], [-back, H, 1, 0]], looks[0], colour); }
    scene.add(stage3);
  }
  setLight();
}
const facing = (r, s, c) => { place(); if (stage3 && c === cam) { const p = ground.position; stage3.position.set(p.x, p.y, p.z); if (stage3.userData.ball) stage3.userData.ball.rotation.y = rad(lit.turn); else stage3.rotation.y = Math.atan2(cam.position.x - p.x, cam.position.z - p.z); stage3.updateMatrixWorld(true); } };
const keepPicture = blob => tx('readwrite', s => s.put({ id: 'own-backdrop', blob }), 'thumbs'), ownPicture = () => tx('readonly', s => s.get('own-backdrop'), 'thumbs').then(r => r?.blob, () => null);

// ---- once nothing moves, many slightly different frames are blended: smooth edges, soft shadows, and shade where cloth meets skin
const FRAMES = 48, halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
let still = 0, one, sums, tone, add, reveal, bright, count;
const plate = (node, more) => { const m = new THREE.NodeMaterial(); Object.assign(m, { depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...more }); m.fragmentNode = node; return new THREE.QuadMesh(m); };
const pixels = (w, h, more) => new THREE.RenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, ...more });
// Shadows are drawn once per frame of the renderer's clock, which only runs with the screen: many drawings in one go need their own ticks.
const tick = () => gl._nodes.nodeFrame.update();
function fine(show = 8) {
  const size = gl.getDrawingBufferSize(new THREE.Vector2()), w = size.x, h = size.y;
  if (!one) {
    one = new THREE.RenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 }); sums = [pixels(w, h), pixels(w, h)]; bright = uniform(1); count = uniform(1);
    // Each frame is brought into screen range before it is added, or bright glints would leave jagged edges.
    const c = texture(one.texture, uv()), own = vec4(film(c.rgb.div(c.a.max(1e-4)), bright).mul(c.a), c.a);
    tone = plate(own); add = [0, 1].map(i => plate(own.add(texture(sums[i].texture, uv()))));
    reveal = [0, 1].map(i => plate(texture(sums[i].texture, uv()).div(count)));
  }
  if (one.width !== w || one.height !== h) { one.setSize(w, h); sums.forEach(t => t.setSize(w, h)); still = 0; }
  const i = still++, L = LIGHTS[lit.mode], at = key.target.position, a = halton(i + 1, 2), b = halton(i + 1, 3), hold = key.position.clone(), seen = ground.material.opacity;
  // The lamp has a width, so its shadow softens with distance. The surroundings give part of their light from a new side each frame.
  const wide = lit.mode === 'day' ? 2.2 : 6; key.position.copy(at).add(toward(L.key[2] + lit.turn + (a - .5) * 2 * wide, L.key[3] + (b - .5) * 2 * wide, 4.5));
  if (lit.shadow) { sky.color.copy(L.above ||= above(L)); sky.intensity = airOf(L) * 2.3; sky.position.copy(at).add(toward(halton(i + 1, 5) * 360, 12 + Math.asin(Math.sqrt(halton(i + 1, 7))) * 57.3 * .85, 4.5)); scene.environmentIntensity = airOf(L) * .55; ground.material.opacity = seen * .8; }
  bright.value = L.bright; frameNo.value = i % 64; settled.value = 1;
  cam.setViewOffset(w, h, a - .5, b - .5, w, h);
  if (!scene.matrixWorldAutoUpdate) for (const o of [key, sky]) o.updateMatrixWorld();
  tick(); gl.setRenderTarget(one); gl.render(scene, cam);
  cam.clearViewOffset(); key.position.copy(hold); sky.intensity = 0; scene.environmentIntensity = airOf(L); ground.material.opacity = seen; settled.value = 0;
  const to = i % 2; gl.setRenderTarget(sums[to]); (i ? add[1 - to] : tone).render(gl); gl.setRenderTarget(null);
  // The sum is already in screen range: only the last step to the screen's colours is left.
  if (still >= show) { count.value = still; const was = gl.toneMapping; gl.toneMapping = THREE.NoToneMapping; reveal[to].render(gl); gl.toneMapping = was; }
}
// Several drawings in one go: what is where is worked out once for all of them.
function some(n, show) { scene.updateMatrixWorld(); scene.matrixWorldAutoUpdate = false; try { for (let i = 0; i < n; i++) fine(show); } finally { scene.matrixWorldAutoUpdate = true; } }
// ---- how much is drawn, by what this computer has to spare: another program may hold the graphics card. [drawings per picture, time between pictures,
// dots per dot of the page at rest, and while the view turns]. At rest every step is equally sharp, so that trying a
// better one never shows as a flip between sharp and soft. Below the last step the person stands still, which costs nothing once the picture is done.
const STEPS = [[4, 0, 3, 3], [3, 0, 3, 3], [2, 0, 3, 2.5], [2, 30, 3, 2], [1, 30, 3, 1.5], [1, 45, 3, 1.5], [1, 0, 3, 1.5]], LOW = STEPS.length - 1;
let level = 0, gaps = [], calm = 0, loaded = 0, tried = 0, wait = 4000, turning = 0, dots = 3, seenAt = [], hiddenView = false;
const topDots = () => Math.min(devicePixelRatio, matchMedia('(pointer:coarse)').matches ? 2 : 3);
function measure(now, gap, least = 14) { // once per picture that moved
  if (busy) loaded = now; if (now - loaded < 1500 || gap > 1500) { gaps = []; calm = now; return; } gaps.push(gap); if (gaps.length < (gap > 150 ? 5 : 9)) return; // (what has just been put on is slow the first time)
  const l = [...gaps].sort((a, b) => a - b), mid = l[l.length >> 1], due = Math.max(17, least + 4); gaps = [];
  if (mid > due * 1.4) { if (level < LOW) { if (tried && now - tried < 30000) wait = Math.min(wait * 2, 240000); level = Math.min(LOW, level + (mid > due * 4 ? 3 : mid > due * 2.4 ? 2 : 1)); } calm = now; }
  else if (level && now - calm > wait) { level--; calm = tried = now; }
}
// The view gets as many dots as the step allows. Coarser at once while it turns; sharp again a moment after.
function sharpen(now) {
  const p = [...cam.position.toArray(), ...orbit.target.toArray()]; if (p.some((v, i) => Math.abs(v - seenAt[i]) > 1e-4)) turning = now; seenAt = p;
  const want = Math.min(topDots(), STEPS[level][now - turning < 220 ? 3 : 2]); if (Math.abs(want - dots) > .01) { dots = want; refit(); }
}
// ---- standing alive: the game's idle clip runs on, eyes blink. Each picture blends a few drawings, always the same ones, so the soft light stays and nothing flickers.
let alive = !matchMedia('(prefers-reduced-motion:reduce)').matches, clock = 0, last = 0, eyes = 0, nextBlink = 2;
const lively = () => alive && level < LOW && !!shown?.pose && shown.pose.clip !== 'walk' && !!moveOf(shown.pose);
function idle(now) {
  const gap = now - last, least = Math.max(14, STEPS[level][1], now - turning > 3000 ? 30 : 0); if (gap < least) return; last = now; measure(now, gap, least); // (left alone the person only breathes: half the pictures do)
  const dt = Math.min(gap, 50) / 1000; if (lively()) { clock += dt; applyPose({ ...shown.pose, t: clock, live: 1 }); blink(dt); } follow(dt); drift(dt, now);
  other(() => { if (lively()) { clock += dt; applyPose({ ...shown.pose, t: clock, live: 1 }); blink(dt); } follow(dt); drift(dt, now); });
  dirty = false; still = 0; some(STEPS[level][0], STEPS[level][0]);
}
// Hanging hair trails the head like a weight on a string, and a tilted head lets it hang straight down again.
let hair = { swing: alive, breeze: alive, jewel: alive, cloth: alive }, tail = null;
const windy = () => hair.breeze && !!shown?.pose && shown.roots.some(r => r.userData.hair && meshes(r).some(o => o.visible && o.geometry.attributes.swing));
function follow(dt) {
  sway.time.value += dt; const t = sway.time.value; if (hair.breeze) sway.wind.value.set(.8, 0, .45).multiplyScalar(.02 + .012 * Math.sin(t * .43) + .007 * Math.sin(t * 1.07 + 2)); else sway.wind.value.set(0, 0, 0);
  const h = shown.head; if (!hair.swing || !h) { tail = null; return sway.lag.value.set(0, 0, 0); }
  const top = V().setFromMatrixPosition(h.rest), end = V(0, -.2, -.12), at = top.clone().applyMatrix4(h.by), to = top.clone().add(end).applyMatrix4(h.by), e = new THREE.Euler().setFromRotationMatrix(h.by, 'YXZ'), down = at.add(end.applyAxisAngle(Y, e.y)).sub(to).multiplyScalar(.5);
  tail ||= { x: to.clone().add(down), v: V(), base: down.clone() }; const goal = to.clone().add(down);
  for (let k = Math.ceil(dt / .009), i = 0; i < k; i++) { tail.v.addScaledVector(goal.clone().sub(tail.x), 95 * dt / k).multiplyScalar(Math.exp(-4.2 * dt / k)); tail.x.addScaledVector(tail.v, dt / k); }
  const lag = tail.x.clone().sub(to).sub(tail.base); lag.multiplyScalar(2.4); lag.y *= .3; sway.lag.value.copy(lag.clampLength(0, .06)); // (more than life: the head moves so little that the true swing can't be seen)
}
function setHair(to) { hair = { ...hair, ...to }; hush(); if ('jewel' in to || 'cloth' in to) loosen(); if (!hair.swing) { tail = null; sway.lag.value.set(0, 0, 0); } if (!hair.breeze) sway.wind.value.set(0, 0, 0); other(() => { hush(); if ('jewel' in to || 'cloth' in to) loosen(); tail = null; sway.lag.value.set(0, 0, 0); }); dirty = true; }
// ---- jewelry and loose clothes: the same weight on a string, one for each part of the body they hang on
// Which points of a piece hang free, from the bones the game has for that, and how far down from their hold: read before gather() puts those bones together.
function dangles(root) {
  const all = meshes(root).filter(o => o.geometry.attributes.position), kindOf = o => { const d = drawOf(o); return /(^|_)piercing/i.test(d) ? 'ear' : /(^|_)necklace/i.test(d) ? 'neck' : /(^|_)bracelet(?!prison)/i.test(d) ? 'wrist' : ''; }, put = (o, kind, out) => { o.geometry.setAttribute('loose', new THREE.BufferAttribute(out, 1)); o.geometry.userData.hangs = kind; };
  for (const o of all) if (kindOf(o) === 'wrist') put(o, o.geometry.attributes.position.getX(0) > 0 ? 'L' : 'R', new Float32Array(o.geometry.attributes.position.count).fill(WAY));
  for (const kind of ['ear', 'neck']) { // (all parts of a chain together: they share one length)
    const re = kind === 'ear' ? /^FB_Earring_\w*Root$/i : /^MH_Necklace_\w_Spine/i, ends = new Map(), parts = []; let low = 9, high = -9, any = 0;
    for (const o of all) if (o.isSkinnedMesh && kindOf(o) === kind) {
      const g = o.geometry, p = g.attributes.position, n = p.count, out = new Float32Array(n), by = Array(n), J = [g.attributes.skinIndex, g.attributes.joints_1], W = [g.attributes.skinWeight, g.attributes.weights_1], names = o.skeleton.bones.map(b => re.test(nameOf(b)) && nameOf(b)); parts.push([o, out, by]);
      for (let i = 0; i < n; i++) { const y = p.getY(i); low = Math.min(low, y); high = Math.max(high, y); let rest = 1, most = 0; if (W[1]) for (let c = 0; c < 4; c++) rest -= W[1].getComponent(i, c);
        for (let s = 0; s < 2 && W[s]; s++) for (let c = 0; c < 4; c++) { const b = names[J[s].getComponent(i, c)], w = W[s].getComponent(i, c) * (s ? 1 : rest); if (w && b) { out[i] += w; if (w > most) { most = w; by[i] = b; } } }
        if (out[i] > .5) { any++; const e = ends.get(by[i]) || ends.set(by[i], [9, -9]).get(by[i]); e[0] = Math.min(e[0], y); e[1] = Math.max(e[1], y); } }
    }
    if (!any && !(kind === 'neck' && high - low > .2)) continue; // a choker
    for (const [o, out, by] of parts) {
      const p = o.geometry.attributes.position; for (let i = 0; i < out.length; i++) if (kind === 'neck') out[i] = 1.4 * WAY * Math.min(1.2, (high - low) / .2) * Math.max(0, (high - p.getY(i) - .02) / (high - low - .02)) ** 2;
        else { const e = ends.get(by[i]); out[i] = e && e[1] - e[0] > .015 ? out[i] * Math.max(0, e[1] - p.getY(i)) * .3 * (p.getX(i) < 0 ? -1 : 1) : 0; }
      if (out.some(v => v)) put(o, kind, out);
    }
  }
}
const WAY = .01, CLOTH = o => o.isSkinnedMesh && !o.userData.grown && (['top', 'out', 'bot', 'full'].includes(describe(drawOf(o)).slot) || /(^|_)(cape|apron)/i.test(drawOf(o))) && !/(^|_)(armor|swimsuit|bodysuit|pantsleggings|basebottoms|basetops|bodice|fullbody(scuba|bodysuit)|lingerie)|compression/i.test(drawOf(o));
const onShow = () => shown ? shown.roots.filter(r => !r.userData.hair).flatMap(meshes).filter(o => o.visible && o.geometry.index && o.geometry.attributes.normal) : [], jewels = o => hair.jewel && o.geometry.userData.hangs, sways = o => hair.cloth && CLOTH(o);
// Gives the pieces on show what their shaders need, before they are first drawn.
function loosen() {
  if (!shown) return; const all = onShow(); shown.jewels = all.filter(jewels); shown.cloth = all.filter(sways); stale = performance.now(); task = null; flow.gain.value = 0;
  for (const o of [...shown.jewels, ...shown.cloth]) { const g = o.geometry; if (!g.attributes.loose) g.setAttribute('loose', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1)); const node = g.userData.hangs ? jewelNode : clothNode; for (const m of [].concat(o.material)) if (!m.positionNode) { m.positionNode = node; m.needsUpdate = true; } }
}
// How much room there is in this pose. Cloth may go half as far as it is from the nearest thing that stays put (skin, shoes, bags, sleeves), whatever way it
// goes: such a flow can neither reach the skin nor turn two layers round. Jewelry keeps a list of [way, how far] it may not pass.
function* room() {
  const all = onShow(), own = new Set(shown.jewels.map(drawOf)), fixed = all.filter(o => o.isSkinnedMesh && !CLOTH(o) && !o.geometry.userData.hangs && !own.has(drawOf(o))), worn = all.filter(CLOTH), body = sample(fixed, fixed); if (!body) return;
  if (shown.cloth.length) {
    const more = sample(all.filter(o => o.isSkinnedMesh && o.geometry.userData.hangs)), at = shown.cloth.map(o => posed(o, o.geometry.attributes.normal.array).at), bone = re => { const b = restOf(shown.lead).find(x => re.test(x.name)); return b ? b.rest.elements[13] : 0; }, hip = bone(/^SKEL_Pelvis$/i), chest = bone(/^SKEL_Spine_?3$/i) || hip + .25, knee = bone(BONES.calf('L')), arms = new Map();
    const cell = (x, y, z) => (Math.floor(x / BOX) + 512) * 1048576 + (Math.floor(y / BOX) + 512) * 1024 + Math.floor(z / BOX) + 512;
    shown.cloth.forEach((o, k) => { const s = sleeveOf(o); for (let i = 0; i < s.length; i++) if (s[i] > .5) { const q = at[k].subarray(i * 6, i * 6 + 3), c = cell(...q); (arms.get(c) || arms.set(c, []).get(c)).push(q); } });
    yield; for (const [k, o] of shown.cloth.entries()) {
      const l = o.geometry.attributes.loose, s = sleeveOf(o), q = at[k], p = o.geometry.userData.rest || o.geometry.attributes.position.array;
      for (let i = 0; i < l.count; i++) {
        const y = p[i * 3 + 1], hold = (1 - s[i]) * (1 - ease(hip - .03, chest, y)); l.array[i] = 0; if (hold < .01) continue;
        const most = .008 + .013 * (1 - ease(knee, hip, y)), [a, b, c] = q.subarray(i * 6, i * 6 + 3); let best = (most * 2 + .012) ** 2; const tell = (x, y, z) => { const d = (x - a) ** 2 + (y - b) ** 2 + (z - c) ** 2; if (d < best) best = d; };
        for (const from of [body, more]) if (from) for (let r = 0; r < 4 && (r < 2 || ((r - 1) * BOX) ** 2 < best); r++) from.near(a, b, c, r, j => tell(from.pts[j], from.pts[j + 1], from.pts[j + 2]));
        for (let e = -1; e < 2; e++) for (let f = -1; f < 2; f++) for (let g = -1; g < 2; g++) for (const t of arms.get(cell(a + e * BOX, b + f * BOX, c + g * BOX)) || []) tell(t[0], t[1], t[2]);
        l.array[i] = hold * Math.max(0, Math.sqrt(best) - .012) / 2;
      }
      l.needsUpdate = true; yield;
    }
  }
  const over = shown.jewels.length && sample(worn), lists = new Map();
  for (const o of shown.jewels) {
    const g = o.geometry, at = g.attributes.loose, l = at.array, free = g.userData.free ||= l.slice(), n = l.length, p = g.attributes.position, u = o.userData, v = V(), chain = g.userData.hangs === 'neck', q = o.isSkinnedMesh ? posed(o, g.attributes.normal.array).at : new Float32Array(n * 6), step = chain ? 1 : Math.ceil(n / 900), d = drawOf(o), ends = lists.get(d) || lists.set(d, [new Map(), new Map()]).get(d), top = Math.max(...free.map(Math.abs));
    if (!o.isSkinnedMesh) { o.updateWorldMatrix(true, false); for (let i = 0; i < n; i++) v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).toArray(q, i * 6); }
    for (let i = 0; i < n; i += step) {
      const far = Math.abs(free[i]), near = []; if (far < top * (g.userData.hangs === 'ear' ? .4 : .04)) continue; const [x, y, z] = q.subarray(i * 6, i * 6 + 3), to = ends[free[i] < 0 ? 1 : 0]; let close = null, room = far;
      const outer = w => !close || w[0] * close.w[0] + w[1] * close.w[1] + w[2] * close.w[2] > 0;
      for (const from of [body, over]) if (from) { let best = null; for (let r = 0; r < 2; r++) from.near(x, y, z, r, j => {
        const t = from.pts, a = x - t[j], b = y - t[j + 1], c = z - t[j + 2], len = Math.hypot(t[j + 3], t[j + 4], t[j + 5]) || 1, w = [t[j + 3] / len, t[j + 4] / len, t[j + 5] / len], s = a * w[0] + b * w[1] + c * w[2], e = Math.hypot(a, b, c), one = { w, s, e, cloth: from === over };
        if (one.cloth && chain && (outer(w) ? s < -.003 : s > 0)) { room = Math.min(room, Math.max(0, e - .003) / 2); return; }
        if (!best || e < best.e) best = one; if (e * e - s * s < .006 ** 2) near.push(one); }); if (best) near.push(best); if (from === body) close = best; }
      // A chain stays on what it lies on; under a collar or lapel it moves less the closer that is. Everything else goes as one and keeps clear of both sides.
      const on = []; for (const { w, s, cloth } of near) if (s > -.004) on.push([-w[0], -w[1], -w[2], s]); else if (cloth && !chain && s > -.02) on.push([...w, -s]);
      if (chain) l[i] = room; if (room > (chain ? .002 : 0)) for (const [a, b, c, s] of on) { const lim = Math.max(0, s * .8 - .0006) / room, k = [a, b, c].map(v => Math.round(v * 3)).join(); if (lim < 1.5 && !(to.get(k)?.[3] <= lim)) to.set(k, [a, b, c, lim]); }
    }
    at.needsUpdate = true; u.go ||= [V(), V()]; yield;
  }
  for (const o of shown.jewels) o.userData.ends = lists.get(drawOf(o)).map(m => [...m.values()]);
}
// The nearest a piece can come to where its weight pulls it.
function within(d, ends) {
  for (let k = 0; k < 10; k++) for (const [x, y, z, lim] of ends) { const e = d.x * x + d.y * y + d.z * z - lim; if (e > 0) { d.x -= x * e; d.y -= y * e; d.z -= z * e; } }
  let t = 1; for (const [x, y, z, lim] of ends) { const e = d.x * x + d.y * y + d.z * z; if (e > lim + .05) t = Math.min(t, (lim + .05) / e); } return d.multiplyScalar(t);
}
let bobs = new Map(), stale = 0, astir = false, task = null; // `stale`: the pose has changed since room() last looked
const HANGS = { ear: ['head', [0, 0, .09], 150, 3.2, 260], neck: ['chest', [0, -.1, .14], 110, 3.4, 260], L: ['L', [], 160, 5, 90], R: ['R', [], 160, 5, 90], cloth: ['hips', [0, -.3, 0], 55, 3.6, 150] };
// How far a weight on that part of the body is behind, 1 being as far as it may go.
function behind(name, dt) {
  const [part, off, pull, slow, gain] = HANGS[name], h = shown.drive?.[part]; if (!h) return V(); const goal = V().setFromMatrixPosition(h.rest).add(V(...off)).applyMatrix4(h.by); let b = bobs.get(name); if (!b) bobs.set(name, b = { x: goal.clone(), v: V() });
  const lag = b.x.clone().sub(goal); if (lag.length() > 1.6 / gain) b.x.copy(goal).add(lag.setLength(1.6 / gain));
  for (let k = Math.ceil(dt / .009), i = 0; i < k; i++) { b.v.addScaledVector(goal.clone().sub(b.x), pull * dt / k).multiplyScalar(Math.exp(-slow * dt / k)); b.x.addScaledVector(b.v, dt / k); }
  lag.copy(b.x).sub(goal).multiplyScalar(gain); if (lag.length() > .02 || b.v.length() * gain > .1) astir = true; lag.y *= name === 'cloth' ? 0 : name.length > 1 ? .2 : 1; const s = lag.length(); return s ? lag.multiplyScalar(Math.tanh(s) / s) : lag;
}
const stirs = () => !!shown && !!(shown.jewels?.length || shown.cloth?.length) && (astir || !!stale || hair.breeze && !!shown.pose && !!shown.cloth.length);
function hush() { flow.lag.value.set(0, 0, 0); flow.gain.value = 0; for (const o of shown?.jewels || []) o.userData.go?.forEach(v => v.set(0, 0, 0)); }
function drift(dt, now) {
  if (!shown?.jewels || !(shown.jewels.length || shown.cloth.length)) return; if (stale && now - stale > 120) { task ||= room(); for (const t = performance.now(); stale && performance.now() - t < 5;) if (task.next().done) { task = null; stale = 0; } } astir = false;
  const gain = flow.gain.value = stale ? 0 : Math.min(1, flow.gain.value + dt / .35), lags = new Map(), lag = k => lags.get(k) || lags.set(k, behind(k, dt)).get(k);
  if (shown.cloth.length) flow.lag.value.copy(lag('cloth'));
  for (const o of shown.jewels) { const u = o.userData; u.go?.forEach((v, i) => { v.copy(lag(o.geometry.userData.hangs)).multiplyScalar(gain); if (!stale && gain) within(v, u.ends?.[i] || []); }); }
  if (!astir && !stale && !lively() && !windy()) { hush(); flow.gain.value = 1; dirty = true; }
}
// Shut in a tenth of a second, open a little slower; every two to six seconds.
function blink(gap) {
  nextBlink -= gap; const t = -nextBlink, w = t < 0 ? 0 : t < .08 ? t / .08 : t < .11 ? 1 : t < .27 ? 1 - (t - .11) / .16 : 0; if (t >= .27) nextBlink = 2 + Math.random() * 4;
  if (w !== eyes) lidsTo(w);
}
// How the light falls differently on shut lids: the slope of the skin shut, less its slope open.
function turned(g, u) {
  const ix = g.index.array, at = new Map(u.ix.map((n, i) => [n, i])), p = g.attributes.position, of = shut => { const out = new Float32Array(u.ix.length * 3), q = n => { const i = at.get(n); return i === undefined ? V().fromBufferAttribute(p, n) : V().fromArray(u.open, i * 3).addScaledVector(V().fromArray(u.go, i * 3), shut); };
    for (let i = 0; i < ix.length; i += 3) { const t = [ix[i], ix[i + 1], ix[i + 2]]; if (!t.some(n => at.has(n))) continue; const [a, b, c] = t.map(q), n = b.sub(a).cross(c.sub(a)); for (const e of t) if (at.has(e)) { const k = at.get(e) * 3; out[k] += n.x; out[k + 1] += n.y; out[k + 2] += n.z; } }
    for (let k = 0; k < out.length; k += 3) { const d = Math.hypot(out[k], out[k + 1], out[k + 2]) || 1; out[k] /= d; out[k + 1] /= d; out[k + 2] /= d; } return out; };
  const open = of(0); return of(1 - CALM.eyelid_close).map((v, i) => v - open[i]);
}
function lidsTo(w) {
  eyes = w; const from = CALM.eyelid_close, k = (1 - from) * w, bow = x => 4 * x * (1 - x), b = bow(from + k) - bow(from) * (1 - w); // (open eyes are kept without the halfway shape)
  for (const o of shown.roots.flatMap(meshes)) { const g = o.geometry, u = g.userData.shut; if (!u || !o.visible) continue; const p = g.attributes.position; u.open ||= Float32Array.from(u.ix.flatMap(n => [p.getX(n), p.getY(n), p.getZ(n)]));
    u.ix.forEach((n, i) => { i *= 3; p.setXYZ(n, u.open[i] + u.go[i] * k + u.mid[i] * b, u.open[i + 1] + u.go[i + 1] * k + u.mid[i + 1] * b, u.open[i + 2] + u.go[i + 2] * k + u.mid[i + 2] * b); }); p.needsUpdate = true;
    const l = g.attributes.normal; if (!o.isSkinnedMesh || !l) continue; u.was ||= Float32Array.from(u.ix.flatMap(n => [l.getX(n), l.getY(n), l.getZ(n)])); u.face ||= turned(g, u);
    u.ix.forEach((n, i) => { const [a, b, c] = [0, 1, 2].map(e => u.was[i * 3 + e] + u.face[i * 3 + e] * w), d = Math.hypot(a, b, c) || 1; l.setXYZ(n, a / d, b / d, c / d); }); l.needsUpdate = true; }
}
function setAlive(on) { alive = !!on; if (!shown) return; if (eyes) lidsTo(0); if (!on) applyPose(shown.pose); other(() => { if (eyes) lidsTo(0); if (!on) applyPose(shown.pose); }); dirty = true; }
// A drawing read back as a picture, first row on top. `scene` is drawn by `c` and brought into screen range.
async function developed(w, h, sc, c, samples = 4, toned = true) {
  const raw = new THREE.RenderTarget(w, h, { type: THREE.HalfFloatType, samples }), out = new THREE.RenderTarget(w, h, { depthBuffer: false }), px = texture(raw.texture, uv()), k = px.a.max(1e-4), e = uniform(gl.toneMappingExposure);
  const q = plate(vec4(sRGBTransferOETF(toned ? film(px.rgb.div(k), e) : px.rgb.div(k)), px.a)), was = gl.getClearAlpha(); gl.setClearAlpha(0);
  tick(); gl.setRenderTarget(raw); gl.render(sc, c); gl.setRenderTarget(out); q.render(gl); gl.setRenderTarget(null); gl.setClearAlpha(was);
  const got = new Uint8ClampedArray((await gl.readRenderTargetPixelsAsync(out, 0, 0, w, h)).buffer); raw.dispose(); out.dispose(); q.material.dispose();
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d'), im = new ImageData(w, h);
  if (gl.backend.isWebGPUBackend) im.data.set(got.subarray(0, w * h * 4)); else for (let y = 0; y < h; y++) im.data.set(got.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
  g.putImageData(im, 0, 0); return cv;
}

// ---- scene
let gl, awake = false, waking = null, scene, cam, orbit, canvas, dirty = true, framed = '', shown = null;
let live = new Map(); // pack id -> Promise<[scene roots]>
function box(objs) {
  const b = new THREE.Box3(), one = new THREE.Box3();
  for (const o of objs) {
    o.updateWorldMatrix(true, false);
    if (o.isSkinnedMesh) { o.skeleton.update(); o.computeBoundingBox(); one.copy(o.boundingBox); }
    else { o.geometry.computeBoundingBox(); one.copy(o.geometry.boundingBox); }
    b.union(one.applyMatrix4(o.matrixWorld));
  }
  return b;
}
function aim(c, b, pad = 1.12) {
  const s = b.getSize(new THREE.Vector3()), mid = b.getCenter(new THREE.Vector3()), t = Math.tan(c.fov * Math.PI / 360);
  const d = Math.max(s.y / 2 / t, Math.max(s.x, s.z) / 2 / t / c.aspect, .05) * pad + s.z / 2;
  c.position.set(mid.x + d * .22, mid.y + d * .04, mid.z + d); c.near = d / 100; c.far = d * 20; c.lookAt(mid); c.updateProjectionMatrix();
  return mid;
}
// Draws with WebGPU, or with WebGL 2 where a browser has none. Resolves once the graphics card answers.
function setup() {
  if (waking) return waking;
  gl = new THREE.WebGPURenderer({ antialias: false, alpha: true, powerPreference: 'high-performance', forceWebGL: /[?&]webgl\b/.test(location.search) });
  scene = new THREE.Scene();
  gl.library.addToneMapping(film, THREE.CustomToneMapping); gl.toneMapping = THREE.CustomToneMapping; gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.PCFShadowMap;
  key = new THREE.DirectionalLight(); rim = new THREE.DirectionalLight(); sky = new THREE.DirectionalLight(); bounce = new THREE.HemisphereLight(); key.castShadow = true;
  const sh = key.shadow, c = sh.camera; sh.mapSize.set(3072, 3072); sh.normalBias = .012; sh.bias = -.0004; sh.radius = 3; c.left = c.bottom = -2; c.right = c.top = 2; c.near = .5; c.far = 14;
  ground = new THREE.Mesh(new THREE.CircleGeometry(6, 64).rotateX(-Math.PI / 2), new THREE.ShadowMaterial()); ground.receiveShadow = true; ground.visible = false;
  const hs = sky.shadow; sky.castShadow = true; hs.mapSize.set(1024, 1024); hs.normalBias = .02; hs.bias = -.0006; hs.radius = 2; Object.assign(hs.camera, { left: -1.35, bottom: -1.35, right: 1.35, top: 1.35, near: .5, far: 14 }); sky.intensity = 0;
  scene.add(key, key.target, rim, sky, bounce, ground); scene.onBeforeRender = facing;
  cam = new THREE.PerspectiveCamera(28, 1, .01, 100);
  return waking = gl.init().then(() => { awake = true; setBackdrop(); });
}
// ---- moving in on the part being dressed. [bones to look at, how far above them, how much to show, in metres]
const NEAR = { head: [['SKEL_Head'], .045, .46], neck: [['SKEL_Neck_1', 'SKEL_Neck1', 'SKEL_Head'], -.01, .5], torso: [['SKEL_Spine2', 'SKEL_Spine3'], .06, 1], legs: [['SKEL_L_Calf', 'SKEL_R_Calf'], .12, 1.3], feet: [['SKEL_L_Foot', 'SKEL_R_Foot'], -.01, .56], hand: [['SKEL_L_Hand'], -.05, .42] };
const PART = { hat: 'head', eye: 'head', mask: 'head', ear: 'head', pierce: 'head', teeth: 'head', hair: 'head', beard: 'head', make: 'head', neck: 'neck', top: 'torso', out: 'torso', bot: 'legs', shoe: 'feet', sock: 'feet', toe: 'feet', wrist: 'hand', brace: 'hand', ring: 'hand', glove: 'hand', nail: 'hand' };
let glide = null, close = null; // `close`: the last move in, so that it can be made again when what it looks at grows
function focus(slot) {
  if (!shown) return;
  const seen = shown.roots.flatMap(meshes).filter(o => o.visible), bones = new Map(); shown.lead?.traverse(b => { if (b.isBone && !bones.has(b.name)) bones.set(b.name, b); });
  const at = n => bones.has(n) ? new THREE.Vector3().setFromMatrixPosition(bones.get(n).matrixWorld) : null, half = Math.tan(cam.fov * Math.PI / 360); let [names, up, span] = NEAR[PART[slot]] || [], to, far; const part = PART[slot];
  if (names) {
    let pts = names.map(at).filter(Boolean); if (names.length > 1 && !/^SKEL_[LR]_/.test(names[0])) pts = pts.slice(0, 1);
    // A bracelet or ring may be on either hand: look at the one that wears it.
    if (PART[slot] === 'hand') { const own = seen.filter(o => drawOf(o) && describe(drawOf(o)).slot === slot), other = at('SKEL_R_Hand'); if (own.length && other && pts[0]) { const c = box(own).getCenter(new THREE.Vector3()); if (c.distanceTo(other) < c.distanceTo(pts[0])) pts = [other]; } }
    if (pts.length) { to = pts.reduce((a, b) => a.add(b), new THREE.Vector3()).divideScalar(pts.length); 
      // More is shown where the piece, or for a top the head, would be cut off.
      let lo = to.y + up - span / 2, hi = lo + span, side = 0; const kind = o => drawOf(o) && describe(drawOf(o)).slot, has = (...l) => seen.filter(o => l.includes(kind(o))), own = part === 'feet' ? has('shoe', slot) : /^(torso|legs)$/.test(part) || slot === 'hat' ? has(slot) : [], b = own.length ? box(own) : null;
      if (/^(torso|neck|head)$/.test(part)) { const top = seen.filter(o => { let r = o; while (r && !r.userData.hair) r = r.parent; return r || kind(o) === 'hat'; }); hi = Math.max(at('SKEL_Head')?.y + .2 || hi, top.length ? box(top).max.y : hi) + .08; if (part === 'torso') for (const [n, x] of bones) if (/^SKEL_[LR]_Finger/.test(n)) lo = Math.min(lo, x.matrixWorld.elements[13] - .07); }
      if (b) { lo = Math.min(lo, b.min.y - .04); hi = Math.max(hi, b.max.y + .05); } if (part === 'legs') lo = Math.min(lo, ...['L', 'R'].map(k => at(`SKEL_${k}_Foot`)?.y - .19 || lo));
      if (part === 'feet') { const f = b || new THREE.Box3().setFromPoints(pts).expandByScalar(.14); const s = f.getSize(new THREE.Vector3()), w = across(); f.getCenter(to); side = (Math.abs(w.x) * s.x + Math.abs(w.z) * s.z + .04) / 2 / half / cam.aspect + (Math.abs(w.z) * s.x + Math.abs(w.x) * s.z) / 2; }
      to.y = (lo + hi) / 2; span = hi - lo; far = Math.max(span / 2 / half / Math.min(1, cam.aspect * 1.15), side); }
  }
  if (!to) { const b = both(box(seen)), z = b.getSize(new THREE.Vector3()); to = b.getCenter(new THREE.Vector3()); far = Math.max(z.y / 2 / half, Math.max(z.x, z.z) / 2 / half / cam.aspect) * 1.12 + z.z / 2; }
  if (paired()) { to.x = ground.position.x; to.z = ground.position.z; far = Math.max(far, (names ? Math.max(...sides()) + Math.max(.27, span * .3) : wide + pair.wide + .03) / half / cam.aspect * 1.03 + .2); pair.full = names ? 0 : far; if (names) to.y += Math.max(0, far * half - span / 2) * ({ feet: .6, legs: 0 }[PART[slot]] ?? -.6); } // (the view is as wide as two: what is looked at stays near its edge)
  const d = cam.position.clone().sub(orbit.target), turn = Math.atan2(d.x, d.z), end = to.clone().add(new THREE.Vector3(Math.sin(turn), .05, Math.cos(turn)).normalize().multiplyScalar(far));
  glide = { t: performance.now(), p: cam.position.clone(), q: orbit.target.clone(), end, to, ms: matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 450 }; cam.near = .02; cam.updateProjectionMatrix(); dirty = true; if (!solo) close = { slot, end, to, who: framed };
}
// The same move in again, after a change of clothes or of the picture's shape: only while the view is as that move left it, and only if it would show clearly more or less.
function again() {
  const c = close; if (!c || !shown || paired() || c.who !== framed) return; const p = glide?.end || cam.position, q = glide?.to || orbit.target, l = c.end.distanceTo(c.to), d = p.clone().sub(q);
  if (q.distanceTo(c.to) > .005 || Math.abs(d.length() - l) > .01 || Math.abs(d.y / l - .05) > .06) return;
  const was = glide; focus(c.slot); if (Math.abs(close.to.y - c.to.y) < .015 && Math.abs(close.end.distanceTo(close.to) - l) < l * .02) { glide = was; close = c; }
}
// What was asked to be looked at last, and whether someone has turned, moved or zoomed the view since.
// After a look at a tattoo the next shelf is seen from the front again (it gives 0 then).
let looked = null, strayed = false, inked = false; const lookAt = slot => {
  looked = { slot, framed }; strayed = false; const back = inked && slot !== 'tat' && !!shown; inked = false; focus(slot); if (!back || !glide) return;
  const g = glide, from = g.p.clone().sub(g.q), a = Math.atan2(from.x, from.z), l = Math.hypot(g.end.x - g.to.x, g.end.z - g.to.z), up = g.end.y - g.to.y; g.end = g.to.clone().add(V(0, up, l)); g.round = [a, 0, Math.hypot(from.x, from.z), l, from.y, up]; if (close) close.end = g.end; return 0;
}, reframe = () => { if (strayed && shown) lookAt(looked?.framed === framed ? looked.slot : ''); };
function slide() {
  if (!glide) return; const g = glide, k = g.ms ? Math.min(1, (performance.now() - g.t) / g.ms) : 1, e = 1 - Math.pow(1 - k, 3);
  orbit.target.lerpVectors(g.q, g.to, e); dirty = true;
  if (g.round) { const [a, b, r, s, h, i] = g.round, w = a + (b - a) * e, l = r + (s - r) * e; cam.position.set(orbit.target.x + Math.sin(w) * l, orbit.target.y + h + (i - h) * e, orbit.target.z + Math.cos(w) * l); } // around the person, not through
  else cam.position.lerpVectors(g.p, g.end, e); if (k === 1) glide = null;
}
// Moves around to a tattoo: to the side its skin faces as the person stands now. Gives the turn from the front in degrees, or null where it cannot tell.
async function seeInk(id) {
  const d = disk?.skins.get(id), who = framed; if (!shown || !d || paired()) return null;
  const o = skins().find(o => AREA[d.area]?.test(drawOf(o))), g = o?.geometry, at = g?.attributes[['uv', 'uv1', 'uv2'][d.uv || 0]]; if (!at) return null;
  const im = await picture(id).catch(() => null); if (!im || framed !== who || !shown || paired()) return null;
  const N = 128, c = new OffscreenCanvas(N, N), x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, N, N); const ink = x.getImageData(0, 0, N, N).data, [x0, y0, x1, y1] = d.on;
  const ix = g.userData.faces || g.index?.array, n = ix ? ix.length : at.count, P = [V(), V(), V()], way = V(), mid = V(), e1 = V(), e2 = V(), b = new THREE.Box3(); let all = 0; o.updateWorldMatrix(true, false);
  for (let t = 0; t < n; t += 3) {
    const f = [0, 1, 2].map(k => ix ? ix[t + k] : t + k), u = ((at.getX(f[0]) + at.getX(f[1]) + at.getX(f[2])) / 3 - x0) / (x1 - x0), v = ((at.getY(f[0]) + at.getY(f[1]) + at.getY(f[2])) / 3 - y0) / (y1 - y0);
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1) || ink[((v * N | 0) * N + (u * N | 0)) * 4 + 3] < 50) continue;
    f.forEach((i, k) => o.getVertexPosition(i, P[k]).applyMatrix4(o.matrixWorld)); e1.subVectors(P[1], P[0]); e2.subVectors(P[2], P[0]); e1.cross(e2); const a = e1.length(); if (!a) continue;
    all += a; way.add(e1); P.forEach(p => { mid.addScaledVector(p, a / 3); b.expandByPoint(p); });
  }
  if (!all) return null; mid.divideScalar(all);
  const from = cam.position.clone().sub(orbit.target), now = Math.atan2(from.x, from.z); let turn = Math.hypot(way.x, way.z) > all * .2 ? Math.atan2(way.x, way.z) : now; // (a design that goes all the way around has no side)
  // The body in front of an arm, or one leg in front of the other, would hide it: then the nearest side that is free.
  const spot = spots(shown.who)?.at.get(id) || '', arm = /arm|hand/i.test(spot), leg = /thigh|lower leg|foot/i.test(spot), posts = [];
  if (arm || leg) { const S = /^left/i.test(spot) ? 'R' : 'L', want = arm ? ['SKEL_Pelvis', 'SKEL_Spine2'] : [`SKEL_${S}_Thigh`, `SKEL_${S}_Calf`, `SKEL_${S}_Foot`]; shown.lead?.traverse(q => { if (q.isBone && want.includes(nameOf(q))) posts.push(V().setFromMatrixPosition(q.matrixWorld)); }); }
  const free = w => { const s = Math.sin(w), k = Math.cos(w); return posts.every(p => { const x = p.x - mid.x, z = p.z - mid.z, ahead = x * s + z * k; return ahead <= .02 || Math.abs(x * k - z * s) > (arm ? .19 : .1); }); };
  for (const off of [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90]) if (free(turn + rad(off))) { turn += rad(off); break; }
  const z = b.getSize(V()), half = Math.tan(cam.fov * Math.PI / 360), span = Math.max(.75, z.y * 1.5, Math.max(z.x, z.z) * 1.5), far = span / 2 / half / Math.min(1, cam.aspect * 1.15), up = far * .06;
  let go = turn - now; go = Math.atan2(Math.sin(go), Math.cos(go)); const end = V(mid.x + Math.sin(turn) * far, mid.y + up, mid.z + Math.cos(turn) * far);
  close = null; strayed = false; inked = true; glide = { t: performance.now(), p: cam.position.clone(), q: orbit.target.clone(), end, to: mid, round: [now, now + go, Math.hypot(from.x, from.z), far, from.y, up], ms: matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 650 }; cam.near = .02; cam.updateProjectionMatrix(); dirty = true;
  return Math.atan2(Math.sin(turn), Math.cos(turn)) * 180 / Math.PI;
}
// A finished picture, w by h, of what is on show: as framed now, or the whole person.
async function photo(w, h, whole) {
  if (!shown) return null;
  const own = sett.kind === 'own' && await ownPicture(), back = own && await createImageBitmap(own).catch(() => null);
  const at = cam.position.clone(), to = orbit.target.clone(), near = cam.near, moving = glide, cv = document.createElement('canvas'), g = cv.getContext('2d'); cv.width = w; cv.height = h;
  if (eyes) lidsTo(0); hush(); other(() => { if (eyes) lidsTo(0); hush(); }); solo = !!whole; // (a photo has everything hang as it does at rest; the picture of a saved look shows its one person)
  try {
    gl.setPixelRatio(1); gl.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
    if (whole) { focus(''); glide.ms = 0; slide(); cam.lookAt(orbit.target); cam.updateMatrixWorld(); }
    still = 0; some(FRAMES);
    if (back) { const k = Math.max(w / back.width, h / back.height); g.drawImage(back, (w - back.width * k) / 2, (h - back.height * k) / 2, back.width * k, back.height * k); back.close(); } else { g.fillStyle = '#c9ced1'; g.fillRect(0, 0, w, h); }
    g.drawImage(gl.domElement, 0, 0, w, h);
  } finally { solo = false; cam.position.copy(at); orbit.target.copy(to); cam.near = near; glide = moving; orbit.update(); refit(); dirty = true; }
  return cv;
}
let refit = () => {};
function init(host) {
  const ready = setup(); canvas = gl.domElement; host.append(canvas);
  orbit = new OrbitControls(cam, canvas); orbit.enableDamping = true; orbit.zoomToCursor = true; orbit.addEventListener('change', () => dirty = true); orbit.addEventListener('start', () => strayed = true);
  // Seen from the height of the knees up to a bit above the head, never from under the floor.
  const turnTo = orbit.update.bind(orbit); orbit.minPolarAngle = Math.PI * .3; orbit.update = dt => { orbit.maxPolarAngle = Math.acos(THREE.MathUtils.clamp((ground.position.y + .05 - orbit.target.y) / cam.position.distanceTo(orbit.target), -.1, 0)); return turnTo(dt); };
  for (const n of ['pointerdown', 'wheel']) canvas.addEventListener(n, () => glide = null, { passive: true });
  const size = () => { if (!awake) return; const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return; gl.setPixelRatio(Math.min(topDots(), dots)); gl.setSize(w, h); const was = cam.aspect; cam.aspect = w / h; cam.updateProjectionMatrix(); dirty = true; if (Math.abs(was - cam.aspect) > .01) again(); };
  new ResizeObserver(size).observe(host); size(); refit = size; new IntersectionObserver(l => { hiddenView = !l.at(-1).isIntersecting; }).observe(host);
  return ready.then(() => { size(); gl.setAnimationLoop(now => { if (half || hiddenView) return; if (veil && !veil.live && !busy && shown && shown.who === veil.who) { veil.live = 1; const v = veil, out = () => v === veil && unveil(); requestAnimationFrame(() => (gl.backend.device?.queue.onSubmittedWorkDone() || Promise.resolve()).then(out, out)); } slide(); orbit.update(); steady(); sharpen(now); if (level === LOW && now - calm > wait && !busy) { level = LOW - 1; calm = tried = now; } if (level < LOW) { if (lively() || windy() || stirs() || other(() => lively() || windy() || stirs())) return idle(now); } else if (eyes || other(() => eyes)) { if (eyes) lidsTo(0); other(() => { if (eyes) lidsTo(0); }); dirty = true; } if (dirty) { dirty = false; const n = Math.min(4, STEPS[level][0] + 1); if (now - last < 1000) measure(now, now - last); last = now; still = 0; some(n, n); still = -6; } else if (still < 0) { if (!++still) still = 0; } else if (shown && still < FRAMES) fine(); }); });
}
// Hair, beards and piercings are pictured on a plain clay head of the one they are for, nails on a clay hand or foot: loaded once per person, without pictures.
const busts = new Map(), CLAY = { head: /(^|_)head_(?!.*teeth)/i, hand: /(^|_)hand_/i, feet: /(^|_)feet_/i }; let clay;
async function bust(pack, roots, part = 'head') {
  const id = pack.who + part;
  if (busts.disk !== disk) { for (const b of busts.values()) b.then(g => g?.traverse(o => o.geometry?.dispose())); busts.clear(); busts.disk = disk; }
  if (!busts.has(id)) busts.set(id, (async () => {
    const from = [...disk.packs.values()].find(p => p.who === pack.who && p.head), root = await parse(await fileAt(from.dir + '/' + from.files[0]), {}), g = new THREE.Group(); root.updateMatrixWorld(true);
    for (const o of meshes(root)) if (CLAY[part].test(drawOf(o))) {
      const a = o.geometry.attributes, geo = new THREE.BufferGeometry(), eye = /eyes/i.test(drawOf(o)); geo.setIndex(o.geometry.index?.clone() || null); geo.setAttribute('position', a.position.clone()); geo.setAttribute('normal', a.normal.clone());
      geo.setAttribute('uv', eye ? new THREE.BufferAttribute(new Float32Array(a.position.count * 2), 2) : a.uv.clone()); // the eyes stay plain
      const m = new THREE.Mesh(geo, clay); m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); g.add(m);
    }
    free(root); return g;
  })().catch(() => null));
  if (!clay) {
    const c = document.createElement('canvas'); c.width = c.height = 1024; const t = new THREE.CanvasTexture(c); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    clay = new THREE.MeshStandardNodeMaterial({ map: t, roughness: .8 }); clay.customProgramCacheKey = () => 'clay';
  }
  const g = await busts.get(id); if (!g) return null;
  // The short hair painted on the skin belongs to the style: without it a buzz cut is only a few dots.
  const x = clay.map.image.getContext('2d'), f = rootsOf(pack), hair = f && await shade({ ...f, colour: rootColour(roots) }).catch(() => null);
  x.fillStyle = '#8f857b'; x.fillRect(0, 0, 1024, 1024); x.globalAlpha = f?.o ?? 1; if (hair) x.drawImage(hair, 0, 0, 1024, 1024); x.globalAlpha = 1; clay.map.needsUpdate = true;
  g.children.forEach(m => m.material = clay); return g;
}
// Small and thin things are pictured from close by. Slot -> the clay part under it; '' has none, and 'pad' lies on a dark or pale pad, whichever it stands out on.
const CLOSE = { pierce: 'head', ear: 'head', nail: 'hand', toe: 'feet', glove: '', neck: 'pad', brace: 'pad', eye: 'pad' };
function closeUp(c, slot, mine, clayPart) {
  const hand = mine.some(o => /_fr1_/.test(drawOf(o))) ? 1 : -1; // the glove whose print is not mirrored
  box(mine); let at = [], out = new THREE.Vector3(); const v = new THREE.Vector3();
  for (const o of mine) { const g = o.geometry.attributes, turned = new THREE.Matrix3().getNormalMatrix(o.matrixWorld); for (let i = 0; i < g.position.count; i++) at.push([o.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(o.matrixWorld), g.normal ? v.fromBufferAttribute(g.normal, i).applyMatrix3(turned).toArray() : [0, 0, 0]]); }
  let b = new THREE.Box3().setFromPoints(at.map(p => p[0])), mid = b.getCenter(new THREE.Vector3()), dir, least = 0;
  // one of a pair is enough: both would be two dots far apart
  if (/pierce|ear|nail|toe|glove/.test(slot) && b.min.x < -.03 && b.max.x > .03) { const s = slot === 'glove' ? hand : 1; at = at.filter(p => p[0].x * s > .02); b.setFromPoints(at.map(p => p[0])); b.getCenter(mid); }
  if (slot === 'toe') { dir = toward(12, 50); least = .05; }
  else if (slot === 'nail') { for (const p of at) out.add(v.fromArray(p[1])); dir = out.normalize(); least = .05; } // the way the nails face
  else if (/pierce|ear/.test(slot)) { const h = clayPart ? box(clayPart.children).getCenter(new THREE.Vector3()) : new THREE.Vector3(), a = Math.atan2(mid.x - h.x, mid.z - h.z) * 180 / Math.PI; dir = toward(a * .75 + (a < 0 ? -20 : 20), 4); least = .036; }
  else dir = slot === 'glove' ? toward(65 * hand, 10) : slot === 'neck' ? toward(8, 10) : toward(13, 3);
  if (slot === 'neck') at = at.filter(p => p[0].z > mid.z); // the front: the chain and what hangs from it
  // as near as it goes
  c.position.copy(dir); c.up.set(0, 1, 0); c.lookAt(0, 0, 0); c.updateMatrixWorld(); const back = c.matrixWorld.clone().invert(), f = new THREE.Box3().setFromPoints(at.map(p => p[0].clone().applyMatrix4(back))), size = f.getSize(new THREE.Vector3()), to = f.getCenter(new THREE.Vector3());
  let half = Math.max(size.x, size.y, least) / 2; if (slot === 'neck' && size.y > size.x) { half = size.x / 2; to.y = f.min.y + half * .96; } // a long one: its lower end
  to.applyMatrix4(c.matrixWorld); const d = half * 1.1 / Math.tan(rad(c.fov / 2)) + size.z / 2; c.position.copy(to).addScaledVector(dir, d); c.near = d / 100; c.far = d * 20; c.lookAt(to); c.updateProjectionMatrix(); return Math.atan2(dir.x, dir.z) * 180 / Math.PI;
}
function onPad(cv) {
  const w = cv.width, d = cv.getContext('2d').getImageData(0, 0, w, w).data; let sum = 0, n = 0; for (let i = 0; i < d.length; i += 4) { const a = (d[i + 3] / 255) ** 3; n += a; sum += (d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11) * a; }
  const c = document.createElement('canvas'), g = c.getContext('2d'), p = g.createRadialGradient(w * .42, w * .32, 0, w / 2, w / 2, w * .75), [a, b] = sum / n > 95 ? ['#465357', '#1c2426'] : ['#fbf8f2', '#d3cdc1']; c.width = c.height = w;
  p.addColorStop(0, a); p.addColorStop(1, b); g.fillStyle = p; g.beginPath(); g.roundRect(2, 2, w - 4, w - 4, 22); g.fill(); g.globalCompositeOperation = 'source-atop'; g.drawImage(cv, 0, 0); return c;
}
// `head`: the clay head under a style. `drawn` is called as soon as the picture is taken, before it is read back.
const WATCH = /(^|_)watch/i, SHARP = 640; // wide enough for a card on a screen at 300%
async function thumb(all, mine, head, drawn = () => {}, near = '') {
  const size = SHARP, c = new THREE.PerspectiveCamera(28, 1, .01, 100); await dress(shownIn(all));
  all.forEach(o => o.visible = mine.includes(o));
  let turn = 0; if (near) { turn = closeUp(c, near, mine, head); head?.children.forEach(o => o.visible = true); if (!head) turn = 0; } // a clay part is lit from where it is seen
  else if (head) { // from the side, so the shape shows; a beard from nearer the front
    const b = box(head.children), beard = mine.some(o => o.userData.beard); b.min.y = Math.max(b.min.y, b.max.y - .27); if (!beard) b.union(box(mine));
    const mid = aim(c, b, 1.08), d = c.position.distanceTo(mid); c.position.copy(mid).add(toward(beard ? 28 : 42, beard ? 0 : 12, d)); c.lookAt(mid);
  } else {
    const b = box(mine), mid = aim(c, b, 1.2); if (mine.some(o => WATCH.test(drawOf(o)))) { const d = c.position.distanceTo(mid) * .82; turn = 62; c.position.copy(mid).add(toward(turn, 24, d)); c.lookAt(mid); } // a watch is seen from its face
  }
  const now = lit, was = dirty; indoors = true; setLight({ mode: 'studio', turn, shadow: false }); if (stage3) stage3.visible = false;
  const fine = near || head ? 2 : 1, pic = developed(size * fine, size * fine, scene, c); indoors = false; setLight(now); dirty = was; drawn(); let cv = await pic;
  if (fine > 1) { const big = cv; cv = document.createElement('canvas'); cv.width = cv.height = size; const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(big, 0, 0, size, size); } // thin strands: drawn larger, then made smaller
  return (CLOSE[near] === 'pad' ? onPad(cv) : cv).toDataURL('image/webp', .85);
}
const shownIn = all => [...new Set(all.map(o => { while (o.parent && !o.parent.isScene) o = o.parent; return o; }))];


// ---- loaded clothes
const inFull = roots => Promise.all(roots.map(r => r.userData.full));
const drop = id => { const p = live.get(id); if (!p) return; live.delete(id); p.then(rs => rs.forEach(r => { scene.remove(r); free(r); }), () => {}); };
const open = (id, into = live) => {
  if (into.has(id)) return into.get(id); if (parked?.live.has(id) && into === live && !aside) { const p = parked.live.get(id); parked.live.delete(id); parked.fit = ''; live.set(id, p); return p; } // (from now on only the dressing that asked may count on the fit)
  const p = (async () => {
    const k = disk?.packs.has(id) && await (ahead.get(id) || fromDisk(disk.packs.get(id))); if (!k) throw Error('that piece is missing');
    const main = await parse(k.glb, k.tex, true), roots = [main]; main.userData.whole = k.whole;
    if (k.style) { main.userData.hair = true; main.userData.style = k.style; }
    const dyed = main.userData.dyed = /design_/i.test(id); // (every style carries its colour strand by strand, the natural browns too)
    for (const h of k.hair) { const r = await parse(h, k.tex, true); r.userData.dyed = dyed; r.userData.hair = true; r.userData.style = k.style; roots.push(r); }
    return roots;
  })();
  into.set(id, p); p.catch(() => into.delete(id)); return p;
};
// The one who was on before the other stays in memory, undressed of all the graphics card holds: going back takes no loading, and with the same
// clothes on no fitting either. { who, live, fit: which pieces it was fitted for, drapes }
let parked = null; const fitOf = (body, ids) => body + '>' + [...ids].sort().join();
const unload = p => p?.live.forEach(l => l.then(rs => rs.forEach(free), () => {}));
function park(keep) {
  if (eyes) lidsTo(0); const was = parked; parked = { who: shown.who, live: new Map(), fit: shown.fit, drapes }; unload(was);
  if ([...live.keys()].some(id => keep.has(id))) parked.fit = ''; // (shared pieces are about to be fitted to the other one)
  for (const [id, p] of [...live]) if (!keep.has(id)) { live.delete(id); parked.live.set(id, p); p.then(rs => rs.forEach(r => { scene.remove(r); for (const o of meshes(r)) { o.geometry.dispose(); o.skeleton?.dispose(); for (const m of [].concat(o.material)) for (const k in m) if (m[k]?.isTexture && !m[k].userData.shared) m[k].dispose(); } }), () => {}); }
}
// Loads what the other one wears, while nothing else is going on.
async function prepare(who, body, ids) {
  if (!body || shown?.who === who || parked?.who === who || pair || busy) return; const mine = parked = { who, live: new Map() };
  for (const id of new Set([body, ...ids.map(x => x.slice(0, x.lastIndexOf('|')))])) { await new Promise(r => requestIdleCallback(r, { timeout: 1500 })); if (parked !== mine || busy) return; await open(id, mine.live).then(l => inFull(l)).catch(() => {}); }
}
// The files of a piece one is pointing at: here by the time it is clicked. The last few are kept.
const ahead = new Map(), warm = ids => { const id = ids?.slice(0, ids.lastIndexOf('|')), k = disk?.packs.get(id); if (!k || ahead.has(id) || live.has(id)) return; const p = fromDisk(k); p.catch(() => ahead.delete(id)); ahead.set(id, p); if (ahead.size > 6) ahead.delete(ahead.keys().next().value); };

// ---- the clothes, kept beside the site: each piece is fetched when it is worn or its picture is needed
let disk = null; // { root, packs: Map(id -> pack), skins: Map(id -> picture), dirs }
const walk = async (path, d = disk) => { // folder handle of 'a/b'
  if (!d.dirs.has(path)) d.dirs.set(path, (async () => { let h = d.root; for (const s of path.split('/')) if (s) h = await h.getDirectoryHandle(s); return h; })());
  return d.dirs.get(path);
};
const fileAt = async (path, d = disk) => { const i = path.lastIndexOf('/'); return (await (i < 0 ? d.root : await walk(path.slice(0, i), d)).getFileHandle(path.slice(i + 1))).getFile(); };
const fromDisk = async p => {
  const [glb, ...hair] = await Promise.all(p.files.map(f => fileAt(p.dir + '/' + f))), tex = {};
  const need = new Set((await Promise.all([glb, ...hair].map(async f => uris(await f.arrayBuffer())))).flat());
  for (const u of need) { const path = norm(decodeURIComponent(u)); tex[path.toLowerCase()] = fileAt(p.dir + '/' + path).catch(() => {}); }
  return { glb, hair, tex, style: p.style, whole: !p.head && !p.style };
};
const rows = text => { // CSV with quoted cells
  const out = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += c; i++; } else q = false; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); out.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c; }
  if (cell || row.length) out.push([...row, cell]);
  const head = out.shift() || []; return out.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
};
const PEOPLE = { jason: 'J', lucia: 'L' };
// Pieces the game only gives as part of an outfit: its item list has no name for them, so catalog.json leaves them out.
// item: [name, colour, shops that sell the outfit]. Named after the game's name for the same model where it has one.
const OUTFIT_ONLY = {
  e6756d72: ['Plain Bikini Briefs', 'Charcoal', ['Nola', 'Ferruccio Tucci', 'Stock 305']], '28377222': ['String Thong Bikini Bottoms', 'Light Blue', ["De'Luge Swimwear"]],
  '5eb0078f': ['Skimpy Hike Bikini Bottoms', 'Plain White', ['Eris']], '366ff567': ['Thick Band Slides', 'Slate Blue', ['Suburban']],
  '41102f7b': ['Plain G-String', '', []], ad9d1171: ['Thong Bikini Bottoms', 'Black & Gold', []], e78d82f5: ['Thong Bikini Bottoms', 'White', []],
};
// the server's folders, in the shape of a folder handle. A folder answers with the names in it
const served = (base, name, kept) => { // `kept`: small files and lists of names that are here already (closet.json)
  const get = async p => { const r = await fetch(base + p.split('/').map(encodeURIComponent).join('/')); if (!r.ok) throw new DOMException('no ' + p, 'NotFoundError'); return r; };
  const file = (p, name) => ({ kind: 'file', name, getFile: async () => { const t = kept?.files[p]; if (t !== undefined) return new File([t], name); const r = await get(p); return new File([await r.blob()], name, { type: r.headers.get('content-type') || '', lastModified: Date.parse(r.headers.get('last-modified')) || 1 }); } });
  const dir = (p, name) => ({ kind: 'directory', name, getDirectoryHandle: async s => dir(p + s + '/', s), getFileHandle: async s => file(p + s, s),
    async *entries() { for (const n of kept?.dirs[p] || await (await get(p)).json()) yield [n, /\.\w+$/.test(n) ? file(p + n, n) : dir(p + n + '/', n)]; } });
  return dir('', name);
};
async function openClothes(tell = () => {}) {
  const kept = await fetch('clothes/closet.json').then(r => r.ok ? r.json() : null).catch(() => null), root = served('clothes/', 'clothes', kept);
  const d = { root, packs: new Map(), skins: new Map(), dirs: new Map() }, add = p => d.packs.set(p.id, { disk: 1, at: 0, ...p });
  // catalog.json: what the two can get in the game, with its names, prices and shops. Without it everything is shown.
  try { d.cat = JSON.parse(await (await fileAt('catalog.json', d)).text()); } catch {}
  // rules.json: which patches of the layers below each garment hides, as the game's items say (make-rules.py).
  try { d.rules = JSON.parse(await (await fileAt('rules.json', d)).text()); } catch {}
  // spots.json: where each tattoo sits, and which ones are in one spot (make-spots.py).
  try { d.spots = JSON.parse(await (await fileAt('spots.json', d)).text()); } catch {}
  const pics = fileAt('pics/index.json', d).then(async f => JSON.parse(await f.text())).catch(() => null);
  const moves = readMoves(d).catch(() => null); lookFor(d).then(l => l.pores?.forEach(n => mapAt(f => fileAt(f, d), n).catch(() => {})));
  const cat = d.cat, copies = new Map(), keep = new Set(cat?.keep), late = new Set();
  if (cat) for (const [id, [n, v, shops]] of Object.entries(OUTFIT_ONLY)) if (!cat.items[id]) { cat.items[id] = [n, v, null, shops.map(x => cat.shops.indexOf(x)).filter(x => x >= 0)]; late.add(id); }
  if (cat) for (const [id, like] of Object.entries(cat.same)) (copies.get(like) || copies.set(like, []).get(like)).push(id);
  for (const [dir, who] of Object.entries(PEOPLE)) {
    let folder; try { folder = await walk(dir, d); } catch { continue; }
    tell(`Getting ${dir[0].toUpperCase() + dir.slice(1)}'s clothes`);
    const names = []; for await (const [n, h] of folder.entries()) if (h.kind === 'file' && /\.glb$/i.test(n)) names.push(n);
    const have = new Set(names), base = names.filter(n => /^00_default_look\.glb$/i.test(n))[0];
    const by = new Intl.Collator('en', { numeric: true }).compare; names.sort(by);
    if (base) {
      let draws = kept?.heads[dir + '/' + base]; if (!draws) { const b = await (await fileAt(dir + '/' + base, d)).arrayBuffer(), v = new DataView(b), doc = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 20, v.getUint32(12, true)))); draws = [...new Set((doc.meshes || []).map(m => (m.name || '').split('/')[0]))].filter(Boolean); }
      const id = who + '|disk/' + base;
      add({ id, who, dir, files: [base, ...names.filter(n => /^00_default_look_hair_\d+\.glb$/i.test(n))], name: 'Default look', head: true, fit: draws.map(x => describe(x).fit).find(Boolean) || '',
        pieces: draws.map(x => ({ id: id + '|' + x, draw: x, ...describe(x) })).filter(p => p.slot !== 'body') });
    }
    let list; try { list = rows(await (await fileAt(dir + '/clothes.csv', d)).text()); } catch { list = names.filter(n => !/^(style_|00_)/i.test(n)).map(file => ({ file })); }
    // An 'alt' cut has parts left out, for the game to swap in under other clothes: not something to pick.
    list.sort((a, b) => late.has(a.item) - late.has(b.item)); // last, so the colours of saved looks keep their numbers
    const cut = /_alt_\d+(?=__|\.|$)/i, whole = new Set(list.filter(r => r.item && !cut.test(r.file)).map(r => r.item));
    for (const r of list) {
      if (cut.test(r.file) && (whole.has(r.item) || have.has(r.file.replace(cut, '_full')))) continue;
      if (!have.has(r.file) || /^(mannequin|scextrahidden)/i.test(r.file)) continue; // shop dummies and helper shapes
      const shop = cat && [r.item, ...(copies.get(r.item) || [])].filter(x => cat.items[x]).map(x => [x, ...cat.items[x]]);
      if (cat && !shop.length && !keep.has(r.item)) continue; // only other people in the game wear it
      const stem = r.file.replace(/\.glb$/i, ''), draw = stem.split('__')[0], id = who + '|disk/' + r.file, i = describe(draw); if (i.slot === 'body') i.slot = 'other';
      add({ id, who, dir, files: [r.file], name: stem, item: r.item || '', shop, worn: r.worn || '', colour: r.colour || '', fit: i.fit, pieces: [{ id: id + '|' + draw, draw, ...i }] });
    }
    const styles = new Map();
    for (const n of names) { const m = /^(style_(hair|beard|brows|lashes)__(.+?))__\d+\.glb$/i.exec(n); if (m) (styles.get(m[1]) || styles.set(m[1], { part: m[2].toLowerCase(), draw: m[3], files: [] }).get(m[1])).files.push(n); }
    for (const [stem, s] of styles) {
      const guess = /^guess_/i.test(s.draw), draw = s.draw.replace(/^guess_/i, ''), id = who + '|disk/' + stem, i = describe(draw);
      add({ id, who, dir, files: s.files, style: s.part, mark: draw, name: stem, fit: i.fit, pieces: [{ id: id + '|style', draw: 'style', ...i, slot: s.part, guess, label: i.label.replace(/^(Hair|Beard|Brows|Lashes)(?=[a-z])/, '$1 ') }] });
    }
  }
  try {
    const real = cat && new Map([...cat.tattoos, ...cat.makeup.map(m => ({ ...m, w: 'L', look: 1 }))].map(x => [x.f, x]));
    const parts = new Set(cat?.tattoos.flatMap(t => t.m || [])); // the rest of the tattoos that cross several parts of the body
    for (const r of rows(await (await fileAt('designs/designs.csv', d)).text())) {
      const shop = real?.get(r.file); if (real && !shop && !parts.has(r.file)) continue;
      if (!['tattoos', 'makeup', 'skin-marks'].includes(r.kind)) continue;
      const nums = s => (s || '').split(' ').map(Number), id = 'skin|disk/' + r.file, on = nums(r.on); if (on.length !== 4) continue; // (nowhere on the skin)
      d.skins.set(id, { id, shop, disk: 1, skin: 1, at: 0, worn: 'designs/on-skin/' + r.file.split('/').pop(), uv: +r.uv || 0, on, file: 'designs/' + r.file, name: r.file.split('/').pop().replace(/\.\w+$/, ''), slot: r.kind === 'makeup' ? 'make' : 'tat', area: r.area, by: r.worn_by });
    }
  } catch {}
  d.scalps = new Set(); for (const dir of Object.keys(PEOPLE)) try { for await (const [n] of (await walk('scalp/' + dir, d)).entries()) d.scalps.add(`scalp/${dir}/${n}`.toLowerCase()); } catch {}
  d.moves = await moves;
  d.pics = await pics;
  if (!d.packs.size) throw Error('there are no clothes on the server');
  for (const id of [...live.keys()]) if (disk?.packs.has(id)) drop(id);
  unload(parked); parked = null; ahead.clear(); pictures.clear(); disk = d;
  return { name: root.name, packs: d.packs.size, skins: d.skins.size };
}
// Preview pictures, one at a time and only while still wanted; kept for next time.
let line = Promise.resolve();
// An id may name more pieces after a '>': a hairstyle's scarf is drawn with it.
const picFrom = ids => { // what the picture of an id is drawn from. `mark` changes when the way of drawing does, so older pictures are made again
  const [id, ...more] = ids.split('>'), extra = more.map(x => disk.packs.get(x.slice(0, x.lastIndexOf('|')))).filter(Boolean);
  const skin = disk.skins.get(id), at = id.lastIndexOf('|'), pack = skin || disk.packs.get(id.slice(0, at)); if (!pack) return;
  const onHead = /^(hair|beard)$/.test(pack.style), slot = !skin && !pack.style && pack.pieces.find(p => p.id === id)?.slot, near = slot in CLOSE ? slot : /\|headphonesinner/.test(id) ? 'ear' : '', part = CLAY[CLOSE[near]] && CLOSE[near], look = skin?.shop?.look;
  return { id, at, skin, pack, extra, onHead, near, part, look, mark: (look ? ':face3' : onHead ? ':head1' : near ? ':near1' : WATCH.test(id) ? ':face2' : '') + (extra.length ? ':with1' : ''), files: [skin ? skin.file : pack.dir + '/' + pack.files[0], ...extra.map(p => p.dir + '/' + p.files[0])] };
};
// Pictures made ahead of time by make-pics.js: id -> name of its file, then the mark. The server lists only those whose model has not changed since.
// A makeup look is a photo of Lucia wearing it. Without one, it is drawn on the flat picture of the skin shown.
const readyPic = ids => { const r = disk?.pics?.[ids]; if (r && r.slice(16) === picFrom(ids)?.mark) return `clothes/pics/${r.slice(0, 16)}.webp`; };
const badPic = ids => !!disk?.pics?.[ids] && delete disk.pics[ids]; // one that did not load: drawn here instead
// `anew`: drawn whatever is kept, for make-pics.js
const thumbOf = async (ids, wanted, anew) => !anew && readyPic(ids) || drawPic(ids, wanted, anew);
// The face of the one shown with one makeup look on, from the front whichever way the head is held: brows to chin.
async function faceIn(id) {
  await run(skinning([{ id, o: 1 }])); hush(); if (eyes) lidsTo(0);
  const bone = shown.roots.filter(r => !r.userData.hair).map(r => restOf(r).find(x => BONES.head.test(x.name))).find(Boolean); if (!bone) return;
  bone.b.updateWorldMatrix(true, false);
  const held = bone.b.matrixWorld.clone().multiply(bone.rest.clone().invert()), from = V().setFromMatrixPosition(bone.rest), at = (x, y, z) => from.clone().add(V(x, y, z)).applyMatrix4(held);
  const c = new THREE.PerspectiveCamera(11, 1, .05, 20), mid = at(0, .02, .08), eye = at(.07, .045, .85); c.position.copy(eye); c.up.copy(at(0, 1, 0).sub(at(0, 0, 0))); c.lookAt(mid); c.updateMatrixWorld();
  const now = lit, floor = stage3?.visible; indoors = true; setLight({ mode: 'studio', turn: Math.atan2(eye.x - mid.x, eye.z - mid.z) * 180 / Math.PI, shadow: false }); if (stage3) stage3.visible = false;
  let big; try { big = await developed(SHARP * 2, SHARP * 2, scene, c); } finally { indoors = false; setLight(now); if (stage3) stage3.visible = floor; dirty = true; }
  const cv = document.createElement('canvas'), g = cv.getContext('2d'); cv.width = cv.height = SHARP; g.fillStyle = '#5f6563'; g.fillRect(0, 0, SHARP, SHARP); g.imageSmoothingQuality = 'high'; g.drawImage(big, 0, 0, SHARP, SHARP); return cv.toDataURL('image/webp', .85);
}
const drawPic = (ids, wanted = () => true, anew) => line = line.catch(() => {}).then(async () => {
  if (!wanted() || !disk) return;
  const from = picFrom(ids); if (!from) return;
  const { id, at, skin, pack, extra, onHead, near, part, look, mark } = from, [f, ...with_] = await Promise.all(from.files.map(p => fileAt(p)));
  const stamp = f.size + ':' + f.lastModified + mark + with_.map(e => ':' + e.size + ':' + e.lastModified).join(''), key = disk.root.name + '|' + ids + (look ? '|face' : '');
  const old = !anew && await tx('readonly', s => s.get(key), 'thumbs').catch(() => null); if (old?.stamp === stamp) return old.url;
  let url, whole = true;
  if (look && anew) url = shown?.who === 'L' ? await faceIn(id) : undefined;
  else if (look) { // on the face of the one shown: the middle of the head's picture
    const h = skins().find(o => /(^|_)head_/i.test(drawOf(o))), base = h && plain(h).map?.source.data; if (!base) return;
    const m = await createImageBitmap(await fileAt(skin.worn)), [x0, y0, x1, y1] = skin.on, S = 300 / .5, c = document.createElement('canvas'), g = c.getContext('2d'); c.width = c.height = 300;
    g.translate(-.25 * S, -.32 * S); g.drawImage(base, 0, 0, S, S); g.drawImage(m, x0 * S, y0 * S, (x1 - x0) * S, (y1 - y0) * S); m.close(); url = c.toDataURL('image/webp', .85);
  } else if (skin) {
    const m = await createImageBitmap(f), k = Math.min(1, SHARP / Math.max(m.width, m.height)), c = document.createElement('canvas'); c.width = Math.max(1, m.width * k); c.height = Math.max(1, m.height * k); c.getContext('2d').drawImage(m, 0, 0, c.width, c.height); m.close(); url = c.toDataURL('image/webp', .85);
  } else {
    const k = await fromDisk(pack), roots = [await parse(k.glb, k.tex)]; for (const h of k.hair) if (pack.style) roots.push(await parse(h, k.tex));
    const worn = []; for (const p of extra) { const e = await fromDisk(p); worn.push(await parse(e.glb, e.tex)); }
    const draw = id.slice(at + 1), every = roots.flatMap(meshes), mine = pack.head ? every.filter(o => drawOf(o) === draw) : every;
    if (onHead) roots.forEach(r => { r.userData.hair = true; r.userData.dyed = /design_/i.test(id); if (pack.style === 'beard') meshes(r).forEach(o => o.userData.beard = 1); });
    const head = (onHead || part) && mine.length ? await bust(pack, roots, part || 'head') : null; roots.push(...worn); every.push(...worn.flatMap(meshes)); const all = head ? [...roots, head] : roots; if ((onHead || part) && !head) whole = false; await dress(roots);
    // The one on screen is back before the page draws again: nothing between here and `back` waits for anything.
    const back = () => { all.forEach(r => scene.remove(r)); live.forEach(p => p.shown?.forEach(r => r.visible = true)); };
    try { live.forEach(p => p.shown?.forEach(r => r.visible = false)); all.forEach(r => scene.add(r)); if (mine.length) url = await thumb(every, mine, head, back, near); }
    finally { back(); roots.forEach(free); }
  }
  if (url && whole && !anew) tx('readwrite', s => s.put({ id: key, stamp, url }), 'thumbs').catch(() => {});
  return anew && !whole ? undefined : url;
});

// ---- fit: move each layer just under the one worn over it (rest pose, so it holds in every pose)
const LAYER = { body: 0, skin: .3, under: .5, sock: .5, bot: 1, full: 1, top: 2, shoe: 2, out: 3 };
const CELL = .02, GAP = .004, MOST = .014;
// Body hair grows from the skin: each strand point takes the bones of the nearest skin point.
// How freely each spot of the hair hangs: its distance from the skull, and much less where it lies on the shoulders and chest. Close-cropped hair, brows, lashes and beards stay as they are.
function hang(roots) {
  const lead = roots.find(r => !r.userData.hair && meshes(r).some(o => /(^|_)hand_/i.test(drawOf(o)))), bones = lead && restOf(lead), head = bones?.find(x => BONES.head.test(x.name)), neck = bones?.find(x => BONES.neck.test(x.name)); if (!head || !neck) return;
  const v = V(), at = V().setFromMatrixPosition(head.rest), mid = at.clone().add(V(0, .075, .015)), low = V().setFromMatrixPosition(neck.rest);
  for (const o of roots.filter(r => r.userData.hair).flatMap(meshes)) {
    if (!o.isMesh || o.isSkinnedMesh || o.geometry.attributes.swing || /(^|_)(brows|lashes|beard|mustache|stubble|chin|chops)/i.test(strandOf(o))) continue; o.updateWorldMatrix(true, false); if (box([o]).getCenter(V()).y < low.y - .12) continue;
    const p = o.geometry.attributes.position, out = new Float32Array(p.count * 4), back = new THREE.Matrix3().setFromMatrix4(o.matrixWorld.clone().invert()); let most = 0;
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); const lies = THREE.MathUtils.smoothstep(low.y + .03 - v.y, 0, .09), d = Math.max(0, v.distanceTo(mid) - .125) * (1 - .75 * lies); most = Math.max(most, d); v.set(v.x - low.x, 0, v.z - low.z).normalize().applyMatrix3(back).normalize().toArray(out, i * 4); out[i * 4 + 3] = d; }
    if (most > .03) o.geometry.setAttribute('swing', new THREE.BufferAttribute(out, 4));
  }
}
function rootHair(roots) {
  const lead = roots.find(r => !r.userData.hair && meshes(r).some(o => /(^|_)hand_/i.test(drawOf(o)))); if (!lead) return;
  const neck = restOf(lead).find(x => BONES.neck.test(x.name)), low = neck ? V().setFromMatrixPosition(neck.rest).y - .03 : 1.4;
  const loose = roots.filter(r => r.userData.hair).flatMap(meshes).filter(o => o.isMesh && !o.isSkinnedMesh && box([o]).getCenter(V()).y < low); if (!loose.length) return;
  const skin = meshes(lead).filter(o => o.isSkinnedMesh && /(^|_)(hand|feet)_/i.test(drawOf(o))), size = .03, v = V();
  const grid = new Grid(skin.map((o, m) => { const q = o.geometry.userData.rest || o.geometry.attributes.position.array, l = new Float64Array(q.length / 3 * 5); for (let i = 0; i < q.length / 3; i++) { v.set(q[i * 3], q[i * 3 + 1], q[i * 3 + 2]).applyMatrix4(o.matrixWorld).toArray(l, i * 5); l[i * 5 + 3] = m; l[i * 5 + 4] = i; } return l; }), size, 5), { data: pt, start } = grid;
  const nearest = (x, y, z, only) => { let best = 1, hit = -1; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) { const at = grid.cube(x + a * size, y + b * size, z + c * size); if (at >= 0) for (let j = start[at], end = start[at + 1]; j < end; j += 5) { if (only >= 0 && pt[j + 3] !== only) continue; const d = (pt[j] - x) ** 2 + (pt[j + 1] - y) ** 2 + (pt[j + 2] - z) ** 2; if (d < best) { best = d; hit = j; } } } return hit; };
  for (const o of loose) {
    const p = o.geometry.attributes.position, votes = skin.map(() => 0);
    for (let i = 0; i < p.count; i += Math.ceil(p.count / 300)) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); const h = nearest(v.x, v.y, v.z, -1); if (h >= 0) votes[pt[h + 3]]++; }
    const m = votes.indexOf(Math.max(...votes)); if (!votes[m]) continue;
    const s = skin[m], si = s.geometry.attributes.skinIndex, sw = s.geometry.attributes.skinWeight, ix = new Uint16Array(p.count * 4), w = new Float32Array(p.count * 4); let last = 0;
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); const h = nearest(v.x, v.y, v.z, m); if (h >= 0) last = pt[h + 4]; for (let k = 0; k < 4; k++) { ix[i * 4 + k] = si.getComponent(last, k); w[i * 4 + k] = sw.getComponent(last, k); } }
    o.geometry.setAttribute('skinIndex', new THREE.BufferAttribute(ix, 4)); o.geometry.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4));
    const n = new THREE.SkinnedMesh(o.geometry, o.material); n.name = o.name; n.userData = { ...o.userData, grown: 1 }; n.position.copy(o.position); n.quaternion.copy(o.quaternion); n.scale.copy(o.scale); n.castShadow = o.castShadow; n.receiveShadow = o.receiveShadow; n.frustumCulled = false;
    o.parent.add(n); o.parent.remove(o); n.updateWorldMatrix(true, false);
    n.bind(s.skeleton, s.bindMatrix.clone().multiply(s.matrixWorld.clone().invert()).multiply(n.matrixWorld));
  }
}
// Tells whether cloth is solid at a spot of its picture: cut-out cloth (rips, mesh, lace) has see-through pixels.
const alphas = new WeakMap();
function solid(o) {
  const m = o.material, uv = o.geometry.attributes.uv; if (Array.isArray(m) || m.transparent || m.opacity < 1) return () => 0;
  if (!m.alphaTest) return () => 1;
  const t = m.map, im = t?.image; if (!im || !uv || t.channel) return () => 0;
  let a = alphas.get(im);
  if (!a) { const c = new OffscreenCanvas(256, 256), x = c.getContext('2d', { willReadFrequently: true }); try { x.drawImage(im, 0, 0, 256, 256); a = x.getImageData(0, 0, 256, 256).data; } catch { return () => 0; } alphas.set(im, a); }
  const at = V(); t.updateMatrix();
  return (i, j, k, d, e, f) => { at.set(uv.getX(i) * d + uv.getX(j) * e + uv.getX(k) * f, uv.getY(i) * d + uv.getY(j) * e + uv.getY(k) * f, 1).applyMatrix3(t.matrix); let y = at.y; if (t.flipY) y = 1 - y; return a[(Math.floor((y - Math.floor(y)) * 256) * 256 + Math.floor((at.x - Math.floor(at.x)) * 256)) * 4 + 3] >= m.alphaTest * 255 ? 1 : 0; };
}
// Points spread over a mesh's surface about a centimetre apart: [x, y, z, solid, ...]
function surface(o, want, step = .01, now, drawn) { // drawn: only the faces still on show
  const g = o.geometry, q = !now && g.userData.rest || g.attributes.position.array, ix = drawn && g.index ? g.index.array.subarray(0, Math.min(g.index.count, g.drawRange.count)) : g.userData.faces || g.index?.array, n = ix ? ix.length : q.length / 3, out = new Floats(q.length * 2), full = solid(o), told = new Uint8Array(q.length / 3); // a corner that triangles share is told once
  for (let t = 0; t < n; t += 3) {
    const i = ix ? ix[t] : t, j = ix ? ix[t + 1] : t + 1, k = ix ? ix[t + 2] : t + 2, a = i * 3, b = j * 3, c = k * 3; if (want && !want(i)) continue;
    const long = Math.max(Math.hypot(q[a] - q[b], q[a + 1] - q[b + 1], q[a + 2] - q[b + 2]), Math.hypot(q[b] - q[c], q[b + 1] - q[c + 1], q[b + 2] - q[c + 2]), Math.hypot(q[a] - q[c], q[a + 1] - q[c + 1], q[a + 2] - q[c + 2]));
    const cut = Math.min(.12 / step, Math.max(1, Math.ceil(long / step)));
    for (let u = 0; u <= cut; u++) for (let v = 0; v <= cut - u; v++) { const at = !u && !v ? i : u === cut ? j : v === cut ? k : -1; if (at >= 0) { if (told[at]) continue; told[at] = 1; } const e = u / cut, f = v / cut, d = 1 - e - f; out.add4(q[a] * d + q[b] * e + q[c] * f, q[a + 1] * d + q[b + 1] * e + q[c + 1] * f, q[a + 2] * d + q[b + 2] * e + q[c + 2] * f, full(i, j, k, d, e, f)); }
  }
  return out.done();
}
// Hair and skull stay inside a hat: how far the hat's inside lies from the middle of the head, for each direction (a sphere unfolded
// to a square, its top in the middle). What lies further out is drawn in. Below the hat's edge hair may spread again, little by little.
const HOLDS = o => { const d = drawOf(o); return !!d && describe(d).slot === 'hat' && !/hairaccs|headphones|bandana/i.test(d); };
function capHair(list) {
  const heads = list.filter(o => o.geometry.attributes.position && /(^|_)head_/i.test(drawOf(o)));
  const strands = list.filter(o => o.isMesh && o.parent && !o.userData.grown && o.geometry.userData.strand), all = [...strands, ...heads], hats = list.filter(HOLDS), same = [...hats, ...all].map(o => o.geometry.uuid).join();
  if (hats.length && all.every(o => o.geometry.userData.capped === same)) return; for (const o of all) o.geometry.userData.capped = same;
  for (const { geometry: g } of all) if (g.userData.free) { g.attributes.position.array.set(g.userData.free); g.attributes.position.needsUpdate = true; delete g.userData.free; }
  if (!hats.length || !heads.length) return;
  const b = box([heads[0]]), mid = b.getCenter(V()); mid.y = b.max.y - .11;
  const N = 128, map = new Float32Array(N * N).fill(9), side = v => Math.max(0, Math.min(N - 1, Math.floor((v + 1) / 2 * N)));
  const cell = (x, y, z) => { const t = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1; let a = x / t, c = z / t; if (y < 0) { const k = a; a = (1 - Math.abs(c)) * (a < 0 ? -1 : 1); c = (1 - Math.abs(k)) * (c < 0 ? -1 : 1); } return side(a) * N + side(c); };
  const c = [V(), V(), V()];
  const e1 = V(), e2 = V();
  for (const o of hats) {
    const p = o.geometry.attributes.position, ix = o.geometry.index, n = ix ? ix.count : p.count; let inward = 0, area = 0;
    for (let i = 0; i < n; i += 3) {
      for (let k = 0; k < 3; k++) c[k].fromBufferAttribute(p, ix ? ix.getX(i + k) : i + k).applyMatrix4(o.matrixWorld).sub(mid);
      const face = e1.subVectors(c[1], c[0]).cross(e2.subVectors(c[2], c[0])), size = face.length(); area += size; if (face.dot(c[0]) < 0) inward += size;
      const steps = Math.min(60, Math.ceil(Math.max(c[0].distanceTo(c[1]), c[1].distanceTo(c[2]), c[2].distanceTo(c[0])) / .002));
      for (let e = 0; e <= steps; e++) for (let f = 0; f <= steps - e; f++) {
        const u = e / steps, v = f / steps, w = 1 - u - v, x = c[0].x * w + c[1].x * u + c[2].x * v, y = c[0].y * w + c[1].y * u + c[2].y * v, z = c[0].z * w + c[1].z * u + c[2].z * v, r = Math.hypot(x, y, z), at = cell(x, y, z); if (r < map[at]) map[at] = r;
      }
    }
    // A hat with a lining of its own is two thin layers: drawn from both sides, the lining would show through the outside.
    if (inward > area * .3) for (const m of [].concat(o.material)) if (m.side !== THREE.FrontSide) { m.side = THREE.FrontSide; m.needsUpdate = true; }
    o.userData.lined = +(inward / area).toFixed(2);
  }
  // Next to a seam or a fold the nearer side counts. Cells the hat leaves open take the nearest edge, and how far away it is.
  const lim = new Float32Array(N * N).fill(9), far = new Float32Array(N * N).fill(9);
  for (let i = 0; i < N * N; i++) if (map[i] < 9) { const a = Math.floor(i / N), k = i % N; far[i] = 0; for (let e = -1; e < 2; e++) for (let f = -1; f < 2; f++) if (a + e >= 0 && a + e < N && k + f >= 0 && k + f < N) lim[i] = Math.min(lim[i], map[(a + e) * N + k + f]); }
  const STEP = .0025, pass = (i, a, k, da, dk) => { const e = a + da, f = k + dk; if (e < 0 || e >= N || f < 0 || f >= N) return; const j = e * N + f, d = far[j] + STEP * (da && dk ? 1.41 : 1); if (d < far[i]) { far[i] = d; lim[i] = lim[j]; } };
  for (let i = 0; i < N * N; i++) { const a = Math.floor(i / N), k = i % N; pass(i, a, k, -1, 0); pass(i, a, k, 0, -1); pass(i, a, k, -1, -1); pass(i, a, k, -1, 1); }
  for (let i = N * N - 1; i >= 0; i--) { const a = Math.floor(i / N), k = i % N; pass(i, a, k, 1, 0); pass(i, a, k, 0, 1); pass(i, a, k, 1, 1); pass(i, a, k, 1, -1); }
  const v = V(), back = new THREE.Matrix4();
  for (const o of all) {
    const g = o.geometry, p = g.attributes.position, hair = !!g.userData.strand; if (p.isInterleavedBufferAttribute) continue;
    if (hair) strandWay(g); const m = hair ? g.attributes.mid : null;
    back.copy(o.matrixWorld).invert(); let moved = 0; const free = p.array.slice();
    for (let i = 0; i < p.count; i++) {
      // Both edges of a strand go by its middle, so it keeps its width.
      const ox = m ? m.getX(i) : 0, oy = m ? m.getY(i) : 0, oz = m ? m.getZ(i) : 0;
      v.set(p.getX(i) + ox, p.getY(i) + oy, p.getZ(i) + oz).applyMatrix4(o.matrixWorld).sub(mid);
      const r = v.length(), at = cell(v.x, v.y, v.z), d = far[at]; if (!hair && d > 0) continue;
      const most = lim[at] - (hair ? .007 : .005) + 1.2 * d + 25 * d * d; if (r <= most) continue;
      v.multiplyScalar(most / r).add(mid).applyMatrix4(back); p.setXYZ(i, v.x - ox, v.y - oy, v.z - oz); moved++;
    }
    if (moved) { g.userData.free = free; p.needsUpdate = true; }
  }
}
// High heels. The export has one flat foot; the game's arched one is not in it. The shoes are made for a raised heel round the same ankle, so
// the foot (with its sock and toenails) is bent along the shoe's own insole: rest shape only, so every pose and the floor follow by themselves.
const RAISED = o => { const d = drawOf(o); return !!d && /_[mhs]h(_|$)/i.test(d) && !/(^|_)boots/i.test(d) && describe(d).slot === 'shoe'; };
// Flat shoes that leave the toes free: their insole is no cover for the foot either.
const OPEN = o => /(^|_)shoes(flipflops|sandals|slides)/i.test(drawOf(o) || '');
const ease = (a, b, v) => { v = Math.min(1, Math.max(0, (v - a) / (b - a))); return v * v * (3 - 2 * v); };
function arch(list) {
  for (const { geometry: g } of list) if (g.userData.flat) { delete g.userData.sig; for (const [k, a] of g.userData.flat) { g.attributes[k].array.set(a); g.attributes[k].needsUpdate = true; } delete g.userData.flat; delete g.userData.rest; }
  const shoes = list.filter(o => o.isSkinnedMesh && RAISED(o)), skin = list.find(o => o.isSkinnedMesh && /(^|_)feet_/i.test(drawOf(o))); if (!shoes.length || !skin) return;
  const joint = skin.skeleton.bones.findIndex(b => BONES.foot('L').test(nameOf(b))); if (joint < 0) return;
  const [ax, ay, az] = V().setFromMatrixPosition(skin.skeleton.boneInverses[joint].clone().invert()).toArray(), STEP = .01, from = az - .046, N = 26;
  // The insole along the middle of the shoe: the lowest face that looks up. It never rises towards the toes (that would be the upper).
  const bed = Array(N).fill(9), wide = Array.from({ length: N }, () => [9, -9]); let tip = -9;
  for (const o of shoes) {
    const q = o.geometry.userData.rest || o.geometry.attributes.position.array, ix = o.geometry.userData.faces || o.geometry.index?.array, n = ix ? ix.length : q.length / 3, x = ax + .006;
    for (let t = 0; t < n; t += 3) {
      const [a, b, c] = [0, 1, 2].map(k => (ix ? ix[t + k] : t + k) * 3), e = q[b] - q[a], f = q[b + 2] - q[a + 2], g = q[c] - q[a], h = q[c + 2] - q[a + 2], d = e * h - g * f;
      for (const i of [a, b, c]) if (q[i] > 0 && q[i + 1] < ay - .1) { const k = Math.round((q[i + 2] - from) / STEP), r = wide[k]; if (r) { r[0] = Math.min(r[0], q[i]); r[1] = Math.max(r[1], q[i]); } }
      if (d > -1e-12) continue; // looks down, or stands upright
      for (let k = Math.max(0, Math.ceil((Math.min(q[a + 2], q[b + 2], q[c + 2]) - from) / STEP)); k < N && from + k * STEP <= Math.max(q[a + 2], q[b + 2], q[c + 2]); k++) {
        const z = from + k * STEP, u = ((x - q[a]) * h - g * (z - q[a + 2])) / d, v = (e * (z - q[a + 2]) - (x - q[a]) * f) / d;
        if (u >= 0 && v >= 0 && u + v <= 1) bed[k] = Math.min(bed[k], q[a + 1] + u * (q[b + 1] - q[a + 1]) + v * (q[c + 1] - q[a + 1]));
      }
    }
  }
  if (bed.filter(y => y < 9).length < 12) return;
  wide.forEach(([a, b], k) => { if (b - a > .036) tip = Math.max(tip, from + (k + .5) * STEP); });
  if (bed[1] < 9) bed[0] = Math.min(bed[0], bed[1] + .006);
  for (let k = 1; k < N; k++) bed[k] = Math.min(bed[k], bed[k - 1]);
  for (let r = 0; r < 2; r++) { const w = bed.slice(); for (let k = 1; k < N - 1; k++) bed[k] = (w[k - 1] + 2 * w[k] + w[k + 1]) / 4; }
  const low = z => { const k = Math.min(N - 1.001, Math.max(0, (z - from) / STEP)), i = Math.floor(k); return bed[i] + (bed[i + 1] - bed[i]) * (k - i); }, slope = z => Math.atan((low(z - .008) - low(z + .008)) / .016);
  const fp = skin.geometry.attributes.position; let sole = 9, back = 9, front = -9;
  for (let i = 0; i < fp.count; i++) sole = Math.min(sole, fp.getY(i));
  for (let i = 0; i < fp.count; i++) if (fp.getY(i) < sole + .05) { back = Math.min(back, fp.getZ(i)); front = Math.max(front, fp.getZ(i)); }
  sole += .002;
  // Walk down the insole: how far along it lies each spot. Toes longer than the shoe are drawn in a little.
  const walk = [], D = .002; let ball = 0;
  for (let z = back + .002; z < tip - .004; z += D * Math.cos(slope(z))) { walk.push(z); if (slope(z) > .35) ball = walk.length * D; }
  const long = front - back, room = walk.length * D, squeeze = long > room ? (room - ball) / (long - ball) : 1; if (!(squeeze > .5)) return;
  const spot = s => { if (s > ball) s = ball + (s - ball) * squeeze; const k = Math.min(walk.length - 1.001, Math.max(0, s / D)), i = Math.floor(k); return walk[i] + (walk[i + 1] - walk[i]) * (k - i); };
  // The front of the foot is drawn in sideways where the shoe is narrower.
  const foot = Array.from({ length: N }, () => [9, -9]), toZ = (z, y) => { const to = spot(z - back); return to + (y - sole) * Math.sin(slope(to)); };
  for (let i = 0; i < fp.count; i++) if (fp.getX(i) > 0 && fp.getY(i) < sole + .05) { const r = foot[Math.round((toZ(fp.getZ(i), fp.getY(i)) - from) / STEP)], x = fp.getX(i); if (r) { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); } }
  let fit = foot.map(([a, b], k) => { const [c, d] = wide[k]; if (from + k * STEP < az + .05 || b < a || d < c) return null; return [(a + b) / 2, (c + d) / 2, Math.max(.55, Math.min(1, (d - c - .006) / (b - a)))]; });
  for (let k = 0; k < N; k++) if (!fit[k]) fit[k] = k && from + k * STEP >= az + .05 ? fit[k - 1] : [ax, ax, 1];
  fit = fit.map((f, k) => f.map((v, j) => ((fit[k - 1] || f)[j] + 2 * v + (fit[k + 1] || f)[j]) / 4));
  const narrow = (x, z) => { const k = Math.min(N - 1.001, Math.max(0, (z - from) / STEP)), i = Math.floor(k), m = j => fit[i][j] + (fit[i + 1][j] - fit[i][j]) * (k - i), side = x < 0 ? -1 : 1; return side * (m(1) + (x * side - m(0)) * m(2)); };
  for (const o of list) {
    const d = drawOf(o), slot = d && describe(d).slot; if (!d || !o.isSkinnedMesh || o.userData.grown || !(o === skin || slot === 'sock' || slot === 'toe')) continue;
    const g = o.geometry, at = g.attributes, p = at.position; if (p.isInterleavedBufferAttribute) continue;
    if (g.userData.rest) p.array.set(g.userData.rest); delete g.userData.rest; delete g.userData.sig;
    const turned = ['normal', 'tangent'].filter(k => at[k] && !at[k].isInterleavedBufferAttribute); g.userData.flat = ['position', ...turned].map(k => [k, at[k].array.slice()]);
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i), z = p.getZ(i), w = 1 - ease(-.045, 0, y - ay - .02 - .5 * (z - az - .064)); if (!w) continue;
      const to = spot(z - back), tilt = slope(to) * ease(az - .01, az + .05, z), h = y - sole;
      p.setX(i, p.getX(i) + (narrow(p.getX(i), to + h * Math.sin(tilt)) - p.getX(i)) * w * ease(az + .03, az + .06, to));
      p.setY(i, y + (low(to) + .001 + h * Math.cos(tilt) - y) * w); p.setZ(i, z + (to + h * Math.sin(tilt) - z) * w);
      const c = Math.cos(tilt * w), s = Math.sin(tilt * w); for (const k of turned) { const ny = at[k].getY(i), nz = at[k].getZ(i); at[k].setY(i, ny * c - nz * s); at[k].setZ(i, nz * c + ny * s); }
    }
    for (const k of ['position', ...turned]) at[k].needsUpdate = true;
  }
}
// Which way a closed upper lies round the foot, slice by slice from heel to toe: what is behind it is hidden, also where a round toe is wider than a pointed shoe.
function upper(shoes) {
  const slices = new Map(), SLICE = .004, SOLE = .018, key = (x, z) => Math.round(z / SLICE) * 2 + (x > 0 ? 1 : 0), pts = shoes.map(x => surface(x.o, null, .003));
  for (const q of pts) for (let i = 0; i < q.length; i += 4) { const k = key(q[i], q[i + 2]), c = slices.get(k); if (!c) slices.set(k, { a: q[i], b: q[i], low: q[i + 1], high: q[i + 1], way: new Uint8Array(24) }); else { c.a = Math.min(c.a, q[i]); c.b = Math.max(c.b, q[i]); c.low = Math.min(c.low, q[i + 1]); c.high = Math.max(c.high, q[i + 1]); } }
  const way = (c, x, y) => Math.floor((Math.atan2(y - c.low - Math.min(.022, (c.high - c.low) / 2), x - (c.a + c.b) / 2) / Math.PI + 1) * 11.999);
  // A thick sole is no upper: each slice starts just under the insole, the lowest face in its middle that looks up. (Under a high heel's arch there is none near.)
  const beds = new Map();
  for (const { o } of shoes) {
    const g = o.geometry, q = g.userData.rest || g.attributes.position.array, ix = g.userData.faces || g.index?.array, n = ix ? ix.length : q.length / 3;
    for (let t = 0; t < n; t += 3) {
      const [a, b, c] = [0, 1, 2].map(k => (ix ? ix[t + k] : t + k) * 3), e = q[b] - q[a], f = q[b + 2] - q[a + 2], m = q[c] - q[a], h = q[c + 2] - q[a + 2], d = e * h - m * f; if (d > -1e-12) continue;
      for (let z = Math.ceil(Math.min(q[a + 2], q[b + 2], q[c + 2]) / SLICE), end = Math.max(q[a + 2], q[b + 2], q[c + 2]) / SLICE; z <= end; z++) {
        const k = key(q[a], z * SLICE), s = slices.get(k); if (!s) continue; const x = (s.a + s.b) / 2, u = ((x - q[a]) * h - m * (z * SLICE - q[a + 2])) / d, v = (e * (z * SLICE - q[a + 2]) - (x - q[a]) * f) / d;
        if (u >= 0 && v >= 0 && u + v <= 1) beds.set(k, Math.min(beds.get(k) ?? 9, q[a + 1] + u * (q[b + 1] - q[a + 1]) + v * (q[c + 1] - q[a + 1])));
      }
    }
  }
  for (const [k, y] of beds) { const c = slices.get(k); if (y - c.low < .05) c.low = Math.max(c.low, y - .005); }
  for (const q of pts) for (let i = 0; i < q.length; i += 4) if (q[i + 3]) { const c = slices.get(key(q[i], q[i + 2])); if (q[i + 1] > c.low + SOLE) c.way[way(c, q[i], q[i + 1])] = 1; }
  // A closed toe: from some slice on the upper goes all round, up to the flat last bit of the tip. Everything in it goes, creases between the toes too.
  for (const side of [0, 1]) {
    const line = [...slices].filter(([k]) => (k & 1) === side).sort((a, b) => b[0] - a[0]).map(([, c]) => c), round = c => { let n = 0; for (let k = 13; k < 23; k++) n += c.way[k]; return n > 6; };
    let i = 0; while (i < 9 && i < line.length && !round(line[i])) i++;
    const first = i; while (i < line.length && round(line[i])) i++;
    if (first < 9 && i - first > 7) for (let k = 0; k < i; k++) line[k].box = true;
  }
  // 2: behind the upper, 1: near the sole but in the open, 0: further up.
  const at = (x, y, z) => { const c = slices.get(key(x, z)); return !c || y > c.low + .08 ? 0 : c.box || c.way[way(c, x, y)] ? 2 : 1; };
  at.sole = (x, y, z) => { const c = slices.get(key(x, z)); return !!c && y < c.low + SOLE; }; at.closed = [...slices.values()].some(c => c.box); return at;
}
// A shoe is often one model with its sock: the sock goes up the trouser leg while the shoe may not. Each loose part of the model is looked at by
// itself; `x.inside` marks the points that go under the trousers, `x.outer` is the surface that goes over them.
function part(x, sides) {
  const g = x.o.geometry, q = g.userData.rest || g.attributes.position.array, ix = g.userData.faces || g.index?.array, n = sides.length; if (!ix) return;
  const up = new Uint32Array(n), same = new Ids(4096), first = [], top = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (let i = 0; i < n; i++) { const k = same.id(Math.round(q[i * 3] * 5e3), Math.round(q[i * 3 + 1] * 5e3), Math.round(q[i * 3 + 2] * 5e3)); if (k === first.length) first.push(i); up[i] = first[k]; }
  for (let t = 0; t < ix.length; t += 3) { const a = top(ix[t]); up[top(ix[t + 1])] = a; up[top(ix[t + 2])] = a; }
  const parts = new Map(); for (let i = 0; i < n; i++) { const k = top(i), c = parts.get(k) || { size: 0, over: 0, all: 0 }; c.size++; if (sides[i]) { c.all++; if (sides[i] > 0) c.over++; } parts.set(k, c); }
  // Small bits (eyelets, laces) go with the biggest part, and where the shoe goes under, its sock does too.
  const main = [...parts.values()].reduce((a, b) => b.size > a.size ? b : a), inside = c => c.all > 0 && c.over >= c.all * .5, shoe = inside(main), under = c => shoe || c.size >= n * .03 && inside(c);
  x.inside = new Uint8Array(n); for (let i = 0; i < n; i++) if (under(parts.get(top(i)))) x.inside[i] = 1;
  if (!x.inside.includes(1)) { x.inside = null; return; }
  x.outer = surface(x.o, i => !x.inside[i]);
}
// The game's own rule for a model: its layer, and what it hides of other layers (or of its own second set of patches).
const ruleOf = o => { const R = disk?.rules, d = R && drawOf(o).toLowerCase(); return d && (R.of[d] || (/^(hand|feet)_/.test(d) ? R.of[d.replace(/_(full|cull)$/, '') + '_cull'] : null)) || null; };
const has = (mask, n) => n > 0 && (parseInt(mask[mask.length - 1 - (n - 1 >> 2)] || '0', 16) >> (n - 1 & 3) & 1) === 1;
// Does a model with rule `a` hide something of one with rule `b` (patch `n` of it)? Of trousers and boots both can say so; then the boot has the
// last word if it hides the hem of the trousers (their patch 32): it takes them in. If not they go over it.
const covers = (a, b, n) => !!a && !!b && a[1].some(([layer, m]) => layer === b[0] && (n ? has(disk.rules.masks[m], n) : /[1-9a-f]/i.test(disk.rules.masks[m]))), takes = (boot, legs) => covers(boot, legs, 32);
// How high a shoe reaches round each ankle, looked at from its middle: [left, right] of 24 directions.
function collar(list, o) {
  const axis = ['L', 'R'].map(s => { const j = o.skeleton.bones.findIndex(b => BONES.foot(s).test(nameOf(b))); return j < 0 ? null : V().setFromMatrixPosition(o.skeleton.boneInverses[j].clone().invert()); }); if (axis.includes(null)) return null;
  const tops = axis.map(() => new Float32Array(24).fill(-9)), left = axis[0].x > 0 ? 1 : -1, at = (x, z) => { const s = x * left > 0 ? 0 : 1; return [tops[s], Math.floor((Math.atan2(z - axis[s].z, x - axis[s].x) / Math.PI + 1) * 11.999)]; };
  for (const s of list) { const q = surface(s); for (let i = 0; i < q.length; i += 4) if (q[i + 3]) { const [t, k] = at(q[i], q[i + 2]); t[k] = Math.max(t[k], q[i + 1]); } }
  return (x, z) => { const [t, k] = at(x, z); return t[k]; };
}
// Marks the points of `o` the game hides under what else is worn. Null when the game says nothing about this model.
function hidden(o, worn) {
  const rule = ruleOf(o), a = o.geometry.attributes._region; if (!rule || !a) return null;
  const n = a.count, data = a.isInterleavedBufferAttribute ? a.data.array : a.array, step = a.isInterleavedBufferAttribute ? a.data.stride : a.itemSize, off = a.offset || 0;
  const me = drawOf(o), M = disk.rules.masks, set = () => new Uint8Array(256), cut = set(), shoe = set(), own = set(), mark = (to, m) => { for (let i = 1; i < 256; i++) if (has(M[m], i)) to[i] = 1; };
  const skin = /^(hand|feet)_/i.test(me), foot = /^feet_/i.test(me) && o.isSkinnedMesh, low = [], dark = foot && set(); let top = -9;
  for (const [d, x] of worn) {
    if (d === me || describe(me).slot === 'shoe' && takes(rule, x.rule) || describe(d).slot === 'shoe' && !/^(hand|feet)_/i.test(me) && covers(rule, x.rule) && !takes(x.rule, rule)) continue; const feet = describe(d).slot === 'shoe' && !skin; let any = 0;
    // The game counts on a sock in every closed shoe, so it takes the leg away above the shoe too. With a bare ankle that is a gap: there it goes only as far as the shoe.
    const bare = foot && describe(d).slot === 'shoe';
    for (const [layer, m] of x.rule[1]) if (layer === rule[0]) { mark(bare ? dark : feet ? shoe : cut, m); any = 1; }
    if (bare && any) low.push(...x.list.filter(s => s.isSkinnedMesh));
    // A boot hides a trouser leg only as far up as the boot goes.
    if (feet && any) for (const s of x.list) { const q = s.geometry.userData.rest || s.geometry.attributes.position.array; for (let i = 1; i < q.length; i += 3) top = Math.max(top, q[i]); }
  }
  for (const [layer, m] of rule[1]) if (layer === disk.rules.self) mark(own, m);
  const out = new Uint8Array(n), flap = out.flap = new Uint8Array(n), p = o.geometry.userData.rest || o.geometry.attributes.position.array, rim = low.length ? collar(low, o) : null;
  if (dark && !rim) dark.forEach((v, i) => { if (v) cut[i] = 1; });
  for (let i = 0; i < n; i++) { const r = data[i * step + off], r2 = data[i * step + off + 1]; if (own[r2]) flap[i] = 1; if (cut[r] || own[r2] || shoe[r] && p[i * 3 + 1] <= top || rim && dark[r] && p[i * 3 + 1] <= rim(p[i * 3], p[i * 3 + 2])) out[i] = 1; }
  return out; // `flap`: what joins this body piece to the next. The game never shows it, whatever is worn.
}
// The cut copy of a garment, which the game draws where something over it hides part of it: only its shape is read, from cuts/.
const cuts = new Map();
function cutOf(d) {
  const name = d.toLowerCase().replace(/_(full|alt_\d+)$/, '') + '_cull_00'; if (cuts.disk !== disk) { cuts.clear(); cuts.disk = disk; }
  if (!cuts.has(name)) cuts.set(name, (async () => { const root = await parse(await fileAt('cuts/' + name + '.glb'), {}); root.updateMatrixWorld(true); return meshes(root).filter(o => o.isSkinnedMesh); })().catch(() => null));
  return cuts.get(name);
}
// The shape of `t` for the bones of `o`; the helper bones only the copy has go to the bone they hang on.
function fitted(t, o) {
  const g = t.geometry.clone(); g.userData = {}; // a clone shares its notes (rest, faces) with the original, and so with every other copy
  const have = new Map(o.skeleton.bones.map((b, i) => [nameOf(b), i]));
  const at = t.skeleton.bones.map(b => { for (let n = b; n; n = n.parent) if (have.has(nameOf(n))) return have.get(nameOf(n)); return 0; });
  for (const k of ['skinIndex', 'joints_1']) { const a = g.attributes[k]; if (!a) continue; const n = new Uint16Array(a.count * 4); for (let v = 0; v < a.count; v++) for (let c = 0; c < 4; c++) n[v * 4 + c] = at[a.getComponent(v, c)] ?? 0; g.setAttribute(k, new THREE.BufferAttribute(n, 4)); }
  return g;
}
// The game gives a point up to eight bones, the page draws with four. Our poses turn only a few joints and all helper bones move along with one of
// them, so the shares of those that move as one are put together: then four are enough, and skin and cloth bend alike.
const JOINT = /^SKEL_(Spine_?(?!root)\w*|Neck_?\d*|Head|[LR]_(UpperArm|Fore_?arm|Thigh|Calf|Foot))$/i, OWN = /^(Watch_|GM_\w+?_C_(Thigh|Knee|Calf))/i;
function gather(g, bones) {
  const J = [g.attributes.skinIndex, g.attributes.joints_1], W = [g.attributes.skinWeight, g.attributes.weights_1]; if (!J[1] || !W[1]) return;
  const first = new Map(), to = bones.map((b, i) => { let k = b; while (k && !JOINT.test(nameOf(k)) && !OWN.test(nameOf(k))) k = k.parent?.isBone ? k.parent : null; if (!first.has(k)) first.set(k, i); return first.get(k); });
  const n = J[0].count, ix = new Uint16Array(n * 4), w = new Float32Array(n * 4), sum = new Map();
  for (let i = 0; i < n; i++) {
    sum.clear(); let rest = 1; for (let c = 0; c < 4; c++) rest -= W[1].getComponent(i, c); // (the loader has stretched the first four to a whole)
    for (let s = 0; s < 2; s++) for (let c = 0; c < 4; c++) { const v = W[s].getComponent(i, c) * (s ? 1 : rest); if (v) { const j = to[J[s].getComponent(i, c)]; sum.set(j, (sum.get(j) || 0) + v); } }
    const l = [...sum]; if (l.length > 1) l.sort((a, b) => b[1] - a[1]); let all = 0; for (let c = 0; c < 4 && c < l.length; c++) all += l[c][1]; for (let c = 0; c < 4 && c < l.length; c++) { ix[i * 4 + c] = l[c][0]; w[i * 4 + c] = l[c][1] / all; }
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(ix, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4)); g.deleteAttribute('joints_1'); g.deleteAttribute('weights_1');
}
// The exporter lays a garment's two picture tiles side by side where it bakes a print; the copy still has the game's own layout.
// Both keep the same second layout, or where that was scaled for a repeating fabric the same fourth one: points that share it tell
// which way it was done. Null when no way fits.
const WAYS = [u => u, ...[-2, -1, 0, 1].map(b => u => (u - b) / 2)];
const layout = (cut, whole) => layoutBy('uv1', .7, cut, whole) || layoutBy('uv3', .5, cut, whole);
function layoutBy(by, need, cut, whole) {
  const pairs = [];
  const key = (a, i) => Math.round(a.getX(i) * 1000) + ',' + Math.round(a.getY(i) * 1000), at = new Map(), votes = WAYS.map(() => 0); let n = 0;
  for (const g of whole) { const a = g.attributes.uv, b = g.attributes[by], c = g.attributes.uv1; if (!a || !b || !c) return null; for (let i = 0; i < a.count; i++) { const k = key(b, i); (at.get(k) || at.set(k, []).get(k)).push(a.getX(i), a.getY(i), c.getX(i), c.getY(i)); } }
  for (const g of cut) { const a = g.attributes.uv, b = g.attributes[by], c = g.attributes.uv1; if (!a || !b || !c) return null;
    for (let i = 0; i < a.count; i++) { const l = at.get(key(b, i)); if (!l) continue; n++; if (l.length === 4) pairs.push([c.getX(i), c.getY(i), l[2], l[3]]);
      WAYS.forEach((f, w) => { const u = f(a.getX(i)); for (let j = 0; j < l.length; j += 4) { let d = Math.abs(u - l[j]); if (!w) d = Math.abs(d - Math.round(d)); if (d + Math.abs(a.getY(i) - l[j + 1]) < .01) { votes[w]++; break; } } }); } }
  const best = votes.indexOf(Math.max(...votes)); if (n <= 20 || votes[best] <= n * need) return null;
  // The scaling of the second layout: the plain turn, stretch and shift that fits most pairs (points on seams may pair wrongly).
  let two = null; if (by !== 'uv1' && pairs.filter(([x, y, u, v]) => Math.abs(x - u) + Math.abs(y - v) < .004).length < pairs.length * need) {
    let most = 0;
    for (let k = 0; k < 60; k++) {
      const [A, B, C] = [k * 7, k * 13 + 5, k * 29 + 11].map(i => pairs[i % pairs.length]), D = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]); if (Math.abs(D) < 1e-4) continue;
      const m = [2, 3].map(q => { const p = ((B[q] - A[q]) * (C[1] - A[1]) - (C[q] - A[q]) * (B[1] - A[1])) / D, r = ((C[q] - A[q]) * (B[0] - A[0]) - (B[q] - A[q]) * (C[0] - A[0])) / D; return [p, r, A[q] - p * A[0] - r * A[1]]; });
      const f = (x, y) => m.map(([p, r, t]) => p * x + r * y + t), ok = pairs.filter(([x, y, u, v]) => { const [a, b] = f(x, y); return Math.abs(a - u) + Math.abs(b - v) < .05; }).length; if (ok > most) { most = ok; two = f; }
    }
    if (most < pairs.length * need) return null;
  }
  return { one: WAYS[best], two };
}
// Puts the cut copies on, and the whole garments back where nothing hides them any more. The looks stay those of the garment.
async function recut(list) {
  if (!disk?.rules) return; const by = new Map(), zero = m => !/[1-9a-f]/i.test(disk.rules.masks[m]);
  for (const o of list) if (o.isSkinnedMesh) { const d = drawOf(o), rule = d && !/^(hand|feet)_/i.test(d) && ruleOf(o); if (rule) (by.get(d) || by.set(d, { rule, list: [] }).get(d)).list.push(o); }
  await Promise.all([...by].map(async ([d, x]) => {
    const under = [...by].some(([e, y]) => e !== d && y.rule[1].some(([layer, m]) => layer === x.rule[0] && !zero(m))), twin = under && await cutOf(d);
    const kinds = l => [...new Set(l.map(o => o.userData.shade))].sort().join(), fits = twin?.length && x.list.every(o => o.userData.shade) && kinds(twin) === kinds(x.list), had = new Set(), ways = new Map();
    if (fits) for (const k of new Set(twin.map(t => t.userData.shade))) ways.set(k, layout(twin.filter(t => t.userData.shade === k).map(t => t.geometry), x.list.filter(o => o.userData.shade === k).map(o => o.userData.long || o.geometry)));
    const sure = fits && [...ways.values()].every(Boolean);
    for (const o of x.list) {
      const long = o.userData.long ||= o.geometry; o.userData.none = false; if (!sure) { o.geometry = long; continue; }
      const k = o.userData.shade, first = !had.has(k); had.add(k); // the first part of each material takes the whole copy, the others nothing
      if (o.userData.short?.from !== twin || o.userData.short.first !== first) {
        const own = twin.filter(t => t.userData.shade === k).map(t => fitted(t, o)), g = own.length > 1 ? mergeGeometries(own) || own[0] : own[0];
        if (!first) g.setIndex([0, 0, 0]);
        const { one, two } = ways.get(k), redo = (name, f) => { const a = g.attributes[name], n = new Float32Array(a.count * 2); for (let i = 0; i < a.count; i++) n.set(f(a.getX(i), a.getY(i)), i * 2); g.setAttribute(name, new THREE.BufferAttribute(n, 2)); };
        if (one !== WAYS[0]) redo('uv', (u, v) => [one(u), v]);
        if (two) redo('uv1', two);
        o.userData.short = { from: twin, first, g };
      }
      o.geometry = o.userData.short.g; o.userData.none = !first; // (nothing of it is drawn, so nothing of it is fitted)
    }
  }));
}
// Leaves out the triangles that lie wholly in hidden patches.
function without(g, cut) {
  if (!g.index || g.groups.length || !cut.includes(1)) return;
  const all = g.userData.faces ||= g.index.array.slice(), to = g.index.array; let n = 0;
  for (let t = 0; t < all.length; t += 3) if (!(cut[all[t]] && cut[all[t + 1]] && cut[all[t + 2]])) { to[n++] = all[t]; to[n++] = all[t + 1]; to[n++] = all[t + 2]; }
  g.index.needsUpdate = true; g.setDrawRange(0, n);
}
// Which way is out, for each point of a garment. Hems, necklines and belts have a back that faces the body: moved along its own normal it would
// come out through the front. The nearest skin tells the two sides apart; points in one place go the same way, so no seam opens.
// Lifts a thin chain out of the skin: every stretch of it (8 mm round a point) goes out as one, as far as its deepest point needs.
function onSkin(o, skins, over) { // over: or out of the cloth on that skin, as far as this says for each point. It eases off, for a collar starts all at once.
  const g = o.geometry, p = g.attributes.position; if (!over && g.userData.onSkin === skins.id) { p.array.set(g.userData.lay); p.needsUpdate = true; return; }
  outward(o, skins); const S = .04, R = over ? .03 : .008;
  const q = g.userData.stored ||= (g.userData.rest || p.array).slice(), n = p.count, need = new Float32Array(n), way = new Float32Array(n * 3), near = new Map(), cell = v => Math.floor(v / R) + 2048, id = (a, b, c) => (a * 4096 + b) * 4096 + c, t = skinGrid(skins).data; // outward() may have answered from memory, without the grid
  for (let i = 0; i < n; i++) {
    const x = q[i * 3], y = q[i * 3 + 1], z = q[i * 3 + 2], l = []; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) { const at = skins.grid.cube(x + a * S, y + b * S, z + c * S); if (at >= 0) for (let j = skins.grid.start[at]; j < skins.grid.start[at + 1]; j += 6) { const d = (t[j] - x) ** 2 + (t[j + 1] - y) ** 2 + (t[j + 2] - z) ** 2; if (l.length < 4 || d < l[3][0]) { l.push([d, j]); l.sort((a, b) => a[0] - b[0]); l.length = Math.min(4, l.length); } } }
    if (!l.length || l[0][0] > (over ? .08 : .03) ** 2) continue; let w = 0, far = 0; const m = [0, 0, 0];
    for (const [d, j] of l) { const k = 1 / (d + 1e-7); w += k; far += k * ((x - t[j]) * t[j + 3] + (y - t[j + 1]) * t[j + 4] + (z - t[j + 2]) * t[j + 5]); for (let c = 0; c < 3; c++) m[c] += k * t[j + 3 + c]; }
    const e = Math.hypot(...m) || 1; for (let c = 0; c < 3; c++) way[i * 3 + c] = m[c] / e; need[i] = over ? over(x, y, z, way[i * 3], way[i * 3 + 1], way[i * 3 + 2]) : Math.max(0, .0045 - far / w); const k = id(cell(x), cell(y), cell(z)); near.get(k)?.push(i) || near.set(k, [i]);
  }
  for (let i = 0; i < n; i++) { const x = q[i * 3], y = q[i * 3 + 1], z = q[i * 3 + 2]; let up = 0; for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) for (const j of near.get(id(cell(x) + a, cell(y) + b, cell(z) + c)) || []) if (need[j] > up) { const d = Math.sqrt((q[j * 3] - x) ** 2 + (q[j * 3 + 1] - y) ** 2 + (q[j * 3 + 2] - z) ** 2); if (d < R) up = Math.max(up, over ? need[j] * (1 - d / R) : need[j]); } p.setXYZ(i, x + way[i * 3] * up, y + way[i * 3 + 1] * up, z + way[i * 3 + 2] * up); }
  p.needsUpdate = true; g.userData.lifted = Math.max(...need); if (!over) { g.userData.onSkin = skins.id; g.userData.lay = p.array.slice(); } // (cloth changes: over it all is worked out each time)
}
const skinGrid = skins => skins.grid ||= new Grid(skins.list.map(s => { const p = s.geometry.userData.rest || s.geometry.attributes.position.array, m = s.geometry.attributes.normal, l = new Float64Array(m.count * 6); for (let i = 0; i < m.count; i++) { l[i * 6] = p[i * 3]; l[i * 6 + 1] = p[i * 3 + 1]; l[i * 6 + 2] = p[i * 3 + 2]; l[i * 6 + 3] = m.getX(i); l[i * 6 + 4] = m.getY(i); l[i * 6 + 5] = m.getZ(i); } return l; }), .04, 6);
function outward(o, skins) {
  const g = o.geometry, q = g.userData.rest || g.attributes.position.array, n = g.attributes.normal; if (g.userData.out?.for === skins.id) return g.userData.out.n;
  const S = .04, N = n.count;
  skinGrid(skins);
  const { data: l, start } = skins.grid, out = new Float32Array(N * 3), spot = new Ids(N > 512 ? 4096 : 1024), sums = [], id = new Uint32Array(N);
  for (let i = 0; i < N; i++) {
    const x = q[i * 3], y = q[i * 3 + 1], z = q[i * 3 + 2], s = spot.id(Math.round(x * 5e3), Math.round(y * 5e3), Math.round(z * 5e3));
    if (s === sums.length) {
      let best = 9, hit = -1;
      for (let r = 1; r < 5 && hit < 0; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= r; c++) { if (r > 1 && Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) < r) continue; const at = skins.grid.cube(x + a * S, y + b * S, z + c * S); if (at >= 0) for (let j = start[at], end = start[at + 1]; j < end; j += 6) { const u = l[j] - x, v = l[j + 1] - y, w = l[j + 2] - z, d = u * u + v * v + w * w; if (d < best) { best = d; hit = j; } } }
      sums.push({ skin: hit < 0 ? null : [l[hit + 3], l[hit + 4], l[hit + 5]], x: 0, y: 0, z: 0 });
    }
    id[i] = s; const c = sums[s], nx = n.getX(i), ny = n.getY(i), nz = n.getZ(i), k = c.skin ? nx * c.skin[0] + ny * c.skin[1] + nz * c.skin[2] : 1; c.x += nx * k; c.y += ny * k; c.z += nz * k;
  }
  for (let i = 0; i < n.count; i++) { const c = sums[id[i]], l = Math.hypot(c.x, c.y, c.z), v = l > .05 ? [c.x / l, c.y / l, c.z / l] : c.skin || [n.getX(i), n.getY(i), n.getZ(i)]; out.set(v, i * 3); }
  g.userData.out = { for: skins.id, n: out, id, spots: sums.map(c => c.skin) }; return out;
}
// Moves the points of one garment in, [mesh, how far each point] for each of its parts. A push eases off over the cloth around it, also over what
// only lies next to it (a belt on its trousers), and the way in is that of the body below: hems and folds face up or down and would fan out.
function press(parts) {
  const S = .03, SLOPE = .15, cells = new Cubes(S), all = [];
  for (const [o, push] of parts) {
    const { id, spots } = o.geometry.userData.out, q = o.geometry.userData.rest, mine = []; let any = false;
    for (let i = 0; i < id.length; i++) { const s = mine[id[i]] ||= { x: q[i * 3], y: q[i * 3 + 1], z: q[i * 3 + 2], w: 0, to: 0, skin: spots[id[i]] }; if (push[i] > s.w) { s.w = push[i]; any = true; } }
    all.push([o, id, mine, any]);
    for (const s of mine) { const c = cells.get(s.x, s.y, s.z) || cells.set(s.x, s.y, s.z, { l: [], n: [0, 0, 0] }); c.l.push(s); s.to = s.w; if (s.skin) for (let a = 0; a < 3; a++) c.n[a] += s.skin[a]; }
  }
  if (!all.some(x => x[3])) return;
  // One spot per 3 cm, the one that goes in furthest, speaks for those round it.
  for (const { l } of cells.all) { const s = l.reduce((a, b) => b.w > a.w ? b : a); if (!s.w) continue; const far = s.w / SLOPE, r = Math.ceil(far / S);
    for (const { l } of cells.around(s.x, s.y, s.z, r, far)) for (const t of l) { if (t.to >= s.w) continue; const d = s.w - SLOPE * Math.hypot(t.x - s.x, t.y - s.y, t.z - s.z); if (d > t.to) t.to = d; } }
  for (const [o, id, mine] of all) {
    const p = o.geometry.attributes.position, q = o.geometry.userData.rest;
    for (const s of mine) if (s.to) { const n = [0, 0, 0]; for (const { n: m } of cells.around(s.x, s.y, s.z, 1)) for (let k = 0; k < 3; k++) n[k] += m[k]; const l = Math.hypot(...n) || 1; s.go = n.map(v => v / l * s.to); }
    for (let i = 0; i < id.length; i++) { const v = mine[id[i]].go; if (v) for (let k = 0; k < 3; k++) p.array[i * 3 + k] = q[i * 3 + k] - v[k]; }
    p.needsUpdate = true;
  }
}
// Which hidden points one could still see past the cloth over them, through an open front, a wide sleeve or a gaping hem: from there at
// least two sight lines reach the outside: 1. What sticks out through that cloth (a flat foot in a pointed shoe) stays hidden: 2.
const LINES = [-12, 12, 38, 62].flatMap((el, k) => Array.from({ length: 16 }, (_, i) => { const a = (i + k / 4) * Math.PI / 8, b = el * Math.PI / 180; return [Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)]; }));
// Arms are raised in the file and hang down in a pose: their lines turn with them. Which arm each point goes with (1 left, 2 right, 0 none), and the lines for it.
function hanging(o) {
  const B = o.skeleton.bones, on = B.map(b => { for (; b; b = b.parent) { const m = /^SKEL_([LR])_(Clavicle|UpperArm|Fore_?arm|Hand|Finger|\w)/i.exec(nameOf(b)); if (m) return /arm|hand|finger/i.test(m[2]) ? m[1].toUpperCase() === 'L' ? 1 : 2 : 0; if (/^SKEL_/i.test(nameOf(b))) return 0; } return 0; });
  const at = r => { const j = B.findIndex(b => r.test(nameOf(b))); return j < 0 ? null : V().setFromMatrixPosition(o.skeleton.boneInverses[j].clone().invert()); };
  const sets = [LINES, ...['L', 'R'].map(s => { const a = at(BONES.arm(s)), b = at(BONES.hand(s)); if (!a || !b) return LINES; const q = new THREE.Quaternion().setFromUnitVectors(V(0, -1, 0), b.sub(a).normalize()); return LINES.map(l => V(...l).applyQuaternion(q).toArray()); })];
  const I = o.geometry.attributes.skinIndex, W = o.geometry.attributes.skinWeight; return i => { let k = 0; for (let c = 1; c < 4; c++) if (W.getComponent(i, c) > W.getComponent(i, k)) k = c; const a = on[I.getComponent(i, k)]; return [a, sets[a]]; };
}
function sight(lists) { // the points of the cloth over it
  const S = .01, lo = [9, 9, 9], hi = [-9, -9, -9];
  for (const q of lists) for (let i = 0; i < q.length; i += 4) for (let k = 0; k < 3; k++) { if (q[i + k] < lo[k]) lo[k] = q[i + k]; if (q[i + k] > hi[k]) hi[k] = q[i + k]; }
  for (let k = 0; k < 3; k++) { lo[k] -= S; hi[k] += S; }
  const [w, h, d] = lo.map((v, k) => Math.max(0, Math.floor((hi[k] - v) / S)) + 1), full = new Uint8Array(w * h * d);
  // Each spot of cloth counts a little thick, so that no line slips through a slanting sleeve between two cells.
  const T = S * .35, put = (x, y, z) => { full[(Math.floor(y / S) * d + Math.floor(z / S)) * w + Math.floor(x / S)] = 1; };
  for (const q of lists) for (let i = 0; i < q.length; i += 4) if (q[i + 3]) { const x = q[i] - lo[0], y = q[i + 1] - lo[1], z = q[i + 2] - lo[2]; for (let c = 0; c < 8; c++) put(x + (c & 1 ? T : -T), y + (c & 2 ? T : -T), z + (c & 4 ? T : -T)); }
  const at = (x, y, z) => { const a = Math.floor((x - lo[0]) / S), b = Math.floor((y - lo[1]) / S), c = Math.floor((z - lo[2]) / S); return a < 0 || b < 0 || c < 0 || a >= w || b >= h || c >= d ? -1 : full[(b * d + c) * w + a]; };
  // Close by, a slit at a waistband is finer than the cells: there a line must pass the cloth itself.
  const N = .03, once = new Ids(16384), fine = .006, few = new Floats(), flat = lo[0], base = lo[1], deep = lo[2];
  for (const q of lists) for (let i = 0; i < q.length; i += 4) if (q[i + 3]) { const m = once.n; if (once.id(Math.floor(q[i] / fine), Math.floor(q[i + 1] / fine), Math.floor(q[i + 2] / fine)) === m) few.add4(q[i], q[i + 1], q[i + 2], 0); }
  const close = new Grid([few.done()], N), { data: pt, start } = close; let known, answer, by = new Float64Array(4096), m = 0;
  const free = (x, y, z, a, b, c) => {
    for (let i = 0; i < m; i += 4) { const t = by[i] * a + by[i + 1] * b + by[i + 2] * c; if (t > -.002 && by[i + 3] - t * t < 5e-5) return false; }
    for (let t = .025; t < .5; t += .008) { const e = Math.floor((x + a * t - flat) / S), f = Math.floor((y + b * t - base) / S), g = Math.floor((z + c * t - deep) / S); if (e < 0 || f < 0 || g < 0 || e >= w || f >= h || g >= d) return true; if (full[(f * d + g) * w + e]) return false; }
    return true;
  };
  const look = (x, y, z, nx, ny, nz, [arm, lines], thin) => {
    const seen = known.n, k = known.id((arm * 1024 + Math.round(x / .006) + 512) * 1024 + Math.round(y / .006) + 512, Math.round(z / .006), (Math.round(nx * 2) * 5 + Math.round(ny * 2)) * 5 + Math.round(nz * 2)); if (k < seen) return answer[k];
    let yes = 0, back = 0, through = false, sx = 0, sy = 0, sz = 0; m = 0;
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) { const at = close.cube(x + a * N, y + b * N, z + c * N); if (at >= 0) for (let i = start[at], end = start[at + 1]; i < end; i += 4) { const u = pt[i] - x, v = pt[i + 1] - y, w = pt[i + 2] - z, l = u * u + v * v + w * w; if (l < N * N) { if (m + 4 > by.length) { const more = new Float64Array(by.length * 2); more.set(by); by = more; } by[m++] = u; by[m++] = v; by[m++] = w; by[m++] = l; const out = u * nx + v * ny + w * nz; if (out < -.002 && l - out * out < 2.25e-4) { if (l - out * out < 5e-5) through = true; back++; sx += u - out * nx; sy += v - out * ny; sz += w - out * nz; } } } }
    yes = !through && (!back || Math.hypot(sx, sy, sz) / back > .005) ? 1 : 2; // cloth right behind it, or on all sides: it sticks out
    // A lace is too thin to have an outside: it sticks out if many of the level lines that are free have cloth close behind them.
    if (thin && yes < 2) { let n = 0, m = 0; for (let i = 0; i < 32; i++) { const [a, b, c] = lines[i]; if (free(x, y, z, a, b, c)) { n++; let v = 0; for (let t = .004; t < .05 && v < 1; t += .008) v = at(x - a * t, y - b * t, z - c * t); if (v > 0) m++; } } if (m > n / 4) yes = 2; }
    if (yes < 2) { let n = 0; for (let i = 0; i < lines.length; i++) { const l = lines[i]; if (l[0] * nx + l[1] * ny + l[2] * nz >= .2 && free(x, y, z, l[0], l[1], l[2]) && ++n > 1) break; } yes = n > 1 ? 1 : 0; }
    return answer[k] = yes;
  };
  return () => { known = new Ids(4096); answer = []; return look; }; // (points close together share an answer: each fitting starts without any, so that it does not matter what was worn before)
}
// Brings points back into view, with those up to `far` round them that do not stick out.
function margin(list, seen, q, far, out) {
  const cells = new Cubes(far); for (const i of seen) cells.add(q[i * 3], q[i * 3 + 1], q[i * 3 + 2], i);
  if (seen.length) for (let i = 0; i < list.length; i++) if (list[i] && !out[i]) { const x = q[i * 3], y = q[i * 3 + 1], z = q[i * 3 + 2]; near: for (const l of cells.around(x, y, z, 1, far)) for (const j of l) if ((q[j * 3] - x) ** 2 + (q[j * 3 + 1] - y) ** 2 + (q[j * 3 + 2] - z) ** 2 < far * far) { list[i] = 0; break near; } }
}
// Where the body joins the neck. It shows inside every collar that is not a high one, though the game's rules hide it.
function neckline(o, list) {
  const g = o.geometry, at = o => o.geometry.userData.rest || o.geometry.attributes.position.array; if (g.userData.neckline) return g.userData.neckline;
  const q = at(o), out = g.userData.neckline = [], ends = []; let low = 9, top = -9; for (let i = 1; i < q.length; i += 3) top = Math.max(top, q[i]);
  for (const h of list) if (/(^|_)head_/i.test(drawOf(h))) for (let l = at(h), i = 0; i < l.length; i += 3) if (l[i + 1] < top + .001) { low = Math.min(low, l[i + 1]); ends.push(i / 3, l); }
  for (let i = 0; i < q.length; i += 3) if (q[i + 1] > low - .001) for (let e = 0; e < ends.length; e += 2) { const l = ends[e + 1], j = ends[e] * 3; if (Math.abs(l[j] - q[i]) + Math.abs(l[j + 1] - q[i + 1]) + Math.abs(l[j + 2] - q[i + 2]) < .001) { out.push(i / 3); break; } }
  return out;
}
// Names for what a fit depends on, and the last few grids and sights by such a name.
const names = new Map(), nameFor = s => names.get(s) || names.set(s, names.size + 1).size, shelf = new Map();
const from = (key, make) => { const v = shelf.get(key) || make(); shelf.delete(key); shelf.set(key, v); if (shelf.size > 12) shelf.delete(shelf.keys().next().value); return v; };
let tread = null; // how shoes and trousers go together
function tuck(list) {
  const undo = o => {
    const g = o.geometry, p = g.attributes.position, was = g.userData.rest || g.userData.stored; delete g.userData.sig;
    if (was) { p.array.set(was); p.needsUpdate = true; }
    if (g.userData.faces) { g.index.array.set(g.userData.faces); g.index.needsUpdate = true; g.setDrawRange(0, Infinity); }
  };
  for (const { geometry: g } of list) if (g.userData.draped) { g.attributes.position.array.set(g.userData.laid); g.attributes.position.needsUpdate = true; g.userData.draped = 0; }
  const rows = list.filter(o => o.isSkinnedMesh && o.geometry.attributes.normal && !o.geometry.attributes.position.isInterleavedBufferAttribute)
    // A tucked-in top goes under the waistband. An open shirt goes over a tee.
    .map(o => { const d = drawOf(o), slot = o.userData.grown ? 'body' : /^bodychains/i.test(d) ? 'skin' : describe(d).slot; return { o, slot, layer: slot !== 'top' ? LAYER[slot] ?? -1 : /_tu(_|$)/i.test(d) ? .8 : /_[oh]_[a-z]{2}_|(?<!_c)_oc_/i.test(d) ? 2.5 : LAYER.top, head: /(^|_)(head|eyes|teeth|eyecaps)/i.test(d) }; }).filter(x => x.layer >= 0 && !x.head);
  // Tights and leggings go under the shorts or skirt worn with them.
  const base = x => /(^|_)(basebottoms|pantsleggings)/i.test(drawOf(x.o)); if (rows.some(x => x.slot === 'bot' && !base(x))) for (const x of rows) if (x.slot === 'bot' && base(x)) x.layer = .7;
  // Everything worn that has a rule of the game's, by model.
  const worn = new Map(), done = new Set(); for (const o of list) { const rule = o.geometry.attributes.position && ruleOf(o), d = rule && drawOf(o); if (d) (worn.get(d) || worn.set(d, { rule, list: [] }).get(d)).list.push(o); }
  const nude = list.filter(o => o.isSkinnedMesh && !o.userData.grown && /(^|_)(hand|feet)_/i.test(drawOf(o)) && o.geometry.attributes.normal), skins = { id: nude.map(o => o.uuid).join(), list: nude };
  const grids = new Map(), still = list => list.every(x => x.sig && turn(x) > last), gridOf = list => { const k = list.map(x => rows.indexOf(x)).join(); return k.includes('-1') ? gridFor(list) : grids.get(k) || grids.set(k, still(list) ? from('grid ' + list.map(x => x.sig), () => gridFor(list)) : gridFor(list)).get(k); };
  const gridFor = list => new Grid(list.map(x => x.points ||= surface(x.o, null, .01, true)), CELL);
  const lines = new Map(), spots = new Map(), spotsOf = o => spots.get(o) || spots.set(o, surface(o, null, .01, true, true)).get(o), sightOf = list => { const k = list.map(x => x.o.id).join(), make = () => sight(list.map(x => spotsOf(x.o))); return lines.get(k) || lines.set(k, (still(list) ? from('sight ' + list.map(x => x.sig), make) : make())()).get(k); };
  // Takes from a list of hidden points what one would still see. Only cloth that is itself still drawn hides anything: a sock in a legging and the
  // legging in the shoe would otherwise each cut the other away.
  const show = (o, list, over, way, shaft = -9, keep, flap = list.flap) => {
    if (!over.length || !list.includes(1)) return;
    const g = o.geometry, q = g.userData.rest || g.attributes.position.array, n = g.attributes.normal, look = sightOf(over), throat = Math.min(...(g.userData.neckline || []).map(i => q[i * 3 + 1])) - .08, arms = hanging(o), seen = [], out = new Uint8Array(list.length);
    for (let i = 0; i < list.length; i++) if (list[i]) { const is = q[i * 3 + 1] < shaft - .02 || keep?.[i] || flap?.[i] ? 2 : look(q[i * 3], q[i * 3 + 1], q[i * 3 + 2], way ? way[i * 3] : n.getX(i), way ? way[i * 3 + 1] : n.getY(i), way ? way[i * 3 + 2] : n.getZ(i), arms(i), !!keep); if (is === 1) seen.push(i); else if (is && !(q[i * 3 + 1] > throat)) out[i] = 1; }
    margin(list, seen, q, .02, out); return out;
  };
  // Trousers hang over every low shoe with its sock, and over the boots they have a rule against. The other boots take them in, but for parts that lie mostly inside.
  const legs = rows.filter(x => x.slot === 'bot' || x.slot === 'full'), feet = rows.filter(x => x.layer === 2 && describe(drawOf(x.o)).slot === 'shoe');
  const turn = x => x.inside ? .9 : x.layer; let last = -1;
  const pairs = [...legs, 0, ...feet].map(x => x && x.o.geometry.uuid + x.layer).join(); if (tread?.pairs === pairs) feet.forEach((x, i) => Object.assign(x, tread.feet[i]));
  else if (legs.length && feet.length) {
    const grid = new Grid(legs.map(x => x.raw = surface(x.o)), CELL);
    for (const x of feet) { let over = 0, all = 0; const { o } = x, sides = new Int8Array(o.geometry.attributes.position.count), g = o.geometry, q = g.userData.rest || g.attributes.position.array, n = g.attributes.normal; for (let i = 0; i < n.count; i++) { let best = .012, side = 0; nearby(grid, q[i * 3], q[i * 3 + 1], q[i * 3 + 2], n.getX(i), n.getY(i), n.getZ(i), 0, .012, (out, aside) => { if (aside < best) { best = aside; side = out; } }); if (best < .012) { all++; sides[i] = side > 0 ? 1 : -1; if (side > 0) over++; } }
      const rule = ruleOf(o), hose = legs.map(l => ruleOf(l.o)); if (hose.some(t => takes(rule, t))) continue;
      if (hose.some(t => covers(t, rule)) || over && !/(^|_)boots/i.test(drawOf(o))) { x.layer = legs.some(l => l.layer < 1) ? .6 : .9; x.below = 1; } else if (all && over >= all * .7) x.layer = .9; else if (over) part(x, sides); }
  }
  tread = { pairs, feet: feet.map(({ layer, below, inside, outer }) => ({ layer, below, inside, outer })) };
  // What lies under the same things as last time lies as it did: only what the change touches is fitted again, a whole layer at a time. (Not where a
  // shoe goes partly into the trousers: there each looks at the other as it is stored.)
  const heels = rows.filter(x => RAISED(x.o)).map(x => x.o.geometry.uuid).join(), covers_ = x => rows.filter(y => y.layer > x.layer && y.slot !== 'skin'), order = [...rows].sort((a, b) => turn(b) - turn(a)), kept = new Set();
  if (!rows.some(x => x.inside)) {
    for (const x of order) { const rule = ruleOf(x.o); x.sig = nameFor([x.o.geometry.uuid, x.layer, x.below, skins.id, heels, ...[...worn].filter(([, w]) => rule && w.rule[1].some(([layer]) => layer === rule[0])).map(([d, w]) => d + w.list.map(o => o.geometry.uuid)), '<', ...covers_(x).map(y => y.sig)].join('|')); }
    for (const x of order) if (covers_(x).length && rows.every(y => y.layer !== x.layer || y.o.geometry.userData.sig === y.sig)) kept.add(x.o);
  }
  for (const o of list) if (!kept.has(o)) undo(o); for (const x of rows) if (x.raw && !kept.has(x.o)) x.points = x.raw;
  // From the outside in, so each layer lies under where the one over it ends up. A shoe that goes up into a trouser leg comes after the trousers.
  const moves = new Map(), settle = () => { for (const parts of moves.values()) { press(parts); for (const [o] of parts) rows.find(x => x.o === o).points = null; } if (moves.size) { grids.clear(); lines.clear(); spots.clear(); } moves.clear(); };
  last = 9;
  for (const inner of order) {
    if (kept.has(inner.o)) { done.add(inner.o); if (turn(inner) !== last) { settle(); last = turn(inner); } continue; }
    if (turn(inner) !== last) { settle(); last = turn(inner); }
    const more = rows.filter(x => x.layer > inner.layer && x.slot !== 'skin'), over = inner.inside ? [...legs, ...more] : more; if (!over.length) continue;
    const cover = gridOf(over.map(x => inner.layer === 1 && x.outer ? { points: x.outer } : x)), beyond = inner.inside && gridOf(more), g = inner.o.geometry, p = g.attributes.position, n = g.attributes.normal, under = new Uint8Array(p.count), way = inner.layer > 0 && inner.slot !== 'shoe' && nude.length ? outward(inner.o, skins) : null; let high = 9;
    const rest = g.userData.rest ||= Float32Array.from(p.array), hood = /_hd(_|$)/i.test(drawOf(inner.o)) && gridOf(rows.filter(x => drawOf(x.o) === drawOf(inner.o)));
    if (hood) { const neck = inner.o.skeleton.bones.findIndex(b => /^SKEL_Neck_?\d*$/i.test(nameOf(b))); high = neck < 0 ? 9 : inner.o.skeleton.boneInverses[neck].clone().invert().elements[13] - .32; }
    // A tee under an open shirt, and a foot in a closed boot (its shape is a flat foot's, so toes can come through).
    const shirt = (inner.slot === 'top' || inner.slot === 'under') && over.some(x => x.layer === 2.5) && gridOf(over.filter(x => x.layer === 2.5));
    const boots = /(^|_)feet_/i.test(drawOf(inner.o)) ? over.filter(x => /(^|_)boots/i.test(drawOf(x.o))) : []; let shaft = -9;
    for (const x of boots) { const q = x.points ||= surface(x.o, null, .01, true); for (let i = 1; i < q.length; i += 4) shaft = Math.max(shaft, q[i]); }
    // Trousers rest on a low shoe, only a boot takes them in.
    let rests = -9; if (inner.layer === 1) for (const x of over) if (describe(drawOf(x.o)).slot === 'shoe' && !/(^|_)boots/i.test(drawOf(x.o))) for (let q = x.points ||= surface(x.o, null, .01, true), i = 1; i < q.length; i += 4) rests = Math.max(rests, q[i]);
    const raised = /(^|_)feet_/i.test(drawOf(inner.o)) || inner.slot === 'sock' ? over.filter(x => RAISED(x.o) || OPEN(x.o)) : [], behind = raised.length && upper(raised);
    const moved = way && new Float32Array(p.count), room = shirt && new Float32Array(p.count).fill(9), cut = hidden(inner.o, worn), sure = cut && /^feet_/i.test(drawOf(inner.o)) && over.every(x => ruleOf(x.o)), peek = cut && inner.slot === 'shoe'; // the game's rule covers what is hidden of a shoe: only what sticks out through the trousers goes too
    if (!inner.below) for (let i = 0; i < p.count; i++) { // (over a shoe that is below, drape() lays the hem: nothing else of it has to go)
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2], nx = way ? way[i * 3] : n.getX(i), ny = way ? way[i * 3 + 1] : n.getY(i), nz = way ? way[i * 3 + 2] : n.getZ(i), hem = beyond && inner.inside[i], grid = beyond && !hem ? beyond : cover; let push = 0;
      if (y < shaft - .02) under[i] = 1;
      // In a raised shoe the insole lies under the toes: it neither covers nor pushes them.
      const foot = behind ? behind(x, y, z) : 0; if (foot === 2) under[i] = 1;
      if (shirt) for (const far of [0, -.035]) nearby(shirt, x, y, z, nx, ny, nz, far, .015, (out, side, full) => { if (side < .015 && out > -.06 && full) { under[i] = 1; room[i] = Math.min(room[i], out); } });
      // What bulges through an open front goes in as far as it has to.
      if (shirt && room[i] < GAP && room[i] > -.03) push = GAP - room[i];
      // At the end of a trouser leg a shoe keeps its shape; higher up it is hidden also where it is wider than the leg.
      let end = hem; if (hem) nearby(grid, x, y, z, nx, ny, nz, 0, CELL, (out, side, full, a, b) => { if (side < CELL && b < y - .01) end = false; });
      const plain = !foot && !end; if (plain) { push = weigh(grid, x, y, z, nx, ny, nz, CELL, .012, GAP, MOST, push, !!under[i], peek); if (grid.hit) under[i] = 1; }
      else nearby(grid, x, y, z, nx, ny, nz, 0, CELL, (out, side, full, a, b, c) => {
        if (foot && (!full || side > (ny > .3 ? .01 : .006) || out < (ny > .3 ? -.02 : -.008) || behind.sole(a, b, c))) return; // toes are thin: only a strap above presses far
        if (end && (side > .008 || out < 0)) return;
        if (side < .012 && full && !foot && (!peek || out < .003)) under[i] = 1;
        if (side < CELL && out < GAP && out > -CELL) push = Math.max(push, Math.min(MOST, GAP - out));
      });
      // A hood that is down lies over the jacket's back. It is where the top has a second layer of itself below.
      if (hood && y > high && z < 0 && Math.abs(x) < .2) { let twice = false; for (let far = -.02; far > -.08 && !twice; far -= .02) nearby(hood, x, y, z, nx, ny, nz, far, .008, (out, side) => { return out < -.012 && (twice = true); }); if (twice) { under[i] = 0; continue; } }
      // Looser cloth further out covers it too.
      for (let far = .04; far < .09 && !under[i] && !foot && !peek; far += .02) if (room) nearby(grid, x, y, z, nx, ny, nz, far, .012, (out, side, full) => { if (out > 0 && full) { under[i] = 1; room[i] = Math.min(room[i], out); } }); else if (covered(grid, x, y, z, nx, ny, nz, far, .012, 0, 9, !plain)) under[i] = 1;
      // A bulky top can bulge through a tight jacket.
      if (!under[i] && inner.layer >= .8) if (covered(grid, x, y, z, nx, ny, nz, -.04, .012, -.06, 0, !plain || !!peek)) under[i] = 1;
      // Hair is left out or left alone: a strand that moves off its middle line is drawn as a thick spike.
      if (y < rests + .01 || inner.slot === 'skin') push = 0; // (a chain lies on the skin: moved in it would sink away)
      if (way) moved[i] = push; else if (push && !inner.o.userData.grown) { p.array[i * 3] = x - nx * push; p.array[i * 3 + 1] = y - ny * push; p.array[i * 3 + 2] = z - nz * push; }
    }
    if (way) { const d = drawOf(inner.o); (moves.get(d) || moves.set(d, []).get(d)).push([inner.o, moved]); }
    // The game says which skin is hidden: no need to guess from the shapes. Cloth under cloth it also presses flat, which the
    // export does not have, so there the shapes still count as well.
    if (sure) { show(inner.o, cut, over, way, shaft); p.needsUpdate = true; without(g, cut); done.add(inner.o); continue; }
    // An open shirt hangs loose, so one can look in behind its edge: the tee goes on for 5 cm there, where it has room, and further behind an edge that hangs far off.
    if (shirt) {
      const R = .08, seen = new Cubes(R);
      for (let i = 0; i < p.count; i++) if (!under[i]) seen.add(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2], i);
      for (let i = 0; i < p.count; i++) if (under[i] && room[i] > -.03) { // (9: covered by something else, such as a waistband, which it goes into a little way)
        const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2]; let near = false;
        for (let a = -1; a < 2 && !near; a++) for (let b = -1; b < 2 && !near; b++) for (let c = -1; c < 2 && !near; c++) near = !!seen.get(x + a * R, y + b * R, z + c * R)?.some(j => Math.hypot(rest[j * 3] - x, rest[j * 3 + 1] - y, rest[j * 3 + 2] - z) < Math.min(R, room[i] > 8 ? .06 : Math.max(.06, room[i] * 2)));
        if (near) under[i] = 0;
      }
    }
    // (Under an open shirt the game changes to a tee cut to fit, so its patches do not suit the whole one.)
    const keep = peek && under.slice(); // laces and all that comes through the trousers
    if (cut && !shirt) for (let i = 0; i < cut.length; i++) if (cut[i]) under[i] = 1;
    if (/^hand_/i.test(drawOf(inner.o))) for (const i of neckline(inner.o, list)) {
      const at = [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]]; let high = false; nearby(cover, ...at, 0, 1, 0, .045, .04, out => (high ||= out > .03));
      if (!high) { under[i] = 0; p.array.set(at, i * 3); } // (the neck itself is not pushed in, so neither is this)
    }
    const was = under.slice(), out = show(inner.o, under, over, way, shaft, keep, cut?.flap);
    p.needsUpdate = true; hide(g, under, !!shirt || !!inner.inside || !!(behind && behind.closed), was, out); done.add(inner.o);
  }
  settle();
  // What drape() needs: the garments round the legs as they lie now, what is under them, and the tops that hang over them. Tights first.
  drapes = []; const nudeLegs = nude.filter(o => /(^|_)feet_/i.test(drawOf(o))), shoes = feet.filter(x => x.below || x.layer < 1).map(x => x.o), coats = rows.filter(x => x.layer >= 2 && (x.slot === 'top' || x.slot === 'out')).map(x => x.o);
  for (const x of legs) { outward(x.o, skins); x.o.geometry.userData.laid = x.o.geometry.attributes.position.array.slice(); }
  const arms = nude.filter(o => /(^|_)hand_/i.test(drawOf(o))), sleeved = rows.filter(x => !legs.includes(x) && ['top', 'out', 'under'].includes(x.slot) && x.layer >= .8);
  for (const x of sleeved) { outward(x.o, skins); x.o.geometry.userData.laid = x.o.geometry.attributes.position.array.slice(); }
  // Sleeves lie over the arm. The leg counts whole, also where the game hides it: it still holds the trousers out.
  if (arms.length) for (const layer of [...new Set(sleeved.map(x => x.layer))].sort()) drapes.push({ over: sleeved.filter(x => x.layer === layer).map(x => x.o), arms, under: [], shoes: [], coats: sleeved.filter(x => x.layer > layer).map(x => x.o) });
  for (const layer of [.7, 1]) { const over = legs.filter(x => x.layer === layer).map(x => x.o); if (over.length) drapes.push({ over, shoes, coats, whole: nudeLegs, arms: legs.some(x => x.layer === layer && x.slot === 'full') ? arms : [], under: [...nudeLegs, ...rows.filter(x => x.slot === 'sock' || x.slot === 'bot' && x.layer < layer).map(x => x.o)] }); }
  // A body chain lies on the skin (some are stored up to 5 mm inside it).
  const chains = list.filter(o => o.isSkinnedMesh && o.geometry.attributes.normal && /(^|_)bodychain/i.test(drawOf(o)));
  for (const o of chains) onSkin(o, skins);
  for (const x of rows) x.o.geometry.userData.sig = x.sig; // (nothing below touches these)
  // And a necklace that the game shows whole with a closed top lies on that top, or half its links would be inside it.
  const tops = rows.filter(x => ['top', 'full'].includes(x.slot) && x.layer >= .8 && x.layer <= 2);
  if (tops.length && nude.length) for (const o of list) if (o.isSkinnedMesh && o.geometry.attributes.normal && /(^|_)necklace/i.test(drawOf(o)) && ruleOf(o) && !tops.some(x => covers(ruleOf(x.o), ruleOf(o))))
    onSkin(o, skins, (...at) => { let up = 0; nearby(gridOf(tops), ...at, .005, .006, (out, side, full) => { if (full && out > -.003 && out < .03) up = Math.max(up, out + .003); }); return up; });
  // The game's rule can leave a few links of a chain just under the collar, where they come through the cloth: what cloth lies on goes with the rest.
  const buried = (o, cut, rule) => {
    const over = rows.filter(x => x.layer >= .8 && x.slot !== 'shoe' && (ruleOf(x.o)?.[1] || []).some(([layer]) => layer === rule[0])); if (!cut.includes(1) || !over.length || !nude.length) return;
    const grid = gridOf(over), q = o.geometry.userData.rest || o.geometry.attributes.position.array, way = outward(o, skins);
    for (let i = 0; i < cut.length; i++) if (!cut[i]) nearby(grid, q[i * 3], q[i * 3 + 1], q[i * 3 + 2], way[i * 3], way[i * 3 + 1], way[i * 3 + 2], .01, .007, (out, side, full) => { if (full && out > -.006 && out < .03) { cut[i] = 1; return true; } });
  };
  // Jewelry, gloves, nails and all else that the shapes above leave alone.
  for (const o of list) if (!done.has(o)) { const cut = !o.userData.grown && hidden(o, worn); if (cut) { if (o.isSkinnedMesh && o.geometry.attributes.normal) { const d = drawOf(o), rule = ruleOf(o); if (describe(d).slot === 'neck') buried(o, cut, rule); show(o, cut, [...worn].filter(([k, x]) => k !== d && !/(^|_)(hand|feet|head|eyes|teeth|eyecaps)/i.test(k) && x.rule[1].some(([layer]) => layer === rule[0])).flatMap(([, x]) => x.list.filter(o => o.isSkinnedMesh).map(o => ({ o })))); } without(o.geometry, cut); } }
}
// The pushes above hold for the body at rest. In a step the thigh comes forward, and a skirt that hangs on both legs does not follow it all the way:
// here the cloth is laid over the leg (tights, sock) again, in the pose, and a trouser hem over its shoe. It is lifted where something comes out or is
// less than GAP below it, and round there less and less.
let drapes = null; const BOX = .03;
// The points of a mesh in the pose, [x, y, z, normal, ...], and the turn of each when asked for.
function posed(o, normal, keep) {
  const g = o.geometry, p = g.attributes.position.array, N = p.length / 3, I = g.attributes.skinIndex, W = g.attributes.skinWeight, B = o.skeleton.boneMatrices, at = new Float32Array(N * 6), turn = keep && new Float32Array(N * 9), m = new Float64Array(12);
  for (let i = 0; i < N; i++) {
    m.fill(0); for (let c = 0; c < 4; c++) { const v = W.getComponent(i, c); if (v) for (let e = I.getComponent(i, c) * 16, k = 0; k < 12; k++) m[k] += v * B[e + (k / 3 | 0) * 4 + k % 3]; }
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2], a = normal[i * 3], b = normal[i * 3 + 1], c = normal[i * 3 + 2];
    for (let k = 0; k < 3; k++) { at[i * 6 + k] = m[k] * x + m[3 + k] * y + m[6 + k] * z + m[9 + k]; at[i * 6 + 3 + k] = m[k] * a + m[3 + k] * b + m[6 + k] * c; } if (keep) for (let k = 0; k < 9; k++) turn[i * 9 + k] = m[k];
  }
  return { at, turn };
}
// What is drawn of some meshes, in the pose: a point about every 12 mm, sorted into boxes of 3 cm. near(x, y, z, r, tell) goes through the boxes r steps away;
// with a direction `way` only through those that a line that way comes near to (up to 12 mm beside it).
function sample(list, whole = []) { // (`whole`: those that count also where they are not drawn)
  const pts = [], lo = [9, 9, 9], hi = [-9, -9, -9];
  for (const o of list) {
    const g = o.geometry; if (!g.index) continue; const q = posed(o, g.attributes.normal.array).at, all = whole.includes(o) && g.userData.faces, ix = all || g.index.array, n = all ? all.length : Math.min(g.index.count, g.drawRange.count), told = new Uint8Array(q.length / 6);
    for (let f = 0; f < n; f += 3) {
      const [a, b, c] = [ix[f] * 6, ix[f + 1] * 6, ix[f + 2] * 6], long = (a, b) => Math.hypot(q[a] - q[b], q[a + 1] - q[b + 1], q[a + 2] - q[b + 2]), cut = Math.min(8, Math.max(1, Math.ceil(Math.max(long(a, b), long(b, c), long(a, c)) / .012)));
      for (let u = 0; u <= cut; u++) for (let v = 0; v <= cut - u; v++) { const at = !u && !v ? a : u === cut ? b : v === cut ? c : -1; if (at >= 0) { if (told[at / 6]) continue; told[at / 6] = 1; } const e = u / cut, h = v / cut, d = 1 - e - h; for (let k = 0; k < 6; k++) pts.push(q[a + k] * d + q[b + k] * e + q[c + k] * h); }
    }
  }
  if (!pts.length) return null; for (let i = 0; i < pts.length; i += 6) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pts[i + k]); hi[k] = Math.max(hi[k], pts[i + k]); }
  const [X, Y, Z] = lo.map((v, k) => Math.floor((hi[k] - v) / BOX) + 1), first = new Int32Array(X * Y * Z).fill(-1), next = new Int32Array(pts.length / 6), box = (x, y, z) => [Math.floor((x - lo[0]) / BOX), Math.floor((y - lo[1]) / BOX), Math.floor((z - lo[2]) / BOX)];
  for (let i = 0; i < next.length; i++) { const [a, b, c] = box(pts[i * 6], pts[i * 6 + 1], pts[i * 6 + 2]), k = (a * Y + b) * Z + c; next[i] = first[k]; first[k] = i; }
  return { pts, lo, hi, near: (x, y, z, r, tell, way) => { const [a, b, c] = box(x, y, z); if (a < -r || b < -r || c < -r || a >= X + r || b >= Y + r || c >= Z + r) return;
    for (let e = Math.max(0, a - r); e <= Math.min(X - 1, a + r); e++) for (let f = Math.max(0, b - r); f <= Math.min(Y - 1, b + r); f++) for (let h = Math.max(0, c - r); h <= Math.min(Z - 1, c + r); h++) if (Math.max(Math.abs(e - a), Math.abs(f - b), Math.abs(h - c)) === r) { if (way && first[(e * Y + f) * Z + h] >= 0) { const u = lo[0] + (e + .5) * BOX - x, v = lo[1] + (f + .5) * BOX - y, w = lo[2] + (h + .5) * BOX - z, d = u * way[0] + v * way[1] + w * way[2]; if (d < -.031 || u * u + v * v + w * w - d * d > .039 ** 2) continue; } for (let j = first[(e * Y + f) * Z + h]; j >= 0; j = next[j]) tell(j * 6); } } };
}
function drape(pose) {
  if (!drapes) return;
  for (const { over } of drapes) for (const { geometry: g } of over) if (g.userData.draped) { g.attributes.position.array.set(g.userData.laid); g.attributes.position.needsUpdate = true; g.userData.draped = 0; }
  if (!pose) return; const own = !!moveOf(pose), step = own || pose.on && ['Llegfwd', 'Rlegfwd', 'Lknee', 'Rknee', 'Llegout', 'Rlegout'].some(k => Math.abs(pose[k] || 0) > 5);
  const bent = own || pose.on && ['Lout', 'Lfwd', 'Lbend', 'Rout', 'Rfwd', 'Rbend'].some(k => Math.abs(pose[k] || 0) > 5);
  for (const { over, under, shoes, coats, arms, whole } of drapes) { const skin = step && under.length ? sample(under, whole) : null, sleeve = bent && arms.length ? sample(arms) : null, shoe = sample(shoes); const ready = over.filter(o => o.geometry.userData.laid && o.geometry.userData.out); if (ready.length && (skin || shoe || sleeve)) lay(ready, skin, shoe, (skin || sleeve) && sample(coats), sleeve); } // (a pose can change while the next garment is still being fitted)
}
// How much each point of a garment belongs to a sleeve, 0 to 1: the share of its weight on the arm's bones.
function sleeveOf(o) {
  const g = o.geometry; if (g.userData.sleeve) return g.userData.sleeve;
  const arm = o.skeleton.bones.map(b => { for (let p = b; p; p = p.parent) if (p.isBone && (BONES.arm('L').test(nameOf(p)) || BONES.arm('R').test(nameOf(p)))) return 1; return 0; }), I = g.attributes.skinIndex, W = g.attributes.skinWeight, out = new Float32Array(I.count);
  for (let i = 0; i < out.length; i++) { let w = 0; for (let c = 0; c < 4; c++) if (arm[I.getComponent(i, c)]) w += W.getComponent(i, c); const t = Math.min(1, Math.max(0, (w - .4) / .4)); out[i] = t * t * (3 - 2 * t); }
  return g.userData.sleeve = out;
}
function lay(over, skin, shoe, coat, sleeve) {
  // How far, and which way, a spot of cloth has to go.
  const lift = s => {
    const { x, y, z, a, b, c } = s; s.w = 0;
    // The nearest skin that faces the same way tells.
    // (An arm only moves its sleeve, never the side of the shirt next to it.)
    for (const from of [s.shod ? null : skin, s.arm ? sleeve : null]) { if (!from) continue; const q = from.pts, part = from === sleeve ? s.arm : 1; let best = (from === sleeve ? .025 : .06) ** 2, hit = -1; // (no further than half a wrist, or a lining is matched to the arm's other side)
    for (let r = 0; r < 3 && (r < 2 || hit < 0); r++) from.near(x, y, z, r, j => { const d = (x - q[j]) ** 2 + (y - q[j + 1]) ** 2 + (z - q[j + 2]) ** 2; if (d < best && a * q[j + 3] + b * q[j + 4] + c * q[j + 5] > .2) { best = d; hit = j; } });
    if (hit >= 0) { const n = q.slice(hit + 3, hit + 6), d = (x - q[hit]) * n[0] + (y - q[hit + 1]) * n[1] + (z - q[hit + 2]) * n[2]; if (d < GAP && best - d * d < .015 ** 2 && (GAP - d) * part > s.w) { s.w = (GAP - d) * part; s.n = n; s.by = from; } } }
  };
  // The way up the leg at a spot, and the way out from the middle of the shin (at rest it stands nearly upright; a fold's own normal can look anywhere).
  const shin = o => { const [a, b] = ['calf', 'foot'].map(k => ['L', 'R'].map(s => { const j = o.skeleton.bones.findIndex(b => BONES[k](s).test(nameOf(b))); return j < 0 ? null : V().setFromMatrixPosition(o.skeleton.boneInverses[j].clone().invert()); })); return [...a, ...b].includes(null) ? null : [0, 1].map(i => y => { const t = (y - b[i].y) / (a[i].y - b[i].y); return [b[i].x + (a[i].x - b[i].x) * t, b[i].z + (a[i].z - b[i].z) * t]; }); };
  const square = (s, t, i, at, x, y, z) => { const [u, w] = at.map(f => f(y)).map(([a, c]) => [x - a, z - c]).sort((a, b) => Math.hypot(...a) - Math.hypot(...b))[0], to = (x, y, z) => { const v = [0, 1, 2].map(k => t[i + k] * x + t[i + 3 + k] * y + t[i + 6 + k] * z), l = Math.hypot(...v) || 1; return v.map(e => e / l); }; s.leg = to(0, 1, 0); s.flat = to(u, 0, w); };
  const S = .03, SLOPE = .2, all = []; let cells = new Cubes(S), todo = [];
  // Far from the shoe nothing moves for it.
  const far = (x, y, z, by) => !shoe || x < shoe.lo[0] - by || x > shoe.hi[0] + by || y < shoe.lo[1] - by || y > shoe.hi[1] + by || z < shoe.lo[2] - by || z > shoe.hi[2] + by;
  for (const o of over) {
    const { out, laid } = o.geometry.userData, { at: q, turn } = posed(o, out.n, true), low = shoe && shin(o), mine = [], inArm = sleeve && sleeveOf(o);
    for (let i = 0; i < out.id.length; i++) if (!mine[out.id[i]]) { const j = i * 6; if (!skin && !(sleeve && inArm[i]) && far(q[j], q[j + 1], q[j + 2], .3)) continue; const l = Math.hypot(q[j + 3], q[j + 4], q[j + 5]) || 1, s = mine[out.id[i]] = { x: q[j], y: q[j + 1], z: q[j + 2], a: q[j + 3] / l, b: q[j + 4] / l, c: q[j + 5] / l, w: 0, n: null, arm: inArm ? inArm[i] : 0, go: [0, 0, 0], home: [q[j], q[j + 1], q[j + 2]] }; if (low && !far(s.x, s.y, s.z, .3)) square(s, turn, i * 9, low, laid[i * 3], laid[i * 3 + 1], laid[i * 3 + 2]); todo.push(s); cells.add(s.x, s.y, s.z, s); }
    all.push([o, out.id, mine, turn, laid]);
  }
  const spots = todo;
  if (!skin && !sleeve) todo = [];
  // Cloth that lies over the shoe is held by the shoe, not by the foot in it.
  if (skin && shoe) for (const s of spots) if (s.flat) { const { x, y, z, flat: [e, f, g], leg: [k, l, m] } = s; for (let r = 0; r < 3 && !s.shod; r++) shoe.near(x, y, z, r, j => { const u = shoe.pts[j] - x, v = shoe.pts[j + 1] - y, w = shoe.pts[j + 2] - z, d = u * e + v * f + w * g; if (d > -GAP && d < .04 && u * k + v * l + w * m > -.003 && u * u + v * v + w * w - d * d < .012 ** 2) s.shod = 1; }, s.flat); }
  // As in press(): one spot per 3 cm speaks for those round it, so lining and cloth stay apart as they were. What still comes out goes once more.
  for (let pass = 0; pass < 2 && todo.length; pass++) {
    todo.forEach(lift); const near = new Map();
    for (const l of cells.all) { const s = l.reduce((a, b) => b.w > a.w ? b : a); if (!s.w) continue; const r = Math.ceil(s.w / SLOPE / S), [x, y, z] = s.home;
      for (const l of cells.around(x, y, z, r, s.w / SLOPE)) for (const t of l) { const d = (s.w - SLOPE * Math.hypot(t.home[0] - x, t.home[1] - y, t.home[2] - z)) * (s.by === sleeve ? t.arm * Math.min(1, Math.max(0, (t.a * s.n[0] + t.b * s.n[1] + t.c * s.n[2]) * 2)) : 1); if (d > 0) { // (a sleeve is narrow: its other side stays where it is)
        const m = near.get(t) || near.set(t, [0, 0, 0, 0]).get(t); m[3] = Math.max(m[3], d); for (let k = 0; k < 3; k++) m[k] += s.n[k] * d; } } }
    for (const [s, m] of near) { const l = m[3] / (Math.hypot(m[0], m[1], m[2]) || 1); for (let k = 0; k < 3; k++) s.go[k] += m[k] * l; s.x += m[0] * l; s.y += m[1] * l; s.z += m[2] * l; }
    for (const s of todo) s.w = 0; todo = [...near.keys()];
  }
  // Of a shoe all has to go under, laces too: whatever lies further out from the shin than the cloth, and not below it. A trouser leg gets wider there, and
  // from there on less and less.
  if (shoe) {
    // (Last, from where the cloth lies by now, so that nothing pulls it off the shoe again.)
    cells = new Cubes(S); for (const s of spots) { s.w = 0; cells.add(s.x, s.y, s.z, s); }
    for (const s of spots) if (s.flat) { const { x, y, z, flat: [e, f, g], leg: [k, l, m] } = s; for (let r = 0; r < 3; r++) shoe.near(x, y, z, r, j => { const u = shoe.pts[j] - x, v = shoe.pts[j + 1] - y, w = shoe.pts[j + 2] - z, d = u * e + v * f + w * g; if (d > -GAP && d < .04 && d + GAP > s.w && u * k + v * l + w * m > -.003 && u * u + v * v + w * w - d * d < .012 ** 2) s.w = d + GAP; }, s.flat); }
    const wide = new Map(); for (const l of cells.all) { const s = l.reduce((a, b) => b.w > a.w ? b : a); if (!s.w) continue; const r = Math.ceil(s.w / SLOPE / S), { x, y, z } = s;
      for (const l of cells.around(x, y, z, r, s.w / SLOPE)) for (const t of l) { const d = s.w - SLOPE * Math.hypot(t.x - x, t.y - y, t.z - z); if (d > (wide.get(t) || 0)) wide.set(t, d); } }
    for (const [s, d] of wide) if (s.flat) for (let k = 0; k < 3; k++) s.go[k] += s.flat[k] * d;
  }
  // Under a top it goes no further than the top: what is below that is not seen.
  if (coat) for (const l of all) for (const s of l[2]) {
    const w = s ? Math.hypot(...s.go) : 0; if (!w) continue; const [a, b, c] = s.go.map(v => v / w), [x, y, z] = s.home; let most = w;
    for (let r = 0; r < 2; r++) coat.near(x, y, z, r, j => { const e = coat.pts[j] - x, f = coat.pts[j + 1] - y, h = coat.pts[j + 2] - z, d = e * a + f * b + h * c; if (d > -GAP && d - GAP < most && e * e + f * f + h * h - d * d < .012 ** 2) most = Math.max(0, d - GAP); }, [a, b, c]);
    if (most < w) s.go = s.go.map(v => v * most / w);
  }
  for (const [o, id, mine, turn, laid] of all) {
    const p = o.geometry.attributes.position; let any = 0;
    for (let i = 0; i < id.length; i++) {
      const s = mine[id[i]]; if (!s) continue; const [x, y, z] = s.go; if (!x && !y && !z) continue; const [a, b, c, d, e, f, g, h, k] = turn.subarray(i * 9, i * 9 + 9), D = a * (e * k - f * h) - d * (b * k - c * h) + g * (b * f - c * e) || 1; any = 1; // back to the shape at rest
      p.array[i * 3] = laid[i * 3] + (x * (e * k - f * h) + y * (g * f - d * k) + z * (d * h - g * e)) / D; p.array[i * 3 + 1] = laid[i * 3 + 1] + (x * (c * h - b * k) + y * (a * k - g * c) + z * (g * b - a * h)) / D; p.array[i * 3 + 2] = laid[i * 3 + 2] + (x * (b * f - c * e) + y * (d * c - a * f) + z * (a * e - d * b)) / D;
    }
    if (any) { p.needsUpdate = true; o.geometry.userData.draped = 1; }
  }
}
// Leaves out the triangles that solid cloth covers, except those next to an opening. Next to a point that show() brought back (hidden in `was`)
// only those that do not stick out.
function hide(g, under, close, was, out) {
  if (!g.index || g.groups.length) return;
  const all = g.userData.faces ||= g.index.array.slice(), q = g.userData.rest, same = new Ids(4096), first = [], id = new Uint32Array(under.length), open = new Uint8Array(under.length);
  // Points split at a texture seam count as one.
  for (let i = 0; i < id.length; i++) { const k = same.id(Math.round(q[i * 3] * 5e3), Math.round(q[i * 3 + 1] * 5e3), Math.round(q[i * 3 + 2] * 5e3)); if (k === first.length) first.push(i); id[i] = first[k]; if (!under[i]) open[id[i]] = Math.max(open[id[i]], was[i] ? 1 : 2); }
  const edge = open.slice();
  if (!close) for (let t = 0; t < all.length; t += 3) { const a = id[all[t]], b = id[all[t + 1]], c = id[all[t + 2]]; const m = Math.max(open[a], open[b], open[c]); if (m) { if (edge[a] < m) edge[a] = m; if (edge[b] < m) edge[b] = m; if (edge[c] < m) edge[c] = m; } }
  let n = 0; const to = g.index.array;
  for (let t = 0; t < all.length; t += 3) { const a = all[t], b = all[t + 1], c = all[t + 2]; const m = Math.max(edge[id[a]], edge[id[b]], edge[id[c]]); if (m > 1 || open[id[a]] || open[id[b]] || open[id[c]] || m && !(out && (out[a] || out[b] || out[c]))) { to[n++] = a; to[n++] = b; to[n++] = c; } }
  g.index.needsUpdate = true; g.setDrawRange(0, n);
}

// ---- pose. Bones are matched by name; the body leads and every garment's own skeleton follows it.
const V = (x, y, z) => new THREE.Vector3(x, y, z), rad = d => d * Math.PI / 180, turnQ = (axis, d) => new THREE.Quaternion().setFromAxisAngle(axis, rad(d));
const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);
const nameOf = b => b.userData.name || b.name;
const BONES = { spine: /^SKEL_Spine_?\w*$/i, neck: /^SKEL_Neck_?\d*$/i, head: /^SKEL_Head$/i, arm: s => RegExp(`^SKEL_${s}_UpperArm$`, 'i'), fore: s => RegExp(`^SKEL_${s}_Fore_?arm$`, 'i'), hand: s => RegExp(`^SKEL_${s}_Hand$`, 'i'), thigh: s => RegExp(`^SKEL_${s}_Thigh$`, 'i'), calf: s => RegExp(`^SKEL_${s}_Calf$`, 'i'), foot: s => RegExp(`^SKEL_${s}_Foot$`, 'i') };
const STILL = new THREE.Matrix4(), REST = { lean: 0, twist: 0, side: 0, turn: 0, nod: 0, tilt: 0, on: 0 };
const LIMB = ['Lout', 'Lfwd', 'Lbend', 'Lroll', 'Rout', 'Rfwd', 'Rbend', 'Rroll', 'Llegout', 'Llegfwd', 'Lknee', 'Rlegout', 'Rlegfwd', 'Rknee'];
function restOf(root) {
  if (root.userData.rest) return root.userData.rest;
  const bones = []; root.updateMatrixWorld(true);
  root.traverse(o => o.isBone && bones.push({ b: o, name: nameOf(o), rest: o.matrixWorld.clone(), local: o.matrix.clone() }));
  // The renderer goes through all there is in the scene several times a picture. The bones, some thousands, move only in applyPose(): it need not look at them.
  for (const { b } of bones) if (!b.parent?.isBone) { let any = 0; b.traverse(o => any ||= o.isMesh || o.isLine || o.isPoints); if (any) root.userData.slow = 1; else { b.visible = false; b.updateMatrixWorld = () => {}; } }
  return root.userData.rest = bones;
}
// The game's own stances and moves (poses/poses.json with J.bin and L.bin, beside the clothes): for every moment the turn of each bone against its
// parent, and where the root stands. A pose that names one (`clip`) is stood as the game stands it, at `t` seconds.
async function readMoves(d) {
  const j = JSON.parse(await (await fileAt('poses/poses.json', d)).text());
  for (const w of ['J', 'L']) if (j[w]) { j[w].get = () => j[w].got ||= fileAt(`poses/${w}.bin`, d).then(f => f.arrayBuffer()).then(b => { j[w].data = b; }).catch(() => { j[w].got = null; }); // (asked for with the clothes of that one)
    j[w].turns = new Map(j[w].turn.map((n, i) => [n, i])); j[w].goes = new Map(j[w].move.map((n, i) => [n, i])); }
  return j;
}
const moveOf = pose => { const m = pose?.on && pose.clip && disk?.moves?.[shown?.who]; return m?.data && m.clips[pose.clip] ? m : null; };
function stand(bones, m, clip, t = 0, keep = null) { // `keep`: where it stood at the start; while it moves the feet stay there and the hips sway
  const c = m.clips[clip], B = m.turn.length, T = m.move.length, go = c.go ||= new Float32Array(m.data, c.at, c.n * T * 3), turn = c.turn ||= new Int16Array(m.data, c.at + c.n * T * 12, c.n * B * 4);
  const at = Math.min(c.n - 1, (t % c.len) / c.len * (c.n - 1)), f = Math.min(c.n - 2, Math.floor(at)), k = at - f, now = new Map(), q = new THREE.Quaternion(), e = new THREE.Quaternion(), w = V(), local = new THREE.Matrix4();
  for (const x of bones) {
    const own = x.own ||= (() => { const p = V(), r = new THREE.Quaternion(), z = V(); x.local.decompose(p, r, z); return { p, r, z }; })(), i = m.turns.get(x.name), g = m.goes.get(x.name);
    q.copy(own.r); w.copy(own.p);
    if (i !== undefined) { const a = (f * B + i) * 4, b = a + B * 4; if (turn[a] || turn[a + 1] || turn[a + 2] || turn[a + 3]) { q.fromArray(turn, a); e.fromArray(turn, b); q.normalize().slerp(e.normalize(), k); } }
    if (g !== undefined) { const a = (f * T + g) * 3, b = a + T * 3; if (go[a] === go[a]) w.fromArray(go, a).lerp(V().fromArray(go, b), k); }
    const up = now.get(x.b.parent) || (x.top ||= x.rest.clone().multiply(x.local.clone().invert()));
    now.set(x.b, new THREE.Matrix4().multiplyMatrices(up, local.compose(w, q, own.z)));
  }
  // The game counts forward the other way round. Then: feet on the floor, and the hips over the spot they stood on.
  const hips = bones.find(x => /^SKEL_Pelvis$/i.test(x.name)), feet = bones.filter(x => /^SKEL_[LR]_(Foot|Toe0)$/i.test(x.name)), round = new THREE.Matrix4().makeRotationY(Math.PI); now.forEach(o => o.premultiply(round));
  let put = keep; if (!put && hips && feet.length) { const h = now.get(hips.b).elements, r = hips.rest.elements; put = new THREE.Matrix4().makeTranslation(r[12] - h[12], -Math.min(...feet.map(x => now.get(x.b).elements[13] - x.rest.elements[13])), r[14] - h[14]); }
  if (put) now.forEach(o => o.premultiply(put)); if (!keep) shown.put = put;
  return now;
}
function solve(bones, pose) {
  const m = moveOf(pose); if (m) return stand(bones, m, pose.clip, pose.t, pose.live && shown.put);
  const at = re => bones.find(x => re.test(x.name)), now = new Map(bones.map(x => [x.b, x.rest.clone()]));
  const pos = x => V().setFromMatrixPosition(now.get(x.b));
  const spin = (x, q) => { const c = pos(x), m = new THREE.Matrix4().makeTranslation(c).multiply(new THREE.Matrix4().makeRotationFromQuaternion(q)).multiply(new THREE.Matrix4().makeTranslation(c.clone().negate())); x.b.traverse(o => now.has(o) && now.get(o).premultiply(m)); };
  const p = { ...Object.fromEntries(LIMB.map(k => [k, 0])), ...REST, ...pose }, all = new THREE.Quaternion();
  const spines = bones.filter(x => BONES.spine.test(x.name) && !/root/i.test(x.name));
  for (const x of spines) { const k = 1 / spines.length, q = turnQ(Y, p.twist * k).multiply(turnQ(X, p.lean * k)).multiply(turnQ(Z, -p.side * k)); spin(x, q); all.premultiply(q); }
  const neck = [at(BONES.neck), at(BONES.head)].filter(Boolean);
  for (const x of neck) { const k = 1 / neck.length; spin(x, all.clone().multiply(turnQ(Y, p.turn * k)).multiply(turnQ(X, p.nod * k)).multiply(turnQ(Z, -p.tilt * k)).multiply(all.clone().invert())); }
  const aim2 = (a, b, dir) => { if (a && b) spin(a, new THREE.Quaternion().setFromUnitVectors(pos(b).sub(pos(a)).normalize(), dir)); };
  const limb = (s, a, b, c, out, fwd, bend, roll, frame, knee) => {
    const [i, j, k] = [at(a(s)), at(b(s)), at(c(s))]; if (!i || !j || !k) return;
    const w = s === 'L' ? 1 : -1, o = rad(out), f = rad(fwd), up = V(w * Math.sin(o), -Math.cos(o) * Math.cos(f), Math.cos(o) * Math.sin(f)).normalize();
    let to = knee ? V(0, -Math.sin(f), -Math.cos(f)) : V(0, 0, 1); to.addScaledVector(up, -to.dot(up)); if (to.length() < .05) to = V(0, 1, 0).addScaledVector(up, -up.y); to.normalize().applyAxisAngle(up, rad(roll) * w);
    const low = up.clone().multiplyScalar(Math.cos(rad(bend))).addScaledVector(to, Math.sin(rad(bend))).normalize();
    aim2(i, j, up.applyQuaternion(frame)); aim2(j, k, low.applyQuaternion(frame));
  };
  const feet = ['L', 'R'].map(s => at(BONES.foot(s))).filter(Boolean), floor = feet.map(x => pos(x).y);
  for (const s of ['L', 'R']) {
    const foot = at(BONES.foot(s)), was = foot && now.get(foot.b).clone();
    limb(s, BONES.arm, BONES.fore, BONES.hand, p[s + 'out'], p[s + 'fwd'], p[s + 'bend'], p[s + 'roll'], all);
    limb(s, BONES.thigh, BONES.calf, BONES.foot, p[s + 'legout'], p[s + 'legfwd'], p[s + 'knee'], 0, new THREE.Quaternion(), true);
    // feet stay level
    if (foot) spin(foot, new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(was)).multiply(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(now.get(foot.b))).invert()));
  }
  if (feet.length) { const drop = Math.min(...feet.map((x, i) => pos(x).y - floor[i])), m = new THREE.Matrix4().makeTranslation(0, -drop, 0); now.forEach(q => q.premultiply(m)); }
  return now;
}
// A skeleton works out its numbers once per pose, not once per drawing.
const oncePer = s => { if (!s.due) s.update = function () { if (this.due === 2) { this.due = 1; THREE.Skeleton.prototype.update.call(this); } }; s.due = 2; };
// The next moment of the clip the pose set up below: every bone straight to its place.
function goOn(pose) {
  const now = solve(restOf(shown.lead), pose), { move, mids, rigid, bones, skeletons } = shown.live;
  for (const x of restOf(shown.lead)) { const m = move.get(x.name); if (m.at === x) m.by.multiplyMatrices(now.get(x.b), x.back ||= x.rest.clone().invert()); }
  for (const m of mids) m.by.copy(m.halfway());
  for (const [w, by, rest] of bones) w.multiplyMatrices(by, rest);
  for (const [o, by, up] of rigid) { o.matrix.multiplyMatrices(up, by).multiply(o.userData.rest); o.matrixWorldNeedsUpdate = true; o.updateMatrixWorld(); }
  for (const s of skeletons) { s.due = 2; s.update(); }
}
function applyPose(pose) {
  if (!shown) return;
  const live = pose?.live; if (live && shown.live) return goOn(pose); shown.live = null; if (!live) { tail = null; sway.lag.value.set(0, 0, 0); shown.pose = pose; clock = pose?.t || 0; }
  const lead = shown.lead && restOf(shown.lead), move = new Map();
  if (lead?.length) { const now = pose?.on ? solve(lead, pose) : null; for (const x of lead) move.set(x.name, { at: x, rest: x.rest, by: now ? now.get(x.b).clone().multiply(x.rest.clone().invert()) : new THREE.Matrix4() }); }
  shown.drive = {}; for (const [k, re] of Object.entries({ head: BONES.head, chest: /^SKEL_Spine_?3$/i, hips: /^SKEL_Pelvis$/i, L: BONES.hand('L'), R: BONES.hand('R') })) shown.drive[k] = [...move].find(([n]) => re.test(n))?.[1]; if (!live) { stale = performance.now(); task = null; hush(); }
  shown.head = [...move].find(([k]) => BONES.head.test(k))?.[1];
  // The game ties a watch to the wrist as it runs; its bones hang from no arm.
  const wrist = [...move].find(([k]) => /^SKEL_L_Fore_?arm$/i.test(k))?.[1]; if (wrist) for (const [k, m] of move) if (/^Watch_/i.test(k)) { m.by = wrist.by; if (m !== wrist) m.at = null; }
  // Skirts also hang on bones in the middle between the legs, each halfway between its left and right twin. They stay there in every pose; hung on
  // the hips alone, a step would come out through the cloth.
  const halfway = (name, rest) => {
    const [l, r] = ['L', 'R'].map(s => move.get(name.replace(/^GM_\w+?_C_/i, `GM_L01_${s}_`)) || move.get(`SKEL_${s}_${/Thigh/i.test(name) ? 'Thigh' : 'Calf'}`)); if (!l || !r) return null;
    const at = V().setFromMatrixPosition(rest), go = [l, r].map(m => V().setFromMatrixPosition(m.rest).applyMatrix4(m.by).sub(V().setFromMatrixPosition(m.rest))), turn = [l, r].map(m => new THREE.Quaternion().setFromRotationMatrix(m.by));
    return new THREE.Matrix4().makeTranslation(at.clone().add(go[0].add(go[1]).multiplyScalar(.5))).multiply(new THREE.Matrix4().makeRotationFromQuaternion(turn[0].slerp(turn[1], .5))).multiply(new THREE.Matrix4().makeTranslation(at.negate()));
  };
  const plan = { move, mids: [], rigid: [], bones: [], skeletons: new Set() }, middle = new Map();
  for (const root of shown.roots) {
    const mine = restOf(root), now = new Map(), from = new Map(), drawn = meshes(root).some(o => o.visible);
    for (const { b, name, rest, local } of mine) {
      const up = now.get(b.parent), mid = pose?.on && /^GM_\w+?_C_(Thigh|Knee|Calf)/i.test(name) && halfway(name, rest), m = mid ? { by: mid } : move.get(name), w = m ? m.by.clone().multiply(rest) : up ? up.clone().multiply(local) : rest.clone();
      if (drawn && pose?.on) { // the same again for goOn(): which matrix moves it, and from where
        const q = mid ? middle.get(name) || middle.set(name, { by: mid.clone(), halfway: () => halfway(name, rest) }).get(name) : m; if (mid && !plan.mids.includes(q)) plan.mids.push(q);
        const l = q ? [q.by, rest] : up ? [from.get(b.parent)[0], from.get(b.parent)[1].clone().multiply(local)] : null; if (l) plan.bones.push([b.matrixWorld, ...l]); from.set(b, l || [STILL, rest]);
      }
      now.set(b, w); (up ? up.clone().invert().multiply(w) : w.clone().premultiply(b.parent.matrixWorld.clone().invert())).decompose(b.position, b.quaternion, b.scale);
    }
    // Pieces with no skeleton (strand hair, some accessories) ride on the nearest bone.
    for (const o of meshes(root)) if (!o.isSkinnedMesh && move.size) {
      const u = o.userData; if (!u.rest) { o.updateWorldMatrix(true, false); u.rest = o.matrixWorld.clone(); const c = box([o]).getCenter(V()), top = root.userData.hair || ['hat', 'eye', 'mask', 'ear', 'pierce'].includes(describe(drawOf(o)).slot); let best = 9;
        for (const [k, m] of move) { const d = c.distanceTo(V().setFromMatrixPosition(m.rest)); if (top ? BONES.head.test(k) : d < best) { best = d; u.rides = k; if (top) break; } } }
      const by = move.get(u.rides)?.by; if (by) { o.matrixAutoUpdate = false; o.matrix.copy(o.parent.matrixWorld.clone().invert().multiply(by).multiply(u.rest)); o.matrixWorldNeedsUpdate = true; if (drawn) plan.rigid.push([o, by, o.parent.matrixWorld.clone().invert()]); }
    }
    root.updateMatrixWorld(true); for (const { b } of mine) if (!b.parent?.isBone) THREE.Object3D.prototype.updateMatrixWorld.call(b, true);
    for (const o of meshes(root)) if (o.isSkinnedMesh) { oncePer(o.skeleton); o.skeleton.update(); if (o.visible) plan.skeletons.add(o.skeleton); o.boundingSphere = null; o.boundingBox = null; }
  }
  if (pose?.on && !shown.roots.some(r => r.userData.slow)) shown.live = plan; if (live) return; // (cloth stays laid as it was at the start: the sway is small)
  drape(pose);
  dirty = true;
}

// ---- skin layers (tattoos, makeup): drawn into a copy of the skin's own texture, so they bend with the body
const pictures = new Map();
const picture = id => { if (!pictures.has(id)) { const p = fileAt(disk.skins.get(id).worn).then(b => createImageBitmap(b)); p.catch(() => pictures.delete(id)); pictures.set(id, p); } return pictures.get(id); };
const skins = () => shown ? shown.roots.filter(r => !r.userData.hair).flatMap(meshes).filter(o => o.visible && describe(drawOf(o)).slot === 'body' && !/eye|teeth|lash/i.test(drawOf(o)) && !Array.isArray(o.material)) : [];
const plain = o => o.userData.plain ||= { map: o.material.map, color: o.material.color.clone() };
// The skin model a design is for. Its picture is already laid out like that skin (the export draws it as the game does).
const AREA = { head: /(^|_)head_(?!.*(eyes|teeth))/i, 'body upper': /(^|_)hand_/i, 'body lower': /(^|_)feet_/i };
// Hand tattoos are drawn for a third layout: `from` names the layout `map` has, and with `see` its empty parts stay clear.
// The skin picture `map` in the model's second layout, where the arms do not share their place. Edges are widened, so no seam shows.
async function relay(list, map, w, h, from = 'uv', see = false) {
  const flat = new THREE.NodeMaterial(); Object.assign(flat, { side: THREE.DoubleSide, depthTest: false, blending: THREE.NoBlending, transparent: see }); const at = attribute('uv1', 'vec2');
  flat.vertexNode = vec4(at.x.mul(2).sub(1), at.y.mul(-2).add(1), 0, 1); const dot = texture(map, attribute(from, 'vec2')); flat.fragmentNode = see ? vec4(dot.rgb.mul(dot.a), dot.a) : vec4(dot.rgb, 1);
  const sc = new THREE.Scene();
  for (const { geometry: g } of list) { const geo = new THREE.BufferGeometry(); geo.setIndex(g.index); for (const k of new Set([from, 'position', 'uv1'])) geo.setAttribute(k, g.attributes[k]); const m = new THREE.Mesh(geo, flat); m.frustumCulled = false; sc.add(m); }
  const cv = await developed(w, h, sc, cam, 0, false); flat.dispose(); if (see) return cv;
  const out = document.createElement('canvas'); out.width = w; out.height = h; const o = out.getContext('2d');
  for (const d of [12, 8, 5, 3, 2, 1]) for (const [x, y] of [[-d, 0], [d, 0], [0, -d], [0, d], [-d, -d], [d, d], [-d, d], [d, -d]]) o.drawImage(cv, x, y);
  o.drawImage(cv, 0, 0); return out;
}
// Body parts can share a skin picture but not its layout: each model gets its own copy.
const skinKey = o => drawOf(o) + '|' + (plain(o).map?.uuid || o.uuid);
let painting = 0;
// A file's own material colour scales its strand colours (dark hair is stored brighter to keep its shades), so tints multiply it.
// A makeup look can dye the brows it comes with. The strands carry the dark colour, so the tint is what lifts it to the dye.
const DARK_BROW = new THREE.Color(0x221815);
function browTint(layers) {
  const dye = layers.map(l => disk?.skins.get(l.id)?.shop?.c).find(c => typeof c === 'string'), to = dye && new THREE.Color(dye);
  for (const r of shown.roots) if (r.userData.style === 'brows') for (const o of meshes(r)) for (const m of [].concat(o.material)) { m.color.copy(m.userData.own ||= m.color.clone()); if (to) m.color.multiply(new THREE.Color(to.r / DARK_BROW.r, to.g / DARK_BROW.g, to.b / DARK_BROW.b)); }
}
// The short hair the game paints on the skin under a style's strands (scalp/<who>/<style>.png), in the colour of their roots.
const scalpOf = pack => { const f = pack?.style && disk && `scalp/${pack.dir}/${pack.name.replace(/^style_[a-z]+__/i, '')}.png`; return f && disk.scalps.has(f.toLowerCase()) ? f : null; };
// A barber's design has no picture of its own: it gets that of the cut it is made on, fainter, so shaved lines and patterns stay clear.
const rootsOf = pack => {
  const own = scalpOf(pack); if (own) return pack.style === 'brows' ? { scalp: own, o: .4 } : { scalp: own };
  const cut = pack?.style && disk?.cat?.grooms?.find(g => g.f && g.w === pack.who && pack.name.endsWith('__' + g.f)), f = cut?.d?.[0] && scalpOf({ ...pack, name: cut.d[0] }); return f ? { scalp: f, o: .5 } : null;
};
function rootColour(roots) {
  const sum = [0, 0, 0]; let n = 0;
  for (const r of roots) for (const o of meshes(r)) {
    const c = o.geometry.attributes.color, k = [].concat(o.material)[0].color; if (!c) continue;
    for (let i = 0, step = Math.max(1, Math.floor(c.count / 400)); i < c.count; i += step) { const d = c; sum[0] += k.r * (d ? c.getX(i) : 1); sum[1] += k.g * (d ? c.getY(i) : 1); sum[2] += k.b * (d ? c.getZ(i) : 1); n++; }
  }
  return n ? '#' + new THREE.Color(...sum.map(v => v / n)).getHexString() : '#1a120d';
}
async function shade(l) {
  const im = await createImageBitmap(await fileAt(l.scalp)), c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
  const g = c.getContext('2d'); g.drawImage(im, 0, 0); im.close(); g.globalCompositeOperation = 'source-in'; g.fillStyle = l.colour; g.fillRect(0, 0, c.width, c.height); return c;
}
function* skinning(layers) {
  if (!shown) return; browTint(layers); shown.layers = layers; const me = ++painting, all = skins(), lost = [], groups = new Map();
  const every = layers.flatMap(l => [l, ...(disk?.skins.get(l.id)?.shop?.m || []).map(f => ({ ...l, id: 'skin|disk/' + f, sub: 1 }))]);
  every.unshift(...(shown.scalps || []));
  for (const l of every) {
    const re = AREA[disk?.skins.get(l.id)?.area]; let aimAt = re && all.find(o => re.test(drawOf(o)));
    if (l.scalp) aimAt = all.filter(o => /(^|_)head_/i.test(drawOf(o))).sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count)[0];
    if (!aimAt) { if (!l.sub) lost.push(l.id); continue; }
    const k = skinKey(aimAt); groups.has(k) ? groups.get(k).push(l) : groups.set(k, [l]);
  }
  // The same drawings on the same skin: it wears them already.
  const now = JSON.stringify([...groups]), wears = shown.ink; if (wears?.now === now && all.every(o => { const m = o.material.map; return m === (wears.made.get(skinKey(o)) || plain(o).map); })) return wears.lost;
  const made = new Map(); let sure = true;
  for (const [key, ls] of groups) {
    const own = all.filter(o => skinKey(o) === key), k = plain(own[0]).map || own[0];
    const src = k.isTexture ? k.source.data : null, w = Math.max(2048, src?.width || 0), h = Math.round(w * (src ? src.height / src.width : 1));
    const side = own.every(o => o.geometry.attributes.uv1) && k.isTexture && ls.some(l => disk?.skins.get(l.id)?.uv) ? 1 : 0;
    let cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    let g = cv.getContext('2d'); if (src) g.drawImage(src, 0, 0, w, h); else { g.fillStyle = '#' + plain(k).color.getHexString(); g.fillRect(0, 0, w, h); }
    // What is drawn in the skin's own layout goes on first; the result is then laid out anew for the designs of the second one.
    const second = l => disk?.skins.get(l.id)?.uv || 0, third = own.every(o => o.geometry.attributes.uv2), order = side ? [...ls.filter(l => !second(l)), null, ...ls.filter(second)] : ls;
    for (const l of order) {
      if (!l) { const t = new THREE.CanvasTexture(cv); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = k.wrapS; t.wrapT = k.wrapT; cv = yield relay(own, t, w, h); t.dispose(); g = cv.getContext('2d'); continue; }
      const d = disk?.skins.get(l.id), im = yield (l.scalp ? shade(l) : picture(l.id)).catch(() => null); if (!im || second(l) && !side || second(l) === 2 && !third) { if (!im) sure = false; if (!l.sub) lost.push(l.id); continue; }
      if (second(l) === 2) {
        const a = document.createElement('canvas'); a.width = w; a.height = h; const [x0, y0, x1, y1] = d.on; a.getContext('2d').drawImage(im, x0 * w, y0 * h, (x1 - x0) * w, (y1 - y0) * h);
        const t = new THREE.CanvasTexture(a); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; const on = yield relay(own, t, w, h, 'uv2', true); t.dispose(); g.globalAlpha = l.o ?? 1; g.drawImage(on, 0, 0); g.globalAlpha = 1; continue;
      }
      g.save(); g.globalAlpha = l.o ?? 1;
      if (d) { const [x0, y0, x1, y1] = d.on; g.drawImage(im, x0 * w, y0 * h, (x1 - x0) * w, (y1 - y0) * h); }
      else g.drawImage(im, 0, 0, w, h);
      g.restore();
    }
    const t = new THREE.CanvasTexture(cv); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; if (k.isTexture) { t.wrapS = k.wrapS; t.wrapT = k.wrapT; t.channel = side || k.channel; } made.set(key, t);
  }
  if (me !== painting || !shown) { made.forEach(t => t.dispose()); return lost; }
  shown.made?.forEach(t => t.dispose()); shown.made = [...made.values()]; shown.ink = sure ? { now, made, lost } : null;
  for (const o of all) { const was = plain(o), t = made.get(skinKey(o)); o.material.map = t || was.map; o.material.color.copy(t && !was.map ? new THREE.Color(1, 1, 1) : was.color); o.material.needsUpdate = true; }
  dirty = true; return lost;
}
// Which part of the body each placed design lands on: the bones that move the skin under its place in the layout.
const LIMBS = [['UpperArm', 'upper arm'], ['Fore_?arm', 'forearm'], ['(Hand|Finger\\w*)', 'hand'], ['Thigh', 'thigh'], ['Calf', 'lower leg'], ['(Foot|Toe\\w*)', 'foot']].map(([b, t]) => [RegExp('^SKEL_([LR])_' + b + '$', 'i'), t]);
let spotted = null; // for each of the two bodies: they are cut up alike, but the same place can lie on another part
// Without spots.json it is worked out from the body on screen, and tattoos on the same part count as in one spot.
function spots(her) {
  if (!disk?.skins.size) return null; if (spotted?.disk !== disk) spotted = { disk }; if (spotted[her]) return spotted[her];
  if (disk.spots) {
    const { parts, of } = disk.spots, id = f => 'skin|disk/' + f, n = +(her === 'L'), at = new Map(Object.entries(of).map(([f, r]) => [id(f), parts[r[n]]])), nr = new Map(Object.keys(of).map((f, i) => [id(f), i])), all = Object.values(of);
    return spotted[her] = { at, same: (a, b) => { const [i, j] = [nr.get(a), nr.get(b)].sort((x, y) => x - y), x = all[i], y = all[j]; return !!x && !!y && (x[2].some(z => y[2].includes(z)) || y[3].includes(i)); } };
  }
  if (!shown?.lead || shown.who !== her) return null;
  const map = new Map(), lead = restOf(shown.lead), high = re => { const b = lead.find(x => re.test(x.name)); return b ? V().setFromMatrixPosition(b.rest).y : null; };
  const low = high(/^SKEL_Pelvis$/i), top = high(BONES.neck); if (low == null || top == null) return null;
  const all = skins(), todo = [...disk.skins.values()].filter(d => d.slot === 'tat');
  for (const [area, re] of Object.entries(AREA)) for (const side of [0, 1, 2]) {
    const mine = todo.filter(d => d.area === area && d.uv === side), o = mine.length && all.find(o => re.test(drawOf(o))), g = o && o.geometry, uv = g && g.attributes[['uv', 'uv1', 'uv2'][side]];
    if (!uv || !o.isSkinnedMesh) continue;
    const kind = o.skeleton.bones.map(b => { for (; b; b = b.parent) { const n = nameOf(b), l = LIMBS.map(([r, t]) => { const m = r.exec(n); return m && (m[1].toUpperCase() === 'L' ? 'Left ' : 'Right ') + t; }).find(Boolean); if (l) return l; if (BONES.head.test(n)) return 'head'; if (BONES.neck.test(n)) return 'Neck'; if (/^SKEL_(Spine|Pelvis|ROOT|[LR]_Clavicle)/i.test(n)) return 'trunk'; } return 'trunk'; });
    const { skinIndex: si, skinWeight: sw, normal: nn, position: ps } = g.attributes, ix = g.userData.faces || g.index?.array, tri = [], at = i => ix ? ix[i] : i; // all of the skin, also what clothes hide now
    const part = i => {
      let j = 0; for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, j)) j = k;
      const w = kind[si.getComponent(i, j)], front = nn.getZ(i) > 0, up = (ps.getY(i) - low) / (top - low);
      return w === 'head' ? nn.getZ(i) > .35 ? 'Face' : 'Side or back of head' : w !== 'trunk' ? w : area === 'body lower' || up < .02 ? 'Hips' : front ? up > .52 ? 'Chest' : 'Stomach' : up > .45 ? 'Upper back' : 'Lower back';
    };
    const [p, q, r] = [V(), V(), V()];
    for (let i = 0, n = ix ? ix.length : ps.count; i < n; i += 3) {
      const [a, b, c] = [at(i), at(i + 1), at(i + 2)], [ax, ay, bx, by, cx, cy] = [a, b, c].flatMap(v => [uv.getX(v), uv.getY(v)]);
      p.fromBufferAttribute(ps, a); q.fromBufferAttribute(ps, b).sub(p); r.fromBufferAttribute(ps, c).sub(p); // counted by its size on the body: the nails take much room in the layout
      tri.push([(ax + bx + cx) / 3, (ay + by + cy) / 3, q.cross(r).length(), part(a)]);
    }
    for (const d of mine) {
      const [x0, y0, x1, y1] = d.on, mx = (x0 + x1) / 2, my = (y0 + y1) / 2, votes = {}, share = {}; let near = 9, best = '', whole = 0;
      if (area === 'head' && (x1 - x0) * (y1 - y0) > .5) { map.set(d.id, 'Whole head'); continue; }
      for (const [x, y, size, p] of tri) {
        const dx = Math.abs(x - mx) / (x1 - x0 || 1) * 2, dy = Math.abs(y - my) / (y1 - y0 || 1) * 2, far = (x - mx) ** 2 + (y - my) ** 2;
        if (dx < 1 && dy < 1) { votes[p] = (votes[p] || 0) + size * (1.2 - Math.max(dx, dy)); const z = LIMBS.some(l => p.endsWith(l[1])) ? p : /ead|Face/.test(p) ? 'head' : p === 'Neck' ? p : 'trunk'; share[z] = (share[z] || 0) + size; whole += size; } if (far < near) { near = far; best = p; }
      }
      // Sleeves and the like cover the skin of several parts, none of which has most of it.
      if (area !== 'head' && whole && (x1 - x0) * (y1 - y0) > .06 && Math.max(...Object.values(share)) < whole * .7) { map.set(d.id, 'Several parts'); continue; }
      map.set(d.id, Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || best);
    }
  }
  return spotted[her] = { at: map, same: (a, b) => [a, b].every(x => x.includes('/tattoos/')) && !!map.get(a) && map.get(a) === map.get(b) };
}

// Show the body of one export and the chosen garments of any others.
let turn = 0;
function* dressing(who, bodyPack, pieceIds, pose, layers = []) {
  const me = ++turn, packs = new Map(), fit = fitOf(bodyPack, pieceIds), back = !aside && parked?.who === who && parked.fit === fit && parked;
  if (bodyPack) packs.set(bodyPack, new Set());
  for (const id of pieceIds) { const at = id.lastIndexOf('|'), k = id.slice(0, at); if (!packs.has(k)) packs.set(k, new Set()); packs.get(k).add(id.slice(at + 1)); }
  const moved = disk?.moves?.[who]?.get(), loaded = yield Promise.all([...packs.keys()].map(id => open(id).then(r => [id, r]))); yield moved;
  if (me !== turn) return;
  if (disk) lookFor(disk).then(l => { look = l; for (const o of (loaded.find(([id]) => id === bodyPack)?.[1] || []).flatMap(meshes)) { const m = skinMaps(o); if (m) for (const s of [m.spec, m.spec2]) mapAt(f => fileAt(f), s.png).catch(() => {}); } }); // (decoded while the clothes are fitted)
  yield recut(loaded.flatMap(([id, r]) => id === bodyPack || r[0].userData.style ? [] : r.flatMap(meshes).filter(o => packs.get(id).has(drawOf(o)))));
  // (Cloth with holes can only be fitted by its picture; all else is fitted while the pictures come in.)
  yield inFull(loaded.flatMap(([, r]) => r).filter(r => meshes(r).some(o => [].concat(o.material).some(m => m.alphaTest > 0 && !m.transparent))));
  if (me !== turn) return;
  if (!aside && shown && shown.who !== who) park(packs); else for (const id of [...live.keys()]) if (!packs.has(id)) drop(id);
  const styles = new Set(loaded.map(([, r]) => r[0].userData.style).filter(Boolean));
  const seen = [], roots = loaded.flatMap(([, r]) => r);
  applyPose(null);
  roots.forEach(r => { scene.add(r); r.updateMatrixWorld(true); });
  for (const [id, own] of loaded) if (id === bodyPack || own[0].userData.style) if (!own.rooted) { const l = [...new Set([...own, ...(loaded.find(([k]) => k === bodyPack)?.[1] || [])])].filter(r => !r.userData.hair || own.includes(r)); withFace(l); rootHair(l); hang(l); own.rooted = 1; }
  for (const [id, roots] of loaded) {
    live.get(id).shown = roots;
    for (const r of roots) {
      for (const o of meshes(r)) {
        if (r.userData.hair && o.isMesh && ![].concat(o.material)[0].map) o.geometry.userData.strand = 1;
        const d = drawOf(o), body = !r.userData.whole && (r.userData.hair || describe(d).slot === 'body');
        if (body && !o.userData.own && !Array.isArray(o.material)) { o.material = o.material.clone(); o.userData.own = 1; }
        o.visible = r.userData.style || r.userData.whole ? true : body ? id === bodyPack : packs.get(id).has(d); if (o.userData.none) o.visible = false;
        // A picked hairstyle takes the place of the hair the body came with.
        if (r.userData.hair && !r.userData.style) { const t = (d || o.name || o.parent?.name || '').toLowerCase().split('_'), w = t[Math.max(0, t.findIndex(isFit) - 1)]; if ([...styles].some(s => FACE[s] ? FACE[s].test(w) : w.startsWith(s))) o.visible = false; } o.frustumCulled = false;
        // Skin sits a hair behind cloth, so it doesn't flicker through tight garments.
        if (body && !r.userData.hair) for (const m of [].concat(o.material)) { m.polygonOffset = true; m.polygonOffsetFactor = 2; m.polygonOffsetUnits = 8; }
        if (o.visible) seen.push(o);
      }
    }
  }
  // None of the game's own outfits has a headscarf under a hat: the scarf comes off.
  if (seen.some(HOLDS)) for (let i = seen.length; i--;) if (/(^|_)(bandana(headband|pirate)|hairaccsband)_/i.test(drawOf(seen[i]))) { seen[i].visible = false; seen.splice(i, 1); }
  if (back) drapes = back.drapes; else { arch(seen); tuck(seen); capHair(seen); }
  if (!aside) half = me; shown = { made: shown?.made, ink: shown?.ink, who, fit, roots, lead: (loaded.find(([id]) => id === bodyPack) || loaded[0])?.[1][0] }; // (the inked skin is worn until applySkin has the new one: let go sooner, it would be loaded again and stay)
  applyPose(null);
  if (seen.length && framed !== who + bodyPack) { framed = who + bodyPack; glide = null; if (veil?.view && veil.who === who) toView(veil.view); else orbit.target.copy(aim(cam, box(seen))); orbit.update(); home = viewOf(); }
  shown.scalps = loaded.flatMap(([id, r]) => { const f = rootsOf(disk?.packs.get(id)); return f ? [{ ...f, colour: rootColour(r), sub: 1, id }] : []; });
  // The hair, beard and brows a person comes with have their painted roots too.
  const base = disk?.packs.get(bodyPack), own = new Map(); for (const r of base ? roots : []) if (r.userData.hair && !r.userData.style) for (const o of meshes(r)) if (o.visible) { const d = strandOf(o), f = [d, d.replace(/^player_story\d+_\d+_/i, '')].map(n => `scalp/${base.dir}/${n}.png`).find(n => disk.scalps.has(n.toLowerCase())); if (f) (own.get(f) || own.set(f, []).get(f)).push(o); }
  for (const [f, l] of own) shown.scalps.push({ scalp: f, colour: rootColour(l), o: /brows/i.test(f) ? .4 : undefined, sub: 1, id: f });
  yield inFull(roots); if (me !== turn) return; yield dress(shown.roots); if (me !== turn) return; loosen(); applyPose(pose); bobs.clear(); settle();
  const lost = yield* skinning(layers);
  dirty = true; return lost;
}
// `half`: someone is on their way in, not yet to be drawn. `busy`: how much is being loaded or fitted.
let half = 0, busy = 0; const during = async p => { busy++; try { return await p; } finally { if (!--busy) half = 0; dirty = true; noteSeen(); } };
const applySkin = layers => during(run(skinning(layers))), show = (...a) => during(run(dressing(...a)).then(async r => { if (half) await built().catch(() => {}); return r; })).then(r => { setTimeout(again, 60); return r; });
// The drawing programs of what has just been put on, made side by side while the page stays free (the first drawing would wait for each in turn).
async function built() { if (!one) return; const was = gl.getRenderTarget(); gl.setRenderTarget(one); let p; try { p = gl.compileAsync(scene, cam); } finally { gl.setRenderTarget(was); } await Promise.race([p, new Promise(r => setTimeout(r, 6000))]); }

// ---- the album: a small picture of each outfit seen lately, put up at once when it is asked for again, until the real one is ready.
// `sign` (from the page) names all that the picture shows; a picture is only ever put up for the very same name.
let sign = () => '', veil = null, home = null, calling = 0, noting = 0, signed = ''; const ALBUM = 30;
const viewOf = () => ({ p: cam.position.toArray(), q: orbit.target.toArray(), near: cam.near, far: cam.far }), toView = v => { cam.position.fromArray(v.p); orbit.target.fromArray(v.q); cam.near = v.near; cam.far = v.far; cam.lookAt(orbit.target); cam.updateProjectionMatrix(); };
const fullSign = () => { const s = sign(), h = canvas?.parentNode; return s && h ? [1, h.clientWidth, h.clientHeight, s].join('|') : ''; }, album = () => tx('readonly', s => s.get('seen'), 'thumbs').then(r => r?.list || [], () => []);
function unveil() { const v = veil; veil = null; if (!v) return; const gone = () => { v.el.remove(); URL.revokeObjectURL(v.el.src); }; if (v.live && v.el.animate && !matchMedia('(prefers-reduced-motion:reduce)').matches) v.el.animate({ opacity: [1, 0] }, 160).finished.then(gone, gone); else gone(); }
async function recall(who, name) {
  if (name) sign = name; const id = fullSign(), me = ++calling; if (id === signed && (veil || shown?.who === who)) return; signed = id; unveil(); if (!id) return;
  const at = shown && home && cam.position.distanceTo(V(...home.p)) < .002 && !glide; if (shown?.who === who && !at) return; // (someone turned or zoomed: the picture would jump)
  const e = (await album()).find(e => e.id === id), r = e && await tx('readonly', s => s.get('seen|' + e.n), 'thumbs').catch(() => null); if (!r || me !== calling) return;
  const el = new Image(); el.src = URL.createObjectURL(r.blob); el.alt = ''; el.draggable = false; Object.assign(el.style, { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' });
  try { await el.decode(); } catch { return; } if (me !== calling || !busy && shown?.who === who) return URL.revokeObjectURL(el.src);
  unveil(); veil = { el, who, view: r.view, id }; canvas.after(el); performance.mark('kept-picture');
}
// Once all is still for a moment, takes the picture for next time, seen from where one starts.
function noteSeen() {
  clearTimeout(noting); noting = setTimeout(async () => {
    const id = fullSign(); if (!id || busy || half || pair || !shown?.pose || !home || document.hidden || !awake) return; const list = await album(), had = list.find(e => e.id === id); if (had && had.fit === shown.fit) return; if (busy || half || pair || id !== fullSign()) return;
    const w = canvas.width, h = canvas.height, now = viewOf(), was = glide, c = new OffscreenCanvas(w, h); if (!w || !h) return;
    if (eyes) lidsTo(0); toView(home); cam.updateMatrixWorld(); still = 0; some(12, 12); c.getContext('2d').drawImage(canvas, 0, 0);
    toView(now); glide = was; cam.updateMatrixWorld(); still = 0; some(STEPS[level][0], STEPS[level][0]); dirty = true;
    const blob = await c.convertToBlob({ type: 'image/webp', quality: .93 }), n = Date.now(), all = (await album()).filter(e => e.id !== id); all.unshift({ id, n, fit: shown?.fit }); const old = all.splice(ALBUM);
    tx('readwrite', s => { for (const e of [...old, ...(had ? [had] : [])]) s.delete('seen|' + e.n); s.put({ id: 'seen|' + n, blob, view: home }); return s.put({ id: 'seen', list: all }); }, 'thumbs').catch(() => {});
  }, 1500);
}

// ---- two side by side: a second person in the same scene, with a state of their own. What belongs to one person (everything `swap` names) is traded for
// the other's while something is done for them, never across a wait: work that waits goes on in steps, each with the right person's state.
// Both are worked out on the same spot, as if alone; only as a picture is drawn are they moved apart, across the view. So each turns where they stand.
let pair = null, aside = false, solo = false, foot = new THREE.Vector3(), wide = .4;
const swap = p => { [shown, p.shown] = [p.shown, shown]; [live, p.live] = [p.live, live]; [turn, p.turn] = [p.turn, turn]; [painting, p.painting] = [p.painting, painting]; [framed, p.framed] = [p.framed, framed]; [tail, p.tail] = [p.tail, tail]; [clock, p.clock] = [p.clock, clock];
  [eyes, p.eyes] = [p.eyes, eyes]; [nextBlink, p.nextBlink] = [p.nextBlink, nextBlink]; [drapes, p.drapes] = [p.drapes, drapes]; [foot, p.foot] = [p.foot, foot]; [wide, p.wide] = [p.wide, wide]; [sway.lag.value, p.lag] = [p.lag, sway.lag.value];
  [flow.lag.value, p.flow.lag] = [p.flow.lag, flow.lag.value]; [flow.gain.value, p.flow.gain] = [p.flow.gain, flow.gain.value]; [bobs, p.bobs] = [p.bobs, bobs]; [stale, p.stale] = [p.stale, stale]; [astir, p.astir] = [p.astir, astir]; [task, p.task] = [p.task, task]; };
const as = (p, f) => { const t = sway.time.value; swap(p); aside = true; try { return f(); } finally { swap(p); aside = false; sway.time.value = t; } };
const other = f => pair?.shown?.pose ? as(pair, f) : undefined;
async function run(steps, p) {
  for (let v, bad; ;) { const go = () => bad ? steps.throw(bad.e) : steps.next(v), s = p ? as(p, go) : go(); if (s.done) return s.value; bad = null; try { v = await s.value; } catch (e) { bad = { e }; } }
}
const paired = () => !!pair?.in && !solo, sides = () => [pair.wide + .03, wide + .03]; // how far left the first stands of the middle of the view, and how far right the second
const reach = () => { let r = 0; for (const x of shown.lead ? restOf(shown.lead) : []) if (/^SKEL_/i.test(x.name)) { const e = x.b.matrixWorld.elements; r = Math.max(r, Math.hypot(e[12] - foot.x, e[14] - foot.z)); } return Math.min(.95, r + .04); };
const across = () => { const d = cam.position.clone().sub(orbit.target), l = Math.hypot(d.x, d.z) || 1; return new THREE.Vector3(d.z / l, 0, -d.x / l); };
const both = b => paired() && pair.shown.pose ? b.union(as(pair, () => box(shown.roots.flatMap(meshes).filter(o => o.visible))).translate(ground.position.clone().sub(pair.foot))) : b;
function place() {
  if (!pair?.shown) return; const on = paired() && !indoors; for (const r of pair.shown.roots) r.visible = on && !!pair.shown.pose; if (!on || !shown) return;
  const [a, b] = sides(), way = across(), d = cam.position.clone().sub(orbit.target), eye = Math.atan2(d.x, d.z), floor = ground.position;
  // Each is also turned a little, by as much as the eye sees them from the side, so that both show the same view of themselves.
  const move = (p, x, from) => { // (shadows are drawn in the midst of a picture, with the places it has: nobody is moved twice)
    const at = i => p.all[0].matrixWorld.elements[i]; p.all ||= p.roots.flatMap(meshes); if (p.moved?.every((v, i) => v === at(12 + i))) return;
    const to = way.clone().multiplyScalar(x).add(floor), m = new THREE.Matrix4().makeRotationY(Math.atan2(cam.position.x - to.x, cam.position.z - to.z) - eye).setPosition(to).multiply(new THREE.Matrix4().makeTranslation(from.clone().negate()));
    for (const o of p.all) o.matrixWorld.premultiply(m); p.moved = [at(12), at(13), at(14)];
  };
  if (!pair.shown.all) (pair.shown.all = pair.shown.roots.flatMap(meshes)).forEach(o => Object.assign(o.userData, { lag: pair.lag, flow: pair.flow }));
  move(shown, -a, floor); move(pair.shown, b, pair.foot);
}
const carry = d => { cam.position.add(d); orbit.target.add(d); }, widen = on => { Object.assign(sky.shadow.camera, on ? { left: -2, bottom: -2, right: 2, top: 2 } : { left: -1.35, bottom: -1.35, right: 1.35, top: 1.35 }).updateProjectionMatrix(); dirty = true; };
function steady() { // before each picture: coming in, and keeping whoever is looked at up close in view while they turn
  const p = pair; if (!p?.shown?.pose || !shown) return;
  const [a, b] = sides(), moved = p.a !== a || p.b !== b, to = glide?.to || orbit.target, far = (glide?.end || cam.position).distanceTo(to);
  if (!p.in) { p.home = { p: (glide?.end || cam.position).clone(), q: (glide?.to || orbit.target).clone(), near: cam.near, framed }; p.in = true; p.at = framed; carry(across().multiplyScalar(-a)); widen(true); focus(''); }
  else if (p.at !== framed || moved && Math.abs(far - p.full) < .01 && Math.hypot(to.x - ground.position.x, to.z - ground.position.z) < .01) { p.at = framed; focus(''); } // (not when someone has moved in closer)
  [p.a, p.b] = [a, b]; const now = across(); if (p.way && !glide) { const k = THREE.MathUtils.clamp(orbit.target.clone().sub(ground.position).dot(p.way), -a, b), d = now.clone().sub(p.way).multiplyScalar(k); if (d.lengthSq() > 1e-12) { carry(d); cam.updateMatrixWorld(); } } p.way = now;
}
// Puts someone beside the one on show (as show() does), or with nobody named sends them away and goes back to the view from before.
async function beside(who, bodyPack, pieceIds, pose, layers = []) {
  if (!who) return void leave();
  const p = pair ||= { shown: null, live: new Map(), turn: 0, painting: 0, framed: '', tail: null, clock: 0, eyes: 0, nextBlink: 3, drapes: null, foot: new THREE.Vector3(), wide: .4, lag: new THREE.Vector3(), flow: { lag: new THREE.Vector3(), gain: 0 }, bobs: new Map(), stale: 0, astir: false, task: null }, key = [who, bodyPack, ...pieceIds].join(), stance = JSON.stringify(pose), ink = JSON.stringify(layers);
  if (p.key === key && !p.done && p.stance === stance && p.ink === ink) return p.job; // on its way
  if (p.key === key && p.done) { if (p.stance !== stance) { p.stance = stance; as(p, () => { applyPose(pose); settle(); }); } if (p.ink === ink) return; p.ink = ink; return run(skinning(layers), p); }
  p.key = key; p.done = false; p.stance = stance; p.ink = ink; p.framed = who + bodyPack; // (the view stays as it is)
  const job = p.job = run(dressing(who, bodyPack, pieceIds, pose, layers), p); job.then(() => { if (p.job === job) p.done = true; }, () => { if (p.job === job) p.key = ''; }); return job;
}
function leave() {
  const p = pair; if (!p) return; if (p.in && shown) { orbit.enableDamping = false; orbit.update(); orbit.enableDamping = true; // (what is left of a drag's swing would move the view from before)
    const h = p.home, turned = across(); carry(turned.clone().multiplyScalar(sides()[0])); glide = null;
    if (h.framed === framed) { const d = h.p.clone().sub(h.q), l = Math.hypot(d.x, d.z) || 1; glide = { t: performance.now(), p: cam.position.clone(), q: orbit.target.clone(), end: h.p, to: h.q, ms: turned.x * d.z / l - turned.z * d.x / l < .7 || matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 450 }; cam.near = h.near; cam.updateProjectionMatrix(); } }
  as(p, () => { turn++; painting++; shown?.made?.forEach(t => t.dispose()); shown = null; for (const id of [...live.keys()]) drop(id); });
  pair = null; widen(false); if (shown && p.in && p.home.framed !== framed) focus('');
}
const packs = async () => disk ? [...disk.packs.values(), ...disk.skins.values()] : [];
// By keyboard: round the person, up or down, and nearer or further.
function turn_(round, up, k) {
  if (!shown) return; glide = null; strayed = true; const d = new THREE.Spherical().setFromVector3(cam.position.clone().sub(orbit.target)); d.theta += round; d.phi = THREE.MathUtils.clamp(d.phi + up, .05, Math.PI - .05); d.radius = THREE.MathUtils.clamp(d.radius * k, .25, 9);
  cam.position.setFromSpherical(d).add(orbit.target); orbit.update(); dirty = true;
}
window.GameView = { seeInk, turn: turn_, recall, prepare, warm, beside, readyPic, badPic, picFrom, setAlive, setHair, moves: who => Object.keys(disk?.moves?.[who]?.clips || {}), catalog: () => disk?.cat || null, spots, openClothes, thumbOf, applySkin, setLight: l => { setLight(l); noteSeen(); }, setBackdrop: b => { setBackdrop(b); noteSeen(); }, focus: lookAt, reframe, photo, keepPicture, ownPicture, applyPose: p => { applyPose(p); settle(); noteSeen(); }, spin: on => { orbit.autoRotate = on; orbit.autoRotateSpeed = 3; dirty = true; }, init, show, packs, describe, look: side => { if (strayed && shown) { reframe(); glide.ms = 0; slide(); } const d = cam.position.distanceTo(orbit.target); cam.position.set(orbit.target.x, orbit.target.y, orbit.target.z + (side === 'back' ? -d : d)); orbit.update(); dirty = true; } };
