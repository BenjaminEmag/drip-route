// A made-up spot by the bay, painted all the way round: sky, clouds, far towers, water, palms. It is seen out of focus behind the person and is also what
// lights them, so the colours on the skin are those of the place. Left edge = the way the person looks (+z); the middle of the picture is behind them.
const W = 4096, H = 2048, mix = (a, b, t) => a + (b - a) * t, clamp = x => Math.max(0, Math.min(1, x)), ease = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)), rgb = (c, a = 1) => `rgba(${c.map(x => Math.round(x)).join()},${a})`, blend = (a, b, t) => a.map((x, i) => mix(x, b[i], t));
const seeded = s => () => (s = (s * 16807) % 2147483647) / 2147483647;
// `sun`: degrees round from the way the person looks, and up. Colours from the top of the sky down to the horizon, on the sun's side and away from it.
export const PLACES = {
  day: { air: .85, beam: 1.15, seen: .72, sun: [46, 36], top: '#3f78c4', high: '#6fa3dc', low: '#bcd6ea', near: '#dfeaf0', cloud: '#ffffff', shade: '#b4c3d6', much: .5, tower: '#8fa3b8', lit: '#e6e2d8', glass: '#a9c4dc', sea: '#2f7f97', shine: '#d6eef2', leaf: '#3c5a3a', path: '#c9bfae', lamps: 0 },
  sunset: { air: .5, beam: 1.7, seen: .5, sun: [68, 13], top: '#4a5f9e', high: '#a97fa8', low: '#f09a6c', near: '#ffc266', cloud: '#ffcfa2', shade: '#a8849f', much: .62, tower: '#6f5f86', lit: '#ffb46e', glass: '#d79a94', sea: '#7d7f98', shine: '#ffd3a0', leaf: '#2c2a33', path: '#a8968a', lamps: .12 },
  night: { air: 1, beam: 1, seen: .8, sun: [180, 40], top: '#0b1030', high: '#1b1e4e', low: '#4a2f6e', near: '#7a3f7c', cloud: '#4b3b74', shade: '#1b1a40', much: .45, tower: '#191b38', lit: '#2a2a52', glass: '#24305c', sea: '#141a3a', shine: '#ff6fc0', leaf: '#0c1020', path: '#3a3148', lamps: 1 },
};
const NEON = ['#ff4fb0', '#38c8ff', '#ffb45a', '#8f6bff', '#4dffd2'];
export function paint(name) {
  const P = PLACES[name], cv = new OffscreenCanvas(W, H), g = cv.getContext('2d'), X = turn => ((turn / 360 % 1) + 1) % 1 * W, Y = up => (90 - up) / 180 * H, rnd = seeded(20261);
  const c = Object.fromEntries(Object.entries(P).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, hex(v)]));
  // sky, a quarter of the size: smooth anyway
  const w = W / 4, h = H / 4, im = new ImageData(w, h), n = 256, grid = Float32Array.from({ length: n * n }, seeded(77));
  const at = (x, y, wrap) => { const i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j, p = a * a * (3 - 2 * a), q = b * b * (3 - 2 * b), I = k => ((k % wrap) + wrap) % wrap, J = ((j % n) + n) % n * n, K = ((j + 1) % n + n) % n * n; return mix(mix(grid[J + I(i)], grid[J + I(i + 1)], p), mix(grid[K + I(i)], grid[K + I(i + 1)], p), q); };
  const cloudy = (u, v) => { let s = 0, a = .5, f = 12; for (let k = 0; k < 5; k++, a *= .55, f *= 2) s += a * at(u * f, v * f * .9 + k * 17, f); return s / 1.03; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const up = 90 - y / h * 180, turn = x / w * 360, off = Math.abs(((turn - P.sun[0] + 540) % 360) - 180), side = Math.exp(-((off / 75) ** 2)), e = clamp(up / 90);
    let k = blend(c.low, c.near, side); k = blend(k, c.high, ease(.02, .3 + side * .1, e)); k = blend(k, c.top, ease(.25, .8, e));
    if (up > 0) {
      const d = cloudy(x / w, (90 - up) / 118), body = ease(1 - P.much - .04, 1 - P.much + .22, d) * ease(1, 9, up) * (1 - ease(55, 85, up) * .6), thick = ease(1 - P.much + .05, 1 - P.much + .4, d);
      k = blend(k, blend(c.cloud, c.shade, thick * (.85 - side * .35)), body * .85);
      const s = Math.hypot(off * Math.cos(up * .0175), up - P.sun[1]); if (name !== 'night') k = blend(k, blend(c.near, [255, 250, 235], .6), Math.exp(-((s / 11) ** 2)) * .95);
    }
    const o = (y * w + x) * 4; im.data[o] = k[0]; im.data[o + 1] = k[1]; im.data[o + 2] = k[2]; im.data[o + 3] = 255;
  }
  const small = new OffscreenCanvas(w, h); small.getContext('2d').putImageData(im, 0, 0); g.imageSmoothingQuality = 'high'; g.drawImage(small, 0, 0, W, H);
  // water, then the walk they stand on
  const sea = g.createLinearGradient(0, Y(0), 0, Y(-9)); sea.addColorStop(0, rgb(blend(c.sea, c.low, .55))); sea.addColorStop(1, rgb(c.sea)); g.fillStyle = sea; g.fillRect(0, Y(0), W, H);
  // towers across the bay: hazier the further away, warm on the side the sun is on
  const tower = (turn, wide, high, haze) => {
    const x = X(turn), v = wide / 360 * W, y = Y(high), b = Y(-.2), toSun = (((P.sun[0] - turn + 540) % 360) - 180) > 0 ? 1 : 0, body = blend(c.tower, c.low, haze), lit = blend(c.lit, c.low, haze * .7);
    const f = g.createLinearGradient(x, 0, x + v, 0); f.addColorStop(toSun ? 1 : 0, rgb(lit)); f.addColorStop(toSun ? .62 : .38, rgb(blend(body, c.glass, .3 * (1 - haze)))); f.addColorStop(toSun ? 0 : 1, rgb(body)); g.fillStyle = f; g.fillRect(x, y, v, b - y);
    if (rnd() < .5) g.fillRect(x + v * .25, y - (b - y) * .06, v * .5, (b - y) * .07); if (rnd() < .3) g.fillRect(x + v * .47, y - (b - y) * .16, Math.max(1.5, v * .05), (b - y) * .16);
    g.fillStyle = rgb(blend(body, [0, 0, 0], .18), .35 * (1 - haze)); for (let q = y + 5; q < b; q += 6) g.fillRect(x, q, v, 1.6);
    if (P.lamps) for (let q = y + 4; q < b - 2; q += 6) for (let p = x + 2; p < x + v - 3; p += 6) if (rnd() < .3 * P.lamps) { g.fillStyle = rnd() < .16 ? rgb(hex(NEON[rnd() * 5 | 0]), .95) : rgb([255, 214, 150], .35 + rnd() * .65); g.fillRect(p, q, 3, 3); }
  };
  for (const [from, to, tall, haze, step] of [[95, 268, 7, .7, 3.2], [122, 178, 19, .36, 3.8], [184, 246, 15, .44, 4], [275, 350, 9, .55, 5]]) for (let t = from; t < to; t += step * (.55 + rnd() * .8)) { const mid = 1 - Math.abs((t - from) / (to - from) * 2 - 1); tower(t, step * (.4 + rnd() * .5), tall * (.3 + .7 * mid * (.45 + rnd() * .55)), haze + rnd() * .1); }
  // the far shore, and light on the water
  for (let x = 0; x < W; x += 5) { const y = 5 + rnd() * 9; g.fillStyle = rgb(blend(c.leaf, c.low, .45 + rnd() * .12)); g.beginPath(); g.ellipse(x, Y(.1), 7, y, 0, 0, 7); g.fill(); }
  g.fillStyle = rgb(blend(c.sea, c.low, .5)); g.fillRect(0, Y(-.15), W, 3);
  for (let i = 0; i < 5200; i++) { const d = rnd(), up = -.4 - d * d * 9, turn = rnd() * 360, off = Math.abs(((turn - P.sun[0] + 540) % 360) - 180), s = Math.exp(-((off / 30) ** 2)); g.fillStyle = rgb(P.lamps > .5 ? hex(NEON[rnd() * 5 | 0]) : c.shine, .07 + s * .5 * rnd()); g.fillRect(X(turn), Y(up), 10 + d * 46, 1 + d * 2.4); }
  const walk = g.createLinearGradient(0, Y(-8), 0, Y(-26)); walk.addColorStop(0, rgb(blend(c.path, c.low, .3))); walk.addColorStop(1, rgb(c.path)); g.fillStyle = walk; g.fillRect(0, Y(-8), W, H);
  g.fillStyle = rgb(blend(c.path, c.near, .35)); g.fillRect(0, Y(-7.2), W, Y(-8.2) - Y(-7.2)); g.fillStyle = rgb(blend(c.path, [0, 0, 0], .45), .6); g.fillRect(0, Y(-8.2), W, 7);
  // palms along the walk
  const palm = (turn, foot, high, size) => {
    const x = X(turn), y0 = Y(foot), y1 = Y(high), lean = (rnd() - .5) * size * .7, dark = blend(c.leaf, c.low, .1), warm = blend(c.leaf, c.lit, .55);
    g.strokeStyle = rgb(blend(dark, c.path, .2)); g.lineCap = 'round'; g.lineWidth = size * .075; g.beginPath(); g.moveTo(x, y0); g.quadraticCurveTo(x + lean * .2, (y0 + y1) / 2, x + lean, y1); g.stroke();
    for (let i = 0; i < 17; i++) { const a = i / 17 * Math.PI * 2 + rnd() * .3, l = size * (.75 + rnd() * .4), ex = x + lean + Math.cos(a) * l, ey = y1 + Math.sin(a) * l * .5 + l * .28, mx = x + lean + Math.cos(a) * l * .55, my = y1 + Math.sin(a) * l * .42 - l * .2; g.strokeStyle = rgb(i % 3 ? dark : warm);
      for (let q = 0; q <= 1; q += .045) { const u = 1 - q, px = u * u * (x + lean) + 2 * u * q * mx + q * q * ex, py = u * u * y1 + 2 * u * q * my + q * q * ey, r = size * .2 * Math.sin(Math.PI * (.12 + q * .8)); g.lineWidth = Math.max(1, size * .016); g.beginPath(); g.moveTo(px - r * .3, py + r); g.lineTo(px, py); g.lineTo(px + r * .3, py + r); g.stroke(); } }
  };
  for (const [t, f, u, s] of [[161, -6, 13, 62], [167, -6.5, 9, 50], [196, -6.5, 17, 80], [207, -6, 11, 54], [140, -6.5, 20, 92], [128, -6, 12, 60], [226, -7, 23, 104], [243, -6, 14, 66], [100, -6.5, 18, 84], [265, -6, 16, 70], [300, -7, 24, 110], [330, -6, 15, 70], [30, -6.5, 17, 80], [75, -6, 13, 60]]) palm(t, f, u, s);
  // behind the one who looks: low hotels in pastel, so the light from the front is not only sky
  const PASTEL = ['#f2b5a7', '#a8d6cf', '#f4dca6', '#e6a7bd', '#f3efe6', '#a9c6e0'].map(hex);
  for (let t = -48; t < 62; t += 9 + rnd() * 5) { const v = 8 + rnd() * 5, u = 9 + rnd() * 10, x = X(t), body = blend(PASTEL[rnd() * 6 | 0], P.lamps > .5 ? [18, 18, 44] : c.low, P.lamps > .5 ? .8 : .28), px = v / 360 * W; for (const o of [0, x + px > W ? -W : 0]) { g.fillStyle = rgb(body); g.fillRect(x + o, Y(u), px, Y(-7) - Y(u)); g.fillStyle = rgb(blend(body, c.glass, .7), .75); for (let q = Y(u) + 12; q < Y(-4); q += 26) g.fillRect(x + o + 6, q, px - 12, 11); if (P.lamps > .5) { g.fillStyle = NEON[rnd() * 5 | 0]; g.fillRect(x + o, Y(u) - 4, px, 6); g.fillRect(x + o + px * .5, Y(u), 6, Y(0) - Y(u)); } } }
  return cv;
}
// The same picture out of focus. Its ends meet, so it is drawn past both edges before it is blurred.
export function soften(cv, by) {
  const out = new OffscreenCanvas(W, H), g = out.getContext('2d'), wide = new OffscreenCanvas(W + 256, H), q = wide.getContext('2d');
  for (const x of [128, 128 - W, 128 + W]) q.drawImage(cv, x, 0); g.filter = `blur(${by}px)`; g.drawImage(wide, -128, 0); return out;
}
