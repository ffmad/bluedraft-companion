<script setup lang="ts">
import { listenForMotion, type SensorHost, type MotionState } from "../../packages/simulation/phoneMotion.ts";
import { nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { Box3, Vector3, Quaternion, Matrix3, Matrix4, Mesh, type Material } from "three";
import { LocalLibrary, type Source } from "../scene/library";
import { ringAdapter } from "../scene/hanger";
import { orbitOf, fromOrbit, type CameraPose } from "../../packages/viewer/cameraPath.ts";
import { corners, framePoints } from "../scene/framing";
import {
  fittedMounts,
  trackedMounts,
  ports,
  ringSlots,
  alignHook,
  poseSwing,
  type Swing,
} from "../../packages/simulation/hanging.ts";
import { fittedRing, nextHook } from "../../packages/simulation/loop.ts";
import { isWeb } from "../../packages/simulation/webbing.ts";
import { swingClient } from "./swingClient";
import type { FabricSession, SurfacePlacements } from "./fabricSession";
import { SceneStage } from "../scene/stage";
import { defaults } from "../scene/actors";
import { recipe } from "../scene/recipes";
import { MAX_SOURCES, type Reel, type StagePose, type Look, type SourceRef } from "../scene/timeline";
import { validateBindings, readReel } from "../scene/schema";
import type { ProjectSummary } from "../types";
import Icon from "../components/StudioIcon.vue";
import PhysicalLearning from "../brain/PhysicalLearning.vue";
import type {Domain,Params} from "@bluedraft/simulation/response.ts";
function previewFabric(domain:Domain,p:Params,index:number){
  if(domain==="strap"){
    const s=cloth?.rig.straps[index];
    if(!s)throw Error("Choose an attached strap.");
    const old=s.getResponse();
    s.setResponse({returnRate:p.returnRate,retention:p.retention});
    return ()=>s.setResponse(old);
  }
  const pendant=cloth?.chain?.items.find(b=>b.m.id===target.value);
  if(domain!=="swing"||!pendant)throw Error("Select a hanging item first.");
  const old=pendant.damping;
  pendant.damping=p.damping;
  return ()=>{pendant.damping=old};
}
const props = defineProps<{
  source: Source;
  library: ProjectSummary[];
  initial?: Reel;
  initialSurfaces?: SurfacePlacements;
  initialFabric?: import("../scene/storage").Take["fabric"];
  initialMounts?: Record<string, number[]>;
  poster: string;
  editing: boolean;
}>();
const emit = defineEmits<{ ready: []; changed: []; failed: [message: string] }>();
const canvas = ref<HTMLCanvasElement>(),
  ready = ref(false),
  error = ref(""),
  mode = ref<"orbit" | "move" | "lift" | "rotate">("orbit");
const active = ref(""),
  parts = ref<{ id: string; name: string }[]>([]),
  placement = ref(false);
const lights: Record<string, Look> = {
  Daylight: "day",
  Sunset: "warm",
  Moonlight: "cool",
  Midnight: "night",
  Ink: "ink",
  Blueprint: "draft",
};
const look = ref<Look>(props.initial?.style.look || "day");
let stage: SceneStage | undefined, reel: Reel, pose: StagePose, observer: ResizeObserver;
const controller = new AbortController();
let ratio = 1,
  queue: Promise<unknown> = Promise.resolve();
const zoomBox = ref<HTMLDialogElement>(),
  expanded = ref(false),
  clips = ref(false),
  hasPins = ref(false),
  fabricReady = ref(false);
async function enlarge() {
  if (expanded.value) {
    zoomBox.value?.close();
    expanded.value = false;
    return;
  }
  expanded.value = true;
  await nextTick();
  if (!zoomBox.value?.open) zoomBox.value?.showModal();
}
function placements(): SurfacePlacements {
  return JSON.parse(JSON.stringify(surfaces));
}
const flexible = ref(false),
  pulling = ref<"" | "strap" | "panel" | "pin" | "charm">(""),
  canOpen = ref(false),
  opened = ref(false),
  hasStrap = ref(false),
  livePhysics = ref(false);
let restored = false;
let cloth: FabricSession | undefined,
  surfaces: SurfacePlacements = {},
  refreshId = 0,
  animation = 0,
  clock = 0;
const stowed = ref<import("../../packages/simulation/contents").StoredItem[]>([]);
const packing = ref(false),
  notice = ref(""),
  xray = ref(false);
const isStored = (id: string) => stowed.value.some((b) => b.id === id);
const dropTarget = ref<{ left: number; top: number; hot: boolean }>();
let dragStart: { x: number; y: number } | undefined;
function previewPocket(e: PointerEvent) {
  if (!opened.value || !props.editing || !cloth?.pocket || !stage || !canvas.value || !dragStart || !active.value)
    return;
  const id = cloth.draggingCharm || cloth.draggingPin;
  if (id !== active.value || !stage.find(id) || Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) < 9)
    return;
  const rect = canvas.value.getBoundingClientRect();
  const pt = cloth.pocket.space.opening.clone().project(stage.camera);
  if (Math.abs(pt.x) > 1 || Math.abs(pt.y) > 1 || Math.abs(pt.z) > 1) {
    dropTarget.value = undefined;
    return;
  }
  const left = Math.min(rect.width - 55, Math.max(55, (pt.x + 1) * 0.5 * rect.width));
  const top = Math.min(rect.height - 24, Math.max(24, (1 - pt.y) * 0.5 * rect.height));
  dropTarget.value = {
    left,
    top,
    hot: Math.abs(e.clientX - rect.left - left) < 53 && Math.abs(e.clientY - rect.top - top) < 25,
  };
}
const originals = new Map<Mesh, Material | Material[]>();
function lining(on: boolean) {
  if (xray.value === on) return;
  xray.value = on;
  if (on) {
    const fade = (m: Material) => {
      const copy = m.clone();
      copy.transparent = true;
      copy.opacity = 0.105;
      copy.depthWrite = false;
      return copy;
    };
    stage?.items[0].root.traverse((m) => {
      if (!(m instanceof Mesh)) return;
      originals.set(m, m.material);
      m.material = Array.isArray(m.material) ? m.material.map(fade) : fade(m.material);
    });
  } else {
    for (const [m, material] of originals) {
      for (const t of [m.material].flat()) t.dispose();
      m.material = material;
    }
    originals.clear();
  }
  cloth?.inspectInside(on);
}
const tipped = ref(false),
  rotating = ref(false),
  poured = ref(0);
const phone = ref<MotionState>("off");
const touchMotion =
  typeof window !== "undefined" &&
  (navigator.maxTouchPoints > 0 || window.matchMedia("(pointer: coarse), (max-width:680px)").matches);
