import { links, Strand, resolveCords } from "./strands.ts";
// Angular coordinates keep every eyelet on the same rigid carrier. Only
// gravity, contact, the moving support and drag determine the hang angle.
// World metres, +Y up, +Z out. No renderer or DOM dependencies.
import { CylinderGeometry, MeshStandardMaterial, Box3, Matrix4, Mesh, Object3D, Quaternion, Vector3 as V } from "three";
import { fittedMounts, ports, type Mount } from "./hanging.ts";
import { applyWorld } from "./webbing.ts";
import { stepSeconds as dt } from "./ribbon.ts";
import type { PanelCloth } from "./panel.ts";

const x = new V(1, 0, 0),
  y = new V(0, 1, 0),
  z = new V(0, 0, 1);
const zero = new V();
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(n, b));
const mm = (root: Object3D, p: number[]) => new V().fromArray(p).multiplyScalar(0.001).applyMatrix4(root.matrixWorld);
const delta = (pivot: V, at: V, q: Quaternion) =>
  new Matrix4().makeRotationFromQuaternion(q).setPosition(at.clone().sub(pivot.clone().applyQuaternion(q)));

export type LoopPose = {
  version: 1;
  angle: number;
  items: { id: string; rotation: number[]; drop: number[]; strand?: number[] }[];
};

// Recover the actual split ring from its fitted hooks, independent of
// author naming. Don't add a second carrier to a fitted assembly.
export function fittedRing(root: Object3D) {
  const mounts = fittedMounts(root);
  if (mounts.length < 3) return;
  const [a, b, c] = mounts.map((m) => m.anchor);
  const u = b.clone().sub(a),
    v = c.clone().sub(a),
    n = u.clone().cross(v);
  if (n.lengthSq() < 1e-12) return;
  const center = a.clone().add(
    v
      .clone()
      .cross(n)
      .multiplyScalar(u.lengthSq())
      .add(n.clone().cross(u).multiplyScalar(v.lengthSq()))
      .multiplyScalar(0.5 / n.lengthSq()),
  );
  const radius = center.distanceTo(a);
  if (
    radius < 0.004 ||
    radius > 0.045 ||
    Math.abs(n.normalize().z) < 0.9 ||
    mounts.some((m) => Math.abs(m.anchor.distanceTo(center) - radius) > 0.001)
  )
    return;
  return { center, radius };
}
// Choose free wire near the bottom. Never reassign existing hooks or alter
// their transforms to make room. Each stored position survives a reload.
export function nextHook(ring: { center: V; radius: number }, occupied: Mount[]) {
  let best = -Infinity,
    anchor = ring.center.clone();
  for (let j = 0; j < 128; j++) {
    const t = ((j % 2 ? -1 : 1) * Math.ceil(j / 2) * Math.PI) / 72;
    const p = ring.center.clone().add(new V(Math.sin(t), -Math.cos(t), 0).multiplyScalar(ring.radius));
    const gap = Math.min(0.005, ...occupied.map((m) => p.distanceTo(m.anchor)));
    const score = gap - 0.0007 * (1 - Math.cos(t));
    if (score > best) {
      best = score;
      anchor = p;
    }
  }
  return { anchor, rotation: new Quaternion() };
}

