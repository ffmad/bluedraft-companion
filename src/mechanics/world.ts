import * as T from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { Bindable } from "@bluedraft/viewer/kinematics.ts";
import type { Definition } from "./kernel";
const V = T.Vector3,
  Q = T.Quaternion,
  M = T.Matrix4,
  up = new V(0, 1, 0);
let loaded: Promise<typeof RAPIER> | undefined;
export function physics() {
  if (!loaded)
    loaded = import("@dimforge/rapier3d-compat")
      .then(async (m) => {
        await m.default.init();
        return m.default;
      })
      .catch((e) => {
        loaded = undefined;
        throw e;
      });
  return loaded;
}
type Member = Bindable & { q: T.Quaternion; scale: T.Vector3 };
export type Body = {
  anchor?: T.Object3D;
  planar?: Planar;
  feet?: T.Vector3[];
  def: Definition;
  members: Member[];
  home: T.Vector3;
  p: T.Vector3;
  q: T.Quaternion;
  size: T.Vector3;
  box: T.Box3;
  support: string;
  locked: boolean;
  attached: boolean;
  rb: RAPIER.RigidBody;
  cols: RAPIER.Collider[];
  title: string;
  dynamic: boolean;
};
export type Planar = { joint: string; value: number };
export type Transform = { planar?: Planar; p: number[]; q: number[]; support: string; locked: boolean; attached: boolean };
export const snapshot = (b: Body): Transform => ({
  ...(b.planar ? { planar: { ...b.planar } } : {}),
  p: b.p.toArray(),
  q: b.q.toArray(),
  support: b.support,
  locked: b.locked,
  attached: b.attached,
});
export function delta(b: Body) {
  return new M()
    .makeRotationFromQuaternion(b.q)
    .setPosition(b.p.clone().sub(b.home.clone().applyQuaternion(b.q)));
}
function restore(b: Body, t: Transform) {
  b.planar = t.planar && { ...t.planar };
  b.p.fromArray(t.p);
  b.q.fromArray(t.q).normalize();
  b.support = t.support;
  b.locked = t.locked;
  b.attached = t.attached;
}
export function draw(b: Body, clear = false, explode = false) {
  const transform = delta(b);
  const local = new M(),
    inv = new M();
  for (const m of b.members) {
    const obj = m.mesh,
      parent = obj.parent;
    if (!explode) obj.position.copy(m.baseLocalPos);
    obj.quaternion.copy(m.q);
    obj.scale.copy(m.scale);
    if (!clear && !explode && parent) {
      parent.updateWorldMatrix(true, false);
      inv.copy(parent.matrixWorld).invert();
      local
        .compose(obj.position, obj.quaternion, obj.scale)
        .premultiply(parent.matrixWorld)
        .premultiply(transform)
        .premultiply(inv);
      local.decompose(obj.position, obj.quaternion, obj.scale);
    }
    obj.updateMatrix();
    obj.updateMatrixWorld(true);
    if (b.anchor) {
      b.anchor.position.copy(obj.position);
      b.anchor.quaternion.copy(obj.quaternion);
      b.anchor.scale.copy(obj.scale);
      b.anchor.updateMatrixWorld(true);
    }
  }
}
function bounds(mesh: T.Mesh) {
  const g = mesh.geometry;
  if (!g.boundingBox) g.computeBoundingBox();
  mesh.updateWorldMatrix(true, false);
  return g.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
}
// Sample the hull in the coordinate frame of its body, explicitly including the six extrema.
function shape(R: typeof RAPIER, mesh: T.Mesh, center: T.Vector3) {
  const a = mesh.geometry.getAttribute("position"),
    p = new V(),
    v: number[] = [];
  const extreme = Array.from({ length: 6 }, () => new V());
  const stride = Math.max(1, Math.ceil(a.count / 480));
  for (let i = 0; i < a.count; i++) {
    p.fromBufferAttribute(a, i).applyMatrix4(mesh.matrixWorld).sub(center);
    if (i % stride === 0) v.push(p.x, p.y, p.z);
    for (let c = 0; c < 3; c++) {
      if (i === 0 || p.getComponent(c) < extreme[c].getComponent(c)) extreme[c].copy(p);
      if (i === 0 || p.getComponent(c) > extreme[c + 3].getComponent(c)) extreme[c + 3].copy(p);
    }
  }
  for (const q of extreme) v.push(q.x, q.y, q.z);
  const box = bounds(mesh),
    size = box.getSize(new V()).multiplyScalar(0.5),
    pos = box.getCenter(new V()).sub(center);
  if (Math.min(size.x, size.y, size.z) > 0.00005 && v.every(Number.isFinite)) {
    const hull = R.ColliderDesc.convexHull(new Float32Array(v));
    if (hull) return hull;
  }
  return R.ColliderDesc.cuboid(
    Math.max(0.0001, size.x),
    Math.max(0.0001, size.y),
    Math.max(0.0001, size.z),
  ).setTranslation(pos.x, pos.y, pos.z);
}
export const contactTolerance = 0.0006;
export const planarClearance = 0.002;
const depth = (a: Body, b: Body, found?: (j: number) => void) => {
  let d = 0;
  for (const c of a.cols)
    for (const t of b.cols) {
      const hit = c.contactCollider(t, 0);
      if (hit && -hit.distance > d) {
        d = -hit.distance;
        found?.(b.cols.indexOf(t));
      }
    }
  return d;
};
export class Room {
  world: RAPIER.World;
  bodies: Body[] = [];
  blockedBy = "";
  private fixed = new Map<Body, RAPIER.ImpulseJoint>();
  floor = 0;
  original: Transform[] = [];
  byMesh = new Map<T.Object3D, Body>();
  byId = new Map<string, Body>();
  readonly R: typeof RAPIER;
  constructor(R: typeof RAPIER, defs: Definition[], meshes: Bindable[], labels: Record<string, string>) {
    this.R = R;
    this.world = new R.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = 1 / 120;
    const all = new T.Box3();
    for (const def of defs) {
      const names = new Set(def.parts);
      const members = meshes
        .filter(
          (m) =>
            names.has(m.partId) &&
            m.mesh.geometry.getAttribute("position") &&
            !(m.mesh as T.SkinnedMesh).isSkinnedMesh &&
            !(m.mesh as T.InstancedMesh).isInstancedMesh,
        )
        .map((m) => ({ ...m, q: m.mesh.quaternion.clone(), scale: m.mesh.scale.clone() }));
      if (!members.length) continue;
      const box = new T.Box3();
      for (const m of members) box.union(bounds(m.mesh));
      if (box.isEmpty()) continue;
      all.union(box);
      const home = box.getCenter(new V()),
        size = box.getSize(new V());
      const rb = this.world.createRigidBody(
        R.RigidBodyDesc.fixed()
          .setTranslation(home.x, home.y, home.z)
          .setCcdEnabled(true)
          .setLinearDamping(0.16)
          .setAngularDamping(0.35),
      );
      const b: Body = {
        def,
        members,
        home,
        size,
        box,
        p: home.clone(),
        q: new Q(),
        support: def.support || "",
        locked: def.mode === "fixed",
        attached: def.mode === "attached",
        rb,
        cols: [],
        title:
          def.properties?.label ||
          labels[def.id] ||
          def.id.replaceAll("_", " ").replace(/^./, (s) => s.toUpperCase()),
        dynamic: false,
      };
      for (const m of members) {
        this.byMesh.set(m.mesh, b);
      }
      this.byId.set(def.id, b);
      this.bodies.push(b);
    }
    this.floor = all.isEmpty() ? 0 : all.min.y;
    if (this.bodies.length) this.floor = Math.min(...this.bodies.map(b => this.bottom(b)));
    const dim = Math.max(all.getSize(new V()).length() * 10, 50);
    this.world.createCollider(
      R.ColliderDesc.cuboid(dim, 0.25, dim)
        .setTranslation(0, this.floor - 0.25, 0)
        .setFriction(0.65),
    );
    for (const b of this.bodies) {
      if (!this.byId.has(b.support) || b.support === b.def.id) b.support = "";
      this.rebuild(b);
    }
    // A portable multipart scene can be inferred as one machine. Only infer
    // support between newly separated roots where real upward faces touch.
    for (const b of this.bodies) if (b.def.basis === "separate" && !b.support) {
      const bottom = this.bottom(b);
      const ground = this.landing(b, bottom + contactTolerance);
      if (ground.on && Math.abs(bottom - ground.y) <= contactTolerance) b.support = ground.on;
    }
    this.original = this.save();
  }
  rebuild(b: Body) {
    b.feet = undefined;
    for (const c of b.cols) this.world.removeCollider(c, false);
    b.cols = [];
    const spec = b.def.properties;
    const pose = delta(b).invert();
    const shapes = b.members.map((m) => {
      m.mesh.updateWorldMatrix(true, false);
      const mat = m.mesh.matrixWorld.clone();
      // Hull vertices include the current articulation but exclude the user's rigid offset.
      const proxy = new T.Mesh(m.mesh.geometry, m.mesh.material);
      proxy.matrixAutoUpdate = false;
      proxy.matrix.copy(mat.premultiply(pose));
      proxy.updateMatrixWorld(true);
      return shape(this.R, proxy, b.home);
    });
    for (const sh of shapes) {
      if (spec?.mass && Number.isFinite(spec.mass)) sh.setMass(Math.max(0.001, spec.mass / shapes.length));
      else sh.setDensity(450);
      sh.setFriction(spec?.friction ?? 0.55).setRestitution(spec?.elasticity ?? 0.08);
      b.cols.push(this.world.createCollider(sh, b.rb));
    }
  }
  dispose() {
    for (const b of this.bodies)
      if (b.anchor) {
        const proxy = b.members[0].mesh;
        proxy.geometry.dispose();
        if (!Array.isArray(proxy.material)) proxy.material.dispose();
      }
    this.world.free();
  }
  save() {
    return this.bodies.map(snapshot);
  }
  sync(list = this.bodies) {
    for (const b of list) {
      if (!b.dynamic) {
        b.rb.setTranslation(b.p, false);
        b.rb.setRotation(b.q, false);
      }
      draw(b);
    }
    this.world.propagateModifiedBodyPositionsToColliders();
  }
  restore(items: Transform[]) {
    this.bodies.forEach((b, i) => {
      this.stop(b);
      restore(b, items[i]);
    });
    this.sync();
  }
  carried(root: Body) {
    const list = [root];
    for (const b of list)
      for (const c of this.bodies) {
        if (c.support === b.def.id && !list.includes(c) && !c.locked) list.push(c);
      }
    return list;
  }
  bounds(body: Body) {
    const result = new T.Box3();
    for (const m of body.members) result.union(bounds(m.mesh));
    return result;
  }
  // Store the lowest actual vertices in body space. Four corners of a box
  // transformed into world space can float over holes or miss a rotated rim.
  private contacts(body: Body) {
    if (!body.feet) {
      const inv = delta(body).invert(), p = new V();
      let bottom = Infinity;
      const points: T.Vector3[] = [];
      for (const {mesh} of body.members) {
        const verts = mesh.geometry.getAttribute("position");
        mesh.updateWorldMatrix(true, false);
        const mat = mesh.matrixWorld.clone().premultiply(inv);
        for (let i = 0; i < verts.count; ++i) {
          p.fromBufferAttribute(verts, i).applyMatrix4(mat);
          if (p.y < bottom - contactTolerance) points.length = 0;
          bottom = Math.min(bottom, p.y);
          if (p.y <= bottom + contactTolerance) points.push(p.clone());
        }
      }
      // Bound ray cost and retain every extremum of the contact footprint.
      const feet = points.filter(p => p.y <= bottom + contactTolerance);
      const boundary = new Set<T.Vector3>();
      if (feet.length > 0) {
        boundary.add(feet.reduce((a,b) => a.y <= b.y ? a : b));
        for (let i = 0; i < 16; ++i) {
          const x = Math.cos(i*Math.PI/8), z = Math.sin(i*Math.PI/8);
          boundary.add(feet.reduce((a,b) => a.x*x+a.z*z > b.x*x+b.z*z ? a : b));
        }
      }
      body.feet = [...boundary];
    }
    const transform = delta(body);
    return body.feet.map(p => p.clone().applyMatrix4(transform));
  }
  supported(body: Body) {
    if (Math.abs(body.q.x) + Math.abs(body.q.z) > 1e-6) return false;
    const feet = this.contacts(body);
    if (!feet.length) return false;
    const parent = this.byId.get(body.support);
    if (!parent) return !body.support && Math.abs(feet[0].y - this.floor) <= contactTolerance;
    const surface = parent.members.map(m => m.mesh);
    for (const mesh of surface) mesh.updateWorldMatrix(true, false);
    for (const point of feet) {
      const ray = new T.Raycaster(point.addScaledVector(up, contactTolerance * 2), new V(0,-1,0), 0, contactTolerance * 4);
      const top = ray.intersectObjects(surface, false).find(hit => hit.face && hit.face.normal.clone()
        .applyNormalMatrix(new T.Matrix3().getNormalMatrix(hit.object.matrixWorld)).y > 0.97);
      if (!top || Math.abs(top.distance - contactTolerance * 2) > contactTolerance) return false;
    }
    return true;
  }
  // Signed Rapier distances between real, transformed collision hulls.
  // Empty sets have no numeric clearance. A failed query is never a pass.
  clearance(root: Body) {
    const moving = this.carried(root), outside = this.bodies.filter(o => !moving.includes(o));
    let distance: number | undefined, pairs = 0;
    for (const b of moving) for (const other of outside) {
      if (b === root && other.def.id === root.support) continue;
      const span = b.p.distanceTo(other.p) + b.size.length() + other.size.length();
      for (const a of b.cols) for (const c of other.cols) {
        const result = a.contactCollider(c, span);
        if (!result || !Number.isFinite(result.distance)) return { ok:false, pairs, distance:undefined };
        pairs++;
        if (distance === undefined || result.distance < distance) distance = result.distance;
      }
    }
    return { ok: distance === undefined ? pairs === 0 : distance >= planarClearance, pairs, distance };
  }
  planarSafe(b: Body) {
    return this.carried(b).every(o => o.attached || this.supported(o)) && this.clearance(b).ok;
  }
  // Probe actual upper faces, including the interior of a dish and overlapping layers.
  landing(root: Body, highest = Infinity) {
    const skip = this.carried(root),
      origin = root.p.clone();
    let y = this.floor,
      on = "";
    for (const other of this.bodies) {
      if (skip.includes(other)) continue;
      const cap = this.bounds(other).max.y + 0.02;
      const ray = new T.Raycaster(origin.setY(cap), new V(0, -1, 0));
      const hits = ray.intersectObjects(
        other.members.map((m) => m.mesh),
        false,
      );
      for (const hit of hits) {
        if (hit.point.y <= y || hit.point.y > highest || !hit.face) continue;
        const n = hit.face.normal
          .clone()
          .applyNormalMatrix(new T.Matrix3().getNormalMatrix(hit.object.matrixWorld));
        if (n.y < 0.7) continue;
        y = hit.point.y;
        on = other.def.id;
        break;
      }
    }
    return { y, on };
  }
  bottom(b: Body) {
    if (Math.abs(b.q.x) + Math.abs(b.q.z) < 1e-7) return this.contacts(b)[0]?.y ?? Infinity;
    let y = Infinity;
    for (const m of b.members) y = Math.min(y, bounds(m.mesh).min.y);
    return y;
  }
  // Sweep in small increments. A pre-existing overlap may get smaller, never deeper.
  move(root: Body, to: T.Vector3, rotation: T.Quaternion, limit = true) {
    if (root.locked || root.attached || !Number.isFinite(to.lengthSq() + rotation.lengthSq())) return false;
    if (root.planar && (Math.abs(root.p.y - to.y) > 1e-7 || Math.abs(rotation.x) + Math.abs(rotation.z) > 1e-6)) return false;
    if (root.planar) limit = true;
    // The caller often passes the body's live quaternion or position.
    // Copy targets before the sweep changes either of them.
    to = to.clone();
    rotation = rotation.clone();
    const container = root.def.mode === "contained" ? this.byId.get(root.support) : undefined;
    if (container && Math.abs(to.y - root.p.y) < 1e-6) {
      const parentFrame = delta(container),
        local = parentFrame.clone().invert();
      const target = to.applyMatrix4(local);
      const relative = container.q.clone().invert().multiply(rotation);
      const half = root.box
        .clone()
        .translate(root.home.clone().negate())
        .applyMatrix4(new M().makeRotationFromQuaternion(relative))
        .getSize(new V())
        .multiplyScalar(0.5);
      for (const axis of ["x", "z"] as const) {
        const lo = container.box.min[axis] + half[axis],
          hi = container.box.max[axis] - half[axis];
        if (lo <= hi) target[axis] = T.MathUtils.clamp(target[axis], lo, hi);
      }
      to = target.applyMatrix4(parentFrame);
    }
    const list = this.carried(root),
      others = this.bodies.filter((o) => !list.includes(o));
    const start = list.map(snapshot),
      initial = root.p.clone(),
      prevRot = root.q.clone(),
      arc = prevRot.angleTo(rotation);
    const radius = Math.max(...list.map(b => b.p.distanceTo(initial) + b.size.length() * 0.5));
    const length = initial.distanceTo(to) + arc * radius;
    const steps = Math.max(
      1,
      Math.ceil(length / Math.min(root.planar ? planarClearance : 0.008, Math.max(0.001, Math.min(...root.size.toArray()) * 0.14))),
    );
    if (steps > 4096) return false;
    const tol = limit ? list.map((b) => others.map((c) => depth(b, c) + 0.00012)) : [];
    const at = (u: number) => {
      const q = prevRot.clone().slerp(rotation, u).multiply(prevRot.clone().invert()),
        p = initial.clone().lerp(to, u);
      list.forEach((b, i) => {
        b.p.fromArray(start[i].p).sub(initial).applyQuaternion(q).add(p);
        b.q.fromArray(start[i].q).premultiply(q);
      });
      this.sync(list);
    };
    if (limit)
      for (let k = 1; k <= steps; k++) {
        at(k / steps);
        if (
          list.some(b => b.planar && !this.planarSafe(b)) ||
          list.some(
            (b, i) =>
              this.bottom(b) < this.floor - 0.0001 ||
              others.some((o, j) => {
                let k = 0;
                if (depth(b, o, (index) => (k = index)) <= tol[i][j]) return false;
                this.blockedBy = (o.members[k]?.partId || o.title).replaceAll("_", " ");
                return true;
              }),
          )
        ) {
          at((k - 1) / steps);
          return false;
        }
      }
    else at(1);
    return true;
  }
  drop(b: Body) {
    if (b.planar || b.locked || b.attached) return;
    const bottom = this.bottom(b);
    const { y, on } = this.landing(b, bottom + Math.min(0.018, b.size.y * 0.3));
    const p = b.p.clone();
    p.y += y - bottom + 0.00005;
    this.move(b, p, b.q);
    b.support = Math.abs(this.bottom(b) - y) < Math.max(0.0006, 0.025 * b.size.y) ? on : "";
  }
  stop(b: Body) {
    if (!b.dynamic) return;
    for (const child of this.bodies)
      if (child.dynamic && child.attached && child.support === b.def.id) this.stop(child);
    const joint = this.fixed.get(b);
    if (joint) {
      this.world.removeImpulseJoint(joint, true);
      this.fixed.delete(b);
    }
    b.rb.setLinvel(new V(), false);
    b.rb.setAngvel(new V(), false);
    b.rb.setBodyType(this.R.RigidBodyType.Fixed, true);
    b.dynamic = false;
    if (b.attached) return;
    const ground = this.landing(b, this.bottom(b) + 0.01);
    b.support = Math.abs(this.bottom(b) - ground.y) < 0.01 ? ground.on : "";
  }
  release(b: Body, velocity = new V(), turn = new V()) {
    if (b.attached || b.locked || b.planar) return;
    const group = this.carried(b);
    if (group.some(o => o.planar)) return;
    b.support = "";
    for (const obj of group) {
      if (obj.dynamic) continue;
      obj.dynamic = true;
      obj.rb.setBodyType(this.R.RigidBodyType.Dynamic, true);
      obj.rb.setLinvel(turn.clone().cross(obj.p.clone().sub(b.p)).add(velocity), true);
      obj.rb.setAngvel(turn, true);
      const parent = this.byId.get(obj.support);
      if (obj.attached && parent) {
        const inv = parent.q.clone().invert();
        const local = obj.p.clone().sub(parent.p).applyQuaternion(inv);
        const joint = this.world.createImpulseJoint(
          this.R.JointData.fixed(local, inv.multiply(obj.q), new V(), new Q()),
          parent.rb,
          obj.rb,
          true,
        );
        joint.setContactsEnabled(false);
        this.fixed.set(obj, joint);
      } else obj.support = "";
    }
  }
  step() {
    this.world.step();
    for (const b of this.bodies)
      if (b.dynamic) {
        const t = b.rb.translation(),
          q = b.rb.rotation();
        b.p.set(t.x, t.y, t.z);
        b.q.set(q.x, q.y, q.z, q.w).normalize();
        draw(b);
        if (!b.attached && b.rb.isSleeping()) this.stop(b);
      }
  }
}
