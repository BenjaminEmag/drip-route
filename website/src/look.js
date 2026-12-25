// How skin, eyes, hair and the final picture are shaded: the game's own rules as written down by the open-source SixNG viewer
// (GPL-3.0), in three's node language, which runs on WebGPU and falls back to WebGL 2 by itself.
// The game's tables and skin maps are read from the export folder (look/), never shipped with the site.
import * as THREE from 'three/webgpu';
import * as T from 'three/tsl';
const { Fn, float, vec2, vec3, vec4, uniform, attribute, varying, texture, texture3D, uv, mix, max, min, dot, cross, normalize, length, exp, log, sqrt, pow, abs, clamp, fract, floor, select, smoothstep, step } = T;
const sat = x => clamp(x, 0, 1);

// ---- tone: the game's film curve (ACES 1.3 with its gamut squeeze)
const squeeze = (d, lim, thr) => { const p = 1.2, s = (lim - thr) / Math.pow(Math.max(Math.pow((1 - thr) / (lim - thr), -p) - 1, 1e-4), 1 / p), n = max(d.sub(thr).div(s), 0); return select(d.lessThanEqual(thr), d, n.mul(s).div(pow(pow(n, p).add(1), 1 / p)).add(thr)); };
export const film = Fn(([colour, exposure]) => {
  const c = max(colour.mul(exposure), 0).toVar();
  const a = vec3(dot(c, vec3(.59719, .35458, .04823)), dot(c, vec3(.076, .90834, .01566)), dot(c, vec3(.0284, .13383, .83777))).toVar();
  const top = max(a.x, max(a.y, a.z)).toVar(), d = vec3(top).sub(a).div(max(top, 1e-5));
  const v = vec3(top).sub(vec3(squeeze(d.x, 1.147, .815), squeeze(d.y, 1.264, .803), squeeze(d.z, 1.312, .88)).mul(top)).mul(1.65).toVar();
  const o = v.mul(v.add(.0245786)).sub(.000090537).div(v.mul(v.mul(.983729).add(.432951)).add(.238081)).toVar();
  return sat(vec3(dot(o, vec3(1.60475, -.53108, -.07367)), dot(o, vec3(-.10208, 1.10813, -.00605)), dot(o, vec3(-.00327, -.07276, 1.07602))));
}, { colour: 'vec3', exposure: 'float', return: 'vec3' });

// Which of the blended still frames is being drawn; `settled` is 0 while things move.
export const frameNo = uniform(0), settled = uniform(0);