// A local conservative front envelope, rasterised from triangles rather
// than vertex bins. Includes broad faces, pockets and raised binding.
function barrier(meshes: Mesh[], anchor: V, cloth?: PanelCloth) {
  const step = 0.004,
    N = 96,
    ox = anchor.x - 0.192,
    oy = anchor.y - 0.28;
  const grid = new Float32Array(N * N).fill(-Infinity);
  const a = new V(),
    b = new V(),
    c = new V(),
    p = new V(),
    off = new V();
  for (const m of meshes) {
    const g = m.geometry,
      v = (i: number, out: V) => m.getVertexPosition(g.index?.getX(i) ?? i, out).applyMatrix4(m.matrixWorld);
    for (let i = 0; i + 2 < (g.index?.count ?? g.attributes.position.count); i += 3) {
      v(i, a);
      v(i + 1, b);
      v(i + 2, c);
      if (Math.max(a.z, b.z, c.z) < anchor.z - 0.055) continue;
      const minX = Math.max(0, Math.floor((Math.min(a.x, b.x, c.x) - ox) / step)),
        maxX = Math.min(N - 1, Math.floor((Math.max(a.x, b.x, c.x) - ox) / step));
      const minY = Math.max(0, Math.floor((Math.min(a.y, b.y, c.y) - oy) / step)),
        maxY = Math.min(N - 1, Math.floor((Math.max(a.y, b.y, c.y) - oy) / step));
      const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
      for (let j = minY; j <= maxY; j++)
        for (let k = minX; k <= maxX; k++) {
          const dx = ox + (k + 0.5) * step - a.x,
            dy = oy + (j + 0.5) * step - a.y;
          const u = (dx * (c.y - a.y) - dy * (c.x - a.x)) / det,
            w = (dy * (b.x - a.x) - dx * (b.y - a.y)) / det;
          const h = u >= 0 && w >= 0 && u + w <= 1 ? a.z + (b.z - a.z) * u + (c.z - a.z) * w : Math.max(a.z, b.z, c.z);
          grid[j * N + k] = Math.max(grid[j * N + k], h);
        }
    }
  }
  // A one-cell dilation and bilinear interpolation retain conservative
  // coverage without a discontinuous contact impulse at texel boundaries.
  const front = grid.slice();
  for (let j = 1; j < N - 1; j++)
    for (let i = 1; i < N - 1; i++) {
      const a = j * N + i;
      front[a] = Math.max(anchor.z - 0.06, grid[a], grid[a - 1], grid[a - N], grid[a - N - 1]);
    }
  // Limit the height gradient across the edge and pocket boundaries.
  // This is an upper cover. An abrupt step at the silhouette can inject
  // energy when a fast-moving corner crosses into the adjacent cell.
  for (const sign of [1, -1])
    for (let a = N + 1; a < N * (N - 1) - 1; a++) {
      const i = sign === 1 ? a : N * N - a - 1;
      front[i] = Math.max(front[i], Math.max(front[i - sign], front[i - sign * N]) - step * 0.28);
    }
  const panelShift = new V();
  let movingLip = false;
  const track = (enabled: boolean) => {
    movingLip = enabled;
    if (enabled) cloth?.offset(anchor, panelShift);
  };
  const sample = (at: V, shift: V) => {
    p.copy(at).sub(shift);
    if (cloth && movingLip) {
      // Horizontal expansion is already in the sampled open envelope.
      p.x = at.x - panelShift.x;
      p.y = at.y - panelShift.y;
    }
    const k = Math.floor((p.x - ox) / step),
      j = Math.floor((p.y - oy) / step);
    if (k < 1 || j < 1 || k >= N - 2 || j >= N - 2) return -Infinity;
    const i = j * N + k,
      u = (p.x - ox) / step - k,
      v = (p.y - oy) / step - j;
    const h = (front[i] * (1 - u) + front[i + 1] * u) * (1 - v) + (front[i + N] * (1 - u) + front[i + N + 1] * u) * v;
    if (!Number.isFinite(h) || !cloth) return h + shift.z;
    // The envelope follows the local panel, not the ring's translation.
    p.z = h;
    return h + cloth.offset(p, off).z;
  };
  return { front, sample, track };
}
const axis = new V(),
  scratch = new V(),
  cross = new V(),
  rot = new Quaternion();
const normal = new V(),
  separation = new V(),
  witness = new V(),
  armA = new V(),
  armB = new V();
class Pendant {
  readonly rotation = new Quaternion();
  readonly last = new Quaternion();
  readonly speed = new V();
  readonly at = new V();
  readonly hook = new V();
  readonly reaction = new V();
  readonly drop = new V();
  readonly previous = new V();
  readonly velocity = new V();
  readonly length: number;
  cord?: Strand;
  cable?: Mesh<CylinderGeometry, MeshStandardMaterial>;

