// A carry primitive may contain two handles, several cords, buckles and
// binding stitches. Construction order disambiguates crossing strands.
import { Vector3 as V, Mesh, Quaternion, Object3D, Box3 } from "three";
import { part, patches, spine, position, type Pattern, finish } from "./pattern.ts";
import { Ribbon } from "./ribbon.ts";

export function bindHarness({ pieces, web, body }: Pattern) {
  const box = new Box3().setFromObject(body, true);
  const H = box.max.y - box.min.y;
  // Side cords can run nearly the full height of the shell. Fit a
  // rounded side wall to horizontal slices of the actual pattern.
  const cx = (box.min.x + box.max.x) / 2,
    half = (box.max.x - box.min.x) * 0.5;
  const sections = Array.from({ length: 24 }, () => new Box3());
  const bin = (y: number) => Math.max(0, Math.min(23, Math.floor((24 * (y - box.min.y)) / H)));
  for (let i = 0; i < body.geometry.attributes.position.count; i++) {
    const p = position(body, i);
    sections[bin(p.y)].expandByPoint(p);
  }
  function guide(strip: Ribbon, path: V[]) {
    const sign = Math.sign(path[0].x - cx);
    if (!sign || path.some((p) => sign * (p.x - cx) < half * 0.12) || Math.abs(path[0].y - path.at(-1)!.y) < H * 0.45)
      return;
    strip.outerSide = sign;
    strip.contact = (at: V, rest: V) => {
      if (at.y >= box.max.y || at.y < box.min.y) return;
      const b = sections[bin(at.y)];
      if (b.isEmpty()) return;
      const radius = strip.halfWidth;
      const z = Math.abs(at.z - (b.min.z + b.max.z) * 0.5) / ((b.max.z - b.min.z) * 0.5 + 1.5 * radius);
      if (z >= 1) return;
      const edge = (sign > 0 ? b.max.x - cx : cx - b.min.x) + radius;
      const limit = Math.min(sign * (rest.x - cx), edge * Math.sqrt(Math.sqrt(1 - z ** 4)));
      if (sign * (at.x - cx) < limit) at.x = cx + sign * limit;
    };
  }
  const belts = patches(web)
    .filter((g) => g.rows >= 32)
    .flatMap((g) => {
      const curve = spine(web, g);
      const extent = new Box3().setFromPoints(curve).getSize(new V());
      if (extent.length() < Math.max(0.06, H * 0.21) || curve[0].distanceTo(curve.at(-1)!) < 0.025) return [];
      const n = Math.min(48, Math.ceil(g.rows / 3));
      const path = Array.from({ length: n + 1 }, (_, i) => curve[Math.round((i * (g.rows - 1)) / n)]);
      if (path.some((p, i) => i > 0 && p.distanceTo(path[i - 1]) < 0.0001)) return [];
      const samples = Array.from({ length: g.rows * g.cols }, (_, i) => position(web, g.start + i));
      const radius = Math.max(0.002, curve[g.rows >> 1].distanceTo(samples[(g.rows >> 1) * g.cols]));
      const strip = new Ribbon(path, samples, { span: Math.max(0.045, extent.y, 0.34 * extent.x), width: radius });
      guide(strip, path);
      return [{ g, path, strip, n, priority: Math.max(...path.map((p) => p.y)) }];
    })
    .sort((a, b) => b.priority - a.priority);
  if (!belts.length) return;
  const strips = belts.map((b) => b.strip),
    strip = strips[0];
  const meshes = pieces.filter((m) => part(m) === "carry");
  const reaction = new V(),
    acceleration = new V();
  const q = new V(),
    dir = new V(),
    r = new Quaternion(),
    norm = new V(),
    c = new V();
  const streams = meshes.map((m) => {
    const orig = m.geometry,
      g = orig.clone(),
      p = orig.attributes.position,
      a = g.attributes.position;
    const n = g.attributes.normal,
      N = orig.attributes.normal;
    const world = m.matrixWorld,
      inv = world.clone().invert(),
      turn = m.getWorldQuaternion(new Quaternion()),
      back = turn.clone().invert();
    const samples = Array.from({ length: p.count }, (_, i) => {
      const at = position(m, i);
      let best = Infinity,
        which = belts[0],
        k = 0,
        t = 0;
      const own = m === web ? belts.find((b) => i >= b.g.start && i < b.g.start + b.g.cols * b.g.rows) : undefined;
      if (own) {
        const section = Math.floor((i - own.g.start) / own.g.cols);
        const f = (section * own.n) / (own.g.rows - 1);
        k = Math.min(own.n - 1, Math.floor(f));
        t = f - k;
        which = own;
      } else {
        for (const b of belts) {
          for (let j = 0; j < b.n; j++) {
            const l = b.path[j];
            dir.subVectors(b.path[j + 1], l);
            const f = Math.min(1, Math.max(0, dir.dot(q.subVectors(at, l)) / dir.lengthSq()));
            const d = q.copy(l).addScaledVector(dir, f).distanceToSquared(at);
            if (d < best) {
              best = d;
              which = b;
              k = j;
              t = f;
            }
          }
        }
        if (best > Math.max(0.016, which.strip.halfWidth * 1.8) ** 2) return { at };
      }
      return { at, k, t, strip: which.strip, rel: at.clone().sub(q.copy(which.path[k]).lerp(which.path[k + 1], t)) };
    });
    m.geometry = g;
    g.computeBoundingBox();
    g.computeBoundingSphere();

    return {
      update() {
        for (let i = 0; i < p.count; i++) {
          const s = samples[i];
          if (s.strip) {
            const k = s.k!,
              t = s.t!,
              b = s.strip;
            r.copy(b.turns[k]).slerp(b.turns[k + 1], t);
            c.copy(b.centers[k]).lerp(b.centers[k + 1], t);
            q.copy(s.rel!).applyQuaternion(r).add(c);
            if (n) {
              norm.fromBufferAttribute(N, i).applyQuaternion(turn).applyQuaternion(r).applyQuaternion(back);
              n.setXYZ(i, norm.x, norm.y, norm.z);
            }
          } else q.copy(s.at);
          q.addScaledVector(reaction, Math.min(1, Math.max(0, (s.at.y - box.min.y) / H))).applyMatrix4(inv);
          a.setXYZ(i, q.x, q.y, q.z);
        }
        a.needsUpdate = true;
        g.computeBoundingBox();
        g.computeBoundingSphere();
        if (n) n.needsUpdate = true;
      },
      dispose() {
        m.geometry = orig;
        g.dispose();
      },
    };
  });
  const isHandle = (o: Object3D) => meshes.includes(o as Mesh);
  const nearest = (p: V) => {
    let best = Infinity,
      selected = strip;
    for (const b of strips) {
      const d = b.points[b.nearest(p)].distanceToSquared(p);
      if (d < best) {
        best = d;
        selected = b;
      }
    }
    return selected;
  };
  return {
    strip,
    strips,
    isHandle,
    body: meshes,
    main: web,
    nearest,
    // Only the three fibres at each end follow the moving seam.
    // The span still solves gravity, flexion and the hand constraint.
    sew(t: number, shift: (p: V, offset: V, t: number) => V) {
      for (const { strip, path } of belts) {
        for (const row of [0, strip.rows - 1]) {
          const offset = shift(path[row], q.setScalar(0), t);
          for (let k = 3 * row; k < 3 * row + 3; k++) strip.points[k].copy(strip.rest[k]).add(offset);
        }
      }
    },
    reaction,
    acceleration,
    update() {
      for (const s of strips) s.frames();
      for (const stream of streams) stream.update();
    },
    step(gravity?: V) {
      reaction.setScalar(0);
      acceleration.setScalar(0);
      for (const b of strips) {
        b.step(gravity);
        reaction.add(b.reaction);
        acceleration.add(b.acceleration);
      }
    },
    dispose() {
      for (const stream of streams) stream.dispose();
    },
  };
}