// ---- skin
class SkinLight extends THREE.PhysicalLightingModel {
  constructor(thin) { super(); this.thin = thin; }
  direct(input, builder) {
    super.direct(input, builder); const { lightDirection: l, lightColor, reflectedLight: r } = input, d = dot(T.normalView, l), kd = T.diffuseColor.rgb;
    // Light travels a little under the surface, red furthest, so the edge of a shadow is soft and warm.
    const w = vec3(.22, .07, .035), soft = pow(sat(d.add(w).div(w.add(1))), w.mul(1.6).add(1));
    r.directDiffuse.addAssign(max(soft.sub(max(d, 0)), 0).mul(lightColor).mul(kd).mul(1 / Math.PI));
    // Thin places (ears) let light through: the game's term, with its skin profile.
    if (this.thin) {
      const s = pow(this.thin.oneMinus(), 1.3).mul(39.5).add(.5), e = exp(s.mul(-.480898).div(vec3(1.5, 1.5 * .0167474, 1.5 * .002599)));
      const t = e.mul(e).mul(e).add(e.mul(3)).mul(.25), way = pow(dot(l, T.positionViewDirection).add(1.25), 1.5);
      r.directDiffuse.addAssign(kd.mul(lightColor).mul(t).mul(float(.75).div(way).add(2)).mul(.17182).mul(step(.004, this.thin)));
    }
  }
}
// One of 16 pore patterns, by the region the skin map names.
const cellOf = (map, region, p, lod) => { const h = pow(2, T.ceil(lod)).mul(.5 / 256), q = vec2(region.mod(4), floor(region.div(4))).add(clamp(fract(p), h, h.oneMinus())).mul(.25); return texture(map, q).level(lod); };
// The renderer shares one program between look-alike materials and would keep the first one's pictures: name them, so each part gets its own.
const own = (m, ...names) => '|' + names.map(n => m[n]?.isTexture ? m[n].id : m[n] ?? '').join(',');
export class Skin extends THREE.MeshStandardNodeMaterial {
  static get type() { return 'SkinMaterial'; }
  constructor() { super(); this.specMap = null; this.maskMap = null; this.poreMap = null; this.toneMap = null; this.pores = 0; this.gloss = 1; }
  customProgramCacheKey() { return super.customProgramCacheKey() + own(this, 'specMap', 'maskMap', 'poreMap', 'toneMap', 'normalMap', 'pores', 'gloss'); }
  setup(builder) {
    const at = uv(0);
    if (this.specMap) this.roughnessNode = max(texture(this.specMap, at).g, .05);
    if (this.maskMap && this.poreMap && this.pores) {
      const p = at.mul(24), grain = max(length(T.dFdx(p)), length(T.dFdy(p))), lod = clamp(T.log2(max(grain.mul(256), 1e-6)), 0, 8).toVar(), m = texture(this.maskMap, at), region = min(floor(m.g.mul(255).add(.5).div(16)), 15).toVar();
      const power = m.r.mul(this.pores).toVar(), n = this.normalMap ? texture(this.normalMap, at).xy.mul(2).sub(1).mul(T.materialReference('normalScale', 'vec2')) : vec2(0);
      const xy = n.add(cellOf(this.poreMap, region, p, lod).xy.mul(2).sub(1).mul(power)).toVar(), z = sqrt(max(dot(xy, xy).oneMinus(), 0));
      this.normalNode = normalize(T.TBNViewMatrix.mul(vec3(xy, z)));
      this.colorNode = T.materialColor.rgb.mul(sat(cellOf(this.toneMap, region, p, lod).x.mul(2).sub(1).mul(power).add(1)));
    }
    super.setup(builder);
  }
  setupSpecular() {
    const c = T.diffuseColor.rgb, seen = sat(max(c.r, max(c.g, c.b)).sub(.0015176).div(.0069954 - .0015176)), f = vec3(float(.04 * this.gloss).mul(seen));
    T.specularColor.assign(f); T.specularColorBlended.assign(f); T.specularF90.assign(1);
  }
  setupLightingModel() { return new SkinLight(this.specMap ? texture(this.specMap, uv(0)).r : null); }
}

// ---- eyes: the iris sits behind a clear dome that bends the view of it
export class Eye extends THREE.MeshStandardNodeMaterial {
  static get type() { return 'EyeMaterial'; }
  customProgramCacheKey() { return super.customProgramCacheKey() + own(this, 'map'); }
  setup(builder) {
    if (this.map) {
      const at = uv(0), dome = texture(this.map, at).toVar(), v = T.positionViewDirection, B = T.TBNViewMatrix, n = max(dot(v, B[2]), .05), eta = .7518797;
      const s2 = n.mul(n).oneMinus().max(0).mul(eta * eta), bend = vec2(dot(v, B[0]), dot(v, B[1])).mul(-eta).div(sqrt(max(s2.oneMinus(), .05)));
      // The lids and lashes shade the eye, most in its corners. The game works that out per picture; here it goes by the distance from the pupil.
      const shade = T.smoothstep(.1, .34, length(at.sub(.5))).mul(-.55).add(.78);
      const high = sat(dome.a.sub(.05).mul(1.05263)), inner = texture(this.map, at.add(bend.mul(high.mul(.045))));
      this.colorNode = vec4(mix(dome.rgb, inner.rgb, sat(dome.a.mul(2)).mul(step(.05, dome.a))).mul(T.materialReference('color', 'color')).mul(shade), 1);
    }
    super.setup(builder);
  }
  setupSpecular() { T.specularColor.assign(vec3(.02504)); T.specularColorBlended.assign(vec3(.02504)); T.specularF90.assign(1); }
}

