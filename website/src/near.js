// Finding what is near a spot, fast: the fitting asks this millions of times. Everything is told in the order it was put in.
const mixed = (a, b, c) => { let h = Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); return h ^ h >>> 13; };
// Three whole numbers -> 0, 1, 2 ... by when they were first seen.
export class Ids {
  constructor(room = 1024) { this.n = 0; this.size(room); }
  size(room) { this.mask = room - 1; this.slot = new Int32Array(room).fill(-1); this.key = new Int32Array((room >> 1) * 3); }
  grow() { const k = this.key, n = this.n; this.size((this.mask + 1) * 4); this.key.set(k.subarray(0, n * 3)); for (let i = 0; i < n; i++) { let h = mixed(k[i * 3], k[i * 3 + 1], k[i * 3 + 2]) & this.mask; while (this.slot[h] >= 0) h = h + 1 & this.mask; this.slot[h] = i; } }
  get(a, b, c) { const { slot, key, mask } = this; for (let h = mixed(a, b, c) & mask; ; h = h + 1 & mask) { const i = slot[h]; if (i < 0 || key[i * 3] === a && key[i * 3 + 1] === b && key[i * 3 + 2] === c) return i; } }
  id(a, b, c) { // (n grows when it is new)
    const { slot, key, mask } = this; let h = mixed(a, b, c) & mask; for (; ; h = h + 1 & mask) { const i = slot[h]; if (i < 0) break; if (key[i * 3] === a && key[i * 3 + 1] === b && key[i * 3 + 2] === c) return i; }
    const i = this.n++; slot[h] = i; key[i * 3] = a; key[i * 3 + 1] = b; key[i * 3 + 2] = c; if (this.n >= mask >> 1) this.grow(); return i;
  }
}
// A Map from cubes of space (`size` wide) to anything.
export class Cubes {
  constructor(size, room) { this.size = size; this.ids = new Ids(room); this.all = []; }
  get(x, y, z) { const s = this.size, i = this.ids.get(Math.floor(x / s), Math.floor(y / s), Math.floor(z / s)); return i < 0 ? undefined : this.all[i]; }
  set(x, y, z, v) { const s = this.size; this.all[this.ids.id(Math.floor(x / s), Math.floor(y / s), Math.floor(z / s))] = v; return v; }
  add(x, y, z, v) { const l = this.get(x, y, z); l ? l.push(v) : this.set(x, y, z, [v]); }
  // What is in the cubes up to `r` steps round a spot, without those wholly further off than `far`. (The list is used again by the next call. The table is
  // made once: ask only when all is in.)
  around(x, y, z, r, far = 1e9) {
    const s = this.size, { key, n } = this.ids, all = this.all, out = this.out ||= []; let T = this.table;
    if (!T) { const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < n * 3; i++) { const k = i % 3, v = key[i]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } const [w, h, d] = n ? lo.map((v, k) => hi[k] - v + 1) : [0, 0, 0];
      T = this.table = { lo, w, h, d, at: new Int32Array(w * h * d).fill(-1) }; for (let i = 0; i < n; i++) T.at[((key[i * 3] - lo[0]) * h + key[i * 3 + 1] - lo[1]) * d + key[i * 3 + 2] - lo[2]] = i; }
    const { lo, w, h, d, at } = T, most = far * far * (1 + 1e-6) + 1e-9, off = (v, i) => { const e = Math.max(0, i * s - v, v - (i + 1) * s); return e * e; }; let m = 0;
    for (let a = -r; a <= r; a++) { const A = Math.floor((x + a * s) / s), i = A - lo[0]; if (i < 0 || i >= w) continue; const da = off(x, A); if (da > most) continue;
      for (let b = -r; b <= r; b++) { const B = Math.floor((y + b * s) / s), j = B - lo[1]; if (j < 0 || j >= h) continue; const db = da + off(y, B); if (db > most) continue;
        for (let c = -r; c <= r; c++) { const C = Math.floor((z + c * s) / s), k = C - lo[2]; if (k < 0 || k >= d) continue; const e = at[(i * h + j) * d + k]; if (e >= 0 && db + off(z, C) <= most) out[m++] = all[e]; } } }
    out.length = m; return out;
  }
}
// A list of numbers that grows.
export class Floats {
  constructor(room = 4096) { this.a = new Float64Array(room); this.n = 0; }
  need(k) { if (this.n + k > this.a.length) { const b = new Float64Array(Math.max(this.a.length * 2, this.n + k)); b.set(this.a); this.a = b; } }
  add4(x, y, z, w) { this.need(4); const { a } = this; let n = this.n; a[n++] = x; a[n++] = y; a[n++] = z; a[n++] = w; this.n = n; }
  done() { return this.a.subarray(0, this.n); }
}
// Points (`step` numbers each, x y z first) sorted into cubes: those of cube c are data[start[c]] to data[start[c + 1]].
export class Grid {
  constructor(lists, size, step = 4) {
    let n = 0; const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; this.size = size; this.step = step;
    for (const q of lists) for (let i = 0; i + 2 < q.length; i += step) { n++; for (let k = 0; k < 3; k++) { const v = Math.floor(q[i + k] / size); if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
    const [w, h, d] = n ? lo.map((v, k) => hi[k] - v + 1) : [0, 0, 0]; Object.assign(this, { x: lo[0], y: lo[1], z: lo[2], w, h, d, n });
    const start = this.start = new Int32Array(w * h * d + 2), of = new Int32Array(n), data = this.data = new Float64Array(n * step); let j = 0;
    for (const q of lists) for (let i = 0; i + 2 < q.length; i += step) { const c = ((Math.floor(q[i] / size) - lo[0]) * h + Math.floor(q[i + 1] / size) - lo[1]) * d + Math.floor(q[i + 2] / size) - lo[2]; of[j++] = c; start[c + 2] += step; }
    for (let c = 2; c < start.length; c++) start[c] += start[c - 1]; j = 0; // (one place late: filling moves each start to where it belongs)
    for (const q of lists) for (let i = 0; i + 2 < q.length; i += step) { let at = start[of[j++] + 1]; start[of[j - 1] + 1] += step; for (let k = 0; k < step; k++) data[at++] = q[i + k]; }
  }
  // the cube a spot is in, -1 where there is nothing
  cube(x, y, z) { const s = this.size, a = Math.floor(x / s) - this.x, b = Math.floor(y / s) - this.y, c = Math.floor(z / s) - this.z; return a < 0 || b < 0 || c < 0 || a >= this.w || b >= this.h || c >= this.d ? -1 : (a * this.h + b) * this.d + c; }
}
// Tells what lies near the line from x, y, z along the normal, in the 27 cubes round the spot `far` along it: how far along, how far aside (less than
// `aside`), whether it is solid, and where. Stops when told `true`.
export function nearby(grid, x, y, z, nx, ny, nz, far, aside, tell) {
  const { data: q, start, size, w, h, d } = grid, cx = x + nx * far, cy = y + ny * far, cz = z + nz * far, most = aside * aside * (1 + 1e-9), clear = (aside + size * .8661) ** 2;
  for (let a = -1; a < 2; a++) {
    const i = Math.floor((cx + a * size) / size) - grid.x; if (i < 0 || i >= w) continue;
    for (let b = -1; b < 2; b++) {
      const j = Math.floor((cy + b * size) / size) - grid.y; if (j < 0 || j >= h) continue;
      for (let c = -1; c < 2; c++) {
        const k = Math.floor((cz + c * size) / size) - grid.z; if (k < 0 || k >= d) continue; const at = (i * h + j) * d + k; if (start[at] === start[at + 1]) continue;
        const u = (i + grid.x + .5) * size - x, v = (j + grid.y + .5) * size - y, r = (k + grid.z + .5) * size - z, l = u * nx + v * ny + r * nz; if (u * u + v * v + r * r - l * l > clear) continue; // the line passes this cube by
        for (let e = start[at], end = start[at + 1]; e < end; e += 4) {
          const dx = q[e] - x, dy = q[e + 1] - y, dz = q[e + 2] - z, out = dx * nx + dy * ny + dz * nz, off = dx * dx + dy * dy + dz * dz - out * out;
          if (off < most) { const s = Math.sqrt(Math.max(0, off)); if (s < aside && tell(out, s, q[e + 3], q[e], q[e + 1], q[e + 2])) return; }
        }
      }
    }
  }
}
// The two questions the fitting asks for every point, as nearby() would answer them but without telling each spot. First: how far in must this point go
// to lie `gap` under the cloth within `aside` of its line (at most `most`, at least `push`)? `grid.hit` tells whether solid cloth covers it, closer than `over`;
// with `peek` only cloth it does not stick out of counts. The cubes looked through are marked, so that covered() can leave them out.
const TURNS = [0, -1, 1];
export function weigh(grid, x, y, z, nx, ny, nz, aside, over, gap, most, push, hit, peek) {
  const { data: q, start, size, w, h, d } = grid, rim = aside * aside * (1 + 1e-9), clear = (aside + size * .8661) ** 2, half = size * .8661, seen = grid.seen ||= new Int32Array(w * h * d), mark = grid.mark = (grid.mark || 0) + 2;
  all: for (const a of TURNS) {
    const i = Math.floor((x + a * size) / size) - grid.x; if (i < 0 || i >= w) continue;
    for (const b of TURNS) {
      const j = Math.floor((y + b * size) / size) - grid.y; if (j < 0 || j >= h) continue;
      for (const c of TURNS) {
        const k = Math.floor((z + c * size) / size) - grid.z; if (k < 0 || k >= d) continue; const at = (i * h + j) * d + k; seen[at] = mark; if (start[at] === start[at + 1]) continue;
        const u = (i + grid.x + .5) * size - x, v = (j + grid.y + .5) * size - y, r = (k + grid.z + .5) * size - z, l = u * nx + v * ny + r * nz; if (u * u + v * v + r * r - l * l > clear) continue;
        const near = l - half < gap && l + half > -aside; if (hit ? !near || push >= most : !near && peek && l - half > .003) continue;
        for (let e = start[at], end = start[at + 1]; e < end; e += 4) {
          const dx = q[e] - x, dy = q[e + 1] - y, dz = q[e + 2] - z, out = dx * nx + dy * ny + dz * nz, pull = out < gap && out > -aside && gap - out > push; if (hit && !pull) continue;
          const off = dx * dx + dy * dy + dz * dz - out * out; if (off >= rim) continue; const s = Math.sqrt(Math.max(0, off)); if (s >= aside) continue;
          if (s < over && q[e + 3] && (!peek || out < .003)) hit = true;
          if (pull) push = Math.max(push, Math.min(most, gap - out));
          if (hit && push >= most) break all;
        }
      }
    }
  }
  grid.hit = hit; return push;
}
// Second: is there solid cloth on this line, less than `aside` beside it and further out than `from` but not as far as `to`? Looked for round each spot
// `far` along it. Marked cubes are left out (they have none, or weigh() would have hit); with `anew` all are looked through.
export function covered(grid, x, y, z, nx, ny, nz, far, aside, from, to, anew) {
  const { data: q, start, size, w, h, d, seen, mark } = grid, cx = x + nx * far, cy = y + ny * far, cz = z + nz * far, rim = aside * aside * (1 + 1e-9), clear = (aside + size * .8661) ** 2;
  for (const a of TURNS) {
    const i = Math.floor((cx + a * size) / size) - grid.x; if (i < 0 || i >= w) continue;
    for (const b of TURNS) {
      const j = Math.floor((cy + b * size) / size) - grid.y; if (j < 0 || j >= h) continue;
      for (const c of TURNS) {
        const k = Math.floor((cz + c * size) / size) - grid.z; if (k < 0 || k >= d) continue; const at = (i * h + j) * d + k; if (start[at] === start[at + 1] || !anew && seen[at] === mark) continue;
        const u = (i + grid.x + .5) * size - x, v = (j + grid.y + .5) * size - y, r = (k + grid.z + .5) * size - z, l = u * nx + v * ny + r * nz; if (u * u + v * v + r * r - l * l > clear) continue;
        for (let e = start[at], end = start[at + 1]; e < end; e += 4) {
          if (!q[e + 3]) continue; const dx = q[e] - x, dy = q[e + 1] - y, dz = q[e + 2] - z, out = dx * nx + dy * ny + dz * nz; if (out <= from || out >= to) continue;
          const off = dx * dx + dy * dy + dz * dz - out * out; if (off < rim && Math.sqrt(Math.max(0, off)) < aside) return true;
        }
      }
    }
  }
  return false;
}
