// BDE1 is written by bluedraft-environment/src/wire.rs. Use typed views so
// geometry, scatter and inspection share a single immutable worker result.
import { clamp, type V3 } from "./document.ts";
export interface Frame {
  x: number;
  y: number;
  z: number;
  s: number;
  tx: number;
  tz: number;
  grade: number;
}
export interface Surface {
  y: number;
  dx: number;
  dz: number;
  cut: boolean;
  edge: number;
  style: number;
}
export class Route {
  readonly length: number;
  line: Float32Array;
  constructor(line: Float32Array) {
    this.line = line;
    this.length = line[line.length - 4];
    if (!Number.isFinite(this.length) || this.length <= 0) throw Error("Empty route.");
  }
  sample(at: number): Frame {
    const line = this.line,
      s = clamp(at, 0, this.length);
    let a = 0,
      b = line.length / 7 - 1;
    while (b > a + 1) {
      const mid = (a + b) >> 1;
      if (line[mid * 7 + 3] < s) a = mid;
      else b = mid;
    }
    a *= 7;
    b *= 7;
    const t = (s - line[a + 3]) / Math.max(0.000001, line[b + 3] - line[a + 3]);
    const mix = (k: number) => line[a + k] + (line[b + k] - line[a + k]) * t;
    const u = mix(4),
      v = mix(5),
      l = Math.hypot(u, v) || 1;
    const tx = u / l,
      tz = v / l,
      grade = mix(6),
      off = at - s;
    return { x: mix(0) + off * tx, y: mix(1) + off * grade, z: mix(2) + off * tz, s: at, tx, tz, grade };
  }
  nearest(x: number, z: number) {
    let s = 0,
      d2 = Infinity;
    const line = this.line;
    for (let i = 7; i < line.length; i += 7) {
      const a = i - 7,
        u = line[i] - line[a],
        v = line[i + 2] - line[a + 2];
      const t = clamp(((x - line[a]) * u + (z - line[a + 2]) * v) / (u * u + v * v || 1));
      const d = (x - line[a] - u * t) ** 2 + (z - line[a + 2] - v * t) ** 2;
      if (d < d2) {
        s = line[a + 3] + (line[i + 3] - line[a + 3]) * t;
        d2 = d;
      }
    }
    return { s, d: Math.sqrt(d2) };
  }
  maxGrade() {
    let m = 0;
    for (let i = 6; i < this.line.length; i += 7) m = Math.max(m, Math.abs(this.line[i]));
    return m;
  }
}
export class Field {
  n: number;
  span: number;
  pitch: number;
  grid: Float32Array;
  instances: Float32Array;
  routes: Route[] = [];
  bytes: ArrayBuffer;
  constructor(bytes: ArrayBuffer) {
    this.bytes = bytes;
    if (bytes.byteLength < 32 || bytes.byteLength % 4 !== 0) throw Error("Incomplete terrain field.");
    const h = new Uint32Array(bytes),
      f = new Float32Array(bytes);
    if (
      h[0] !== 0x31454442 ||
      h[1] < 33 ||
      h[1] > 769 ||
      h[2] > 16 ||
      h[5] !== 12 ||
      h[6] !== 8 ||
      !(f[4] > 0) ||
      !Number.isFinite(f[4])
    )
      throw Error("Incompatible terrain kernel.");
    this.n = h[1];
    this.span = f[4];
    this.pitch = this.span / (this.n - 1);
    let off = 8 + 12 * this.n * this.n;
    this.grid = f.subarray(8, off);
    for (let i = 0; i < h[2]; i++) {
      const len = 7 * h[off++];
      if (!(len >= 14 && off + len <= f.length)) throw Error("Incomplete terrain field.");
      this.routes.push(new Route(f.subarray(off, off + len)));
      off += len;
    }
    if (f.length !== off + h[3] * 8) throw Error("Incomplete terrain field.");
    this.instances = f.subarray(off);
  }
  contains(x: number, z: number, pad = 0) {
    return Math.max(Math.abs(x), Math.abs(z)) <= this.span * 0.5 - pad;
  }
  surface(x: number, z: number): Surface {
    const n = this.n,
      g = this.grid,
      s = this.pitch,
      u = clamp((x + this.span / 2) / s, 0, n - 1),
      v = clamp((z + this.span / 2) / s, 0, n - 1);
    const c = Math.min(n - 2, Math.floor(u)),
      r = Math.min(n - 2, Math.floor(v)),
      p = u - c,
      q = v - r;
    const rev = p + q > 1,
      a = (c + r * n + (rev ? n + 1 : 0)) * 12,
      dir = rev ? -1 : 1,
      b = a + dir * 12,
      d = a + dir * n * 12;
    const t = rev ? 1 - p : p,
      h = rev ? 1 - q : q;
    const mix = (k: number) => g[a + k] * (1 - t - h) + g[b + k] * t + g[d + k] * h;
    return {
      y: mix(0),
      dx: ((g[b] - g[a]) * dir) / s,
      dz: ((g[d] - g[a]) * dir) / s,
      cut: !!(g[a + 9] || g[b + 9] || g[d + 9]),
      edge: mix(1),
      style: Math.round(mix(4)),
    };
  }
  point(col: number, row: number): V3 {
    return [
      col * this.pitch - this.span / 2,
      this.grid[12 * (row * this.n + col)],
      row * this.pitch - this.span / 2,
    ];
  }
  triangles() {
    const n = this.n,
      g = this.grid,
      indices = new Uint32Array((n - 1) * (n - 1) * 6);
    let k = 0;
    for (let r = 0; r < n - 1; r++)
      for (let i = r * n; i < r * n + n - 1; i++) {
        if (g[(i + n) * 12 + 9] || g[(i + 1) * 12 + 9]) continue;
        if (!g[i * 12 + 9]) {
          indices[k++] = i;
          indices[k++] = i + n;
          indices[k++] = i + 1;
        }
        if (!g[(i + n + 1) * 12 + 9]) {
          indices[k++] = i + n + 1;
          indices[k++] = i + 1;
          indices[k++] = i + n;
        }
      }
    return indices.subarray(0, k);
  }
}
