import * as T from "three/webgpu";
import { createWebGPU, initWebGPU } from "../utils/gpu.ts";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { ProjectSummary } from "../types";
import { type Environment, type V3, type View, copy } from "./document.ts";
import { Field } from "./field.ts";
import { Builder } from "./scheduler.ts";
import { Materials, geometryFrom, TerrainShader } from "./surface.ts";
import { buildRouteTrack, surfaceWeatherEnabled } from "./surfaceWeather.ts";
import { Atmosphere, horizon } from "./atmosphere.ts";
import { passage, siteDetails, release } from "./kit.ts";
import { scattering } from "./scatter.ts";
import { Models } from "./objects.ts";
import { Aperture } from "./aperture.ts";
import { Journey, type Mode, type Seat } from "./journey.ts";
import { Optics } from "./optics.ts";
import { Lamps } from "./lights.ts";
import { setRooms } from "./air.ts";
import { inside, floorAt } from "./navigation.ts";
export interface Stats {
  revision: number;
  moving: boolean;
  building: boolean;
  time: number;
  models: number;
  pending: number;
  issues: string[];
  ready: boolean;
  draws: number;
  tris: number;
  camera: V3;
  angle: number;
  fov: number;
  mode: Mode;
  seat: Seat;
  playing: boolean;
  at: number;
  end: number;
  start: number;
  blocked: string;
  speed: number;
  aperture: number | null;
  vehicle: V3 | null;
  fps: number;
  terrain: number;
  instances: number;
  headlights: boolean;
}
export type RayHit = { pos: V3; item: string | null; x: number; y: number; evt: PointerEvent };
export interface Handlers {
  status: (s: Stats) => void;
  error: (s: string) => void;
  compiled: (f: Field) => void;
  input: (phase: "start" | "drag" | "end" | "cancel" | "hover" | "tap", hit: RayHit | null) => void;
  change?: () => void;
}
export const freshStats = (): Stats => ({
  revision: 0,
  moving: false,
  building: true,
  time: 0,
  models: 0,
  pending: 0,
  issues: [],
  ready: false,
  draws: 0,
  tris: 0,
  camera: [0, 0, 0],
  angle: 0,
  fov: 50,
  mode: "orbit",
  seat: "chase",
  playing: false,
  at: 0,
  start: 0,
  end: 0,
  speed: 8,
  blocked: "",
  aperture: null,
  vehicle: null,
  fps: 0,
  terrain: 0,
  instances: 0,
  headlights: true,
});
import { flight } from "./flight.ts";
type Transition = { from: View; to: View; t: number; duration: number; lift: number };

