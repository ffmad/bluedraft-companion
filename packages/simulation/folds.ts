// Particle / triangle contact on disjoint patches of the simulated cloth.
// Order is determined by the previous substep, not by rendered face winding.
// Broad-phase row overlap avoids scanning the whole panel for each vertex.
import { Vector3 as V, Triangle } from "three";
const A = new V(),
  B = new V(),
  C = new V(),
  q = new V(),
  bary = new V(),
  normal = new V(),
  before = new V(),
  after = new V();
const face = new Triangle();
export class FoldContacts {
  readonly cols: number;
  readonly rows: number;
  readonly layers: number;
  readonly thickness: number;
  private ranges: Float64Array;
  count = 0;
  constructor(cols: number, rows: number, layers = 1, thickness = 0.0024) {
    this.cols = cols;
    this.rows = rows;
    this.layers = layers;
    this.thickness = thickness;
    this.ranges = new Float64Array(rows * layers * 6);
  }
  solve(p: V[], last: V[], weight: ArrayLike<number>) {
    const { cols, rows, thickness: t, ranges: r } = this;
    const extent = t * 3;
    let hits = 0;
    for (let row = 0; row < rows * this.layers; row++) {
      const a = row * 6;
      let x = Infinity,
        y = Infinity,
        z = Infinity,
        X = -Infinity,
        Y = -Infinity,
        Z = -Infinity;
      for (let k = 0; k < cols; k++) {
        const v = p[row * cols + k];
        x = Math.min(x, v.x);
        y = Math.min(y, v.y);
        z = Math.min(z, v.z);
        X = Math.max(X, v.x);
        Y = Math.max(Y, v.y);
        Z = Math.max(Z, v.z);
      }
      r[a] = x;
      r[a + 1] = y;
      r[a + 2] = z;
      r[a + 3] = X;
      r[a + 4] = Y;
      r[a + 5] = Z;
    }
    for (let row = 0; row < rows * this.layers; row++) {
      const a = row * 6;
      for (let j = 0; j < rows * this.layers; j++) {
        if (j % rows === rows - 1) continue;
        const same = Math.floor(row / rows) === Math.floor(j / rows);
        if (same && (j === row || j === row - 1) && cols <= 3) continue;
        const b = j * 6;
        const minY = Math.min(r[b + 1], r[b + 7]) - extent,
          maxY = Math.max(r[b + 4], r[b + 10]) + extent;
        if (minY > r[a + 4] || maxY < r[a + 1]) continue;
        const minX = Math.min(r[b], r[b + 6]) - extent,
          maxX = Math.max(r[b + 3], r[b + 9]) + extent;
        if (minX > r[a + 3] || maxX < r[a]) continue;
        const minZ = Math.min(r[b + 2], r[b + 8]) - extent,
          maxZ = Math.max(r[b + 5], r[b + 11]) + extent;
        if (minZ > r[a + 5] || maxZ < r[a + 2]) continue;
        for (let i = row * cols; i < (row + 1) * cols; i++) {
          const v = p[i];
          if (v.y < minY || v.y > maxY || v.x < minX || v.x > maxX || v.z < minZ || v.z > maxZ) continue;
          for (let k = 0; k < cols - 1; k++) {
            if (same && row >= j - 1 && row <= j + 2 && i % cols >= k - 1 && i % cols <= k + 2) continue;
            const u = j * cols + k,
              w = u + cols;
            if (
              v.x < Math.min(p[u].x, p[u + 1].x, p[w].x, p[w + 1].x) - extent ||
              v.x > Math.max(p[u].x, p[u + 1].x, p[w].x, p[w + 1].x) + extent
            )
              continue;
            if (this.resolve(i, u, u + 1, w, p, last, weight) || this.resolve(i, w + 1, w, u + 1, p, last, weight))
              hits++;
          }
        }
      }
    }
    this.count += hits;
    return hits;
  }
  private resolve(i: number, a: number, b: number, c: number, p: V[], last: V[], w: ArrayLike<number>) {
    const t = this.thickness;
    face.set(p[a], p[b], p[c]);
    face.closestPointToPoint(p[i], q);
    if (p[i].distanceToSquared(q) > t * t * 9 || !face.getBarycoord(q, bary)) return false;
    const { x, y, z } = bary;
    before.copy(last[i]).addScaledVector(last[a], -x).addScaledVector(last[b], -y).addScaledVector(last[c], -z);
    after.subVectors(p[i], q);
    normal.crossVectors(A.subVectors(last[b], last[a]), B.subVectors(last[c], last[a])).normalize();
    if (normal.lengthSq() < 0.8) return false;
    const sign = normal.dot(before) < 0 ? -1 : 1;
    face.getNormal(normal).multiplyScalar(sign);
    if (after.lengthSq() > t * t && (after.dot(normal) >= 0 || after.dot(before) > 0)) return false;
    if (after.dot(normal) > 0 && after.lengthSq() > 1e-15) normal.copy(after).normalize();
    const depth = t - normal.dot(after);
    const m = w[i] + x * x * w[a] + y * y * w[b] + z * z * w[c];
    if (depth <= 0 || !m) return false;
    // Tangential drag is bounded by normal impulse. Fixed seams have zero inverse mass.
    C.subVectors(before, after)
      .projectOnPlane(normal)
      .clampLength(0, depth * 0.3)
      .addScaledVector(normal, depth)
      .divideScalar(m);
    p[i].addScaledVector(C, w[i]);
    p[a].addScaledVector(C, -x * w[a]);
    p[b].addScaledVector(C, -y * w[b]);
    p[c].addScaledVector(C, -z * w[c]);
    return true;
  }
}
