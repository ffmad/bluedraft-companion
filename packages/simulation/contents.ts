// Local inertial frame in metres, Y up. The stitched pocket owns a finite
// usable volume. The opening admits one item at a time in its narrow pose.
import { Box3, Matrix4, Object3D, Quaternion, Vector3 as V } from "three";
import type { BagMotion } from "./tilt.ts";
import { applyWorld } from "./webbing.ts";
export type Interior = { opening: V; front: boolean; halfSpan: number; clearance: number; floor?: number; box: Box3 };
export type StoredItem = { id: string; at: number[]; yaw: number };
type Actor = { id: string; node: Object3D; size: V };
type Body = {
  a: Actor;
  center: V;
  scale: V;
  rest: Matrix4;
  visible: boolean;
  mass: number;
  half: V;
  shape: V;
  p: V;
  v: V;
  yaw: number;
  spin: number;
  entry: V;
  time: number;
  out: boolean;
  turn: Quaternion;
  entryTurn: Quaternion;
  throat?: { origin: V; outlet: V; length: number; distance: number; speed: number; startTurn: Quaternion };
};
type Airborne = {
  body: Body;
  velocity: V;
  position: V;
  rotation: Quaternion;
  flat: Quaternion;
  age: number;
  bounce: number;
  radius: number;
  height: number;
  done: boolean;
};
export type Landing = { id: string; matrix: Matrix4 };
const X = new V(1, 0, 0),
  Y = new V(0, 1, 0),
  axes = ["x", "y", "z"] as const,
  ease = (t: number) => t * t * (3 - 2 * t);
const timeIn = 0.84;
const clearance = 0.00065;
function bounds(b: Body) {
  const c = Math.abs(Math.cos(b.yaw)),
    s = Math.abs(Math.sin(b.yaw));
  b.half.set(c * b.shape.x + s * b.shape.z, b.shape.y, c * b.shape.z + s * b.shape.x);
}
function constrain(b: Body, box: Box3, dt: number) {
  for (const k of axes) {
    const low = box.min[k] + b.half[k] + 1e-8,
      high = box.max[k] - b.half[k] - 1e-8;
    if (b.p[k] >= low && b.p[k] <= high) continue;
    const sign = b.p[k] < low ? 1 : -1;
    b.p[k] = sign === 1 ? low : high;
    if (b.v[k] * sign < 0) {
      const strength = Math.abs(b.v[k]);
      b.v[k] *= strength > 0.14 ? -0.24 : 0;
      if (k === "y") {
        const friction = Math.max(0, 1 - (4.1 * dt) / Math.max(0.0001, Math.hypot(b.v.x, b.v.z)));
        b.v.x *= friction;
        b.v.z *= friction;
        b.spin *= Math.exp(-dt * 8);
      } else b.spin += (k === "x" ? b.v.z : -b.v.x) * sign * strength * 2;
    }
  }
}
function separate(a: Body, b: Body) {
  let depth = Infinity;
  let axis: "x" | "y" | "z" = "x";
  for (const k of axes) {
    const gap = a.half[k] + b.half[k] - Math.abs(a.p[k] - b.p[k]);
    if (gap <= 0) return;
    if (gap < depth) {
      depth = gap;
      axis = k;
    }
  }
  const s = a.p[axis] < b.p[axis] ? -1 : 1,
    w = b.mass / (a.mass + b.mass);
  a.p[axis] += s * w * depth;
  b.p[axis] -= s * (1 - w) * depth;
  const delta = s * (b.v[axis] - a.v[axis]);
  if (delta > 0) {
    a.v[axis] += 1.13 * s * w * delta;
    b.v[axis] -= 1.13 * s * (1 - w) * delta;
    for (const k of axes)
      if (k !== axis) {
        const f = (b.v[k] - a.v[k]) * 0.16;
        a.v[k] += f * w;
        b.v[k] -= f * (1 - w);
      }
  }
}
export function interior(body: Box3, seam?: { lip: V; front: boolean; half: number; gap: number }): Interior {
  const size = body.getSize(new V()),
    mid = body.getCenter(new V()),
    front = !!seam?.front;
  const opening = seam?.lip.clone() || new V(mid.x, body.max.y, mid.z);
  if (!front) opening.z = mid.z;
  const width = Math.min(size.x * 0.34, (seam?.half ?? size.x * 0.5) * 0.76);
  const d = size.z * (front ? 0.34 : 0.365);
  const box = new Box3(
    new V(mid.x - width, body.min.y + size.y * 0.13, mid.z - d),
    new V(mid.x + width, opening.y - size.y * 0.09, mid.z + d),
  );
  return {
    opening,
    front,
    floor: body.min.y,
    halfSpan: width,
    clearance: seam ? seam.gap * (front ? 1.06 : 1.64) : size.z * 0.78,
    box,
  };
}
export class Pocket {
  readonly bodies: Body[] = [];
  readonly free: Airborne[] = [];
  private readonly landings: Landing[] = [];
  private obstacles: { id: string; position: V; radius: number }[] = [];
  get releasing() {
    return this.free.length > 0 || this.bodies.some((b) => b.throat);
  }
  drainLandings() {
    return this.landings.splice(0);
  }
  forgetLanding(id: string) {
    this.obstacles = this.obstacles.filter((o) => o.id !== id);
  }