const phoneHints: Record<MotionState, string> = {
  off: "",
  request: "Allow motion to shake and turn this bag.",
  listening: "Hold your phone upright to calibrate.",
  ready: "Shake gently or turn the top of your phone down.",
  shakeOnly: "Shake enabled · Hold upright to calibrate turning.",
  denied: "Motion permission denied. Use Shake or Turn over.",
  unavailable: "No motion sensor here. Use Shake or Turn over.",
  silent: "No motion readings. Use Shake or Turn over.",
};
let phoneSession: AbortController | undefined;
let pendingTurn: number | undefined;
let lastPulse = -Infinity;
let beforeTurn: CameraPose | undefined;
const hasMotion = () => ["request", "listening", "ready", "shakeOnly"].includes(phone.value);
function stopPhone() {
  phoneSession?.abort();
  phoneSession = undefined;
  pendingTurn = undefined;
  phone.value = "off";
  cloth?.motion.clearInput();
}
function enablePhone() {
  if (hasMotion()) {
    stopPhone();
    return;
  }
  stopPhone();
  const ctl = new AbortController();
  phoneSession = ctl;
  const signal = ctl.signal;
  const check = () => {
    const c = canvas.value;
    if (document.hidden || !c?.isConnected || (document.querySelector("dialog[open]") && !c.closest("dialog[open]")))
      stopPhone();
  };
  document.addEventListener("visibilitychange", check, { signal });
  window.addEventListener("pagehide", stopPhone, { signal });
  const observer = new MutationObserver(check);
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  void listenForMotion(
    window as unknown as SensorHost,
    signal,
    (state) => {
      phone.value = state;
      if (!hasMotion()) {
        ctl.abort();
        pendingTurn = undefined;
        cloth?.motion.clearInput();
      }
    },
    (sample, turn) => {
      if (!cloth || signal.aborted || !ready.value || placement.value || cloth.pointer != null) return;
      if (turn !== undefined) pendingTurn = turn;
      if (pendingTurn !== undefined && !cloth.busy) {
        const a = pendingTurn;
        pendingTurn = undefined;
        turnBag(a);
      }
      if (sample.lengthSq() < 0.01) return;
      if (reduced()) {
        if (sample.length() > 5 && performance.now() - lastPulse > 1350) {
          lastPulse = performance.now();
          shake();
        }
      } else {
        // Express a sideways phone shake in the currently visible camera axes.
        if (stage) sample.applyQuaternion(stage.camera.quaternion);
        cloth.handAcceleration(sample);
        animateFabric();
      }
    },
  );
}
function finishLandings() {
  if (!stage || !cloth?.pocket) return;
  // Commit settled actors together. Reapplying the scene pose while
  // another actor is airborne would briefly snap it back to its shelf.
  const landings = cloth.pocket.releasing ? [] : cloth.pocket.drainLandings();
  if (landings.length) {
    for (const { id } of landings) {
      const a = stage.find(id),
        obj = pose.objects[id];
      if (!a || !obj) continue;
      const r = a.node.rotation.clone().setFromQuaternion(a.node.quaternion, "YXZ");
      obj.at = a.node.position.toArray();
      obj.rotation = [(r.x * 180) / Math.PI, (r.y * 180) / Math.PI, (r.z * 180) / Math.PI];
      poured.value++;
      select(id);
    }
    stage.pose(pose.objects, {}, 0, true);
    cloth.paint();
    if (props.editing) emit("changed");
  }
  if (landings.length || packing.value !== cloth.busy) syncContents();
}
function frameTurn() {
  if (!cloth?.rig.panel || !stage) return;
  const main = stage.items[0];
  const body = cloth.rig.panel.bounds;
  const extents = new Box3().setFromObject(main.node, true).union(body);
  const points = cloth.motion.sweep(corners(extents));
  const floor = cloth.pocket?.space.floor ?? body.min.y;
  const reach = cloth.motion.travel.z + (cloth.motion.front ? 0.22 : 0.09);
  for (const x of [body.min.x, body.max.x]) points.push(new Vector3(x, floor, reach));
  for (const a of stage.items.slice(1)) {
    if (isStored(a.id)) continue;
    const box = new Box3().setFromObject(a.node, true);
    if (!box.isEmpty() && Math.abs(box.min.y - floor) < 0.005) points.push(...corners(box));
  }
  glide(framePoints(points, [0.16, 0.32, 1], ratio, 34, 0.9), 215);
}
function returnView() {
  if (!beforeTurn || !stage) return;
  const origin = beforeTurn;
  beforeTurn = undefined;
  if (!poured.value) {
    glide(origin);
    return;
  }
  const area = new Box3().setFromObject(stage.items[0].node, true);
  for (const a of stage.items.slice(1)) if (!isStored(a.id)) area.expandByObject(a.node, true);
  glide(framePoints(corners(area), [0.18, 0.59, 1], ratio, 34, 0.86));
}
function turnBag(angle: number) {
  if (!cloth?.pocket || !stage || cloth.busy || !cloth.tip(angle)) return;
  const up = angle === 0;
  if (!up && !tipped.value) {
    beforeTurn = previousView ?? pose.camera;
    endOrbit();
    closeup.value = false;
    lining(false);
    tool("orbit");
    poured.value = 0;
    frameTurn();
  }
  tipped.value = !up;
  rotating.value = cloth.motion.turning;
  finishLandings();
  if (reduced()) {
    if (up) returnView();
    draw();
  } else animateFabric();
}
function viewContents() {
  if (!cloth || !stage) return;
  if (inside.value) seeInside();
  if (!xray.value && !isStored(active.value) && stowed.value[0]) {
    tool("orbit");
    select(stowed.value[0].id);
  }
  lining(!xray.value);
  draw();
}
function shake() {
  if (!cloth?.shake()) return;
  if (reduced()) {
    finishLandings();
    draw();
  } else animateFabric();
  if (props.editing) emit("changed");
}
function syncContents() {
  stowed.value = cloth?.pocket?.snapshot() || [];
  packing.value = !!cloth?.busy;
}
async function storePiece() {
  const id = active.value,
    a = stage?.find(id);
  if (!stage || !a || !cloth?.pocket || isStored(id) || packing.value || tipped.value || rotating.value) return;
  notice.value = cloth.pocket.check(a);
  if (notice.value) return;
  packing.value = true;
  const from = a.node.matrixWorld.clone();
  tool("orbit");
  suspendFabric();
  detach(id);
  delete surfaces[id];
  stage.pose(pose.objects, {}, 0, true);
  await prepareFabric();
  if (!opened.value) toggleOpen();
  if (!cloth?.putInside(a, from)) {
    packing.value = false;
    notice.value = "Couldn't put that piece inside. Try selecting it again.";
    return;
  }
  syncContents();
  draw();
  if (!reduced()) animateFabric();
  emit("changed");
}
function retrieve(id: string) {
  const a = stage?.find(id);
  if (!stage || !cloth?.pocket || !a || packing.value || !opened.value || !isStored(id)) return;
  const box = cloth.rig.panel!.bounds,
    obj = pose.objects[id];

  const at = new Vector3(box.max.x + a.size.x * 0.65 + 0.012, box.min.y, box.max.z + 0.008);
  const exit = new Matrix4().makeScale(obj.size, obj.size, obj.size).setPosition(at);
  if (!cloth.takeOut(id, exit)) {
    notice.value = "Let the opening finish first.";
    return;
  }
  obj.at = at.toArray();
  obj.rotation = [0, 0, 0];
  stage.pose(pose.objects, {}, 0, true);
  syncContents();
  lining(false);
  tool("orbit");
  select(id);
  cloth.paint();
  endOrbit();
  const area = box.clone().union(new Box3().setFromCenterAndSize(at, a.size.clone().multiplyScalar(1.6)));
  glide(framePoints(corners(area), [0.15, 0.18, 1], ratio, 34, 0.75));
  draw();
  if (!reduced()) animateFabric();
  emit("changed");
}
let clipPins: ReturnType<FabricSession["dispose"]>;
function suspendFabric(projectPlacements = false) {
  if (tipped.value || rotating.value) {
    tipped.value = false;
    rotating.value = false;
    beforeTurn = undefined;
  }
  poured.value = 0;
  dropTarget.value = undefined;
  dragStart = undefined;
  if (cloth) syncContents();
  lining(false);
  clipPins?.restore();
  refreshId++;
  cancelAnimationFrame(animation);
  animation = 0;
  clock = 0;
  pulling.value = "";
  livePhysics.value = false;
  fabricReady.value = false;
  clipPins = cloth?.dispose(projectPlacements);
  cloth = undefined;
}
function reduced() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
// A short orbit to see inside the actual opening. A manual gesture always
// takes the lens back from the automatic camera.
let lens = 0,
  previousView: CameraPose | undefined;
