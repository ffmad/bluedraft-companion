import * as T from "three/webgpu";
import { Fn, cos, dot, exp, mix, normalView, positionView, reflect, screenUV, smoothstep, uniform, vec3, vec4 } from "three/tsl";
import { createWebGPU, initWebGPU } from "../utils/gpu";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { DrawingView } from "./draft";

/** A temporary, orthographic view of this run's raw Sculta mesh.
 * The material below is a drawing aid. Only the finished film uses baked maps. */
export async function machineStudy(el: HTMLCanvasElement, data: ArrayBuffer, signal: AbortSignal) {
  const loader = new T.LoadingManager();
  loader.setURLModifier(() => {
    throw Error("A geometry study cannot load external resources.");
  });
  const { scene } = await new GLTFLoader(loader).parseAsync(data, "");
  const renderer = createWebGPU({ canvas: el, alpha: true, antialias: true });
  const camera = new T.OrthographicCamera();
  const objects = new Set<T.BufferGeometry>();
  const shaders = new Set<T.Material>();
  const wipe = uniform(0), angle = uniform(0);
  const material = new T.MeshBasicNodeMaterial();
  material.fragmentNode = Fn(() => {
    const behind = wipe.sub(screenUV.x);
    behind.lessThan(0).discard();
    const light = vec3(cos(angle), 1.1, 0.42).normalize();
    const mirror = reflect(vec3(0, 0, -1), normalView);
    const slope = dot(light, normalView).max(0);
    const rim = normalView.z.max(0).oneMinus().pow(2);
    const color = mix(vec3(0.006, 0.014, 0.037), vec3(0.48, 0.74, 0.94), slope.mul(0.58).add(0.055)).toVar();
    color.addAssign(vec3(0.13, 0.74, 1).mul(0.38).mul(rim));
    color.addAssign(vec3(0.43, 0.60, 0.76).mul(dot(mirror, light).max(0).pow(22)));
    color.addAssign(vec3(0.03, 0.5, 0.74).mul(smoothstep(0.66, 1, mirror.x)).mul(0.62));
    color.mulAssign(smoothstep(-1, 2, positionView.y).mul(0.13).add(0.87));
    color.addAssign(vec3(0.83, 0.37, 0.13).mul(smoothstep(0.93, 0.99, mirror.x.negate())).mul(0.48));
    color.addAssign(vec3(0.22, 0.84, 1.1).mul(exp(behind.mul(-36))));
    color.addAssign(vec3(1.25).mul(exp(behind.mul(-510))));
    return vec4(color, 1);
  })();
  const bounds = new T.Box3().setFromObject(scene, true);
  const center = bounds.getCenter(new T.Vector3());
  const box = bounds.getSize(new T.Vector3());
  const max = Math.max(box.x, box.y, box.z);
  scene.traverse((o) => {
    if (!(o instanceof T.Mesh)) return;
    objects.add(o.geometry);
    if (!o.geometry.getAttribute("normal")) o.geometry.computeVertexNormals();
    for (const mat of Array.isArray(o.material) ? o.material : [o.material]) shaders.add(mat);
    o.material = material;
  });
  function dispose() {
    for (const mat of shaders) mat.dispose();
    for (const geometry of objects) geometry.dispose();
    material.dispose();
    if (renderer.initialized) renderer.dispose();
  }
  if (signal.aborted || !objects.size || !Number.isFinite(max) || max < 1e-8) {
    dispose();
    return;
  }
  try {
    await initWebGPU(renderer);
  } catch (error) {
    dispose();
    throw error;
  }
  if (signal.aborted) {
    dispose();
    return;
  }
  const rig = new T.Group();
  scene.position.sub(center);
  rig.add(scene);
  const root = new T.Scene();
  root.add(rig);
  const raster = new T.Vector2();
  return {
    dispose,
    draw(v: DrawingView, w: number, h: number, ratio: number) {
      const targetW = Math.round(w * ratio),
        targetH = Math.round(h * ratio);
      renderer.getSize(raster);
      if (raster.x !== targetW || raster.y !== targetH) renderer.setSize(targetW, targetH, false);
      wipe.value = v.wipe / w;
      angle.value = 3.24 + v.age * 1.86;
      const k = (v.span * v.unit) / max;
      rig.scale.setScalar(k);
      camera.position.set(v.sy * v.st, v.ct, v.cy * v.st).multiplyScalar(5000);
      camera.up.set(-v.sy * v.ct, v.st, -v.cy * v.ct);
      camera.lookAt(0, 0, 0);
      camera.left = -w / 2;
      camera.right = w / 2;
      camera.top = v.my;
      camera.bottom = v.my - h;
      camera.far = 12000;
      camera.updateProjectionMatrix();
      renderer.render(root, camera);
    },
  };
}
