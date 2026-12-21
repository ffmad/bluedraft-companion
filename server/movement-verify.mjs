// No browser checks or meshes enter the verifier. Rebuild the current project
// independently, then replay the proposed operation through HandsOn physics.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import * as T from "three";
import {buildComponentRelationshipPlan, sha256Hex} from "@bluedraft/brain/component-plan.mjs";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { applyJoints, bindJoints, matchMesh } from "../packages/viewer/kinematics.ts";
import { inferBodies } from "../src/mechanics/kernel.ts";
import { Room, physics } from "../src/mechanics/world.ts";
import { validatePose } from "../src/mechanics/take.ts";
import { separateSlides, beginPlanar, observeMovement, probePlanar, sameTransform } from "../src/mechanics/planar.ts";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = obj => sha(JSON.stringify(obj));
let kernel;
async function model(glb) {
  if (!(glb instanceof Uint8Array) || glb.byteLength < 20 || glb.byteLength > 256 * 1024 ** 2)
    throw Error("Current GLB required");
  const manager = new T.LoadingManager();
  manager.setURLModifier(() => { throw Error("External model resources are disabled"); });
  const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  loader.register(parser => ({
    name: "MovementGeometry",
    beforeRoot() {
      const json = parser.json;
      if (json.buffers?.some(b => b.uri) || json.skins?.length || !json.meshes?.length || json.meshes.length > 2048)
        throw Error("Only self-contained rigid models can be verified");
      // Discard draw-only resources before the loader requests images.
      for (const mesh of json.meshes) for (const primitive of mesh.primitives) delete primitive.material;
      json.animations = [];
    },
  }));
  return loader.parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), "");
}

export async function createMovementScene(blueprint, glb) {
  kernel ??= readFile(new URL("../src/mechanics/kernel.wasm",import.meta.url))
    .then(bytes => WebAssembly.instantiate(bytes)).then(r => r.instance.exports);
  const [wasm, R, gltf] = await Promise.all([kernel, physics(), model(glb)]);
  const root = gltf.scene, meshes = [];
  root.updateMatrixWorld(true);
  const parts = blueprint.parts, validIds = new Set(parts.map(p=>p.id));
  root.traverse(mesh => {
    if (!mesh.isMesh) return;
    if (mesh.isSkinnedMesh || mesh.isInstancedMesh || !mesh.geometry.getAttribute("position"))
      throw Error("Unsupported collision geometry");
    let {partId} = matchMesh(parts, mesh.name || mesh.parent?.name || "mesh", mesh);
    for (let n = mesh; n && n !== root && !validIds.has(partId); n = n.parent) {
      const i = gltf.parser.associations.get(n)?.nodes;
      const name = i == null ? n.userData?.name : gltf.parser.json.nodes?.[i]?.name;
      if (name) partId = matchMesh(parts, name).partId;
    }
    if (!validIds.has(partId)) throw Error("Unbound collision geometry");
    meshes.push({mesh, partId, baseLocalPos:mesh.position.clone()});
  });
  const scale = {m:1,cm:0.01,mm:0.001}[blueprint.units];
  if (!scale || !meshes.length || meshes.length > 2048) throw Error("Missing movement geometry or units");
  const values = {};
  const joints = bindJoints(root, blueprint.joints || [], meshes, scale, values, parts);
  applyJoints(joints,values,scale);
  const defs = separateSlides(blueprint,inferBodies(wasm,blueprint));
  const room = new Room(R,defs,meshes,{});
  return {room,joints,values,scale};
}

// Reuse the canonical movement normalization, preserving exact body IDs.
// This non-emittable plan describes the measured pose. Keep original stops
// and the full slide vector in motion, separate from the permitted axes.
function movementPlan(room, b, joints, initial, observation, sourceDigest, baseHash, scale) {
  const joint = joints.find(j => j.def.id === b.planar.joint);
  const axis = joint.axis.clone();
  if (joint.pivotGroup.parent) axis.transformDirection(joint.pivotGroup.parent.matrixWorld);
  const guideAxis = Math.abs(axis.z) < 1e-6 ? ["x"] : Math.abs(axis.x) < 1e-6 ? ["z"] : [];
  const coreParts = room.bodies.map((body,i) => ({
    id:"body_"+i, part_id:"body_"+i, grounded:room.supported(body),
    physics:{ support_surface_id:body.support || "floor" },
    permitted_movement:{
      mode:body === b ? "rail" : body.locked ? "fixed" : "custom",
      support_id:body.support || "floor", linear_axes:body === b ? guideAxis : [],
      open_support_plane:body === b && observation.open_support_plane,
      protected_siblings:body === b ? observation.untouched_siblings : [],
    },
  }));
  const normalized = buildComponentRelationshipPlan({
    sourceDigest, modality:"movement", sourceHashKind:"glb_sha256", coreParts,
    producer:"HandsOn", emitEligible:false, scaleStatus:"calibrated",
  });
  // Exclude image and layout defaults. This evidence only addresses motion.
  const entities = room.bodies.map((body,i) => {
    const e = normalized.entities.find(item => item.id === "body_"+i);
    return {
      id:body.def.id,part_id:body.def.id,grounded:e.grounded,
      epistemic_class:"observed_evidence",observed_status:"observed",
      physics:e.physics,permitted_movement:e.permitted_movement,
    };
  });
  const body = {
    schema:normalized.schema,model_version:2,modality:"movement",producer:"HandsOn",emit_eligible:false,
    revision:baseHash,source_digest:sourceDigest,source_hash_kind:"glb_sha256",units:"m",entities,
    user_overrides:normalized.user_overrides,hard_rules:[],user_preferences:[],constraints:[],
    epistemic_summary:{observed_evidence:entities.length,inference:0,hard_rule:0,user_preference:0},
    motion:[{target_id:b.def.id,joint:joint.def.id,axis:axis.toArray(),range:joint.def.range.map(v=>v*scale),
      value:b.planar.value*scale,pose:initial[room.bodies.indexOf(b)]}],
  };
  const plan_digest = sha256Hex(body);
  return {plan_digest,plan_id:"bplan_"+plan_digest.slice(0,16),...body};
}