  readonly center = new V();
  readonly axes = [new V(), new V(), new V()];
  readonly half: number[];
  readonly com: V;
  readonly grams: number;
  readonly inertia: number;
  damping: number;
  readonly parts: Object3D[];
  readonly radius: number;
  contact = false;
  readonly m: Mount;
  constructor(m: Mount, loose: boolean) {
    this.m = m;
    this.parts = [m.node, ...(m.hardware ?? [])];
    const box = new Box3();
    let names = "";
    m.node.traverse((n) => {
      const mesh = n as Mesh;
      if (!mesh.isMesh) return;
      const mats = [mesh.material]
        .flat()
        .map((v) => v.name)
        .join(" ");
      names += " " + mats;
      // Exclude the short link at the common pivot from the load hull.
      const part = new Box3().setFromObject(mesh, true);
      if (part.min.y < m.anchor.y - 0.016 || !/metal|steel|nickel|link/i.test(mats)) box.union(part);
    });
    if (box.isEmpty()) box.setFromObject(m.node, true);
    this.com = box.getCenter(new V()).sub(m.anchor);
    const s = box.getSize(new V());
    this.half = s
      .multiplyScalar(0.5)
      .toArray()
      .map((v) => Math.max(0.0006, v + 0.00016));
    this.radius = Math.hypot(...this.half);
    // A packed split ring needs a load-bearing extender. Use the shortest
    // whole 8 mm links that clear the payload diagonal and clasp. No per-id
    // angle, tier or offset. Existing fitted hardware keeps its own length.
    this.length = loose ? 0.008 * Math.ceil((0.016 + this.radius * 1.45) / 0.008) : 0;
    if (this.length) {
      this.cord = new Strand(this.length);
      this.cable = new Mesh(
        new CylinderGeometry(0.00074, 0.00074, 1, 8, links, true),
        new MeshStandardMaterial({ color: 0x73614b, roughness: 0.64, metalness: 0.12 }),
      );
      this.cable.name = "Braided hanger";
      this.cable.raycast = () => {};
      this.cable.userData.rigid = true;
      this.drop.set(0, -this.length, 0);
    }
    const textile = /thread|woven|leather|cloth/.test(names),
      light = /acrylic|resin|wood/.test(names);
    const grams = m.node.userData.mass_g;
    this.grams = clamp(
      Number.isFinite(grams) ? grams : 8 * s.x * s.y * s.z * (textile ? 1.4e5 : light ? 5.5e5 : 1.5e6),
      3,
      38,
    );
    this.inertia = this.grams * (this.com.lengthSq() + this.radius ** 2 / 3);
    this.damping = textile ? 7.6 : light ? 5.8 : 4.9;
  }
  swing(p: V, scale: number) {
    if (!this.length) return;
    this.drop.addScaledVector(p, scale).normalize().multiplyScalar(this.length);
    this.at.copy(this.hook).add(this.drop);
    this.pose();
  }
  free(n: V) {
    if (!this.length) return 0;
    const along = this.drop.dot(n) / this.length;
    return (1 - along * along) / this.grams;
  }
  pose() {
    this.center.copy(this.com).applyQuaternion(this.rotation).add(this.at);
    this.axes[0].copy(x).applyQuaternion(this.rotation);
    this.axes[1].copy(y).applyQuaternion(this.rotation);
    this.axes[2].copy(z).applyQuaternion(this.rotation);
  }
  extent(n: V) {
    return (
      this.half[0] * Math.abs(n.dot(this.axes[0])) +
      this.half[1] * Math.abs(n.dot(this.axes[1])) +
      this.half[2] * Math.abs(n.dot(this.axes[2]))
    );
  }
  turn(v: V, scale: number) {
    const r = v.length();
    if (r < 1e-10) return;
    this.rotation
      .premultiply(rot.setFromAxisAngle(axis.copy(v).multiplyScalar(1 / r), clamp(r * scale, -0.048, 0.048)))
      .normalize();
    this.pose();
  }
}
// SAT minimum separating axis over the two moving body frames and nine
// edge products. Corrections act about each hook with finite inertia.
function contact(a: Pendant, b: Pendant) {
  if (a.center.distanceToSquared(b.center) > (a.radius + b.radius) ** 2) return 0;
  separation.subVectors(b.center, a.center);
  let depth = Infinity;
  for (let i = 0; i < 15; i++) {
    const u =
      i < 3 ? a.axes[i] : i < 6 ? b.axes[i - 3] : cross.crossVectors(a.axes[Math.floor((i - 6) / 3)], b.axes[i % 3]);
    if (i >= 6) {
      if (u.lengthSq() < 1e-10) continue;
      u.normalize();
    }
    const d = separation.dot(u),
      overlap = a.extent(u) + b.extent(u) - Math.abs(d);
    if (overlap <= 0) return 0;
    if (overlap < depth) {
      depth = overlap;
      normal.copy(u).multiplyScalar(d < 0 ? -1 : 1);
    }
  }
  return depth;
}
function resolve(a: Pendant, b: Pendant, depth: number) {
  witness.copy(a.center).lerp(b.center, 0.5);
  // Limit the contact point to the overlap of the two boxes along each
  // tangent. Long and short pieces must not push at empty space.
  for (const body of [a, b])
    for (let i = 0; i < 3; i++) {
      const axis = body.axes[i],
        s = scratch.subVectors(witness, body.center).dot(axis);
      witness.addScaledVector(axis, clamp(s, -body.half[i], body.half[i]) - s);
    }
  armA.subVectors(witness, a.at).cross(normal);
  armB.subVectors(witness, b.at).cross(normal);
  const w = armA.lengthSq() / a.inertia + armB.lengthSq() / b.inertia + a.free(normal) + b.free(normal);
  if (w < 1e-10) return;
  const impulse = (depth * 0.87) / w;
  a.swing(normal, -impulse / a.grams);
  b.swing(normal, impulse / b.grams);
  a.turn(armA, -impulse / a.inertia);
  b.turn(armB, impulse / b.inertia);
}

