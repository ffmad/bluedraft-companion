import * as T from "three/webgpu";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { createWebGPU, initWebGPU, createStudioLightTentEnv } from "@bluedraft/viewer/stageLighting.ts";
import { toDirection, type Lamp } from "@bluedraft/viewer/relight.ts";
import { embeddedImages } from "./embeddedImages";

export interface Shot {
  pan:number;
  tilt:number;
  zoom:number;
  lamp:Lamp;
  background:"Paper"|"Slate"|"Clear";
}
export type Booth = Awaited<ReturnType<typeof createBooth>>;

function disposeModel(root:T.Object3D) {
  const textures=new Set<T.Texture>();
  root.traverse(o=>{
    const mesh=o as T.Mesh;
    if(!mesh.isMesh)return;
    mesh.geometry.dispose();
    (mesh as T.SkinnedMesh).skeleton?.dispose();
    for(const m of [mesh.material].flat()){
      for(const v of Object.values(m))if(v instanceof T.Texture)textures.add(v);
      m.dispose();
    }
  });
  for(const tex of textures){
    tex.dispose();
    if(typeof ImageBitmap!=="undefined" && tex.image instanceof ImageBitmap)tex.image.close();
  }
}

// Never give a model in an imported project network access through its URI fields.
async function parse(bytes:ArrayBuffer,signal:AbortSignal) {
  const manager=new T.LoadingManager();
  manager.setURLModifier(uri=>{
    if(!/^(blob:|data:)/i.test(uri))throw Error("Use a self-contained GLB with embedded images.");
    return uri;
  });
  const gltf=await new GLTFLoader(manager).register(embeddedImages).setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes,"");
  if(signal.aborted){disposeModel(gltf.scene);signal.throwIfAborted()}
  return gltf.scene;
}

// Convert in the model's original metre coordinate system, without stage lights, framing or transforms.
export async function convertAR(bytes:ArrayBuffer,signal:AbortSignal){
  const root=await parse(bytes,signal);
  try{
    let count=0;
    root.updateMatrixWorld(true);
    root.traverseVisible(o=>{
      const m=o as T.Mesh;
      if(!m.isMesh)return;
      if((m as T.SkinnedMesh).isSkinnedMesh || (m as T.InstancedMesh).isInstancedMesh ||
         Array.isArray(m.material) || m.matrixWorld.determinant()<0 ||
         m.morphTargetInfluences?.some(w=>w!==0) || !(m.material as T.MeshStandardMaterial).isMeshStandardMaterial)
        throw Error("This model has features the AR converter cannot preserve. Download GLB instead.");
      count++;
    });
    if(!count)throw Error("No visible surfaces to export.");
    const {USDZExporter}=await import("three/examples/jsm/exporters/USDZExporter.js");
    const result=await new USDZExporter().parseAsync(root,{quickLookCompatible:true,onlyVisible:true,maxTextureSize:4096});
    signal.throwIfAborted();
    return new Blob([new Uint8Array(result)],{type:"model/vnd.usdz+zip"});
  }finally{disposeModel(root)}
}

// This stage owns a separate copy. No need to alter the user's pose, lighting, edits or camera.
function backdrop(light:string,mid:string,edge:string){
  const surface=document.createElement("canvas");
  surface.width=surface.height=512;
  const c=surface.getContext("2d")!;
  const sweep=c.createRadialGradient(245,197,15,256,235,380);
  sweep.addColorStop(0,light);sweep.addColorStop(.64,mid);sweep.addColorStop(1,edge);
  c.fillStyle=sweep;c.fillRect(0,0,512,512);
  const texture=new T.CanvasTexture(surface);
  texture.colorSpace=T.SRGBColorSpace;
  return texture;
}

