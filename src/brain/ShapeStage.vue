<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as T from "three/webgpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { createWebGPU, initWebGPU, GPU_REQUIRED } from "../utils/gpu";
import { tr } from "../i18n";
import type { Estimate } from "./shapeFit";
const props = defineProps<{ model: Estimate; alternative?: Estimate; surface: boolean; rake: boolean }>();
const emit = defineEmits<{ ready: [] }>();
const canvas = ref<HTMLCanvasElement>();
const views = {
  three: { title: "Three-quarter", theta: 0.65, phi: 1.28 },
  front: { title: "Front", theta: 0, phi: Math.PI / 2 },
  side: { title: "Right", theta: Math.PI / 2, phi: Math.PI / 2 },
  back: { title: "Back", theta: Math.PI, phi: Math.PI / 2 },
  under: { title: "Below", theta: 0.45, phi: 2.68 },
};
type Preset = keyof typeof views;
const backend = ref(""),
  active = ref<Preset | "">("three");
const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 200);
const scene = new T.Scene();
const key = new T.DirectionalLight(0xfff4e3, 2.2),
  rim = new T.DirectionalLight(0xc5e5ff, 1.55);
const fill = new T.HemisphereLight(0xf3fbff, 0x7b7c89, 1.6);
rim.position.set(1, 1.8, -2);
scene.add(fill, key, rim);
let device: T.WebGPURenderer | undefined,
  control: OrbitControls | undefined,
  observer: ResizeObserver | undefined;
let mesh: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial> | undefined, map: T.DataTexture | undefined;
let disposed = false,
  frame = 0,
  fromScript = false,
  first = true,
  span = 1;
function draw() {
  if (device && mesh && !disposed) {
    if (!fromScript) active.value = "";
    device.render(scene, camera);
  }
}
function resize() {
  if (!device || !canvas.value || !mesh) return;
  const { clientWidth: w, clientHeight: h } = canvas.value;
  if (!w || !h) return;
  device.setSize(w, h, false);
  const y = span * Math.max(1, h / w),
    x = (y * w) / h;
  Object.assign(camera, { left: -x, right: x, top: y, bottom: -y, near: 0.001, far: span * 30 });
  camera.updateProjectionMatrix();
  fromScript = true;
  draw();
  fromScript = false;
}
function changeOrientation(theta: number, phi: number) {
  fromScript = true;
  camera.position.setFromSphericalCoords(6 * span, phi, theta);
  camera.lookAt(0, 0, 0);
  control?.update();
  draw();
  fromScript = false;
}
function cancel() {
  cancelAnimationFrame(frame);
}
function orient(id: Preset, animate = true) {
  moveTo(views[id], id, animate);
}
function orientYaw(angle: number) {
  if (!Number.isFinite(angle)) return;
  moveTo({ theta: (angle * Math.PI) / 180, phi: Math.PI / 2 }, "", true);
}
function moveTo(end: { theta: number; phi: number }, id: Preset | "", animate: boolean) {
  cancel();
  active.value = id;
  const cur = new T.Spherical().setFromVector3(camera.position);
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  if (!animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    changeOrientation(end.theta, end.phi);
    return;
  }
  const start = performance.now();
  const d = Math.atan2(Math.sin(end.theta - cur.theta), Math.cos(end.theta - cur.theta));
  function move(now: number) {
    const t = Math.min(1, Math.max(0, (now - start) / 330)),
      s = t * t * (3 - 2 * t);
    changeOrientation(cur.theta + d * s, cur.phi + (end.phi - cur.phi) * s);
    if (t < 1 && !disposed) frame = requestAnimationFrame(move);
  }
  frame = requestAnimationFrame(move);
}
function keys(e: KeyboardEvent) {
  if (!control) return;
  if (e.key === "Home") {
    e.preventDefault();
    orient("three");
    return;
  }
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
  e.preventDefault();
  cancel();
  active.value = "";
  const s = new T.Spherical().setFromVector3(camera.position);
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") s.theta += e.key === "ArrowLeft" ? -0.23 : 0.23;
  else s.phi += e.key === "ArrowUp" ? -0.18 : 0.18;
  changeOrientation(s.theta, T.MathUtils.clamp(s.phi, 0.01, Math.PI - 0.01));
}
function clear() {
  if (mesh) {
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    mesh = undefined;
  }
  map?.dispose();
  map = undefined;
}
function relight() {
  if (!mesh || !map) return;
  if (props.rake) key.position.set(4, 0.55, 0.48);
  else key.position.set(-2.3, 3.2, 3);
  key.intensity = props.rake ? 3.35 : 2.05;
  rim.intensity = props.rake ? 0.95 : 1.5;
  fill.intensity = props.rake ? 0.96 : 1.57;
  const mat = mesh.material;
  mat.color.set(props.surface ? 0xffffff : 0xded9cc);
  mat.map = props.surface ? map : null;
  mat.roughness = props.surface ? 0.9 : 0.66;
  mat.needsUpdate = true;
  fromScript = true;
  draw();
  fromScript = false;
}
function rebuild() {
  if (!device || !control) return;
  cancel();
  clear();
  const { positions, normals, uv, indices, texture } = props.model;
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.BufferAttribute(positions, 3));
  geo.setAttribute("normal", new T.BufferAttribute(normals, 3));
  geo.setAttribute("uv", new T.BufferAttribute(uv, 2));
  geo.setIndex(new T.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  const box = geo.boundingBox!,
    size = box.getSize(new T.Vector3());
  if (props.alternative) {
    const alt = new T.Box3().setFromBufferAttribute(new T.BufferAttribute(props.alternative.positions, 3));
    size.max(alt.getSize(new T.Vector3()));
  }
  // Keep the same object scale and camera across both hypotheses.
  span = Math.max(size.x, size.y, size.z) * 0.73;
  map = new T.DataTexture(texture.rgba, texture.width, texture.height);
  map.colorSpace = T.SRGBColorSpace;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  mesh = new T.Mesh(geo, new T.MeshStandardMaterial());
  mesh.position.copy(box.getCenter(new T.Vector3())).negate();
  scene.add(mesh);
  if (first) orient("three", false);
  else if (active.value) orient(active.value, false);
  else {
    const v = new T.Spherical().setFromVector3(camera.position);
    changeOrientation(v.theta, v.phi);
  }
  relight();
  resize();
  if (first) {
    first = false;
    emit("ready");
  }
}
defineExpose({ orient, orientYaw });
watch([() => props.model, () => props.alternative], rebuild);
watch([() => props.surface, () => props.rake], relight);
function dispose() {
  cancel();
  observer?.disconnect();
  control?.dispose();
  control = undefined;
  clear();
  device?.dispose();
  device = undefined;
}
onBeforeUnmount(() => {
  disposed = true;
  dispose();
});
onMounted(async () => {
  const el = canvas.value;
  if (!el) return;
  try {
    const renderer = createWebGPU({ canvas: el, antialias: true, alpha: true });
    await initWebGPU(renderer);
    if (disposed) {
      renderer.dispose();
      return;
    }
    device = renderer;
    device.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    device.setClearColor(0x000000, 0);
    device.toneMapping = T.NeutralToneMapping;
    device.toneMappingExposure = 0.92;
    control = new OrbitControls(camera, el);
    control.enablePan = false;
    control.minZoom = 0.45;
    control.maxZoom = 5;
    control.addEventListener("change", draw);
    control.addEventListener("start", cancel);
    observer = new ResizeObserver(resize);
    observer.observe(el);
    backend.value = "WebGPU";
    await nextTick();
    if (!disposed) rebuild();
  } catch {
    dispose();
    backend.value = "unavailable";
  }
});
</script>
<template>
  <div class="shape-stage" :data-backend="backend">
    <canvas
      ref="canvas"
      tabindex="0"
      @keydown="keys"
      :aria-label="tr('Rotate with arrow keys or drag. Home resets the camera.')"
    />
    <div v-if="backend === 'WebGPU'" class="ss-views" role="group" :aria-label="tr('Camera angle')">
      <button
        type="button"
        v-for="(v, id) of views"
        :key="id"
        :aria-pressed="active === id"
        @click="orient(id)"
      >
        {{ tr(v.title) }}
      </button>
    </div>
    <p role="status" v-else>{{ tr(backend ? GPU_REQUIRED : "Preparing WebGPU…") }}</p>
  </div>
