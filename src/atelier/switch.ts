import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createWebGPU, initWebGPU, createStudioLightTentEnv } from "@bluedraft/viewer/stageLighting";
import { StageFinishes } from "@bluedraft/viewer/stageFinishes.ts";
import { decode, type ProjectPackage } from "@bluedraft/project-runtime/blueprint.ts";
import source from "./switch.bdproject?url";

export type Take = "leap" | "curious";
export async function openSwitch(signal: AbortSignal) {
  const response = await fetch(source,{signal});
  if (!response.ok) throw Error("Example unavailable");
  return new File([await response.blob()],"Switch.bdproject",{type:"application/json"});
}

// Use the same package, mixer clips, and per-mesh material code as the workbench.
// No extra copy of the model, provider, workspace write or camera access on Home.
export async function switchStage(canvas: HTMLCanvasElement, file: File, signal: AbortSignal) {
  const project: ProjectPackage = JSON.parse(await file.text());
  const finish = project.files.find(f=>/^presentation\/finish-[a-f0-9]{64}\.glb$/.test(f.path));
  if (!finish) throw Error("Missing Switch model");
  signal.throwIfAborted();
  const renderer = createWebGPU({canvas, alpha:true, antialias:true});
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1,1,1,-1,.01,2);
  const finishes = new StageFinishes();
  const resources = new Set<{ dispose: () => void }>();
  let mixer: T.AnimationMixer | undefined;
  let observer: ResizeObserver | undefined;
  const dispose = () => {
    observer?.disconnect();
    mixer?.stopAllAction();
    finishes.dispose();
    for (const res of resources) res.dispose();
    renderer.dispose();
  };
  try {
    await initWebGPU(renderer);
    signal.throwIfAborted();
    const gltf = await new GLTFLoader().parseAsync(decode(finish.data).buffer,"");
    const model = gltf.scene;
    model.traverse(o=>{
      const mesh = o as T.Mesh;
      if (!mesh.isMesh) return;
      resources.add(mesh.geometry);
      for (const mat of [mesh.material].flat()) {
        resources.add(mat);
        for (const value of Object.values(mat)) if (value instanceof T.Texture) resources.add(value);
      }
    });
    signal.throwIfAborted();
    finishes.mount(model);
    const actor = new T.Group();
    actor.add(model);
    scene.add(actor);
    model.position.y = -.092;
    camera.position.z = .62;
    renderer.setClearColor(0,0);
    renderer.toneMapping = T.NoToneMapping;
    renderer.toneMappingExposure = 1.02;
    scene.environment = createStudioLightTentEnv(renderer);
    scene.environmentIntensity = .32;
    resources.add(scene.environment);
    const key = new T.DirectionalLight(0xfffaff,2.7);
    key.position.set(-.6,3,2);
    const edge = new T.DirectionalLight(0xdcfffb,3.4);
    edge.position.set(2,3,-2);
    scene.add(key,edge);
    const animation = mixer = new T.AnimationMixer(model);
    function take(id: Take) {
      const clip = T.AnimationClip.findByName(gltf.animations,"seq_"+id);
      if (!clip) throw Error("Missing Switch clip");
      const action = animation.clipAction(clip);
      action.setLoop(T.LoopOnce,1);
      action.clampWhenFinished = true;
      return action;
    }
    const actions = { leap:take("leap"), curious:take("curious") };
    let active: Take | undefined;
    const render = () => {
      if (signal.aborted) return;
      renderer.inspector.nodeFrame.update();
      renderer.render(scene,camera);
    };
    function resize() {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h || signal.aborted) return;
      const aspect = w/h;
      const radius = Math.max(.115,.116/aspect);
      camera.left = -radius*aspect; camera.right = -camera.left;
      camera.bottom = -radius; camera.top = radius;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(devicePixelRatio,2));
      renderer.setSize(w,h,false);
      render();
    }
    function seek(id: Take, progress: number, yaw: number) {
      if (active !== id) {
        animation.stopAllAction();
        actions[id].reset().play().paused = true;
        active = id;
      }
      const action = actions[id];
      action.time = progress*action.getClip().duration;
      animation.update(0);
      actor.rotation.y = yaw;
      render();
    }
    resize();
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return { seek, duration:(id:Take)=>actions[id].getClip().duration, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