export async function createBooth(canvas:HTMLCanvasElement,bytes:ArrayBuffer,signal:AbortSignal) {
  const root=await parse(bytes,signal);
  const scene=new T.Scene();
  const paper=backdrop("#ffffff","#edf1f7","#cdd5e2");
  const slate=backdrop("#55637f","#273246","#131b2a");
  const camera=new T.OrthographicCamera(-1,1,1,-1,.05,64);
  const key=new T.DirectionalLight(0xfff0dd,2.7);
  const floor=new T.Mesh(new T.PlaneGeometry(60,60),new T.ShadowMaterial({opacity:.18,color:0x231d33}));
  let gpu:T.WebGPURenderer|undefined;
  function dispose(){
    key.shadow.dispose();floor.geometry.dispose();floor.material.dispose();
    scene.environment?.dispose();paper.dispose();slate.dispose();
    disposeModel(root);
    gpu?.dispose();
  }
  try{
    const renderer=gpu=createWebGPU({canvas,antialias:true,alpha:true,powerPreference:"high-performance"});
    await initWebGPU(renderer);
    signal.throwIfAborted();
    renderer.shadowMap.enabled=true;
    renderer.shadowMap.type=T.PCFShadowMap;
    renderer.toneMapping=T.NeutralToneMapping;
    renderer.toneMappingExposure=1.04;
    renderer.setClearColor(0x000000,0);
    scene.environment=createStudioLightTentEnv(renderer);
    scene.environmentIntensity=.96;
    const box=new T.Box3().setFromObject(root,true);
    const size=box.getSize(new T.Vector3()), centre=box.getCenter(new T.Vector3());
    const span=Math.max(size.x,size.y,size.z);
    if(!Number.isFinite(span)||span<1e-8)throw Error("This version has no measurable surfaces.");
    const subject=new T.Group();
    subject.scale.setScalar(2/span);
    subject.position.copy(centre).multiplyScalar(-2/span);
    subject.add(root);
    scene.add(subject);
    subject.updateMatrixWorld(true);
    root.traverseVisible(o=>{
      const m=o as T.Mesh;
      if(m.isMesh){
        m.castShadow=![m.material].flat().some(x=>x.transparent);
        m.receiveShadow=true;
      }
    });
    const half=size.multiplyScalar(1/span);
    key.castShadow=true;
    key.shadow.mapSize.set(2048,2048);
    Object.assign(key.shadow.camera,{left:-2.5,right:2.5,bottom:-2.5,top:2.5,near:.2,far:14});
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.bias=-.00015;key.shadow.normalBias=.004;key.shadow.radius=8;
    const fill=new T.HemisphereLight(0xe6edff,0xffe4d2,.66);
    const rim=new T.DirectionalLight(0xb3d9ff,1.92);
    rim.position.set(2,3,-4);
    floor.rotation.x=-Math.PI/2;
    floor.position.y=-half.y-.001;
    floor.receiveShadow=true;
    scene.add(floor,key,key.target,rim,fill);
    function draw(shot:Shot,w:number,h:number,rotation?:number){
      if(signal.aborted)return;
      if(canvas.width!==w||canvas.height!==h)renderer.setSize(w,h,false);
      const radians=Math.PI/180, pan=shot.pan*radians+(rotation||0), tilt=shot.tilt*radians;
      const sa=Math.sin(pan),ca=Math.cos(pan),st=Math.sin(tilt),ct=Math.cos(tilt);
      // Project the bounding box onto the camera basis. Fit the swept radius for video
      // so the framing doesn't breathe or clip when a long model turns sideways.
      const r=Math.hypot(half.x,half.z);
      const x=rotation===undefined?Math.abs(ca)*half.x+Math.abs(sa)*half.z:r;
      const z=rotation===undefined?Math.abs(sa)*half.x+Math.abs(ca)*half.z:r;
      const height=Math.max(x*h/w,half.y*ct+z*st)*1.11/shot.zoom;
      camera.top=height;camera.bottom=-height;camera.right=height*w/h;camera.left=-camera.right;
      camera.position.set(sa*ct,st,ca*ct).multiplyScalar(8);
      camera.lookAt(0,0,0);camera.updateProjectionMatrix();
      key.position.set(...toDirection(shot.lamp)).multiplyScalar(6);
      key.intensity=2.06*shot.lamp.power;
      floor.visible=shot.background!=="Clear";
      scene.background=shot.background==="Clear"?null:shot.background==="Slate"?slate:paper;
      renderer.inspector.nodeFrame.update();
      renderer.render(scene,camera);
    }
    return {draw,dispose};
  } catch(e){dispose();throw e}
}

