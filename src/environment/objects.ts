import { applyDrive } from "./rig.ts";
import * as T from "three/webgpu";
import type { ProjectManifest, ProjectSummary } from "../types";
import { LocalLibrary, projectSource } from "../scene/library";
import { type Environment, type Placed, clamp, rad, copy, type V3 } from "./document.ts";
import { type VehiclePose, type Box, vehiclePose, rect, obstacle, floorAt } from "./navigation.ts";
import { Field } from "./field.ts";
import { Finish } from "./finish.ts";
import { release } from "./kit.ts";

export async function sourceFor(projects: ProjectSummary[], id: string, signal: AbortSignal, asset?: string) {
  const summary = projects.find((p) => p.id === id && p.primaryGlbUrl);
  if (!summary) throw Error("Missing local asset " + id + ". Check the library.");
  const response = await fetch("/api/project/" + encodeURIComponent(summary.id), {
    signal,
    redirect: "error",
  });
  if (!response.ok) throw Error("Could not open " + summary.name + ".");
  const manifest: ProjectManifest = await response.json();
  if (manifest.id !== summary.id) throw Error("Project mismatch.");
  const g = asset ? manifest.glbs.find((a) => a.name === asset) : undefined;
  if (asset && !g) throw Error("Missing file " + asset + " in " + summary.name + ".");
  return projectSource(manifest, g);
}

export class Model {
  group = new T.ClippingGroup();
  mesh: T.Group;
  finish = new Finish();
  bounds: T.Box3;
  size: T.Vector3;
  center: T.Vector3;
  mixer: T.AnimationMixer;
  clips: T.AnimationClip[];
  active?: T.AnimationAction;
  cfg: Placed;
  rideAt = 0;
  spun = 0;
  axles: { pivot: T.Object3D; base: T.Quaternion; offset: T.Vector3 }[] = [];
  pose?: VehiclePose;
  revision: string;
  private footprint: T.Vector3;
  constructor(scene: T.Group, clips: T.AnimationClip[], p: Placed, revision: string) {
    this.revision = revision;
    this.cfg = p;
    this.group.enabled = false;
    this.group.name = p.label;
    this.mesh = scene;
    this.mesh.traverse((obj) => {
      if (!(obj instanceof T.Mesh)) return;
      obj.castShadow = obj.receiveShadow = true;
    });
    this.bounds = new T.Box3().setFromObject(scene, true);
    if (this.bounds.isEmpty()) throw Error("Empty model in " + p.label + ".");
    this.size = this.bounds.getSize(new T.Vector3());
    this.center = this.bounds.getCenter(new T.Vector3());
    this.footprint = this.center.clone().setY(this.bounds.min.y);
    this.clips = clips;
    this.mixer = new T.AnimationMixer(this.mesh);
    this.group.add(this.mesh);
  }
  setProgress(t: number) {
    if (!this.active) return;
    this.active.time = clamp(t) * this.active.getClip().duration;
    this.mixer.update(0);
    this.group.updateMatrixWorld();
  }
  get progress() {
    return this.active ? this.active.time / this.active.getClip().duration : (this.cfg.progress ?? 0);
  }
  get position(): V3 {
    return this.group.position.toArray() as V3;
  }
  configure(env: Environment, f: Field, p: Placed) {
    const ride = p.ride,
      path = env.paths.findIndex((path) => path.id === ride?.path),
      route = f.routes[path];
    this.cfg = copy(p);
    this.finish.weight = p.weathering ?? 0;
    if (this.finish.weight) this.finish.add(this.mesh);
    this.finish.sync(env.stage.climate);
    if (this.active) {
      this.active.stop();
      this.active = undefined;
    }
    for (const a of this.axles) {
      a.pivot.quaternion.copy(a.base);
      a.pivot.position.copy(a.offset);
    }
    this.axles = [];
    this.group.name = p.label;
    this.group.scale.setScalar(p.scale);
    this.mesh.position.set(0, 0, 0);
    if (p.center) this.mesh.position.sub(this.footprint);
    if (!ride && p.clip) {
      const clip = this.clips.find((c) => c.name === p.clip);
      if (clip) {
        this.active = this.mixer.clipAction(clip).reset().play();
        this.active.paused = true;
        this.setProgress(p.progress ?? 0);
      }
    }
    if (ride && route) {
      for (const id of ride.axles) {
        const pivot = this.mesh.getObjectByName(id);
        if (pivot) this.axles.push({ pivot, base: pivot.quaternion.clone(), offset: pivot.position.clone() });
      }
      this.rideAt = route.nearest(p.at[0], p.at[2]).s;
      this.spun = 0;
      this.drive(env, f, vehiclePose(env, f, route, p, this.rideAt), 0);
    } else {
      const [x, y, z] = p.at,
        h = f.surface(x, z);
      this.group.position.set(x, p.fixed ? y : (floorAt(env, f, x, z) ?? h.y) + y, z);
      if (p.align && !p.fixed) {
        this.group.quaternion.setFromUnitVectors(
          new T.Vector3(0, 1, 0),
          new T.Vector3(-h.dx, 1, -h.dz).normalize(),
        );
        this.group.rotateY(rad * p.yaw);
      } else this.group.rotation.set(0, rad * p.yaw, 0);
    }
    this.group.updateMatrixWorld();
  }
  drive(env: Environment, field: Field, pose: VehiclePose, travel: number) {
    const p = this.cfg,
      r = p.ride!;
    this.rideAt = pose.travel;
    this.spun += travel / Math.max(0.0001, r.diameter * 0.5 * p.scale);
    this.pose = pose;
    applyDrive(this, env, field, pose, this.spun);
  }
  box(pose?: VehiclePose): Box {
    const p = this.cfg,
      s = p.scale,
      yaw = pose?.yaw ?? this.pose?.yaw ?? p.yaw * rad;
    const pos: V3 = pose ? [pose.x, pose.y, pose.z] : this.position;
    if (!p.center) pos[1] += this.bounds.min.y * s;
    return rect(
      pos,
      yaw,
      this.size.x * s,
      this.size.z * s,
      this.size.y * s,
      p.label,
      p.center ? 0 : this.center.x * s,
      p.center ? 0 : this.center.z * s,
    );
  }
  blocks() {
    return obstacle(this.cfg, this.box(), this.progress);
  }
  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mesh);
    release(this.group, true);
  }
}

