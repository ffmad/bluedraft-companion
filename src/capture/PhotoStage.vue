<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { FinishLibrary } from "../shaders/finish.ts";
import { float, materialColor, materialRoughness } from "three/tsl";
import { normalizeShaders, type Settings } from "../../packages/design-brain/shaders.mjs";
import ShaderLab from "../shaders/ShaderLab.vue";
import * as T from "three/webgpu";
import { createWebGPU, initWebGPU, GPU_REQUIRED } from "../utils/gpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { spatialModel } from "./spatialModel";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import Icon from "../components/StudioIcon.vue";
import { tr } from "../i18n";
import type { Photo } from "./captureTypes";
const props = defineProps<{
  thickness?: number;
  base: string;
  photo?: Photo;
  mode: "room" | "object" | "object-video";
  previewDirection?: [number, number, number];
  suggestedDirection?: [number, number, number];
  source?: string;
}>();
const mount = ref<HTMLDivElement>(),
  ready = ref(false),
  wire = ref(false),
  moving = ref(false),
  compare = ref(false);
const yaw = ref(0),
  scale = ref(1),
  edit = ref(false),
  present = ref(false),
  saved = ref(false),
  exporting = ref(false),
  error = ref("");
const support = ref(false);
const suggested = ref(false);
let cameraFrame = 0;
function stopTransition() {
  if (cameraFrame) cancelAnimationFrame(cameraFrame);
  cameraFrame = 0;
  suggested.value = false;
}
const checking = ref(false), noCoverage = ref(false);
let scan: T.Mesh | undefined, overlay: T.Mesh | undefined;
let surface: T.MeshStandardMaterial | undefined;
let evidence: T.MeshBasicMaterial | undefined;
let preview:T.MeshStandardNodeMaterial | undefined;
const shaders = new FinishLibrary();
const labOpen = ref(false);
const settings = ref(normalizeShaders());
const lookStatus=ref("Automatic");
let lookRevision="", saving=false, queued=false;
async function readCaptureLook() {
  try {
    const r=await fetch(props.base+"/look",{signal:abort.signal,redirect:"error"});
    if(!r.ok) throw Error();
    const info=await r.json();
    lookRevision=info.lookRevision;
    settings.value=normalizeShaders(info.look);
    lookStatus.value=info.lookError || (info.look?"Saved with capture":"Automatic · changes save with capture");
  } catch { lookStatus.value="Preview only · could not read saved look"; }
}
async function writeCaptureLook() {
  if(!lookRevision) return;
  queued=true;
  if(saving)return;
  saving=true;
  try {
    while(queued){
      queued=false;
      lookStatus.value="Saving…";
      const r=await fetch(props.base+"/look",{method:"PUT",redirect:"error",keepalive:true,
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({revision:lookRevision,look:{version:1,...settings.value}})
      });
      if(!r.ok) throw Error();
      lookRevision=(await r.json()).lookRevision;
      lookStatus.value="Saved with capture";
    }
  } catch { lookStatus.value="Could not save · reload the capture"; }
  finally { saving=false; }
}
function tune(value:Settings) {
  settings.value = value;
  shaders.apply(value);
  draw();
}
// Each chart records which camera actually supplied its colour. Geometry
// depth is still inferred, including for front-projected pixels.
watch(support, (on) => {
  if (scan && overlay) {
    scan.visible = !on;
    overlay.visible = on;
    draw();
    return;
  }
  if (!subject || !surface) return;
  if (on && !evidence) {
    const uv = subject.geometry.getAttribute("uv");
    const end = surface.userData.frontEnd ?? 0.5;
    const side = surface.userData.sideStart ?? 1;
    const colours = new Float32Array(uv.count * 3);
    const observed = new T.Color(0x58cdb4),
      inferred = new T.Color(0xf6b451);
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      (u < end || u >= side ? observed : inferred).toArray(colours, 3 * i);
    }
    subject.geometry.setAttribute("color", new T.BufferAttribute(colours, 3));
    evidence = new T.MeshBasicMaterial({ vertexColors: true });
  }
  subject.material = on ? evidence! : preview ?? surface;
  subject.material.wireframe = wire.value;
  draw();
});
const objectVideo = props.mode === "object-video";
let nativeObject: ArrayBuffer | undefined;
// Fetch one bit per face on demand. Never infer support from texture colour,
// remove shared vertices from the source or export the diagnostic geometry.
async function toggleCoverage() {
  if (!objectVideo || overlay) {
    support.value = !support.value;
    return;
  }
  if (checking.value || !nativeObject) return;
  checking.value = true;
  try {
    if (!scan?.parent || Array.isArray(scan.material)) throw Error();
    const original = scan.geometry;
    const count = (original.index?.count ?? original.getAttribute("position").count) / 3;
    if (!Number.isSafeInteger(count) || count < 1) throw Error();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", nativeObject));
    const response = await fetch(props.base + "/coverage", {
      cache: "no-store", redirect: "error", signal: abort.signal,
      headers: {
        "X-Capture-SHA256": Array.from(digest, b => b.toString(16).padStart(2, "0")).join(""),
        "X-Capture-Triangles": String(count),
      },
    });
    if (response.status !== 200 || response.headers.get("content-type") !== "application/octet-stream") throw Error();
    const bits = new Uint8Array(await response.arrayBuffer());
    if (bits.length !== Math.ceil(count / 8) || abort.signal.aborted) throw Error();
    const geometry = original.index ? original.toNonIndexed() : original.clone();
    const colors = new Float32Array(9 * count);
    const observed = new T.Color(0x58cdb4), missing = new T.Color(0xf6b451);
    for (let i = 0; i < count; i++) {
      const color = (bits[i >> 3] & (1 << (i & 7))) ? observed : missing;
      for (let j = 0; j < 3; j++) color.toArray(colors, 9 * i + 3 * j);
    }
    geometry.setAttribute("color", new T.BufferAttribute(colors, 3));
    overlay = new T.Mesh(geometry, new T.MeshStandardMaterial({
      vertexColors: true, roughness: 1, side: scan.material.side, wireframe: wire.value,
    }));
    overlay.matrixAutoUpdate = false;
    overlay.matrix.copy(scan.matrix);
    overlay.visible = false;
    scan.parent.add(overlay);
    support.value = true;
  } catch {
    if (!abort.signal.aborted) noCoverage.value = true;
  } finally {
    checking.value = false;
  }
}
const room = props.mode === "room" ? props.photo?.room : undefined;
const canPlace = room && !!props.photo?.object;
const key = "bd:pose:" + props.base;
const animate = inject<(id: string, name: string, data: string,bp?:unknown,take?:unknown,look?:Settings) => void>("bluedraft.animate");
const camera = new T.PerspectiveCamera(),
  scene = new T.Scene(),
  world = new T.Group();
