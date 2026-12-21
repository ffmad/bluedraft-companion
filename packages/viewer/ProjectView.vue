<template>
  <div ref="holder" class="viewport" :class="{ hand: pan }" @keydown="keys">
    <Walkthrough
      v-if="navigation && floor && !thumbnail && count"
      :map="floor"
      :start="navigation"
      :tr="tr"
      :frame="walkCanvas"
      :save="canTake"
      @change="showWalk"
      @use="finishWalk"
      @cancel="finishWalk()"
      @film="exportWalk"
    />
    <template v-if="!thumbnail && count && !navigation">
      <div class="navigator">
        <button
          type="button"
          class="assembly-chooser"
          :aria-expanded="listOpen"
          ref="openListButton"
          @click="listOpen ? dismiss() : browse()"
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            stroke="currentColor"
            stroke-width="1.65"
            fill="none"
            aria-hidden="true"
          >
            <path d="M2 7 12 2 22 7 12 12zM2 12 12 17 22 12M2 17 12 22 22 17" />
          </svg>
          <span>{{ scope ? partLabel(scope) : tr("Parts") }}</span>
          <small>{{ scope ? visibleCount : count }}</small>
        </button>
        <button
          v-if="floor && !scope && !spread && !capturing"
          class="walk-open"
          type="button"
          @click="startWalk"
          :title="tr('Walk inside')"
          :aria-label="tr('Walk inside')"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.9"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <circle cx="13.5" cy="3.5" r="1.8" />
            <path d="M5 12V9.5l6.5-2.5 4 4 4 1m-8-5-1.8 7 5.4 2.7 2 5.2M10 15l-2 5-4 1.8" /></svg
          ><span>{{ tr("Walk") }}</span>
        </button>
        <button v-if="scope" type="button" @click="inspect('')" class="to-all">{{ tr("Show all") }}</button>
      </div>
      <div class="part-window" v-if="listOpen">
        <div class="list-head">
          <input
            ref="search"
            type="search"
            v-model="query"
            :placeholder="tr('Search parts')"
            :aria-label="tr('Search parts')"
            @keydown.enter.prevent="found[0] && select(found[0].path)"
            @keydown.down.prevent="firstPart"
          />
          <button type="button" :aria-label="tr('Close')" @click="dismiss">×</button>
        </div>
        <button
          v-if="scope"
          type="button"
          class="up"
          @click="
            inspect(scope.split('__').slice(0, -1).join('__'));
            browse();
          "
        >
          ↑ {{ tr("Up one level") }}
        </button>
        <div class="part-list" ref="partsEl">
          <button
            v-for="part in found"
            :key="part.path"
            type="button"
            :data-branch="part.path"
            :aria-pressed="selected === part.path"
            :title="part.path.split('__').join(' / ')"
            @click="select(part.path)"
            @keydown.down.prevent="sibling($event, 1)"
            @keydown.up.prevent="sibling($event, -1)"
          >
            <span
              >{{ part.label }}<small v-if="query && part.parent">{{ partLabel(part.parent) }}</small></span
            ><b v-if="part.count > 1">{{ part.count }}</b>
          </button>
          <p v-if="!found.length">{{ tr("No matching parts") }}</p>
        </div>
      </div>
      <component
        :is="Dock"
        v-if="Dock"
        :options="capturing ? undefined : linkedOptions"
        :shelf="shelf"
        v-model:open="viewOpen"
        :current="face"
        :pan="pan"
        :resettable="touched"
        @action="navigate"
        @face="snap"
        @menu="menu"
        selectable
      >
        <template #views v-if="canTake">
          <button class="take-view from-room" v-if="floor && !capturing" type="button" @click="makeRoomFilm">
            {{ tr("Room film") }}
          </button>
          <button class="take-view" type="button" @click="fromHere()">{{ tr("Animate this view") }}</button>
          <button class="take-view rec-launch" type="button" v-if="!capturing" @click="arm">
            {{ tr("Record a move") }}
          </button>
        </template>
      </component>
      <component
        :is="Recorder"
        v-if="Recorder"
        ref="recorder"
        :read="readView"
        :disabled="!canTake"
        @active="capturing = $event"
        @capture="publish"
      />
      <component
        :is="Cube"
        v-if="Cube && !listOpen"
        ref="axes"
        :units="units || 'mm'"
        @face="snap"
        @turn="turn"
        @fit="fit()"
      />
      <div class="edit-bay" v-show="!listOpen && !viewOpen && !capturing">
        <div class="chosen-part" v-if="selected">
          <strong>{{ partLabel(selected) }}</strong>
          <button type="button" class="focus-item" @click="focus(selected)">{{ tr("Focus") }}</button>
          <button type="button" v-if="selected !== scope" class="isolate-item" @click="inspect(selected)">
            {{ tr("Isolate") }}
          </button>
          <button v-if="canTake" type="button" class="shoot" @click="fromHere(true)">{{ tr("Animate") }}</button>
          <button type="button" :aria-label="tr('Deselect')" @click="select('')">×</button>
        </div>
        <template v-else>
          <span class="hint" v-if="!touched && !scope">{{ tr("Double-click or double-tap a part") }}</span>
          <div class="assembly-tools" :class="{playable:hasMotion && !scope && !spread}">
            <button type="button" v-if="hasMotion && !scope && !spread" class="play-take"
              :aria-label="tr(playingTake ? 'Pause motion' : 'Play motion')" :title="tr(playingTake ? 'Pause motion' : 'Play motion')"
              @click="playTake">
              <svg width="17" height="17" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path :d="playingTake?'M4 3h4v14H4zm8 0h4v14h-4z':'M5 2.5L17 10 5 17.5Z'"/>
              </svg>
            </button>
            <button type="button" v-if="!Dock" @click="snap('hero')">{{ tr("Fit") }}</button>
            <label
              >{{ tr("Explode")
              }}<input :aria-label="tr('Explode')" type="range" v-model.number="spread" min="0" max="100"
            /></label>
            <button type="button" v-if="spread" @click="spread = 0">{{ tr("Reset") }}</button>
            <button type="button" v-else class="spin" :aria-pressed="turning" @click="spin()">
              {{ tr(turning ? "Pause rotation" : "Auto rotate") }}
            </button>
          </div>
        </template>
      </div>
    </template>
    <p role="status" v-if="!count && !error && !thumbnail">{{ tr("Loading model…") }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
<script setup lang="ts">
import { inject, type Component } from "vue";
const tr = inject<(value: string) => string>("bluedraft.translate", (value) => value);
const covered = inject<{ value: boolean } | null>("bluedraft.animating", null);
import { onMounted, onBeforeUnmount, ref, watch } from "vue";
import {
  Box3,
  AnimationMixer, LoopOnce, type AnimationAction,
  PerspectiveCamera,
  Mesh,
  Vector3,
  Scene,
  HemisphereLight,
  PCFShadowMap,
  NeutralToneMapping,
  DirectionalLight,
  Group,
  LoadingManager,
  Texture,
} from "three";
import { WebGPURenderer, PMREMGenerator } from "three/webgpu";
import { isBlueprintInk } from "./blueprintInk.ts";
import { StageFinishes } from "./stageFinishes.ts";
import type { Settings } from "@bluedraft/brain/shaders.mjs";
import { makeFootlight } from "./grounding.ts";
import { makeLightCards } from "./studioCards.ts";
let contact: ReturnType<typeof makeFootlight> = null;
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { decode } from "@bluedraft/project-runtime/blueprint.ts";
import {
  createEditorialLightingRig,
  prepareShadowReceivers,
  resolveLightingSpec,
  createWebGPU, initWebGPU,
  toThreeToneMapping,
  type EditorialLightingHandle,
  type LightingSpec,
} from "@bluedraft/viewer/stageLighting.ts";
const props = defineProps<{
  model: string;
  look?: Settings;
  thumbnail?: boolean;
  lighting?: LightingSpec | null;
  category?: string;
  units?: string;
  composable?: boolean;
  viewKey?: string;
}>();
import type { ViewTake } from "./performance.ts";
const emit = defineEmits<{ thumbnail: [url: string]; capture: [take: ViewTake] }>();
const holder = ref<HTMLElement>(),
  error = ref(""),
  spread = ref(0);
const scope = ref(""),
  count = ref(0);
const camera = new PerspectiveCamera(34, 1, 0.001, 1000),
  scene = new Scene();
let renderer: WebGPURenderer | undefined,
  rendererReady = false,
  disposed = false,
  controls: OrbitControls | undefined,
  resize: ResizeObserver | undefined;
let studioEnv: Texture | null = null,
  studioTarget: import("three").RenderTarget | undefined;
let defaultLights: Group | undefined;
let keyLight: DirectionalLight | undefined;
let edgeLight: DirectionalLight | undefined;
let skyLight: HemisphereLight | undefined;
let editorialHandle: EditorialLightingHandle | undefined;
let root: Group | undefined,
  serial = 0,
  extent = 1;
let parts: Array<{ path: string; mesh: Mesh; visible: boolean; initial: Vector3; move: Vector3 }> = [];
const center = new Vector3();
function dispose(object: Group) {
  object.removeFromParent();
  object.traverse((obj) => {
    if (!(obj instanceof Mesh)) return;
    obj.geometry.dispose();
    for (const material of [obj.material].flat()) {
      for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
      material.dispose();
    }
  });
}
const Dock = inject<Component | null>("bluedraft.camera", null);
const Cube = inject<Component | null>("bluedraft.axes", null);
import { computed, shallowRef, nextTick } from "vue";
import { Raycaster, Vector2, Box3Helper, Color } from "three";
import { branches, filterBranches, partLabel, nextBranch, under } from "./assembly.ts";
import {
  configureNavigation,
  applyCamera,
  cameraPose,
  panZoom,
  turnCamera,
  GestureGuard,
  preferStill,
  settleCamera,
  sampleFlight,
  faceDirections,
  type Flight,
  type ViewFace,
  type CameraPose,
} from "./cameraPath.ts";
import { framePoints, corners, shotDirection } from "./framing.ts";
const axes = ref<{ sync: (camera: PerspectiveCamera, target: Vector3, height: number, units: number) => void }>();
const selected = ref(""),
  query = ref(""),
  listOpen = ref(false),
  viewOpen = ref(false),
  pan = ref(false),
  turning = ref(false),
  face = ref<ViewFace | undefined>("hero"),
  touched = ref(false);
const partsEl = ref<HTMLElement>(),
  search = ref<HTMLInputElement>(),
  openListButton = ref<HTMLButtonElement>();
const paths = shallowRef<ReturnType<typeof branches>>([]);
const visibleCount = computed(() => paths.value.find((p) => p.path === scope.value)?.count || count.value);
const found = computed(() => filterBranches(paths.value, scope.value, query.value));
const pointers = new GestureGuard();
const ray = new Raycaster(),
  pick = new Vector2();
const selection = new Box3Helper(new Box3(), new Color(0x347fff));
selection.visible = false;
selection.renderOrder = 20;
scene.add(selection);
const Recorder = inject<Component | null>("bluedraft.recorder", null);
const recorder = ref<{ arm: () => void; cancel: () => void }>();
const capturing = ref(false);
const canTake = computed(() => !!props.composable && !scope.value && !spread.value);
import { restoreFraming, type ViewShelf } from "./bookmarks.ts";
const shelf = computed<ViewShelf | undefined>(() =>
  canTake.value && props.viewKey && !capturing.value
    ? {
        revision: props.viewKey,
        read: readView,
        preview() {
          if (!renderer || !rendererReady) return;
          const show = selection.visible;
          selection.visible = false;
          try {
            renderer.render(scene, camera);
            return renderer.domElement;
          } finally {
            selection.visible = show;
            draw();
          }
        },
        restore(take) {
          select("");
          interact();
          go(restoreFraming(take, camera.aspect), 490);
        },
        animate: publish,
      }
    : undefined,
);
function readView(): ViewTake | undefined {
  if (!controls || !canTake.value) return;
  return {
    aspect: camera.aspect,
    samples: [{ frame: 0, camera: cameraPose(camera, controls), spread: 0, joints: {} }],
  };
}
import Walkthrough from "./Walkthrough.vue";
import { makeField, type Field } from "./walk.ts";
const navigation = shallowRef<CameraPose>(),
  floor = shallowRef<Field>();
const walkCanvas = () => renderer?.domElement;
function startWalk() {
  if (!controls || !floor.value || scope.value || spread.value) return;
  select("");
  listOpen.value = viewOpen.value = false;
  interact();
  settleCamera(controls);
  controls.enabled = false;
  navigation.value = cameraPose(camera, controls);
}
function showWalk(p: CameraPose) {
  if (!controls || !navigation.value) return;
  applyCamera(camera, controls, p);
  draw();
}
function finishWalk(p?: CameraPose) {
  const from = navigation.value;
  if (!from || !controls) return;
  showWalk(p || from);
  controls.enabled = true;
  navigation.value = undefined;
  nextTick(() => renderer?.domElement.focus({ preventScroll: true }));
}
function exportWalk(v: ViewTake) {
  if (!canTake.value) return;
  finishWalk(v.samples.at(-1)?.camera);
  publish({ ...v, subject: tr("Walk") });
}
function publish(view: ViewTake) {
  stop();
  viewOpen.value = false;
  emit("capture", view);
}
function makeRoomFilm() {
  const take = readView();
  if (take) publish({ ...take, film: "interior", subject: tr("Room film") });
}
function fromHere(closeup = false) {
  const take = readView();
  if (!take) return;
  if (closeup && selected.value) {
    const sample = take.samples[0];
    sample.camera = framePoints(
      points(selected.value),
      shotDirection(sample.camera),
      camera.aspect,
      camera.fov,
      0.77,
    );
    take.subject = partLabel(selected.value);
  }
  publish(take);
}
function arm() {
  viewOpen.value = false;
  recorder.value?.arm();
}
const unit = () => (props.units === "cm" ? 0.01 : props.units === "m" ? 1 : 0.001);
let pending = 0,
  last = 0,
  flight: Flight | undefined,
  dirty = false,
  fitFollow = true;
let tap: { path: string; time: number; x: number; y: number } | undefined;
watch(
  () => covered?.value,
  (hidden) => {
    if (hidden) {
      stop();
      cancelAnimationFrame(pending);
      pending = 0;
    } else draw();
  },
);
function draw() {
  dirty = true;
  if (!pending && !disposed && !covered?.value) pending = requestAnimationFrame(tick);
}
// The portable preview plays the authored take without sending a build,
// entering the film editor or changing the saved assembly.
const hasMotion = ref(false), playingTake = ref(false);
let take: AnimationAction | undefined;
function resetTake(){
  playingTake.value=false;
  take?.stop();
}
function playTake(){
  if (!take) return;
  if (playingTake.value) { playingTake.value=false; return; }
  stop();
  touched.value=true;
  if (take.time>=take.getClip().duration) take.reset();
  take.play();
  playingTake.value=true;
  last=performance.now();
  draw();
}
function tick(t: number) {
  if (disposed || !rendererReady || !controls || !renderer) return;
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  if (playingTake.value && take) {
    take.getMixer().update(Math.max(0,dt));
    if (!take.isRunning()) playingTake.value=false;
    dirty=true;
  }
  if (flight) {
    const { done, pose } = sampleFlight(flight, t);
    applyCamera(camera, controls, pose);
    if (done) flight = undefined;
    dirty = true;
  } else if (turning.value) {
    applyCamera(camera, controls, turnCamera(cameraPose(camera, controls), (dt * Math.PI) / 10));
    dirty = true;
  } else controls.update();
  if (dirty) {
    contact?.draw(renderer, t, spread.value || camera.position.y < center.y - extent * 0.05 ? 0 : 0.84);
    renderer.render(scene, camera);
    axes.value?.sync(camera, controls.target, renderer.domElement.clientHeight, unit());
  }
  const again = dirty || turning.value || flight;
  dirty = false;
  pending = 0;
  if (again) pending = requestAnimationFrame(tick);
}
function stop() {
  playingTake.value=false;
  flight = undefined;
  turning.value = false;
}
function interact() {
  stop();
  fitFollow = false;
  face.value = undefined;
  touched.value = true;
}
function go(to: CameraPose, ms = 350) {
  if (!controls) return;
  stop();
  settleCamera(controls);
  if (!ms || preferStill()) applyCamera(camera, controls, to);
  else flight = { from: cameraPose(camera, controls), to, ms, start: performance.now() };
  draw();
}
function points(path = "") {
  const out: Vector3[] = [];
  root?.updateMatrixWorld(true);
  for (const p of parts) {
    if (!p.mesh.visible || !under(p.path, path)) continue;
    const geo = p.mesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    if (geo.boundingBox?.isEmpty() !== false) continue;
    for (const point of corners(geo.boundingBox)) out.push(point.applyMatrix4(p.mesh.matrixWorld));
  }
  return out;
}
function fit(direction?: ViewFace, ms = 330, path = "") {
  if (!controls || !count.value) return;
  const pts = points(path);
  if (!pts.length) return;
  const dir = direction ? faceDirections[direction] : shotDirection(cameraPose(camera, controls));
  const h = holder.value?.clientHeight ?? 800;
  const margin = props.thumbnail
    ? 0.95
    : camera.aspect >= 1.8 && h <= 460
      ? 0.84
      : Math.min(0.84, Math.max(0.46, 1 - 136 / h));
  const to = framePoints(pts, dir, camera.aspect, camera.fov, path ? margin * 0.9 : margin);
  if (direction) face.value = direction;
  fitFollow = !path;
  go(to, ms);
}
function focus(path: string) {
  if (!controls) return;
  touched.value = true;
  fit(undefined, 410, path);
}
function snap(dir: ViewFace) {
  touched.value = dir !== "hero";
  fit(dir);
}
function navigate(action: string) {
  if (!controls) return;
  if (action === "pan") {
    pan.value = !pan.value;
    configureNavigation(controls, pan.value ? "pan" : "orbit");
    return;
  }
  if (action === "reset") {
    spread.value = 0;
    pan.value = false;
    configureNavigation(controls, "orbit");
    inspect("");
    snap("hero");
    return;
  }
  if (action === "fit") return fit();
  const from = flight?.to || cameraPose(camera, controls);
  interact();
  go(panZoom(from, action === "in" ? 0.75 : 1 / 0.75, controls.minDistance, controls.maxDistance), 195);
}
function turn(yaw: number, pitch: number) {
  if (!controls) return;
  interact();
  go(turnCamera(cameraPose(camera, controls), yaw, pitch), 0);
}
function spin() {
  if (turning.value) {
    stop();
    return;
  }
  interact();
  if (controls) settleCamera(controls);
  turning.value = true;
  draw();
}
import { command } from "./finder.ts";
import { faces } from "./cameraPath.ts";
function linkedOptions() {
  const cmds = [
    command(tr("Fit to view"), "focus", () => navigate("fit"), "fit all center", "F"),
    command(tr("Reset view"), "home", () => navigate("reset"), "reset", "Home"),
    command(tr("Parts"), "layers", browse, "parts assembly", "/"),
  ];
  if (canTake.value) {
    cmds.push(
      command(tr("Animate this view"), "scene", () => fromHere(), "camera scene create video"),
      command(tr("Record a move"), "activity", arm, "capture gesture"),
    );
    if (selected.value)
      cmds.push(
        command(
          tr("Animate") + " · " + partLabel(selected.value),
          "scene",
          () => fromHere(true),
          "animate " + selected.value,
        ),
      );
  }
  if (floor.value && canTake.value)
    cmds.push(command(tr("Room film"), "film", makeRoomFilm, "automatic video tour"));
  if (floor.value && !scope.value && !spread.value)
    cmds.push(command(tr("Walk"), "compass", startWalk, "walkthrough explore"));
  if (scope.value) cmds.push(command(tr("Show all"), "eye", () => inspect(""), "unhide restore"));
  for (const f of faces)
    cmds.push(command(tr(f.label), "camera", () => snap(f.id), f.label + " camera angle view", "", tr("View")));
  for (const p of paths.value) {
    cmds.push(
      command(
        p.label,
        "cube",
        () => {
          if (scope.value && !under(p.path, scope.value)) inspect("");
          select(p.path);
          focus(p.path);
        },
        p.path + " select focus",
        "",
        p.parent ? partLabel(p.parent) : tr("Parts"),
      ),
    );
  }
  return cmds;
}
function keys(e: KeyboardEvent) {
  if (navigation.value) return;
  if (
    e.key === "Escape" &&
    (listOpen.value || selected.value || scope.value || viewOpen.value || turning.value || pan.value)
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (viewOpen.value) viewOpen.value = false;
    else if (listOpen.value) dismiss();
    else if (selected.value) select("");
    else if (turning.value) stop();
    else if (pan.value) navigate("pan");
    else inspect("");
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey || e.target instanceof HTMLInputElement) return;
  if (e.key.toLowerCase() === "f") selected.value ? focus(selected.value) : fit();
  else if (e.key === "/") browse();
  else if (e.key === "Home") navigate("reset");
  else if (e.key === "+" || e.key === "=") navigate("in");
  else if (e.key === "-") navigate("out");
  else return;
  e.preventDefault();
  e.stopPropagation();
}
function browse() {
  query.value = "";
  viewOpen.value = false;
  listOpen.value = true;
  stop();
  nextTick(() => search.value?.focus());
}
function dismiss() {
  listOpen.value = false;
  openListButton.value?.focus({ preventScroll: true });
}
function menu(value: boolean) {
  if (value) listOpen.value = false;
}
function firstPart() {
  partsEl.value?.querySelector("button")?.focus();
}
function sibling(e: KeyboardEvent, direction: number) {
  const el = e.currentTarget as HTMLElement;
  const next = direction > 0 ? el.nextElementSibling : el.previousElementSibling;
  if (next instanceof HTMLElement) next.focus();
  else if (direction < 0) search.value?.focus();
}
function select(path: string) {
  playingTake.value=false;
  selected.value = path;
  selection.visible = !!path;
  if (path) selection.box.setFromPoints(points(path));
  if (listOpen.value) dismiss();
  draw();
}
function down(e: PointerEvent) {
  if (listOpen.value) listOpen.value = false;
  renderer?.domElement.focus({ preventScroll: true });
  if (!pointers.begin(e)) tap = undefined;
}
function up(e: PointerEvent) {
  if (!pointers.end(e) || !renderer || !root) {
    tap = undefined;
    return;
  }
  const r = renderer.domElement.getBoundingClientRect();
  pick.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
  camera.updateMatrixWorld();
  ray.setFromCamera(pick, camera);
  const hit = ray.intersectObjects(
    parts.filter((p) => p.mesh.visible).map((p) => p.mesh),
    false,
  )[0]?.object;
  const path = parts.find((p) => p.mesh === hit)?.path;
  if (!path) {
    tap = undefined;
    select("");
    return;
  }
  const id = nextBranch(path, scope.value),
    now = performance.now();
  select(id);
  if (tap && tap.path === id && Math.hypot(tap.x - e.clientX, tap.y - e.clientY) < 12 && now - tap.time < 440) {
    focus(id);
    tap = undefined;
  } else tap = { path: id, time: now, x: e.clientX, y: e.clientY };
}
function explode() {
  resetTake();
  for (const p of parts) p.mesh.position.copy(p.initial).addScaledVector(p.move, spread.value / 100);
  if (selected.value) select(selected.value);
  if (fitFollow) fit(face.value, 0);
  draw();
}
function inspect(value: string, keepView = false) {
  if (!root || !controls) return;
  const wasScoped = !!scope.value;
  const prevExtent = extent,
    direction = camera.position.clone().sub(controls.target);
  select("");
  scope.value = paths.value.some((p) => p.path === value) ? value : "";
  for (const p of parts) {
    p.mesh.position.copy(p.initial);
    p.mesh.visible = (!scope.value || under(p.path, scope.value)) && p.visible;
  }
  const bounds = new Box3().setFromPoints(points());
  if (bounds.isEmpty()) return;
  bounds.getCenter(center);
  contact?.dispose();
  contact = null;
  if (wasScoped !== !!scope.value || loading) applyPreviewLighting(root);
  if (!props.thumbnail) contact = makeFootlight(scene, root, bounds, (holder.value?.clientWidth ?? 0) < 700);
  extent = Math.max(0.0001, bounds.getSize(new Vector3()).length());
  for (const p of parts.filter((p) => p.mesh.visible)) {
    const offset = new Box3().setFromObject(p.mesh).getCenter(new Vector3()).sub(center).multiplyScalar(0.9);
    const parent = p.mesh.parent!;
    p.move.copy(parent.worldToLocal(offset)).sub(parent.worldToLocal(new Vector3()));
  }
  const radius = Math.max(0.0001, sceneSize);
  camera.near = Math.max(0.00001, Math.min(radius * 0.001, extent * 0.008));
  camera.far = radius * 150;
  camera.updateProjectionMatrix();
  controls.minDistance = Math.max(camera.near * 4, extent * 0.01);
  controls.maxDistance = radius * 70;
  fitFollow = false;
  explode();
  if (keepView && !face.value) {
    go(
      {
        eye: center
          .clone()
          .addScaledVector(direction, extent / prevExtent)
          .toArray(),
        target: center.toArray(),
        fov: camera.fov,
      },
      0,
    );
  } else fit(face.value || "hero", loading ? 0 : 380);
}
const finishes = new StageFinishes();
let loading = false,
  sceneSize = 1;
async function load(data: string) {
  if (!renderer || !rendererReady || disposed) return;
  finishWalk();
  floor.value = undefined;
  recorder.value?.cancel();
  const n = ++serial;
  try {
    error.value = "";
    const manager = new LoadingManager();
    manager.setURLModifier((url) => {
      if (!/^(data:|blob:)/.test(url)) throw Error("External model assets are disabled");
      return url;
    });
    const gltf = await new GLTFLoader(manager).parseAsync(decode(data).buffer as ArrayBuffer, "");
    if (n !== serial) {
      dispose(gltf.scene);
      return;
    }
    const initial = !root;
    resetTake();
    take=undefined;
    hasMotion.value=false;
    finishes.dispose();
    if (root) dispose(root);
    root = gltf.scene;
    if (!props.thumbnail) {
      const clip=gltf.animations.find(c=>c.name.startsWith("seq_") && c.tracks.length>0 &&
        c.tracks.every(t=>/^pivot_[\w-]+\.(quaternion|position)$/.test(t.name) &&
          !!gltf.scene.getObjectByName(t.name.split(".")[0])));
      if (clip) {
        take=new AnimationMixer(root).clipAction(clip);
        take.setLoop(LoopOnce,1);
        take.clampWhenFinished=true;
        hasMotion.value=true;
      }
    }
    finishes.mount(root);
    finishes.apply(props.look);
    scene.add(root);
    parts = [];

    root.traverse((obj) => {
      if (!(obj instanceof Mesh) || !obj.parent) return;
      const path = obj.name || obj.parent.name || "mesh";
      parts.push({ path, mesh: obj, visible: obj.visible, initial: obj.position.clone(), move: new Vector3() });
    });
    count.value = parts.length;
    paths.value = branches(parts.map((p) => p.path));
    sceneSize = new Box3().setFromObject(root).getSize(new Vector3()).length();
    if (!sceneSize || !count.value) throw new Error(tr("The model has no visible surfaces."));
    if (initial && parts.some(p=>isBlueprintInk(p.mesh.userData.bluedraftInk))) face.value="front";
    loading = true;
    if (!props.thumbnail) floor.value = makeField(root);
    inspect(scope.value, !initial);
    loading = false;
    draw();
    if (props.thumbnail) {
      renderer.render(scene, camera);
      emit("thumbnail", renderer.domElement.toDataURL("image/webp", 0.9));
    }
  } catch (e: any) {
    error.value = e.message;
  }
}
function applyPreviewLighting(modelRoot: Group) {
  if (!renderer || !rendererReady || disposed) return;
  editorialHandle?.dispose();
  editorialHandle = undefined;
  const box = new Box3().setFromObject(modelRoot);
  const sz = box.isEmpty() ? new Vector3() : box.getSize(new Vector3());
  const maxDim = Math.max(sz.x, sz.y, sz.z);
  const resolved = resolveLightingSpec(
    scope.value ? { preset: "studio", tone_mapping: "neutral" } : props.lighting,
    { maxDim,category:props.category },
  );
  const bpToWorld = props.units === "cm" ? 0.01 : props.units === "m" ? 1.0 : 0.001;
  // A linked workspace without authored lights should preview the same
  // daylight studio as its take, including directional contact shadows.
  const daylight = !!floor.value && !scope.value && !props.lighting?.preset && !props.lighting?.sun;
  if (resolved.preset === "studio" || daylight) {
    if (defaultLights) defaultLights.visible = true;
    renderer.toneMapping = daylight ? NeutralToneMapping : toThreeToneMapping(resolved.tone_mapping);
    renderer.toneMappingExposure = daylight ? 1.04 : resolved.exposure;
    const shadows = !props.thumbnail && parts.length < 1450 && !!(keyLight && edgeLight);
    renderer.shadowMap.enabled = shadows;
    renderer.shadowMap.type = PCFShadowMap;
    if (keyLight && edgeLight && skyLight) {
      keyLight.castShadow = shadows;
      keyLight.color.setHex(daylight ? 0xffefd9 : 0xfff1d1);
      keyLight.intensity = daylight ? 2.06 : 2;
      edgeLight.color.setHex(daylight ? 0xb3d9ff : 0x97ceff);
      edgeLight.intensity = daylight ? 1.92 : 1.88;
      skyLight.color.setHex(daylight ? 0xf5faff : 0xddefff);
      skyLight.groundColor.setHex(daylight ? 0xe2d4cc : 0x8498b8);
      skyLight.intensity = daylight ? 0.84 : 0.82;
      const center = box.getCenter(new Vector3()),
        r = Math.max(0.01, sz.length() * 0.52);
      keyLight.position.copy(center).addScaledVector(new Vector3(-0.77, 1.27, 0.54), 2.4 * r);
      keyLight.target.position.copy(center);
      edgeLight.position.copy(center).addScaledVector(new Vector3(0.66, 0.88, -1), 3 * r);
      edgeLight.target.position.copy(center);
      const cam = keyLight.shadow.camera;
      keyLight.shadow.mapSize.set(1536, 1536);
      cam.left = cam.bottom = -r * 1.13;
      cam.right = cam.top = r * 1.13;
      cam.near = r;
      cam.far = r * 6;
      cam.updateProjectionMatrix();
      keyLight.shadow.bias = -0.00016;
      keyLight.shadow.radius = 2.6;
      keyLight.shadow.normalBias = 0.00065 * r;
    }
    if (studioEnv) scene.environment = studioEnv;
    scene.environmentIntensity = daylight ? 0.87 : 0.95;
    prepareShadowReceivers(modelRoot, shadows);
  } else {
    if (defaultLights) defaultLights.visible = false;
    prepareShadowReceivers(modelRoot, resolved.sun.enabled);
    editorialHandle = createEditorialLightingRig(scene, renderer, resolved, box, bpToWorld, () => draw());
  }
}
watch(spread, explode);
watch(() => props.model, load);
watch(() => props.look, value => { finishes.apply(value); draw(); }, {deep:true});
watch(
  [() => props.lighting,() => props.category],
  () => {
    if (root) {
      applyPreviewLighting(root);
      draw();
    }
  },
);
onMounted(async () => {
  const el = holder.value!;
  try {
    const r = createWebGPU({
      alpha: true,
      antialias: true,

    });
    r.setPixelRatio(Math.min(2, devicePixelRatio));
    r.toneMapping = toThreeToneMapping("agx");
    r.toneMappingExposure = 1.08;
    await initWebGPU(r);
    if (disposed) {
      r.dispose();
      return;
    }
    renderer = r;
    rendererReady = true;
    el.appendChild(renderer.domElement);
    if (!props.thumbnail) {
      const pmrem = new PMREMGenerator(renderer);
      const lights = makeLightCards();
      try {
        studioTarget = pmrem.fromScene(lights.lights, 0.024, 0.2, 40);
        studioEnv = studioTarget.texture;
      } finally {
        lights.dispose();
        pmrem.dispose();
      }
    }
    scene.environment = studioEnv;
    scene.environmentIntensity = 0.95;
    defaultLights = new Group();
    const sun = new DirectionalLight(0xfff1d1, 2.0);
    sun.position.set(-3, 6, 4);
    const back = new DirectionalLight(0x97ceff, 1.88);
    back.position.set(3, 4, -5);
    edgeLight = back;
    keyLight = sun;
    skyLight = new HemisphereLight(0xddefff, 0x8498b8, 0.82);
    defaultLights.add(back, back.target, sun.target);
    defaultLights.add(sun, skyLight);
    scene.add(defaultLights);
    controls = new OrbitControls(camera, renderer.domElement);
    if (!props.thumbnail) {
      const canvas = renderer.domElement;
      canvas.tabIndex = 0;
      canvas.setAttribute("aria-label", tr("3D assembly"));
      canvas.addEventListener("pointerdown", down);
      canvas.addEventListener("pointermove", (e) => pointers.move(e));
      canvas.addEventListener("pointerup", up);
      canvas.addEventListener("pointercancel", up);
      configureNavigation(controls, "orbit");
      controls.addEventListener("start", interact);
    }
    controls.addEventListener("change", draw);
    const size = () => {
      if (!el.clientWidth || !el.clientHeight || !renderer || !rendererReady) return;
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      if (fitFollow) fit(face.value, 0);
      draw();
    };
    resize = new ResizeObserver(size);
    resize.observe(el);
    size();
    void load(props.model);
  } catch {
    error.value = "3D requires WebGPU. Open the drawing for a 2D view.";
  }
});
onBeforeUnmount(() => {
  disposed = true;
  resetTake();
  take=undefined;
  rendererReady = false;
  serial++;
  resize?.disconnect();
  cancelAnimationFrame(pending);
  selection.dispose();
  controls?.dispose();
  editorialHandle?.dispose();
  studioTarget?.dispose();
  contact?.dispose();
  finishes.dispose();
  if (root) dispose(root);
  keyLight?.shadow.dispose();
  renderer?.dispose();
});
</script>
<style scoped>
.viewport {
  position: absolute;
  inset: 0;
  overflow: hidden;
  container: orbit / size;
  --pv-surface: color-mix(in srgb, var(--bg-panel, #132637) 95%, transparent);
  --pv-edge: var(--border-subtle, #33495d);
  --pv-text: var(--text-main, #f4faff);
  --pv-dim: var(--text-muted, #aec1d6);
  --pv-key: var(--cyan, #80bfff);
  --pv-space: 16px;
  color: var(--pv-text);
}
.viewport :deep(canvas) {
  position: absolute;
  inset: 0;
  display: block;
  touch-action: none;
  cursor: grab;
}
.viewport :deep(canvas:focus-visible) {
  outline: 2px solid var(--pv-key);
  outline-offset: -2px;
}
.viewport :deep(canvas:active) {
  cursor: grabbing;
}
.hand :deep(canvas) {
  cursor: move;
}
.viewport :deep(.stage-axes) {
  color: var(--pv-dim);
}
.viewport > p {
  position: absolute;
  z-index: 1;
  inset: 45% 15px auto;
  text-align: center;
}
.navigator,
.edit-bay,
.part-window {
  position: absolute;
  z-index: 6;
  display: flex;
  align-items: center;
}
.navigator {
  top: var(--pv-space);
  left: var(--pv-space);
  gap: 6px;
  max-width: calc(100% - 242px);
}
.navigator .assembly-chooser,
.navigator button,
.edit-bay > div,
.part-window {
  background: var(--pv-surface);
  color: var(--pv-text);
  box-shadow:
    0 3px 16px #121b2c0c,
    0 1px 3px #121b2c08;
  border: 1px solid var(--pv-edge);
  border-radius: 14px;
}
.viewport .navigator button,
.edit-bay button,
.part-window button {
  cursor: pointer;
  color: inherit;
  border: 1px solid transparent;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font: 600 13px/1.2 var(--font-sans, system-ui);
  min-height: 38px;
  padding: 6px 12px;
  gap: 7px;
  border-radius: 10px;
  white-space: nowrap;
  overflow: hidden;
}
.viewport .navigator button {
  background: var(--pv-surface);
  min-height: 44px;
  border-radius: 14px;
}
.navigator button svg,
.navigator small,
.navigator .to-all {
  flex-shrink: 0;
}
.assembly-chooser span,
.chosen-part strong {
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.edit-bay {
  bottom: var(--pv-space);
  left: 50%;
  transform: translateX(-50%);
  flex-direction: column;
  gap: 12px;
  pointer-events: none;
  max-width: calc(100% - 28px);
  width: max-content;
}
.edit-bay > div {
  display: flex;
  align-items: center;
  padding: 4px;
  gap: 4px;
  pointer-events: auto;
  max-width: 100%;
}
.hint {
  color: var(--pv-dim);
  font: 500 12px/1.4 var(--font-sans, system-ui);
}
.assembly-tools label,
.chosen-part strong {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--pv-text);
  padding: 0 12px;
  font: 600 13px/1.4 var(--font-sans, system-ui);
}
.chosen-part strong {
  display: block;
  max-width: 200px;
}
.assembly-tools input {
  accent-color: var(--pv-key);
  width: 105px;
  cursor: pointer;
  min-height: 33px;
}
.part-window {
  top: calc(var(--pv-space) + 52px);
  left: var(--pv-space);
  width: min(307px, 100cqw - 2 * var(--pv-space));
  max-height: calc(100% - 2 * var(--pv-space) - 52px);
  padding: 8px;
  align-items: stretch;
  flex-direction: column;
  z-index: 44;
}
.list-head {
  display: flex;
  gap: 4px;
}
.list-head button {
  font-size: 22px;
}
.list-head input {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  font: 500 14px/1.4 var(--font-sans, system-ui);
  border: 1px solid var(--pv-edge);
  border-radius: 10px;
  background: var(--bg-elev, #101c26);
  color: inherit;
}
.part-list {
  margin-top: 6px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.part-list button {
  width: 100%;
  justify-content: space-between;
  text-align: left;
  font-weight: 520;
}
.part-list span {
  white-space: normal;
  overflow-wrap: anywhere;
}
.part-list small {
  display: block;
  font-size: 11px;
  color: var(--pv-dim);
}
.part-list b {
  font: 540 11px var(--font-mono, monospace);
  color: var(--pv-dim);
}
.edit-bay button:hover,
.edit-bay button[aria-pressed="true"],
.part-window button:is(:hover, [aria-pressed="true"]),
.viewport .navigator .walk-open {
  color: #1754c7;
  background: #eff5ff;
  border-color: #c8dcff;
  display: flex;
  align-items: center;
  gap: 6px;
}
@container (max-width:520px) {
  .viewport .navigator .walk-open span {
    display: none;
  }
  .viewport .navigator .walk-open {
    padding-inline: 9px;
  }
}
.viewport .navigator button:hover {
  color: var(--pv-key);
  background: var(--cyan-soft, #32465e);
}
@container (max-width:760px) {
  .viewport :deep(.stage-axes) {
    display: none;
  }
  .navigator {
    max-width: calc(100% - 201px);
  }
}
@container (max-width:560px) {
  .navigator {
    max-width: calc(100% - 148px);
    left: 9px;
    top: 9px;
  }
  .part-window {
    left: 9px;
    top: 60px;
  }
  .navigator small {
    display: none;
  }
  .navigator .to-all {
    max-width: 78px;
    text-overflow: ellipsis;
  }
  .assembly-tools input {
    width: clamp(56px, 22cqw, 102px);
  }
  .edit-bay {
    bottom: 9px;
  }
  .edit-bay button,
  .viewport .navigator button {
    font-size: 12px;
    padding: 5px 8px;
    gap: 5px;
  }
  .assembly-tools label,
  .chosen-part strong {
    font-size: 12px;
    padding: 0 6px;
  }
  .chosen-part button,
  .assembly-tools button {
    flex-shrink: 0;
  }
  .hint {
    display: none;
  }
}
@container (max-height:470px) {
  .hint {
    display: none;
  }
  .viewport :deep(.stage-axes) {
    display: none;
  }
  .edit-bay {
    bottom: 9px;
  }
}
.viewport .hint {
  position: absolute;
  bottom: 100%;
  white-space: nowrap;
  animation: instruction-fade 5s both;
}
@keyframes instruction-fade {
  0%,
  80% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    visibility: hidden;
  }
}
.viewport .hint {
  margin-bottom: 10px;
  padding: 5px 9px;
  border-radius: 8px;
  background: var(--pv-surface);
}
@container (max-height:460px) and (min-aspect-ratio:1.8) {
  .viewport .edit-bay {
    left: auto;
    right: 10px;
    bottom: 10px;
    transform: none;
  }
  .assembly-tools {
    flex-direction: column-reverse;
    align-items: stretch;
  }
  .assembly-tools label {
    flex-direction: column;
    gap: 0;
    padding-top: 5px;
  }
  .assembly-tools input {
    width: 90px;
  }
  .assembly-tools button {
    max-width: 116px;
    white-space: normal;
  }
}
.viewport .take-view {
  display: flex;
  justify-content: center;
  gap: 8px;
  border: 1px solid var(--pv-edge);
  border-radius: 10px;
  background: var(--bg-elev, #132033);
  color: var(--pv-text);
  font: 600 13px var(--font-sans, system-ui);
  padding: 10px;
}
.viewport .take-view:hover,
.viewport .shoot {
  background: var(--cyan-soft, #275e9e);
  color: var(--pv-key);
}
.rec-launch::before {
  content: "";
  height: 9px;
  width: 9px;
  border-radius: 50%;
  background: #ff5949;
}
@container (max-width:530px) {
  .chosen-part strong {
    display: none;
  }
}
.assembly-tools .play-take{justify-content:center;background:var(--pv-key);color:white;border-radius:50%;width:44px;height:44px;min-width:44px;padding:0}
@container (max-width:410px){.assembly-tools.playable input{width:clamp(34px,15cqw,62px)}}
</style>
