<template>
  <div ref="holder" class="viewport">
    <div v-if="!thumbnail" class="navigator">
      <Dropdown v-if="Dropdown" class="assembly-chooser" icon="layers" :label="tr('Inspect assembly or part')"
        :model-value="scope" @update:model-value="inspect"
        :options="[{value:'',label:tr('Full assembly')+' · '+count+' '+tr('meshes')},
          ...paths.map(value=>({value,label:value.split('__').join(' / ')}))]" />
      <select v-else
        :value="scope"
        :aria-label="tr('Inspect assembly or part')"
        @change="inspect(($event.target as HTMLSelectElement).value)"
      >
        <option value="">{{tr('Full assembly')}} · {{ count }} {{ tr('meshes') }}</option>
        <option v-for="path in paths" :key="path" :value="path">{{ path.split("__").join(" / ") }}</option>
      </select>
      <button v-if="scope" @click="inspect(scope.split('__').slice(0, -1).join('__'))">{{ tr('↑ Up') }}</button>
    </div>
    <div v-if="!thumbnail" class="camera">
      <button @click="fit">{{ tr('Fit') }}</button>
      <label
        >{{ tr('Explode') }} <input :aria-label="tr('Explode')" type="range" v-model.number="spread" min="0" max="100"
      /></label>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