  readonly space: Interior;
  readonly reduced: boolean;
  constructor(space: Interior, reduced = false) {
    this.space = space;
    this.reduced = reduced;
  }
  private make(a: Actor): Body | undefined {
    a.node.updateWorldMatrix(true, true);
    const scale = a.node.getWorldScale(new V());
    const box = new Box3().setFromObject(a.node, true);
    if (box.isEmpty()) return;
    const center = a.node.worldToLocal(box.getCenter(new V()));
    const dims = a.size.clone().multiply(scale);
    if (!dims.toArray().every((n) => n > 0 && Number.isFinite(n))) return;
    const { box: well, clearance: aperture, halfSpan, front } = this.space;
    const capacity = well.getSize(new V());
    // Lay flat for a horizontal zipper. A tall object can pass through a
    // shallow slot edge-first, then slide down against the back lining.
    const options = [
      { shape: new V(dims.x, dims.z, dims.y), flat: true, side: false },
      { shape: dims.clone(), flat: false, side: false },
      { shape: new V(dims.y, dims.z, dims.x), flat: true, side: true },
      { shape: new V(dims.y, dims.x, dims.z), flat: false, side: true },
    ];
    const fit = options.find(
      (o) =>
        (front || !o.flat) &&
        o.shape.x < 2 * halfSpan &&
        dims.z + 0.001 <= aperture &&
        axes.every((k) => o.shape[k] + 0.002 <= capacity[k]),
    );
    if (!fit) return;
    const { shape, flat, side } = fit;
    const roll = new Quaternion().setFromAxisAngle(new V(0, 0, 1), side ? Math.PI / 2 : 0);
    const entryTurn = new Quaternion().setFromAxisAngle(X, front ? -Math.PI / 2 : 0).multiply(roll);
    const mass = Math.min(160, Math.max(4, dims.x * dims.y * dims.z * 440000));
    shape.multiplyScalar(0.5).addScalar(clearance);
    return {
      a,
      center,
      scale,
      rest: a.node.matrixWorld.clone(),
      visible: a.node.visible,
      mass,
      shape,
      half: shape.clone(),
      p: new V(),
      v: new V(),
      yaw: 0,
      spin: 0,
      entry: new V(),
      time: 0,
      out: false,
      turn: new Quaternion().setFromAxisAngle(X, flat ? -Math.PI / 2 : 0).multiply(roll),
      entryTurn,
    };
  }
  private slot(b: Body) {
    const { box, opening } = this.space;
    const top = box.max.y - b.half.y;
    const s = b.half.x * 2 + 0.001;
    for (let i = 0; i < 50; i++) {
      const x = opening.x + Math.ceil(i / 2) * (i % 2 === 0 ? 1 : -1) * s;
      if (x - b.half.x < box.min.x || x + b.half.x > box.max.x) continue;
      const free = this.bodies.every(
        (o) => o.out || Math.abs(x - o.p.x) >= o.half.x + b.half.x || top - b.half.y >= o.p.y + o.half.y + 0.002,
      );
      if (free) return new V(x, top, box.getCenter(new V()).z);
    }
  }
  check(a: Actor) {
    if (this.bodies.some((b) => b.time > 0)) return "Wait for the last piece to clear the opening.";
    const b = this.make(a);
    if (!b) return "This piece is too large for the opening or lining.";
    return this.slot(b) ? "" : "No free space at the opening. Take something out first.";
  }
  put(a: Actor, from?: Matrix4) {
    const b = this.make(a);
    if (this.busy || !b || this.bodies.some((o) => o.a.id === a.id)) return false;
    const p = this.slot(b);
    if (!p) return false;
    b.p.copy(p);
    b.entry.copy(b.center).applyMatrix4(from || b.rest);
    b.time = this.reduced ? 0 : timeIn;
    this.forgetLanding(a.id);
    this.bodies.push(b);
    return true;
  }
  take(id: string, exit: Matrix4) {
    const b = this.bodies.find((o) => o.a.id === id);
    if (!b || b.out || this.busy) return false;
    b.rest.copy(exit);
    b.entry.copy(b.center).applyMatrix4(exit);
    b.time = this.reduced ? 0 : timeIn;
    b.out = true;
    if (this.reduced) this.remove(b);
    return true;
  }
  get busy() {
    return this.releasing || this.bodies.some((o) => o.time > 0);
  }
  private remove(b: Body) {
    b.a.node.visible = b.visible;
    applyWorld(b.a.node, b.rest.clone());
    this.bodies.splice(this.bodies.indexOf(b), 1);
  }
  dispose() {
    for (const f of this.free) {
      applyWorld(f.body.a.node, f.body.rest.clone());
      f.body.a.node.visible = f.body.visible;
    }
    this.free.length = 0;
    this.obstacles.length = 0;
    this.landings.length = 0;
    while (this.bodies.length) this.remove(this.bodies[0]);
  }
  snapshot(): StoredItem[] {
    return this.bodies.filter((b) => !b.out).map((b) => ({ id: b.a.id, at: b.p.toArray(), yaw: b.yaw }));
  }
  restore(actors: Actor[], items: StoredItem[]) {
    if (!Array.isArray(items)) return;
    for (const it of items) {
      const a = actors.find((o) => o.id === it?.id);
      if (!a || this.bodies.some((b) => b.a === a)) continue;
      const b = this.make(a);
      if (!b) continue;
      b.p.copy(this.space.box.getCenter(new V()));
      if (Array.isArray(it.at) && it.at.length === 3 && it.at.every(Number.isFinite)) b.p.fromArray(it.at);
      if (Number.isFinite(it.yaw) && Math.abs(it.yaw) <= Math.PI) b.yaw = it.yaw;
      bounds(b);
      if (!axes.every((k) => b.half[k] * 2 <= this.space.box.max[k] - this.space.box.min[k])) {
        b.yaw = 0;
        bounds(b);
      }
      constrain(b, this.space.box, 0);
      this.bodies.push(b);
    }
    // A new session may follow an edit, an attachment change, or a reload.
    // Rebuild ground contacts from the actual loose scene poses.
    this.obstacles = [];
    for (const a of actors) {
      if (this.bodies.some((b) => b.a.id === a.id) || !a.node.visible) continue;
      a.node.updateWorldMatrix(true, true);
      const box = new Box3().setFromObject(a.node, true);
      if (box.isEmpty() || Math.abs(box.min.y - (this.space.floor ?? 0)) > 0.004) continue;
      const size = box.getSize(new V());
      this.obstacles.push({ id: a.id, position: box.getCenter(new V()), radius: Math.hypot(size.x, size.z) / 2 });
    }
  }
  // The lining narrows into a short throat at the lip. A single body can
  // occupy this path. Inverting a closed bag never enters it.
  private enter(b: Body) {
    const { opening, front, halfSpan, clearance } = this.space;
    const dims = b.a.size.clone().multiply(b.scale);
    const span = b.shape.x;
    if (dims.z + 0.001 > clearance || span >= halfSpan) return;
    // At the closed ends of a slit the clearance tends to zero.
    const room = Math.max(
      0,
      Math.min(halfSpan - span, halfSpan * Math.sqrt(Math.max(0, 1 - (dims.z + 0.001) / clearance)) - span),
    );
    const outlet = opening.clone();
    outlet.x += Math.max(-room, Math.min(room, b.p.x - opening.x));
    if (front) outlet.z += dims.y * 0.5 + 0.004;
    else outlet.y += b.half.y + 0.004;
    const length = Math.max(0.001, b.p.distanceTo(outlet));
    b.throat = {
      origin: b.p.clone(),
      outlet,
      length,
      distance: 0,
      speed: Math.max(0, b.v.y),
      startTurn: new Quaternion().setFromAxisAngle(Y, b.yaw).multiply(b.turn),
    };
  }
  private slide(b: Body, dt: number, accel: V, motion: BagMotion) {
    const t = b.throat!;
    const force = motion.gravity.clone().sub(accel);
    const slope = this.space.front ? 0.65 * force.y + 0.65 * force.z : force.y;
    t.speed = Math.max(-1.6, Math.min(1.75, (t.speed + dt * slope) * 0.994));
    t.distance += dt * t.speed;
    if (t.distance <= 0 && t.speed < 0) {
      b.p.copy(t.origin);
      b.v.set(0, t.speed, 0);
      b.throat = undefined;
      return;
    }
    const f = Math.min(1, Math.max(0, t.distance / t.length));
    b.p.lerpVectors(t.origin, t.outlet, f);
    if (f < 1) return;
    // Transform the release pose and its instantaneous frame velocity once.
    // After this point gravity is in the studio frame, even if the bag moves.
    const position = b.p.clone().applyMatrix4(motion.matrix);
    const velocity = position
      .clone()
      .sub(b.p.clone().applyMatrix4(motion.previous))
      .divideScalar(dt)
      .clampLength(0, 0.68);
    const dir = new V(0, this.space.front ? 0.28 : 1, this.space.front ? 1 : 0)
      .normalize()
      .applyQuaternion(motion.orientation);
    velocity.addScaledVector(dir, t.speed);
    velocity.x = Math.max(-0.65, Math.min(0.65, velocity.x));
    const rotation = motion.orientation.clone().multiply(b.entryTurn);
    const dims = b.a.size.clone().multiply(b.scale);
    // Rest on the broad face, keeping some of the incoming spin.
    const flat = new Quaternion()
      .setFromAxisAngle(Y, b.yaw + b.spin * 0.12)
      .multiply(new Quaternion().setFromAxisAngle(X, -Math.PI * 0.5));
    const radius = Math.hypot(dims.x, dims.y) * 0.5;
    this.free.push({
      body: b,
      position,
      velocity,
      rotation,
      flat,
      radius,
      height: dims.z * 0.5,
      age: 0,
      bounce: 0,
      done: false,
    });
    b.a.node.visible = true;
    this.bodies.splice(this.bodies.indexOf(b), 1);
  }
  private fall(dt: number) {
    for (const f of this.free) {
      if (f.done) continue;
      const { velocity: v, position: p } = f;
      f.age += dt;
      v.y -= 9.81 * dt;
      p.addScaledVector(v, dt);
      const floor = this.space.floor ?? 0;
      f.rotation.slerp(f.flat, 1 - Math.exp(-dt * (f.bounce ? 33 : 8)));
      const support = f.height + Math.min(1, Math.sin(f.rotation.angleTo(f.flat))) * f.radius;
      if (p.y <= floor + support) {
        p.y = floor + support;
        if (v.y < -0.24) {
          v.y *= -0.24;
          f.bounce++;
        } else v.y = 0;
        const friction = Math.max(0, 1 - (dt * 6) / Math.max(0.00001, Math.hypot(v.x, v.z)));
        v.x *= friction;
        v.z *= friction;
      }
    }
    // Separate falling and landed pieces so several exits cannot collapse
    // into one selectable actor. Settled poses are stationary obstacles.
    for (let pass = 0; pass < 4; pass++)
      for (const f of this.free) {
        if (f.done) continue;
        const repel = (p: V, r: number, w: number) => {
          const delta = f.position.clone().sub(p);
          if (Math.abs(delta.y) > r + f.radius) return;
          delta.y = 0;
          const d = delta.length(),
            depth = f.radius + r + 0.004 - d;
          if (depth <= 0) return;
          if (d < 1e-7) delta.set(1, 0, 0);
          else delta.divideScalar(d);
          f.position.addScaledVector(delta, depth * w);
          f.velocity.addScaledVector(delta, -1.17 * Math.min(0, f.velocity.dot(delta)));
        };
        for (const g of this.free) if (g !== f) repel(g.position, g.radius, g.done ? 1 : 0.5);
        for (const g of this.obstacles) repel(g.position, g.radius, 1);
      }
    for (const f of this.free) {
      if (f.done) continue;
      if (f.position.y <= (this.space.floor ?? 0) + f.height + 0.0002 && f.velocity.length() < 0.016) {
        f.rotation.copy(f.flat);
        f.position.y = (this.space.floor ?? 0) + f.height;
        f.done = true;
      }
      const b = f.body;
      const world = new Matrix4()
        .compose(f.position, f.rotation, b.scale)
        .multiply(new Matrix4().makeTranslation(-b.center.x, -b.center.y, -b.center.z));
      applyWorld(b.a.node, world);
      if (f.done) this.landings.push({ id: b.a.id, matrix: world });
    }
    for (let i = this.free.length - 1; i >= 0; i--) {
      const f = this.free[i];
      if (f.done) {
        this.obstacles.push({ id: f.body.a.id, position: f.position, radius: f.radius });
        this.free.splice(i, 1);
      }
    }
  }
  step(dt: number, acceleration: V, progress: number, motion?: BagMotion) {
    if (this.free.length) this.fall(dt);
    if (!this.bodies.length) return;
    const { box } = this.space;
    let occupied = this.bodies.some((b) => b.throat);
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const b = this.bodies[i];
      if (b.time > 0) {
        if (progress > 0.95) b.time = Math.max(0, b.time - dt);
        if (b.time === 0 && b.out) this.remove(b);
        continue;
      }
      if (motion && b.throat) {
        this.slide(b, dt, acceleration, motion);
        continue;
      }
      b.v.addScaledVector(acceleration, -dt);
      if (motion) b.v.addScaledVector(motion.gravity, dt);
      else b.v.y -= 9.81 * dt;
      b.v.clampLength(0, 1.35).multiplyScalar(Math.exp(-dt * 0.82));
      const old = b.yaw;
      b.spin = Math.min(3, Math.max(-3, b.spin * Math.exp(-dt * 2)));
      b.yaw += b.spin * dt;
      bounds(b);
      if (!axes.every((k) => b.half[k] * 2 <= box.max[k] - box.min[k])) {
        b.yaw = old;
        b.spin *= -0.3;
        bounds(b);
      }
      b.p.addScaledVector(b.v, dt);
      if (motion && !occupied && progress >= 0.95 && motion.gravity.y > 0.5 && b.p.y + b.half.y >= box.max.y - 0.0001) {
        b.p.y = box.max.y - b.half.y;
        this.enter(b);
        occupied = !!b.throat;
      }
    }
    for (let j = 0; j < 10; j++) {
      for (let i = 1; i < this.bodies.length; i++)
        for (let l = 0; l < i; l++) {
          const a = this.bodies[i],
            b = this.bodies[l];
          if (!a.time && !b.time && !a.throat && !b.throat) separate(a, b);
        }
      for (const b of this.bodies) if (!b.throat) constrain(b, box, j === 0 ? dt : 0);
    }
  }
  paint(progress: number, inspect = false) {
    for (const b of this.bodies) {
      b.a.node.visible = b.visible && (progress > 0.05 || inspect || b.time > 0);
      const p = b.p.clone(),
        r = new Quaternion().setFromAxisAngle(Y, b.yaw).multiply(b.turn);
      if (b.throat)
        r.copy(b.throat.startTurn).slerp(b.entryTurn, Math.min(1, (b.throat.distance / b.throat.length) * 1.7));
      if (b.time > 0) {
        const t = b.out ? b.time / timeIn : 1 - b.time / timeIn;
        const { opening, front } = this.space;
        const above = opening.clone().addScaledVector(front ? new V(0, 0, 1) : Y, b.a.size.length() * 0.75 + 0.025);
        const angle = b.entryTurn;
        if (t < 0.55) {
          const f = ease(t / 0.55);
          const outside = b.entry.clone();
          outside.z = Math.max(outside.z, this.space.box.max.z + 0.055);
          // Route the item around the outer face before crossing the seam.
          if (front) {
            p.copy(b.entry).lerp(above, f);
            p.z += Math.sin(f * Math.PI) * 0.045;
          } else {
            const elbow = outside.clone().setY(Math.max(above.y, outside.y));
            if (f < 0.66) p.copy(b.entry).lerp(elbow, ease(f / 0.66));
            else p.copy(elbow).lerp(above, ease((f - 0.66) / 0.34));
          }
          r.setFromRotationMatrix(new Matrix4().extractRotation(b.rest)).slerp(angle, f);
        } else if (t < 0.76) {
          p.copy(above).lerp(opening, ease((t - 0.55) / 0.21));
          r.copy(angle);
        } else {
          const f = ease((t - 0.76) / 0.24);
          p.copy(opening).lerp(b.p, f);
          r.slerp(angle, 1 - f);
        }
      }
      const world = new Matrix4()
        .compose(p, r, b.scale)
        .multiply(new Matrix4().makeTranslation(-b.center.x, -b.center.y, -b.center.z));
      applyWorld(b.a.node, world);
    }
  }
}
