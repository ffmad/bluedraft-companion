import { Box3, Matrix4, Mesh, InstancedMesh, Vector3, type Object3D } from "three";
import type { CameraPose } from "./cameraPath.ts";
export type Tile = [number, number];
export type Field = {
  origin: Tile;
  floor: number;
  pitch: number;
  w: number;
  h: number;
  ground: Uint8Array;
  solid: Uint8Array;
  valid: Uint8Array;
  clear: Float32Array;
  focus: Tile;
};
export function largeEnough(bounds: Box3) {
  const v = bounds.getSize(new Vector3());
  return v.y >= 1.5 && Math.min(v.x, v.z) >= 1.45 && Math.max(v.x, v.z) >= 2.2;
}
// One level at a time. The floor is a union of supported nearly-horizontal
// triangles. No model names, classifications, scene tags or stored drawings.
function triangles(root: Object3D, fn: (a: Vector3, b: Vector3, c: Vector3) => void) {
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    m = new Matrix4();
  root.traverseVisible((node) => {
    if (!(node instanceof Mesh)) return;
    const g = node.geometry,
      idx = g.index,
      p = g.attributes.position;
    if (!p || node.material?.visible === false) return;
    const instances = node instanceof InstancedMesh ? node.count : 1;
    for (let q = 0; q < instances; q++) {
      if (node instanceof InstancedMesh) {
        node.getMatrixAt(q, m);
        m.premultiply(node.matrixWorld);
      } else m.copy(node.matrixWorld);
      const count = Math.min(idx?.count ?? p.count, g.drawRange.start + g.drawRange.count);
      for (let i = g.drawRange.start; i + 2 < count; i += 3) {
        node.getVertexPosition(idx ? idx.getX(i) : i, a).applyMatrix4(m);
        node.getVertexPosition(idx ? idx.getX(i + 1) : i + 1, b).applyMatrix4(m);
        node.getVertexPosition(idx ? idx.getX(i + 2) : i + 2, c).applyMatrix4(m);
        fn(a, b, c);
      }
    }
  });
}
function findFloor(root: Object3D, b: Box3) {
  const area = new Map<number, number>(),
    top = b.max.y - 1.48;
  triangles(root, (a, c, d) => {
    const y = (a.y + c.y + d.y) / 3;
    if (y > top || Math.max(a.y, c.y, d.y) - Math.min(a.y, c.y, d.y) > 0.035) return;
    const det = (c.z - a.z) * (d.x - a.x) - (c.x - a.x) * (d.z - a.z);
    if (det <= 1e-7) return;
    const h = Math.round(y * 100) / 100;
    area.set(h, (area.get(h) || 0) + det * 0.5);
  });
  // Prefer the highest of two sides of a thin slab, not a ceiling.
  const options = Array.from(area).sort(([a, x], [b, y]) => y - x || b - a);
  if (!options.length || options[0][1] < 1.7) return;
  return options[0][0];
}
export function makeField(root: Object3D): Field | undefined {
  root.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(root);
  if (!largeEnough(box)) return;
  const floor = findFloor(root, box);
  if (floor === undefined) return;
  const size = box.getSize(new Vector3());
  const pitch = Math.max(0.0375, Math.max(size.x, size.z) / 360);
  if (!Number.isFinite(pitch) || pitch > 0.16) return;
  const w = Math.ceil(size.x / pitch) + 4,
    h = Math.ceil(size.z / pitch) + 4,
    n = w * h;
  const x0 = box.min.x - 2 * pitch,
    z0 = box.min.z - 2 * pitch;
  const ground = new Uint8Array(n),
    solid = new Uint8Array(n);
  // Conservative triangle-square overlap also marks the projection of
  // perfectly vertical triangles (zero projected area).
  triangles(root, (a, b, c) => {
    const lo = Math.min(a.y, b.y, c.y),
      hi = Math.max(a.y, b.y, c.y);
    if (hi < floor - 0.045 || lo >= floor + 1.86) return;
    const isFloor = hi <= floor + 0.045 && lo >= floor - 0.045;
    if (!isFloor && hi <= floor + 0.065) return;
    const mask = isFloor ? ground : solid;
    const x = (a.x - x0) / pitch,
      y = (a.z - z0) / pitch,
      r = (b.x - x0) / pitch,
      s = (b.z - z0) / pitch,
      l = (c.x - x0) / pitch,
      t = (c.z - z0) / pitch;
    const left = Math.max(0, Math.floor(Math.min(x, r, l))),
      right = Math.min(w - 1, Math.floor(Math.max(x, r, l)));
    const top = Math.max(0, Math.floor(Math.min(y, s, t))),
      bottom = Math.min(h - 1, Math.floor(Math.max(y, s, t)));
    const orient = (r - x) * (t - y) - (s - y) * (l - x) < 0 ? -1 : 1;
    const edges = [
      [x, y, r, s],
      [r, s, l, t],
      [l, t, x, y],
    ].map(([x1, y1, x2, y2]) => {
      const x = (y1 - y2) * orient,
        y = (x2 - x1) * orient;
      return [x, y, x * x1 + y * y1 - (Math.abs(x) + Math.abs(y)) * (isFloor ? 0.01 : 0.501)];
    });
    for (let j = top; j <= bottom; j++)
      for (let i = left; i <= right; i++) {
        const k = i + j * w;
        if (mask[k]) continue;
        let inside = true;
        for (const [u, v, min] of edges)
          if (u * (i + 0.5) + v * (j + 0.5) < min) {
            inside = false;
            break;
          }
        if (inside) mask[k] = 1;
      }
  });
  const clear = new Float32Array(n),
    valid = new Uint8Array(n);
  for (let i = 0; i < n; i++) clear[i] = ground[i] && !solid[i] ? 1e4 : 0;
  for (const sign of [1, -1])
    for (let b = 0; b < n; b++) {
      const k = sign === 1 ? b : n - b - 1;
      if (!clear[k]) continue;
      const row = k - w * sign;
      clear[k] = Math.min(
        clear[k],
        1 + Math.min(clear[k - sign], clear[row]),
        Math.SQRT2 + Math.min(clear[row - 1], clear[row + 1]),
      );
    }
  let count = 0,
    sx = 0,
    sy = 0;
  for (let i = 0; i < n; i++) {
    if ((clear[i] - 0.5) * pitch >= 0.19) {
      valid[i] = 1;
      count++;
      sx += (i % w) + 0.5;
      sy += Math.floor(i / w) + 0.5;
    }
  }
  if (count * pitch * pitch < 0.68) return;
  return {
    w,
    h,
    origin: [x0, z0],
    pitch,
    floor,
    ground,
    solid,
    valid,
    clear,
    focus: [x0 + (sx / count) * pitch, z0 + (sy / count) * pitch],
  };
}
export const distance = (a: Tile, b: Tile) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export function world(f: Field, i: number): Tile {
  return [f.origin[0] + ((i % f.w) + 0.5) * f.pitch, f.origin[1] + (Math.floor(i / f.w) + 0.5) * f.pitch];
}
export function indexAt(f: Field, p: Tile) {
  const x = Math.floor((p[0] - f.origin[0]) / f.pitch),
    y = Math.floor((p[1] - f.origin[1]) / f.pitch);
  return x < 0 || x >= f.w || y < 0 || y >= f.h ? -1 : y * f.w + x;
}
export function nearTile(f: Field, p: Tile, radius = 0.3) {
  let n = -1,
    best = radius;
  for (let i = 0; i < f.valid.length; i++)
    if (f.valid[i]) {
      const d = distance(world(f, i), p);
      if (d <= best) {
        n = i;
        best = d;
      }
    }
  return n;
}
export function entry(f: Field, from: CameraPose) {
  const [x, z] = f.focus,
    dx = from.eye[0] - x,
    dz = from.eye[2] - z;
  const len = Math.hypot(dx, dz);
  if (len > 1e-4 && f.valid[indexAt(f, [from.eye[0], from.eye[2]])] && from.eye[1] - f.floor < 1.86)
    return [from.eye[0], from.eye[2]] as Tile;
  let score = -Infinity,
    at = -1;
  for (let i = 0; i < f.valid.length; i++)
    if (f.valid[i]) {
      const [a, b] = world(f, i);
      const cost = ((a - x) * dx + (b - z) * dz) / (len || 1) + Math.min(0.55, f.clear[i] * f.pitch) * 1.28;
      if (cost > score) {
        score = cost;
        at = i;
      }
    }
  return world(f, at);
}
export function visible(f: Field, p: Tile, q: Tile) {
  const n = Math.max(1, Math.ceil(distance(p, q) / (0.4 * f.pitch)));
  for (let j = 0; j <= n; j++) {
    const s = j / n;
    if (!f.valid[indexAt(f, [p[0] + s * (q[0] - p[0]), p[1] + s * (q[1] - p[1])])]) return false;
  }
  return true;
}
// Breadth-first grid search (bounded grid <= 364²). A clearance-tested
// line-of-sight pass makes straight corridors single continuous moves.
export function route(f: Field, p: Tile, q: Tile) {
  const a = indexAt(f, p),
    b = nearTile(f, q);
  if (!f.valid[a] || b < 0) return [];
  const next = new Int32Array(f.valid.length).fill(-1),
    queue = new Int32Array(f.valid.length);
  let head = 0,
    tail = 0;
  next[b] = b;
  queue[tail++] = b;
  const w = f.w;
  while (head < tail && next[a] === -1) {
    const at = queue[head++];
    for (const j of [at + 1, at - 1, at - w, at + w, at - w + 1, at - w - 1, at + w + 1, at + w - 1]) {
      if (!f.valid[j] || next[j] !== -1) continue;
      if (
        Math.abs(at - j) > 1 &&
        Math.abs(at - j) !== w &&
        (!f.valid[at + Math.sign(j - at) * w] || !f.valid[j - Math.sign(j - at) * w])
      )
        continue;
      next[j] = at;
      queue[tail++] = j;
    }
  }
  if (next[a] === -1) return [];
  const raw = [p];
  for (let j = a; j !== b; ) {
    j = next[j];
    raw.push(world(f, j));
  }
  const out = [p];
  for (let i = 0; i < raw.length - 1; ) {
    let j = raw.length - 1;
    while (j > i + 1 && !visible(f, raw[i], raw[j])) j--;
    out.push(raw[j]);
    i = j;
  }
  return out.slice(1);
}
// Slide along a wall but never tunnel through it, even after a long stutter.
export function step(f: Field, p: Tile, v: Tile) {
  const x: Tile = [p[0] + v[0], p[1]],
    z: Tile = [p[0], p[1] + v[1]],
    both: Tile = [x[0], z[1]];
  for (const q of [both, x, z]) if (visible(f, p, q)) return q;
  return p;
}