const light = new T.DirectionalLight(0xfff5dd, 1.4);
light.position.set(3, 5, 5);
scene.add(world, light, new T.HemisphereLight(0xffffff, 0xf3ede3, 2.24));
let renderer: T.WebGPURenderer | undefined, controls: OrbitControls | undefined, resize: ResizeObserver | undefined;
let subject: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial | T.MeshBasicMaterial | T.MeshStandardNodeMaterial> | undefined, background: T.Object3D | undefined;
let width = props.photo?.object?.width || 1;
const initial = new T.Vector3(),
  abort = new AbortController();
// The solver sends a Y-up viewing direction only. Fit our own viewport,
// including portrait and off-axis views, without sending camera records.
function frameScan(center: T.Vector3, size: T.Vector3) {
  const view = suggested.value ? props.suggestedDirection : props.previewDirection;
  const dir = new T.Vector3(0.75, 0.45, 1);
  if (Array.isArray(view) && view.length === 3 && view.every(Number.isFinite)) {
    const length = Math.hypot(...view);
    if (Number.isFinite(length) && length > 1e-8) dir.fromArray(view).divideScalar(length);
  }
  if (!dir.x && !dir.z) dir.z = 1e-5;
  dir.normalize();
  const right = new T.Vector3().crossVectors(camera.up, dir).normalize();
  const up = new T.Vector3().crossVectors(dir, right);
  const p = new T.Vector3();
  const focal = 1 / Math.tan(T.MathUtils.degToRad(camera.fov / 2));
  // Leave room above and below for the inspection tools and legend.
  const height = mount.value?.clientHeight || 600;
  const fy = focal / Math.max(0.5, Math.min(0.8, 1 - 120 / height));
  const fx = focal / (0.8 * camera.aspect);
  let distance = 0;
  if (scan) {
    const positions = scan.geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++) {
      p.fromBufferAttribute(positions, i).applyMatrix4(scan.matrixWorld).sub(center);
      const extent = Math.max(Math.abs(p.dot(up)) * fy, Math.abs(p.dot(right)) * fx);
      distance = Math.max(distance, p.dot(dir) + extent);
    }
  }
  if (!distance) distance = size.length() * 0.5 * (1 + Math.max(fx, fy));
  camera.position.copy(center).addScaledVector(dir, distance);
  return distance;
}
// Rotate around the reconstruction in Y-up coordinates. Keep the solver
// output, any coverage overlay and the GLB export completely independent.
function nextAngle() {
  if (!controls || !objectVideo || !props.suggestedDirection) return;
  const show = !suggested.value;
  stopTransition();
  const start = new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  const pivot = controls.target.clone();
  suggested.value = show;
  labOpen.value = false;
  const box = new T.Box3().setFromObject(world);
  const end = box.getCenter(new T.Vector3());
  const distance = frameScan(end, box.getSize(new T.Vector3()));
  controls.minDistance = distance * 0.14;
  controls.maxDistance = distance * 4;
  const dest = new T.Spherical().setFromVector3(camera.position.clone().sub(end));
  const angle = dest.theta - start.theta;
  const sweep = Math.atan2(Math.sin(angle), Math.cos(angle));
  const time = performance.now();
  const immediate = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const step = (now: number) => {
    if (!controls || abort.signal.aborted) return;
    const s = immediate ? 1 : T.MathUtils.clamp((now - time) / 560, 0, 1);
    const t = s * s * (3 - 2 * s);
    const radius = T.MathUtils.lerp(start.radius, dest.radius, t) * (1 + 0.13 * Math.sin(t * Math.PI));
    controls.target.lerpVectors(pivot, end, t);
    camera.position.setFromSphericalCoords(radius, T.MathUtils.lerp(start.phi, dest.phi, t),
      start.theta + sweep * t).add(controls.target);
    controls.update();
    cameraFrame = s < 1 ? requestAnimationFrame(step) : 0;
  };
  step(time);
}
const recenter = () => {
  stopTransition();
  if (!controls) return;
  camera.up.set(0, 1, 0);
  if (room) {
    const z = room.center_depth;
    camera.position.set(0, 0, 0);
    camera.near = z * 0.001;
    camera.far = z * 100;
    camera.fov = T.MathUtils.radToDeg(
      2 * Math.atan(Math.tan(T.MathUtils.degToRad(room.vfov) * 0.5) * Math.max(1, room.aspect / camera.aspect)),
    );
    controls.target.set(0, 0, -z);
    controls.minDistance = z * 0.006;
    controls.maxDistance = z * 3;
    controls.minAzimuthAngle = -0.65;
    controls.maxAzimuthAngle = 0.65;
    controls.minPolarAngle = 0.99;
    controls.maxPolarAngle = 2.15;
  } else {
    const box = new T.Box3().setFromObject(world),
      c = box.getCenter(new T.Vector3()),
      s = box.getSize(new T.Vector3());
    const size = Math.max(s.y + 0.06 * s.z, (s.x + 0.22 * s.z) / camera.aspect) * 1.32;
    camera.fov = 32;
    camera.near = size * 0.002;
    camera.far = size * 150;
    const distance = objectVideo ? frameScan(c, s)
      : (size * 0.5) / Math.tan(T.MathUtils.degToRad(camera.fov / 2)) + s.z * 0.31;
    if (!objectVideo) camera.position.copy(c).add(new T.Vector3(0.27, 0.085, 1).normalize().multiplyScalar(distance));
    controls.target.copy(c);
    controls.minDistance = distance * 0.14;
    controls.maxDistance = distance * 4;
  }
  camera.updateProjectionMatrix();
  controls.update();
  draw();
};
function frameSubject() {
  if (!subject || !controls) return;
  const box = new T.Box3().setFromObject(subject),
    s = box.getSize(new T.Vector3());
  box.getCenter(controls.target);
  const needed =
    (0.78 * Math.max(s.y, s.x / camera.aspect)) / Math.tan(T.MathUtils.degToRad(camera.fov / 2)) + 0.55 * s.z;
  camera.position.copy(controls.target).add(new T.Vector3(0.11, 0.06, 1).multiplyScalar(needed));
  controls.update();
  draw();
}
function draw() {
  renderer?.render(scene, camera);
}
function updatePose() {
  if (!subject) return;
  subject.visible = present.value;
  subject.rotation.y = T.MathUtils.degToRad(yaw.value);
  subject.scale.setScalar(scale.value * width);
  subject.scale.z *= (props.thickness || 1) / (props.photo?.thickness || 1);
  subject.updateMatrixWorld(true);
  draw();
}
watch(() => props.thickness, updatePose);
watch([scale, yaw], () => {
  saved.value = false;
  updatePose();
});
watch(wire, () => {
  world.traverse((node) => {
    if (node instanceof T.Mesh) node.material.wireframe = wire.value;
  });
  draw();
});
function remember() {
  if (!subject) return;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ position: subject.position.toArray(), yaw: yaw.value, scale: scale.value, width }),
    );
    saved.value = true;
  } catch {
    error.value = "Local storage is unavailable. Download the edited GLB instead.";
  }
}
function reset() {
  moving.value = false;
  saved.value = false;
  scale.value = 1;
  yaw.value = 0;
  try {
    localStorage.removeItem(key);
  } catch {}
  if (subject) {
    present.value = !!props.photo?.match?.accepted;
    subject.position.copy(initial);
    width = props.photo?.placed_width || props.photo?.object?.width || 1;
  }
  updatePose();
  recenter();
}
function place(e: PointerEvent) {
  if (!moving.value || !renderer || !subject || !background || !room) return;
  const rect = renderer.domElement.getBoundingClientRect(),
    ray = new T.Raycaster();
  ray.setFromCamera(
    new T.Vector2((2 * (e.clientX - rect.left)) / rect.width - 1, 1 - (2 * (e.clientY - rect.top)) / rect.height),
    camera,
  );
  const hit = ray.intersectObject(background, true)[0];
  if (!hit) return;
  if (!present.value) width = Math.min(hit.distance * 0.1, room.center_depth * 0.15);
  subject.position.copy(hit.point).addScaledVector(ray.ray.direction, -width * scale.value * 0.39);
  present.value = true;
  moving.value = false;
  edit.value = true;
  saved.value = false;
  updatePose();
}
watch(moving, (v) => {
  if (controls) controls.enabled = !v;
});
const fileName = computed(() => (room ? "scene.glb" : "object.glb"));
async function exportBlob() {
  // A scan may have several primitives, vertex colours and no photo charts.
  // It has no placement edits here, so preserve the original GLB exactly.
  if (nativeObject) return new Blob([nativeObject], { type: "model/gltf-binary" });
  const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");
  const copy = world.clone(true);
  copy.traverse((node) => {
    if (node instanceof T.Mesh) {
      if (node.name === "Subject" && surface) {
        if (node.geometry.getAttribute("color")) {
          node.geometry = node.geometry.clone();
          node.geometry.deleteAttribute("color");
        }
        node.material = surface.clone();
        node.material.wireframe = false;
        return;
      }
      node.material = new T.MeshStandardMaterial({
        map: node.material.map,
        roughness: 0.92,
        metalness: 0,
        side: node.material.side,
      });
    }
  });
  const bytes = (await new GLTFExporter().parseAsync(copy, { binary: true, onlyVisible: true })) as ArrayBuffer;
  return new Blob([bytes], { type: "model/gltf-binary" });
}
async function exportModel(toStudio: boolean) {
  if (exporting.value) return;
  exporting.value = true;
  error.value = "";
  try {
    const blob = await exportBlob();
    if (toStudio && animate) {
      const data = await new Promise<string>((ok, fail) => {
        const f = new FileReader();
        f.onload = () => ok(String(f.result).split(",")[1]);
        f.onerror = fail;
        f.readAsDataURL(blob);
      });
      animate(
        "capture-" + props.base.split("/").pop() + "-" + props.mode,
        room ? "Captured scene" : "Captured object",
        data, undefined, undefined, normalizeShaders(settings.value),
      );
    } else {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = objectVideo ? fileName.value : "edited-" + fileName.value;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
  } catch {
    error.value = "Could not export changes. The source model is still available.";
  } finally {
    exporting.value = false;
  }
}
function release(root: T.Object3D) {
  root.traverse((n) => {
    if (n instanceof T.Mesh) {
      n.geometry.dispose();
      n.material.map?.dispose();
      n.material.roughnessMap?.dispose();
      n.material.normalMap?.dispose();
      n.material.dispose();
    }
  });
}
onMounted(async () => {
  try {
    const lookReady = objectVideo ? undefined : readCaptureLook();
    const el = mount.value!;
    const device = createWebGPU({ antialias: true, alpha: true });
    await initWebGPU(device);
    if (abort.signal.aborted) return device.dispose();
    renderer = device;
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.outputColorSpace = T.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.addEventListener("change", draw);
    controls.addEventListener("start", stopTransition);
    controls.enableDamping = false;
    renderer.domElement.addEventListener("pointerdown", place);
    const loader = new GLTFLoader();
    async function load(file: string) {
      const bytes = await spatialModel(props.base + "/" + file, abort.signal);
      const model = (await loader.parseAsync(bytes, "")).scene;
      if (abort.signal.aborted) {
        release(model);
        return;
      }
      if (objectVideo) {
        nativeObject = bytes;
        // The native v1 sidecar follows one static primitive in GLB order.
        const meshes: T.Mesh[] = [];
        model.traverse(n => { if (n instanceof T.Mesh) meshes.push(n); });
        if (meshes.length === 1 && meshes[0].type === "Mesh") scan = meshes[0];
        world.add(model);
        return;
      }
      model.traverse((n) => {
        if (!(n instanceof T.Mesh)) return;
        if (n.name === "Subject") {
          subject = n;
          const pbr = surface = n.material as T.MeshStandardMaterial;
          if (pbr.map && pbr.roughnessMap && pbr.userData.roughness === "inferred") {
            const m = new T.MeshStandardNodeMaterial({
              map:pbr.map, color:pbr.color, metalness:pbr.metalness, metalnessMap:pbr.metalnessMap,
              roughness:pbr.roughness, roughnessMap:pbr.roughnessMap,
              normalMap:pbr.normalMap, side:pbr.side
            });
            m.colorNode = materialColor.rgb;
            m.roughnessNode = materialRoughness;
            shaders.attach(n,pbr,m,float(1));
            preview = m;
            n.material = m;
          }
        } else if (room) {
          background = n;
          const mat = n.material;
          n.material = new T.MeshBasicMaterial({ map: mat.map, side: T.DoubleSide });
          mat.dispose();
        }
      });
      world.add(model);
    }
    await Promise.all([load(fileName.value),lookReady]);
    if (!abort.signal.aborted && canPlace && !subject) await load("object.glb");
    if (abort.signal.aborted) return;
    shaders.apply(settings.value);
    if (subject) {
      initial.copy(subject.position);
      width = subject.scale.x;
      present.value = !room || !!props.photo?.match?.accepted;
      if (room) {
        try {
          const data = JSON.parse(localStorage.getItem(key) || "null");
          if (
            data &&
            data.position?.length === 3 &&
            [...data.position, data.width, data.scale, data.yaw].every(Number.isFinite) &&
            data.width > 0
          ) {
            width = data.width;
            present.value = true;
            subject.position.fromArray(data.position);
            scale.value = data.scale;
            yaw.value = data.yaw;
            saved.value = true;
          }
        } catch {}
      }
    }
    updatePose();
    const layout = () => {
      const { clientWidth: w, clientHeight: h } = el;
      if (!renderer || !w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      recenter();
    };
    resize = new ResizeObserver(layout);
    resize.observe(el);
    layout();
    ready.value = true;
  } catch {
    if (!abort.signal.aborted) error.value = "3D preview unavailable. Use a browser with WebGPU over HTTPS or download the model.";
  }
});
onBeforeUnmount(() => {
  stopTransition();
  abort.abort();
  resize?.disconnect();
  controls?.dispose();
  renderer?.domElement.removeEventListener("pointerdown", place);
  if (subject && surface) subject.material = surface;
  evidence?.dispose();
  preview?.dispose();
  release(world);
  renderer?.dispose();
  renderer = undefined;
});
</script>
<template>
  <div class="photo-stage" :data-backend="ready ? 'WebGPU' : undefined">
    <div class="area" :class="{ placing: moving }">
      <div class="mount" ref="mount"></div>
      <img v-if="compare" :src="base + '/' + source" alt="Source view" />
      <div class="cap-top">
        <span class="status"
          ><i></i
          >{{
            compare ? tr("Source") : moving ? tr("Tap a surface") : room ? tr("Camera view") : tr("Object")
          }}</span
        >
        <div class="tools">
          <button v-if="ready && shaders.plan.length && !support && !compare && !wire"
            aria-label="Shader lab" title="Shader lab" :aria-expanded="labOpen" :aria-pressed="labOpen" @click="labOpen = !labOpen">
            <Icon name="sliders"/>
          </button>
          <button
            v-if="!compare && !room && (objectVideo || photo?.object?.fit)"
            :disabled="!ready || checking || noCoverage"
            :aria-pressed="support"
            :aria-label="tr('Photo coverage')"
            :title="tr('Photo coverage')"
            @click="toggleCoverage"
          >
            <Icon name="aperture" /><span v-if="objectVideo">{{ tr("Photo coverage") }}</span>
          </button>
          <button
            v-if="!compare"
            :title="tr('Wireframe')"
            :aria-label="tr('Wireframe')"
            :aria-pressed="wire"
            @click="wire = !wire"
          >
            <Icon name="grid" />
          </button>
          <button
            v-if="source"
            :title="tr('Compare with photo')"
            :aria-label="tr('Compare with photo')"
            :aria-pressed="compare"
            @click="compare = !compare"
          >
            <Icon name="compare" />
          </button>
          <button
            :title="tr('Reset camera')"
            :aria-label="tr('Reset camera')"
            @click="
              compare = false;
              recenter();
            "
          >
            <Icon name="focus" />
          </button>
        </div>
      </div>
      <div v-if="!ready || error" class="message">{{ error || tr("Opening geometry…") }}</div>
      <div class="cap-bottom" v-else-if="!compare">
        <template v-if="canPlace">
          <button v-if="present" @click="frameSubject"><Icon name="focus" />{{ tr("Find object") }}</button>
          <button :aria-pressed="moving" @click="moving = !moving">
            <Icon name="pin" />{{ moving ? tr("Cancel") : present ? tr("Move") : tr("Place object") }}
          </button>
          <button v-if="present" :aria-pressed="edit" @click="edit = !edit">
            <Icon name="sliders" />{{ tr("Adjust") }}
          </button>
        </template>
        <span v-else-if="checking" role="status">{{ tr("Checking photo coverage…") }}</span>
        <span v-else-if="noCoverage" role="status">{{ tr("Photo coverage data unavailable for this mesh.") }}</span>
        <span v-else-if="support" class="coverage-key" role="status"><i></i>{{ tr("Photo") }}<i></i>{{ tr(objectVideo ? "No photo" : "Inferred") }}</span>
        <span v-else-if="!objectVideo || !suggestedDirection">{{ tr("Drag to orbit · Pinch to zoom") }}</span>
        <button v-if="objectVideo && suggestedDirection" class="target-angle" :aria-pressed="suggested"
          :title="tr('Preview a camera angle for missing surfaces')" @click="nextAngle">
          <Icon name="orbit" :size="16" />{{ tr(suggested ? "Original angle" : "Next angle") }}
        </button>
      </div>
      <div class="capture-shaders" v-if="ready && labOpen && !support && !compare && !wire">
        <ShaderLab closable :plan="shaders.plan" :settings :status="lookStatus" @change="tune" @commit="writeCaptureLook" @close="labOpen=false"/>
        <small>The GLB keeps its original material and coverage.</small>
      </div>
    </div>
    <div v-if="canPlace && edit && present" class="editor">
      <label>{{ tr("Turn") }} <input type="range" min="-180" max="180" v-model.number="yaw" /> {{ yaw }}°</label>
      <label
        >{{ tr("Size") }} <input type="range" min=".25" max="4" step=".05" v-model.number="scale" />
        {{ scale.toFixed(2) }}×</label
      >
      <button @click="reset">{{ tr("Reset") }}</button
      ><button class="strong" @click="remember">
        {{ saved ? tr("Saved locally") : tr("Save position") }}
      </button>
    </div>
    <div class="cap-foot">
      <button :disabled="!ready || exporting" @click="exportModel(false)">
        <Icon name="download" />{{ tr("Export GLB") }}
      </button>
      <button v-if="animate" class="strong" :disabled="!ready || exporting" @click="exportModel(true)">
        <Icon name="scene" />{{ tr("Open in Scenes") }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.target-angle:not([aria-pressed="true"]) {
  color: #a2f2df;
  border-color: #8ef0da68;
}
@media (max-width: 520px) {
  .cap-bottom .coverage-key, .cap-bottom .target-angle {
    padding: 7px 8px;
    gap: 5px;
    font-size: 11px;
    min-height: 41px;
  }
}
.coverage-key i {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #58cdb4;
}
.coverage-key i + i {
  margin-left: 8px;
  background: #f6b451;
}
.capture-shaders {
  position:absolute;
  z-index:4;
  top:62px;
  right:14px;
  width:min(276px,calc(100% - 28px));
  box-sizing:border-box;
  max-height:calc(100% - 80px);
  background:#101b25f5;
  backdrop-filter:blur(19px);
  color:#a8bac9;
  padding:14px;
  border:1px solid #c5dafa33;
  border-radius:16px;
  box-shadow:0 16px 55px #0005;
  overflow:auto;
  overscroll-behavior:contain;
}
@media (max-width:650px){
  .capture-shaders {top:auto;bottom:10px;max-height:54%;width:calc(100% - 20px);right:10px;}
  .cap-top .status {display:none}
  .cap-top .tools {margin-left:auto}
}
.capture-shaders>small{display:block;margin-top:9px}
.photo-stage {
  min-width: 0;
  color: #e7eeeb;
}
.area {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-radius: 17px;
  border: 1px solid #364245;
  height: clamp(420px, 64vh, 800px);
  background: radial-gradient(ellipse at 50% 45%, #314145 0%, #1c272c 57%, #11181d);
}
.mount,
.area img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.mount :deep(canvas) {
  width: 100%;
  height: 100%;
  display: block;
}
.area img {
  background: #11181d;
}
.placing :deep(canvas) {
  cursor: crosshair;
}
.cap-top,
.cap-bottom,
.cap-foot,
.editor,
.tools,
.status,
.editor label {
  display: flex;
  align-items: center;
  gap: 7px;
}
.cap-top,
.cap-bottom {
  position: absolute;
  left: 14px;
  right: 14px;
  pointer-events: none;
}
.cap-top {
  top: 14px;
  justify-content: space-between;
}
.cap-bottom {
  bottom: 14px;
  justify-content: center;
  flex-wrap: wrap;
}
button,
.status,
.cap-bottom > span {
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid #ffffff20;
  border-radius: 10px;
  padding: 9px 12px;
  background: #10191fdf;
  color: #f3f6f7;
  display: inline-flex;
  gap: 7px;
  align-items: center;
  min-height: 38px;
  backdrop-filter: blur(16px);
}
button {
  cursor: pointer;
  pointer-events: auto;
}
button:hover {
  border-color: #7d9d99;
}
button:disabled {
  opacity: 0.5;
}
button[aria-pressed="true"],
button.strong {
  background: #f6ca75;
  color: #221a0e;
}
.tools button {
  padding: 9px;
}
.status i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #66e1b3;
}
.cap-foot,
.editor {
  flex-wrap: wrap;
  margin-top: 10px;
  justify-content: flex-end;
  gap: 8px;
}
.editor label {
  font-size: 12px;
  flex: 1;
  white-space: nowrap;
}
.editor input {
  width: 84px;
  accent-color: #7bd6c6;
}
.editor {
  padding: 10px 12px;
  background: #19262c;
  border-radius: 11px;
}
.message {
  position: absolute;
  top: 42%;
  width: 100%;
  text-align: center;
  font-size: 13px;
  color: #ddd;
}
@media (max-width: 650px) {
  .area {
    height: clamp(340px, 57vh, 560px);
  }
  .cap-bottom {
    left: 4px;
    right: 4px;
    gap: 4px;
  }
  .cap-bottom button {
    padding: 8px;
    min-height: 42px;
  }
  .cap-foot {
    justify-content: space-between;
  }
}
</style>
