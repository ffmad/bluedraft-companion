// SI world space (Y up). Rapier uses cm internally so ring-scale contacts stay
// well above its length tolerances. No DOM, editor, product IDs or device clock.
import { Box3, Triangle, Matrix4, Quaternion, Vector3, type Mesh, type Object3D } from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
export type Mount = { node: Object3D; anchor: Vector3; id: string; swivel?: boolean; hardware?: Object3D[] };
export type Sample = { position: Vector3; rotation: Quaternion };
export type SwingTrack = { mount: Mount; center: Vector3; samples: Sample[] };
export type Swing = {
  entry: number;
  fps: number;
  duration: number;
  tracks: SwingTrack[];
  contacts: string[];
  impacts: string[];
  maxJointErrorMm: number;
};
const scale = 100;
const vec3 = (a: unknown): a is [number, number, number] =>
  Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const toWorld = (root: Object3D, point: number[]) =>
  new Vector3().fromArray(point).multiplyScalar(0.001).applyMatrix4(root.matrixWorld);
export function ports(root: Object3D) {
  root.updateWorldMatrix(true, true);
  const points: { node: Object3D; center: Vector3; radius: number }[] = [];
  root.traverse((n) => {
    if (!n.userData.port) return;
    const box = new Box3().setFromObject(n);
    if (box.isEmpty()) return;
    const size = box.getSize(new Vector3());
    points.push({
      node: n,
      center: vec3(n.userData.center_mm) ? toWorld(root, n.userData.center_mm) : box.getCenter(new Vector3()),
      radius: Math.min(size.x, size.y) * 0.42,
    });
  });
  return points;
}
export function fittedMounts(root: Object3D): Mount[] {
  const ring = ports(root),
    mounts: Mount[] = [];
  root.traverse((n) => {
    const d = n.userData;
    if (d.attachment === "fixed" || !vec3(d.pivot_mm)) return;
    const anchor = toWorld(root, d.pivot_mm);
    if (d.attachment !== "hanging") {
      // Legacy fitted assemblies have two frames. The fixed adapter maps its
      // pivot to itself. Centred fasteners and individual loose parts stay fixed.
      if (!vec3(d.from_mm) || d.from_mm.every((v, i) => v === d.pivot_mm[i])) return;
      // The common carrier shares the bag port, even when an assembly
      // animation gives it a different approach position.
      if (ring.some((p) => p.center.distanceTo(anchor) < 0.00025)) return;
      if (!ring.some((p) => p.center.distanceTo(anchor) < 0.105)) return;
      const box = new Box3().setFromObject(n, true);
      if (box.isEmpty() || anchor.y < box.min.y + (box.max.y - box.min.y) * 0.75) return;
    }
    mounts.push({ node: n, anchor, id: n.name || n.uuid });
  });
  // Bail, clasp, tether and keeper meshes can be separate glTF siblings.
  // Identify them by coincident pivots or the bounded pivot-to-bail segment.
  root.traverse((n) => {
    const d = n.userData;
    if (
      !vec3(d.pivot_mm) ||
      d.from_mm ||
      d.attachment === "fixed" ||
      mounts.some((m) => m.node === n || m.node.getObjectById(n.id))
    )
      return;
    const p = toWorld(root, d.pivot_mm);
    if (ring.some((r) => p.distanceTo(r.center) < 0.00025)) return;
    const owner =
      mounts.find((m) => p.distanceTo(m.anchor) < 0.00025) ??
      mounts.find((m) => {
        const v = m.node.userData.bail_mm;
        if (!vec3(v)) return false;
        const line = toWorld(root, v).sub(m.anchor);
        const t = p.clone().sub(m.anchor).dot(line) / Math.max(1e-12, line.lengthSq());
        return t >= 0 && t <= 1 && p.distanceTo(line.multiplyScalar(t).add(m.anchor)) < 0.008;
      });
    if (owner && n.parent === owner.node.parent) (owner.hardware ??= []).push(n);
  });
  return mounts;
}
// Fitted poses are already in asset coordinates. A loose object instead has a
// top attachment marker on its clasp (or a geometric top if unmarked).
export function hookPoint(root: Object3D) {
  root.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(root, true),
    p = box.getCenter(new Vector3());
  p.y = box.max.y;
  let high: Vector3 | undefined;
  root.traverse((n) => {
    const d = n.userData;
    if (!vec3(d.pivot_mm)) return;
    const v = toWorld(root, d.pivot_mm);
    if (
      v.y >= box.max.y - (box.max.y - box.min.y) * 0.19 &&
      box.clone().expandByScalar(0.002).containsPoint(v) &&
      (!high || v.y > high.y)
    )
      high = v;
  });
  return high ?? p;
}
export function ringSlots(center: Vector3, radius: number, count: number) {
  const step = Math.min(0.99, 2.55 / Math.max(count - 1, 1));
  return Array.from({ length: count }, (_, i) => {
    const tilt = step * (i - (count - 1) / 2);
    const anchor = center.clone().add(new Vector3(Math.sin(tilt) * radius, -Math.cos(tilt) * radius, 0));
    const forward = 0.16 + (i % 2 === 0 ? 0.22 : 0);
    const rotation = new Quaternion()
      .setFromAxisAngle(new Vector3(0, 0, 1), tilt * 0.42)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -forward));
    return { anchor, rotation };
  });
}
// The model sits under a floor-centred scene actor. Convert a world-space
// slot into the actor transform that brings the real clasp to the slot.
export function alignHook(actor: Object3D, root: Object3D, slot: ReturnType<typeof ringSlots>[number]) {
  actor.updateWorldMatrix(true, true);
  const offset = actor.worldToLocal(hookPoint(root)).multiply(actor.scale);
  const rotation = actor.rotation.clone().setFromQuaternion(slot.rotation, "YXZ");
  const at = slot.anchor.clone().sub(offset.applyQuaternion(slot.rotation)).toArray();
  return {
    at,
    rotation: [(rotation.x * 180) / Math.PI, (rotation.y * 180) / Math.PI, (rotation.z * 180) / Math.PI] as [
      number,
      number,
      number,
    ],
  };
}
const directions: Vector3[] = [];
for (let x = -3; x <= 3; x++)
  for (let y = -3; y <= 3; y++)
    for (let z = -3; z <= 3; z++) if ((x || y || z) && (x % 2 || y % 2 || z % 2)) directions.push(new Vector3(x, y, z));
