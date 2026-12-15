// Render actual builds for decisions and exports. Catalog hero cards can be
// concept references shared by multiple iterations, so cannot stand in for
// visual evidence. No GLB is changed, uploaded, or saved while comparing.
import {
  AgXToneMapping,
  Box3,
  Color,
  DirectionalLight,
  HemisphereLight,
  LoadingManager,
  Mesh,
  OrthographicCamera,
  PMREMGenerator,
  Scene,
  Texture,
  Vector3,
  WebGPURenderer,
  type Object3D,
} from "three/webgpu";
import { createWebGPU, initWebGPU } from "./gpu";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { ProjectSummary as Build } from "../types";

const angles = { Studio: [1.15, 0.72, 1.4], Front: [0, 0, 1], Side: [1, 0, 0], Top: [0, 1, 0] };
export type Angle = keyof typeof angles;
function release(root: Object3D) {
  const maps = new Set<Texture>();
  root.traverse((obj) => {
    if (!(obj instanceof Mesh)) return;
    obj.geometry.dispose();
    for (const mat of [obj.material].flat()) {
      for (const v of Object.values(mat)) if (v instanceof Texture) maps.add(v);
      mat.dispose();
    }
  });
  for (const map of maps) {
    map.dispose();
    if (typeof ImageBitmap !== "undefined" && map.image instanceof ImageBitmap) map.image.close();
  }
}

async function model(p: Build, signal: AbortSignal) {
  const url = new URL(p.primaryGlbUrl || "", location.origin);
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/file/")) throw Error("No local model");
  url.searchParams.set("t", String(p.primaryGlbMtimeMs || 0));
  const res = await fetch(url, { signal, redirect: "error" });
  if (!res.ok) throw Error("Model unavailable");
  const manager = new LoadingManager();
  manager.setURLModifier((u) => {
    if (!/^(blob:|data:)/.test(u)) throw Error("External model assets are disabled");
    return u;
  });
  const gltf = await new GLTFLoader(manager).parseAsync(await res.arrayBuffer(), "");
  return gltf.scene;
}

export async function renderBuilds(builds: Build[], angle: Angle, signal: AbortSignal) {
  const roots: Object3D[] = [];
  let renderer: WebGPURenderer | undefined;
  let disposeEnv: (() => void) | undefined;
  try {
    for (const p of builds) {
      signal.throwIfAborted();
      roots.push(await model(p, signal));
    }
    signal.throwIfAborted();
    const scene = new Scene();
    scene.background = new Color(0x252934);
    const canvas = document.createElement("canvas");
    renderer = createWebGPU({ canvas, antialias: true, alpha: false });
    await initWebGPU(renderer);
    signal.throwIfAborted();
    renderer.setSize(1024, 640, false);
    renderer.toneMapping = AgXToneMapping;
    renderer.toneMappingExposure = 1.12;
    const env = new RoomEnvironment(),
      pmrem = new PMREMGenerator(renderer);
    const lightMap = pmrem.fromScene(env);
    disposeEnv = () => {
      lightMap.dispose();
      pmrem.dispose();
      env.dispose();
    };
    scene.environment = lightMap.texture;
    scene.environmentIntensity = 0.8;
    const sun = new DirectionalLight(0xfff1d1, 2.0);
    sun.position.set(3, 7, 4);
    scene.add(sun, new HemisphereLight(0xdbeaff, 0x504c4b, 1));
    const camera = new OrthographicCamera();
    if (angle === "Top") camera.up.set(0, 0, -1);
    const eye = new Vector3(...angles[angle]).normalize();
    camera.position.copy(eye);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    // Match projection, scale and lighting for the whole pair. Center each
    // model independently so an origin change does not obscure a comparison.
    const bounds = new Box3();
    for (const root of roots) {
      const box = new Box3().setFromObject(root);
      if (box.isEmpty()) throw Error("Empty model");
      const center = box.getCenter(new Vector3());
      root.position.sub(center);
      root.updateMatrixWorld();
      bounds.union(box.translate(center.negate()).applyMatrix4(camera.matrixWorldInverse));
    }
    const size = bounds.getSize(new Vector3());
    const height = 1.06 * Math.max(size.y, size.x / 1.6);
    const depth = Math.max(height, size.z);
    if (!Number.isFinite(height) || !height) throw Error("Invalid bounds");
    camera.position.copy(eye).multiplyScalar(depth * 2);
    camera.left = -height * 0.8;
    camera.right = height * 0.8;
    camera.top = height / 2;
    camera.bottom = -height / 2;
    camera.near = depth / 1000;
    camera.far = depth * 4;
    camera.updateProjectionMatrix();
    return roots.map((root) => {
      scene.add(root);
      renderer!.render(scene, camera);
      scene.remove(root);
      return canvas.toDataURL("image/jpeg", 0.93);
    });
  } finally {
    roots.forEach(release);
    disposeEnv?.();
    if (renderer?.initialized) renderer.dispose();
  }
}