</template>
<style scoped>
.shape-stage {
  position: relative;
  isolation: isolate;
  min-height: 300px;
  height: 100%;
  color: #ecf4ff;
  background: radial-gradient(ellipse at 45% 30%, #3c4c5a, #222d38 58%, #151d25);
  overflow: hidden;
}
.shape-stage canvas {
  display: block;
  width: 100%;
  height: 100%;
  position: absolute;
  inset: 0;
  cursor: grab;
  touch-action: none;
}
.shape-stage canvas:active {
  cursor: grabbing;
}
.shape-stage canvas:focus-visible {
  outline-offset: -4px;
  outline: 2px solid #81d4f2;
}
.shape-stage p {
  max-width: 360px;
  position: absolute;
  inset: 40% 12% auto;
  margin: auto;
  line-height: 1.5;
  font-size: 14px;
}
.ss-views {
  display: flex;
  max-width: calc(100% - 18px);
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 3px;
  padding: 4px;
  position: absolute;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  background: #081521d6;
  border: 1px solid #ffffff1c;
  border-radius: 14px;
}
.ss-views button {
  border: 0;
  border-radius: 10px;
  min-height: 34px;
  cursor: pointer;
  color: #c7d4de;
  background: transparent;
  font-size: 12px;
  font-weight: 600;
  padding: 4px clamp(7px, 1cqw, 14px);
}
.ss-views button:hover {
  background: #ffffff18;
}
.ss-views button[aria-pressed="true"] {
  background: #e8f2ff;
  color: #173349;
}
@media (max-width: 450px) {
  .ss-views button {
    font-size: 11px;
    padding: 3px 6px;
  }
  .ss-views {
    bottom: 7px;
    gap: 0;
    max-width: calc(100% - 8px);
  }
}
</style>