// Separate hulls per actual primitive keep broad face shapes, straps and bails
// distinct. Exclude the interlocking eyelet right at the constrained pivot.
export function hull(mesh: Mesh, anchor: Vector3) {
  const pos = mesh.geometry.getAttribute("position");
  const best = directions.map(() => -Infinity),
    points = directions.map(() => new Vector3());
  const p = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).sub(anchor).multiplyScalar(scale);
    if (p.y > -0.48) continue;
    for (let j = 0; j < directions.length; j++) {
      const v = p.dot(directions[j]);
      if (v > best[j]) {
        best[j] = v;
        points[j].copy(p);
      }
    }
  }
  if (!Number.isFinite(best[0])) return;
  return new Float32Array(points.flatMap((v) => v.toArray()));
}
// Keep the actual pocket and strap profiles. Only triangles near an anchor can
// be reached, so the back and interior need no contact mesh.
function obstacles(root: Object3D, mounts: Mount[], range: Box3) {
  const skip = new Set(mounts.flatMap((m) => [m.node, ...(m.hardware ?? [])]));
  const xyz: number[] = [],
    indices: number[] = [];
  const tri = [new Vector3(), new Vector3(), new Vector3()],
    b = new Box3();
  function visit(n: Object3D) {
    if (skip.has(n) || n.userData.port) return;
    const mesh = n as Mesh;
    if (mesh.isMesh) {
      const geo = mesh.geometry,
        pos = geo.getAttribute("position"),
        ix = geo.index;
      if (!geo.boundingBox) geo.computeBoundingBox();
      if (!geo.boundingBox?.clone().applyMatrix4(n.matrixWorld).intersectsBox(range)) return;
      const count = ix?.count ?? pos.count;
      for (let i = 0; i + 2 < count; i += 3) {
        for (let k = 0; k < 3; k++)
          tri[k].fromBufferAttribute(pos, ix ? ix.getX(i + k) : i + k).applyMatrix4(n.matrixWorld);
        if (!b.setFromPoints(tri).intersectsBox(range)) continue;
        const j = xyz.length / 3;
        for (const p of tri) xyz.push(p.x * scale, p.y * scale, p.z * scale);
        indices.push(j, j + 1, j + 2);
      }
    }
    for (const child of n.children) visit(child);
  }
  visit(root);
  return { xyz: new Float32Array(xyz), indices: new Uint32Array(indices) };
}
// Local clearance constraints at an interlocking eyelet. Approximate the two
// inner surfaces by tangent planes in the *rest* frame, then project the
// angular velocity off each active stop. This avoids sealing the hole with a
// convex proxy or forcing tiny beads into an already fitted ring.
function eyeletStop(node: Object3D, anchor: Vector3, wall: ReturnType<typeof obstacles>, swivel = false) {
  const start = anchor.clone().multiplyScalar(scale),
    v = new Vector3();
  const nearby: Triangle[] = [],
    moving: Triangle[] = [];
  const region = new Box3().setFromCenterAndSize(new Vector3(), new Vector3(1.36, 1.36, 1.36));
  const box = new Box3();
  for (let i = 0; i < wall.xyz.length; i += 9) {
    v.fromArray(wall.xyz, i).sub(start);
    if (v.lengthSq() > 4) continue;
    const tri = new Triangle(
      v.clone(),
      new Vector3().fromArray(wall.xyz, i + 3).sub(start),
      new Vector3().fromArray(wall.xyz, i + 6).sub(start),
    );
    if (box.setFromPoints([tri.a, tri.b, tri.c]).intersectsBox(region)) nearby.push(tri);
  }
  if (!nearby.length) return;
  node.traverse((n) => {
    const mesh = n as Mesh;
    if (!mesh.isMesh) return;
    const geo = mesh.geometry,
      p = geo.getAttribute("position"),
      ix = geo.index;
    const vertex = (i: number) =>
      new Vector3()
        .fromBufferAttribute(p, ix ? ix.getX(i) : i)
        .applyMatrix4(n.matrixWorld)
        .sub(anchor)
        .multiplyScalar(scale);
    for (let i = 0; i + 2 < (ix?.count ?? p.count); i += 3) {
      const a = vertex(i);
      if (a.lengthSq() > 4) continue;
      const t = new Triangle(a, vertex(i + 1), vertex(i + 2));
      if (box.setFromPoints([t.a, t.b, t.c]).intersectsBox(region)) moving.push(t);
    }
  });
  const limit = new Map<string, { axis: Vector3; angle: number }>();
  const tmp = new Vector3(),
    near = new Vector3();
  function add(a: Triangle[], b: Triangle[], sign: number) {
    const seen = new Set<string>(),
      bounds = b.map((t) => new Box3().setFromPoints([t.a, t.b, t.c]).expandByScalar(0.24));
    for (const t of a)
      for (const p of [t.a, t.b, t.c, t.getMidpoint(new Vector3())]) {
        const key = p
          .toArray()
          .map((x) => Math.round(x * 23))
          .join();
        if (!region.containsPoint(p) || seen.has(key)) continue;
        seen.add(key);
        let d = 0.24 * 0.24;
        for (let j = 0; j < b.length; j++) {
          if (!bounds[j].containsPoint(p)) continue;
          const ds = b[j].closestPointToPoint(p, tmp).distanceToSquared(p);
          if (ds < d) {
            d = ds;
            near.copy(tmp);
          }
        }
        if (d >= 0.24 * 0.24 || d < 1e-12) continue;
        const axis = new Vector3().crossVectors(p, near.clone().sub(p).normalize()).multiplyScalar(sign);
        const angle = (0.8 * Math.sqrt(d)) / axis.length();
        if (!(angle < 0.65)) continue;
        axis.normalize();
        const bucket = axis
          .toArray()
          .map((x) => Math.round(x * 6))
          .join();
        if ((limit.get(bucket)?.angle ?? Infinity) > angle) limit.set(bucket, { axis, angle });
      }
  }
  add(moving, nearby, 1);
  add(nearby, moving, -1);
  if (!limit.size) return;
  return (body: RAPIER.RigidBody) => {
    const rotation = body.rotation(),
      w = body.angvel();
    const rv = new Vector3(rotation.x, rotation.y, rotation.z).multiplyScalar(2 * Math.sign(rotation.w));
    const speed = new Vector3(w.x, w.y, w.z);
    let clamped = false;
    for (const { axis, angle } of limit.values()) {
      const beyond = rv.dot(axis) - angle;
      if (beyond <= 0) continue;
      if (swivel) {
        // A loose swivel can rock on the wire a little. A rigid projection
        // fights the other joint and excites the stack indefinitely.
        rv.addScaledVector(axis, -Math.min(0.00007, beyond * 0.03));
        speed.addScaledVector(axis, -0.6 * Math.max(0, speed.dot(axis)) - 0.65 * beyond);
      } else {
        rv.addScaledVector(axis, -beyond);
        speed.addScaledVector(axis, -1.06 * Math.max(0, speed.dot(axis)));
      }
      clamped = true;
    }
    if (!clamped) return;
    const q = new Quaternion(
      rv.x * 0.5,
      rv.y * 0.5,
      rv.z * 0.5,
      Math.sqrt(Math.max(0, 1 - rv.lengthSq() * 0.25)),
    ).normalize();
    body.setRotation(q, false);
    body.setTranslation(start, false);
    const com = body.worldCom();
    body.setAngvel(speed, false);
    body.setLinvel(speed.cross(new Vector3(com.x, com.y, com.z).sub(start)), false);
  };
}
export function simulateSwing(
  R: typeof RAPIER,
  root: Object3D,
  mounts: Mount[],
  options: { kick?: number; target?: string; attach?: string; duration?: number } = {},
): Swing {
  if (!mounts.length) throw Error("Select a hanging object.");
  const ids = new Set(mounts.map((m) => m.id));
  if (ids.size !== mounts.length) throw Error("Duplicate mount ID.");
  if ((options.target && !ids.has(options.target)) || (options.attach && !ids.has(options.attach)))
    throw Error("Unknown mount.");
  const fps = 60,
    duration = options.duration ?? 4,
    attach = options.attach,
    entry = attach?.length ? 18 : 0;
  if (!(duration >= 1 && duration <= 10)) throw Error("Swing duration must be between 1 and 10 seconds.");
  if (new Set(mounts.map((m) => m.node)).size !== mounts.length) throw Error("Duplicate hanging object.");
  root.updateWorldMatrix(true, true);
  const world = new R.World({ x: 0, y: -9.81 * scale, z: 0 });
  const events = new R.EventQueue(true);
  const contacts = new Set<string>(),
    impacts = new Set<string>(),
    names = new Map<number, string>();
  let maxJointErrorMm = 0;
  try {
    world.timestep = 1 / (fps * 6);
    world.numSolverIterations = 12;
    const fixed = world.createRigidBody(R.RigidBodyDesc.fixed());
    const range = new Box3();
    // Fitted hardware can have narrow irregular gaps. For a loose swivel
    // the 360 Hz bounded angular step handles contact without repeated CCD
    // sweeps of the moving link against a large fabric mesh.
    const objects = mounts.map((m) => {
      const { node, anchor } = m;
      if (!Number.isFinite(anchor.lengthSq())) throw Error("Invalid anchor.");
      const body = world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(anchor.x * scale, anchor.y * scale, anchor.z * scale)
          .setLinearDamping(2.6)
          .setAngularDamping(4.4)
          .setCanSleep(true)
          .setCcdEnabled(!m.swivel),
      );
      names.set(body.handle, m.id);
      const size = new Box3().setFromObject(node, true).getSize(new Vector3());
      range.union(new Box3().setFromCenterAndSize(anchor, new Vector3().setScalar(2.2 * size.length())));
      node.traverse((n) => {
        const mesh = n as Mesh;
        if (!mesh.isMesh) return;
        const pts = hull(mesh, anchor);
        if (!pts) return;
        const shape = R.ColliderDesc.roundConvexHull(pts, 0.047);
        if (shape)
          world.createCollider(
            shape
              .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
              .setContactForceEventThreshold(0)
              .setFriction(0.38)
              .setRestitution(0.16)
              .setDensity(0.01),
            body,
          );
      });
      if (!body.numColliders()) throw Error("No volume below the hanging pivot.");
      world.createImpulseJoint(
        R.JointData.spherical(anchor.clone().multiplyScalar(scale), new Vector3()),
        fixed,
        body,
        true,
      );
      const parentInverse = node.parent?.matrixWorld.clone().invert() ?? new Matrix4();
      const rest = node.matrixWorld.clone();
      const local = new Matrix4().makeTranslation(-anchor.x, -anchor.y, -anchor.z).multiply(rest);
      const samples: Sample[] = [];
      const wantsKick = !options.target || m.id === options.target;
      return {
        mount: m,
        body,
        local,
        parentInverse,
        samples,
        wantsKick,
        previous: new Quaternion(),
        origin: anchor.clone().multiplyScalar(scale),
      };
    });
    const incoming = mounts.find((m) => m.id === attach);
    let approach = 0.016;
    if (incoming) {
      const rear = new Box3().setFromObject(incoming.node, true).min.z;
      for (const other of mounts)
        if (other !== incoming)
          approach = Math.max(approach, new Box3().setFromObject(other.node, true).max.z - rear + 0.004);
    }
    const wall = obstacles(root, mounts, range);
    const stops = objects.map((o) => eyeletStop(o.mount.node, o.mount.anchor, wall, o.mount.swivel));
    if (wall.indices.length)
      world.createCollider(
        R.ColliderDesc.trimesh(wall.xyz, wall.indices).setFriction(0.32).setRestitution(0.08),
        fixed,
      );
    const one = new Vector3(1, 1, 1),
      temp = new Matrix4(),
      q = new Quaternion(),
      position = new Vector3(),
      s = new Vector3();
    const total = Math.round(duration * fps);
    const kick = Math.max(-1.5, Math.min(1.5, options.kick ?? 1));
    for (let frame = -entry; frame <= total; frame++) {
      if (frame === 0) {
        for (const o of objects)
          if (o.wantsKick) {
            // Linear velocity must be consistent with the rotation about a fixed
            // pivot. Otherwise the joint solver absorbs almost the entire flick.
            const w = new Vector3(-5 * Math.abs(kick), 2 * kick, 8 * kick);
            const com = o.body.worldCom();
            const arm = new Vector3(com.x, com.y, com.z).addScaledVector(o.mount.anchor, -scale);
            o.body.setLinvel(w.clone().cross(arm), true);
            o.body.setAngvel(w, true);
          }
      }
      if (frame > 0)
        for (let k = 0; k < 6; k++) {
          // Torsion of the top loop restores the forward-facing rest orientation.
          for (const o of objects) {
            const rb = o.body,
              r = rb.rotation(),
              w = rb.angvel();
            if (rb.isSleeping()) continue;
            // The clip has a restoring moment and a soft angular stop. Apply the
            // velocity change about the pivot, not about the centre of mass.
            const sign = Math.sign(r.w),
              angle = 2 * Math.acos(Math.min(1, Math.abs(r.w)));
            const stop = angle > 0.24 ? Math.min(5500, 18000 * (angle - 0.24)) : 0;
            const dw = new Vector3(
              -sign * r.x * (360 + stop),
              -sign * r.y * (330 + stop) - w.y * 5,
              -sign * r.z * (230 + stop),
            ).multiplyScalar(world.timestep);
            const com = rb.worldCom(),
              arm = new Vector3(com.x, com.y, com.z).addScaledVector(o.mount.anchor, -scale);
            rb.setAngvel(new Vector3(w.x, w.y, w.z).add(dw), false);
            rb.setLinvel(dw.cross(arm).add(rb.linvel()), false);
          }
          // Record impulses at solver frequency, including short impacts that
          // end before the next animation frame.
          world.step(events);
          events.drainContactForceEvents((e) => {
            const a = names.get(world.getCollider(e.collider1()).parent()?.handle ?? -1);
            const b = names.get(world.getCollider(e.collider2()).parent()?.handle ?? -1);
            if (a && b && a !== b && e.totalForceMagnitude() > 0) {
              const pair = [a, b].sort().join(" ↔ ");
              contacts.add(pair);
              impacts.add(pair);
            }
          });
          for (let i = 0; i < objects.length; i++) {
            const { body, origin, previous } = objects[i];
            // A transient solver contact need not emit a nonzero force event
            // in Rapier. Track actual touching separately from measured impacts.
            for (let j = 0; j < body.numColliders(); j++) {
              const c = body.collider(j);
              world.contactPairsWith(c, (other) => {
                const id = names.get(other.parent()?.handle ?? -1);
                if (!id || id <= objects[i].mount.id) return;
                const pair = objects[i].mount.id + " ↔ " + id;
                if (contacts.has(pair)) return;
                world.contactPair(c, other, (m) => {
                  for (let n = 0; n < m.numSolverContacts(); n++) if (m.solverContactDist(n) <= 0) contacts.add(pair);
                });
              });
            }
            stops[i]?.(body);
            const r = body.rotation(),
              omega = body.angvel();
            const now = new Quaternion(r.x, r.y, r.z, r.w).normalize();
            const speed = new Vector3(omega.x, omega.y, omega.z);
            // Limit abrupt angular correction of very thin, light disks.
            const maxSpeed = 11;
            if (previous.angleTo(now) > maxSpeed * world.timestep || speed.length() > maxSpeed) {
              now.copy(previous.rotateTowards(now, maxSpeed * world.timestep));
              body.setRotation(now, false);
              body.setTranslation(origin, false);
              const com = body.worldCom();
              body.setAngvel(speed.clampLength(0, maxSpeed), false);
              body.setLinvel(speed.cross(new Vector3(com.x, com.y, com.z).sub(origin)), false);
            }
            previous.copy(now);
          }
        }
      for (const o of objects) {
        const { mount, body } = o;
        const a = mount.anchor;
        const r = body.rotation();
        q.set(r.x, r.y, r.z, r.w).normalize();
        const t = body.translation();
        const err = Math.hypot(t.x / scale - a.x, t.y / scale - a.y, t.z / scale - a.z) * 1000;
        if (!Number.isFinite(err + q.lengthSq())) throw Error("Could not resolve the hanging contacts.");
        maxJointErrorMm = Math.max(maxJointErrorMm, err);
        // Exactly pin visual and exported transforms, even between solver steps.
        position.copy(a);
        if (frame < 0 && mount.id === attach) {
          const u = -frame / entry;
          position.addScaledVector(new Vector3(-0.016, 0.022, 0.05), u * u * (3 - 2 * u));
          position.z += approach;
        }
        temp.compose(position, q, one).multiply(o.local).premultiply(o.parentInverse);
        const p = new Vector3(),
          rot = new Quaternion();
        temp.decompose(p, rot, s);
        const previous = o.samples.at(-1);
        if (previous && previous.rotation.dot(rot) < 0) rot.set(-rot.x, -rot.y, -rot.z, -rot.w);
        o.samples.push({ position: p, rotation: rot });
      }
    }
    return {
      fps,
      duration: (total + entry) / fps,
      entry,
      tracks: tracksWithHardware(
        objects.map(({ mount, samples, parentInverse }) => ({
          mount,
          samples,
          center: mount.anchor.clone().applyMatrix4(parentInverse),
        })),
      ),
      contacts: [...contacts],
      impacts: [...impacts],
      maxJointErrorMm,
    };
  } finally {
    events.free();
    world.free();
  }
}
export function trackedMounts(mounts: Mount[]) {
  return [
    ...mounts,
    ...mounts.flatMap((m) =>
      (m.hardware ?? []).map((node) => ({ node, id: node.name || node.uuid, anchor: m.anchor })),
    ),
  ];
}
// Rigid followers share the same frame as their parent payload. Keep
// individual local transforms and channel bindings on GLB export.
function tracksWithHardware(tracks: SwingTrack[]) {
  return [
    ...tracks,
    ...tracks.flatMap((t) =>
      (t.mount.hardware ?? []).map((node) => {
        const relative = t.mount.node.matrix.clone().invert().multiply(node.matrix);
        const scale = new Vector3(),
          restScale = new Vector3();
        t.mount.node.matrix.decompose(new Vector3(), new Quaternion(), restScale);
        const temp = new Matrix4();
        return {
          mount: { node, id: node.name || node.uuid, anchor: t.mount.anchor },
          center: t.center,
          samples: t.samples.map((s) => {
            const position = new Vector3(),
              rotation = new Quaternion();
            temp.compose(s.position, s.rotation, restScale).multiply(relative).decompose(position, rotation, scale);
            return { position, rotation };
          }),
        };
      }),
    ),
  ];
}
// glTF interpolates rotation along an arc but translation along a chord. A
// distant mesh origin can drift off the pivot between two otherwise exact
// frames. Rebuild the translation from the rotating pivot arm at subframes.
function atFrame(track: SwingTrack, f: number, entry: number): Sample {
  const i = Math.floor(f),
    a = track.samples[i],
    b = track.samples[i + 1];
  if (!b || i === f || i === entry - 1) return a;
  const rotation = a.rotation.clone().slerp(b.rotation, f - i);
  if (i < entry) return { rotation, position: a.position.clone().lerp(b.position, f - i) };
  const position = a.position
    .clone()
    .sub(track.center)
    .applyQuaternion(a.rotation.clone().invert())
    .applyQuaternion(rotation)
    .add(track.center);
  return { position, rotation };
}
export function exportKeys(motion: Swing) {
  const { tracks, fps, entry } = motion;
  const frames: number[] = [];
  const last = tracks[0].samples.length - 1;
  for (let i = 0; i < last; i++) {
    frames.push(i);
    if (i === entry - 1) {
      // Do not interpolate through a closed metal ring. Hold the approach
      // pose until the snap, then transition to the physical constraint.
      frames.push(entry - 0.0001);
      continue;
    }
    if (i < entry) continue;
    let n = 1;
    for (const { center, samples } of tracks) {
      const r = samples[i].position.distanceTo(center);
      const angle = samples[i].rotation.angleTo(samples[i + 1].rotation);
      // Chord sagitta <= r * angle² / 8. Target 0.012 mm at playback.
      n = Math.max(n, Math.min(64, Math.ceil(angle * Math.sqrt(r / (8 * 0.000012)))));
    }
    for (let j = 1; j < n; j++) frames.push(i + j / n);
  }
  frames.push(last);
  return {
    // The nearest float32 time to 0.3 is slightly late. Finish the snap
    // just before its nominal frame so a player at t=0.3 is fully seated.
    times: frames.map((f) => (entry > 0 && f === entry ? f / fps - 1e-7 : f / fps)),
    tracks: tracks.map((t) => ({ mount: t.mount, samples: frames.map((f) => atFrame(t, f, entry)) })),
  };
}
export function poseSwing(swing: Swing, time: number) {
  const f = Math.max(0, Math.min(time * swing.fps, swing.tracks[0].samples.length - 1));
  for (const track of swing.tracks) {
    const { node } = track.mount,
      { position, rotation } = atFrame(track, f, swing.entry);
    node.position.copy(position);
    node.quaternion.copy(rotation);
    node.updateMatrixWorld(true);
  }
}