<script setup lang="ts">
import { inject, type Component } from "vue";
// Companion supplies its themed control. Standalone hosts can use the platform picker.
const Dropdown = inject<Component | null>("bluedraft.dropdown", null);
const tr = inject<(value:string)=>string>("bluedraft.translate", value=>value);
import { onMounted, onBeforeUnmount, ref, watch } from "vue";
import {
  Box3,
  PerspectiveCamera,
  Mesh,
  Vector3,
  Scene,
  WebGLRenderer,
  HemisphereLight,
  DirectionalLight,
  Group,
  LoadingManager,
  Texture,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { decode } from "@bluedraft/project-runtime/blueprint.ts";
import {
  createEditorialLightingRig,
  createStudioLightTentEnv,
  prepareShadowReceivers,
  resolveLightingSpec,
  toThreeToneMapping,
  type EditorialLightingHandle,
  type LightingSpec,
} from "@bluedraft/viewer/stageLighting.ts";
const props = defineProps<{ model: string; thumbnail?: boolean; lighting?: LightingSpec | null; units?: string }>();
const emit=defineEmits<{thumbnail:[url:string]}>();
const holder = ref<HTMLElement>(),
  error = ref(""),
  spread = ref(0);
const scope = ref(""),
  count = ref(0),
  paths = ref<string[]>([]);
const camera = new PerspectiveCamera(34, 1, 0.001, 1000),
  scene = new Scene();
let renderer: WebGLRenderer | undefined,
  controls: OrbitControls | undefined,
  resize: ResizeObserver | undefined;
let studioEnv: Texture | undefined;
let defaultLights: Group | undefined;
let editorialHandle: EditorialLightingHandle | undefined;
let root: Group | undefined,
  serial = 0,
  extent = 1;
let parts: Array<{ path: string; mesh: Mesh; initial: Vector3; move: Vector3 }> = [];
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
function draw() {
  renderer?.render(scene, camera);
}
function fit() {
  if (!controls) return;
  const radius = (extent * 2) / Math.min(1, camera.aspect);
  camera.position.copy(center).addScaledVector(new Vector3(1.2, 0.85, 1.5).normalize(), radius);
  camera.near = extent / 1000;
  camera.far = radius * 100;
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.update();
  draw();
}
function explode() {
  for (const { mesh, initial, move } of parts)
    mesh.position.copy(initial).addScaledVector(move, spread.value / 100);
  draw();
}
function inspect(selected: string, keepView = false) {
  if (!root) return;
  const prevExtent = extent;
  const direction = controls ? camera.position.clone().sub(controls.target) : null;
  scope.value = paths.value.includes(selected) ? selected : "";
  const box = new Box3();
  for (const p of parts) {
    p.mesh.position.copy(p.initial);
    p.mesh.visible = !scope.value || p.path === scope.value || p.path.startsWith(scope.value + "__");
  }
  root.updateMatrixWorld(true);
  const visible = parts.filter((p) => p.mesh.visible);
  for (const p of visible) box.expandByObject(p.mesh, true);
  if (box.isEmpty()) return;
  box.getCenter(center);
  extent = Math.max(0.0001, box.getSize(new Vector3()).length());
  for (const p of visible) {
    const offset = new Box3().setFromObject(p.mesh).getCenter(new Vector3()).sub(center).multiplyScalar(0.9);
    const parent = p.mesh.parent!;
    p.move.copy(parent.worldToLocal(offset)).sub(parent.worldToLocal(new Vector3()));
  }
  fit();
  if (keepView && direction && controls) {
    camera.position.copy(center).addScaledVector(direction, extent / prevExtent);
    controls.update();
  }
  explode();
}
async function load(data: string) {
  if (!renderer) return;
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
    if (root) dispose(root);
    root = gltf.scene;
    scene.add(root);
    parts = [];
    const nodes = new Set<string>();
    root.traverse((obj) => {
      if (!(obj instanceof Mesh) || !obj.parent) return;
      const path = obj.name || obj.parent.name || "mesh";
      const chain = path.split("__");
      for (let i = 1; i <= chain.length; i++) nodes.add(chain.slice(0, i).join("__"));
      parts.push({ path, mesh: obj, initial: obj.position.clone(), move: new Vector3() });
    });
    count.value = parts.length;
    paths.value = Array.from(nodes).sort();
    applyPreviewLighting(root);
    inspect(scope.value, !initial);
    if(props.thumbnail) {
      draw();
      emit("thumbnail",renderer.domElement.toDataURL("image/webp",0.9));
    }
  } catch (e: any) {
    error.value = e.message;
  }
}
function applyPreviewLighting(modelRoot: Group) {
  if (!renderer) return;
  editorialHandle?.dispose();
  editorialHandle = undefined;
  const box = new Box3().setFromObject(modelRoot);
  const sz = box.isEmpty() ? new Vector3() : box.getSize(new Vector3());
  const maxDim = Math.max(sz.x, sz.y, sz.z);
  const resolved = resolveLightingSpec(props.lighting, { maxDim });
  const bpToWorld = props.units === "cm" ? 0.01 : props.units === "m" ? 1.0 : 0.001;
  if (resolved.preset === "studio") {
    if (defaultLights) defaultLights.visible = true;
    renderer.toneMapping = toThreeToneMapping(resolved.tone_mapping);
    renderer.toneMappingExposure = resolved.exposure;
    renderer.shadowMap.enabled = false;
    if (studioEnv) scene.environment = studioEnv;
    scene.environmentIntensity = 0.95;
    prepareShadowReceivers(modelRoot, false);
  } else {
    if (defaultLights) defaultLights.visible = false;
    prepareShadowReceivers(modelRoot, resolved.sun.enabled);
    editorialHandle = createEditorialLightingRig(scene, renderer, resolved, box, bpToWorld, () => draw());
  }
}
watch(spread, explode);
watch(() => props.model, load);
watch(() => props.lighting, () => {
  if (root) {
    applyPreviewLighting(root);
    draw();
  }
});
onMounted(() => {
  const el = holder.value!;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.toneMapping = toThreeToneMapping("agx");
    renderer.toneMappingExposure = 1.08;
    el.appendChild(renderer.domElement);
    studioEnv = createStudioLightTentEnv(renderer);
    scene.environment = studioEnv;
    scene.environmentIntensity = 0.95;
    defaultLights = new Group();
    const sun = new DirectionalLight(0xfff1d1, 2.0);
    sun.position.set(3, 7, 4);
    defaultLights.add(sun, new HemisphereLight(0xddefff, 0x8498b8, 1.2));
    scene.add(defaultLights);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.addEventListener("change", draw);
    const size = () => {
      if (!el.clientWidth || !el.clientHeight || !renderer) return;
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      draw();
    };
    resize = new ResizeObserver(size);
    resize.observe(el);
    size();
    void load(props.model);
  } catch {
    error.value = "3D requires WebGL2. Open the drawing for a 2D view.";
  }
});
onBeforeUnmount(() => {
  serial++;
  resize?.disconnect();
  controls?.dispose();
  editorialHandle?.dispose();
  studioEnv?.dispose();
  if (root) dispose(root);
  renderer?.dispose();
});
</script>
<style scoped>
.viewport {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.navigator {
  position: absolute;
  left: 16px;
  top: 15px;
  right: 16px;
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}
.navigator select,
.navigator button {
  pointer-events: auto;
  color: #e7f2f7;
  background: #102331ef;
  border: 1px solid #384d60;
  border-radius: 6px;
  padding: 7px 9px;
  font-size: 12px;
  min-width: 0;
}
.navigator .assembly-chooser,
.navigator select {
  max-width: min(400px, 76%);
}
.camera {
  position: absolute;
  left: 16px;
  bottom: 16px;
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 12px;
  color: #d6e5eb;
}
.camera button,
.camera label {
  display: flex;
  align-items: center;
  gap: 8px;
  color: inherit;
  background: #102331d9;
  border: 1px solid #384d60;
  border-radius: 6px;
  padding: 7px 10px;
  cursor: pointer;
}
input {
  width: 90px;
  accent-color: #6edde0;
}
</style>