export class Models {
  group = new T.Group();
  active = new Map<string, Model>();
  pending = new Map<string, { job: AbortController; key: string }>();
  errors = new Map<string, string>();
  changed = new Map<string, string>();
  doc!: Environment;
  field!: Field;
  constructor(
    public projects: ProjectSummary[],
    public onChange: () => void,
  ) {
    this.group.name = "Library";
  }
  sync(env: Environment, field: Field, force = false) {
    this.doc = env;
    this.field = field;
    const key = (p: Placed) => JSON.stringify([p.project, p.asset, p.revision ?? ""]);
    const want = new Map(env.stage.objects.map((p) => [p.id, p]));
    for (const [id, m] of this.active) {
      const item = want.get(id);
      if (!item || key(m.cfg) !== key(item)) {
        m.dispose();
        this.active.delete(id);
      } else if (force || JSON.stringify(m.cfg) !== JSON.stringify(item)) m.configure(env, field, item);
    }
    for (const [id, t] of this.pending) {
      const p = want.get(id);
      if (!p || key(p) !== t.key) {
        t.job.abort();
        this.pending.delete(id);
      }
    }
    for (const id of this.errors.keys()) if (!want.has(id) || force) this.errors.delete(id);
    for (const id of this.changed.keys()) if (!want.has(id)) this.changed.delete(id);
    for (const p of want.values()) {
      if (this.active.has(p.id) || this.pending.has(p.id) || this.errors.has(p.id)) continue;
      const job = new AbortController();
      this.pending.set(p.id, { job, key: key(p) });
      void this.load(p, job.signal);
    }
    this.onChange();
  }
  async load(p: Placed, signal: AbortSignal) {
    try {
      const source = await sourceFor(this.projects, p.project, signal, p.asset);
      const gltf = await new LocalLibrary(source, this.projects, signal).gltf(source);
      if (signal.aborted) {
        release(gltf.scene, true);
        return;
      }
      const latest = this.doc.stage.objects.find((v) => v.id === p.id)!;
      const model = new Model(gltf.scene, gltf.animations, latest, source.ref.revision);
      if (latest.revision && latest.revision !== model.revision)
        this.changed.set(p.id, p.label + " has a newer revision.");
      if (latest.clip && !model.clips.some((c) => c.name === latest.clip))
        this.changed.set(p.id, "Missing motion on " + p.label + ".");
      model.configure(this.doc, this.field, latest);
      this.group.add(model.group);
      this.active.set(p.id, model);
    } catch (e) {
      if (!signal.aborted) this.errors.set(p.id, e instanceof Error ? e.message : String(e));
    } finally {
      if (!signal.aborted) {
        this.pending.delete(p.id);
        this.onChange();
      }
    }
  }
  dispose() {
    for (const t of this.pending.values()) t.job.abort();
    for (const m of this.active.values()) m.dispose();
    this.pending.clear();
    this.active.clear();
    this.group.removeFromParent();
  }
}