// ---- hair: the game's light sum over its four tables
export const tables = { m: null, n: null, a: null, p: null };
export const strand = { gloss: uniform(.72), fill: uniform(.25), shine: uniform(.22), sky: uniform(.4) }; const GLOSS = strand.gloss, FILL = strand.fill, PROFILE = .6067; // the game's per-style values are not known: chosen by its official pictures
// Hanging hair: how far it trails behind the head (world, metres, for a lock of 25 cm), and the wind on it.
export const sway = { lag: uniform(new THREE.Vector3()), wind: uniform(new THREE.Vector3()), time: uniform(0) }; const lag = uniform(new THREE.Vector3()).onObjectUpdate(({ object }) => object.userData.lag || sway.lag.value); // (of two side by side the second has their own)
// What else hangs loose. `loose` says how far a spot may go at the most, in metres. Jewelry goes as one with its mesh (`o.userData.go`, below zero the
// second way: the other ear). All clothes read one flow through space, so what is worn over each other moves as one.
export const flow = { lag: uniform(new THREE.Vector3()), gain: uniform(0) }; const flowLag = uniform(new THREE.Vector3()).onObjectUpdate(({ object }) => object.userData.flow?.lag || flow.lag.value), flowGain = uniform(0).onObjectUpdate(({ object }) => object.userData.flow?.gain ?? flow.gain.value); // (the second of two has their own)
const loose = attribute('loose', 'float'), nudge = v => T.positionLocal.add(T.modelWorldMatrixInverse.mul(vec4(v, 0)).xyz);
const goes = k => uniform(new THREE.Vector3()).onObjectUpdate(({ object }, self) => { const v = object.userData.go?.[k]; v ? self.value.copy(v) : self.value.set(0, 0, 0); });
export const jewelNode = nudge(select(loose.lessThan(0), goes(1), goes(0)).mul(abs(loose)));
const blown = () => {
  const t = sway.time, at = dot(T.modelWorldMatrix.mul(vec4(T.positionLocal, 1)).xyz, vec3(5, 4, 6)), wind = sway.wind.mul(14), blow = t.mul(1.35).add(at).sin().mul(.45).add(t.mul(3.1).add(at.mul(2.3)).sin().mul(.2)).add(.6);
  const go = flowLag.add(wind.mul(blow)).add(vec3(wind.z.negate(), 0, wind.x).mul(t.mul(2.2).add(at.mul(1.7)).sin().mul(.35))); return go.div(max(length(go), 1)).mul(flowGain);
};
export const clothNode = nudge(blown().mul(loose));
class HairLight extends THREE.LightingModel {
  constructor(m) { super(); this.m = m; }
  start(builder) {
    const v = T.positionViewDirection, t = this.t = normalize(this.m.along).toVar(), side = normalize(cross(t, v)).toVar();
    // Where across the round strand this spot lies: from the ribbon, or at random over the still frames, as the game does.
    const u = mix(this.m.across, T.interleavedGradientNoise(floor(T.screenCoordinate.xy).add(frameNo.mul(5.58824))).mul(2).sub(1), settled).toVar();
    this.n = normalize(side.mul(u).add(cross(side, t).mul(sqrt(max(u.mul(u).oneMinus(), 0))))).toVar();
    this.root = normalize(this.m.root).toVar(); this.v = v; this.so = clamp(dot(v, t), -1, 1).toVar(); this.c = normalize(cross(this.n, t)).toVar();
    super.start(builder);
  }
  direct({ lightDirection: l, lightColor, reflectedLight }) {
    const { t, n, c, v, so, root } = this, col = T.diffuseColor.rgb, si = clamp(dot(l, t), -1, 1).toVar(), ln = dot(l, n), lc = dot(l, c), vn = dot(v, n), vc = dot(v, c);
    const phi = clamp(ln.mul(vn).add(lc.mul(vc)).div(sqrt(max(vn.mul(vn).add(vc.mul(vc)).mul(ln.mul(ln).add(lc.mul(lc))), 1e-6))), -1, 1).toVar(), ci = sqrt(sat(si.mul(si).oneMinus())).toVar();
    const w = sat(dot(root, l)).mul(sat(phi.add(1))).mul(FILL.oneMinus()).add(FILL).mul(FILL.mul(-.5).add(1.5)).toVar();
    if (!tables.m) { // no tables in this folder: two plain bands of shine
      const h = normalize(l.add(v)), band = (k, e) => { const d = dot(normalize(t.add(n.mul(k))), h); return pow(max(d.mul(d).oneMinus(), 0), e); };
      reflectedLight.directDiffuse.addAssign(sqrt(col).mul(ci).mul(w).mul(lightColor).mul(.08)); reflectedLight.directSpecular.addAssign(w.mul(ci).mul(lightColor).mul(vec3(.035).mul(band(-.1, 45)).add(col.mul(.5).add(.006).mul(band(.16, 11))))); return;
    }
    const h = clamp(vc.div(sqrt(max(so.mul(so).oneMinus(), 1e-6))), -1, 1), M = z => texture3D(tables.m, vec3(si.mul(.5).add(.5), so.mul(.5).add(.5), z)).level(0), N = y => texture3D(tables.n, vec3(sat(pow(abs(so), 3)), y, h.mul(.5).add(.5))).level(0), P = x => texture3D(tables.p, vec3(x, PROFILE, GLOSS.oneMinus())).level(0).r;
    const a = texture(tables.a, vec2(sat(so.mul(so)), .5)).level(0).toVar(), f = a.r, L = log(max(col, 1e-7)), t0 = exp(L.mul(L).mul(a.a).mul(-.0478501)).toVar();
    const tt = t0.mul(f.oneMinus().mul(f.oneMinus())).toVar(), trt = t0.mul(f).mul(tt).toVar(), res = t0.mul(f).mul(trt).div(max(t0.mul(f).oneMinus(), 1e-4)).toVar();
    const z0 = GLOSS.oneMinus(), m0 = M(z0).toVar(), mb = M(z0.mul(.25).add(.375)).toVar(), mc = M(z0.mul(.5).add(.25)).toVar(), tp = phi.mul(.5).add(.5), n1 = N(tp.mul(.484127).add(.515873)).toVar(), n2 = N(tp.mul(.484127)).toVar(), k = 1 / (2 * Math.PI);
    const nr = mix(n1.r, ci.div(Math.PI), .333).toVar(), nt = mix(n1.b, ci, .25).toVar(), nr2 = mix(n2.r, nr, .333), ng2 = mix(n2.g, n1.g, .333), nb2 = mix(n2.b, nt, .25), q = tt.mul(PROFILE).toVar();
    const s0 = tt.mul(ng2.mul(m0.g)).add(trt.mul(nb2.mul(m0.b))).add(res.mul(m0.a.mul(k)));
    const sc = vec3(f.mul(nr).mul(mc.r)).add(tt.mul(n1.g.mul(mc.g))).add(trt.mul(nt.mul(mc.b))).add(res.mul(mc.a.mul(k)));
    const sb = q.mul(q).mul(ci.mul(k)).add(vec3(f.mul(mb.r)).add(tt.mul(mb.g)).add(trt.mul(mb.b)).add(res.mul(mb.a)).mul(k));
    const inside = vec3(P(col.r), P(col.g), P(col.b)).mul(s0.add(q.mul(sc)).add(q.mul(q).mul(sb)));
    reflectedLight.directDiffuse.addAssign(max(inside.mul(w), 0).mul(lightColor)); reflectedLight.directSpecular.addAssign(max(f.mul(m0.r).mul(nr2).mul(w), 0).mul(lightColor).mul(strand.shine));
  }
  indirect({ context }) {
    const { irradiance, radiance, ambientOcclusion, reflectedLight } = context, open = Math.sqrt(.6), co = sqrt(max(this.so.mul(this.so).oneMinus(), 0));
    const f = tables.a ? texture(tables.a, vec2(sat(this.so.mul(this.so)), .5)).level(0).r : float(.05);
    const share = exp(f.oneMinus().add(co).mul(.5).oneMinus().mul(GLOSS.mul(-7.21348))).mul(.68169).add(.31831).mul(.195 + .91 * open), nv = abs(dot(this.v, this.n)), y = GLOSS.oneMinus();
    const mirror = sat(float((.3 + 1.4 * open) * .046461 * .9).add(pow(nv.oneMinus(), 5).mul(y.mul(-.5).add(1).mul(.12))));
    const even = x => mix(vec3(dot(x, vec3(.3, .5, .2))), x, .35), soft = even(irradiance);
    reflectedLight.indirectDiffuse.addAssign(soft.mul(T.diffuseColor.rgb).mul(share).mul(mirror.oneMinus()).mul(ambientOcclusion ?? 1).mul(1 / Math.PI));
    if (radiance) reflectedLight.indirectSpecular.addAssign(even(radiance).mul(mirror).mul(.15).mul(strand.sky).mul(ambientOcclusion ?? 1));
  }
}
export class Hair extends THREE.MeshStandardNodeMaterial {
  static get type() { return 'HairMaterial'; }
  get isHairMaterial() { return true; }
  setup(builder) {
    const way = builder.geometry.attributes.tangent ? T.tangentLocal : attribute('along', 'vec3'), mid = attribute('mid', 'vec4'), ribbon = abs(mid.w), rootN = mix(T.normalLocal, T.normalLocal.negate(), ribbon); // the files store ribbons' normals pointing into the head
    // A strand is opened towards the eye.
    const eye = T.modelWorldMatrixInverse.mul(vec4(T.cameraPosition, 1)).xyz, rest = T.positionLocal.add(mid.xyz), centre = builder.geometry.attributes.swing ? rest.add(this.swung(rest)) : rest, over = cross(way, normalize(eye.sub(centre)));
    this.positionNode = centre.add(over.div(max(length(over), 1e-4)).mul(mid.w).mul(length(mid.xyz)));
    this.along = varying(T.modelViewMatrix.mul(vec4(way, 0)).xyz, 'vAlong'); this.root = varying(T.modelViewMatrix.mul(vec4(rootN, 0)).xyz, 'vRoot'); this.across = varying(mid.w, 'vAcross');
    this.normalNode = normalize(this.root); super.setup(builder);
  }
  // `swing`: the way out from the neck, and how far this spot is from the scalp's hold. Nothing is pushed into the neck and back.
  swung(p) {
    const s = attribute('swing', 'vec4'), t = sway.time, long = pow(s.w.div(.25), 1.4).min(1.6), at = dot(p, vec3(9, 7, 11)), blow = t.mul(1.35).add(at).sin().mul(.45).add(t.mul(3.1).add(at.mul(2.3)).sin().mul(.2)).add(.6);
    const side = vec3(sway.wind.z.negate(), 0, sway.wind.x).mul(t.mul(2.2).add(at.mul(1.7)).sin().mul(.35)), go = T.modelWorldMatrixInverse.mul(vec4(lag.add(sway.wind.mul(blow)).add(side), 0)).xyz.mul(long);
    return go.sub(s.xyz.mul(dot(go, s.xyz).min(0).mul(.9)));
  }
  setupLightingModel() { return tables.m ? new HairLight(this) : super.setupLightingModel(); } // an export without the game's tables gets plain shine
}
const HIDDEN = ['along', 'root', 'across'];
for (const k of HIDDEN) Object.defineProperty(Hair.prototype, k, { get() { return this['_' + k]; }, set(v) { Object.defineProperty(this, '_' + k, { value: v, writable: true, configurable: true, enumerable: false }); } });

