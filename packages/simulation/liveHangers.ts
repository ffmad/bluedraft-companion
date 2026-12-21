import { Box3, Matrix4, Mesh, Object3D, Quaternion, Vector3 as V } from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { hull, ports, type Mount } from "./hanging.ts";
import { applyWorld } from "./webbing.ts";
import { stepSeconds } from "./ribbon.ts";

const cm = 100,
  axis = new V(0, 0, 1);
const mm = (root: Object3D, p: unknown) =>
  Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)
    ? new V().fromArray(p).multiplyScalar(0.001).applyMatrix4(root.matrixWorld)
    : undefined;
const delta = (point: V, at: V, q: Quaternion) =>
  new Matrix4().makeRotationFromQuaternion(q).setPosition(at.clone().sub(point.clone().applyQuaternion(q)));

// A mobile hanging from a moving support. Solve in the translating support
// frame so changes of velocity excite each payload without resetting its pose.
export function liveHangers(R: typeof RAPIER, root: Object3D, mounts: Mount[], panel: Mesh[], adapter?: Object3D) {
  const port = ports(root)[0];
  if (!port) return;
  const anchor = port.center;
  const world = new R.World({ x: 0, y: -981, z: 0 });
  const events = new R.EventQueue(true);
  const touched = new Set<string>();
  const rest = new Map<Object3D, Matrix4>();
  const byBody = new Map<number, string>();
  const point = (n: Object3D) => mm(root, n.userData.pivot_mm);
  const carrier = [port.node];
  const rings: Object3D[] = adapter ? [adapter] : [];
  const fixed = world.createRigidBody(R.RigidBodyDesc.fixed());
  const origin = anchor.clone().multiplyScalar(cm);
  world.timestep = stepSeconds / 3;
  world.numSolverIterations = 10;
  const shared = world.createRigidBody(
    R.RigidBodyDesc.dynamic()
      .setTranslation(origin.x, origin.y, origin.z)
      .setLinearDamping(3)
      .setAngularDamping(5)
      .setCanSleep(false),
  );
  world.createCollider(R.ColliderDesc.ball(0.6).setTranslation(0, -2, 0).setMass(0.7).setCollisionGroups(0), shared);
  world.createImpulseJoint(R.JointData.revolute(origin, new V(), axis), fixed, shared, true);
  const mountsHere = mounts.map((m) => {
    m.node.updateWorldMatrix(true, true);
    return { m, parts: [m.node, ...(m.hardware ?? [])], box: new Box3().setFromObject(m.node, true) };
  });
  // Secondary pieces can be sibling nodes in glTF. Follow the matching
  // material pivot, including bail/tether hardware inside a two-ended link.
  root.traverse((n) => {
    const p = point(n);
    if (!p || mounts.some((m) => m.node === n) || n.userData.attachment === "fixed") return;
    if (p.distanceTo(anchor) < 0.001) {
      rings.push(n);
      return;
    }
  });
  function remember(n: Object3D) {
    n.updateWorldMatrix(true, false);
    rest.set(n, n.matrixWorld.clone());
  }
  for (const n of [...carrier, ...rings]) remember(n);
  const items = mountsHere.map(({ m, parts, box }) => {
    parts.forEach(remember);
    const p = m.anchor.clone().multiplyScalar(cm);
    const rb = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y, p.z)
        .setLinearDamping(4.6)
        .setAngularDamping(5.8)
        .setCcdEnabled(false)
        .setCanSleep(false),
    );
    byBody.set(rb.handle, m.id);
    m.node.traverse((n) => {
      const mesh = n as Mesh;
      if (!mesh.isMesh) return;
      const pts = hull(mesh, m.anchor);
      if (!pts) return;
      const c = R.ColliderDesc.roundConvexHull(pts, 0.028);
      if (c)
        world.createCollider(
          c
            .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
            .setContactForceEventThreshold(0.00001)
            .setDensity(0.01)
            .setRestitution(0.16)
            .setFriction(0.44),
          rb,
        );
    });
    if (!rb.numColliders()) world.createCollider(R.ColliderDesc.ball(0.3).setTranslation(0, -0.65, 0).setMass(0.1), rb);
    world.createImpulseJoint(R.JointData.spherical(p.clone().sub(origin), new V()), shared, rb, true);
    return { rb, m, parts, box };
  });
  // Only retain the panel triangles in reach of a pendant. The fabric and
  // attachments travel in the same support frame for these local contacts.
  if (items.length) {
    const sweep = new Box3();
    for (const { box } of items) sweep.union(box);
    sweep.expandByScalar(0.035);
    const xyz: number[] = [],
      ix: number[] = [];
    for (const mesh of panel) {
      const g = mesh.geometry,
        v = new V(),
        base = xyz.length / 3;
      for (let i = 0; i < g.attributes.position.count; i++) {
        mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).multiplyScalar(cm);
        xyz.push(v.x, v.y, v.z);
      }
      const tri = new Box3();
      for (let j = 0; j + 2 < (g.index?.count ?? g.attributes.position.count); j += 3) {
        tri.makeEmpty();
        for (let k = 0; k < 3; k++)
          tri.expandByPoint(v.fromArray(xyz, 3 * (base + (g.index?.getX(j + k) ?? j + k))).multiplyScalar(1 / cm));
        if (tri.intersectsBox(sweep)) for (let k = 0; k < 3; k++) ix.push(base + (g.index?.getX(j + k) ?? j + k));
      }
    }
    if (ix.length)
      world.createCollider(
        R.ColliderDesc.trimesh(new Float32Array(xyz), new Uint32Array(ix)).setFriction(0.38).setRestitution(0.04),
        fixed,
      );
  }
  const q = (rb: RAPIER.RigidBody) => {
    const r = rb.rotation();
    return new Quaternion(r.x, r.y, r.z, r.w).normalize();
  };
  function push(rb: RAPIER.RigidBody, d: V) {
    const w = rb.angvel(),
      speed = new V(w.x, w.y, w.z),
      arm = rb.worldCom(),
      p = rb.translation();
    d.add(speed).clampLength(0, 12).sub(speed);
    rb.setAngvel(speed.add(d), true);
    rb.setLinvel(d.cross(new V(arm.x - p.x, arm.y - p.y, arm.z - p.z)).add(rb.linvel()), true);
  }
  function set(n: Object3D, t: Matrix4) {
    applyWorld(n, t.clone().multiply(rest.get(n)!));
  }
  return {
    touched,
    items,
    anchor,
    shared,
    rings,
    rest,
    flick(id: string) {
      const i = items.find((i) => i.m.id === id);
      if (i) push(i.rb, new V(-6, 1.2, 9));
    },
    step(a: V) {
      if (!items.length) return;
      world.gravity = { x: -a.x * cm, y: (-9.81 - a.y) * cm, z: -a.z * cm };
      for (let j = 0; j < 3; j++) {
        const r = q(shared),
          d = new V();
        push(
          shared,
          d.set(0, 0, -r.z * Math.sign(r.w) * (240 + Math.max(0, Math.abs(r.z) - 0.18) * 20000) * world.timestep),
        );
        for (const { rb } of items) {
          const z = q(rb),
            sign = Math.sign(z.w),
            k = Math.max(0, 2 * Math.acos(Math.min(1, Math.abs(z.w))) - 0.34) * 12000;
          push(rb, d.set((330 + k) * z.x, (360 + k) * z.y, (224 + k) * z.z).multiplyScalar(-sign * world.timestep));
        }
        world.step(events);
        events.drainContactForceEvents((e) => {
          const a = byBody.get(world.getCollider(e.collider1()).parent()?.handle ?? -1),
            b = byBody.get(world.getCollider(e.collider2()).parent()?.handle ?? -1);
          if (a && b && a !== b && e.totalForceMagnitude() > 0) touched.add([a, b].sort().join(" ↔ "));
        });
      }
    },
    update(offset: V) {
      const common = delta(anchor, anchor.clone().add(offset), q(shared));
      for (const n of carrier) set(n, new Matrix4().makeTranslation(offset.x, offset.y, offset.z));
      for (const n of rings) set(n, common);
      for (const { m, parts, rb } of items) {
        const at = m.anchor.clone().applyMatrix4(common),
          move = delta(m.anchor, at, q(rb));
        for (const n of parts) set(n, move);
      }
    },
    dispose() {
      for (const [n, m] of rest) applyWorld(n, m.clone());
      events.free();
      world.free();
    },
  };
}
