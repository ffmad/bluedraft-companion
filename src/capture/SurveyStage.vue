<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import * as T from "three/webgpu";
import { float, smoothstep, uv, instancedBufferAttribute } from "three/tsl";
import { createWebGPU, initWebGPU, GPU_REQUIRED } from "../utils/gpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { spatialModel } from "./spatialModel";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";

type Position = [number, number, number];
type Frame = {
  frame_index: number;
  time_ms: number;
  eye: Position;
  target: Position;
  up: Position;
  pose_source: string;
  registered?: boolean;
};
type Survey = {
  frames: Frame[];
  scale: string;
  intrinsics: { width: number; height: number; fov_y_deg: number };
  layers?: {
    points: number;
    detail: number;
    reference?: { translation: Position; rotation: [number, number, number, number]; scale: number };
  };
  surfaces: { id: string; role: string }[];
};
type Stage = { render(): void; fit(): void; dispose(): void };

const props = defineProps<{ base: string; primaryFrame: number; combined?: boolean; track?: boolean; mesh?: boolean; detail?: boolean }>();
const viewport = ref<HTMLDivElement>();
const loading = ref("");
const error = ref("");
const layerMessage = ref("");
const waitingPoints = ref(false);
const waitingReference = ref(false);
const frames = shallowRef<Frame[]>([]);
const metric = ref(false);
const pointCount = ref(0);
const surfaceCount = ref(0);
const showPoints = ref(true);
const showSurfaces = ref(false);
const showReference = ref(false);
const showMesh = ref(false);
const noGeometry = computed(() =>
  (!props.mesh || !showMesh.value) &&
  (!showPoints.value || !pointCount.value) &&
  (!showSurfaces.value || !surfaceCount.value) &&
  (!props.combined || !showReference.value));
const throughCamera = ref(false);
const playing = ref(false);
const time = ref(0);
const begin = computed(() => frames.value[0]?.time_ms ?? 0);
const end = computed(() => frames.value.at(-1)?.time_ms ?? 0);
const progress = computed(() => (time.value - begin.value) / Math.max(1, end.value - begin.value));
// Sample times may be irregular. Find the bracketing pair, then interpolate
// translation and rotation separately to preserve the camera's roll.
const sample = computed(() => {
  const list = frames.value;
  const next = list.findIndex(frame => frame.time_ms >= time.value);
  const a = Math.max(0, next - 1);
  const b = Math.max(0, next);
  const mix = a === b ? 0 : (time.value - list[a].time_ms) / Math.max(1, list[b].time_ms - list[a].time_ms);
  return { a, b, mix, frame: list[mix < 0.5 ? a : b] };
});
const poseLabel = computed(() => {
  const source = sample.value.frame?.pose_source ?? "";
  if (source.includes("interpolat")) return tr("Interpolated");
  if (source === "anchor") return tr("Anchor");
  if (source.includes("pnp")) return tr("Tracked");
  if (source === "unregistered") return tr("Untracked");
  return tr("Estimated");
});

