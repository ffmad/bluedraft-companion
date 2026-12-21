import * as T from "three";
import { weightedBone, reachBone, gait, walkTargets } from "./rig.ts";
import type { Bindable, ManagedJoint } from "../../packages/viewer/kinematics.ts";
import { infer, solve } from "./kernel.ts";
import { applyJoints } from "../../packages/viewer/kinematics.ts";
import { defaultJointRestValue } from "../../packages/viewer/stageJoints.ts";
import { separateSlides, beginPlanar, probePlanar, holdGuides, guide, observeMovement, sameTransform, type MovementBlueprint } from "./planar.ts";
import { Room, draw, delta, physics, type Body } from "./world.ts";
import { copy, sample, signature, download, validatePose, type Frame, type Pose } from "./take.ts";
import { Effects, type Effect } from "./effects.ts";
const V = T.Vector3,
  Q = T.Quaternion,
  up = new V(0, 1, 0),
  rad = Math.PI / 180;
const clamp = T.MathUtils.clamp;
export type Input = {
  root: T.Object3D;
  workspace: string;
  clips: T.AnimationClip[];
  ambient: (on: boolean) => void;
  key: string;
  projectId: string;
  revision: string;
  blueprint: MovementBlueprint;
  meshes: Bindable[];
  joints: ManagedJoint[];
  values: Record<string, number>;
  scale: number;
  canvas: HTMLCanvasElement;
  camera: T.PerspectiveCamera;
  scene: T.Scene;
  active: () => boolean;
  select: (id: string, double: boolean) => void;
  hit: (x: number, y: number) => T.Intersection | undefined;
  pose: () => void;
  render: () => void;
  update: () => void;
  trackCamera: (delta: T.Vector3) => void;
  cancel: () => void;
};
type Tool = "move" | "turn" | "lift" | "tilt" | "drive" | "pose" | "push";
type Drag = {
  currentX?: number;
  currentY?: number;
  x: number;
  y: number;
  id: number;
  touch: boolean;
  hit: T.Vector3;
  start: T.Vector3;
  rot: T.Quaternion;
  pose: Pose;
  body: Body;
  tool: Tool;
  part: string;
  chain: ManagedJoint[];
  marked: boolean;
  time: number;
  speed: T.Vector3;
  bone?: T.Bone;
  multi?: { id: number; angle: number; rot: T.Quaternion };
};
export async function mountHands(ctx: Input, valid: () => boolean) {
  const [initial, R] = await Promise.all([infer(ctx.blueprint), physics()]);
  const defs = separateSlides(ctx.blueprint, initial);
  if (!valid()) return;
  const labels = Object.fromEntries(
    ctx.blueprint.parts.map((p) => [p.id, p.label || ""]).filter(([, l]) => l),
  );
  labels.assembly = ctx.blueprint.name || "Assembly";
  let meshes = ctx.meshes;
  const rig = ctx.meshes.some((m) => (m.mesh as T.SkinnedMesh).isSkinnedMesh);
  if (rig) {
    const root = ctx.root;
    root.updateWorldMatrix(true, true);
    const box = new T.Box3().setFromObject(root).applyMatrix4(root.matrixWorld.clone().invert()),
      size = box.getSize(new V()),
      p = box.getCenter(new V());
    const proxy = new T.Mesh(new T.BoxGeometry(...size.toArray()).translate(p.x, p.y, p.z));
    proxy.parent = root.parent;
    proxy.position.copy(root.position);
    proxy.quaternion.copy(root.quaternion);
    proxy.scale.copy(root.scale);
    defs.splice(0, defs.length, {
      id: "assembly",
      mode: "surface",
      parts: ctx.blueprint.parts.map((p) => p.id),
      joints: [],
      demonstrations: [],
      basis: "rig",
    });
    meshes = [{ mesh: proxy, partId: defs[0].parts[0], baseLocalPos: proxy.position.clone() }];
  }
  if (!rig && defs.some((d) => d.basis === "structure")) {
    for (const def of [...defs]) {
      const source = ctx.blueprint.parts.find((p) => p.id === def.id);
      if (source?.role === "structure" && def.mode !== "fixed") {
        def.mode = "fixed";
        continue;
      }
      if (def.mode === "fixed" || def.joints.length) continue;
      const members = meshes.filter((m) => def.parts.includes(m.partId));
      // Some existing room assets use a single tag for dozens of disconnected objects.
      // Separate spatial islands without cutting multi-mesh items apart.
      if (members.length < 2 || members.length > 160) continue;
      const groups: { bounds: T.Box3; members: Bindable[] }[] = [];
      for (const item of members) {
        const box = new T.Box3().setFromObject(item.mesh).expandByScalar(0.002);
        const cluster = { bounds: box, members: [item] };
        for (let i = groups.length - 1; i >= 0; i--)
          if (groups[i].bounds.intersectsBox(box)) {
            const other = groups.splice(i, 1)[0];
            cluster.bounds.union(other.bounds);
            cluster.members.push(...other.members);
          }
        groups.push(cluster);
      }
      if (groups.length <= 1) continue;
      defs.splice(defs.indexOf(def), 1);
      for (const [i, group] of groups.entries()) {
        const name = def.id + "#" + (i + 1);
        labels[name] = group.members[0].mesh.name.replaceAll("_", " ") || name;
        meshes = meshes.map((m) => (group.members.includes(m) ? { ...m, partId: name } : m));
        defs.push({ ...def, id: name, parts: [name], support: undefined });
      }
    }
  }
  // Fix the body reference frame at the same authored pose on cold, warm
  // and server loads. Loading mid-demo must not redefine the floor or home.
  const rest = Object.fromEntries(ctx.joints.map(j => [j.def.id,defaultJointRestValue(j.def)]));
  applyJoints(ctx.joints, rest, ctx.scale);
  const room = new Room(R, defs, meshes, labels);
  applyJoints(ctx.joints,ctx.values,ctx.scale);
  if (ctx.joints.some(j => ctx.values[j.def.id] !== rest[j.def.id])) {
    room.sync();
    room.bodies.forEach(b => room.rebuild(b));
  }
  if (rig && room.bodies[0]) {
    room.bodies[0].anchor = ctx.root;
    for (const m of ctx.meshes) room.byMesh.set(m.mesh, room.bodies[0]);
  }
  if (!room.bodies.length && !ctx.meshes.some((m) => (m.mesh as T.SkinnedMesh).isSkinnedMesh)) {
    room.dispose();
    return;
  }
  return new Hands(ctx, room);
}
export class Hands {
  active?: Body;
  tool: Tool = "move";
  expanded = false;
  timeline = false;
  open = false;
  recording = false;
  playing = false;
  follow = false;
  smooth = true;
  status = "";
  history: Pose[] = [];
  future: Pose[] = [];
  frames: Frame[] = [];
  previous: Frame[] = [];
  clock = 0;
  private start = 0;
  private accumulator = 0;
  private lastClick = { part: "", time: 0 };
  private lifetime = new AbortController();
  private drag?: Drag;
  private dirty = false;
  private rest: Pose;
  private returns = new Map<ManagedJoint, number>();
  private changed = new Set<Body>();
  private uid: string;
  private key: string;
  private muted = false;
  private disposed = false;
  private bones: T.Bone[] = [];
  private marker?: T.Mesh<T.RingGeometry, T.MeshBasicMaterial>;
  private lastUpdate = 0;
  private physicalTime = 0;
  private origin?: Pose;
  private lastPose?: Pose;
  private ride = 0;
  private gaitPhase = 0;
  private strolling = false;
  private gaitStart?: Pose;
  get canWalk() {
    return this.hasRig && walkTargets(this.bones).length >= 2;
  }
  get walking() {
    return this.strolling;
  }
  get hasSeatedClip() {
    return this.c.clips.some((clip) => /sit|seat|rest/i.test(clip.name));
  }
  get canSit() {
    return (
      this.hasSeatedClip ||
      this.bones.some((b) => /thigh|upperleg/i.test(b.name)) ||
      /seated|sitting/i.test((this.c.blueprint as { description?: string }).description || "")
    );
  }
  get canRemember() {
    return !!this.c.projectId && !!this.c.revision && !!this.c.workspace && !!this.active &&
      !this.hasRig && !this.recording && !this.playing && !this.moving && !this.strolling &&
      !this.returns.size && !this.effect && !this.importing && !this.drag;
  }
  brainProposal?: {
    proposalId: string;
    targetId: string;
    title: string;
    explanation: string;
    classification: string;
    withMemoryUsed: boolean;
    memoryChangedOutcome: boolean;
    beforeSnapshot: Pose;
    beforeTool: Tool;
    path: { p:number[]; q:number[] }[];
    research?: string;
  };
  brainNote = "";
  brainBusy = false;
  private brainEpoch = 0;
  private accepted = new WeakMap<Pose, string>();
  private requestBody(id: string, before: Pose, after: Pose) {
    return {
      projectId:this.c.projectId,
      domain:"behavior",
      targetIds:[id],
      movement:{
        kind:"free_planar", revision:this.c.revision,
        ids:this.states.map(b => b.def.id), before, after, path:this.brainProposal?.path ?? [],
      },
    };
  }
  private async correction(action:"propose"|"decide"|"research", body: object) {
    const response = await fetch("/api/brain/corrections/"+action, {
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body),
      signal:this.lifetime.signal,
    });
    if (!response.ok) throw Error("Server could not verify this movement");
    const data = await response.json();
    if (data?.ok !== true) throw Error("Missing server confirmation");
    return data;
  }
  observeMovementStructure(b: Body) {
    return observeMovement(this.room, b, this.c.joints);
  }
  private prepareMovement() {
    // Demo sliders and simulations can move pivots outside the HandsOn drag
    // loop. Refresh hulls and contact samples before any physical proof.
    this.c.pose();
    this.room.sync();
    this.states.forEach(b => this.room.rebuild(b));
    this.changed.clear();
  }
  restoreBrainPreview() {
    ++this.brainEpoch;
    this.brainBusy = false;
    const prop = this.brainProposal;
    this.brainProposal = undefined;
    if (!prop) return;
    this.abort();
    this.set(prop.beforeSnapshot);
    this.tool = prop.beforeTool;
    this.c.update();
  }
  async proposeBrainMovement(includeCore = true) {
    const b = this.active;
    if (!b || !this.canRemember || this.brainBusy || this.brainProposal) return;
    const epoch = ++this.brainEpoch;
    this.brainBusy = true;
    this.brainNote = "";
    this.c.update();
    const before = this.pose();
    try {
      this.prepareMovement();
      let after: Pose;
      try {
        beginPlanar(this.room,b,this.c.joints,this.c.values,this.c.scale);
        if (!probePlanar(this.room,b)) throw Error("No safe translation and turn here");
        after = this.pose();
      } finally {
        this.set(before,false);
      }
      const data = await this.correction("propose", {
        ...this.requestBody(b.def.id,before,after),
        includeCore, compareMemory:true,
      });
      if (this.disposed || epoch !== this.brainEpoch || this.active !== b) return;
      if (!this.c.active() || !this.matches(before))
        throw Error("The scene changed. Check movement again.");
      const chosen = data.withMemory ?? data;
      const p = chosen?.proposal;
      const ops = p?.patch?.operations;
      if (!chosen?.proposed || !p?.proposal_id || p.status !== "proposed" ||
          p.checks?.protected_constraints_ok !== true ||
          !["objective_improvement","subjective_tradeoff"].includes(p.classification) ||
          !Array.isArray(ops) || ops.length !== 1 || ops[0].target_id !== b.def.id ||
          ops[0].section !== "permitted_movement" || ops[0].before?.mode !== "rail" ||
          ops[0].after?.mode !== "free_planar" || ops[0].after?.allow_rotation_yaw !== true ||
          ops[0].after?.preserve_contacts !== true || ops[0].after?.avoid_collisions !== true ||
          JSON.stringify(ops[0].after?.linear_axes) !== '["x","z"]')
        throw Error("No verified change for this movement");
      this.brainProposal = {
        proposalId:p.proposal_id,
        targetId:b.def.id,
        title:b.title,
        explanation:p.explanation,
        classification:p.classification,
        withMemoryUsed:data.memoryAttributed === true,
        memoryChangedOutcome:data.memoryChangedOutcome === true,
        beforeSnapshot:before, beforeTool:this.tool, path:[],
      };
      this.set(after);
      this.tool = "move";
      this.status = "Preview · Drag or turn, then choose whether to keep";
    } catch (error) {
      if (this.disposed || epoch !== this.brainEpoch) return;
      if (this.brainProposal) this.restoreBrainPreview();
      this.brainNote = error instanceof Error ? error.message : "Movement check unavailable";
      this.status = this.brainNote;
    } finally {
      if (!this.disposed && epoch === this.brainEpoch) {
        this.brainBusy = false;
        this.c.update();
      }
    }
  }

  async researchMovement() {
    const prop = this.brainProposal;
    if (!prop || this.brainBusy || this.drag || this.disposed || !this.active?.planar) return;
    const epoch = ++this.brainEpoch;
    this.brainBusy = true;
    prop.research = "";
    this.c.update();
    const after = this.pose();
    try {
      const result = await this.correction("research", {
        ...this.requestBody(prop.targetId,prop.beforeSnapshot,after), optIn:true,
      });
      if (this.disposed || epoch !== this.brainEpoch || prop !== this.brainProposal) return;
      if (!this.matches(after) || !Number.isInteger(result.tested) || !Number.isInteger(result.excluded) ||
          result.tested < 1 || result.excluded < 0 || typeof result.verified !== "boolean")
        throw Error("Missing case results");
      prop.research = (result.verified ? "Local checks passed" : "Local checks incomplete") +
        " · " + result.tested + " tested · " + result.excluded + " excluded";
    } catch {
      if (epoch === this.brainEpoch) prop.research = "Could not verify the local cases";
    } finally {
      if (!this.disposed && epoch === this.brainEpoch) {
        this.brainBusy = false;
        this.c.update();
      }
    }
  }

  async decideBrainMovement(
    decision: "accepted" | "rejected" | "undone" | "forgotten",
    memoryScope: "this_time_only" | "project" | "personal" = "this_time_only",
  ) {
    const prop = this.brainProposal;
    if (!prop || this.brainBusy || this.drag || this.disposed) return;
    const b = this.room.byId.get(prop.targetId);
    const after = this.pose();
    const body = this.requestBody(prop.targetId,prop.beforeSnapshot,after);
    if (decision !== "accepted") this.restoreBrainPreview();
    const epoch = ++this.brainEpoch;
    this.brainBusy = true;
    this.c.update();
    try {
      const consent = decision === "accepted" && memoryScope !== "this_time_only";
      if (decision === "accepted" &&
          (!b?.planar || this.active !== b || !this.c.active() || !this.room.planarSafe(b)))
        throw Error("Preview no longer valid");
      const data = await this.correction("decide", {
        ...body, proposalId:prop.proposalId, decision, memoryScope, consent,
        idempotencyKey:[prop.proposalId,decision,memoryScope].join(":"),
      });
      if (this.disposed || this.brainEpoch !== epoch) return;
      if (data.proposal?.proposal_id !== prop.proposalId || data.proposal.status !== decision ||
          (decision === "accepted" && data.proposal.consent_scope !== memoryScope) ||
          (consent && (data.learnedRecipe?.tier !== memoryScope || data.learnedRecipe?.status !== "active")))
        throw Error("Decision not confirmed");
      if (decision === "accepted") {
        if (!this.matches(after)) throw Error("The scene changed");
        this.brainProposal = undefined;
        this.accepted.set(prop.beforeSnapshot,prop.proposalId);
        this.push(prop.beforeSnapshot);
        this.status = !consent ? "Applied on this device" :
          memoryScope === "project" ? "Saved to project memory" : "Saved to personal Brain";
        this.save();
      } else this.status = decision === "forgotten" ? "Restored and forgotten" : "Original movement restored";
      this.brainNote = this.status;
    } catch {
      if (this.disposed || this.brainEpoch !== epoch) return;
      this.restoreBrainPreview();
      this.status = this.brainNote = "Original movement restored. Server decision unconfirmed.";
      this.c.update();
    } finally {
      if (!this.disposed && this.brainEpoch === epoch) {
        this.brainBusy = false;
        this.c.update();
      }
    }
  }

  async remember(memoryScope: "this_time_only" | "project" | "personal" = "project") {
    // Placement, lock and attachment edits are local. They are never evidence
    // for a different constraint or a reusable preference.
    if (!this.brainProposal) {
      this.status = this.brainNote = "Check a movement change before choosing memory";
      this.c.update();
      return;
    }
    await this.decideBrainMovement("accepted",memoryScope);
  }
  effect?: Effects;
  wind = 0;
  importing = false;
  get duration() {
    return this.frames.at(-1)?.time || 0;
  }
  get touched() {
    return this.history.length > 0;
  }
  get armed() {
    return !!this.drag?.marked;
  }
  get hasRig() {
    return this.bones.length > 0;
  }
  get vehicle() {
    return this.active?.def.mode === "vehicle" || this.wheels().length >= 2;
  }
  get moving() {
    return this.room.bodies.some((b) => b.dynamic);
  }
  c: Input;
  room: Room;
  constructor(c: Input, room: Room) {
    this.c = c;
    this.room = room;
    this.uid = signature(c.blueprint, c.key);
    this.key = "bd.motion.v1." + this.uid;
    const skin = c.meshes.map((x) => x.mesh as T.SkinnedMesh).find((x) => x.isSkinnedMesh);
    this.bones = skin?.skeleton.bones || [];
    this.rest = this.pose();
    try {
      const stored = localStorage.getItem(this.key);
      if (stored) this.load(stored);
    } catch {
      this.status = "Could not restore the previous movement";
    }
    for (const type of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "lostpointercapture",
    ] as const)
      c.canvas.addEventListener(type, this.handle, { capture: true, signal: this.lifetime.signal });
    window.addEventListener("keydown", this.keys, { signal: this.lifetime.signal });
    window.addEventListener("blur", this.abort, { signal: this.lifetime.signal });
  }
  dispose() {
    this.restoreBrainPreview();
    this.abort();
    this.stop();
    this.c.joints.forEach(j => j.heldValue = undefined);
    this.disposed = true;
    this.endEffect();
    this.clearMarker();
    this.lifetime.abort();
    this.room.bodies.forEach((b) => draw(b, true));
    this.bones.forEach((b, i) => b.quaternion.fromArray(this.rest.bones![i]));
    this.room.dispose();
  }
  get states() {
    return this.room.bodies;
  }
  pose(): Pose {
    return {
      objects: this.room.save(),
      joints: this.c.joints.map((j) => this.c.values[j.def.id] ?? j.def.range[0]),
      bones: this.bones.map((b) => b.quaternion.toArray()),
    };
  }
  set(p: Pose, render = true, playback = false) {
    const old = this.pose();
    const moving = playback ? this.states.filter(b => b.planar) : [];
    const protectedBodies = new Set(moving.flatMap(b => this.room.carried(b)));
    const transforms = p.objects.map((item,i) =>
      protectedBodies.has(this.states[i]) || (playback && item.planar) ? old.objects[i] : item);
    this.room.restore(transforms);
    holdGuides(this.room,this.c.joints);
    this.c.joints.forEach((j, i) => {
      const d = j.def;
      this.c.values[d.id] = j.heldValue ?? clamp(p.joints[i], ...d.range);
    });
    this.bones.forEach((b, i) => b.quaternion.fromArray(p.bones![i]));
    this.c.pose();
    this.room.sync();
    if (old.joints.some((v,i) => this.c.values[this.c.joints[i].def.id] !== v))
      this.states.forEach(b => this.room.rebuild(b));
    for (const b of moving) {
      const goal = p.objects[this.states.indexOf(b)];
      // An older take has no planar track. Never re-enable its retired rail.
      if (goal.planar?.joint !== b.planar?.joint) continue;
      if (!this.room.move(b,new V().fromArray(goal.p),new Q().fromArray(goal.q).normalize()))
        this.status = "Playback stopped at the safe boundary";
    }
    if (render) this.c.render();
  }
  private matches(pose: Pose) {
    const current = this.pose();
    return current.joints.every((v,i) => v === pose.joints[i]) &&
      current.objects.every((t,i) => sameTransform(t,pose.objects[i]));
  }
  private document() {
    return {
      schema: "bluedraft.motion.v1",
      asset: this.uid,
      ids: this.states.map((b) => b.def.id),
      joints: this.c.joints.map((j) => j.def.id),
      pose: this.pose(),
      frames: this.frames,
      smooth: this.smooth,
      follow: this.follow ? this.active?.def.id : undefined,
    };
  }
  save() {
    if (this.disposed || this.muted) return;
    if (this.brainProposal) {
      this.c.update();
      return;
    }
    try {
      localStorage.setItem(this.key, JSON.stringify(this.document()));
    } catch {
      this.status = "Storage full · Download your movement to keep it";
    }
    this.c.update();
  }
  export() {
    if (this.brainProposal || this.brainBusy) return;
    download(
      "movement.bdmotion.json",
      new Blob([JSON.stringify(this.document())], { type: "application/json" }),
    );
  }
  async glb() {
    if (this.brainProposal || this.brainBusy) return;
    if (this.importing) return;
    this.stop();
    this.importing = true;
    this.c.update();
    try {
      const { exportTake } = await import("./export");
      await exportTake(this);
      this.status = "3D animation exported";
    } catch (e) {
      this.status = String(e).slice(0, 96);
    } finally {
      this.importing = false;
      this.c.update();
    }
  }
  load(raw: string) {
    if (this.brainProposal || this.brainBusy) return;
    if (raw.length > 16e6) throw Error("Recording exceeds 16 MB");
    const data = JSON.parse(raw),
      valid = (v: Pose) =>
        validatePose(v, this.room, this.c.joints.length, this.bones.length) &&
        this.c.joints.every(
          (j, i) => v.joints[i] >= j.def.range[0] - 1e-5 && v.joints[i] <= j.def.range[1] + 1e-5,
        );
    const same = (list: unknown, expected: string[]) =>
      Array.isArray(list) && list.length === expected.length && list.every((s, i) => s === expected[i]);
    if (
      !same(
        data.ids,
        this.states.map((b) => b.def.id),
      ) ||
      !same(
        data.joints,
        this.c.joints.map((j) => j.def.id),
      ) ||
      data.schema !== "bluedraft.motion.v1" ||
      data.asset !== this.uid ||
      !Array.isArray(data.frames) ||
      data.frames.length > 3600 ||
      !valid(data.pose) ||
      !data.frames.every(
        (f: Frame, i: number) =>
          Number.isFinite(f.time) &&
          f.time <= 600 &&
          (i === 0 ? f.time === 0 : f.time > data.frames[i - 1].time) &&
          valid(f.pose),
      )
    )
      throw Error("Choose a recording from this revision");
    const before = this.pose();
    try {
      this.set(data.pose);
      this.states.forEach(b => this.room.rebuild(b));
      for (const b of this.states) if (b.planar) {
        const locked = b.locked;
        b.locked = false;
        if (!guide(this.room,b,this.c.joints) || !this.room.planarSafe(b) ||
            !this.observeMovementStructure(b).observation.open_support_plane)
          throw Error("Recording no longer has safe movement");
        b.locked = locked;
      }
    } catch (error) {
      this.set(before);
      this.states.forEach(b => this.room.rebuild(b));
      throw error;
    }
    if (this.hasRig) this.c.ambient(false);
    this.frames = data.frames;
    this.clock = 0;
    this.smooth = !!data.smooth;
    this.follow = typeof data.follow === "string" && this.room.byId.has(data.follow);
    if (this.follow) this.active = this.room.byId.get(data.follow);

  }
  private push(p: Pose) {
    if (this.brainProposal) return;
    this.history.push(p);
    if (this.history.length > 48) this.history.shift();
    this.future = [];
  }
  private undoInto(from: Pose[], to: Pose[]) {
    this.stop();
    this.status = "";
    const pose = from.pop();
    if (!pose) return;
    to.push(this.pose());
    this.set(pose);
    this.states.forEach((b) => this.room.rebuild(b));
    this.save();
  }
  undo() {
    if (this.brainBusy) return;
    if (this.brainProposal) {
      void this.decideBrainMovement("rejected");
      return;
    }
    const before = this.history.at(-1);
    const proposalId = before && this.accepted.get(before);
    this.undoInto(this.history, this.future);
    if (proposalId && before) {
      this.accepted.delete(before);
      this.brainNote = "Original movement restored";
      void this.correction("decide", {
        projectId:this.c.projectId, proposalId, decision:"undone", idempotencyKey:proposalId+":undone",
      }).then(data => {
        if (data.proposal?.status !== "undone") throw Error("Undo not confirmed");
      }).catch(() => {
        if (this.disposed) return;
        this.brainNote = "Movement restored locally. Server undo unconfirmed.";
        this.c.update();
      });
    }
  }
  redo() {
    if (this.brainProposal || this.brainBusy) return;
    this.undoInto(this.future, this.history);
  }
  reset() {
    if (this.brainProposal || this.brainBusy) return;
    this.stop();
    this.endEffect();
    this.push(this.pose());
    this.set(this.rest);
    this.states.forEach((b) => this.room.rebuild(b));
    this.tool = "move";
    this.status = "Original placement";
    this.save();
  }
  pause(value: boolean, explode = false) {
    if (value !== this.muted) {
      if (value) {
        this.restoreBrainPreview();
        this.abort();
        this.stop();
        this.endEffect();
      }
      this.muted = value;
      this.room.bodies.forEach((b) => draw(b, value, explode));
      this.c.render();
    }
  }
  private lastValues = new Map<string, number>();
  apply(explode = false) {
    const changedIds = new Set<string>();
    for (const j of this.c.joints) {
      const v = this.c.values[j.def.id];
      if (this.lastValues.get(j.def.id) !== v) changedIds.add(j.def.id);
      this.lastValues.set(j.def.id, v);
    }
    for (const b of this.states) {
      draw(b,this.muted,explode);
      if (b.def.joints.some(id=>changedIds.has(id)) || b.def.demonstrations.some(id=>changedIds.has(id)))
        this.changed.add(b);
    }
  }
  private refreshContacts() {
    for (const item of this.changed) this.room.rebuild(item);
    this.changed.clear();
  }
  get chosenName() {
    return this.active?.title || "Character";
  }
  select(id: string, tool: Tool = "move") {
    const b =
      this.room.byId.get(id) ||
      this.states.find((o) => o.def.parts.includes(id)) ||
      this.states.find((o) => o.def.id.startsWith(id + "#"));
    if (!b) return false;
    if (this.brainBusy || (this.brainProposal && b !== this.active)) return false;
    if (this.active !== b) {
      this.brainNote = "";
      this.endEffect();
    }
    this.active = b;
    this.open = true;
    this.tool = tool;
    this.status = "";
    this.c.update();
    return true;
  }
  close() {
    this.restoreBrainPreview();
    this.abort();
    this.stop();
    this.endEffect();
    this.open = this.timeline = this.expanded = false;
    this.tool = "move";
    this.active = undefined;
    this.status = "";
    this.c.update();
  }
  setTool(tool: Tool) {
    this.tool = tool;
    this.status = "";
    this.c.update();
  }
  toggleLock() {
    if (this.brainProposal || this.brainBusy) return;
    if (!this.active) return;
    this.push(this.pose());
    this.active.locked = !this.active.locked;
    this.save();
  }
  attach() {
    if (this.brainProposal || this.brainBusy) return;
    const b = this.active;
    if (!b || b.planar || this.constrained) return;
    this.push(this.pose());
    if (!b.attached) this.room.drop(b);
    b.attached = !b.attached && !!b.support;
    this.status = b.attached ? "Attached to " + this.room.byId.get(b.support)?.title : "Detached";
    this.save();
  }
  turn(deg: number, tilt = false) {
    const b = this.active;
    if (!b || this.brainBusy || this.constrained || (b.planar && tilt)) return;
    this.refreshContacts();
    this.push(this.pose());
    const q = new Q().setFromAxisAngle(tilt ? new V(1, 0, 0) : up, deg * rad).multiply(b.q);
    this.status = this.room.move(b, b.p, q) ? "" : "Movement blocked";
    this.track();
    this.c.render();
    this.save();
  }
  lift() {
    const b = this.active;
    if (!b || b.locked || b.attached || b.planar || this.constrained || this.brainBusy) return;
    this.push(this.pose());
    const p = b.p.clone();
    p.y += clamp(b.size.y * 0.48, 0.08, 0.28);
    const before = b.p.clone();
    this.room.move(b, p, b.q);
    if (!before.equals(b.p)) b.support = "";
    this.tool = "move";
    this.status = before.equals(b.p) ? "No clearance above" : "Held · Drag to a new surface";
    this.track();
    this.c.render();
    this.save();
  }
  drop() {
    const b = this.active;
    if (!b || b.locked || b.attached || b.planar || this.constrained || this.brainBusy) return;
    this.push(this.pose());
    this.tool = "move";
    this.room.drop(b);
    this.status = "";
    this.track();
    this.c.render();
    this.save();
  }
  private keys = (e: KeyboardEvent) => {
    if (
      !this.open ||
      this.muted ||
      e.defaultPrevented ||
      !this.c.active() ||
      (e.target as HTMLElement)?.closest?.("input,textarea,[contenteditable=true],select")
    )
      return;
    if (e.key === "Escape") {
      if (this.drag) this.abort();
      else this.close();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      if (e.shiftKey) this.redo();
      else this.undo();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  private ray(x: number, y: number) {
    const rect = this.c.canvas.getBoundingClientRect(),
      r = new T.Raycaster();
    r.setFromCamera(
      new T.Vector2(((x - rect.left) / rect.width) * 2 - 1, 1 - ((y - rect.top) / rect.height) * 2),
      this.c.camera,
    );
    return r.ray;
  }
  private chain(obj: T.Object3D, b: Body) {
    const items: ManagedJoint[] = [];
    for (let o: T.Object3D | null = obj; o; o = o.parent) {
      const j = this.c.joints.find((j) => j.pivotGroup === o);
      if (j && j.heldValue === undefined && !b.def.demonstrations.includes(j.def.id) && !j.def.driven_by) items.unshift(j);
    }
    return items.slice(-64);
  }
  private steer(d: Drag, x: number, y: number) {
    const { chain, body: b } = d,
      forward = this.c.camera.getWorldDirection(new V());
    const last = chain.at(-1)!;
    if (last.def.kind === "spin" && last.def.range[1] - last.def.range[0] >= 359.999) {
      const step = last.def.step_deg || 0;
      let travel = (x - d.x - (y - d.y)) * 1.35;
      // When the dial faces the camera, keep the mark under the pointer.
      // A side-on crown still rolls with a short linear stroke.
      const normal = last.axis
        .clone()
        .applyQuaternion(last.pivotGroup.getWorldQuaternion(new Q()))
        .applyQuaternion(b.q);
      const facing = normal.dot(forward);
      if (Math.abs(facing) > 0.63) {
        const center = last.pivotGroup
          .getWorldPosition(new V())
          .applyMatrix4(delta(b))
          .project(this.c.camera);
        const r = this.c.canvas.getBoundingClientRect();
        const cx = r.left + ((1 + center.x) * r.width) / 2,
          cy = r.top + ((1 - center.y) * r.height) / 2;
        const a = new T.Vector2(d.x - cx, d.y - cy),
          t = new T.Vector2(x - cx, y - cy);
        if (a.length() > 14) travel = (Math.atan2(a.cross(t), a.dot(t)) * Math.sign(facing)) / rad;
      }
      const angle =
        d.pose.joints[this.c.joints.indexOf(last)] + (step > 0 ? Math.round(travel / step) * step : travel);
      this.c.values[last.def.id] =
        last.def.range[0] + T.MathUtils.euclideanModulo(angle - last.def.range[0], 360);
      this.c.pose();
      this.apply();
      this.changed.add(b);
      this.status = last.def.id.replaceAll("_", " ") + " " + Math.round(this.c.values[last.def.id]) + "°";
      return;
    }
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(forward, d.hit);
    const goal = this.ray(x, y).intersectPlane(plane, new V());
    if (!goal) return;
    // The original click is always the reference. Dragging back to the start restores the pose.
    this.c.joints.forEach((j, i) => {
      this.c.values[j.def.id] = d.pose.joints[i];
    });
    this.c.pose();
    const inv = delta(b).invert(),
      rows = [...d.hit.clone().applyMatrix4(inv).toArray(), ...goal.applyMatrix4(inv).toArray()];
    for (const j of chain) {
      const slide = j.def.kind === "slide",
        k = slide ? this.c.scale : rad,
        origin = j.pivotGroup.getWorldPosition(new V());
      const axis = j.axis.clone().applyQuaternion(j.pivotGroup.getWorldQuaternion(new Q())).normalize();
      rows.push(
        ...origin.toArray(),
        ...axis.toArray(),
        j.def.range[0] * k,
        j.def.range[1] * k,
        (this.c.values[j.def.id] ?? 0) * k,
        slide ? 1 : 0,
      );
    }
    const a = new Float64Array(rows);
    solve(1, a);
    chain.forEach((j, i) => {
      this.c.values[j.def.id] = a[14 + i * 10] / (j.def.kind === "slide" ? this.c.scale : rad);
    });
    this.c.pose();
    this.apply();
    this.changed.add(b);
    this.status = chain
      .map(
        (j) =>
          j.def.id.replaceAll("_", " ") +
          " " +
          Math.round(this.c.values[j.def.id]) +
          (j.def.kind === "slide" ? "" : "°"),
      )
      .join(" · ");
  }
  private wheels() {
    if (!this.active) return [];
    return this.c.joints.filter(
      (j) =>
        this.active!.def.joints.includes(j.def.id) && j.def.kind === "spin" && Math.abs(j.axis.y) < 0.3,
    );
  }
  drive(distance: number) {
    const b = this.active;
    if (!b) return;
    const old = b.p.clone();
    const axle = this.wheels()[0]?.axis;
    const dir = (
      axle && Math.abs(axle.z) > Math.abs(axle.x) ? new V(1, 0, 0) : new V(0, 0, 1)
    ).applyQuaternion(b.q);
    this.room.move(b, b.p.clone().addScaledVector(dir, distance), b.q);
    const length = b.p.clone().sub(old).dot(dir);
    for (const j of this.wheels()) {
      const part = b.members.find((m) => j.def.part_ids.includes(m.partId));
      if (!part) continue;
      const radius = new T.Box3().setFromObject(part.mesh).getSize(new V()).y / 2;
      if (radius < 1e-5) continue;
      const [lo, hi] = j.def.range;
      this.c.values[j.def.id] =
        lo +
        T.MathUtils.euclideanModulo(this.c.values[j.def.id] + length / radius / rad - lo, hi - lo || 360);
    }
    this.c.pose();
    this.apply();
  }
  distance(m: number) {
    if (this.brainProposal || this.brainBusy) return;
    this.push(this.pose());
    this.drive(m);
    this.track();
    this.c.render();
    this.save();
  }
  private clearMarker() {
    const m = this.marker;
    if (m) {
      m.removeFromParent();
      m.geometry.dispose();
      m.material.dispose();
      this.marker = undefined;
    }
  }
  private indicate(b: Body) {
    if (!this.marker) {
      this.marker = new T.Mesh(
        new T.RingGeometry(0.976, 1, 80),
        new T.MeshBasicMaterial({
          color: 0x2e79ff,
          transparent: true,
          opacity: 0.82,
          depthWrite: false,
          side: T.DoubleSide,
        }),
      );
      this.marker.rotation.x = -Math.PI / 2;
      this.c.scene.add(this.marker);
    }
    const { y } = this.room.landing(b, this.room.bottom(b) + 0.018);
    this.marker.position.copy(b.p).setY(y + 0.001);
    this.marker.scale.setScalar(Math.max(0.025, Math.max(b.size.x, b.size.z) * 0.65));
  }
  private abort = () => {
    const d = this.drag;
    if (!d) return;
    this.drag = undefined;
    this.clearMarker();
    if (d.marked) { this.set(d.pose); this.track(); }
    this.status = "";
    this.c.update();
  };
  private handle = (e: PointerEvent) => {
    if (this.muted || this.importing) return;
    const c = this.c;
    let d = this.drag;
    const x = e.clientX,
      y = e.clientY;
    const consume = () => {
      e.stopImmediatePropagation();
      if (e.cancelable) e.preventDefault();
    };
    if (e.type === "pointerdown") {
      if (d && e.pointerType === "touch") {
        if (!d.multi && !d.chain.length && !d.bone) {
          d.multi = {
            id: e.pointerId,
            angle: Math.atan2(y - (d.currentY ?? d.y), x - (d.currentX ?? d.x)),
            rot: d.body.q.clone(),
          };
          c.canvas.setPointerCapture(e.pointerId);
        }
        consume();
        return;
      }
      if (d || e.button !== 0 || !e.isPrimary || !c.active() || e.altKey) return;
      const hit = c.hit(x, y);
      if (!hit) return;
      const member = c.meshes.find((m) => m.mesh === hit.object);
      let b = this.room.byMesh.get(hit.object);
      if (!member || !b) return;
      if (this.brainBusy || (this.brainProposal && this.active !== b)) { consume(); return; }
      if (this.playing || this.moving) this.stop();
      let tool: Tool = e.shiftKey ? "lift" : e.ctrlKey ? "turn" : this.active === b ? this.tool : "move";
      if (this.hasRig && tool === "pose") this.c.ambient(false);
      const bone = this.hasRig && tool === "pose" ? weightedBone(hit) : undefined;
      if (this.hasRig && tool === "pose" && !bone) {
        this.status = "Grab a limb, head or tail";
        this.c.update();
        consume();
        return;
      }
      const chain = tool === "move" ? this.chain(hit.object, b) : [];
      if (!chain.length && b.attached && b.support) b = this.room.byId.get(b.support) || b;
      if ((b.locked && (!chain.length || b.def.mode !== "fixed")) || (!chain.length && !b.planar && guide(this.room,b,this.c.joints)) ||
          (b.planar && tool !== "turn" && tool !== "move")) {
        if (b.planar || b.locked || this.brainProposal) consume();
        return;
      }
      if (b.def.mode === "ball" && tool === "move") tool = "tilt";
      this.ride = 0;
      this.drag = {
        bone,
        id: e.pointerId,
        touch: e.pointerType === "touch",
        x,
        y,
        start: b.p.clone(),
        rot: b.q.clone(),
        hit: hit.point.clone(),
        part: member.partId,
        pose: this.pose(),
        tool,
        body: b,
        chain,
        marked: false,
        time: performance.now(),
        speed: new V(),
      };
      c.canvas.setPointerCapture(e.pointerId);
      consume();
      return;
    }
    if (!d || !(d.id === e.pointerId || d.multi?.id === e.pointerId)) return;
    consume();
    if (e.type === "pointercancel" || e.type === "lostpointercapture") {
      this.abort();
      return;
    }
    const b = d.body,
      now = performance.now();
    if (e.type === "pointerup") {
      if (d.multi?.id === e.pointerId) {
        d.multi = undefined;
        d.rot.copy(b.q);
        d.start.copy(b.p);
        d.x = d.currentX ?? d.x;
        d.y = d.currentY ?? d.y;
        return;
      }
      this.drag = undefined;
      this.clearMarker();
      if (!d.marked) {
        const twice = this.lastClick.part === d.part && now - this.lastClick.time < 370;
        this.lastClick = { part: d.part, time: now };
        const tapped = d.chain.at(-1);
        if (tapped?.def.motion_profile === "momentary") {
          this.push(d.pose);
          this.c.values[tapped.def.id] = tapped.def.range[1];
          this.returns.set(tapped, 0);
          this.c.pose();
          this.apply();
          this.track(true);
          this.c.render();
        }
        c.select(d.part, twice);
        c.update();
        return;
      }
      this.push(d.pose);
      if (d.bone) {
        this.status = d.bone.name.replaceAll("_", " ");
      } else if (d.chain.length) {
        for (const j of d.chain)
          if (
            b.def.properties?.returns?.includes(j.def.id) ||
            j.def.motion_profile === "momentary" ||
            String(j.def.motion_profile) === "spring"
          )
            this.returns.set(j, 0);
        this.room.rebuild(b);
      } else if (d.tool === "push") {
        this.room.release(b, d.speed.clampLength(0, 4));
        this.physicalTime = 0;
      } else if (d.tool === "move") this.room.drop(b);
      this.track(true);
      this.save();
      this.c.render();
      return;
    }
    if (e.type !== "pointermove") return;
    if (e.pointerId === d.id) {
      d.currentX = x;
      d.currentY = y;
    }
    const dx = x - d.x,
      dy = y - d.y;
    if (!d.marked && !d.multi && Math.hypot(dx, dy) < (d.touch ? 7 : 4)) return;
    if (!d.marked) {
      d.marked = true;
      c.cancel();
      this.select(b.def.id, d.tool);
      if (this.hasRig) this.c.ambient(false);
      if (!d.chain.length && d.tool === "move" && b.support && !b.attached && !b.planar) {
        const parent = this.room.byId.get(b.support);
        if (
          parent &&
          (!parent.locked || this.room.bottom(b) - this.room.floor > 0.04) &&
          b.def.mode !== "contained"
        ) {
          const gap = Math.min(0.09, Math.max(0.012, b.size.y * 0.28));
          this.room.move(b, b.p.clone().addScaledVector(up, gap), b.q);
          d.start.copy(b.p);
          b.support = "";
        }
      }
      this.refreshContacts();
    }
    const from = b.p.clone(),
      height = c.canvas.getBoundingClientRect().height;
    const scale = (2 * Math.tan((c.camera.fov * rad) / 2) * d.hit.distanceTo(c.camera.position)) / height;
    this.room.blockedBy = "";
    let clean = true;
    this.status = "";
    if (d.multi) {
      if (e.pointerId === d.id) {
        d.currentX = x;
        d.currentY = y;
      }
      if (e.pointerId === d.multi.id) {
        const q = new Q()
          .setFromAxisAngle(
            up,
            d.multi.angle - Math.atan2(y - (d.currentY ?? d.y), x - (d.currentX ?? d.x)),
          )
          .multiply(d.multi.rot);
        clean = this.room.move(b, b.p, q);
      }
    } else if (d.bone && d.pose.bones) {
      const plane = new T.Plane().setFromNormalAndCoplanarPoint(c.camera.getWorldDirection(new V()), d.hit);
      const goal = this.ray(x, y).intersectPlane(plane, new V());
      if (goal) reachBone(d.bone, this.bones, d.pose.bones, this.rest.bones!, d.hit, goal);
      this.status = d.bone.name.replaceAll("_", " ");
    } else if (d.chain.length) this.steer(d, x, y);
    else if (d.tool === "turn" || d.tool === "tilt") {
      const rot = new Q().setFromAxisAngle(up, -dx * 0.012);
      if (d.tool === "tilt") rot.multiply(new Q().setFromAxisAngle(new V(1, 0, 0), dy * 0.012));
      clean = this.room.move(b, b.p, rot.multiply(d.rot));
    } else if (d.tool === "drive") {
      const q = new Q().setFromAxisAngle(up, -dx * 0.009).multiply(d.rot);
      this.room.move(b, b.p, q);
      this.drive(-dy * scale - this.ride);
      this.ride = -dy * scale;
    } else if (d.tool === "lift") {
      const p = d.start.clone();
      p.y = Math.max(this.room.floor + b.size.y / 2, p.y - dy * scale);
      clean = this.room.move(b, p, b.q);
      if (!b.p.equals(from)) b.support = "";
    } else {
      const plane = new T.Plane(up, -d.hit.y);
      const hit = this.ray(x, y).intersectPlane(plane, new V());
      const dir = c.camera.getWorldDirection(new V());
      let horizontal =
        hit && Math.abs(dir.y) > 0.12
          ? hit.sub(d.hit).setY(0)
          : new V(1, 0, 0)
              .applyQuaternion(c.camera.quaternion)
              .setY(0)
              .normalize()
              .multiplyScalar(dx * scale)
              .addScaledVector(dir.setY(0).normalize(), -dy * scale);
      const p = d.start.clone().add(horizontal.clampLength(0, Math.max(2, b.size.length() * 4)));
      clean = this.room.move(b, p, b.q);
      if (!clean) {
        const a = p.clone().setZ(b.p.z);
        this.room.move(b, a, b.q);
        this.room.move(b, p.clone().setX(b.p.x), b.q);
      }
    }
    d.speed
      .copy(b.p)
      .sub(from)
      .multiplyScalar(1000 / Math.max(8, now - d.time));
    d.time = now;
    if (!clean) this.status = this.room.blockedBy ? "Stopped by " + this.room.blockedBy : "At the edge";
    if (!d.chain.length && !d.bone) this.indicate(b);
    this.track();
    c.render();
    c.update();
  };
  get constrained() {
    return !!this.active && !this.active.planar && !!guide(this.room,this.active,this.c.joints);
  }
  get turnHandle() {
    const b = this.active;
    if (
      !b ||
      b.attached ||
      b.locked ||
      this.brainBusy ||
      this.constrained ||
      this.playing ||
      this.armed ||
      this.timeline ||
      this.expanded ||
      this.moving
    )
      return;
    const cam = this.c.camera,
      r = this.c.canvas.getBoundingClientRect();
    const pos = b.p
      .clone()
      .addScaledVector(new V(1, 0, 0).applyQuaternion(cam.quaternion), Math.max(b.size.x, b.size.z) * 0.53);
    const ndc = pos.project(cam);
    if (ndc.z > 1 || ndc.z < -1) return;
    return {
      left: clamp((ndc.x + 1) * r.width * 0.5 + 18, 36, r.width - 64) + "px",
      top: clamp((1 - ndc.y) * r.height * 0.5, 94, r.height - 200) + "px",
    };
  }
  spin(e: PointerEvent) {
    const b = this.active;
    if (!b || this.brainBusy || this.constrained) return;
    this.refreshContacts();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const q = b.q.clone(),
      start = this.pose();
    this.indicate(b);
    const move = (ev: PointerEvent) => {
      if (this.brainBusy || this.disposed) return;
      const deg = (ev.clientX - e.clientX + e.clientY - ev.clientY) * 0.85;
      const ok = this.room.move(b, b.p, new Q().setFromAxisAngle(up, deg * rad).multiply(q));
      this.status = ok ? Math.round(deg) + "°" : "At the edge";
      this.track();
      this.c.render();
      this.c.update();
    };
    const end = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("lostpointercapture", end);
      this.clearMarker();
      this.c.render();
      this.status = "";
      this.push(start);
      this.track(true);
      this.save();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", end);
  }
  get label() {
    const b = this.active;
    if (!b) return "Grab a part";
    if (this.status) return this.status;
    if (b.locked) return "Fixed";
    if (b.attached) return "Attached";
    if (b.dynamic) return "In motion";
    const parent = this.room.byId.get(b.support);
    return parent
      ? "On " + parent.title
      : Math.round(1000 * (this.room.bottom(b) - this.room.floor)) > 2
        ? "Above the floor"
        : "On the floor";
  }
  private track(force = false) {
    if (this.brainProposal && this.active?.planar && !this.brainBusy) {
      const path = this.brainProposal.path;
      const last = path.at(-1) ?? this.brainProposal.beforeSnapshot.objects[this.states.indexOf(this.active)];
      const p = this.active.p.toArray(), q = this.active.q.toArray();
      if (last && p.every((x,i)=>x===last.p[i]) && q.every((x,i)=>x===last.q[i])) return;
      if (path.length >= 1024) {
        this.restoreBrainPreview();
        this.status = this.brainNote = "Preview limit reached. Original movement restored.";
        return;
      }
      this.brainProposal.research = undefined;
      path.push({p,q});
    }
    if (!this.recording) return;
    const time = Math.min(600, (performance.now() - this.start) * 0.001);
    const last = this.frames.at(-1);
    if (last && (time <= last.time || (!force && time - last.time < 1 / 30))) return;
    const pose = this.pose();
    if (!force && last && JSON.stringify(last.pose) === JSON.stringify(pose)) return;
    if (last && time - last.time > 0.16) this.frames.push({ time: time - 0.066, pose: copy(last.pose) });
    this.frames.push({ time, pose });
    this.clock = time;
    if (this.frames.length >= 3598 || time >= 600) {
      this.recording = false;
      this.status = "Recording saved";
      this.save();
    }
  }
  record() {
    if (this.brainProposal || this.brainBusy) return;
    if (this.recording) {
      this.stop();
      this.timeline = true;
      this.c.update();
      return;
    }
    this.stop();
    this.previous = this.frames;
    this.frames = [{ time: 0, pose: this.pose() }];
    this.clock = 0;
    this.start = performance.now();
    this.recording = true;
    this.timeline = false;
    this.expanded = false;
    this.status = "";
    this.c.render();
    this.c.update();
  }
  walk() {
    if (this.strolling) {
      this.stop();
      return;
    }
    if (!this.active || !this.canWalk) return;
    this.c.ambient(false);
    this.push(this.pose());
    this.gaitStart = this.pose();
    this.gaitPhase = 0;
    this.strolling = true;
    this.c.render();
    this.c.update();
  }
  sit() {
    if (!this.active || !this.hasRig) return;
    this.stop();
    this.c.ambient(false);
    this.push(this.pose());
    const clip = this.c.clips.find((c) => /sit|seat|rest/i.test(c.name));
    if (clip) {
      const mixer = new T.AnimationMixer(this.c.root);
      mixer.clipAction(clip).play();
      mixer.setTime(Math.max(0, clip.duration - 0.001));
      const seated = this.pose();
      mixer.stopAllAction();
      mixer.uncacheRoot(this.c.root);
      this.set(seated);
    } else if (this.bones.some((b) => /thigh|upperleg/i.test(b.name))) {
      gait(this.bones, this.rest.bones!, 0, true);
      this.active.p.y = this.active.home.y - this.active.size.y * 0.22;
      this.room.sync();
    } else this.bones.forEach((bone, i) => bone.quaternion.fromArray(this.rest.bones![i]));
    this.track();
    this.save();
    this.c.render();
  }
  stop() {
    if (this.strolling) {
      this.strolling = false;
      this.save();
    }
    if (this.recording) {
      this.track(true);
      this.recording = false;
      this.save();
    }
    this.returns.clear();
    if (this.moving) {
      this.states.forEach((b) => this.room.stop(b));
      this.save();
    }
    if (this.playing) {
      this.playing = false;
      this.save();
    }
    this.c.update();
  }
  play() {
    if (this.brainProposal || this.brainBusy) return;
    if (this.playing) {
      this.stop();
      return;
    }
    this.stop();
    if (!this.frames.length) return;
    if (this.clock >= this.duration - 0.001) this.clock = 0;
    this.playing = true;
    this.c.render();
    this.c.update();
  }
  frameAt(t: number) {
    return sample(
      this.frames,
      t,
      this.smooth,
      this.c.joints.map((j) =>
        j.def.kind === "spin" && j.def.range[1] - j.def.range[0] >= 359.999 ? j.def.range[0] : null,
      ),
    );
  }
  private present(t: number, render = true) {
    // Keep the selected object at its current screen position, including after scrubbing.
    const origin = this.follow && this.active ? this.active.p.clone() : undefined;
    this.set(this.frameAt(t), render, true);
    if (origin && this.active) this.c.trackCamera(this.active.p.clone().sub(origin));
  }
  seek(t: number) {
    if (this.brainProposal || this.brainBusy) return;
    this.playing = false;
    this.clock = clamp(t, 0, this.duration);
    if (this.frames.length) this.present(this.clock);
    this.c.update();
  }
  edit(op: "add" | "extend" | "remove" | "slower" | "faster" | "restore") {
    if (this.brainProposal || this.brainBusy) return;
    this.stop();
    if (op === "restore") {
      [this.frames, this.previous] = [this.previous, this.frames];
      this.seek(0);
      this.save();
      return;
    }
    this.previous = copy(this.frames);
    if (op === "slower" || op === "faster") {
      const f = op === "slower" ? 1.25 : 0.8;
      if (this.duration * f <= 600) {
        for (const key of this.frames) key.time *= f;
        this.clock *= f;
      }
    } else {
      const match = this.frames.findIndex((f) => Math.abs(f.time - this.clock) < 0.018);
      if (op === "remove" && this.frames.length) {
        const i = match >= 0 ? match : this.frames.reduce((v, f, i) => (f.time <= this.clock ? i : v), 0);
        this.frames.splice(Math.max(i, 0), 1);
        const off = this.frames[0]?.time || 0;
        this.frames.forEach((f) => (f.time -= off));
        this.seek(this.clock - off);
      }
      if (op === "extend" && this.duration <= 599 && this.frames.length < 3600) {
        this.clock = this.frames.length ? this.duration + 1 : 0;
        this.frames.push({ time: this.clock, pose: this.pose() });
      }
      if (op === "add" && (match >= 0 || this.frames.length < 3600)) {
        const t = this.frames.length ? this.clock : 0;
        const key = { time: t, pose: this.pose() };
        if (match >= 0) this.frames[match] = { time: this.frames[match].time, pose: key.pose };
        else this.frames.push(key);
        this.frames.sort((a, b) => a.time - b.time);
      }
    }
    this.save();
  }
  simulate(kind: "fall" | "tip" | "spring") {
    const b = this.active;
    if (!b || b.locked || b.attached || b.planar || this.constrained || this.brainBusy) return;
    this.push(this.pose());
    this.room.rebuild(b);
    if (kind === "spring") {
      const j = this.c.joints.find((j) => b.def.joints.includes(j.def.id) && !j.def.driven_by);
      if (!j) return;
      this.c.values[j.def.id] = j.def.range[1];
      this.returns.set(j, 0);
    } else {
      this.physicalTime = 0;
      this.room.release(b, new V(), new V(0, 0, kind === "tip" ? 4.5 : 0));
    }
    this.c.update();
    this.c.render();
  }
  showEffect(kind: Effect) {
    if (this.brainProposal || this.brainBusy) return;
    const b = this.active;
    if (!b) return;
    this.endEffect();
    this.effect = new Effects(kind, this.room, b, this.c.scene);
    this.c.render();
    this.c.update();
  }
  endEffect() {
    this.effect?.dispose();
    this.effect = undefined;
    this.c.update();
  }
  tick(dt: number) {
    if (this.muted || this.disposed || this.importing) return;
    const now = performance.now();
    if (this.strolling && this.active) {
      const b = this.active;
      this.gaitPhase += dt * 5.2;
      gait(this.bones, this.gaitStart!.bones!, this.gaitPhase);
      this.room.move(
        b,
        b.p.clone().addScaledVector(new V(0, 0, 1).applyQuaternion(b.q), dt * b.size.y * 0.36),
        b.q,
      );
      if (this.gaitPhase >= 2 * Math.PI) this.stop();
      this.c.render();
    }
    if (this.playing && this.frames.length) {
      this.clock = Math.min(this.clock + dt, this.duration);
      this.present(this.clock, false);
      if (this.clock === this.duration) this.stop();
    }
    if (this.moving || this.effect || this.returns.size) {
      this.accumulator += Math.min(0.06, dt);
      while (this.accumulator >= 1 / 120) {
        this.accumulator -= 1 / 120;
        if (this.moving) {
          this.room.step();
          this.physicalTime += 1 / 120;
          if (this.physicalTime > 9 || !this.moving) {
            this.states.forEach((b) => this.room.stop(b));
            this.save();
          }
        }
        this.effect?.step(this.wind);
        if (this.returns.size) {
          for (const [j, velocity] of this.returns) {
            const val = this.c.values[j.def.id],
              rest = this.rest.joints[this.c.joints.indexOf(j)];
            const v = velocity + ((rest - val) * 125 - velocity * 11) / 120;
            this.c.values[j.def.id] = clamp(val + v / 120, ...j.def.range);
            if (Math.abs(rest - val) + Math.abs(v) < 0.012) {
              this.returns.delete(j);
              this.c.values[j.def.id] = rest;
              this.save();
            } else this.returns.set(j, v);
          }
          this.c.pose();
          this.apply();
        }
      }
      this.effect?.render();
    }
    this.track();
    if (this.playing || this.recording || this.moving || this.effect || this.returns.size) {
      this.c.render();
      if (now - this.lastUpdate > 80) {
        this.c.update();
        this.lastUpdate = now;
      }
    }
  }
}
