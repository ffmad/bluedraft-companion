<script setup lang="ts">
// The first orbit is computed on the device. No file is submitted by this
// component. The native pass adds full-resolution depth, profile and materials.
import { ref, onMounted, onBeforeUnmount, watch } from "vue";
import type { Point } from "./captureQuality";
import { tr } from "../i18n";
import previewUrl from "./preview.wasm?url";
import * as T from "three/webgpu";
import { createWebGPU, initWebGPU, GPU_REQUIRED } from "../utils/gpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

type Solver = {
  memory: WebAssembly.Memory;
  reserve_rgba(w: number, h: number): number;
  solve(w: number, h: number, x: number, y: number): number;
};
const gpuUnavailable = ref(false);
const props = defineProps<{ file?: File; focus?: Point; busy: boolean }>();
const emit = defineEmits<{ active: [on: boolean] }>();
const canvas = ref<HTMLCanvasElement>(),
  ready = ref(false),
  show = ref(true);
const scene = new T.Scene(),
  camera = new T.OrthographicCamera();
const key = new T.DirectionalLight(0xfffaef, 1.35);
key.position.set(-1, 3, 5);
scene.add(new T.HemisphereLight(0xe9f3ff, 0xd6c7b3, 2.5), key);
let solver: Promise<Solver | null>, renderer: T.WebGPURenderer | undefined, controls: OrbitControls | undefined;
let mesh: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial> | undefined;
let observer: ResizeObserver | undefined,
  serial = 0,
  span = 1,
  alive = true;
