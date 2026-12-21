import * as T from "three";
import { applyJoints, type ManagedJoint } from "../../packages/viewer/kinematics.ts";
import type { BlueprintJoint } from "../../packages/simulation/types.ts";
import type { Definition } from "./kernel.ts";
import { type Body, type Room, type Transform, snapshot } from "./world.ts";

export type MovementBlueprint = {
  name?: string;
  category?: string;
  parts: {id: string; parent?: string | null; label?: string; role?: string}[];
  joints?: BlueprintJoint[];
};

// Keep authored body graphs and coupled machines intact. The legacy kernel
// collapses nested, independently sliding subassemblies into a single body
// whenever even one joint names a root. Restore those roots as pick targets.
export function separateSlides(bp: MovementBlueprint, defs: Definition[]) {
  if (defs.length !== 1 || defs[0].basis !== "assembly") return defs;
  const parents = new Map(bp.parts.map(p => [p.id, p.parent]));
  const grouped = new Map<string, string[]>();
  const root = (part: string) => {
    let id = part;
    const seen = new Set<string>();
    while (parents.get(id) && !seen.has(id)) {
      seen.add(id);
      id = parents.get(id)!;
    }
    return id;
  };
  for (const {id} of bp.parts) {
    const key = root(id);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(id);
  }
  const joints = bp.joints || [];
  if (grouped.size < 2 || grouped.size > 128 ||
      !joints.some(j => j.kind === "slide" && !j.parent_joint && !j.driven_by &&
        Math.abs(j.axis[1]) < 1e-5 && j.part_ids.some(id => (grouped.get(id)?.length || 0) > 1)) ||
      joints.some(j => j.parent_joint || j.driven_by || new Set(j.part_ids.map(root)).size !== 1)) return defs;
  return [...grouped].map(([id, parts]): Definition => ({
    id, parts, basis: "separate", mode: "surface", demonstrations: [],
    joints: joints.filter(j => j.part_ids.some(pid => parts.includes(pid))).map(j => j.id),
  }));
}

function beneath(mesh: T.Object3D, node: T.Object3D) {
  for (let p = mesh.parent; p; p = p.parent) if (p === node) return true;
  return false;
}

// One horizontal guide must own the complete moving body and no other mesh.
// Never free an enclosed, driven, articulated, authored-fixed or locked part.
export function guide(room: Room, b: Body, joints: ManagedJoint[]) {
  if (b.locked || b.attached || b.dynamic || b.def.mode !== "surface" || b.def.joints.length !== 1) return;
  const j = joints.find(j => j.def.id === b.def.joints[0]);
  if (!j || j.def.kind !== "slide" || j.def.parent_joint || j.def.driven_by ||
      !(j.def.range[1] > j.def.range[0]) || Math.hypot(...j.def.axis) < 1e-6 ||
      joints.some(k => k.def.parent_joint === j.def.id || k.def.driven_by?.driver === j.def.id) ||
      !b.members.every(m => beneath(m.mesh, j.pivotGroup)) ||
      room.bodies.some(o => o !== b && o.members.some(m => beneath(m.mesh, j.pivotGroup)))) return;
  const axis = j.axis.clone();
  if (j.pivotGroup.parent) axis.transformDirection(j.pivotGroup.parent.matrixWorld);
  if (Math.abs(axis.y) > 1e-5) return;
  return j;
}

export function holdGuides(room: Room, joints: ManagedJoint[]) {
  for (const j of joints) j.heldValue = undefined;
  for (const b of room.bodies) if (b.planar) {
    const j = joints.find(j => j.def.id === b.planar!.joint);
    if (!j || !b.def.joints.includes(j.def.id) || j.def.kind !== "slide" ||
        !Number.isFinite(b.planar.value) || b.planar.value < j.def.range[0] || b.planar.value > j.def.range[1])
      throw Error("The recorded slide does not match this model");
    j.heldValue = b.planar.value;
  }
}