export async function verifyMovement({blueprint, glb, movement, targetIds}) {
  if (!blueprint?.spec_hash || movement?.revision !== blueprint.spec_hash ||
      movement.kind !== "free_planar" || !Array.isArray(targetIds) || targetIds.length !== 1)
    throw Error("Movement revision, operation or target changed");
  const {room, joints, values, scale} = await createMovementScene(blueprint,glb);
  try {
    const b = room.byId.get(targetIds[0]), {before,after} = movement;
    if (!b || !Array.isArray(movement.ids) || movement.ids.length !== room.bodies.length ||
        room.bodies.some((o,i) => o.def.id !== movement.ids[i])) throw Error("Movement body graph changed");
    for (const pose of [before,after]) {
      if (!validatePose(pose,room,joints.length,0) ||
          joints.some(({def},i) => pose.joints[i] < def.range[0] || pose.joints[i] > def.range[1]))
        throw Error("Invalid movement pose");
    }
    if (before.joints.some((v,i) => v !== after.joints[i])) throw Error("Unrelated joint changed");
    // A client pose cannot remove source constraints or a fixed obstacle,
    // reparent siblings into the moving set, or invent a previous override.
    for (const [i,body] of room.bodies.entries()) {
      const start = before.objects[i], original = room.original[i];
      if (start.planar || start.support !== original.support || start.attached !== original.attached ||
          (original.locked && !sameTransform(original,start)) || (body === b && start.locked))
        throw Error("Movement does not preserve the authored constraints");
    }
    // Recheck the original housing before applying any client offsets.
    // Moving the casing out of the way must not turn a drawer into furniture.
    beginPlanar(room,b,joints,values,scale);
    b.planar = undefined;
    for (const j of joints) j.heldValue = undefined;
    joints.forEach(({def},i) => {values[def.id] = before.joints[i];});
    applyJoints(joints,values,scale);
    room.restore(before.objects);
    room.bodies.forEach(o => room.rebuild(o));
    const initial = room.save();
    const baseline = beginPlanar(room,b,joints,values,scale);
    const sourceDigest = sha(glb);
    const current = {objects:initial,joints:before.joints};
    const baseHash = digest([sourceDigest,blueprint.spec_hash,targetIds,current]);
    const plan = movementPlan(room,b,joints,initial,baseline.observation,sourceDigest,baseHash,scale);
    baseline.observation.current_state = {[b.def.id]:plan.entities.find(e=>e.id===b.def.id).permitted_movement};
    const verified = probePlanar(room,b);
    if (!verified) throw Error("No safe planar travel and yaw at the selected position");
    const moving = new Set(room.carried(b));
    const desired = after.objects[room.bodies.indexOf(b)];
    const path = movement.path ?? [];
    if (!Array.isArray(path) || path.length > 1024) throw Error("Movement path too long");
    let travel = 0;
    for (const point of [...path,desired]) {
      if (!Array.isArray(point?.p) || point.p.length !== 3 || !point.p.every(Number.isFinite) ||
          !Array.isArray(point?.q) || point.q.length !== 4 || !point.q.every(Number.isFinite) ||
          Math.abs(Math.hypot(...point.q)-1)>1e-5) throw Error("Invalid movement step");
      const pos = new T.Vector3().fromArray(point.p), rot = new T.Quaternion().fromArray(point.q).normalize();
      travel += pos.distanceTo(b.p) + rot.angleTo(b.q)*b.size.length()/2;
      if (travel > 12 || !room.move(b,pos,rot))
        throw Error("The requested placement exceeds the safe preview boundary");
    }
    const final = room.save();
    if (final.some((o,i)=>!sameTransform(o,after.objects[i]))) throw Error("Preview differs from verified placement");
    const preserved = room.bodies.every((o,i)=>moving.has(o) || sameTransform(initial[i],final[i]));
    const result = observeMovement(room,b,joints);
    if (!preserved || !result.checks.support_contact_preserved || !result.checks.collision_clearance_ok ||
        result.observation.current_movement_mode !== "free_planar" || !result.observation.open_support_plane)
      throw Error("Missing or regressed movement evidence");
    const checks = {
      ...result.checks,
      collision_clearance_ok:result.checks.collision_pair_count ? result.checks.collision_clearance_ok : "not_applicable",
      untouched_siblings_preserved:preserved,
      objective_improvements:["verified_xz_translation_and_yaw"],
    };
    const output = {objects:final,joints:after.joints};
    return {
      before:current, after:output, sourceDigest,
      baseHash, plan,
      outputHash:digest([sourceDigest,blueprint.spec_hash,targetIds,output]),
      observation:baseline.observation, checks, patch:null,
      measuredEffects:{
        ...checks, improved:verified, before_mode:baseline.observation.current_movement_mode,
        after_mode:result.observation.current_movement_mode,
      },
    };
  } finally {
    room.dispose();
  }
}