let stage: Stage | undefined;
let request: AbortController | undefined;
let animation = 0;
function timestamp(ms: number) {
  const tenths = Math.round(ms / 100);
  return Math.floor(tenths / 600) + ":" + ((tenths % 600) / 10).toFixed(1).padStart(4, "0");
}
function pause() {
  cancelAnimationFrame(animation);
  playing.value = false;
}
function seek(ms: number) {
  time.value = T.MathUtils.clamp(ms, begin.value, end.value);
  stage?.render();
}
function seekReference() {
  pause();
  seek(frames.value.find(f => f.frame_index === props.primaryFrame)?.time_ms ?? begin.value);
}
function togglePlayback() {
  if (playing.value) return pause();
  if (end.value <= begin.value) return;
  playing.value = true;
  if (time.value >= end.value) seek(begin.value);
  const started = performance.now() - time.value;
  function tick(now: number) {
    seek(now - started);
    if (time.value >= end.value) pause();
    else animation = requestAnimationFrame(tick);
  }
  animation = requestAnimationFrame(tick);
}
function scrub(event: Event) {
  pause();
  seek((event.target as HTMLInputElement).valueAsNumber);
}
function toggleLayer(kind: "mesh" | "reference") {
  // These layers use different depth estimates for the same pixels.
  // Switching between them is exclusive to avoid a doubled image.
  const enable = !(kind === "mesh" ? showMesh.value : showReference.value);
  showReference.value = enable && kind === "reference";
  showMesh.value = enable && kind === "mesh";
}
function restoreLayers() {
  showMesh.value = !!props.mesh;
  showPoints.value = !showMesh.value && pointCount.value > 0;
  showSurfaces.value = !showMesh.value && !pointCount.value;
  showReference.value = !!props.combined && !showMesh.value;
}
function resetView() {
  throughCamera.value = false;
  stage?.fit();
}
function hidden() {
  if (document.hidden) pause();
}
function release(root: T.Object3D) {
  const maps = new Set<T.Texture>();
  root.traverse(node => {
    if (node instanceof T.Sprite) node.material.dispose();
    if (node instanceof T.Mesh || node instanceof T.Points || node instanceof T.Line) {
      node.geometry.dispose();
      for (const material of [node.material].flat()) {
        if (material.map) maps.add(material.map);
        material.dispose();
      }
    }
  });
  for (const map of maps) {
    map.dispose();
    if (typeof ImageBitmap !== "undefined" && map.image instanceof ImageBitmap) map.image.close();
  }
}

// The reference already has the survey transform, UVs and photographic light
// baked into it. Keep both the room and its optional subject in camera space.
function projectedMaterial(source: T.MeshBasicMaterial | T.MeshStandardMaterial) {
  const material = new T.MeshBasicMaterial({
    map: source.map,
    color: source.color,
    side: source.side,
    vertexColors: source.vertexColors,
    transparent: source.transparent,
    opacity: source.opacity,
    alphaTest: source.alphaTest,
    toneMapped: false,
  });
  source.dispose();
  return material;
}