export function observeMovement(room: Room, b: Body, joints: ManagedJoint[]) {
  const rail = guide(room, b, joints);
  const box = room.bounds(b), size = box.getSize(new T.Vector3());
  const carried = room.carried(b);
  const parent = room.byId.get(b.support);
  const grounded = room.supported(b);
  const mode = b.locked ? "fixed" : b.attached ? "attached" : b.planar ? "free_planar"
    : rail ? "rail" : b.def.joints.length ? "guided" : b.def.mode;
  let cover = false, wraps = false;
  const sides = new Set<string>();
  for (const other of room.bodies) {
    if (carried.includes(other)) continue;
    const ob = room.bounds(other);
    const x = Math.min(box.max.x, ob.max.x) - Math.max(box.min.x, ob.min.x);
    const z = Math.min(box.max.z, ob.max.z) - Math.max(box.min.z, ob.min.z);
    const y = Math.min(box.max.y, ob.max.y) - Math.max(box.min.y, ob.min.y);
    if (x > size.x * 0.45 && z > size.z * 0.45 && ob.max.y > box.max.y + 0.0006) {
      cover = true;
      if (y > size.y * 0.25 && (x >= size.x * 0.95 || z >= size.z * 0.95)) wraps = true;
    }
    if (y < size.y * 0.15 || other === parent) continue;
    if (x > size.x * 0.4 && z > -0.02 && z < size.z * 0.1)
      sides.add(ob.max.z < box.max.z ? "front" : "back");
    if (z > size.z * 0.4 && x > -0.02 && x < size.x * 0.1)
      sides.add(ob.max.x < box.max.x ? "left" : "right");
  }
  const enclosed = wraps || (sides.has("left") && sides.has("right")) ||
    (sides.has("front") && sides.has("back")) || (cover && sides.size >= 1);
  const clearance = room.clearance(b);
  const state = { ...snapshot(b), mode, joints:[...b.def.joints] };
  return {
    observation: {
      current_movement_mode: mode,
      open_support_plane: grounded && !cover && !enclosed,
      grounded_on_support: grounded,
      free_top_clearance: !cover,
      enclosed_channel: enclosed,
      linear_slide_housing: !!rail && enclosed,
      attached_to_parent: b.attached,
      support_is_enclosed_slot: enclosed || b.def.mode === "contained",
      untouched_siblings: room.bodies.filter(o => !carried.includes(o)).map(o => o.def.id),
      current_state: { [b.def.id]: state },
    },
    checks: {
      support_contact_preserved: grounded,
      collision_clearance_ok: clearance.ok,
      collision_pair_count: clearance.pairs,
      ...(clearance.distance === undefined ? {} : { collision_clearance_mm: clearance.distance * 1000 }),
    }
  };
}

export function beginPlanar(room: Room, b: Body, joints: ManagedJoint[], values: Record<string, number>, scale: number) {
  const {observation, checks} = observeMovement(room, b, joints);
  const rail = guide(room, b, joints);
  if (!rail || b.planar || !observation.open_support_plane || !checks.collision_clearance_ok)
    throw Error("Keep this constraint. An independent slide, open support and clearance are required.");
  const value = values[rail.def.id];
  if (!Number.isFinite(value) || value < rail.def.range[0] || value > rail.def.range[1])
    throw Error("Slide position is unavailable");
  // Pulling a drawer all the way out can hide its housing. Inspect both
  // original stops too, with the actual guide transform, before freeing it.
  const place = (v: number) => {
    applyJoints([rail],{[rail.def.id]:v},scale);
    room.sync([b]);
    room.rebuild(b);
  };
  try {
    for (const stop of rail.def.range) if (stop !== value) {
      place(stop);
      const {observation: atStop} = observeMovement(room,b,joints);
      if (atStop.enclosed_channel || !atStop.free_top_clearance)
        throw Error("Keep the guide. Its original travel enters a housing.");
    }
  } finally {
    place(value);
  }
  b.planar = { joint:rail.def.id, value };
  holdGuides(room, joints);
  return {observation, checks};
}

// Exercise the same contact-constrained motion as dragging. Demonstrate
// non-collinear travel and yaw independently, restoring the precise entry
// state between probes. A rule change alone does not establish improvement.
export function probePlanar(room: Room, b: Body) {
  if (!b.planar || !room.planarSafe(b)) return false;
  const start = room.save();
  const distance = Math.min(0.015, Math.max(0.001, Math.min(b.size.x, b.size.z) * 0.04));
  const attempt = (axis:"x"|"z"|"yaw") => {
    for (const direction of [1, -1]) {
      const pos = b.p.clone(), rot = b.q.clone();
      if (axis === "yaw") rot.premultiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0), direction * 0.04));
      else pos[axis] += direction * distance;
      const reached = room.move(b,pos,rot) && b.p.distanceTo(pos) < 1e-6 && b.q.angleTo(rot) < 1e-5;
      room.restore(start);
      if (reached) return true;
    }
    return false;
  };
  try {
    return attempt("x") && attempt("z") && attempt("yaw");
  } finally {
    room.restore(start);
  }
}

export function sameTransform(left: Transform, right: Transform) {
  return left.locked === right.locked && left.support === right.support && left.attached === right.attached &&
    left.planar?.joint === right.planar?.joint && left.planar?.value === right.planar?.value &&
    new T.Vector3().fromArray(left.p).distanceTo(new T.Vector3().fromArray(right.p)) < 1e-6 &&
    new T.Quaternion().fromArray(left.q).normalize().angleTo(new T.Quaternion().fromArray(right.q).normalize()) < 1e-5;
}
