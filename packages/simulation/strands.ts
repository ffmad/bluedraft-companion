// A braided extender retains its measured suspension length at the payload.
// Internal material points carry slack, bending and Coulomb-limited slip.
import { CylinderGeometry, Vector3 as V } from "three";
export const links = 5;
const diameter = 0.00148;
const u = new V(),
  v = new V(),
  w = new V(),
  normal = new V(),
  old = new V(),
  delta = new V(),
  drag = new V();
const limit = (n: number) => Math.min(1, Math.max(0, n));
const points = () => Array.from({ length: links + 1 }, () => new V());
type Suspended = {
  hook: V;
  at: V;
  cord?: Strand;
  center: V;
  axes: V[];
  half: number[];
  radius: number;
  grams: number;
  velocity: V;
  contact: boolean;
  reaction: V;
};
export class Strand {
  readonly p = points();
  readonly last = points();
  readonly transfer = new V();
  contacts = 0;
  initialized = false;
  readonly length: number;
  constructor(length: number) {
    this.length = length;
  }
  endpoints(h: V, t: V) {
    if (!this.initialized) {
      for (let i = 0; i <= links; i++) this.last[i].copy(this.p[i].copy(h).lerp(t, i / links));
      this.initialized = true;
    }
    this.p[0].copy(h);
    this.p[links].copy(t);
  }
  begin(h: V, t: V, g: V, dt: number) {
    this.last[0].copy(this.p[0]);
    this.last[links].copy(this.p[links]);
    this.endpoints(h, t);
    this.transfer.setScalar(0);
    this.contacts = 0;
    for (let i = 1; i < links; i++) {
      const q = this.p[i];
      delta.subVectors(q, this.last[i]).multiplyScalar(0.78).clampLength(0, 0.004);
      this.last[i].copy(q);
      q.add(delta).addScaledVector(g, dt * dt * 0.36);
    }
  }
  project(pass: number) {
    for (let j = 0; j < links; j++) {
      const i = pass % 2 ? links - 1 - j : j;
      const a = this.p[i],
        b = this.p[i + 1],
        len = delta.subVectors(b, a).length();
      if (len < 1e-8) continue;
      const d = len - (this.length * 1.024) / links;
      delta.multiplyScalar(((d / len) * (d > 0 ? 1 : 0.22)) / (i === 0 || i === links - 1 ? 1 : 2));
      if (i) a.add(delta);
      if (i < links - 1) b.sub(delta);
    }
    for (let i = 1; i < links; i++) {
      delta
        .copy(this.p[i - 1])
        .add(this.p[i + 1])
        .multiplyScalar(0.5);
      this.p[i].lerp(delta, 0.12);
    }
  }
  cross(b: Strand) {
    const a = this;
    for (let i = 0; i < links; i++) {
      const p = a.p[i],
        q = a.p[i + 1];
      u.subVectors(q, p);
      const aa = u.lengthSq();
      if (aa < 1e-12) continue;
      for (let j = 0; j < links; j++) {
        const r = b.p[j],
          s = b.p[j + 1];
        if (
          Math.min(p.y, q.y) > Math.max(r.y, s.y) + 0.004 ||
          Math.max(p.y, q.y) < Math.min(r.y, s.y) - 0.004 ||
          Math.min(p.x, q.x) > Math.max(r.x, s.x) + 0.004 ||
          Math.max(p.x, q.x) < Math.min(r.x, s.x) - 0.004 ||
          Math.min(p.z, q.z) > Math.max(r.z, s.z) + 0.004 ||
          Math.max(p.z, q.z) < Math.min(r.z, s.z) - 0.004
        )
          continue;
        v.subVectors(s, r);
        w.subVectors(p, r);
        const bb = v.lengthSq(),
          ab = u.dot(v),
          aw = u.dot(w),
          bw = v.dot(w),
          det = aa * bb - ab * ab;
        if (bb < 1e-12) continue;
        let l = det > 1e-20 ? limit((ab * bw - bb * aw) / det) : 0;
        const m = limit((l * ab + bw) / bb);
        l = limit((m * ab - aw) / aa);
        // The shared eyelet is a pivot, not an infinite contact force.
        if (i + l < 0.27 || j + m < 0.27) continue;
        delta.copy(w).addScaledVector(u, l).addScaledVector(v, -m);
        if (delta.lengthSq() > 0.004 ** 2) continue;
        old
          .copy(a.last[i])
          .lerp(a.last[i + 1], l)
          .addScaledVector(b.last[j], m - 1)
          .addScaledVector(b.last[j + 1], -m);
        normal.crossVectors(u, v);
        if (normal.lengthSq() > 1e-17 && l > 0.001 && l < 0.999 && m > 0.001 && m < 0.999) {
          normal.normalize();
          if (normal.dot(old) < 0) normal.negate();
        } else {
          normal.copy(delta);
          if (normal.lengthSq() < 1e-16) normal.copy(old);
          if (normal.lengthSq() < 1e-16) normal.set(0, 0, 1);
          normal.normalize();
        }
        const depth = diameter - normal.dot(delta);
        if (depth <= 0) continue;
        const a0 = i ? 1 - l : 0,
          a1 = i + 1 === links ? 0 : l,
          b0 = j ? 1 - m : 0,
          b1 = j + 1 === links ? 0 : m;
        const mass = a0 * a0 + a1 * a1 + b0 * b0 + b1 * b1;
        if (mass < 0.03) continue;
        drag
          .subVectors(old, delta)
          .projectOnPlane(normal)
          .clampLength(0, 0.56 * depth)
          .addScaledVector(normal, depth)
          .divideScalar(mass)
          .clampLength(0, 0.0015);
        p.addScaledVector(drag, a0);
        q.addScaledVector(drag, a1);
        r.addScaledVector(drag, -b0);
        s.addScaledVector(drag, -b1);
        a.transfer.addScaledVector(drag, (i + l) / links);
        b.transfer.addScaledVector(drag, -(j + m) / links);
        a.contacts++;
        b.contacts++;
      }
    }
  }
  payload(b: Suspended) {
    for (let i = 1; i < links; i++) {
      const p = this.p[i];
      if (p.distanceToSquared(b.center) > (b.radius + 0.001) ** 2) continue;
      delta.subVectors(p, b.center);
      let depth = Infinity,
        k = 0,
        sign = 1;
      for (let j = 0; j < 3; j++) {
        const d = delta.dot(b.axes[j]),
          pen = b.half[j] + diameter * 0.5 - Math.abs(d);
        if (pen < depth) {
          depth = pen;
          k = j;
          sign = Math.sign(d) || 1;
        }
      }
      if (depth > 0) {
        const push = sign * Math.min(depth, 0.001);
        p.addScaledVector(b.axes[k], push);
        this.transfer.addScaledVector(b.axes[k], (push * i) / links);
        b.reaction.addScaledVector(b.axes[k], (-push * i) / links);
        this.contacts++;
      }
    }
  }
  // A fold can peak between two centreline particles. Probe the span
  // after the rigid payload solves and lift its free ends proportionally.
  clearCloth(floor: (p: V, offset: V) => number, offset: V) {
    for (let i = 0; i < links; i++) {
      const a = this.p[i],
        b = this.p[i + 1];
      const samples = Math.max(3, Math.ceil(a.distanceTo(b) / 0.0025));
      for (let j = 0; j <= samples; j++) {
        const t = j / samples;
        delta.copy(a).lerp(b, t);
        const depth = floor(delta, offset) + diameter * 0.95 - delta.z;
        if (!(depth > 0)) continue;
        const left = i ? 1 - t : 0,
          right = i + 1 < links ? t : 0;
        const move = Math.min(0.004, depth / Math.max(0.08, left * left + right * right));
        a.z += move * left;
        b.z += move * right;
      }
    }
  }
  snapshot() {
    return this.p.slice(1, links).flatMap((v) => v.toArray());
  }
  restore(saved: number[] | undefined, h: V, t: V) {
    this.initialized = false;
    this.endpoints(h, t);
    if (!Array.isArray(saved) || saved.length !== (links - 1) * 3 || !saved.every(Number.isFinite)) return;
    for (let i = 1; i < links; i++)
      if (delta.fromArray(saved, (i - 1) * 3).distanceTo(this.p[i]) > this.length * 0.6) return;
    for (let i = 1; i < links; i++) this.last[i].copy(this.p[i].fromArray(saved, (i - 1) * 3));
  }
  // Eight vertices plus the wrap vertex, per ring in the open cylinder.
  write(geo: CylinderGeometry) {
    const attr = geo.attributes.position;
    u.set(1, 0, 0);
    for (let i = 0; i <= links; i++) {
      const p = this.p[i];
      normal.subVectors(this.p[Math.min(links, i + 1)], this.p[Math.max(0, i - 1)]).normalize();
      u.projectOnPlane(normal);
      if (u.lengthSq() < 0.01) u.set(0, 0, 1).projectOnPlane(normal);
      u.normalize();
      v.crossVectors(normal, u);
      for (let k = 0; k <= 8; k++) {
        const t = k * Math.PI * 0.25;
        delta
          .copy(p)
          .addScaledVector(u, Math.sin(t) * diameter * 0.5)
          .addScaledVector(v, Math.cos(t) * diameter * 0.5);
        attr.setXYZ(i * 9 + k, delta.x, delta.y, delta.z);
      }
    }
    attr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }
}
export function resolveCords(
  items: Suspended[],
  gravity: V,
  dt: number,
  floor: (p: V, offset: V) => number,
  offset: V,
) {
  for (const a of items) {
    a.reaction.setScalar(0);
    a.cord?.begin(a.hook, a.at, gravity, dt);
  }
  for (let pass = 0; pass < 4; pass++) {
    for (const a of items) a.cord?.project(pass);
    for (let i = 0; i < items.length; i++) {
      const a = items[i],
        c = a.cord;
      if (!c) continue;
      for (let j = 0; j < items.length; j++) {
        if (j === i) continue;
        const other = items[j];
        if (j < i && other.cord) c.cross(other.cord);
        c.payload(other);
      }
    }
    for (const a of items)
      if (a.cord)
        for (let i = 1; i < links; i++) {
          const p = a.cord.p[i];
          p.z = Math.max(p.z, floor(p, offset) + diameter * 0.65);
        }
  }
  for (const a of items)
    if (a.cord?.contacts) {
      a.reaction.add(a.cord.transfer);
      a.contact = true;
    }
}