// A material of the file, taken over by one of the above.
export function take(Kind, from) {
  const to = new Kind(); for (const k of ['name', 'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'aoMapIntensity', 'roughness', 'metalness', 'side', 'vertexColors', 'transparent', 'opacity', 'alphaTest', 'depthWrite', 'envMapIntensity']) if (from[k] !== undefined) to[k] = from[k];
  to.color.copy(from.color); to.normalScale.copy(from.normalScale); to.userData = { ...from.userData }; return to;
}

// ---- the game's data, from the opened export folder
export async function loadTables(read) {
  const info = JSON.parse(await (await read('look/look.json')).text()), got = {};
  await Promise.all(['m', 'n', 'a', 'p'].map(async (k, i) => {
    const h = info.hair[i], d = new Uint16Array(await (await read('look/' + h.file)).arrayBuffer()), t = h.d > 1 ? new THREE.Data3DTexture(d, h.w, h.h, h.d) : new THREE.DataTexture(d, h.w, h.h);
    t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.unpackAlignment = 1; t.needsUpdate = true; got[k] = t;
  }));
  Object.assign(tables, got); return info;
}
const maps = new Map();
export const mapAt = (read, name) => { if (!maps.has(name)) maps.set(name, read('look/' + name).then(f => createImageBitmap(f, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })).then(b => { const t = new THREE.Texture(b); t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.NoColorSpace; t.userData.shared = true; t.needsUpdate = true; return t; })); return maps.get(name); };
