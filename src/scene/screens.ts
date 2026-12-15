import { MechatronicsSim, evalSimBool } from "../../packages/simulation/simEngine.ts";
import type { SimSpec, SimValue } from "../../packages/simulation/types.ts";
import { FirmwareInstance } from "../utils/firmwareHost";
import {
  mountLiveDisplay,
  renderLiveDisplay,
  disposeMountedDisplay,
  type MountedDisplay,
} from "../utils/displayRenderer";
import type { Actor } from "./actors";
import { sample, FPS, type Reel } from "./timeline.ts";

/**
 * Displays belong to the moving meshes. Step the declarative simulation on the
 * finite take clock, independent of browser refresh, wall time and frame drops.
 * Audio, video capture, input handlers and remote resources stay out of the scene.
 */
export class SceneScreens {
  private displays: MountedDisplay[] = [];
  private firmware = new Map<string, FirmwareInstance>();
  private sim: MechatronicsSim;
  private cursor = -1;
  private doc?: Reel;
  private disposed = false;
  constructor(
    private actor: Actor,
    spec: SimSpec,
  ) {
    this.sim = new MechatronicsSim(spec, (seconds) => new Date(2000, 0, 1, 10, 8, 0, Math.round(seconds * 1000)));
    for (const d of (spec.displays || []).slice(0, 16)) {
      const id = d.target_part.toLowerCase();
      const parent = actor.parts.find(
        (p) =>
          p.partId.toLowerCase() === id ||
          p.mesh.name.toLowerCase() === id ||
          p.mesh.name.toLowerCase().endsWith("__" + id),
      );
      if (!parent || d.size_mm?.length !== 2 || !d.size_mm.every((x) => Number.isFinite(x) && x > 0)) continue;
      const display = mountLiveDisplay(d, parent.mesh, actor.unit, "portable");
      this.displays.push(display);
      // Scene imports contain only asset references. They cannot start scripts.
      // Reuse a module already opened by Model, in a new silent instance.
      if (d.firmware) {
        const instance = FirmwareInstance.replay(actor.source.ref.project, d);
        if (instance) this.firmware.set(d.id, instance);
      }
    }
  }
  get needsActivation() {
    return this.displays.some((d) => d.spec.firmware && !this.firmware.has(d.spec.id));
  }
  // Only the user's explicit button in the Motion inspector reaches this path.
  async activate() {
    const project = this.actor.source.ref.project;
    for (const { spec } of this.displays) {
      if (this.disposed) return;
      if (!spec.firmware || this.firmware.has(spec.id)) continue;
      if (!/^[a-zA-Z0-9_.-]+$/.test(project) || !/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.m?js$/.test(spec.firmware))
        throw Error("Open this display in Model first.");
      const instance = new FirmwareInstance(spec);
      instance.setAudioState(false, 0, "speaker");
      await instance.load(project);
      if (this.disposed || instance.loadError || !instance.isLoaded()) {
        instance.dispose();
        if (this.disposed) return;
        throw Error("This model’s screen could not start.");
      }
      this.firmware.set(spec.id, instance);
      this.doc = undefined;
    }
  }
  private reset() {
    this.sim.reset();
    for (const display of this.displays) {
      display.bootStartMs = 0;
      display.wasPowered = true;
    }
    if (this.cursor >= 0) for (const fw of this.firmware.values()) fw.reset();
    this.cursor = -1;
  }
  draw(reel: Reel, input: number) {
    if (!this.displays.length || this.disposed) return;
    const frame = Math.max(0, Math.round(input));
    if (this.doc !== reel || frame < this.cursor) {
      this.reset();
      this.doc = reel;
    }
    if (frame === this.cursor) return;
    const actor = this.actor;
    for (let k = this.cursor + 1; k <= frame; k++) {
      const dt = k === 0 ? 0 : 1 / FPS;
      const pose = sample(reel, k).objects[actor.id] || actor.rest;
      const joints = actor.values(pose, reel.clips[actor.id], k);
      this.sim.step(dt, actor.joints, joints, null);
      let env = this.sim.buildEnv(joints);
      for (const fw of this.firmware.values()) {
        if (!fw.spec.power_var || evalSimBool(fw.spec.power_var, env)) {
          fw.update(dt, env, (key, val: SimValue) => {
            if (Object.hasOwn(this.sim.vars, key)) this.sim.vars[key] = val;
          });
        }
      }
      if (this.firmware.size) env = this.sim.buildEnv(joints);
      const nowMs = 1 + (1000 * k) / FPS;
      for (const d of this.displays) {
        const powered = !d.spec.power_var || evalSimBool(d.spec.power_var, env);
        if (powered && !d.wasPowered) d.bootStartMs = nowMs;
        if (!powered && d.wasPowered) this.firmware.get(d.spec.id)?.onPowerOff();
        d.wasPowered = powered;
        if (k === frame) renderLiveDisplay(d, env, k / FPS, true, { firmwareHosts: this.firmware, nowMs });
      }
    }
    this.cursor = frame;
  }
  dispose() {
    this.disposed = true;
    for (const f of this.firmware.values()) f.dispose();
    this.firmware.clear();
    for (const d of this.displays) disposeMountedDisplay(d);
    this.displays = [];
  }
}