async function buildStage(container: HTMLElement, model: T.Group, survey: Survey, signal: AbortSignal, surface?: T.Group,
  loadLayer?: (name: string) => Promise<T.Group>): Promise<Stage> {
  const scene = new T.Scene();
  scene.add(model);
  const layers = survey.layers;
  let reference = model.getObjectByName("Aligned_reference");
  if (props.combined && !reference && !layers?.reference) throw Error(tr("The aligned reference is missing from this survey."));
  function project(layer?: T.Object3D) {
    layer?.traverse(node => {
    if (node instanceof T.Mesh) {
      node.material = Array.isArray(node.material)
        ? node.material.map(projectedMaterial) : projectedMaterial(node.material);
    }
  });
  }
  project(reference);
  project(surface);
  const points: T.Points[] = [];
  const planes: T.Mesh[] = [];
  const paths: T.Line[] = [];
  function collect(group:T.Group){
  group.traverse(node => {
    // GLTFLoader replaces spaces in exported node names with underscores.
    const name = String(node.userData.name || node.name).replaceAll("_", " ");
    if (node instanceof T.Points) points.push(node);
    if (node instanceof T.Line && name.startsWith("Camera path")) {
      if (layers) node.visible = false;
      else paths.push(node);
    }
    if (node instanceof T.Mesh && name.startsWith("Surface ")) planes.push(node);
  });
  }
  if (layers) {
    // Draw the same path immediately. Points and planes can be large and
    // share a separate file, so wait for a request to inspect them.
    const geometry = new T.BufferGeometry();
    geometry.setAttribute("position",new T.Float32BufferAttribute(survey.frames.flatMap(f=>f.eye),3));
    geometry.setAttribute("color",new T.Float32BufferAttribute(survey.frames.flatMap(f=>f.registered?[0.04,0.82,1]:[1,0.51,0.14]),3));
    const path = new T.Line(geometry,new T.LineBasicMaterial());
    model.add(path);
    paths.push(path);
  } else collect(model);
  let evidenceReady = !layers;
  const updateCount = () => {
    if (layers && !evidenceReady) {
      pointCount.value = layers.points + (props.detail ? layers.detail : 0);
      return;
    }
    pointCount.value = points.reduce((n,p)=>
      n + (p.userData.provenance==="inferred_multiview" && !props.detail ? 0 : p.geometry.getAttribute("position").count),0);
  };
  updateCount();
  surfaceCount.value = layers ? survey.surfaces.length : planes.length;
  restoreLayers();
  if (!pointCount.value && !surfaceCount.value) throw Error(tr("No reconstructed points or surfaces were found."));
  const poses = survey.frames.map(frame => {
    const eye = new T.Vector3(...frame.eye);
    const rotation = new T.Matrix4().lookAt(eye, new T.Vector3(...frame.target), new T.Vector3(...frame.up));
    return { eye, orientation: new T.Quaternion().setFromRotationMatrix(rotation) };
  });
  // A handful of distant triangulation errors can collapse an overview to
  // a few pixels. Fit the central cloud and the whole camera path.
  const bounds = new T.Box3();
  if (pointCount.value || surface) {
    const axes: number[][] = [[], [], []];
    const cloud: (T.Points | T.Mesh)[] = [];
    surface?.traverse(node => { if (node instanceof T.Mesh) cloud.push(node); });
    for (const p of cloud.length ? cloud : points) {
      const positions = p.geometry.getAttribute("position");
      for (let i = 0; i < positions.count; i++) {
        axes[0].push(positions.getX(i));
        axes[1].push(positions.getY(i));
        axes[2].push(positions.getZ(i));
      }
    }
    for (const [i, axis] of axes.entries()) {
      axis.sort((a, b) => a - b);
      const edge = Math.floor(axis.length * 0.015);
      bounds.min.setComponent(i, axis[edge]);
      bounds.max.setComponent(i, axis[axis.length - edge - 1]);
    }
  } else bounds.setFromObject(model);
  for (const pose of poses) bounds.expandByPoint(pose.eye);
  const center = bounds.getCenter(new T.Vector3());
  const radius = Math.max(0.0001, bounds.getSize(new T.Vector3()).length() / 2);
  const lens = survey.intrinsics;
  const aspect = lens.width / lens.height;
  const tracked = new T.PerspectiveCamera(lens.fov_y_deg, aspect, radius / 5000, radius * 100);
  const overview = new T.PerspectiveCamera(40, 1, radius / 5000, radius * 100);
  const renderer = createWebGPU({ alpha: true, antialias: true });
  await initWebGPU(renderer);
  if (signal.aborted) {renderer.dispose(); signal.throwIfAborted();}
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-label", tr(surface ? "Textured survey and camera path" : "Reconstructed camera path and point cloud"));
  container.append(canvas);
  const controls = new OrbitControls(overview, canvas);
  controls.minDistance = radius * 0.04;
  controls.maxDistance = radius * 20;
  let moved = false;
  controls.addEventListener("start", () => { moved = true; });
  controls.addEventListener("change", render);

  function prepareEvidence() {
  // Native WebGPU points are one pixel. Draw each sample as a camera-facing
  // instanced disk, keeping it below its original transformed cloud node.
  for (const cloud of points) {
    const samples = cloud.geometry.getAttribute("position");
    const values = (name: string) => {
      const attr = cloud.geometry.getAttribute(name);
      const floats = new Float32Array(samples.count * 3);
      for (let i = 0; i < samples.count; i++) {
        floats[3 * i] = attr.getX(i);
        floats[3 * i + 1] = attr.getY(i);
        floats[3 * i + 2] = attr.getZ(i);
      }
      return instancedBufferAttribute<"vec3">(new T.InstancedBufferAttribute(floats, 3), "vec3");
    };
    const dots = new T.PointsNodeMaterial();
    dots.positionNode = values("position");
    if (cloud.geometry.hasAttribute("color")) dots.colorNode = values("color");
    dots.opacityNode = float(1).sub(smoothstep(0.42, 0.5, uv().sub(0.5).length()));
    dots.alphaTest = 0.45;
    dots.sizeNode = float(pointCount.value > 12000 ? 2.3 : 3.2);
    dots.sizeAttenuation = false;
    const batch = new T.Sprite(dots as unknown as T.SpriteMaterial);
    batch.count = samples.count;
    batch.frustumCulled = false;
    cloud.add(batch);
    // Skip the original one-pixel draw while preserving its transform and visibility for the child.
    cloud.layers.disableAll();
  }
  for (const plane of planes) {
    const role = plane.userData.role ?? survey.surfaces.find(s => ("Surface_" + s.id) === plane.name)?.role;
    const color = role === "floor" ? 0x78efbe : role === "wall" ? 0x55bbd2 : 0x8cdcd3;
    for (const m of [plane.material].flat()) m.dispose();
    plane.material = new T.MeshBasicMaterial({
      color, side: T.DoubleSide, transparent: true, opacity: 0.13, depthWrite: false,
    });
    plane.add(new T.LineSegments(new T.EdgesGeometry(plane.geometry),
      new T.LineBasicMaterial({ color, transparent: true, opacity: 0.65, depthWrite: false })));
  }
  }
  prepareEvidence();

  // Preserve the current view and camera while an independent layer loads.
  // A cancelled selection never switches the active layer when it arrives.
  async function requestLayer(kind:"reference"|"evidence") {
    const waiting = kind === "reference" ? waitingReference : waitingPoints;
    if (!layers || !loadLayer || waiting.value || signal.aborted) return;
    waiting.value=true;
    layerMessage.value="";
    let part:T.Group|undefined;
    try {
      part=await loadLayer(kind === "reference" ? "scene.glb" : "video.glb");
      signal.throwIfAborted();
      if(kind==="reference") {
        const pose=layers.reference!;
        const group = new T.Group();
        group.position.fromArray(pose.translation);
        group.quaternion.fromArray(pose.rotation);
        group.scale.setScalar(pose.scale);
        project(part);
        group.add(part);
        model.add(group);
        reference=group;
      } else {
        collect(part);
        prepareEvidence();
        model.add(part);
        evidenceReady=true;
        surfaceCount.value=planes.length;
      }
      part=undefined;
    } catch {
      if (!signal.aborted) {
        if(kind==="reference") {
          if (showReference.value) {showReference.value=false;showMesh.value=true;}
        } else {showPoints.value=showSurfaces.value=false;}
        layerMessage.value=tr("Could not load that layer. Select it to retry.");
      }
    } finally {
      if(part)release(part);
      if(!signal.aborted){waiting.value=false;render();}
    }
  }
  const amber = 0xffc763;
  for (const line of paths) {
    for (const m of [line.material].flat()) m.dispose();
    const colors = line.geometry.hasAttribute("color");
    line.material = new T.LineBasicMaterial({ color: colors ? 0xffffff : amber, vertexColors: colors, depthTest: false, transparent: true });
    line.renderOrder = 2;
  }
  // A small frustum in orbit mode marks the sampled pose and field of view.
  const marker = new T.Group();
  scene.add(marker);
  const y = Math.tan(T.MathUtils.degToRad(lens.fov_y_deg / 2));
  const x = y * aspect;
  const corners = [[-x, -y], [x, -y], [x, y], [-x, y]].map(([u, v]) => new T.Vector3(u, v, -1));
  const edges = corners.flatMap((v, i) => [new T.Vector3(), v, v, corners[(i + 1) % 4]]);
  const wire = new T.LineSegments(new T.BufferGeometry().setFromPoints(edges),
    new T.LineBasicMaterial({ color: amber, transparent: true, depthTest: false }));
  const dot = new T.Mesh(new T.SphereGeometry(0.115, 14, 10),
    new T.MeshBasicMaterial({ color: amber, transparent: true, depthTest: false }));
  wire.renderOrder = dot.renderOrder = 3;
  marker.add(wire, dot);

  let w = 0, h = 0;
  function render() {
    if (!w || !h) return;
    const { a, b, mix } = sample.value;
    tracked.position.lerpVectors(poses[a].eye, poses[b].eye, mix);
    tracked.quaternion.slerpQuaternions(poses[a].orientation, poses[b].orientation, mix);
    const camera = throughCamera.value;
    marker.visible = controls.enabled = !camera;
    marker.position.copy(tracked.position);
    marker.quaternion.copy(tracked.quaternion);
    marker.scale.setScalar(overview.position.distanceTo(marker.position) * 0.058);
    if (showReference.value && !reference) void requestLayer("reference");
    if ((showPoints.value || showSurfaces.value) && !evidenceReady) void requestLayer("evidence");
    if (reference) reference.visible = showReference.value;
    if (surface) surface.visible = showMesh.value || (showReference.value && !reference);
    updateCount();
    for (const p of points) p.visible = showPoints.value && (p.userData.provenance!=="inferred_multiview" || !!props.detail);
    for (const p of planes) p.visible = showSurfaces.value;
    for (const p of paths) p.visible = !camera;
    const width = camera ? Math.min(w, h * aspect) : w;
    const height = camera ? Math.min(h, w / aspect) : h;
    renderer.setViewport((w - width) / 2, (h - height) / 2, width, height);
    renderer.render(scene, camera ? tracked : overview);
  }
  function fit() {
    moved = false;
    const halfAngle = Math.atan(Math.tan(T.MathUtils.degToRad(overview.fov / 2)) * Math.min(1, overview.aspect));
    const distance = radius / Math.sin(halfAngle);
    overview.position.set(0.85, 0.82, 1.45);
    // Approach the visible side of a one-sided reconstruction from its
    // reference camera even when the walk turns through the whole room.
    if (surface) {
      const index = survey.frames.findIndex(f => f.frame_index === props.primaryFrame);
      overview.position.set(0.28, 0.20, 1).applyQuaternion(poses[Math.max(0,index)].orientation);
    } else if (reference) overview.position.set(0.32, 0.24, 1).applyQuaternion(reference.quaternion);
    overview.position.setLength(distance).add(center);
    controls.target.copy(center);
    controls.update();
    render();
  }
  function resize() {
    w = container.clientWidth;
    h = container.clientHeight;
    if (!w || !h) return pause();
    renderer.setSize(w, h, false);
    overview.aspect = w / h;
    overview.updateProjectionMatrix();
    if (!moved) fit();
    else render();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  function lost() {
    pause();
    error.value = tr("The 3D view stopped. Reload the survey to continue.");
  }
  renderer.onDeviceLost = lost;
  resize();
  return {
    render, fit,
    dispose() {
      observer.disconnect();
      renderer.onDeviceLost = () => {};
      controls.dispose();
      release(scene);
      renderer.dispose();
      canvas.remove();
    },
  };
}

function stop() {
  pause();
  request?.abort();
  stage?.dispose();
  stage = undefined;
}
async function load() {
  stop();
  frames.value = [];
  throughCamera.value = !!props.mesh;
  error.value = "";
  waitingPoints.value = waitingReference.value = false;
  layerMessage.value = "";
  loading.value = tr("Loading local survey…");
  request = new AbortController();
  const { signal } = request;
  async function read(name: string) {
    const url = new URL(props.base + "/" + name, location.href);
    if (url.origin !== location.origin) throw Error(tr("Only local surveys are supported."));
    const response = await fetch(url, { signal, redirect: "error" });
    if (!response.ok) throw Error(tr("Could not open the local survey."));
    return response;
  }
  let model: T.Group | undefined;
  try {
    const deferred = props.mesh && props.track;
    const [survey, bytes, surfaceBytes] = await Promise.all([
      read(deferred ? "track.json" : "video.json").then(r => r.json() as Promise<Survey>),
      deferred ? undefined : spatialModel(props.base + (props.combined ? "/combined.glb" : "/video.glb"), signal),
      props.mesh ? spatialModel(props.base + "/survey.glb", signal) : undefined,
    ]);
    signal.throwIfAborted();
    if (!survey.frames?.length || !survey.intrinsics?.height) throw Error(tr("No camera path was found."));
    loading.value = tr(surfaceBytes ? "Preparing the survey mesh…" : "Preparing the point cloud…");
    const manager = new T.LoadingManager();
    manager.setURLModifier(url => {
      if (url.startsWith("blob:") || url.startsWith("data:")) return url;
      throw Error(tr("The survey must be self-contained."));
    });
    const loader = new GLTFLoader(manager);
    if (deferred && !survey.layers) throw Error(tr("Camera data is incomplete."));
    model = bytes ? (await loader.parseAsync(bytes, "")).scene : new T.Group();
    const base = props.base;
    const loadLayer = async (name:string) => {
      const bytes = await spatialModel(base + "/" + name, signal);
      signal.throwIfAborted();
      return (await loader.parseAsync(bytes,"")).scene;
    };
    signal.throwIfAborted();
    const surface = surfaceBytes ? (await loader.parseAsync(surfaceBytes, "")).scene : undefined;
    if (surface) model.add(surface);
    signal.throwIfAborted();
    frames.value = survey.frames;
    metric.value = survey.scale === "metric";
    seekReference();
    const next = await buildStage(viewport.value!, model, survey, signal, surface, loadLayer);
    if(signal.aborted) next.dispose(); else stage = next;
    model = undefined;
  } catch (e) {
    if (!signal.aborted) error.value = e instanceof Error ? e.message : tr("Unable to display this survey.");
  } finally {
    if (model) release(model);
    if (!signal.aborted) loading.value = "";
  }
}
onMounted(() => {
  load();
  document.addEventListener("visibilitychange", hidden);
});
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", hidden);
  stop();
});
watch([() => props.base, () => props.combined, () => props.mesh, () => props.track], load);
watch(() => props.primaryFrame, seekReference);
watch([throughCamera, showPoints, showSurfaces, showReference, showMesh, ()=>props.detail], () => stage?.render());
</script>

