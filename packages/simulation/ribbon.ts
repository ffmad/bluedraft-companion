import {standardResponse,validResponse,type Response} from "./loadStudy.ts";
import { FoldContacts } from "./folds.ts";
// SI, Y up. A thin strip with inextensible hems, cross fibres and shear links.
// Constraint impulses are accumulated inside a fixed substep (XPBD). The
// preformed webbing resists creasing more strongly than twisting.
import { Vector3 as V, Box3, CatmullRomCurve3, Quaternion, Matrix4 } from "three";
export const stepSeconds = 1 / 120;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
type Link = { a: number; b: number; length: number; alpha: number; lambda: number };
type Grab = { i: number; offset: V; delta: V };
export function sectionCurve(points: V[], n = 32) {
  const box = new Box3().setFromPoints(points),
    c = box.getCenter(new V()),
    s = box.getSize(new V());
  if (s.y < 0.045 || s.x < s.y * 0.3 || s.x > s.y * 2.8 || s.z > Math.max(s.x, s.y) * 0.65) return;
  const buckets = Array.from({ length: n + 1 }, () => new Box3());
  for (const p of points) {
    const a = Math.atan2((p.y - box.min.y) / s.y, (2 * (c.x - p.x)) / s.x);
    buckets[Math.round((a * n) / Math.PI)].expandByPoint(p);
  }
  if (buckets.some((b) => b.isEmpty())) return;
  const path = buckets.map((b) => b.getCenter(new V()));
  if (path[0].y > box.min.y + 0.18 * s.y || path[n].y > box.min.y + 0.18 * s.y || path[n / 2].y < c.y + 0.23 * s.y)
    return;
  path[0].y = path[n].y = box.min.y;
  // Remove tessellation noise without smoothing the sewn end coordinates.
  for (let j = 0; j < 2; j++) {
    const before = path.map((v) => v.clone());
    for (let i = 1; i < n; i++) path[i].lerp(before[i - 1].add(before[i + 1]).multiplyScalar(0.5), 0.35);
  }
  return new CatmullRomCurve3(path).getSpacedPoints(n);
}
function tangent(centers: V[], i: number) {
  return centers[Math.min(i + 1, centers.length - 1)]
    .clone()
    .sub(centers[Math.max(i - 1, 0)])
    .normalize();
}
function frame(a: V, b: V) {
  const z = new V().crossVectors(a, b).normalize();
  return new Quaternion()
    .setFromRotationMatrix(new Matrix4().makeBasis(a, z.clone().cross(a).normalize(), z))
    .normalize();
}
export class Ribbon {
  readonly folds: FoldContacts;
  private response:Response={...standardResponse};
  getResponse(){return {...this.response}}
  setResponse(response:Response){
    if(!validResponse(response))throw Error("Invalid webbing response");
    this.response={...response};
  }
  private invMass: Float64Array;
  readonly rest: V[] = [];
  readonly points: V[] = [];
  readonly centers: V[] = [];
  readonly turns: Quaternion[] = [];
  private bases: Quaternion[] = [];
  private previous: V[] = [];
  private links: Link[] = [];
  readonly load: number[] = [];
  private grab?: Grab;
  readonly rows: number;
  readonly span: number;
  readonly halfWidth: number;
  readonly floor: number;
  outerSide = 0;
  contact?: (point: V, rest: V) => void;
  readonly reaction = new V();
  readonly acceleration = new V();
  private readonly speed = new V();
  constructor(path: V[], web: V[], authored?: { span: number; width: number }) {
    this.rows = path.length;
    const n = path.length - 1;
    this.span = authored?.span ?? path[Math.floor(n / 2)].y - (path[0].y + path[n].y) / 2;
    this.floor = authored ? Math.min(...path.map((p) => p.y)) : Math.max(path[0].y, path[n].y);
    const radii: number[] = [];
    let last = new V(0, 0, 1);
    const widthDirs = path.map((p, i) => {
      const t = tangent(path, i);
      const samples = web
        .filter(
          (v) =>
            v.distanceToSquared(p) < (0.2 * this.span) ** 2 && Math.abs(v.clone().sub(p).dot(t)) < this.span * 0.039,
        )
        .map((v) => v.clone().sub(p).projectOnPlane(t));
      // Principal transverse direction of the actual material, including twist.
      let b = last.clone().projectOnPlane(t).normalize();
      for (let j = 0; j < 5; j++) {
        const dir = new V();
        for (const v of samples) dir.addScaledVector(v, v.dot(b));
        if (dir.lengthSq() > 1e-16) b = dir.normalize();
      }
      if (last.dot(b) < 0) b.negate();
      last = b;
      radii.push(samples.reduce((r, v) => Math.max(r, Math.abs(b.dot(v))), 0));
      return b;
    });
    this.halfWidth =
      authored?.width ?? clamp(radii.sort((a, b) => a - b)[Math.floor(n / 2)], this.span * 0.025, this.span * 0.115);
    const edge = (a: number, b: number, c: number) =>
      this.links.push({ a, b, length: this.rest[a].distanceTo(this.rest[b]), lambda: 0, alpha: c / stepSeconds ** 2 });
    path.forEach((p, i) => {
      const across = widthDirs[i];
      this.centers.push(p.clone());
      this.turns.push(new Quaternion());
      this.bases.push(frame(tangent(path, i), across).invert());
      for (let j = 0; j < 3; j++) {
        const q = p.clone().addScaledVector(across, (j - 1) * this.halfWidth);
        const k = this.rest.length;
        this.rest.push(q);
        this.points.push(q.clone());
        this.previous.push(q.clone());
        this.load.push(1);
        if (j) edge(k - 1, k, 2e-8);
        if (j === 2) edge(k - 2, k, 2e-8);
        if (i) edge(k - 3, k, 3e-8);
        if (i && j) {
          edge(k - 4, k, 5e-6);
          edge(k - 3, k - 1, 5e-6);
        }
        if (i > 1) edge(k - 6, k, 2e-5);
        if (i > 2) edge(k - 9, k, 3e-5);
        if (i > 3) edge(k - 12, k, 7e-5);
      }
    });
    this.folds = new FoldContacts(3, this.points.length / 3, 1, 0.002);
    this.invMass = new Float64Array(this.points.length);
  }
  nearest(p: V) {
    let idx = 0,
      best = Infinity;
    for (let j = 0; j < this.points.length; j++) {
      const r = this.points[j].distanceToSquared(p);
      if (r < best) {
        idx = j;
        best = r;
      }
    }
    return idx;
  }
  hold(p: V) {
    const i = clamp(this.nearest(p), 6, this.points.length - 7);
    this.grab = { i, offset: this.points[i].clone().sub(p), delta: this.points[i].clone().sub(this.rest[i]) };
  }
  move(p: V) {
    const g = this.grab;
    if (g)
      g.delta
        .copy(p)
        .add(g.offset)
        .sub(this.rest[g.i])
        .clampLength(0, this.span * 0.76);
  }
  release() {
    this.grab = undefined;
  }
  get held() {
    return !!this.grab;
  }
  private weights(i: number) {
    return i < 3 || i >= this.points.length - 3 ? 0 : 1 / this.load[i];
  }
  // The shoulder web pulls the upper panel in proportion to tension at the grip.
  step(gravity?: V) {
    const h = stepSeconds,
      n = this.points.length,
      g = this.grab;
    const d = new V(),
      v = new V(),
      temp = new V();
    const k = g ? 0.32 + 0.2 * Math.abs(0.5 - g.i / n) : 0;
    this.acceleration
      .copy(g ? g.delta : temp)
      .multiplyScalar(k * 0.49)
      .sub(this.reaction)
      .multiplyScalar(310)
      .addScaledVector(this.speed, -13)
      .clampLength(0, 17);
    this.speed.addScaledVector(this.acceleration, h);
    this.reaction.addScaledVector(this.speed, h);
    for (let i = 3; i < n - 3; i++) {
      const p = this.points[i];
      v.copy(p)
        .sub(this.previous[i])
        .multiplyScalar(this.response.retention)
        .clampLength(0, h * 2.7);
      this.previous[i].copy(p);
      // Shape memory of a broad, reinforced band. Gravity still acts on each mass.
      d.copy(this.rest[i])
        .sub(p)
        .multiplyScalar((this.response.returnRate * h * h) / this.load[i]);
      if (gravity) d.addScaledVector(gravity, h * h);
      else d.y -= 9.81 * h * h;
      p.add(v).add(d);
    }
    for (const e of this.links) e.lambda = 0;
    const target = g && this.rest[g.i].clone().add(g.delta);
    for (let pass = 0; pass < 20; pass++) {
      if (g && target && pass < 9) {
        const row = Math.floor(g.i / 3);
        const hand = d.copy(target).sub(this.points[g.i]).clampLength(0, 0.009).multiplyScalar(0.24);
        for (let j = -1; j <= 1; j++)
          for (let col = 0; col < 3; col++) {
            this.points[(row + j) * 3 + col].addScaledVector(hand, (j === 0 ? 1 : 0.55) * (col === g.i % 3 ? 1 : 0.76));
          }
      }
      // A flexural moment spread across adjacent sections resists local kinks.
      for (let i = 3; i < n - 3; i++) {
        const j = pass % 2 ? n - i - 1 : i;
        const a = this.points[j - 3],
          b = this.points[j],
          c = this.points[j + 3];
        d.copy(a)
          .add(c)
          .addScaledVector(b, -2)
          .sub(this.rest[j - 3])
          .sub(this.rest[j + 3])
          .addScaledVector(this.rest[j], 2)
          .multiplyScalar(0.08);
        if (j >= 6) a.sub(d);
        if (j < n - 6) c.sub(d);
        b.addScaledVector(d, 2);
      }
      for (let i = 0; i < this.links.length; i++) {
        const e = this.links[pass % 2 ? this.links.length - i - 1 : i],
          a = this.points[e.a],
          b = this.points[e.b],
          wa = this.weights(e.a),
          wb = this.weights(e.b);
        d.copy(b).sub(a);
        const l = d.length();
        if (l < 1e-10 || !(wa + wb)) continue;
        const impulse = (e.length - l - e.alpha * e.lambda) / (wa + wb + e.alpha);
        e.lambda += impulse;
        a.addScaledVector(d, (-wa * impulse) / l);
        b.addScaledVector(d, (wb * impulse) / l);
      }
      if (pass === 12 || pass === 19) {
        if (pass === 12) for (let i = 0; i < n; i++) this.invMass[i] = this.weights(i);
        this.folds.solve(this.points, this.previous, this.invMass);
      }
      // Under a sharp pull a short section near the seam can stay
      // stretched even when most of the mesh has converged. Reproject
      // just the three longitudinal fibres, alternating the sewn ends.
      const iterations = pass === 19 ? 24 : 1;
      for (let round = 0; round < iterations; round++) {
        let strain = 0;
        for (let i = 3; i < n - 3; i++)
          this.points[i].y = Math.max(this.points[i].y, Math.min(this.rest[i].y, this.floor + this.halfWidth * 0.7));
        for (let i = 3; i < n; i++) {
          const j = (pass + round) % 2 ? i : n + 2 - i;
          const a = this.points[j - 3],
            b = this.points[j],
            wa = this.weights(j - 3),
            wb = this.weights(j);
          d.copy(b).sub(a);
          const length = d.length(),
            original = this.rest[j - 3].distanceTo(this.rest[j]);
          if (length < 1e-8 || original < 1e-8) continue;
          const impulse = (length - original) / (length * (wa + wb));
          a.addScaledVector(d, wa * impulse);
          b.addScaledVector(d, -wb * impulse);
          strain = Math.max(strain, Math.abs(length / original - 1));
        }
        // Resolve against the bag during projection so neighbour sections
        // receive the contact displacement and keep their length.
        if (this.contact) for (let i = 3; i < n - 3; i++) this.contact(this.points[i], this.rest[i]);
        if (strain < 0.035) break;
      }
    }
  }
  frames() {
    this.centers.forEach((v, i) =>
      v
        .copy(this.points[i * 3 + 1])
        .multiplyScalar(0.5)
        .addScaledVector(this.points[i * 3], 0.25)
        .addScaledVector(this.points[i * 3 + 2], 0.25),
    );
    this.turns.forEach((q, i) => {
      const t = tangent(this.centers, i),
        b = this.points[i * 3 + 2].clone().sub(this.points[i * 3]);
      if (b.cross(t).lengthSq() > 1e-12)
        q.copy(frame(t, b.copy(this.points[i * 3 + 2]).sub(this.points[i * 3])))
          .multiply(this.bases[i])
          .normalize();
    });
  }
}