const inside = ref(false);
function endOrbit() {
  cancelAnimationFrame(lens);
  lens = 0;
  previousView = undefined;
  inside.value = false;
}
function glide(to: CameraPose, duration = 660) {
  cancelAnimationFrame(lens);
  if (reduced()) {
    pose.camera = to;
    draw();
    return;
  }
  const start = performance.now(),
    from = pose.camera,
    a = orbitOf(from),
    b = orbitOf(to);
  const da = Math.atan2(Math.sin(b.theta - a.theta), Math.cos(b.theta - a.theta));
  function update(t: number) {
    if (!ready.value || !stage || controller.signal.aborted) return;
    const u = Math.max(0, Math.min(1, (t - start) / duration)),
      w = u * u * (3 - 2 * u);
    const target = new Vector3(...from.target).lerp(new Vector3(...to.target), w);
    pose.camera = fromOrbit(
      target.toArray(),
      a.clone().set(a.radius + (b.radius - a.radius) * w, a.phi + (b.phi - a.phi) * w, a.theta + da * w),
      from.fov + (to.fov - from.fov) * w,
    );
    draw();
    lens = u < 1 ? requestAnimationFrame(update) : 0;
  }
  lens = requestAnimationFrame(update);
}
function seeInside() {
  if (!cloth?.rig.panel) return;
  if (previousView) {
    const c = previousView;
    endOrbit();
    glide(c);
    return;
  }
  previousView = pose.camera;
  inside.value = true;
  closeup.value = false;
  const panel = cloth.rig.panel,
    cut = cloth.rig.closure;
  const b = cut ? new Box3().setFromObject(cut.body, true) : panel.bounds.clone();
  const span = b.getSize(new Vector3()),
    center = b.getCenter(new Vector3());
  const front = cut?.kind === "front zip";
  center.y = b.max.y - span.y * (front ? 0.19 : 0.09);
  if (cut?.kind === "drawstring") span.x *= 0.73;
  if (front) center.z = b.max.z;
  const extent = new Vector3(span.x * 1.04, span.y * (front ? 0.5 : 0.37), Math.max(span.z, span.x * 0.3));
  const area = new Box3().setFromCenterAndSize(center, extent);
  glide(framePoints(corners(area), front ? [0.08, 0.47, 1] : [0.18, 1, 0.48], ratio, 34, 0.88));
}
function toggleOpen() {
  if (!cloth || cloth.busy) return;
  notice.value = "";
  if (opened.value) lining(false);
  opened.value = !opened.value;
  cloth.open(opened.value, reduced());
  if (opened.value && !closeup.value && !inside.value && !tipped.value && !rotating.value) seeInside();
  else if (!opened.value && inside.value) seeInside();
  if (props.editing) emit("changed");
  if (reduced()) {
    finishLandings();
    draw();
  } else animateFabric();
}
// Opt-in local performance sample. No asset identifiers or network calls.
const profile = new URLSearchParams(location.search).get("fabricStats") === "1";
function animateFabric() {
  if (!cloth || animation) return;
  const intervals: number[] = [],
    solve: number[] = [];
  function tick(t: number) {
    animation = 0;
    if (!cloth || controller.signal.aborted) return;
    const started = profile ? performance.now() : 0;
    let active = cloth.step(clock ? (t - clock) / 1000 : 1 / 60);
    if (profile && clock) {
      intervals.push(t - clock);
      solve.push(performance.now() - started);
      if (!active || intervals.length === 120) {
        const percentile = (a: number[]) => a.sort((a, b) => a - b)[Math.floor(0.95 * a.length)];
        const backend = stage?.renderer.backend as { isWebGPUBackend?: boolean };
        console.info(
          "Fabric sample",
          JSON.stringify({
            backend: backend?.isWebGPUBackend ? "WebGPU" : "WebGL",
            n: intervals.length,
            bodies: cloth.chain?.items.length,
            frameMsP95: percentile(intervals),
            solverMsP95: percentile(solve),
            fps: (intervals.length * 1000) / intervals.reduce((a, b) => a + b, 0),
          }),
        );
        intervals.length = solve.length = 0;
      }
    }
    finishLandings();
    if (rotating.value && !cloth.motion.turning) {
      rotating.value = false;
      if (!tipped.value) returnView();
    }
    if (pendingTurn !== undefined && !cloth.busy) {
      const a = pendingTurn;
      pendingTurn = undefined;
      turnBag(a);
      if (animation) {
        cancelAnimationFrame(animation);
        animation = 0;
        active = true;
      }
    }
    livePhysics.value = active;
    clock = active ? t : 0;
    draw();
    if (active) animation = requestAnimationFrame(tick);
  }
  animation = requestAnimationFrame(tick);
}
async function prepareFabric() {
  suspendFabric();
  if (!stage || !ready.value || !flexible.value || swing || computing.value || clips.value) return;
  const ticket = refreshId;
  try {
    const { makeFabricSession } = await import("./fabricSession");
    if (ticket !== refreshId || controller.signal.aborted) return;
    const main = stage.items[0];
    const support = reel.sources[0].ringAdapter ? ringAdapter(main.root, true)?.hardware : undefined;
    cloth = makeFabricSession(undefined, main, stage.items.slice(1), mounts(), surfaces, support, reduced());
    if (!cloth) {
      flexible.value = false;
      return;
    }
    hasPins.value = !!cloth.pins.length;
    canOpen.value = cloth.canOpen;
    hasStrap.value = !!cloth.rig.strip;
    if (opened.value) cloth.open(true, true);
    cloth.reloadContents(stowed.value);
    syncContents();
    fabricReady.value = true;
    const resume = !restored && cloth.chain?.restore(props.initialFabric?.loop);
    restored = true;
    if (attached.size && !resume && !reduced()) animateFabric();
    draw();
  } catch (err) {
    if (ticket === refreshId) {
      errorSwing.value = "Fabric unavailable. " + String(err);
      flexible.value = false;
    }
  }
}
function setClips(on: boolean) {
  clips.value = on;
  clearSwing();
  if (on) {
    stopPhone();
    suspendFabric(true);
  } else void prepareFabric();
  draw();
}
function liveFlick() {
  if (!cloth) return;
  cloth.flick(target.value);
  animateFabric();
}
async function tug() {
  if (!cloth) {
    clearSwing();
    await prepareFabric();
  }
  cloth?.tug();
  animateFabric();
}
function resetFabric() {
  clearSwing();
  suspendFabric();
  surfaces = {};
  draw();
  void prepareFabric();
  if (props.editing) emit("changed");
}
function grab(e: PointerEvent) {
  if (lens) endOrbit();
  if (
    !cloth ||
    !stage ||
    packing.value ||
    !ready.value ||
    placement.value ||
    mode.value !== "orbit" ||
    !e.isPrimary ||
    e.button !== 0
  )
    return;
  if (xray.value || tipped.value || rotating.value) return;
  const hit = stage.pick(e)?.hit ?? cloth.nearGrip(e, canvas.value!.getBoundingClientRect(), stage.camera);
  if (!hit || !cloth.down(e, hit, stage.camera)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  canvas.value?.setPointerCapture(e.pointerId);
  down = undefined;
  dragStart = { x: e.clientX, y: e.clientY };
  if (cloth.draggingPin && props.editing && stage.find(cloth.draggingPin)) select(cloth.draggingPin);
  if (cloth.draggingCharm) {
    target.value = cloth.draggingCharm;
    if (props.editing && stage.find(target.value)) select(target.value);
  }
  pulling.value = cloth.draggingCharm ? "charm" : cloth.draggingPin ? "pin" : cloth.rig.panel?.held ? "panel" : "strap";
  animateFabric();
}
function pull(e: PointerEvent) {
  if (!cloth || cloth.pointer !== e.pointerId || !stage || !canvas.value) return;
  e.stopImmediatePropagation();
  cloth.move(e, canvas.value.getBoundingClientRect(), stage.camera);
  previewPocket(e);
  animateFabric();
}
function drop(e: PointerEvent) {
  if (!cloth || cloth.pointer !== e.pointerId) return;
  e.stopImmediatePropagation();
  const store = e.type === "pointerup" && !!dropTarget.value?.hot;
  dropTarget.value = undefined;
  dragStart = undefined;
  const moved = cloth.up(e.type !== "pointerup" || store);
  if (canvas.value?.hasPointerCapture(e.pointerId)) canvas.value.releasePointerCapture(e.pointerId);
  pulling.value = "";
  if (store) {
    void storePiece();
    return;
  }
  if (moved && props.editing) emit("changed");
  animateFabric();
}
function draw() {
  if (!stage || !pose) return;
  reel.style.look = look.value;
  const drawStage = () => stage!.draw(reel, 0, true, pose, ratio);
  if (cloth) cloth.renderHeld(drawStage);
  else drawStage();
}
function resize() {
  const c = canvas.value;
  if (!stage || !c || !c.clientWidth || !c.clientHeight) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  stage.setSize(Math.round(c.clientWidth * dpr), Math.round(c.clientHeight * dpr));
  ratio = c.clientWidth / c.clientHeight;
  if (tipped.value) frameTurn();
  else if (pose && !props.editing && !closeup.value) fit(true);
  else draw();
}
function fit(front = false) {
  endOrbit();
  if (!stage || !pose) return;
  closeup.value = false;
  pose.camera = stage.fit(ratio, pose.camera, undefined, front ? "front" : undefined);
  draw();
}
function select(id: string) {
  active.value = id;
  notice.value = "";
  placement.value = false;
  stage?.select(id);
}
function tool(next: typeof mode.value) {
  mode.value = next;
  placement.value = false;
  stage?.mode(next);
}
function syncList() {
  parts.value = stage!.items.map((a) => ({ id: a.id, name: a.label }));
}
function fail(e: unknown) {
  if (controller.signal.aborted) return;
  error.value = e instanceof Error ? e.message : "3D preview unavailable";
  ready.value = false;
  emit("failed", error.value);
}
function placeAt(point: Vector3, normal?: Vector3) {
  const actor = stage?.find(active.value);
  if (!actor || active.value === "root" || isStored(actor.id)) return;
  clearSwing();
  detach(actor.id);
  const target = pose.objects[actor.id];
  const direction = normal ?? new Vector3(0, 0, 1);
  const quat = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), direction);
  const rot = actor.node.rotation.clone().setFromQuaternion(quat, "YXZ");
  target.rotation = [(rot.x * 180) / Math.PI, (rot.y * 180) / Math.PI, (rot.z * 180) / Math.PI];
  target.at = point
    .clone()
    .add(new Vector3(0, -actor.size.y / 2, actor.size.z / 2).multiplyScalar(target.size).applyQuaternion(quat))
    .toArray();
  placement.value = false;
  draw();
  emit("changed");
}
const attached = new Map<string, Vector3>();
const count = ref(0),
  running = ref(false),
  computing = ref(false),
  closeup = ref(false),
  exporting = ref(false),
  clipReady = ref(false);
