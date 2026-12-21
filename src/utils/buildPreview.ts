// Render actual builds for decisions and exports. Catalog hero cards can be
// concept references shared by multiple iterations, so cannot stand in for
// visual evidence. No GLB is changed, uploaded, or saved while comparing.
import {
  NeutralToneMapping,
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
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { embeddedImages } from "./embeddedImages";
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
  const gltf = await new GLTFLoader(manager).register(embeddedImages).setMeshoptDecoder(MeshoptDecoder).parseAsync(await res.arrayBuffer(), "");
  return gltf.scene;
}

export async function renderBuilds(builds: Build[], angle: Angle, signal: AbortSignal, focus?:string) {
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
    scene.background = new Color(0x3e475c);
    const canvas = document.createElement("canvas");
    renderer = createWebGPU({ canvas, antialias: true, alpha: false });
    await initWebGPU(renderer);
    signal.throwIfAborted();
    renderer.setSize(1024, 640, false);
    renderer.toneMapping = NeutralToneMapping;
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
    sun.position.set(-3, 5, 4);
    const rim=new DirectionalLight(0xb6d6ff,1.65);
    rim.position.set(3,4,-4);
    scene.add(sun,rim, new HemisphereLight(0xdbeaff, 0x504c4b, 1));
    const camera = new OrthographicCamera();
    if (angle === "Top") camera.up.set(0, 0, -1);
    const eye = new Vector3(...angles[angle]).normalize();
    camera.position.copy(eye);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    // Match projection, scale and lighting for the whole pair. Center each
    // model independently so an origin change does not obscure a comparison.
    const bounds = new Box3(), framing = new Box3();
    for (const root of roots) {
      const box = new Box3().setFromObject(root);
      if (box.isEmpty()) throw Error("Empty model");
      const center = box.getCenter(new Vector3());
      root.position.sub(center);
      root.updateMatrixWorld(true);
      bounds.union(box.translate(center.negate()).applyMatrix4(camera.matrixWorldInverse));
      if(focus){
        // Use one crop for the pair. Centering parts independently would hide motion.
        const hits:Object3D[]=[];
        root.traverseVisible(o=>{if(o.name===focus)hits.push(o)});
        if(hits.length!==1)throw Error("Ambiguous part");
        const part=new Box3(),point=new Vector3();
        hits[0].traverseVisible(obj=>{
          if(!(obj instanceof Mesh))return;
          if("isInstancedMesh" in obj || "isSkinnedMesh" in obj){
            part.union(new Box3().setFromObject(obj,true).applyMatrix4(camera.matrixWorldInverse));
            return;
          }
          for(let i=0;i<obj.geometry.attributes.position.count;i++){
            obj.getVertexPosition(i,point);
            part.expandByPoint(point.applyMatrix4(obj.matrixWorld).applyMatrix4(camera.matrixWorldInverse));
          }
        });
        if(part.isEmpty())throw Error("No surface for this part");
        framing.union(part);
      }
    }
    if(!focus)framing.copy(bounds);
    const size = framing.getSize(new Vector3());
    const height = (focus?1.13:1.06) * Math.max(size.y, size.x / 1.6);
    const depth = Math.max(height, bounds.getSize(new Vector3()).z);
    if (!Number.isFinite(height) || !height) throw Error("Invalid bounds");
    camera.position.copy(eye).multiplyScalar(depth * 2);
    const center=framing.getCenter(new Vector3());
    camera.left = center.x - height * 0.8;
    camera.right = center.x + height * 0.8;
    camera.top = center.y + height / 2;
    camera.bottom = center.y - height / 2;
    camera.near = depth / 1000;
    camera.far = depth * 4;
    camera.updateProjectionMatrix();
    return roots.map((root) => {
      scene.add(root);
      renderer!.inspector.nodeFrame.update();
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