<template>
  <section class="survey" :aria-label="tr('Video survey')" :aria-busy="!!loading">
    <div class="window">
      <div ref="viewport" class="viewport" :class="{ orbit: !throughCamera }"></div>
      <div v-if="error || loading" class="status" :role="error ? 'alert' : 'status'">
        <Icon :name="error ? 'alert' : 'route'" :size="26"/>
        <span>{{ error || loading }}</span>
        <button v-if="error" type="button" @click="load"><Icon name="refresh" :size="15"/>{{ tr("Retry") }}</button>
        <progress v-else :aria-label="tr('Loading survey')"></progress>
      </div>
      <template v-else>
        <span class="layer-hint" role="status" v-if="waitingReference || waitingPoints || layerMessage">
          {{ waitingReference ? tr("Loading aligned reference…") : waitingPoints ? tr("Loading survey layers…") : layerMessage }}
        </span>
        <div class="cap-top">
          <div class="views">
            <button type="button" :aria-pressed="!throughCamera" @click="throughCamera = false">
              <Icon name="orbit" :size="16"/>{{ tr("Orbit") }}
            </button>
            <button type="button" :aria-pressed="throughCamera" @click="throughCamera = true">
              <Icon name="camera" :size="16"/>{{ tr("Camera") }}
            </button>
            <button type="button" :title="tr('Fit survey')" :aria-label="tr('Fit survey')" @click="resetView">
              <Icon name="focus" :size="17"/>
            </button>
          </div>
          <span class="scale">{{ tr(metric ? "Metric scale" : "Estimated scale") }}</span>
        </div>
        <button type="button" v-if="throughCamera && noGeometry" class="restore"
          @click="restoreLayers">
          <Icon name="eye" :size="16"/>{{ tr("Show survey layers") }}
        </button>
        <div class="pose" v-if="sample.frame">
          <span :class="{ estimated: !sample.frame.pose_source.includes('pnp') && sample.frame.pose_source !== 'anchor' }">
            {{ poseLabel }}
          </span>
          {{ tr("Frame") }} {{ sample.frame.frame_index + 1 }} / {{ frames.length }}
        </div>
      </template>
    </div>
    <div v-if="!error && !loading" class="footer">
      <div class="transport">
        <button type="button" class="play" :disabled="end <= begin" @click="togglePlayback"
          :aria-label="tr(playing ? 'Pause' : 'Play camera path')" :title="tr(playing ? 'Pause' : 'Play camera path')">
          <Icon :name="playing ? 'pause' : 'play'" :size="16"/>
        </button>
        <input type="range" :min="begin" :max="end" step="1" :disabled="end <= begin" :value="time" @input="scrub"
          :style="{ '--pct': progress * 100 + '%' }" :aria-label="tr('Camera path')" :aria-valuetext="timestamp(time)"/>
        <span class="cap-time">{{ timestamp(time) }} <span>/ {{ timestamp(end) }}</span></span>
      </div>
      <div class="layers" :class="{ combined, meshed: mesh }">
        <button type="button" v-if="mesh" :aria-pressed="showMesh" :title="tr('Textured mesh')"
          @click="toggleLayer('mesh')">
          <Icon :name="showMesh ? 'cube' : 'eye-off'" :size="15"/>
          {{ tr("Mesh") }}
        </button>
        <button type="button" :aria-pressed="showPoints && !!pointCount" :disabled="!pointCount"
          @click="showPoints = !showPoints">
          <Icon :name="showPoints && pointCount ? 'eye' : 'eye-off'" :size="15"/>
          {{ tr("Points") }} <span>{{ pointCount.toLocaleString() }}</span>
        </button>
        <button type="button" :aria-pressed="showSurfaces && !!surfaceCount" :disabled="!surfaceCount"
          @click="showSurfaces = !showSurfaces">
          <Icon :name="showSurfaces && surfaceCount ? 'layers' : 'eye-off'" :size="15"/>
          <span class="full">{{ tr(mesh ? "Planes" : "Surface candidates") }}</span>
          <span class="short">{{ tr(mesh ? "Planes" : "Candidates") }}</span> <span>{{ surfaceCount }}</span>
        </button>
        <button type="button" v-if="combined" :aria-pressed="showReference" :title="tr('Aligned reference')"
          @click="toggleLayer('reference')">
          <Icon :name="showReference ? 'image' : 'eye-off'" :size="15"/>
          {{ tr("Reference") }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.survey {
  --amber: #ffd187;
  --teal: #81e0ce;
  --muted: #adbdbe;
  container-type: inline-size;
  border-radius: 14px;
  width: 100%;
  height: clamp(410px, 65vh, 800px);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  color: #edf4f3;
  background: #101719;
  border: 1px solid #314144;
  font: 13px/1.4 var(--font-sans, system-ui, sans-serif);
  font-variant-numeric: tabular-nums;
  color-scheme: dark;
}
.window { flex: 1; min-height: 0; position: relative; background: radial-gradient(ellipse at 50% 45%, #1e3438, #0b1417 88%); }
.viewport, .status { position: absolute; inset: 0; }
.viewport :deep(canvas) { display: block; width: 100%; height: 100%; }
.orbit :deep(canvas) { cursor: grab; }
.orbit :deep(canvas:active) { cursor: grabbing; }
.status, .cap-top, .views, .pose, .footer, .transport, .layers, button { display: flex; align-items: center; }
.status { justify-content: center; flex-direction: column; gap: 12px; padding: 20px; text-align: center; }
.status svg { color: var(--amber); }
.restore { position: absolute; inset: 50% auto auto 50%; transform: translate(-50%, -50%); color: var(--teal); border-color: #426865; }
.status progress { accent-color: var(--teal); width: min(180px, 80%); }
.cap-top { position: absolute; inset: 12px 12px auto; justify-content: space-between; gap: 10px; pointer-events: none; }
.layer-hint {
  position: absolute; bottom: 44px; left: 50%; transform: translateX(-50%);
  background: #0d1519eb; color: #fff; border-radius: 8px; padding: 6px 10px;
  width: max-content; max-width: 90%; font-size: 12px; pointer-events: none;
}
.views, .pose, .scale { background: #0d1519de; border: 1px solid #4251549c; border-radius: 10px; backdrop-filter: blur(8px); }
.views { padding: 3px; gap: 2px; pointer-events: auto; }
button {
  justify-content: center;
  font: inherit;
  font-size: 12px;
  font-weight: 550;
  gap: 6px;
  background: transparent;
  border: 1px solid transparent;
  cursor: pointer;
  color: var(--muted);
  padding: 6px 9px;
  border-radius: 7px;
  min-height: 34px;
  white-space: nowrap;
  touch-action: manipulation;
}
button:hover { color: white; background: #ffffff12; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--amber); outline-offset: 2px; }
button:disabled { opacity: .5; pointer-events: none; }
.views button[aria-pressed=true] { color: var(--teal); background: #23403f; }
.scale, .pose { font-size: 12px; padding: 6px 10px; }
.scale { color: var(--amber); }
.pose { position: absolute; left: 12px; bottom: 12px; color: var(--muted); gap: 9px; pointer-events: none; }
.pose span { color: var(--teal); }
.pose span.estimated { color: var(--amber); }
.footer { padding: 12px 14px; gap: 20px; border-top: 1px solid #293b3e; }
.transport { flex: 1 1 0; min-width: 0; gap: 12px; }
.play { color: #172021; background: var(--amber); border-radius: 50%; width: 36px; height: 36px; flex: none; }
.play:hover { color: #11191b; background: #ffe0a9; }
.cap-time { font-size: 12px; white-space: nowrap; }
.cap-time span, .layers span:last-child { color: var(--muted); }
.layers .short { display: none; }
input[type=range] {
  width: 100%; min-width: 0; margin: 0; height: 36px; border: 0; padding: 0; appearance: none;
  background: linear-gradient(to right, var(--amber) var(--pct), #3d4c4f var(--pct)) center / 100% 4px no-repeat;
  cursor: pointer; accent-color: var(--amber); touch-action: pan-y;
}
input[type=range]::-webkit-slider-thumb { appearance: none; width: 14px; height: 14px; background: var(--amber); border-radius: 50%; }
input[type=range]::-moz-range-thumb { width: 14px; height: 14px; background: var(--amber); border: none; border-radius: 50%; }
.layers { gap: 6px; }
.layers button { border-color: #304144; }
.layers button[aria-pressed=true] { color: var(--teal); background: #162829; border-color: #395855; }
@container (max-width: 920px) {
  .footer:has(.meshed) { padding: 8px 10px; gap: 6px; flex-direction: column; align-items: stretch; }
  .footer:has(.meshed) .transport { flex: auto; }
  .meshed button { flex: 1; min-height: 38px; }
}
@container (max-width: 530px) {
  .meshed { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .meshed:not(.combined) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .meshed span:last-child { display: none; }
}
@container (max-width: 760px) {
  .footer { padding: 8px 10px; gap: 6px; flex-direction: column; align-items: stretch; }
  .transport { flex: auto; gap: 10px; }
  .layers button { flex: 1; min-height: 38px; }
  .cap-top { inset: 8px 8px auto; }
  .views button { padding: 6px; min-height: 37px; }
  .pose { inset: auto auto 8px 8px; }
  .scale, .pose { padding: 5px 8px; font-size: 11px; }
}
@container (max-width: 465px) {
  .combined .full, .combined span:last-child { display: none; }
  .combined .short { display: inline; }
  .combined button { padding-inline: 4px; gap: 4px; }
}
@container (max-width: 345px) {
  .views button:not(:last-child) svg { display: none !important; }
  .layers button { font-size: 11px; gap: 4px; padding: 4px; }
  .cap-top { gap: 3px; }
  .scale { white-space: normal; text-align: center; }
}
</style>
