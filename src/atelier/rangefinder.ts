// The self-contained M35 is the existing BlueDraft rangefinder-camera build
// (camera_animated.glb with the source extras removed). No network or AI call.
import * as T from "three";
import {GLTFLoader} from "three/examples/jsm/loaders/GLTFLoader.js";
import {createWebGPU, initWebGPU, createStudioLightTentEnv} from "@bluedraft/viewer/stageLighting";
import cameraUrl from "./m35.glb?url";
type Section="study"|"solid"|"parts"|"iris";
const clamp=T.MathUtils.clamp;
export async function rangefinder(canvas:HTMLCanvasElement,lifetime:AbortSignal){
  const response=await fetch(cameraUrl,{signal:lifetime});
  if(!response.ok)throw new Error("Example unavailable");
  const bytes=await response.arrayBuffer();
  lifetime.throwIfAborted();
  const renderer=createWebGPU({canvas,antialias:true,alpha:true});
  const scene=new T.Scene();
  const camera=new T.PerspectiveCamera(24,1,.01,2);
  const resources=new Set<{dispose:()=>void}>();
  let raf=0;
  let dead=false;
  let mixer:T.AnimationMixer|undefined;
  const dispose=()=>{
    dead=true;cancelAnimationFrame(raf);
    mixer?.stopAllAction();
    for(const res of resources)res.dispose();
    renderer.dispose();
  };
  try{
    await initWebGPU(renderer);
    lifetime.throwIfAborted();
    const gltf=await new GLTFLoader().parseAsync(bytes,"");
    const body=gltf.scene;
    const edges=new T.LineBasicMaterial({color:0x97dbff,toneMapped:false});
    const deep=new T.MeshBasicMaterial({color:0x143e81,toneMapped:false,polygonOffset:true,polygonOffsetFactor:2,polygonOffsetUnits:2});
    const object=new T.Group();
    const pieces:{mesh:T.Mesh;mat:T.Material|T.Material[];ink:T.LineSegments;rest:T.Vector3;lift:T.Vector3}[]=[];
    resources.add(deep);resources.add(edges);
    body.updateMatrixWorld(true);
    body.traverse(m=>{
      if(!(m instanceof T.Mesh))return;
      resources.add(m.geometry);
      for(const mat of [m.material].flat()){
        resources.add(mat);
        for(const item of Object.values(mat))if(item instanceof T.Texture)resources.add(item);
      }
      const ink=new T.LineSegments(new T.EdgesGeometry(m.geometry,26),edges);
      resources.add(ink.geometry);
      const key=m.name.replace(/^.*cam_/,"");
      const lift=new T.Vector3();
      if(key.includes("iris_blade"))lift.z=.027;
      if(key==="lens_front_glass")lift.z=.088;
      if(key==="lens_front_barrel")lift.z=.072;
      if(key==="lens_focus_ring")lift.z=.046;
      if(key==="lens_aperture_ring")lift.z=.012;
      if(key==="top_plate"||key==="red_emblem"||key.startsWith("rf_")||key.includes("oled"))lift.y=.029;
      if(key.startsWith("dial_")||key.includes("shutter_btn"))lift.y=.046;
      if(key==="base_plate"||key==="bat_door")lift.y=-.02;
      if(key==="bat_pack")lift.y=-.009;
      if(key.includes("rear_lcd")||key.includes("btn_disp")||key.includes("btn_focus"))lift.z=-.035;
      pieces.push({mesh:m,mat:m.material,ink,rest:m.position.clone(),lift});
    });
    for(const p of pieces)p.mesh.add(p.ink);
    lifetime.throwIfAborted();
    const clip=gltf.animations.find(a=>a.name==="seq_iris_and_focus_pull");
    if(clip){
      mixer=new T.AnimationMixer(body);
      const action=mixer.clipAction(clip);action.setLoop(T.LoopOnce,1);action.clampWhenFinished=true;action.play();action.paused=true;
    }
    const bounds=new T.Box3().setFromObject(body,true);
    const center=bounds.getCenter(new T.Vector3());body.position.sub(center);
    object.add(body);scene.add(object);
    renderer.setClearColor(0,0);renderer.autoClear=false;renderer.toneMapping=T.ACESFilmicToneMapping;
    renderer.toneMappingExposure=1.08;
    scene.environment=createStudioLightTentEnv(renderer);resources.add(scene.environment);scene.environmentIntensity=.81;
    const key=new T.DirectionalLight(0xfff1db,2.1),rim=new T.DirectionalLight(0xb8daff,3.25),edge=new T.DirectionalLight(0x638aff,2.6);
    key.position.set(2,4,2);rim.position.set(-2,2,-3);edge.position.set(-4,.3,1);
    scene.add(key,rim,edge,new T.HemisphereLight(0xd8ecff,0x555073,.38));
    let w=0,h=0;
    let pitch=.32,yaw=.55,roll=-.115,spread=0,cut=.36,iris=0;
    let destX=pitch,destY=yaw,destCut=cut,destParts=0,destIris=0;
    let t0=0,previous=0;
    const reduced=matchMedia("(prefers-reduced-motion: reduce)");
    let isPlaying=false;
    function request(){if(!dead&&!raf)raf=requestAnimationFrame(paint)}
    function size(){
      const factor=Math.min(devicePixelRatio,2,Math.sqrt(1500000/Math.max(canvas.clientWidth*canvas.clientHeight,1)));
      w=Math.round(canvas.clientWidth*factor);h=Math.round(canvas.clientHeight*factor);
      if(w<2||h<2)return;
      renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();request();
    }
    function paint(now:number){
      raf=0;if(dead||w<2||h<2)return;
      if(!t0)t0=now;
      const delta=Math.min(.06,Math.max(.001,(now-previous)*.001));previous=now;
      const a=reduced.matches?1:1-Math.exp(-delta*10.5);
      let more=false;
      function step(from:number,to:number,rate=a){
        if(Math.abs(to-from)<.0005)return to;
        more=true;return T.MathUtils.lerp(from,to,rate);
      }
      pitch=step(pitch,destX);yaw=step(yaw,destY);
      spread=step(spread,destParts,reduced.matches?1:a*.61);
      iris=step(iris,destIris);
      cut=step(cut,destCut);
      if(isPlaying&&clip){
        iris=Math.min(1,iris+delta/clip.duration);
        destIris=iris;
        more=true;
        if(iris>=1)isPlaying=false;
      }
      if(mixer&&clip){mixer.clipAction(clip).time=iris*clip.duration;mixer.update(0)}
      const intro=reduced.matches?1:T.MathUtils.smootherstep((now-t0)/1350,0,1);
      if(intro<1)more=true;
      object.rotation.set(pitch+.12*(1-intro),yaw-.28*(1-intro),roll*(1-spread*.55),"ZXY");
      for(const p of pieces)p.mesh.position.copy(p.rest).addScaledVector(p.lift,spread);
      body.updateMatrixWorld(true);
      camera.position.z=(Math.max(.155,.197/camera.aspect)+.018*spread)/(.422)*(1+spread*.29)*(1+.08*(1-intro));
      const line=Math.round(w*cut);
      renderer.setScissorTest(false);
      renderer.clear();
      renderer.setScissorTest(true);
      if(line>0){
        for(const p of pieces){p.ink.visible=true;p.mesh.material=deep}
        renderer.setScissor(0,0,line,h);renderer.render(scene,camera);
      }
      if(line<w){
        for(const p of pieces){p.ink.visible=false;p.mesh.material=p.mat}
        renderer.setScissor(line,0,w-line,h);renderer.render(scene,camera);
      }
      renderer.setScissorTest(false);
      canvas.style.setProperty("--section",cut.toFixed(4));
      canvas.dataset.drawn="yes";
      if(more)request();
    }
    const observer=new ResizeObserver(size);observer.observe(canvas);size();
    lifetime.addEventListener("abort",()=>{observer.disconnect();dispose()},{once:true});
    return {
      orbit(dx:number,dy:number){destX=clamp(destX+dy,-1.25,1.25);destY+=dx;request()},
      slice(value:number){destCut=clamp(value,0,1);request()},
      choose(mode:Section){
        isPlaying=false;
        destX=.32;destY=.55;destParts=mode==="parts"?1:0;destCut=mode==="study"?.36:0;
        if(mode==="parts"){destY=.82;destX=.37}
        destIris=0;
        if(mode==="iris"){destX=.075;destY=.14;iris=0;isPlaying=!reduced.matches;if(reduced.matches)destIris=.5}
        request();
      }
    };
  }catch(err){dispose();throw err}
}
