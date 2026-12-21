import * as T from "three";
import { surfaceResolver } from "../../packages/viewer/finish.ts";
import { StageFinishes } from "../../packages/viewer/stageFinishes.ts";
import { SceneScreens } from "./screens";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  applyJoints,
  bindJoints,
  applySequence,
  matchMesh,
  type ManagedJoint,
} from "@bluedraft/viewer/kinematics.ts";
import { defaultJointRestValue, driveJoints, isMomentaryJoint } from "@bluedraft/viewer/stageJoints.ts";
import { computeLayeredExplodeVectors } from "@bluedraft/viewer/explodeLayout.ts";
import type { BlueprintJoint } from "@bluedraft/simulation/types.ts";
import type { BlueprintSequence } from "../types";
import type { Source } from "./library";
import { clipTime, identity, type ClipSetting, type ObjectPose, type StagePose } from "./timeline";
import type { Point } from "@bluedraft/viewer/cameraPath.ts";

export type Motion = {
  name: string;
  label: string;
  duration: number;
  joints: string[];
  sequence?: BlueprintSequence;
  track?: T.AnimationClip;
};
export const readable = (s: string) => s.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());
export function getMotion(actor: Actor, setting: ClipSetting | undefined) {
  return actor.motions.find((c) => c.name === setting?.name);
}
type Part = { mesh: T.Mesh; baseLocalPos: T.Vector3; partId: string; offset: T.Vector3 };
const vec = (box: T.Box3) => box.getSize(new T.Vector3());
export function dimensions(box: T.Box3) {
  return Math.max(1e-6, ...vec(box).toArray());
}
export function baseOf(box: T.Box3) {
  const p = box.getCenter(new T.Vector3());
  p.y = box.min.y;
  return p;
}
export function disposeTree(root: T.Object3D) {
  const materials = new Set<T.Material>(),
    textures = new Set<T.Texture>(),
    geometry = new Set<T.BufferGeometry>();
  root.traverse((o) => {
    const m = o as T.Mesh;
    if (m.geometry) geometry.add(m.geometry);
    if (m.material) for (const mat of [m.material].flat()) materials.add(mat);
    if ((m as T.SkinnedMesh).isSkinnedMesh) (m as T.SkinnedMesh).skeleton?.dispose();
  });
  for (const g of geometry) g.dispose();
  for (const mat of materials) {
    for (const v of Object.values(mat)) if (v?.isTexture) textures.add(v);
    mat.dispose();
  }
  for (const t of textures) {
    if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap) t.image.close();
    t.dispose();
  }
}
export class Actor {
  node = new T.Group();
  rest: ObjectPose = identity();
  joints: BlueprintJoint[] = [];
  rig: ManagedJoint[] = [];
  motions: Motion[] = [];
  unit = 0.001;
  parts: Part[] = [];
  mixer?: T.AnimationMixer;
  current?: T.AnimationAction;
  currentMotion?: Motion;
  linked = false;
  size: T.Vector3;
  canSpread = false;
  screens?: SceneScreens;
  constructor(
    public id: string,
    public label: string,
    public root: T.Object3D,
    public source: Source,
    public origin: T.Vector3,
    clips: T.AnimationClip[],
  ) {
    this.linked = id !== source.ref.id;
    this.node.name = label;
    const box = new T.Box3().setFromObject(root);
    if (box.isEmpty()) throw Error("The model has no visible surfaces.");
    const center = baseOf(box);
    this.size = vec(box);
    const bp = this.linked ? null : source.blueprint;
    const w = bp?.envelope?.width,
      r = w ? this.size.x / w : 0;
    this.unit = r
      ? r < 0.004
        ? 0.001
        : r < 0.04
          ? 0.01
          : 1
      : bp?.units === "m"
        ? 1
        : bp?.units === "cm"
          ? 0.01
          : 0.001;
    this.joints = bp?.joints || [];
    const inputs: Parameters<typeof computeLayeredExplodeVectors>[0] = [];
    root.traverse((obj) => {
      const mesh = obj as T.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      const tag = matchMesh(bp?.parts || [], mesh.name || mesh.parent?.name || "mesh", mesh);
      this.parts.push({ mesh, baseLocalPos: mesh.position.clone(), partId: tag.partId, offset: new T.Vector3() });
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (!this.linked)
        inputs.push({
          index: inputs.length,
          meshName: mesh.name,
          partId: tag.partId,
          role: tag.role,
          rawExplodeVec: tag.explodeVec,
          worldBox: mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld),
        });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (const mat of [mesh.material].flat())
        if ((mat as T.MeshStandardMaterial).map) (mat as T.MeshStandardMaterial).map!.anisotropy = 4;
    });
    if (bp?.sim?.displays?.length && !source.linked) this.screens = new SceneScreens(this, bp.sim);
    this.canSpread =
      !this.linked &&
      !source.linked &&
      inputs.length > 1 &&
      inputs.length <= 512 &&
      !this.parts.some((p) => (p.mesh as T.SkinnedMesh).isSkinnedMesh);
    this.rest = identity(center.clone().sub(origin).toArray());
    this.rest.joints = Object.create(null);
    if (this.joints.length) {
      this.rig = bindJoints(root, this.joints, this.parts, this.unit, this.rest.joints);
      for (const seq of bp?.sequences || []) {
        if (seq.duration_s > 0 && seq.steps.length)
          this.motions.push({
            name: "seq:" + seq.id,
            label: seq.label || readable(seq.id),
            duration: seq.duration_s,
            joints: [...new Set(seq.steps.map((st) => st.joint))],
            sequence: seq,
          });
      }
      const drivers = this.joints.filter((j) => !j.driven_by);
      if (drivers.length) {
        const steps = drivers.flatMap((j, i) => {
          const from = defaultJointRestValue(j),
            [lo, hi] = j.range,
            to = from - lo > hi - from ? lo : hi;
          const t = 0.18 + (1.52 * i) / drivers.length;
          return j.kind === "spin" && hi - lo >= 359
            ? [{ joint: j.id, start_s: 0, duration_s: 5, from, to: from + 360, easing: "linear" as const }]
            : isMomentaryJoint(j)
              ? [{ joint: j.id, start_s: t + 0.6, duration_s: 0.8, from, to, easing: "pulse" as const }]
              : [
                  { joint: j.id, start_s: t, duration_s: 1.48, from, to },
                  { joint: j.id, start_s: 3.32, duration_s: 1.5, from: to, to: from },
                ];
        });
        this.motions.push({
          name: "profile",
          label: "Move parts",
          duration: 5,
          joints: drivers.map((j) => j.id),
          sequence: { id: "profile", label: "Move parts", steps, duration_s: 5 },
        });
      }
    }
    if (this.canSpread) {
      const vectors = computeLayeredExplodeVectors(inputs, {
        bpToWorld: this.unit,
        modelBox: box,
        modelRadius: vec(box).length() * 0.5,
      });
      this.parts.forEach((p, i) => p.offset.copy(vectors.layeredWorldOffsets[i]));
    }
    for (const [i, c] of clips.entries())
      if (c.duration > 0)
        this.motions.push({
          name: "glb:" + i,
          label: readable(c.name || "Clip " + (i + 1)),
          duration: c.duration,
          joints: this.joints.map((j) => j.id),
          track: c,
        });
    // Preserve glTF's own node transforms, including channels targeting a scene
    // root. A separate parent carries the floor-centred stage transform.
    const anchor = new T.Group();
    anchor.position.copy(center).negate();
    anchor.add(root);
    this.node.add(anchor);
    this.apply(this.rest, undefined, 0);
  }
  values(pose: ObjectPose, setting: ClipSetting | undefined, frame: number) {
    const values = Object.assign(Object.create(null), this.rest.joints, pose.joints);
    const motion = getMotion(this, setting);
    if (setting && motion?.sequence)
      applySequence(motion.sequence, clipTime(setting, motion.duration, frame), this.joints, values);
    if (this.joints.some((j) => j.driven_by)) {
      const prev = new Map<string, boolean>(),
        triggers = new Set<string>();
      for (const j of this.joints)
        if (!j.driven_by) driveJoints(j.id, this.joints, values, prev, triggers, () => {});
    }
    return values as Record<string, number>;
  }
  apply(pose: ObjectPose, setting: ClipSetting | undefined, frame: number) {
    const motion = getMotion(this, setting);
    if (motion !== this.currentMotion) {
      this.current?.stop();
      this.current = undefined;
      this.currentMotion = motion;
      if (motion?.track) {
        applyJoints(this.rig, this.rest.joints, this.unit);
        if (this.canSpread) for (const p of this.parts) p.mesh.position.copy(p.baseLocalPos);
        this.mixer ??= new T.AnimationMixer(this.root);
        this.current = this.mixer.clipAction(motion.track).reset().setLoop(T.LoopOnce, 1);
        this.current.clampWhenFinished = true;
        this.current.play();
      }
    }
    this.node.position.fromArray(pose.at);
    this.node.scale.setScalar(pose.size);
    this.node.rotation.set(...(pose.rotation.map((v) => (v * Math.PI) / 180) as Point), "YXZ");
    if (this.current && motion && setting) {
      this.current.paused = true;
      this.current.time = clipTime(setting, motion.duration, frame);
      this.mixer!.update(0);
    } else {
      if (this.rig.length) applyJoints(this.rig, this.values(pose, setting, frame), this.unit);
      if (this.canSpread) {
        const offset = new T.Vector3(),
          inverse = new T.Matrix3();
        for (const p of this.parts) {
          p.mesh.position.copy(p.baseLocalPos);
          if (!pose.spread || !p.mesh.parent) continue;
          p.mesh.parent.updateWorldMatrix(true, false);
          inverse.setFromMatrix4(p.mesh.parent.matrixWorld).invert();
          offset
            .copy(p.offset)
            .applyQuaternion(this.node.quaternion)
            .multiplyScalar(pose.size * pose.spread)
            .applyMatrix3(inverse);
          p.mesh.position.add(offset);
        }
      }
    }
    this.node.updateMatrixWorld(true);
  }
  bounds() {
    return new T.Box3().setFromObject(this.node);
  }
  dispose() {
    this.screens?.dispose();
    this.mixer?.stopAllAction();
    this.mixer?.uncacheRoot(this.root);
    this.node.removeFromParent();
    disposeTree(this.node);
  }
}
export function createActors(source: Source, gltf: GLTF) {
  const root = gltf.scene;
  const finishes = new StageFinishes();
  finishes.mount(root, surfaceResolver(source.surfaceHints));
  finishes.apply(source.look);
  root.updateMatrixWorld(true);
  const box = new T.Box3().setFromObject(root);
  if (box.isEmpty() || !Number.isFinite(box.min.x + box.max.x)) throw Error("No bounded 3D mesh is available.");
  const origin = baseOf(box);
  const items: Actor[] = [];
  // Only explicitly linked placements are independent actors. Structural meshes
  // remain grouped and no geometry is inferred from a name or a material.
  const linked =
    source.linked && !gltf.animations.length
      ? root.children.filter((child) => child.userData.bluedraft && !new T.Box3().setFromObject(child).isEmpty())
      : [];
  const hasBase = root.children.some((c) => !linked.includes(c) && !new T.Box3().setFromObject(c).isEmpty());
  if (hasBase)
    for (const [i, c] of linked.entries()) {
      c.removeFromParent();
      items.push(
        new Actor(
          source.ref.id + "/" + i,
          readable(c.userData.name || c.name || "Item " + (i + 1)),
          c,
          source,
          origin,
          [],
        ),
      );
    }
  const base = new Actor(source.ref.id, source.name, root, source, origin, gltf.animations);
  return [base, ...items];
}
export function defaults(items: Actor[], shift = new T.Vector3()): StagePose["objects"] {
  return Object.fromEntries(
    items.map((a) => [
      a.id,
      {
        ...a.rest,
        at: shift
          .clone()
          .add(new T.Vector3(...a.rest.at))
          .toArray(),
      },
    ]),
  );
}
