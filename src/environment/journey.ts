import { rideCamera } from "./rig.ts";
import * as T from "three";
import type { Environment, Blocking, V3 } from "./document.ts";
import { clamp, rad } from "./document.ts";
import {
  type Box,
  nearestStation,
  obstruction,
  walls,
  clearance,
  extension,
  vehiclePose,
  inside,
  floorAt,
  obstacle,
} from "./navigation.ts";
import { boomFreedom } from "./flight.ts";
import { checkRoute } from "./inspection.ts";
import type { Models, Model } from "./objects.ts";
import { Field, type Route } from "./field.ts";
export type Mode = "orbit" | "drive" | "walk";
export type Seat = "chase" | "cab" | "side" | "free";
export class Journey {
  mode: Mode = "orbit";
  seat: Seat = "chase";
  playing = false;
  speed = 8;
  who?: Model;
  route?: Route;
  end = 0;
  start = 0;
  at = 0;
  distance = 0;
  limit = "";
  keys = new Set<string>();
  stick = { x: 0, y: 0 };
  yaw = 0;
  pitch = 0;
  guide!: Environment;
  field!: Field;
  fixtures: Box[] = [];
  barriers: Box[] = [];
  camera: T.PerspectiveCamera;
  models: Models;
  focus = new T.Vector3();
  desired = new Map<string, number>();
  constructor(camera: T.PerspectiveCamera, models: Models) {
    this.camera = camera;
    this.models = models;
  }
  configure(env: Environment, f: Field) {
    this.guide = env;
    this.field = f;
    this.fixtures = walls(env, f);
    this.rebind();
  }
  rebind() {
    if (!this.field) return;
    // Use recipe order, independent of which model finished downloading first.
    this.who = this.guide.stage.objects
      .map((p) => this.models.active.get(p.id))
      .find((m) => m?.cfg.ride && this.guide.paths.some((p) => p.id === m.cfg.ride?.path));
    this.route = this.field.routes[this.guide.paths.findIndex((p) => p.id === this.who?.cfg.ride?.path)];
    if (this.who && this.route) {
      this.start = (this.who.size.z * this.who.cfg.scale) / 2 + 0.76;
      this.end = Math.max(this.start, this.route.length + extension(this.guide, this.route) - this.start);
      this.at = this.who.rideAt;
    } else if (this.mode === "drive") this.stop();
    this.resetBlocks();
  }
  revision = 0;
  inspect() {
    const { who, route } = this;
    if (!who || !route) return;
    return checkRoute(
      this.guide,
      this.field,
      route,
      who.cfg,
      (p) => who.box(p),
      this.barriers,
      this.start,
      this.end,
    );
  }
  resetBlocks() {
    this.revision++;
    this.barriers = [...this.fixtures];
    for (const m of this.models.active.values()) if (m !== this.who) this.barriers.push(...m.blocks());
  }
  active() {
    return this.mode !== "orbit" || this.desired.size > 0;
  }
  toggleDoor(id: string, open?: boolean) {
    const door = this.models.active.get(id);
    if (!door?.active) return;
    const next = open ?? (this.desired.get(id) ?? door.progress) < 0.98;
    this.desired.set(id, next ? 1 : 0);
    this.limit = "";
  }
  // Viewpoints may remember a pose without editing the placement recipe.
  // Check the destination as a whole, so a failed recall never leaves a
  // newly closed door on a vehicle or changes half of a saved setup.
  remember(headlights: boolean): Blocking {
    const m = this.who;
    return {
      travel: m ? { actor: m.cfg.id, distance: this.at, spin: m.spun } : undefined,
      clips: [...this.models.active.values()]
        .filter((o) => o.active)
        .map((o) => ({ actor: o.cfg.id, at: o.progress })),
      headlights,
    };
  }
  restore(state: Blocking) {
    const v = state.travel,
      m = this.who;
    if (
      v &&
      (!m || !this.route || v.actor !== m.cfg.id || v.distance < this.start || v.distance > this.end)
    ) {
      this.limit = "The saved route position is unavailable";
      return false;
    }
    const values = new Map(state.clips.map((c) => [c.actor, c.at]));
    for (const [id] of values)
      if (!this.models.active.get(id)?.active) {
        this.limit = "A saved motion is unavailable";
        return false;
      }
    if (m && this.route) {
      const blocks = [...this.fixtures];
      for (const a of this.models.active.values())
        if (a !== m) {
          blocks.push(...obstacle(a.cfg, a.box(), values.get(a.cfg.id) ?? a.progress));
        }
      const conflict = obstruction(this.guide, this.field, m.box(this.pose(v?.distance ?? this.at)), blocks);
      if (conflict) {
        this.limit = "Saved pose blocked by " + conflict;
        return false;
      }
    }
    this.desired.clear();
    this.limit = "";
    for (const [id, at] of values) this.models.active.get(id)!.setProgress(at);
    this.resetBlocks();
    if (v && m) {
      this.at = v.distance;
      m.spun = v.spin ?? this.at / Math.max(0.0001, m.cfg.ride!.diameter * 0.5 * m.cfg.scale);
      m.drive(this.guide, this.field, this.pose(this.at), 0);
    }
    return true;
  }
  pose(t: number) {
    return vehiclePose(this.guide, this.field, this.route!, this.who!.cfg, t);
  }
  seek(s: number, continuous = false) {
    if (!this.who || !this.route) return false;
    const station = clamp(s, this.start, this.end);
    const from = this.at;
    // Driving and dragging the transport sweep the entire move. An explicit
    // restart or a camera recall only checks the destination.
    const steps = continuous ? Math.max(1, Math.ceil(Math.abs(station - from) / 0.17)) : 1;
    for (let i = 1; i <= steps; i++) {
      const t = from + ((station - from) * i) / steps;
      const pose = this.pose(t);
      this.limit = obstruction(this.guide, this.field, this.who.box(pose), this.barriers);
      if (this.limit) {
        this.playing = false;
        return false;
      }
      const dt = t - this.at;
      this.who.drive(this.guide, this.field, pose, dt * Math.sqrt(1 + pose.grade ** 2));
      this.at = t;
    }
    if (station >= this.end - 0.0001) this.playing = false;
    return true;
  }
  get driving() {
    return this.mode === "drive";
  }
  enterDrive(auto = true) {
    if (!this.who || !this.route) return false;
    this.stop();
    this.mode = "drive";
    this.yaw = 0;
    this.pitch = 0;
    this.seek(this.at >= this.end - 0.05 ? this.start : this.at);
    this.playing = auto && !this.limit;
    this.follow(1);
    return true;
  }
  follow(factor: number) {
    if (!this.who || !this.route) return;
    const m = this.who;
    const pose = m.pose!;
    if (!pose) return;
    const { pos, target } = rideCamera(
      m,
      pose,
      this.seat,
      this.yaw,
      this.pitch,
      this.at,
      this.guide,
      this.route,
      this.field,
    );
    if (this.seat === "cab") factor = 1;
    this.focus.lerp(target, factor);
    this.camera.position.lerp(pos, factor);
    this.camera.lookAt(this.focus);
    this.setFov(this.seat === "cab" ? 69 : 54);
  }
  setFov(fov: number) {
    if (this.camera.fov !== fov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }
  locate(x: number, z: number) {
    if (this.driving && this.route) {
      const nearest = nearestStation(this.route, x, z, this.start, this.end);
      if (nearest.d > clamp(0.04 * this.field.span, 3, 16)) return "Choose a point on the current route.";
      this.playing = false;
      this.seek(nearest.s, true);
      this.follow(1);
      return this.limit;
    }
    if (this.mode === "walk" && !this.enterWalk([x, 0, z])) return this.limit;
    return "";
  }
  enterWalk(eye?: V3, look?: V3) {
    const exiting = this.driving;
    const pt = this.camera.position.clone();
    const fwd = this.camera.getWorldDirection(new T.Vector3());
    const candidates: V3[] = [];
    const search = (x: number, z: number, max: number) => {
      const step = Math.max(0.48, max / 16);
      for (let i = 1; i <= 16; i++) {
        const r = i * step;
        if (r > max + 0.0001) break;
        for (let j = 0; j < i * 6; j++) {
          const angle = (j / (i * 6)) * 2 * Math.PI;
          candidates.push([x + r * Math.cos(angle), 0, z + r * Math.sin(angle)]);
        }
      }
    };
    if (eye) {
      // Allow pointer imprecision without jumping to another region.
      candidates.push(eye);
      search(eye[0], eye[2], Math.min(1.58, 0.008 * this.field.span));
    } else if (exiting && this.who) {
      const p = this.who.group;
      p.updateMatrixWorld();
      const m = this.who,
        box = m.box(),
        c = Math.cos(box.yaw),
        s = Math.sin(box.yaw);
      const lateral = box.width / 2 + 0.71,
        behind = box.depth / 2 + 0.74;
      const side = Math.sign(m.cfg.ride!.eye[0]) || 1;
      for (const z of [0.19 * box.depth, 0, -0.19 * box.depth])
        for (const x of [side * lateral, -side * lateral])
          candidates.push([box.x + x * c + z * s, box.y, box.z - x * s + z * c]);
      for (const z of [-behind, behind]) candidates.push([box.x + z * s, box.y, box.z + z * c]);
      fwd.set(0, 0, 1).applyQuaternion(p.quaternion);
    }
    if (!exiting && !eye) {
      candidates.push(pt.toArray() as V3);
      const r = this.route ?? this.field.routes[0];
      if (r) {
        const a = r.sample(0.49 * r.length);
        candidates.push([a.x, a.y, a.z]);
        const b = r.sample(0.81 * r.length);
        candidates.push([b.x, b.y, b.z]);
      }
      if (this.guide.stage.climate.water !== undefined) search(pt.x, pt.z, this.field.span * 0.49);
      candidates.push([this.focus.x, 0, this.focus.z], [0, 0, 0]);
      search(0, 0, 0.55 * this.field.span);
    }
    for (const [x, base, z] of candidates) {
      const y = floorAt(this.guide, this.field, x, z);
      if (y === null || (exiting && Math.abs(y - base) > 0.59) || !this.walkable(x, y, z, 0)) continue;
      this.stop();
      this.mode = "walk";
      this.camera.position.set(x, y + 1.68, z);
      if (look)
        fwd
          .set(...look)
          .sub(this.camera.position)
          .normalize();
      this.yaw = Math.atan2(-fwd.x, -fwd.z);
      this.pitch = clamp(Math.asin(fwd.y), -0.31, 0.26);
      this.setFov(65);
      this.walk(0);
      return true;
    }
    if (exiting) this.playing = false;
    this.limit = "No clear footing here";
    return false;
  }
  walkable(x: number, y: number, z: number, dy: number) {
    if (Math.abs(dy) > 0.29 || !this.field.contains(x, z, 0.35)) return false;
    const water = this.guide.stage.climate.water;
    if (water != null && y < water - 0.19) return false;
    const b: Box = { x, z, y, yaw: 0, width: 0.44, depth: 0.44, height: 1.83, label: "Eye" };
    if (this.who && clearance(b, this.who.box()) < 0.02) return false;
    if (this.barriers.some((o) => clearance(b, o) < 0.01)) return false;
    return (
      this.guide.stage.corridors.some((p) => inside(p, x, z)) ||
      Math.hypot(this.field.surface(x, z).dx, this.field.surface(x, z).dz) < 1.15
    );
  }
  axis(a: string, b: string) {
    return +this.keys.has(a) - +this.keys.has(b);
  }
  walk(dt: number) {
    const p = this.camera.position;
    const u = this.axis("KeyD", "KeyA") + this.axis("ArrowRight", "ArrowLeft") + this.stick.x;
    const v = this.axis("KeyW", "KeyS") + this.axis("ArrowUp", "ArrowDown") - this.stick.y;
    const dist = ((this.keys.has("ShiftLeft") ? 6.15 : 2.7) * dt) / Math.max(1, Math.hypot(u, v));
    const cs = Math.cos(this.yaw),
      sn = Math.sin(this.yaw);
    const dx = (cs * u - sn * v) * dist,
      dz = (-sn * u - cs * v) * dist;
    if (u || v) {
      const n = Math.ceil(dist / 0.14) || 1;
      this.limit = "";
      for (let k = 0; k < n; k++) {
        for (const [a, b] of [
          [dx / n, dz / n],
          [dx / n, 0],
          [0, dz / n],
        ]) {
          if (!a && !b) continue;
          const x = p.x + a,
            z = p.z + b,
            y = floorAt(this.guide, this.field, x, z);
          if (y !== null && this.walkable(x, y, z, y + 1.68 - p.y)) {
            p.set(x, y + 1.68, z);
            break;
          }
        }
      }
    }
    this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
    this.focus.copy(p).addScaledVector(this.camera.getWorldDirection(new T.Vector3()), 5.25);
  }
  look(dx: number, dy: number) {
    this.yaw += dx * (this.driving ? 0.004 : -0.004);
    this.pitch = clamp(this.pitch + dy * (this.driving && this.seat !== "cab" ? 0.004 : -0.004), -1.28, 1.28);
    if (this.driving && this.seat === "cab" && this.who?.cfg.ride?.aperture?.lining) {
      this.yaw = clamp(this.yaw, -0.46, 0.46);
      this.pitch = clamp(this.pitch, -0.31, 0.33);
    }
  }
  stop() {
    this.mode = "orbit";
    this.keys.clear();
    this.stick = { x: 0, y: 0 };
    this.playing = false;
    this.limit = "";
  }
  update(dt: number) {
    for (const [id, dest] of this.desired) {
      const model = this.models.active.get(id);
      if (!model?.active) {
        this.desired.delete(id);
        continue;
      }
      const step = dt / Math.max(0.1, model.active.getClip().duration),
        old = model.progress;
      const v = old + clamp(dest - old, -step, step);
      if (v < old && model.cfg.opening) {
        const boxes = obstacle(model.cfg, model.box(), v);
        const actor = this.who?.box(),
          p = this.camera.position;
        const viewer: Box = {
          x: p.x,
          y: p.y - 1.68,
          z: p.z,
          yaw: 0,
          width: 0.45,
          depth: 0.45,
          height: 1.84,
          label: "Eye",
        };
        if (
          boxes.some(
            (b) =>
              (actor && clearance(b, actor) < 0.05) || (this.mode === "walk" && clearance(b, viewer) < 0.05),
          )
        ) {
          this.limit = "Opening occupied";
          this.desired.set(id, 1);
          continue;
        }
      }
      model.setProgress(v);
      if (Math.abs(v - dest) < 0.0001) {
        this.desired.delete(id);
        if (dest === 1 && this.limit === "Opening occupied") this.limit = "";
      }
      this.resetBlocks();
    }
    if (this.driving) {
      const dir = this.axis("KeyW", "KeyS") + this.axis("ArrowUp", "ArrowDown") - this.stick.y;
      if (dir) this.playing = false;
      if (dir || this.playing) this.seek(this.at + (dir ? clamp(dir, -1, 1) : 1) * dt * this.speed, true);
      this.follow(1 - Math.exp(-dt * 8));
    }
    if (this.mode === "walk") this.walk(dt);
  }
}