export function commonLoop(root: Object3D, mounts: Mount[], panel: Mesh[], adapter?: Object3D, cloth?: PanelCloth) {
  const port = ports(root)[0];
  if (!port) return;
  const anchor = port.center,
    touched = new Set<string>(),
    rest = new Map<Object3D, Matrix4>();
  const rings = adapter ? [adapter] : [];
  const items: Pendant[] = [],
    support = new Quaternion(),
    shift = new V(),
    gravity = new V();
  const wall = barrier(panel, anchor, cloth),
    floor = wall.sample;
  // The outer front of an opened gusset can be several centimetres
  // closer to the charms. Cache both poses in the same material frame.
  // Interpolate only the moving cells, once per fixed step. Keep the
  // previous cover in recessed areas so the lining cannot trap a cord.
  // Swivel the actual hanger, including its wire, about the fixed port
  // when the opening presses into it. Probe the full circumference so
  // removing or attaching a charm cannot change this constraint.
  const rim: V[] = [];
  if (adapter) {
    const ring = adapter.children.find((o) => (o as Mesh).geometry?.type === "TorusGeometry") as Mesh | undefined;
    if (ring) {
      const g = ring.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      const radius = g.boundingBox!.max.x;
      for (let i = 0; i < 24; i++) {
        const t = (i * Math.PI) / 12;
        rim.push(ring.localToWorld(new V(radius * Math.cos(t), radius * Math.sin(t), 0)).sub(anchor));
      }
    }
  }
  const tilt = new Quaternion(),
    edge = new V();
  function swingSupport(angle: number) {
    let lift = 0;
    support.setFromAxisAngle(z, angle);
    if (!opened || !rim.length) return;
    for (let pass = 0; pass < 4; pass++) {
      let correction = 0;
      for (const v of rim) {
        edge.copy(v).applyQuaternion(support).add(anchor).add(shift);
        const d = floor(edge, shift) + 0.002 - edge.z;
        if (d > 0) correction = Math.max(correction, d / Math.max(0.012, anchor.y + shift.y - edge.y));
      }
      if (correction < 0.0005) break;
      lift = Math.min(0.5, lift + correction);
      support.setFromAxisAngle(z, angle).premultiply(tilt.setFromAxisAngle(x, -lift));
      if (lift >= 0.5) break;
    }
  }
  const moving: { cell: number; closed: number; growth: number }[] = [];
  let opened = 0;
  function captureOpening() {
    const full = barrier(panel, anchor, cloth).front;
    for (let cell = 0; cell < full.length; cell++) {
      const closed = wall.front[cell],
        growth = full[cell] - closed;
      if (Number.isFinite(growth) && growth > 0) moving.push({ cell, closed, growth });
    }
  }
  function opening(value: number) {
    if (opened === value) return;
    opened = value;
    const mix = value * value * (3 - 2 * value);
    for (const { cell, closed, growth } of moving) wall.front[cell] = closed + mix * growth;
  }
  root.traverse((n) => {
    const p = n.userData.pivot_mm;
    if (Array.isArray(p) && !mounts.some((m) => n === m.node) && mm(root, p).distanceTo(anchor) < 0.00025)
      rings.push(n);
  });
  function remember(n: Object3D) {
    n.updateWorldMatrix(true, false);
    rest.set(n, n.matrixWorld.clone());
  }
  for (const n of [port.node, ...rings]) remember(n);
  function anchorBody(i: Pendant) {
    i.hook.copy(i.m.anchor).sub(anchor).applyQuaternion(support).add(anchor).add(shift);
    i.at.copy(i.hook).add(i.drop);
    i.pose();
  }
  function panelDepth(b: Pendant) {
    let d = 0;
    // Support of oriented proxy against the panel, sampled on both broad
    // faces and edges. Use the deepest witness for the projection.
    for (let h = -1; h <= 1; h += 2)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++) {
          scratch
            .copy(b.center)
            .addScaledVector(b.axes[0], b.half[0] * k)
            .addScaledVector(b.axes[1], b.half[1] * j)
            .addScaledVector(b.axes[2], b.half[2] * h);
          const overlap = floor(scratch, shift) + 0.0006 - scratch.z;
          if (overlap > d) {
            witness.copy(scratch);
            d = overlap;
          }
        }
    return d;
  }
  function attach(m: Mount) {
    if (items.some((i) => i.m.id === m.id)) return;
    const item = new Pendant(m, !root.getObjectById(m.node.id));
    if (item.cable) root.add(item.cable);
    item.parts.forEach(remember);
    anchorBody(item);
    // Seat just the incoming clasp. Search for the lowest-energy clear
    // approach instead of repositioning the mounted neighbours.
    let score = Infinity;
    const best = new Quaternion(),
      bestDrop = item.drop.clone();
    for (let i = 0; i < (item.length ? 480 : 180); i++) {
      const t = 2.399963 * i,
        tilt = (item.length ? 0.068 : 0.11) * Math.sqrt(i);
      rot.setFromAxisAngle(axis.set(-Math.abs(Math.sin(t)), 0, Math.cos(t)), tilt);
      if (item.length) {
        item.drop.set(0, -item.length, 0).applyQuaternion(rot);
        item.at.copy(item.hook).add(item.drop);
        item.rotation.setFromAxisAngle(y, Math.sin(t * 3) * 0.55);
      } else item.rotation.copy(rot);
      item.pose();
      let violation = panelDepth(item);
      for (const b of items) violation += contact(item, b);
      const cost = violation * 120 + tilt * tilt * 0.005;
      if (cost < score) {
        score = cost;
        best.copy(item.rotation);
        bestDrop.copy(item.drop);
      }
      if (violation === 0) break;
    }
    item.rotation.copy(best);
    item.drop.copy(bestDrop);
    anchorBody(item);
    items.push(item);
  }
  function detach(id: string) {
    if (held?.item.m.id === id) held = undefined;
    const i = items.findIndex((b) => b.m.id === id);
    if (i < 0) return;
    for (const n of items[i].parts) {
      applyWorld(n, rest.get(n)!.clone());
      rest.delete(n);
    }
    if (held?.item === items[i]) held = undefined;
    releaseCable(items[i]);
    items.splice(i, 1);
  }
  function releaseCable(b: Pendant) {
    if (!b.cable) return;
    b.cable.removeFromParent();
    b.cable.geometry.dispose();
    b.cable.material.dispose();
  }
  for (const m of mounts) attach(m);
  let angle = 0,
    speed = 0;
  // A compliant grip applies force at the suspended mass. It never bypasses
  // the fixed hook length, the common support or the collision iterations.
  let held: { item: Pendant; start: V; goal: V } | undefined;
  const hand = new V();
  function step(acceleration: V, offset = zero, localGravity?: V) {
    if (!items.length) return;
    shift.copy(offset);
    gravity.copy(acceleration).clampLength(0, 18).negate();
    if (localGravity) gravity.add(localGravity);
    else gravity.y -= 9.81;
    speed += dt * (-155 * angle - 10 * speed + gravity.x * 14);
    angle = clamp(angle + speed * dt, -0.32, 0.32);
    wall.track(opened > 0);
    swingSupport(angle);
    for (const b of items) {
      b.last.copy(b.rotation);
      b.contact = false;
      b.previous.copy(b.drop);
      if (held?.item === b) {
        hand.subVectors(held.goal, b.center).multiplyScalar(860).clampLength(0, 38);
        if (b.length) b.velocity.multiplyScalar(0.81).addScaledVector(hand, dt);
        b.speed
          .multiplyScalar(0.84)
          .addScaledVector(armA.subVectors(b.center, b.at).cross(hand), (dt * b.grams) / b.inertia);
      }
      if (b.length) {
        b.velocity
          .addScaledVector(gravity, dt)
          .multiplyScalar(Math.exp(-dt * b.damping))
          .clampLength(0, 1.1);
        b.swing(b.velocity, dt);
      }
      const lever = scratch.copy(b.com).applyQuaternion(b.rotation);
      b.speed.addScaledVector(lever.cross(gravity), (dt * b.grams) / b.inertia);
      b.speed.y -= b.rotation.y * Math.sign(b.rotation.w) * dt * 17;
      b.speed.multiplyScalar(Math.exp(-dt * b.damping)).clampLength(0, 13);
      b.turn(b.speed, dt);
      anchorBody(b);
    }
    resolveCords(items, gravity, dt, floor, shift);
    // Drive the end constraint before solving rigid contacts. Velocity is
    // reconstructed below from the projected pose, so this transmits load
    // even when contact is only between cords.
    for (const b of items)
      if (b.reaction.lengthSq() > 0) {
        b.swing(b.reaction.clampLength(0, 0.001), dt * Math.min(12, 48 / b.grams));
      }
    for (let pass = 0; pass < 32; pass++) {
      let peak = 0;
      for (let i = 0; i < items.length; i++) {
        const a = items[pass % 2 ? items.length - 1 - i : i];
        for (let j = 0; j < i; j++) {
          const b = items[pass % 2 ? items.length - 1 - j : j],
            d = contact(a, b);
          if (!d) continue;
          peak = Math.max(peak, d);
          if (d > 0.000005) touched.add([a.m.id, b.m.id].sort().join(" ↔ "));
          a.contact = b.contact = true;
          resolve(a, b, d);
        }
        const d = panelDepth(a);
        if (d > 0) {
          peak = Math.max(peak, d);
          a.contact = true;
          const arm = armA.subVectors(witness, a.at).cross(z);
          const r = d / Math.max(0.00014, arm.lengthSq() + a.inertia * a.free(z));
          a.swing(z, (r * a.inertia) / a.grams);
          a.turn(arm, r);
        }
      }
      if (peak < 0.00001 || (pass >= 11 && peak < 0.00018)) break;
    }
    for (const b of items) {
      rot.copy(b.rotation).multiply(b.last.invert());
      if (b.length) {
        const cap = b.velocity.length() + 0.045;
        b.velocity
          .subVectors(b.drop, b.previous)
          .multiplyScalar(1 / dt)
          .clampLength(0, cap);
        if (b.contact) b.velocity.multiplyScalar(0.93);
        if (b.velocity.length() < 0.002) b.velocity.set(0, 0, 0);
      }
      if (b.cord) {
        b.cord.endpoints(b.hook, b.at);
        b.cord.clearCloth(floor, shift);
      }
      const free = b.speed.length();
      b.speed
        .set(rot.x, rot.y, rot.z)
        .multiplyScalar((Math.sign(rot.w) * 2) / dt)
        .clampLength(0, Math.min(12, free + 0.3));
      // Dry friction at a loaded clasp removes residual sliding. Do not
      // turn repeated positional corrections into sources of kinetic energy.
      if (b.contact) b.speed.multiplyScalar(0.85);
      if (b.speed.length() < 0.032) b.speed.set(0, 0, 0);
    }
  }
  function set(n: Object3D, t: Matrix4) {
    applyWorld(n, t.multiply(rest.get(n)!));
  }
  function update(offset: V) {
    shift.copy(offset);
    set(port.node, new Matrix4().makeTranslation(offset.x, offset.y, offset.z));
    for (const n of rings) set(n, delta(anchor, anchor.clone().add(offset), support));
    for (const b of items) {
      anchorBody(b);
      if (b.cable) {
        b.cord!.endpoints(b.hook, b.at);
        b.cord!.write(b.cable.geometry);
        applyWorld(b.cable, new Matrix4());
      }
      const move = delta(b.m.anchor, b.at, b.rotation);
      for (const n of b.parts) set(n, move.clone());
    }
  }
  return {
    anchor,
    rest,
    touched,
    rings,
    items,
    attach,
    detach,
    captureOpening,
    opening,
    step,
    update,
    hold(id: string) {
      const item = items.find((i) => i.m.id === id);
      if (!item) return false;
      held = { item, start: item.center.clone(), goal: item.center.clone() };
      return true;
    },
    move(delta: V) {
      if (held) held.goal.copy(delta).clampLength(0, 0.14).add(held.start);
    },
    release() {
      held = undefined;
    },
    shared: { rotation: () => support },
    snapshot(): LoopPose {
      return {
        version: 1,
        angle,
        items: items.map((b) => ({
          id: b.m.id,
          rotation: b.rotation.toArray(),
          drop: b.drop.toArray(),
          strand: b.cord?.snapshot(),
        })),
      };
    },
    restore(saved?: LoopPose) {
      if (
        saved?.version !== 1 ||
        !Number.isFinite(saved.angle) ||
        Math.abs(saved.angle) > 0.32 ||
        !Array.isArray(saved.items) ||
        saved.items.length !== items.length
      )
        return false;
      const valid = (a: unknown, n: number): a is number[] =>
        Array.isArray(a) && a.length === n && a.every(Number.isFinite);
      // Validate the complete pose before changing any body. A different
      // clasp length or missing actor invalidates the contact configuration.
      if (
        !items.every((b, i) => {
          const s = saved.items[i];
          return (
            s?.id === b.m.id &&
            valid(s.rotation, 4) &&
            Math.abs(Math.hypot(...s.rotation) - 1) < 1e-6 &&
            valid(s.drop, 3) &&
            Math.abs(Math.hypot(...s.drop) - b.length) < 1e-6
          );
        })
      )
        return false;
      speed = 0;
      swingSupport((angle = saved.angle));
      items.forEach((b, i) => {
        b.rotation.fromArray(saved.items[i].rotation).normalize();
        b.drop.fromArray(saved.items[i].drop);
        anchorBody(b);
        b.cord?.restore(saved.items[i].strand, b.hook, b.at);
        b.speed.set(0, 0, 0);
        b.velocity.set(0, 0, 0);
      });
      update(shift);
      return true;
    },
    get grams() {
      return items.reduce((n, b) => n + b.grams, 0);
    },
    penetration() {
      let pair = 0,
        bag = 0;
      for (let i = 0; i < items.length; i++) {
        bag = Math.max(bag, panelDepth(items[i]));
        for (let j = 0; j < i; j++) pair = Math.max(pair, contact(items[i], items[j]));
      }
      return { pair, bag };
    },
    flick(id: string, strength = 1) {
      const b = items.find((b) => b.m.id === id);
      if (b?.length) b.velocity.addScaledVector(scratch.set(0.49, 0, 0.22), strength);
      if (b) b.speed.addScaledVector(new V(-5.5, 1.2, 10.5), strength).clampLength(0, 12);
    },
    dispose() {
      for (const b of items) releaseCable(b);
      for (const [n, m] of rest) applyWorld(n, m.clone());
      rest.clear();
      items.length = 0;
    },
  };
}
