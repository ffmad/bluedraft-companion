import * as T from "three";
import { MarchingCubes } from "three/addons/objects/MarchingCubes.js";
import type { Room, Body } from "./world.ts";
import { delta } from "./world.ts";
import { solve } from "./kernel.ts";
export type Effect = "Cord" | "Fabric" | "Cushion" | "Water";
const V = T.Vector3;
// A local material study attached to a real object. This intentionally leaves source geometry intact.
export class Effects {
  private data: Float64Array;
  private object: T.Mesh;
  private anchor: { i: number; p: T.Vector3 }[] = [];
  private obstacles: T.Mesh[] = [];
  private radius: number;
  private count: number;
  kind: Effect;
  private body: Body;
  constructor(kind: Effect, room: Room, body: Body, scene: T.Scene) {
    this.kind = kind;
    this.body = body;
    const box = body.box.clone().applyMatrix4(delta(body)),
      size = box.getSize(new V());
    const span = T.MathUtils.clamp(Math.max(size.x, size.y, size.z) * 0.68, 0.085, 1.2);
    const center = box.getCenter(new V()).setY(box.max.y);
    const points: T.Vector3[] = [],
      links: number[] = [],
      idx: number[] = [];
    const edge = (i: number, j: number, k = 1) => links.push(i, j, points[i].distanceTo(points[j]) * k);
    const pin = (i: number) =>
      this.anchor.push({ i, p: points[i].clone().applyMatrix4(delta(body).invert()) });
    const fluid = kind === "Water",
      rope = kind === "Cord",
      cloth = kind === "Fabric",
      s = span / (cloth ? 12 : 9);
    const radius = (this.radius = fluid ? span * 0.028 : rope ? span * 0.014 : s * 0.14);
    const pick = (side: number) => {
      const want = center.clone().add(new V(side * size.x * 0.42, 0, size.z * 0.45));
      let distance = Infinity;
      const near = center.clone(),
        v = new V();
      for (const { mesh } of body.members) {
        const a = mesh.geometry.getAttribute("position");
        for (let i = 0; i < a.count; i++) {
          v.fromBufferAttribute(a, i).applyMatrix4(mesh.matrixWorld);
          const d = v.distanceToSquared(want);
          if (d < distance) {
            distance = d;
            near.copy(v);
          }
        }
      }
      return near;
    };
    const ends = rope || cloth ? [pick(-1), pick(1)] : [];
    if (rope) {
      for (let i = 0; i <= 32; i++) {
        const t = i / 32,
          p = ends[0].clone().lerp(ends[1], t);
        p.z += span * 0.28 * Math.sin(t * Math.PI);
        points.push(p);
        if (i) edge(i, i - 1, 1.15);
        if (i >= 2) edge(i, i - 2, 1.07);
      }
      pin(0);
      pin(32);
    } else if (fluid) {
      for (let i = 0; i < 216; i++) {
        const q = new V((i % 6) - 2.5, (Math.floor(i / 6) % 6) + 2, Math.floor(i / 36) - 2.5);
        points.push(
          q
            .multiplyScalar(radius * 2.02)
            .add(center)
            .add(new V(0, 0.37 * span, 0)),
        );
      }
    } else {
      const n = cloth ? 13 : 9,
        layers = cloth ? 1 : 3;
      for (let l = 0; l < layers; l++)
        for (let y = 0; y < n; y++)
          for (let x = 0; x < n; x++) {
            const i = points.length;
            const offset = new V(
              (x - (n - 1) / 2) * s,
              span * (cloth ? 0.38 : 0.28) + l * s,
              (y - (n - 1) / 2) * s,
            );
            if (cloth) {
              const p = ends[0].clone().lerp(ends[1], x / (n - 1));
              p.z += y * s;
              p.y += Math.sin((y / (n - 1)) * Math.PI) * s;
              points.push(p);
            } else points.push(center.clone().add(offset));
            if (x) edge(i, i - 1);
            if (y) edge(i, i - n);
            if (x > 1) edge(i, i - 2);
            if (y > 1) edge(i, i - 2 * n);
            if (x && y) {
              edge(i, i - n - 1);
              edge(i - 1, i - n);
              if (l === layers - 1) idx.push(i - n - 1, i - 1, i, i - n - 1, i, i - n);
              if (!cloth && !l) idx.push(i - n - 1, i, i - 1, i - n - 1, i - n, i);
            }
            if (l) {
              const j = i - n * n;
              edge(i, j);
              if (x) edge(i, j - 1);
              if (y) edge(i, j - n);
              if (x && y) edge(i, j - n - 1);
              if (x && (y === 0 || y === n - 1)) idx.push(i - 1, i, j, j, j - 1, i - 1);
              if (y && (x === 0 || x === n - 1)) idx.push(i - n, i, j, j, j - n, i - n);
            }
          }
      if (cloth) {
        pin(0);
        pin(n - 1);
      }
    }
    const n = (this.count = points.length);
    this.obstacles = [body, ...room.bodies.filter((b) => b !== body)]
      .flatMap((b) => b.members.map((m) => m.mesh))
      .slice(0, 128);
    this.data = new Float64Array([
      n,
      links.length / 3,
      this.obstacles.length,
      1 / 120,
      radius,
      room.floor,
      kind === "Cushion" ? 0.00009 : 0.000001,
      fluid ? 1 : 0,
      0,
      ...points.flatMap((p, i) => [
        ...p.toArray(),
        ...p.toArray(),
        this.anchor.some((a) => a.i === i) ? 0 : 1,
      ]),
      ...links,
      ...Array(this.obstacles.length * 6).fill(0),
    ]);
    const mat = new T.MeshStandardMaterial({
      side: T.DoubleSide,
      color: fluid ? 0x259bee : cloth ? 0x4579cf : rope ? 0xe45332 : 0xeaa981,
      roughness: fluid ? 0.11 : 0.62,
      metalness: fluid ? 0.17 : 0.02,
    });
    if (fluid) {
      mat.transparent = true;
      mat.opacity = 0.82;
      mat.side = T.FrontSide;
      this.object = new MarchingCubes(42, mat, false, false, 24000);
    } else if (rope)
      this.object = new T.Mesh(
        new T.TubeGeometry(new T.CatmullRomCurve3(points), 64, radius, 8, false),
        mat,
      );
    else {
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.BufferAttribute(new Float32Array(n * 3), 3));
      g.setIndex(idx);
      this.object = new T.Mesh(g, mat);
    }
    this.object.frustumCulled = false;
    scene.add(this.object);
    this.render();
  }
  step(wind: number) {
    const a = this.data;
    a[8] = wind;
    const xf = delta(this.body);
    for (const { i, p } of this.anchor)
      p.clone()
        .applyMatrix4(xf)
        .toArray(a, 9 + i * 7);
    for (const [i, m] of this.obstacles.entries()) {
      const bb = m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld);
      const offset = a.length - (this.obstacles.length - i) * 6;
      bb.min.toArray(a, offset);
      bb.max.toArray(a, offset + 3);
    }
    solve(2, a);
  }
  render() {
    const obj = this.object,
      g = obj.geometry,
      points = Array.from({ length: this.count }, (_, i) => new V().fromArray(this.data, 9 + i * 7));
    if (obj instanceof MarchingCubes) {
      // Reconstruct one continuous surface from the simulated density.
      const box = new T.Box3().setFromPoints(points),
        size = box.getSize(new V());
      const span = Math.max(size.x, size.y, size.z) + this.radius * 10;
      box.getCenter(obj.position);
      obj.scale.setScalar(span / 2);
      const subtract = 20,
        strength = (obj.isolation + subtract) * Math.pow(Math.max((1.13 * this.radius) / span, 0.023), 2);
      obj.reset();
      for (const p of points) {
        const x = p.sub(obj.position).divideScalar(span).addScalar(0.5);
        obj.addBall(x.x, x.y, x.z, strength, subtract);
      }
      obj.update();
    } else if (this.kind === "Cord") {
      const tube = new T.TubeGeometry(new T.CatmullRomCurve3(points), 64, this.radius, 8, false);
      for (const name of ["position", "normal"]) {
        g.attributes[name].array.set(tube.attributes[name].array);
        g.attributes[name].needsUpdate = true;
      }
      tube.dispose();
    } else {
      points.forEach((p, i) => g.attributes.position.setXYZ(i, p.x, p.y, p.z));
      g.attributes.position.needsUpdate = true;
      g.computeVertexNormals();
    }
  }
  dispose() {
    this.object.removeFromParent();
    this.object.geometry.dispose();
    for (const m of [this.object.material].flat()) m.dispose();
  }
}
