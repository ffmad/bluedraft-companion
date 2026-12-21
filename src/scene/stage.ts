import { LensPass } from "./lens";
import { focusAt } from "./timeline";
import { directed } from "./actions";
import * as T from "three/webgpu";
import { context, vec4 } from "three/tsl";
import { createWebGPU, initWebGPU } from "../utils/gpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  configureNavigation,
  applyCamera,
  cameraPose,
  faceDirections,
  GestureGuard,
  type Point,
  type CameraPose,
  type ViewFace,
} from "../../packages/viewer/cameraPath.ts";
import { ringAdapter } from "./hanger.ts";
import { Actor, createActors, dimensions, disposeTree } from "./actors";
import { makeStudio } from "./light";
import { framePoints, shotDirection, corners } from "./framing";
import {
  type Reel,
  type SourceRef,
  type StagePose,
  type ObjectPose,
  type Style,
  type ClipSetting,
  limits,
  sample,
  screenRatio,
  lightingAt,
} from "./timeline";
import { type LocalLibrary, type Source, sameAsset } from "./library";

import { clipping } from "../../packages/viewer/clipping.ts";
import { tracked, featureFromHit, type Feature } from "./tracking.ts";
import { SurfaceField } from "./surface";
import type { Tap } from "./detail";
export type Tool = "orbit" | "pan" | "move" | "lift" | "rotate" | "scale";
type Observer = {
  start: () => void;
  camera: (pose: CameraPose) => void;
  drag: (id: string, patch: Partial<ObjectPose>) => void;
  finish: () => void;
  select: (id: string, tap?: Tap) => void;
  focus: (id: string) => void;
  lost: () => void;
};
type Drag = {
  pointer: number;
  x: number;
  y: number;
  id: string;
  pose: ObjectPose;
  mode: Tool;
  plane: T.Plane;
  from: T.Vector3;
  pixel: number;
};
export class SceneStage {
  scene = new T.Scene();
  world = new T.Group();
  camera = new T.PerspectiveCamera(31, 16 / 9, 0.0005, 1000);
  lights: ReturnType<typeof makeStudio>;
  controls: OrbitControls;
  private lens?: LensPass;
  private guide = new T.Box3Helper(new T.Box3(), 0x4f9bff);
  private ray = new T.Raycaster();
  private actors = new Map<string, Actor>();
  private meshes = new Map<T.Object3D, string>();
  private version = 0;
  private stamp = "";
  private box = new T.Box3();
  private disposed = false;
  private previous: StagePose | null = null;
  private drag?: Drag;
  private guard = new GestureGuard();
  private hands = false;
  private updating = false;
  private live = false;
  private tool: Tool = "orbit";
  private double?: { id: string; time: number; x: number; y: number };
  private selected = "";
  private lastID = "";
  private listeners = new AbortController();
  private onscreen = true;
  static async create(canvas: HTMLCanvasElement, library: LocalLibrary, emit: Observer) {
    // The same device drives transparent map layers and the opaque studio.
    const renderer = createWebGPU({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    await initWebGPU(renderer);
    try {
      return new SceneStage(canvas, library, emit, renderer);
    } catch (error) {
      renderer.dispose();
      throw error;
    }
  }
  private constructor(
    public canvas: HTMLCanvasElement,
    public library: LocalLibrary,
    private emit: Observer,
    public readonly renderer: T.WebGPURenderer,
  ) {
    renderer.onDeviceLost = () => {
      if (!this.disposed) this.emit.lost();
    };
    renderer.setClearColor(0x000000, 1);
    // r187 applies output tone mapping to the entire framebuffer. Grade
    // only the lit PBR surfaces, keeping the authored backdrop, grid, guide
    // and portable LCD colours independent of the moving lights/exposure.
    renderer.contextNode = context({
      getOutput(color: T.Node<"vec4">, { material }: T.NodeBuilder) {
        return material instanceof T.MeshStandardMaterial && material.toneMapped
          ? vec4(color.toneMapping(T.NeutralToneMapping).rgb, color.a)
          : color;
      },
    });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    this.scene.add(this.world, this.guide);
    const guideMat = this.guide.material as T.Material;
    guideMat.transparent = true;
    guideMat.opacity = 0.73;
    guideMat.depthTest = false;
    guideMat.toneMapped = false;
    this.guide.visible = false;
    this.lights = makeStudio(this.scene, this.renderer);
    const opts = { signal: this.listeners.signal, capture: true };
    canvas.addEventListener("pointerdown", (e) => this.down(e), opts);
    canvas.addEventListener("pointermove", (e) => this.move(e), opts);
    canvas.addEventListener("pointerup", (e) => this.up(e), opts);
    canvas.addEventListener("pointercancel", (e) => this.up(e), opts);
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (this.drag) {
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      },
      { ...opts, passive: false },
    );
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.addEventListener("start", () => {
      if (!this.updating) {
        this.hands = true;
        this.emit.start();
      }
    });
    this.controls.addEventListener("change", () => {
      if (!this.updating && this.hands) this.emit.camera(cameraPose(this.camera, this.controls));
    });
    this.controls.addEventListener("end", () => {
      if (this.hands) {
        this.hands = false;
        this.emit.finish();
      }
    });
    this.mode("orbit");
  }
  mode(tool: Tool) {
    this.tool = tool;
    configureNavigation(this.controls, tool === "pan" ? "pan" : "orbit");
    this.controls.enableDamping = false;
    this.canvas.dataset.tool = tool;
  }
  field(box: T.Box3, at: Point, ignore?: string) {
    const meshes = [...this.meshes.entries()].flatMap(([m, id]) => (id !== ignore ? [m as T.Mesh] : []));
    return new SurfaceField(meshes, box, at);
  }
  aim(x: number, y: number) {
    const b = this.canvas.getBoundingClientRect();
    if (x < b.left || x > b.right || y < b.top || y > b.bottom) return null;
    const uv = new T.Vector2((2 * (x - b.left)) / b.width - 1, 1 - (2 * (y - b.top)) / b.height);
    this.ray.setFromCamera(uv, this.camera);
    return this.ray.ray;
  }
  pickSubject(x: number, y: number) {
    if (!this.aim(x, y)) return;
    const hit = this.ray.intersectObjects([...this.meshes.keys()], false).find(h=>{
      for(let n:T.Object3D|null=h.object;n;n=n.parent)if(!n.visible)return false
      return true
    });
    if (!hit) return;
    const actor = this.find(this.meshes.get(hit.object)!);
    if (!actor) return;
    const part = actor.parts.findIndex((p) => p.mesh === hit.object);
    const feature = featureFromHit(actor.id, part, hit);
    return { feature, point: hit.point.toArray(), label: actor.label };
  }
  resolveCamera(camera: CameraPose, track?: Feature) {
    return tracked(camera, track, track ? this.find(track.actor) : undefined);
  }
  select(id: string, color = 0x4f9bff) {
    (this.guide.material as T.LineBasicMaterial).color.setHex(color);
    this.selected = id;
  }
  enable(on: boolean) {
    this.live = on;
    this.controls.enabled = on;
    if (!on) {
      this.guard.clear();
      this.drag = undefined;
      this.hands = false;
    }
  }
  get interacting() {
    return this.hands || !!this.drag;
  }
  get items() {
    return [...this.actors.values()];
  }
  get bounds() {
    return this.box.clone();
  }
  get objects() {
    return this.world;
  }
  find(id: string) {
    return this.actors.get(id);
  }
  async load(source: Source) {
    const gltf = await this.library.gltf(source);
    try {
      if (this.disposed) throw new DOMException("Closed", "AbortError");
      return createActors(source, gltf);
    } catch (error) {
      disposeTree(gltf.scene);
      throw error;
    }
  }
  // Parse into a temporary set first. Undo, import or a missing dependency
  // must never leave the user with half a scene or a substituted revision.
  async sync(refs: SourceRef[], prepared: Actor[] = [], validate?: (items: Actor[]) => void) {
    const additions: Actor[] = [...prepared];
    const ordered: Actor[] = [];
    try {
      for (const ref of refs) {
        let group = [...this.items, ...prepared].filter(
          (a) => a.source.ref.id === ref.id && sameAsset(a.source.ref, ref),
        );
        if (!group.length) {
          group = await this.load(await this.library.lookup(ref.project, ref));
          additions.push(...group);
        }
        ordered.push(...group);
      }
      if (this.disposed) throw new DOMException("Closed", "AbortError");
      validate?.(ordered);
    } catch (error) {
      for (const a of additions) a.dispose();
      throw error;
    }
    for (const a of this.items) if (!ordered.includes(a)) a.dispose();
    this.actors.clear();
    this.meshes.clear();
    for (const actor of ordered) {
      this.actors.set(actor.id, actor);
      if (actor.node.parent !== this.world) this.world.add(actor.node);
      for (const p of actor.parts) {
        p.mesh.layers.enable(2);
        this.meshes.set(p.mesh, actor.id);
      }
    }
    this.version++;
    this.stamp = "";
  }
  pose(objects: StagePose["objects"], clips: Reel["clips"], frame: number, force = false) {
    const stamp =
      this.version +
      "|" +
      JSON.stringify(objects) +
      (Object.keys(clips).length ? "|" + JSON.stringify(clips) + ":" + frame : "");
    if (!force && stamp === this.stamp) return;
    this.stamp = stamp;
    for (const actor of this.items) actor.apply(objects[actor.id] || actor.rest, clips[actor.id], frame);
    this.box.setFromObject(this.world);
  }
  points(id?: string) {
    const pts: T.Vector3[] = [];
    for (const [m, a] of this.meshes) {
      if (id && a !== id) continue;
      const mesh = m as T.Mesh;
      if ((mesh as T.SkinnedMesh).isSkinnedMesh) pts.push(...corners(new T.Box3().setFromObject(mesh)));
      else if (mesh.geometry.boundingBox)
        for (const v of corners(mesh.geometry.boundingBox)) pts.push(v.applyMatrix4(mesh.matrixWorld));
    }
    return pts.length ? pts : corners(this.box);
  }
  fit(aspect: number, current?: CameraPose, id?: string, face?: ViewFace) {
    return framePoints(
      this.points(id),
      face ? faceDirections[face] : current ? shotDirection(current) : faceDirections.hero,
      aspect,
      current?.fov || 31,
      0.86,
    );
  }
  setSize(w: number, h: number) {
    if (this.canvas.width !== w || this.canvas.height !== h) this.renderer.setSize(w, h, false);
  }
  draw(reel: Reel, frame: number, clean = false, pose = sample(reel, frame), windowAspect?: number) {
    // Advance WebGPU nodeFrame once per logical draw so skinned meshes, lights,
    // and shadows never stay cached on an earlier pose during seeks or offline export.
    this.renderer.inspector.nodeFrame.update();
    this.pose(directed(reel, frame, pose.objects), reel.clips, frame);
    const primary=this.actors.get("root");
    if(primary)ringAdapter(primary.root,!!reel.sources[0]?.ringAdapter);
    for (const actor of this.items) actor.screens?.draw(reel, frame);
    if (reel.track) pose = { ...pose, camera: this.resolveCamera(pose.camera, reel.track) };
    this.controls.enablePan = !reel.track;
    this.controls.zoomToCursor = !reel.track;
    this.previous = pose;
    const camera = this.camera;
    const span = dimensions(this.box),
      dist = new T.Vector3(...pose.camera.eye).distanceTo(new T.Vector3(...pose.camera.target));
    const range = clipping(this.box, pose.camera);
    camera.near = range.near;
    camera.far = range.far;
    camera.aspect = windowAspect || screenRatio(reel.aspect);
    camera.updateProjectionMatrix();
    if (!this.hands) {
      this.updating = true;
      try {
        applyCamera(camera, this.controls, pose.camera);
      } finally {
        this.updating = false;
      }
    }
    this.controls.minDistance = Math.max(span * 0.001, 0.00005);
    this.controls.maxDistance = Math.max(dist * 2, span * 30);
    const mark = this.find(this.selected);
    this.guide.visible = !clean && !!mark;
    if (this.guide.visible) this.guide.box.copy(mark!.bounds()).expandByScalar(span * 0.0025);
    this.lights.update(lightingAt(reel, frame), this.box, this.stamp, camera.position.y > 0);
    if ((reel.blur || reel.style.occlusion) && !windowAspect)
      (this.lens ??= new LensPass(this.renderer)).render(
        this.scene,
        camera,
        dist * focusAt(reel, frame),
        reel.blur ?? 0,
        reel.style.occlusion,
        span,
      );
    else this.renderer.render(this.scene, camera);
    return pose.camera;
  }
  private pointer(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new T.Vector2((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height);
    this.ray.setFromCamera(ndc, this.camera);
    return this.ray.ray;
  }
  pick(e: PointerEvent) {
    this.pointer(e);
    const hit = this.ray.intersectObjects([...this.meshes.keys()], false).find(h=>{
      for(let n:T.Object3D|null=h.object;n;n=n.parent)if(!n.visible)return false
      return true
    });
    if (!hit) return null;
    return { id: this.meshes.get(hit.object)!, point: hit.point, hit };
  }

  private down(e: PointerEvent) {
    if (!this.live || !this.previous) return;
    const valid = this.guard.begin(e);
    if (this.drag) {
      e.stopImmediatePropagation();
      return;
    }
    if (!valid || e.button !== 0 || this.tool === "orbit" || this.tool === "pan") return;
    const hit = this.pick(e);
    if (!hit) return;
    const pose = this.previous.objects[hit.id];
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(new T.Vector3(0, 1, 0), hit.point);
    const pixel =
      (2 * Math.tan((Math.PI * this.camera.fov) / 360) * this.camera.position.distanceTo(hit.point)) /
      this.canvas.clientHeight;
    this.drag = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      id: hit.id,
      mode: this.tool,
      pose,
      plane,
      from: hit.point,
      pixel,
    };
    this.canvas.setPointerCapture(e.pointerId);
    this.emit.select(hit.id);
    this.emit.start();
    e.stopImmediatePropagation();
  }
  private move(e: PointerEvent) {
    if (!this.live) return;
    this.guard.move(e);
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    e.stopImmediatePropagation();
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    const step = e.shiftKey ? 15 : 0;
    const turn = d.pose.rotation[1] + dx * 0.65;
    if (d.mode === "rotate")
      this.emit.drag(d.id, {
        rotation: [d.pose.rotation[0], step ? Math.round(turn / step) * step : turn, d.pose.rotation[2]],
      });
    else if (d.mode === "scale")
      this.emit.drag(d.id, { size: limits(d.pose.size * Math.exp((dx - dy) * 0.009), 0.001, 1000) });
    else {
      const at = new T.Vector3(...d.pose.at);
      if (d.mode === "lift") at.y -= dy * d.pixel;
      else {
        const ray = this.pointer(e);
        const point = ray.intersectPlane(d.plane, new T.Vector3());
        if (point && Math.abs(ray.direction.y) > 0.08) at.add(point.sub(d.from));
        else {
          const side = new T.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).setY(0).normalize();
          at.addScaledVector(side, d.pixel * dx).addScaledVector(
            new T.Vector3().crossVectors(side, new T.Vector3(0, 1, 0)),
            d.pixel * dy,
          );
        }
      }
      if (step) {
        const grid = 10 ** Math.round(Math.log10(dimensions(this.box) / 32));
        at.divideScalar(grid).round().multiplyScalar(grid);
      }
      this.emit.drag(d.id, { at: at.toArray() });
    }
  }
  private up(e: PointerEvent) {
    if (!this.live) return;
    const hitTest = this.guard.end(e);
    if (this.drag) {
      e.stopImmediatePropagation();
      if (e.pointerId === this.drag.pointer) {
        this.drag = undefined;
        this.emit.finish();
      }
      return;
    }
    if (!hitTest) return;
    const where = this.pick(e),
      id = where?.id || "";
    const prev = this.double,
      now = performance.now();
    if (
      id &&
      prev &&
      prev.id === id &&
      now - prev.time < 350 &&
      Math.hypot(prev.x - e.clientX, prev.y - e.clientY) < 26
    ) {
      this.double = undefined;
      this.emit.focus(id);
    } else {
      this.double = { id, time: now, x: e.clientX, y: e.clientY };
      if (!where || (this.tool !== "orbit" && this.tool !== "pan")) {
        this.emit.select(id);
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const part = this.find(id)?.parts.findIndex((p) => p.mesh === where.hit.object) ?? -1;
      this.emit.select(
        id,
        part < 0
          ? undefined
          : {
              actor: id,
              part,
              feature: featureFromHit(id, part, where.hit),
              point: where.point.toArray(),
              u: (e.clientX - rect.left) / rect.width,
              v: (e.clientY - rect.top) / rect.height,
            },
      );
    }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.abort();
    this.controls.dispose();
    for (const a of this.items) a.dispose();
    this.actors.clear();
    this.meshes.clear();
    this.lens?.dispose();
    this.guide.dispose();
    this.lights.dispose();
    this.renderer.dispose();
  }
}
