import { FoldContacts } from "./folds.ts";
// World metres, Y up. Solve front and back on a coarse sewn pattern. The
// render meshes, lining, print and stitching all sample the same displacement
// field, including coincident vertices split at UV/material boundaries.
import { Box3, BufferAttribute, DynamicDrawUsage, Matrix3, Mesh, Vector3 as V } from "three";
import { stepSeconds as dt } from "./ribbon.ts";
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const N = 16,
  side = N + 1,
  sheet = side * side;
type Link = {
  a: number;
  b: number;
  length: number;
  alpha: number;
  lambda: number;
  kind: "warp" | "weft" | "shear" | "seam";
};
type Bend = { a: number; b: number; c: number };
type Sample = { i: number; u: number; v: number; face: number };
const temp = new V();
export class PanelCloth {
  readonly folds = new FoldContacts(side, side, 2, 0.0026);
  readonly points: V[] = [];
  readonly rest: V[] = [];
  readonly links: Link[] = [];
  readonly bends: Bend[] = [];
  readonly loads = new Float64Array(sheet * 2);
  readonly displacement: V[] = [];
  private last: V[] = [];
  private weight = new Float64Array(sheet * 2);
  private target?: { index: number; delta: V };
  private streams: ReturnType<PanelCloth["bind"]>[] = [];
  readonly bounds = new Box3();
  private size = new V();
  private bottom: number;
  private mouth: number;
  private acceleration = new V();
  private grabbed = new V();
  readonly meshes: Mesh[];
  constructor(meshes: Mesh[], mouth?: number) {
    this.meshes = meshes;
    for (const mesh of meshes) this.bounds.expandByObject(mesh, true);
    this.size = this.bounds.getSize(new V());
    if (Math.min(this.size.x, this.size.y) < 1e-5) throw new Error("Panel needs a nonzero pattern width and height");
    this.bottom = this.bounds.min.y;
    this.mouth = mouth ?? this.bounds.max.y;
    const link = (a: number, b: number, kind: Link["kind"], alpha: number) =>
      this.links.push({ a, b, kind, length: this.rest[a].distanceTo(this.rest[b]), alpha, lambda: 0 });
    for (let k = 0; k < 2; k++)
      for (let j = 0; j <= N; j++)
        for (let i = 0; i <= N; i++) {
          const p = this.bounds.min.clone().add(new V(i / N, j / N, k).multiply(this.size));
          const idx = this.rest.length;
          this.points.push(p.clone());
          this.last.push(p.clone());
          this.rest.push(p);
          this.displacement.push(new V());
          // Bottom hem on the ground. Upper strap junctions and the zipper
          // rail are kinematic. Side binding is stiffer than the panel centre.
          const hem = i === 0 || i === N;
          this.weight[idx] = j === 0 || (j === N && (mouth === undefined || i < 3 || i > N - 3)) ? 0 : hem ? 0.36 : 1;
          if (i) link(idx - 1, idx, "weft", j === N ? 0.025 : 0.2);
          if (j) link(idx - side, idx, "warp", hem ? 0.015 : 0.12);
          if (i && j) {
            link(idx - side - 1, idx, "shear", 0.9);
            link(idx - 1, idx - side, "shear", 0.9);
          }
          if (i >= 2) this.bends.push({ a: idx - 2, b: idx - 1, c: idx });
          if (j >= 2) this.bends.push({ a: idx - side * 2, b: idx - side, c: idx });
          if (k && hem) link(idx - sheet, idx, "seam", 0);
        }
    this.streams = meshes.map((m) => this.bind(m));
  }
  private sample(p: V): Sample {
    const a = this.bounds.min,
      s = this.size;
    const x = N * clamp((p.x - a.x) / s.x),
      y = N * clamp((p.y - a.y) / s.y),
      i = Math.min(N - 1, Math.floor(x)),
      j = Math.min(N - 1, Math.floor(y));
    const t = s.z < 0.0001 ? 1 : clamp(0.5 + 2 * ((p.z - a.z) / s.z - 0.5));
    return { i: i + side * j, u: x - i, v: y - j, face: t * t * (3 - 2 * t) };
  }
  private read(w: Sample, out: V) {
    const { i, u, v, face } = w,
      d = this.displacement;
    out.set(0, 0, 0);
    for (let k = 0; k <= 1; k++) {
      const f = k ? face : 1 - face;
      if (!f) continue;
      const a = i + sheet * k;
      out
        .addScaledVector(d[a], f * (1 - u) * (1 - v))
        .addScaledVector(d[a + 1], f * u * (1 - v))
        .addScaledVector(d[a + side], f * (1 - u) * v)
        .addScaledVector(d[a + side + 1], f * u * v);
    }
    return out;
  }
  offset(p: V, out = new V()) {
    return this.read(this.sample(p), out);
  }
  private nearest(p: V) {
    const w = this.sample(p);
    return w.i + (w.u > 0.5 ? 1 : 0) + (w.v > 0.5 ? side : 0) + (w.face > 0.5 ? sheet : 0);
  }
  load(p: V, grams: number) {
    const i = this.nearest(p);
    for (const j of [i, i + 1, i - 1, i + side, i - side])
      if (Math.floor(j / sheet) === Math.floor(i / sheet) && Math.abs((i % side) - (j % side)) <= 1)
        this.loads[j] += grams * (j === i ? 0.5 : 0.125);
  }
  hold(p: V) {
    const i = this.nearest(p);
    if (!this.weight[i]) return false;
    this.grabbed.copy(p).sub(this.displacement[i]);
    this.target = { index: i, delta: this.displacement[i].clone() };
    return true;
  }
  move(p: V) {
    if (this.target)
      this.target.delta.subVectors(p, this.grabbed).clampLength(0, Math.min(this.size.x, this.size.y) * 0.2);
  }
  release() {
    this.target = undefined;
  }
  get held() {
    return !!this.target;
  }
  step(reaction: V, accel: V, gravity?: V) {
    const { last, points: p, rest, weight: w, target, displacement: d } = this;
    this.acceleration.copy(accel).clampLength(0, 12);
    for (let i = 0; i < p.length; i++) {
      const h = clamp((rest[i].y - this.bottom) / (this.mouth - this.bottom)),
        f = h * h * (3 - 2 * h);
      if (!w[i]) {
        p[i].copy(rest[i]).addScaledVector(reaction, f);
        last[i].copy(p[i]);
        continue;
      }
      const grams = this.loads[i];
      const vel = temp.subVectors(p[i], last[i]).multiplyScalar(0.917).clampLength(0, 0.004);
      last[i].copy(p[i]);
      // The authored drape is the equilibrium under the garment's own
      // weight. Apply only additional loads, distributed at the attachment.
      p[i]
        .add(vel)
        .lerp(rest[i], 0.012)
        .addScaledVector(reaction, 0.012 * f);
      p[i].addScaledVector(this.acceleration, -dt * dt * 0.34 * f);
      const load = dt * dt * Math.min(22, grams / 2.8);
      if (gravity) p[i].addScaledVector(gravity, load);
      else p[i].y -= 9.81 * load;
      p[i].z += dt * dt * Math.min(4, grams / 10) * (i >= sheet ? 1 : -1);
    }
    for (const l of this.links) l.lambda = 0;
    for (let k = 0; k < 5; k++) {
      if (target) {
        const { index: i, delta } = target;
        p[i].add(temp.copy(rest[i]).add(delta).sub(p[i]).clampLength(0, 0.0025));
      }
      // Discrete second derivative of displacement resists bending even
      // at a flat rest angle (a distance-only two-hop spring cannot).
      for (const { a, b, c } of this.bends) {
        temp.copy(p[a]).add(p[c]).addScaledVector(p[b], -2).multiplyScalar(0.022);
        p[a].addScaledVector(temp, -w[a]);
        p[b].addScaledVector(temp, 2 * w[b]);
        p[c].addScaledVector(temp, -w[c]);
      }
      for (let j = 0; j < this.links.length; j++) {
        const l = this.links[k % 2 ? this.links.length - 1 - j : j],
          { a, b, alpha, length } = l;
        if (!w[a] && !w[b]) continue;
        const len = temp.subVectors(p[a], p[b]).length();
        if (len < 1e-8) continue;
        const dl = (length - len - alpha * l.lambda) / (w[a] + w[b] + alpha);
        l.lambda += dl;
        p[a].addScaledVector(temp, (w[a] * dl) / len);
        p[b].addScaledVector(temp, (-w[b] * dl) / len);
      }
      for (let j = 0; j < sheet; j++) {
        const b = j + sheet;
        if (j % side === 0 || j % side === N) {
          temp.subVectors(p[b], rest[b]).add(rest[j]).sub(p[j]).multiplyScalar(0.5);
          p[j].add(temp);
          p[b].sub(temp);
        } else if (p[b].z - p[j].z < this.size.z * 0.4) {
          const dz = (this.size.z * 0.4 - (p[b].z - p[j].z)) * 0.5;
          p[b].z += dz;
          p[j].z -= dz;
        }
      }
    }
    // A triangle on the rest grid can only reach a non-neighbour when
    // the two swept displacements together cover a cell or the panel depth.
    const reach = Math.max(0, (Math.min(this.size.x / N, this.size.y / N, this.size.z) - 0.0026) * 0.49);
    let reachFold = false;
    for (let i = 0; i < p.length; i++)
      if (p[i].distanceToSquared(rest[i]) > reach * reach) {
        reachFold = true;
        break;
      }
    if (reachFold) this.folds.solve(p, last, w);
    for (let i = 0; i < p.length; i++) d[i].subVectors(p[i], rest[i]);
  }
  private bind(mesh: Mesh) {
    const original = mesh.geometry,
      g = original.clone();
    const p = original.attributes.position,
      n = original.attributes.normal;
    const pos = new BufferAttribute(new Float32Array(p.count * 3), 3).setUsage(DynamicDrawUsage);
    const normal = new BufferAttribute(new Float32Array(p.count * 3), 3).setUsage(DynamicDrawUsage);
    const linear = new Matrix3().setFromMatrix4(mesh.matrixWorld),
      inv = linear.clone().invert();
    const toNormal = inv.clone().transpose(),
      fromNormal = linear.clone().transpose();
    const samples = Array.from({ length: p.count }, (_, i) =>
      this.sample(new V().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld)),
    );
    const dir = new V(),
      grad = new V(),
      d = this.displacement,
      s = this.size;
    g.setAttribute("position", pos);
    if (n) g.setAttribute("normal", normal);
    // Keep authored morph channels alive. The displacement is additive in
    // rest coordinates and is never written into the cached asset.
    mesh.geometry = g;
    if (!g.boundingBox) g.computeBoundingBox();
    if (!g.boundingSphere) g.computeBoundingSphere();
    g.boundingBox?.expandByScalar(0.1);
    if (g.boundingSphere) g.boundingSphere.radius += 0.1;
    return {
      update: () => {
        for (let i = 0; i < p.count; i++) {
          const w = samples[i];
          this.read(w, temp).applyMatrix3(inv);
          pos.setXYZ(i, p.getX(i) + temp.x, p.getY(i) + temp.y, p.getZ(i) + temp.z);
          if (!n) continue;
          const a = w.i + (w.face > 0.5 ? sheet : 0);
          dir.fromBufferAttribute(n, i).applyMatrix3(toNormal);
          const dx = (grad.subVectors(d[a + 1], d[a]).dot(dir) * N) / s.x;
          const dy = (grad.subVectors(d[a + side], d[a]).dot(dir) * N) / s.y;
          dir.x -= dx;
          dir.y -= dy;
          dir.applyMatrix3(fromNormal).normalize();
          normal.setXYZ(i, dir.x, dir.y, dir.z);
        }
        pos.needsUpdate = true;
        g.computeBoundingBox();
        g.computeBoundingSphere();
        if (n) normal.needsUpdate = true;
      },
      dispose: () => {
        mesh.geometry = original;
        g.dispose();
      },
    };
  }
  update() {
    for (const stream of this.streams) stream.update();
  }
  dispose() {
    for (const stream of this.streams) stream.dispose();
  }
}
export function panelMeshes(root: import("three").Object3D, isHandle: (o: import("three").Object3D) => boolean) {
  const list: Mesh[] = [];
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || isHandle(o) || (mesh as any).isSkinnedMesh) return;
    for (let n: typeof o | null = o; n && n !== root; n = n.parent)
      if (n.userData.port || n.userData.pivot_mm || n.userData.rigid || /^(pull|slider)$/i.test(n.name)) return;
    if (
      o.userData.flexible === "panel" ||
      [mesh.material]
        .flat()
        .some((m) =>
          /^(?:textile|patent|foil)_(cloth|seam|print|inner|net|trim|piping|web|thread|accent|leather)$|^thread_sewn$|^vinyl_window$|^rubber_(zip|lining)$/i.test(
            m.name,
          ),
        )
    )
      list.push(mesh);
  });
  return list;
}