export class Viewport {
  scene = new T.Scene();
  stage = new T.Group();
  extras = new T.Group();
  sections = new T.Group();
  guides = new T.Group();
  rays = new T.Raycaster();
  gfx: T.WebGPURenderer;
  cam = new T.PerspectiveCamera(46, 1, 0.06, 4800);
  controls: OrbitControls;
  sky: Atmosphere;
  materials: Materials;
  models: Models;
  aperture: Aperture;
  journey: Journey;
  terrain: TerrainShader;
  lamps = new Lamps();
  optics: Optics;
  siteLamps: V3[] = [];
  build: Builder;
  field?: Field;
  doc!: Environment;
  pending!: Environment;
  ground?: T.Mesh<T.BufferGeometry, T.MeshStandardNodeMaterial>;
  distant?: ReturnType<typeof horizon>;
  cover?: ReturnType<typeof scattering>;
  fps = 0;
  ms = 0;
  building = false;
  paused = false;
  reduced = false;
  dirty = true;
  recapture = 0;
  time = 0;
  linkWeather = false;
  freeze = false;
  small = false;
  transition?: Transition;
  mode: "inspect" | "place" | "draw" | "sculpt" | "edit" = "inspect";
  private afterResize: ResizeObserver;
  private frame = 0;
  private previous = 0;
  private frames = 0;
  private interval = 0;
  private lastInfo = 0;
  private canvas: HTMLCanvasElement;
  private hooks: Handlers;
  private abort = new AbortController();
  private reload = false;
  private ready = false;
  private startPointer?: { x: number; y: number; id: number; action: boolean };
  private serial = 0;
  private initialView?: View;
  private looping = false;
  private failure = false;
  private dead = false;
  private request = () => {
    if (!this.dead) {
      this.dirty = true;
      if (!this.looping) {
        this.looping = true;
        this.frame = requestAnimationFrame(this.tick);
      }
    }
  };
  static async create(canvas: HTMLCanvasElement, projects: ProjectSummary[], hooks: Handlers) {
    const gfx = createWebGPU({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
      alpha: false,
      stencil: false,
    });
    try {
      await initWebGPU(gfx);
      return new Viewport(canvas, projects, hooks, gfx);
    } catch (error) {
      if (gfx.initialized) await gfx.dispose();
      throw error;
    }
  }
  private constructor(canvas: HTMLCanvasElement, projects: ProjectSummary[], hooks: Handlers, gfx: T.WebGPURenderer) {
    this.gfx = gfx;
    this.canvas = canvas;
    this.hooks = hooks;
    this.small = matchMedia("(max-width: 780px), (pointer: coarse)").matches;
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.freeze = this.reduced;
    this.cam.coordinateSystem = T.WebGPUCoordinateSystem;
    this.cam.updateProjectionMatrix();
    gfx.setClearColor(0x152232);
    gfx.toneMapping = T.AgXToneMapping;
    gfx.outputColorSpace = T.SRGBColorSpace;
    gfx.shadowMap.enabled = true;
    gfx.shadowMap.type = T.PCFShadowMap;
    gfx.info.autoReset = false;
    gfx.onDeviceLost = () => {
      if (this.dead) return;
      this.paused = true;
      this.rejected("WebGPU device lost. Reopen the environment to resume.");
    };
    const signal = this.abort.signal;
    const device = (gfx.backend as { device?: EventTarget }).device;
    device?.addEventListener("uncapturederror", (event) => {
      if (this.dead || this.paused) return;
      this.paused = true;
      const { error } = event as Event & { error: { message: string } };
      this.rejected("WebGPU rendering error. " + error.message.slice(0, 240));
    }, { signal });
    canvas.addEventListener("pointerdown", this.startPick, { capture: true, signal });
    canvas.addEventListener("pointermove", this.movePick, { capture: true, signal });
    canvas.addEventListener("pointerup", this.endPick, { capture: true, signal });
    canvas.addEventListener("pointercancel", this.cancelPick, { capture: true, signal });
    canvas.addEventListener(
      "pointerleave",
      () => {
        if (!this.startPointer) {
          this.terrain.cursor(0, 0, 0);
          this.request();
        }
      },
      { signal },
    );
    canvas.addEventListener(
      "wheel",
      () => {
        this.transition = undefined;
      },
      { signal, passive: true },
    );
    window.addEventListener("blur", this.stopKeys, { signal });
    document.addEventListener("visibilitychange", this.onVisibility, { signal });
    const c = (this.controls = new OrbitControls(this.cam, canvas));
    c.enableDamping = false;
    c.minDistance = 0.42;
    c.maxDistance = 960;
    c.maxPolarAngle = Math.PI - 0.0001;
    c.zoomToCursor = true;
    c.screenSpacePanning = true;
    c.addEventListener("change", this.request);
    this.scene.add(this.stage, this.guides, this.lamps.group);
    this.stage.name = "Site";
    this.stage.add(this.extras, this.sections);
    this.sections.name = "Interior";
    this.extras.name = "Fittings";
    this.sky = new Atmosphere(this.scene, this.small);
    this.optics = new Optics(gfx, this.small, this.sky.windTexture);
    this.materials = new Materials(this.request, hooks.error);
    this.aperture = new Aperture(this.materials);
    this.stage.add(this.aperture.mount);
    this.models = new Models(projects, () => this.assetsChanged());
    this.stage.add(this.models.group);
    this.journey = new Journey(this.cam, this.models);
    this.terrain = new TerrainShader(this.materials);
    this.build = new Builder(this.compiled, this.rejected);
    this.afterResize = new ResizeObserver(this.resize);
    this.afterResize.observe(canvas);
    this.resize();
  }
  private wantedPose?: View["blocking"];
  private recallPose() {
    if (!this.wantedPose || this.models.pending.size || this.models.errors.size) return;
    const state = this.wantedPose;
    if (this.journey.restore(state)) {
      if (state.headlights != null) this.lamps.enabled = state.headlights;
      this.optics.invalidateContacts();
    }
    this.wantedPose = undefined;
  }
  private assetsChanged() {
    if (this.dead || !this.field) return;
    this.journey.rebind();
    this.recallPose();
    this.optics.invalidateContacts();
    this.lamps.update(this.doc, this.siteLamps, this.models, this.journey.who);
    this.request();
    this.send();
  }
  private stopKeys = () => {
    this.journey.keys.clear();
    this.journey.stick = { x: 0, y: 0 };
    this.previous = 0;
  };
  private onVisibility = () => {
    this.stopKeys();
    if (!document.hidden) this.request();
  };
  private resize = () => {
    const w = this.canvas.clientWidth,
      h = this.canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.max(
      0.75,
      Math.min(devicePixelRatio, this.small ? 1.55 : 1.75, Math.sqrt(2949120 / (w * h))),
    );
    this.gfx.setPixelRatio(ratio);
    this.gfx.setSize(w, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
    this.request();
  };
  submit(doc: Environment, reset = false) {
    this.building = true;
    this.failure = false;
    const json = JSON.stringify(doc);
    this.pending = JSON.parse(json);
    this.reload ||= reset;
    this.build.request(json);
    this.send();
  }
  private rejected = (error: string) => {
    this.failure = true;
    this.building = false;
    this.send();
    this.hooks.error(error);
  };
  private compiled = (field: Field, ms: number) => {
    if (this.dead) return;
    this.ms = ms;
    this.field = field;
    const doc = this.pending;
    // Rebuilding the field re-grounds all actors. Keep any temporary pose whose source
    // placement is unchanged. A deliberate edit to that actor (including Undo) takes priority.
    if (!this.reload && this.ready && !this.wantedPose) {
      const state = this.journey.remember(this.lamps.enabled);
      const unchanged = new Set(
        doc.stage.objects
          .filter((p) => JSON.stringify(this.models.active.get(p.id)?.cfg) === JSON.stringify(p))
          .map((p) => p.id),
      );
      state.clips = state.clips.filter((c) => unchanged.has(c.actor));
      if (state.travel && !unchanged.has(state.travel.actor)) state.travel = undefined;
      this.wantedPose = state;
    }
    this.doc = doc;
    this.building = false;
    this.cam.far = Math.max(1200, field.span * 15, Math.abs(doc.terrain.datum) + 600);
    this.cam.updateProjectionMatrix();
    this.controls.maxDistance = field.span * 3.8;
    if (this.ground) {
      this.ground.geometry.dispose();
      this.ground.removeFromParent();
    }
    this.ground = new T.Mesh(geometryFrom(field), this.terrain.material);
    this.ground.name = "Terrain";
    this.ground.castShadow = true;
    this.ground.receiveShadow = true;
    this.stage.add(this.ground);
    this.frameSite();
    this.updateHorizon();
    this.updateCover();
    this.setSky();
    this.journey.stop();
    this.controls.enabled = true;
    this.journey.configure(doc, field);
    if (this.reload || !this.ready) {
      this.ready = true;
      this.view(
        this.initialView ?? doc.stage.views.find((s) => s.label === doc.stage.start) ?? doc.stage.views[0],
        true,
      );
      this.initialView = undefined;
    }
    this.reload = false;
    this.models.sync(doc, field, true);
    this.request();
    this.hooks.compiled(field);
  };
  private updateHorizon() {
    if (this.distant) release(this.distant);
    this.distant = horizon(this.field!, this.doc);
    this.stage.add(this.distant);
  }
  private updateCover() {
    if (this.cover) release(this.cover.group);
    this.cover = scattering(this.doc, this.field!);
    this.stage.add(this.cover.group);
    this.optics.contactSources([this.extras, this.cover.group, this.models.group]);
  }
  private frameSite() {
    this.optics.contributors.clear();
    this.optics.coat(this.ground!, "terrain", this.terrain.surface);
    this.optics.coat(this.sky.water, "water");
    for (const part of [...this.sections.children, ...this.extras.children]) release(part);
    for (const section of this.doc.stage.corridors) this.sections.add(passage(section, this.materials));
    this.sections.traverse((o) => {
      if (o instanceof T.Mesh && o.material.name === "Sealed slab") this.optics.coat(o, "floor");
    });
    const { group, lamps } = siteDetails(this.doc, this.field!, this.materials);
    this.extras.add(group);
    this.siteLamps = lamps;
  }
  private probeKey = "";
  private trackKey = "";
  private syncTrack() {
    if (!this.field || !this.doc) return;
    const enabled = surfaceWeatherEnabled(this.doc.stage.climate);
    const who = enabled ? this.journey.who : undefined;
    const key = who?.cfg.ride ? `1:${who.cfg.id}:${this.journey.at.toFixed(3)}:${this.doc.paths.length}` : "0";
    if (key === this.trackKey) return;
    this.trackKey = key;
    this.terrain.setTrack(who?.cfg.ride ? buildRouteTrack(this.doc, this.field, who.cfg, this.journey.at) : null);
  }
  private setSky() {
    const s = this.doc.stage.climate;
    setRooms(this.sky.rooms, this.doc.stage.corridors);
    this.sky.uniforms.baseLevel.value = this.doc.terrain.datum;
    this.sky.shoal.sync(this.field!, s.water !== undefined);
    this.sky.sync(s, this.field!.span, this.gfx);
    for (const model of this.models.active.values()) model.finish.sync(s);
    this.terrain.sync(this.doc);
    if (this.distant) this.distant.userData.snow.value = s.snow;
    if (this.cover) {
      this.cover.snow.value = s.snow;
      this.cover.wind.value = s.wind;
      this.cover.enhanced.value = surfaceWeatherEnabled(s) ? 1 : 0;
    }
    const key = JSON.stringify([
      s.hour,
      s.azimuth,
      s.clouds,
      s.strike,
      s.strikeCycle,
      s.strikeBearing,
      this.field!.span,
      this.doc.terrain.datum,
    ]);
    if (key !== this.probeKey || !this.sky.pmrem) {
      this.probeKey = key;
      this.recapture = this.sky.pmrem ? performance.now() + 214 : 1;
    }
  }
  stageChanged(doc: Environment, what: "sky" | "objects" | "site" | "views") {
    if (this.building || !this.field || this.failure) {
      this.submit(doc);
      return;
    }
    const stage = this.doc.stage;
    const water = stage.climate.water,
      range = stage.climate.range;
    this.doc.stage = copy(doc.stage);
    this.doc.title = doc.title;
    this.pending = this.doc;
    if (what === "sky") {
      if (this.doc.stage.climate.water !== water) this.updateCover();
      if (this.doc.stage.climate.range !== range) this.updateHorizon();
      this.setSky();
    } else if (what !== "views") {
      if (what === "site") {
        this.frameSite();
        setRooms(this.sky.rooms, this.doc.stage.corridors);
        this.terrain.sync(this.doc);
        this.updateCover();
      }
      this.journey.configure(this.doc, this.field);
      this.models.sync(this.doc, this.field);
    }
    this.request();
  }
  refresh() {
    if (this.field) this.models.sync(this.doc, this.field, true);
  }
  stats(): Stats {
    const j = this.journey;
    const dir = this.cam.getWorldDirection(new T.Vector3()),
      models = this.models;
    return {
      revision: j.revision,
      moving: !!j.desired.size,
      building: this.building,
      time: this.ms,
      models: models.active.size,
      pending: models.pending.size,
      issues: [...models.errors.values(), ...models.changed.values()],
      ready: this.ready && !this.failure && !this.building && !models.pending.size && !models.errors.size,
      draws: this.optics.calls,
      tris: this.optics.tris,
      camera: this.cam.position.toArray() as V3,
      angle: Math.atan2(dir.x, -dir.z),
      fov: this.cam.fov,
      mode: j.mode,
      seat: j.seat,
      playing: j.playing,
      at: j.at,
      start: j.start,
      end: j.end,
      blocked: j.limit,
      speed: j.speed,
      aperture: [...models.active.values()].find((m) => m.cfg.opening && m.active)?.progress ?? null,
      vehicle: j.who?.position ?? null,
      fps: this.fps,
      headlights: this.lamps.enabled,
      terrain: (this.ground?.geometry.index?.count ?? 0) / 3,
      instances: (this.field?.instances.length ?? 0) / 8,
    };
  }
  send() {
    this.hooks.status(this.stats());
    this.lastInfo = performance.now();
  }
  invalidate() {
    this.request();
    this.send();
  }
  current(label = "View", includePose = false): View {
    const target = this.journey.mode === "orbit" ? this.controls.target : this.journey.focus;
    return {
      eye: this.cam.position.toArray() as V3,
      target: target.toArray() as V3,
      label,
      fov: this.cam.fov,
      ...(includePose ? { blocking: this.journey.remember(this.lamps.enabled) } : {}),
    };
  }
  view(v: View, snap = false) {
    if (!this.field) {
      this.initialView = v;
      return;
    }
    this.orbit();
    this.wantedPose = v.blocking;
    if (!this.reload && this.models.active.size) this.recallPose();
    const from = this.current();
    const j = this.journey,
      blocks = j.who ? [...j.barriers, j.who.box()] : j.barriers;
    const path = snap || this.reduced ? null : flight(this.doc, this.field, from, v, blocks);
    this.transition = undefined;
    if (!path) {
      this.cam.position.set(...v.eye);
      this.controls.target.set(...v.target);
      this.journey.setFov(v.fov);
      this.controls.update();
    } else this.transition = { from, to: copy(v), ...path, t: 0 };
    this.request();
    this.send();
  }
  overview(top = false) {
    const h = this.field!.span * 0.5,
      y = this.doc.terrain.datum;
    const m = 1 / Math.min(1, this.cam.aspect);
    this.view({
      label: "Site",
      eye: top ? [0, y + h * 2.49 * m, h * 0.003] : [h * 0.99 * m, y + h * 1.27 * m, h * 1.52 * m],
      target: [0, y, 0],
      fov: 53,
    });
  }
  focus(x: number, z: number) {
    if (!this.field) return;
    const y = floorAt(this.doc, this.field, x, z) ?? this.field.surface(x, z).y;
    const delta = this.cam.position.clone().sub(this.controls.target);
    if (delta.length() > this.field.span * 0.45) delta.setLength(this.field.span * 0.284);
    if (delta.length() < 2) delta.setLength(5);
    delta.y = Math.max(2, delta.y);
    this.view({ label: "Focus", eye: [x + delta.x, y + delta.y, z + delta.z], target: [x, y, z], fov: 53 });
  }
  orbit() {
    if (this.journey.mode !== "orbit") {
      const j = this.journey;
      if (j.driving && j.seat === "cab") {
        // Return to a valid outside viewpoint before restoring the shell.
        j.seat = "chase";
        j.yaw = 0;
        j.pitch = 0;
        j.follow(1);
        j.seat = "cab";
      }
      this.controls.target.copy(this.journey.focus);
      this.journey.stop();
      this.controls.enabled = true;
      this.controls.update();
      this.request();
    }
    this.send();
  }
  explore(mode: Mode, auto = false) {
    if (!this.field) return false;
    this.transition = undefined;
    this.mode = "inspect";
    if (mode === "orbit") this.orbit();
    else if (mode === "drive") this.journey.enterDrive(auto);
    else this.journey.enterWalk();
    this.controls.enabled = this.journey.mode === "orbit";
    this.terrain.cursor(0, 0, 0);
    this.request();
    this.send();
    return this.journey.mode === mode;
  }
  door(id?: string, open?: boolean) {
    const chosen = id ?? [...this.models.active.values()].find((m) => m.cfg.opening)?.cfg.id;
    if (chosen) this.journey.toggleDoor(chosen, open);
    this.request();
    this.send();
  }
  private animateView(dt: number) {
    const a = this.transition;
    if (!a) return;
    a.t = Math.min(1, a.t + dt / a.duration);
    const t = a.t * a.t * (3 - 2 * a.t);
    const u = new T.Vector3(...a.from.eye),
      v = new T.Vector3(...a.to.eye);
    this.cam.position.lerpVectors(u, v, t);
    this.cam.position.y += Math.sin(Math.PI * t) * a.lift;
    this.controls.target.lerpVectors(new T.Vector3(...a.from.target), new T.Vector3(...a.to.target), t);
    this.journey.setFov(T.MathUtils.lerp(a.from.fov, a.to.fov, t));
    this.controls.update();
    if (a.t >= 1) this.transition = undefined;
  }
  render() {
    if (!this.field || this.dead) return;
    // Advance WebGPU nodeFrame once per logical exposure so skinned props and
    // light/shadow nodes update during offline captures and synchronous seeks.
    this.gfx.inspector.nodeFrame.update();
    const j = this.journey;
    const p = this.cam.position;
    const room = this.doc.stage.corridors.some((c) => inside(c, p.x, p.z) && p.y < c.at[1] + c.height);
    const focus = j.mode === "orbit" ? this.controls.target : j.focus;
    const d = p.distanceTo(focus);
    const localLevel = floorAt(this.doc, this.field, p.x, p.z);
    const base = Math.max(
      this.field.contains(p.x, p.z) ? (localLevel ?? -Infinity) : -Infinity,
      this.doc.stage.climate.water ?? -Infinity,
    );
    if (p.y < base + 0.14 && j.mode === "orbit") {
      p.y = base + 0.14;
      this.cam.lookAt(focus);
    }
    this.sky.update(this.time, focus, Math.max(24, d * 0.96), room, this.freeze);
    this.terrain.uniforms.clock.value = this.time;
    this.syncTrack();
    if (this.cover) this.cover.time.value = this.time;
    const onboard = j.driving && j.seat === "cab" ? j.who : undefined;
    this.aperture.display(onboard?.group, onboard?.cfg.ride);
    this.optics.glass.set(this.cam, this.doc.stage.climate, onboard?.group, onboard?.cfg.ride);
    this.lamps.tick(this.cam, j.who);
    this.cam.updateMatrixWorld(true);
    if (j.driving || j.desired.size) this.optics.invalidateContacts();
    this.optics.air.sync(this.doc, this.sky, this.lamps, this.time, this.optics.enabled);
    if (this.optics.air.active) this.sky.fog.density = 0;
    this.optics.render(
      this.gfx,
      this.scene,
      this.cam,
      this.doc.stage.climate,
      this.field,
      room,
      localLevel ?? this.doc.terrain.datum,
      focus,
    );
  }
  private tick = (now: number) => {
    this.looping = false;
    if (this.dead || this.paused || document.hidden || !this.field) return;
    const dt = this.previous ? Math.min(0.09, (now - this.previous) / 1000) : 0.016;
    this.previous = now;
    const c = this.doc.stage.climate;
    if (!this.freeze) this.time += dt;
    if (this.recapture && this.recapture <= now) {
      this.recapture = 0;
      this.sky.capture(this.gfx);
      this.dirty = true;
    }
    this.animateView(dt);
    this.journey.update(dt);
    if (this.linkWeather && this.journey.driving)
      this.time = (this.journey.at - this.journey.start) / this.journey.speed;
    if (this.dirty || this.transition || this.journey.active() || !this.freeze) {
      this.dirty = false;
      this.render();
      if (!this.interval) this.interval = now;
      this.frames++;
      if (now - this.interval > 680) {
        this.fps = Math.round((this.frames * 1000) / (now - this.interval));
        this.interval = now;
        this.frames = 0;
      }
    }
    if (now - this.lastInfo >= 95) this.send();
    const dynamic = c.precipitation > 0 || c.wind > 0 || c.water != null || (c.strike && c.strikeCycle);
    if (
      this.journey.active() ||
      this.transition ||
      this.recapture ||
      (!this.freeze && dynamic) ||
      this.dirty ||
      now - this.lastInfo > 40
    )
      this.request();
    else {
      this.send();
      this.previous = 0;
      this.interval = 0;
      this.frames = 0;
    }
  };
  private pick(evt: PointerEvent, objects = false): RayHit | null {
    if (!this.ground) return null;
    const r = this.canvas.getBoundingClientRect();
    const x = evt.clientX - r.left,
      y = evt.clientY - r.top;
    this.rays.setFromCamera(new T.Vector2((x / r.width) * 2 - 1, 1 - (y / r.height) * 2), this.cam);
    const terrain = this.rays.intersectObject(this.ground, false)[0];
    if (objects) {
      let best: RayHit | null = null,
        dist = terrain?.distance ?? Infinity;
      for (const [id, item] of this.models.active) {
        const hit = this.rays.intersectObject(item.group, true)[0];
        if (hit && hit.distance < dist) {
          dist = hit.distance;
          best = { x, y, evt, item: id, pos: hit.point.toArray() as V3 };
        }
      }
      if (best) return best;
    }
    return terrain ? { x, y, evt, item: null, pos: terrain.point.toArray() as V3 } : null;
  }
  private startPick = (e: PointerEvent) => {
    this.transition = undefined;
    if (e.button !== 0 || this.startPointer || !this.field) return;
    const action =
      (this.journey.active() && this.journey.mode !== "orbit") ||
      (this.mode !== "inspect" && !e.altKey && !e.shiftKey);
    this.startPointer = { x: e.clientX, y: e.clientY, id: e.pointerId, action };
    this.canvas.focus({ preventScroll: true });
    if (!action) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.canvas.setPointerCapture(e.pointerId);
    if (this.journey.mode === "orbit") this.hooks.input("start", this.pick(e));
  };
  private movePick = (e: PointerEvent) => {
    const p = this.startPointer;
    if (p?.id === e.pointerId && p.action) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.journey.mode !== "orbit") this.journey.look(e.clientX - p.x, e.clientY - p.y);
      else this.hooks.input("drag", this.pick(e));
      p.x = e.clientX;
      p.y = e.clientY;
      this.request();
    } else if (!p && !e.buttons && this.journey.mode === "orbit" && this.mode !== "inspect") {
      this.hooks.input("hover", this.pick(e));
      this.request();
    }
  };
  private endPick = (e: PointerEvent) => {
    const p = this.startPointer;
    if (!p || p.id !== e.pointerId) return;
    this.startPointer = undefined;
    if (p.action) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      if (this.journey.mode === "orbit") this.hooks.input("end", this.pick(e));
    } else if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) this.hooks.input("tap", this.pick(e, true));
  };
  private cancelPick = (e: PointerEvent) => {
    if (this.startPointer?.id !== e.pointerId) return;
    this.startPointer = undefined;
    this.hooks.input("cancel", null);
  };
  setGuides(points: V3[], index = -1) {
    for (const item of [...this.guides.children]) release(item);
    if (!points.length) {
      this.request();
      return;
    }
    const size = Math.max(0.088, Math.min(2.6, this.cam.position.distanceTo(this.controls.target) * 0.008));
    const line = points.map((p) => new T.Vector3(...p).add(new T.Vector3(0, 0.08, 0)));
    if (line.length > 1) {
      const g = new T.BufferGeometry().setFromPoints(line);
      const l = new T.Line(
        g,
        new T.LineBasicMaterial({ color: 0x80fbf1, transparent: true, opacity: 0.87, depthTest: false }),
      );
      l.renderOrder = 100;
      this.guides.add(l);
    }
    line.forEach((p, i) => {
      const ball = new T.Mesh(
        new T.SphereGeometry(size, 14, 10),
        new T.MeshBasicMaterial({ color: i === index ? 0xffbd5e : 0x9affef, depthTest: false, transparent: true }),
      );
      ball.position.copy(p);
      ball.renderOrder = 101;
      this.guides.add(ball);
    });
    this.request();
  }
  async snapshot(w: number, h: number, mime = "image/png", quality = 0.94) {
    if (!this.field) throw Error("Wait for terrain to finish.");
    await Promise.all(this.materials.jobs);
    const r = this.gfx,
      ratio = r.getPixelRatio(),
      size = r.getSize(new T.Vector2()),
      aspect = this.cam.aspect,
      visible = this.guides.visible;
    const overlay = this.terrain.uniforms.brush.value.clone();
    this.guides.visible = false;
    this.terrain.cursor(0, 0, 0);
    try {
      r.setPixelRatio(1);
      r.setSize(w, h, false);
      this.cam.aspect = w / h;
      this.cam.updateProjectionMatrix();
      this.render();
      const promise = new Promise<Blob>((ok, err) =>
        this.canvas.toBlob((b) => (b ? ok(b) : err(Error("Image capture failed."))), mime, quality),
      );
      return promise;
    } finally {
      r.setPixelRatio(ratio);
      r.setSize(size.x, size.y, false);
      this.cam.aspect = aspect;
      this.cam.updateProjectionMatrix();
      this.guides.visible = visible;
      this.terrain.uniforms.brush.value.copy(overlay);
      this.request();
    }
  }
  dispose() {
    if (this.dead) return;
    this.dead = true;
    cancelAnimationFrame(this.frame);
    this.abort.abort();
    this.afterResize.disconnect();
    this.build.dispose();
    this.controls.dispose();
    this.models.dispose();
    this.lamps.dispose();
    this.optics.dispose();
    this.sky.dispose();
    this.terrain.dispose();
    release(this.stage);
    release(this.guides);
    this.materials.dispose();
    void this.gfx.dispose();
  }
}