const errorSwing = ref(""),
  time = ref(0),
  length = ref(0),
  target = ref("");
let swing: Swing | undefined,
  raf = 0,
  operation: AbortController | undefined,
  restore: (() => void) | undefined;
function mounts() {
  // A swung charm can pass above its hook. Do not rediscover fitted
  // pivots from its transient bounds while a live session owns them.
  if (cloth?.chain) return cloth.chain.items.map((b) => b.m);
  if (!stage?.items[0]) return [];
  const found = fittedMounts(stage.items[0].root);
  for (const [id, anchor] of attached) {
    const actor = stage.find(id);
    if (actor) found.push({ node: actor.node, anchor, id, swivel: true });
  }
  return found;
}
// Distinguish a short tap from camera orbit and multi-touch zoom. Test the
// actual visible triangle, so a click on a fixed pin cannot flick its neighbour.
let down: { x: number; y: number } | undefined;
function press(e: PointerEvent) {
  down = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY } : undefined;
}
function move(e: PointerEvent) {
  if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) down = undefined;
}
function release(e: PointerEvent) {
  const p = down;
  down = undefined;
  if (p && xray.value && stage && cloth?.pocket && props.editing) {
    const rect = canvas.value!.getBoundingClientRect();
    let nearest = 30,
      id = "";
    for (const b of cloth.pocket.bodies) {
      const pt = b.p.clone().project(stage.camera);
      const d = Math.hypot(
        e.clientX - rect.left - (rect.width * (1 + pt.x)) / 2,
        e.clientY - rect.top - (rect.height * (1 - pt.y)) / 2,
      );
      if (d < nearest) {
        nearest = d;
        id = b.a.id;
      }
    }
    if (id) {
      select(id);
      tool("orbit");
    }
    return;
  }
  if (
    !stage ||
    !ready.value ||
    !count.value ||
    !p ||
    placement.value ||
    mode.value !== "orbit" ||
    Math.hypot(p.x - e.clientX, p.y - e.clientY) > 6
  )
    return;
  const picked = stage.pick(e);
  if (!picked) return;
  const list = mounts();
  const m = list.find(
    ({ node, hardware }) =>
      node.getObjectById(picked.hit.object.id) || hardware?.some((n) => n.getObjectById(picked.hit.object.id)),
  );
  if (!m) return;
  if (props.editing && picked.id !== "root") select(picked.id);
  target.value = m.id;
  if (cloth) {
    cloth.flick(m.id);
    animateFabric();
  } else void flick(m.id);
}
const items = ref<{ id: string; label: string }[]>([]);
function detach(id: string) {
  if (!attached.delete(id)) return;
  if (!attached.size) {
    const { ringAdapter: ignored, ...source } = reel.sources[0];
    reel.sources[0] = source;
    if (stage) ringAdapter(stage.items[0].root, false);
  }
  recount();
}
function recount() {
  const list = mounts();
  count.value = list.length;
  items.value = list.map((m) => ({
    id: m.id,
    label: (stage?.find(m.id)?.label || String(m.node.userData.unlock || m.node.name || m.id)).replace(/[-_]/g, " "),
  }));
  if (!list.some((m) => m.id === target.value)) target.value = list[0]?.id || "";
}
function pause() {
  cancelAnimationFrame(raf);
  running.value = false;
}
function clearSwing() {
  pause();
  operation?.abort();
  operation = undefined;
  computing.value = false;
  restore?.();
  restore = undefined;
  swing = undefined;
  clipReady.value = false;
  time.value = 0;
  length.value = 0;
  errorSwing.value = "";
}
function frameMounts() {
  endOrbit();
  closeup.value = !closeup.value;
  if (!closeup.value) {
    fit(true);
    return;
  }
  const box = new Box3();
  for (const m of mounts()) box.expandByObject(m.node, true);
  if (reel.sources[0].ringAdapter) {
    const port = ports(stage!.items[0].root)[0];
    if (port) box.expandByPoint(port.center);
  }
  if (box.isEmpty()) return;
  pose.camera = framePoints(corners(box), [0.11, 0.06, 1], ratio, 31, 0.68);
  draw();
}
function seek(t: number) {
  if (!swing) return;
  time.value = t;
  poseSwing(swing, t);
  draw();
}
function play() {
  if (running.value) {
    pause();
    return;
  }
  if (!swing) return;
  if (time.value >= length.value - 0.001) seek(0);
  const start = performance.now() - time.value * 1000;
  running.value = true;
  function tick(now: number) {
    if (!running.value) return;
    seek(Math.max(0, Math.min(length.value, (now - start) / 1000)));
    if (time.value < length.value) raf = requestAnimationFrame(tick);
    else running.value = false;
  }
  raf = requestAnimationFrame(tick);
}
async function flick(id: string, attach = false) {
  if (!stage || !ready.value) return;
  if (swing && !attach && target.value === id && length.value === 4) {
    pause();
    seek(0);
    play();
    return;
  }
  clearSwing();
  target.value = id;
  if (!clips.value) suspendFabric();
  const list = mounts(),
    saved = trackedMounts(list).map(({ node }) => ({ node, p: node.position.clone(), q: node.quaternion.clone() }));
  if (!list.some((m) => m.id === id)) return;
  restore = () => {
    for (const { node, p, q } of saved) {
      node.position.copy(p);
      node.quaternion.copy(q);
      node.updateMatrixWorld(true);
    }
  };
  draw();
  const ctl = (operation = new AbortController());
  computing.value = true;
  try {
    // Use source coordinates for an unmodified, fitted assembly. SceneStage
    // centres the model on the studio floor, which otherwise introduces small
    // single-precision offsets relative to the standalone baker.
    const primary = stage.items[0],
      single =
        stage.items.length === 1 &&
        primary.node.scale.equals(new Vector3(1, 1, 1)) &&
        primary.node.quaternion.equals(new Quaternion());
    const root = single ? primary.root : stage.world;
    const inputs = single
      ? list.map((m) => ({
          ...m,
          anchor: new Vector3().fromArray(m.node.userData.pivot_mm).multiplyScalar(0.001).applyMatrix4(root.matrix),
        }))
      : list;
    const result = await swingClient(root, inputs, { target: id, attach: attach ? id : undefined }, ctl.signal);
    if (ctl.signal.aborted) return;
    swing = result;
    length.value = result.duration;
    clipReady.value = true;
    seek(0);
    play();
  } catch (e) {
    if (!ctl.signal.aborted) errorSwing.value = String(e);
  } finally {
    if (operation === ctl) computing.value = false;
  }
}
async function exportMotion() {
  if (!swing || !stage || exporting.value) return;
  const motion = swing;
  exporting.value = true;
  try {
    const { downloadSwing } = await import("./swingExport");
    if (motion === swing)
      await downloadSwing(
        stage.world,
        motion,
        stage.items[0].label,
        stage.items.length === 1 ? stage.items[0].root : undefined,
        clipPins?.moved.map((p) => p.node),
      );
  } catch (e) {
    errorSwing.value = String(e);
  } finally {
    exporting.value = false;
  }
}
let baseRing: ReturnType<typeof fittedRing>;
function hang() {
  const main = stage!.items[0],
    actor = stage!.find(active.value);
  if (!actor || actor === main || isStored(actor.id)) return false;
  clearSwing();
  // Seat new hooks in the original wire frame, even during a swing.
  const ring = baseRing ?? (reel.sources[0].ringAdapter ? ringAdapter(main.root, true)?.rest : undefined);
  if (ring && (baseRing || cloth)) {
    if (surfaces[actor.id]) {
      suspendFabric();
      delete surfaces[actor.id];
    }
    if (attached.has(actor.id)) return true;
    const slot = nextHook(ring, mounts());
    pose.objects[actor.id] = { ...pose.objects[actor.id], ...alignHook(actor.node, actor.root, slot) };
    attached.set(actor.id, slot.anchor);
    stage!.pose(pose.objects, {}, 0, true);
    const mount = { node: actor.node, id: actor.id, anchor: slot.anchor };
    if (cloth?.attach(mount)) {
      if (!reduced()) animateFabric();
    } else void prepareFabric();
    placement.value = false;
    recount();
    target.value = actor.id;
    emit("changed");
    draw();
    return true;
  }
  suspendFabric();
  stage!.pose(pose.objects, {}, 0, true);
  const port = ringAdapter(main.root, true);
  if (!port) {
    void prepareFabric();
    return false;
  }
  delete surfaces[actor.id];
  reel.sources[0] = { ...reel.sources[0], ringAdapter: true };
  attached.set(actor.id, port.center);
  const ids = Array.from(attached.keys());
  const slots = ringSlots(port.center, port.radius, ids.length);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i],
      member = stage!.find(id)!,
      slot = slots[i];
    pose.objects[id] = { ...pose.objects[id], ...alignHook(member.node, member.root, slot) };
    attached.set(id, slot.anchor);
  }
  stage!.pose(pose.objects, {}, 0, true);
  for (const id of ids) {
    const member = stage!.find(id)!;
    if (member.node.position.distanceTo(new Vector3(...pose.objects[id].at)) > 1e-6)
      throw Error("The hanger moved while aligning. Try again.");
  }
  placement.value = false;
  draw();
  recount();
  emit("changed");
  target.value = actor.id;
  if (flexible.value)
    void prepareFabric().then(() => {
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        cloth?.flick(actor.id);
        animateFabric();
      }
    });
  else if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) void flick(actor.id, true);
  return true;
}
const canHang = ref(false);
function updateRoot(src: Source, initial?: Reel) {
  stopPhone();
  clearSwing();
  suspendFabric();
  endOrbit();
  surfaces = JSON.parse(JSON.stringify(props.initialSurfaces ?? {}));
  flexible.value = false;
  canOpen.value = false;
  clips.value = false;
  hasPins.value = false;
  attached.clear();
  restored = false;
  stowed.value = props.initialFabric?.contents ?? [];
  opened.value = props.initialFabric?.opening === true;
  closeup.value = false;
  target.value = "";
  ready.value = false;
  error.value = "";
  queue = queue
    .then(async () => {
      if (!stage || controller.signal.aborted) return;
      stage.library.remember(src);
      const refs = initial?.sources || [src.ref];
      await stage.sync(refs, [], initial ? (actors) => validateBindings(initial, actors) : undefined);
      if (controller.signal.aborted || props.source !== src) return;
      reel = initial || recipe(stage, "still");
      reel.aspect = "1:1";
      const objects = initial ? structuredClone(initial.shots[0].objects) : defaults(stage.items);
      stage.pose(objects, {}, 0, true);
      pose = { objects, camera: initial?.shots[0].camera ?? stage.fit(ratio, undefined, undefined, "front") };
      baseRing = fittedRing(stage.items[0].root);
      canHang.value = stage.items[0].parts.some((p) => !!p.mesh.userData.port);
      for (const [id, xyz] of Object.entries(props.initialMounts ?? {})) {
        if (id !== stage.items[0].id && stage.find(id) && xyz.length === 3 && xyz.every(Number.isFinite))
          attached.set(id, new Vector3().fromArray(xyz));
      }
      recount();
      syncList();
      select("");
      tool("orbit");
      draw();
      ready.value = true;
      flexible.value = stage.items[0].parts.some(({ mesh }) => isWeb(mesh) || mesh.userData.flexible === "panel");
      if (flexible.value) await prepareFabric();
      if (cloth && opened.value && props.initialFabric?.inspecting && initial) {
        // A saved inspection camera has no live orbit to unwind to.
        previousView = stage.fit(ratio, pose.camera, undefined, "front");
        inside.value = true;
      }
      if (!controller.signal.aborted && props.source === src) emit("ready");
    })
    .catch(fail);
}
onMounted(async () => {
  try {
    const local = new LocalLibrary(props.source, props.library, controller.signal);
    const engine = await SceneStage.create(canvas.value!, local, {
      start() {},
      finish() {
        if (!cloth && flexible.value && !swing && !computing.value) void prepareFabric();
      },
      lost() {
        fail(new Error("3D device disconnected. Reopen the preview."));
      },
      camera(camera) {
        endOrbit();
        if (!ready.value) return;
        pose.camera = camera;
        draw();
        if (props.editing) emit("changed");
      },
      select(id, tap) {
        if (!props.editing || tipped.value || rotating.value) return;
        if (placement.value && id === "root" && tap) {
          const actor = stage!.find(active.value);
          if (actor && cloth && tap.feature) {
            if (attached.has(actor.id)) {
              suspendFabric();
              detach(actor.id);
              void prepareFabric().then(() => {
                if (cloth && tap.feature && cloth.addPin(actor, tap.part, tap.feature, stage!.camera.position)) {
                  hasPins.value = true;
                  if (!reduced()) animateFabric();
                  placement.value = false;
                  draw();
                  emit("changed");
                }
              });
              return;
            }
            if (cloth.addPin(actor, tap.part, tap.feature, stage!.camera.position)) {
              hasPins.value = true;
              if (!reduced()) animateFabric();
              placement.value = false;
              draw();
              emit("changed");
              return;
            }
          }
          if (cloth) return; // Hardware and the lining are not mounting faces.
          if (actor) {
            delete surfaces[actor.id];
            suspendFabric();
          }
          const mesh = stage!.items[0].parts[tap.part].mesh;
          const n = new Vector3(0, 0, 1);
          const face = tap.feature;
          if (face) {
            const vertex = (i: number) => {
              const index = face.triangle * 3 + i;
              return mesh.getVertexPosition(mesh.geometry.index?.getX(index) ?? index, new Vector3());
            };
            const a = vertex(0);
            n.crossVectors(vertex(1).sub(a), vertex(2).sub(a)).applyNormalMatrix(
              new Matrix3().getNormalMatrix(mesh.matrixWorld),
            );
          }
          placeAt(new Vector3(...tap.point), n);
          void prepareFabric();
        } else if (!placement.value && id !== "root") select(id);
      },
      focus(id) {
        if (stage && pose) {
          pose.camera = stage.fit(ratio, pose.camera, id);
          draw();
        }
      },
      drag(id, patch) {
        if (!props.editing || !pose || id === "root" || isStored(id) || packing.value || tipped.value || rotating.value)
          return;
        clearSwing();
        suspendFabric();
        delete surfaces[id];
        detach(id);
        Object.assign(pose.objects[id], patch);
        draw();
        emit("changed");
      },
    });
    if (controller.signal.aborted) {
      engine.dispose();
      return;
    }
    stage = engine;
    stage.enable(true);
    observer = new ResizeObserver(resize);
    observer.observe(canvas.value!);
    resize();
    updateRoot(props.source, props.initial);
  } catch (e) {
    fail(e);
  }
});
watch(
  () => props.source,
  (src) => {
    if (stage) updateRoot(src, props.initial);
  },
);
onBeforeUnmount(() => {
  stopPhone();
  endOrbit();
  clearSwing();
  suspendFabric();
  controller.abort();
  observer?.disconnect();
  stage?.dispose();
});
async function add(src: Source, kind: "hang" | "place" | "beside") {
  if (!stage || !ready.value) throw Error("Wait for the model preview.");
  if (tipped.value || rotating.value) throw Error("Set the bag upright before attaching a piece.");
  if (packing.value) throw Error("Wait for the piece to clear the opening.");
  lining(false);
  clips.value = false;
  if (reel.sources.length >= MAX_SOURCES) throw Error("This scene has reached the film editor’s model limit.");
  const keepView = !!cloth && kind === "hang" && !!(baseRing || reel.sources[0].ringAdapter);
  const wasClose = closeup.value;
  clearSwing();
  closeup.value = false;
  if (!keepView) suspendFabric();
  stage.library.remember(src);
  const next = [...reel.sources, src.ref];
  await stage.sync(next);
  reel.sources = next;
  const actor = stage.find(src.ref.id)!,
    main = stage.items[0];
  pose.objects[actor.id] = defaults([actor])[actor.id];
  select(actor.id);
  tool("orbit");
  syncList();
  if (kind === "beside") {
    const box = stage.items.slice(0, -1).reduce((b, a) => b.union(a.bounds()), new Box3());
    pose.objects[actor.id].at = [box.max.x + actor.size.x * 0.62, 0, 0];
  } else if (kind !== "hang" || !hang()) {
    const box = main.bounds();
    placeAt(new Vector3(0, box.getCenter(new Vector3()).y, box.max.z));
    placement.value = true;
  }
  draw();
  if (kind !== "hang" || !attached.has(actor.id)) await prepareFabric();
  if (kind === "place" && cloth) fit(true);
  else if (keepView) closeup.value = wasClose;
  else if (wasClose && kind === "hang" && count.value) frameMounts();
  else fit();
  emit("changed");
}
async function remove() {
  const id = active.value;
  if (!stage || !id || id === "root" || isStored(id)) return;
  clearSwing();
  const continuous = !!cloth && attached.has(id) && (!reel.sources[0].ringAdapter || attached.size > 1);
  if (!continuous) suspendFabric();
  delete surfaces[id];
  const refs = reel.sources.filter((r: SourceRef) => r.id !== id);
  await stage.sync(refs);
  reel.sources = refs;
  if (continuous) cloth?.detach(id);
  detach(id);
  delete pose.objects[id];
  select("");
  tool("orbit");
  syncList();
  if (continuous) {
    stage.pose(pose.objects, {}, 0, true);
    cloth?.paint();
    if (!reduced()) animateFabric();
  } else void prepareFabric();
  draw();
  emit("changed");
}
function save(title: string, film = false) {
  if (!stage || !ready.value) throw Error("Wait for your scene to load.");
  if (tipped.value || rotating.value) throw Error("Set the bag upright to save the pieces where they landed.");
  clearSwing();
  draw();
  if (packing.value) throw Error("Wait for the piece to clear the opening before saving.");
  if (film && stowed.value.length)
    throw Error("Take out stored pieces before creating a film. You can save them in an interactive scene.");
  // A film camera works with ordinary actor poses, without the interactive
  // fabric solver. Project added pins onto the original web for that pose.
  let forRecipe = pose;
  if (film && Object.keys(surfaces).length) {
    if (cloth) setClips(true);
    forRecipe = structuredClone(pose);
    for (const pin of clipPins?.moved ?? []) {
      const obj = forRecipe.objects[pin.id];
      if (!obj) continue;
      const rot = pin.node.rotation.clone().setFromQuaternion(pin.node.quaternion, "YXZ");
      obj.at = pin.node.position.toArray();
      obj.rotation = [(rot.x * 180) / Math.PI, (rot.y * 180) / Math.PI, (rot.z * 180) / Math.PI];
    }
  }
  const doc = recipe(stage, film ? "orbit" : "still", { ...reel, title }, forRecipe);
  const checked = readReel(JSON.stringify(doc));
  validateBindings(checked, stage.items);
  draw();
  const preview = document.createElement("canvas");
  preview.width = 480;
  preview.height = Math.round(480 / ratio);
  preview.getContext("2d")!.drawImage(canvas.value!, 0, 0, preview.width, preview.height);
  return {
    doc: checked,
    surfaces: JSON.parse(JSON.stringify(surfaces)),
    fabric:
      cloth || stowed.value.length
        ? {
            opening: opened.value,
            inspecting: inside.value,
            contents: cloth?.pocket?.snapshot() ?? stowed.value,
            loop: cloth?.chain?.snapshot(),
          }
        : undefined,
    mounts: Object.fromEntries([...attached].map(([id, v]) => [id, v.toArray()])),
    poster: preview.toDataURL("image/jpeg", 0.86),
  };
}
defineExpose({ add, save, placements, opening: () => opened.value, isBag: () => canOpen.value });
</script>
<template>
  <dialog
    ref="zoomBox"
    class="fabric-lightbox"
    @close="expanded = false"
    @keydown.stop
    aria-label="Interactive material preview"
  ></dialog>
  <Teleport :to="zoomBox || 'body'" :disabled="!expanded">
    <div class="set-stage" :class="{ editing, expanded }">
      <div v-if="expanded" class="stage-header">
        <strong>{{ source.name }}</strong
        ><button @click="enlarge">Done</button>
      </div>
      <div class="set-view">
        <canvas
          ref="canvas"
          @pointerdown.capture="grab"
          @pointermove.capture="pull"
          @pointerup.capture="drop"
          @pointercancel.capture="drop"
          @lostpointercapture="drop"
          :class="{ grabbing: pulling }"
          @pointerdown="press"
          @pointermove="move"
          @pointerup="release"
          @pointercancel="down = undefined"
          :aria-label="
            flexible
              ? '3D preview. Pull fabric or slide a pin. Drag a charm or tap to flick. Drag the background to orbit.'
              : '3D preview. Drag to orbit, scroll to zoom.'
          "
        />
        <div
          v-if="dropTarget"
          class="mouth-target"
          :class="{ over: dropTarget.hot }"
          :style="{ left: dropTarget.left + 'px', top: dropTarget.top + 'px' }"
        >
          {{ dropTarget.hot ? "Release" : "Put inside" }}
        </div>
        <div class="set-wait" v-if="!ready">
          <img v-if="poster" :src="poster" alt="" />
          <span :title="error">{{ error ? "3D preview unavailable" : "Loading 3D…" }}</span>
        </div>
        <template v-else>
          <button
            class="fit-control"
            @click="
              closeup = false;
              fit(true);
            "
            aria-label="Reset front view"
            title="Reset front view"
          >
            <Icon name="focus" />
          </button>
          <button
            v-if="flexible && !expanded"
            @click="enlarge"
            aria-label="Expand interactive preview"
            title="Expand interactive preview"
            class="fit-control expand-fabric"
          >
            <Icon name="maximize" :size="18" />
          </button>
          <span class="stage-tip" v-if="placement">{{
            flexible ? "Tap fabric to pin" : "Tap the main model to place"
          }}</span>
          <select
            v-if="count > 1 && !placement"
            class="target-mount"
            title="Choose a hanging object or tap it in 3D"
            aria-label="Hanging object"
            :value="target"
            @change="
              clearSwing();
              target = ($event.target as HTMLSelectElement).value;
              draw();
            "
          >
            <option v-for="a in items" :key="a.id" :value="a.id">{{ a.label }}</option>
          </select>
          <span v-else-if="!editing" class="drag-help"
            ><Icon name="orbit" :size="14" />{{ count ? "Tap to swing" : "3D" }}</span
          >
          <select
            v-if="editing"
            v-model="look"
            aria-label="Studio lighting"
            @change="
              draw();
              emit('changed');
            "
          >
            <option v-for="(v, k) in lights" :key="v" :value="v">{{ k }}</option>
          </select>
        </template>
      </div>
      <div v-if="ready && flexible && !placement && !clipReady && !clips" class="fabric-hint">
        <span v-if="tipped || rotating" role="status">{{
          poured
            ? poured + (poured === 1 ? " piece fell out" : " pieces fell out")
            : stowed.length && !opened
              ? "Closed · Contents held inside"
              : packing
                ? "Emptying…"
                : opened
                  ? "Opening down"
                  : "Turned over"
        }}</span>
        <button v-else-if="opened && canOpen" class="inside" @click="seeInside" :aria-pressed="inside">
          {{ inside ? "Back to bag" : "Look inside" }}
        </button>
        <span v-else>{{
          pulling === "pin"
            ? "Slide onto the fabric"
            : pulling
              ? "Release to let go"
              : !fabricReady
                ? "Preparing fabric…"
                : livePhysics && count
                  ? "Drag a charm or tap to flick"
                  : hasPins
                    ? "Pull fabric or slide a pin"
                    : "Pull the fabric and release"
        }}</span>
        <button
          v-if="!tipped && !rotating && !packing"
          aria-label="Reset fabric and pin positions"
          title="Reset fabric and pin positions"
          @click="resetFabric"
        >
          Reset
        </button>
      </div>
      <div v-if="ready && (count || flexible || errorSwing) && !placement" class="swing-bar">
        <div v-if="phone !== 'off'" class="motion-note" role="status">
          {{ phoneHints[phone] }}
          <button v-if="!hasMotion()" aria-label="Dismiss motion message" @click="stopPhone">×</button>
        </div>
        <PhysicalLearning v-if="flexible && editing && source.ref.project && (hasStrap||target)"
          :key="source.ref.project+target" :project-id="source.ref.project"
          :target="target ? 'selected item or strap' : 'strap'" :straps="cloth?.rig.straps.length"
          :domains="hasStrap ? (target ? ['strap','swing'] : ['strap']) : ['swing']" :try-response="previewFabric" />
        <div v-if="errorSwing" role="alert">{{ errorSwing }}</div>
        <div class="swing-row">
          <template v-if="flexible && !clips">
            <button
              v-if="canOpen"
              class="play-swing"
              @click="toggleOpen"
              :aria-pressed="opened"
              :disabled="!fabricReady || packing"
            >
              {{ opened ? "Close" : "Open" }}
            </button>
            <button :disabled="!fabricReady || packing" @click="shake">Shake</button>
            <button
              v-if="canOpen"
              class="turn-control"
              :disabled="!fabricReady || packing"
              @click="turnBag(tipped ? 0 : Math.PI)"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 20 20"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M16 8a6.5 6.5 0 1 0-2.7 7.5M12 8h4.5V3.5" />
              </svg>
              {{ tipped ? "Set upright" : "Turn over" }}
            </button>
            <button
              v-if="touchMotion"
              class="phone-toggle"
              title="Use motion while this view is open"
              :aria-pressed="hasMotion()"
              :disabled="!fabricReady"
              @click="enablePhone"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
              >
                <rect x="6" y="2" width="8" height="16" rx="2" />
                <path d="M9 15h2M2.5 6Q0 10 2.5 14M17.5 6Q20 10 17.5 14" />
              </svg>
              {{ hasMotion() ? "Motion on" : "Phone motion" }}
            </button>
            <button
              v-if="stowed.length && !tipped && !rotating"
              :disabled="!opened || packing"
              :aria-pressed="xray"
              :class="{ 'play-swing': xray }"
              @click="viewContents"
            >
              {{ xray ? "Show bag" : "Inside" }} · {{ stowed.length }}
            </button>
            <button
              v-if="hasStrap && !tipped && !rotating"
              :class="{ 'play-swing': !canOpen }"
              @click="tug"
              :disabled="!fabricReady"
            >
              Tug strap
            </button>
            <button v-if="count" :disabled="!fabricReady" @click="liveFlick" title="Flick the selected charm">
              Flick
            </button>
            <button v-if="count && !tipped && !rotating" @click="frameMounts" :aria-pressed="closeup">
              {{ closeup ? "Full view" : "Close-up" }}
            </button>
            <button
              v-if="count && !stowed.length && !tipped && !rotating"
              @click="setClips(true)"
              title="Preview and export a swing or attachment clip"
            >
              Clips
            </button>
          </template>
          <template v-else>
            <button
              v-if="flexible"
              @click="setClips(false)"
              aria-label="Back to live fabric"
              title="Back to live fabric"
            >
              <Icon name="arrow-left" :size="14" />
            </button>
            <button
              :class="{ 'play-swing': !flexible }"
              v-if="count && !clipReady"
              :disabled="computing"
              @click="flick(target)"
            >
              {{ computing ? "Solving…" : "Test swing" }}
            </button>
            <button class="play-swing" v-else-if="clipReady" @click="play">
              {{ running ? "Pause" : time >= length ? "Replay" : "Play" }}
            </button>
            <button v-if="count && !tipped && !rotating" @click="frameMounts" :aria-pressed="closeup">
              {{ closeup ? "Full view" : "Close-up" }}
            </button>
            <button
              v-if="count && !clipReady"
              :disabled="computing"
              @click="flick(target, true)"
              title="Snap into place and settle"
            >
              Attach
            </button>
            <button v-else-if="clipReady" :disabled="exporting" @click="exportMotion" aria-label="Export animated GLB">
              {{ exporting ? "…" : "↓ GLB" }}
            </button>
            <button
              v-if="clipReady || computing"
              aria-label="Reset swing"
              @click="
                clearSwing();
                void prepareFabric();
                draw();
              "
            >
              <Icon name="x" :size="15" />
            </button>
          </template>
        </div>
        <input
          v-if="clipReady"
          aria-label="Scrub swing"
          type="range"
          min="0"
          :max="length"
          :value="time"
          step="0.001"
          @pointerdown="pause"
          @input="
            pause();
            seek(+($event.target as HTMLInputElement).value);
          "
        />
      </div>
      <div v-if="editing && ready" class="set-controls">
        <div class="stage-tools">
          <button
            :class="{ toolOn: !active }"
            @click="
              select('');
              tool('orbit');
            "
          >
            Entire scene
          </button>
          <button
            v-for="a in parts.slice(1)"
            :key="a.id"
            :class="{ toolOn: active === a.id }"
            @click="
              select(a.id);
              tool('orbit');
            "
          >
            {{ a.name }}{{ isStored(a.id) ? " · Inside" : "" }}
          </button>
        </div>
        <div v-if="notice" role="status" class="pocket-help">{{ notice }}</div>
        <div v-if="tipped || rotating" class="stage-tools stored-tools">
          <span>{{
            poured
              ? "Set upright to pick up the pieces."
              : opened
                ? "Loose pieces fall. Pins and rings stay attached."
                : "Open the bag to release loose pieces."
          }}</span>
        </div>
        <div v-else-if="isStored(active)" class="stage-tools stored-tools">
          <button v-if="!opened" :disabled="packing || !fabricReady" @click="toggleOpen">Open to retrieve</button>
          <button v-else class="toolOn" :disabled="packing" @click="retrieve(active)">Take out</button>
          <span>{{
            packing
              ? "Moving through opening…"
              : xray
                ? "Tap an item to select it."
                : opened
                  ? "Select Inside to see through the fabric."
                  : "Stored safely inside"
          }}</span>
        </div>
        <div class="stage-tools" v-else-if="active" :inert="packing">
          <button v-if="canOpen && !clips" :disabled="!fabricReady" class="store-piece" @click="storePiece">
            Put inside
          </button>
          <button
            @click="
              tool('orbit');
              placement = true;
            "
            :class="{ toolOn: placement }"
          >
            Place on surface
          </button>
          <button v-if="canHang" @click="hang()">Hang</button>
          <button
            v-for="t in ['orbit', 'move', 'lift', 'rotate'] as const"
            :key="t"
            :class="{ toolOn: mode === t && !placement }"
            @click="tool(t)"
          >
            {{ t }}
          </button>
          <button @click="remove">Remove</button>
        </div>
        <div class="set-help" v-else>Select an added object to position it. Drag the view to frame your shot.</div>
      </div>
    </div>
  </Teleport>