function draw() {
  if (renderer && mesh) renderer.render(scene, camera);
}
function size() {
  const el = canvas.value;
  if (!el || !renderer || !mesh) return;
  const w = el.clientWidth,
    h = el.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  const y = span * Math.max(1, h / w),
    x = (y * w) / h;
  Object.assign(camera, { left: -x, right: x, top: y, bottom: -y, near: 0.001, far: span * 24 });
  camera.updateProjectionMatrix();
  draw();
}
function clearMesh() {
  if (!mesh) return;
  scene.remove(mesh);
  mesh.geometry.dispose();
  mesh.material.map?.dispose();
  mesh.material.dispose();
  mesh = undefined;
}
function render(api: Solver, ptr: number) {
  const memory = api.memory.buffer;
  const [nv, ni, w, h] = new Uint32Array(memory, ptr, 4);
  let pos = ptr + 16;
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.BufferAttribute(new Float32Array(memory, pos, nv * 3).slice(), 3));
  pos += nv * 12;
  geo.setAttribute("normal", new T.BufferAttribute(new Float32Array(memory, pos, nv * 3).slice(), 3));
  pos += nv * 12;
  geo.setAttribute("uv", new T.BufferAttribute(new Float32Array(memory, pos, nv * 2).slice(), 2));
  pos += nv * 8;
  geo.setIndex(new T.BufferAttribute(new Uint32Array(memory, pos, ni).slice(), 1));
  pos += ni * 4;
  geo.computeBoundingBox();
  const b = geo.boundingBox!,
    c = b.getCenter(new T.Vector3()),
    s = b.getSize(new T.Vector3());
  const rgb = new Uint8Array(memory, pos, w * h * 3);
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgba[j] = rgb[i];
    rgba[j + 1] = rgb[i + 1];
    rgba[j + 2] = rgb[i + 2];
    rgba[j + 3] = 255;
  }
  const tex = new T.DataTexture(rgba, w, h);
  tex.colorSpace = T.SRGBColorSpace;
  tex.minFilter = tex.magFilter = T.LinearFilter;
  tex.needsUpdate = true;
  mesh = new T.Mesh(geo, new T.MeshStandardMaterial({ map: tex, roughness: 0.83 }));
  scene.add(mesh);
  span = Math.max(s.y, s.x, s.z) * 0.7;
  camera.position.copy(c).addScaledVector(new T.Vector3(0.31, 0.11, 1), span * 4);
  camera.zoom = 1;
  controls!.target.copy(c);
  controls!.update();
  size();
}
async function build() {
  const id = ++serial;
  ready.value = false;
  show.value = true;
  clearMesh();
  const file = props.file;
  if (!file || !solver || !renderer) return;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    if (id !== serial) {
      bitmap.close();
      return;
    }
    const c = document.createElement("canvas");
    const scale = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height));
    const w = (c.width = Math.round(scale * bitmap.width)),
      h = (c.height = Math.round(scale * bitmap.height));
    const ctx = c.getContext("2d");
    try {
      ctx?.drawImage(bitmap, 0, 0, w, h);
    } finally {
      bitmap.close();
    }
    const api = await solver;
    if (!api || !ctx || id !== serial) return;
    const addr = api.reserve_rgba(w, h);
    if (!addr) return;
    new Uint8Array(api.memory.buffer, addr, w * h * 4).set(ctx.getImageData(0, 0, w, h).data);
    const ptr = api.solve(w, h, props.focus?.[0] ?? NaN, props.focus?.[1] ?? NaN);
    if (!ptr) return;
    render(api, ptr);
    ready.value = true;
  } catch {
    // An unsupported decoder, tiny cutout or absent WebGPU leaves the original
    // image and the full native reconstruction available.
    clearMesh();
  }
}
function keys(ev: KeyboardEvent) {
  if (!["ArrowLeft", "ArrowRight"].includes(ev.key) || !controls) return;
  ev.preventDefault();
  camera.position
    .sub(controls.target)
    .applyAxisAngle(new T.Vector3(0, 1, 0), ev.key === "ArrowLeft" ? -0.22 : 0.22)
    .add(controls.target);
  controls.update();
}
watch(() => [props.file, props.focus?.[0], props.focus?.[1]], build);
watch(
  () => ready.value && show.value,
  (v) => emit("active", v),
);
onMounted(async () => {
  solver = fetch(previewUrl)
    .then((r) => r.arrayBuffer())
    .then((b) => WebAssembly.instantiate(b, {}))
    .then((r) => r.instance.exports as unknown as Solver)
    .catch(() => null);
  if (!canvas.value) return;
  try {
    const device = createWebGPU({ canvas: canvas.value, alpha: true, antialias: true });
    await initWebGPU(device);
    if (!alive || !canvas.value) return device.dispose();
    renderer = device;
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    controls = new OrbitControls(camera, canvas.value);
    controls.enablePan = false;
    controls.minZoom = 0.55;
    controls.maxZoom = 3;
    controls.addEventListener("change", draw);
    observer = new ResizeObserver(size);
    observer.observe(canvas.value);
    if (alive) void build();
  } catch {
    gpuUnavailable.value = true;
    renderer?.dispose();
    renderer = undefined;
  }
});
onBeforeUnmount(() => {
  serial++;
  alive = false;
  observer?.disconnect();
  controls?.dispose();
  clearMesh();
  renderer?.dispose();
  emit("active", false);
});
</script>
<template>
  <canvas
    ref="canvas"
    class="local-orbit"
    :class="{ on: ready && show }"
    :aria-hidden="!ready || !show"
    :aria-label="tr('Shape preview. Drag or use left and right arrows to rotate.')"
    :tabindex="ready && show ? 0 : -1"
    @keydown="keys"
  />
  <p v-if="gpuUnavailable" class="gpu-required" role="status">{{ tr(GPU_REQUIRED) }}</p>
  <div class="draft-controls" v-if="ready">
    <button type="button" :aria-pressed="!show" @click="show = false">{{ tr("Photo") }}</button>
    <button type="button" :aria-pressed="show" @click="show = true">{{ tr("Orbit") }}</button>
  </div>
  <div v-if="ready && show" class="draft-label">
    {{ tr(busy ? "Refining shape and materials…" : "First estimate · Drag to turn") }}
  </div>
</template>
<style scoped>
.local-orbit {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  background: radial-gradient(ellipse at 52% 34%, #3e504e, #142127 78%);
  border-radius: inherit;
  cursor: grab;
  touch-action: none;
  visibility: hidden;
  pointer-events: none;
}
.local-orbit.on {
  visibility: visible;
  pointer-events: auto;
}
.local-orbit:active {
  cursor: grabbing;
}
.draft-controls,
.draft-label {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  font: 600 12px/1.25 system-ui;
  border-radius: 24px;
  display: flex;
  color: #d4e4e2;
  background: #101a20eb;
}
.draft-controls {
  top: 10px;
  gap: 2px;
  padding: 3px;
  border: 1px solid #ffffff26;
}
.draft-controls button {
  border: none;
  background: none;
  color: #e4e8ef;
  border-radius: 20px;
  padding: 8px 15px;
  font: inherit;
  cursor: pointer;
}
.draft-controls button[aria-pressed="true"] {
  background: #d5ece4;
  color: #133531;
}
.draft-label {
  bottom: 9px;
  padding: 6px 12px;
  pointer-events: none;
  font-weight: 500;
}
</style>