</template>
<style scoped>
.motion-note {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  font-size: 12px;
  text-align: center;
  justify-content: center;
  line-height: 1.3;
}
.motion-note button {
  color: inherit;
  padding: 0 6px;
  font-size: 18px;
}
.turn-control,
.phone-toggle {
  gap: 4px;
}
.swing-row button.phone-toggle[aria-pressed="true"] {
  background: var(--txt);
  color: var(--panel);
}
.mouth-target {
  pointer-events: none;
  position: absolute;
  z-index: 3;
  transform: translate(-50%, -50%);
  display: grid;
  place-items: center;
  border-radius: 24px;
  background: #102040c9;
  color: white;
  border: 2px dashed #fff;
  box-shadow: 0 5px 15px #10204033;
  font-size: 13px;
  font-weight: 650;
  width: 102px;
  height: 46px;
}
.mouth-target.over {
  background: #1854f6;
  border-style: solid;
}
.stage-tools.stored-tools > button {
  flex-shrink: 0;
}
.stage-tools.stored-tools > span {
  line-height: 1.24;
}
.stored-tools {
  align-items: center;
  font-size: 12px;
  gap: 10px;
}
.pocket-help {
  font-size: 13px;
  padding: 6px 10px;
  color: var(--txt);
}
.stage-tools button.store-piece {
  background: #305cf5;
  color: white;
}
.fabric-lightbox {
  width: min(97vw, 1420px);
  height: 95dvh;
  max-width: 100vw;
  max-height: 100dvh;
  margin: auto;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 22px;
  color: var(--txt);
  background: var(--panel, #151c28);
  overflow: auto;
}
.fabric-lightbox::backdrop {
  background: #060d22a6;
  backdrop-filter: blur(12px);
}
.fabric-lightbox .set-view {
  min-height: 32dvh;
}
.stage-header {
  display: flex;
  gap: 14px;
  align-items: center;
  justify-content: space-between;
  padding: 0 0 12px 6px;
}
.stage-header strong {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stage-header button {
  background: var(--tile);
  color: var(--txt);
  font-weight: 600;
  border-radius: 18px;
  padding: 9px 18px;
}
.set-view .fit-control.expand-fabric {
  right: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
}
@media (max-width: 740px) {
  .mouth-target {
    pointer-events: none;
    position: absolute;
    z-index: 3;
    transform: translate(-50%, -50%);
    display: grid;
    place-items: center;
    border-radius: 24px;
    background: #102040c9;
    color: white;
    border: 2px dashed #fff;
    box-shadow: 0 5px 15px #10204033;
    font-size: 13px;
    font-weight: 650;
    width: 102px;
    height: 46px;
  }
  .mouth-target.over {
    background: #1854f6;
    border-style: solid;
  }
  .stage-tools.stored-tools > button {
    flex-shrink: 0;
  }
  .stage-tools.stored-tools > span {
    line-height: 1.24;
  }
  .stored-tools {
    align-items: center;
    font-size: 12px;
    gap: 10px;
  }
  .pocket-help {
    font-size: 13px;
    padding: 6px 10px;
    color: var(--txt);
  }
  .stage-tools button.store-piece {
    background: #305cf5;
    color: white;
  }
  .fabric-lightbox {
    padding: 8px;
    width: 100vw;
    height: 100dvh;
    border-radius: 0;
  }
  .stage-header {
    padding-top: env(safe-area-inset-top);
  }
}
.set-stage {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
}
.set-view {
  isolation: isolate;
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
  border-radius: 16px;
  background: #eceef2;
}
.set-view canvas,
.set-wait,
.set-wait img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  touch-action: none;
}
.set-wait {
  background: #f5f4f1;
}
.set-wait span,
.stage-tip,
.set-view .fit-control,
.set-view select {
  position: absolute;
  background: #ffffffed;
  color: #242b3b;
  box-shadow: 0 1px 5px #10182f1a;
  font-size: 12px;
  padding: 8px 11px;
  border-radius: 24px;
  border: 0;
}
.set-wait span,
.stage-tip {
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  pointer-events: none;
}
.set-view .fit-control {
  right: 12px;
  top: 12px;
  width: 38px;
  height: 38px;
  padding: 0;
}
.drag-help {
  position: absolute;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  top: 12px;
  left: 12px;
  font-size: 11px;
  color: #333c53;
  pointer-events: none;
}
.set-view select {
  left: 12px;
  top: 12px;
  padding: 8px;
}
.set-view .target-mount {
  max-width: 42%;
  text-transform: capitalize;
  text-overflow: ellipsis;
}
.editing .set-view .target-mount {
  top: auto;
  bottom: 12px;
}
.set-controls {
  display: grid;
  gap: 6px;
  margin-top: 10px;
  min-width: 0;
}
.stage-tools {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  min-width: 0;
  padding: 2px 0;
}
.stage-tools button {
  font-size: 13px;
  border-radius: 9px;
  padding: 9px 12px;
  background: var(--tile);
  white-space: nowrap;
  text-transform: capitalize;
}
.stage-tools .toolOn,
.stage-tools button:hover {
  background: #305cf5;
  color: white;
}
.set-help {
  color: var(--muted);
  font-size: 13px;
  padding: 8px;
}
.fabric-hint {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  font-size: 12px;
  margin-top: 4px;
  color: var(--muted);
}
.fabric-hint button.inside {
  color: var(--accent, #305cf5);
  font-weight: 650;
}
.fabric-hint button {
  background: none;
  color: var(--txt);
  padding: 5px 4px;
  font-size: 12px;
  font-weight: 600;
}
.set-view canvas.grabbing {
  cursor: grabbing;
}
.swing-bar {
  display: grid;
  position: relative;
  align-self: center;
  width: max-content;
  max-width: 100%;
  background: var(--lift);
  color: var(--txt);
  border-radius: 24px;
  padding: 3px;
  margin-top: 6px;
}
.swing-row {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 2px;
  justify-content: center;
}
.swing-row button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  border-radius: 18px;
  padding: 0 9px;
  height: 34px;
  font-size: 12px;
  font-weight: 600;
  color: inherit;
  background: transparent;
}
.swing-row button:disabled {
  opacity: 0.6;
}
.swing-row .play-swing {
  background: #164df5;
  color: white;
  min-width: 64px;
}
.swing-bar input {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 0;
  width: 100%;
  margin: 0;
  accent-color: #164df5;
  height: 17px;
}
.swing-bar [role="alert"] {
  font-size: 12px;
  overflow-wrap: anywhere;
  padding: 4px 9px;
}
@media (pointer: coarse) {
  .swing-row button {
    height: 44px;
  }
}

.editing .set-view .target-mount {
  left: auto;
  right: 12px;
  bottom: 10px;
  max-width: 40%;
}
@media (max-width: 600px) {
  .editing .set-view .target-mount {
    max-width: 34%;
    font-size: 11px;
  }
  .stage-tools button {
    padding: 9px 10px;
  }
}
</style>
