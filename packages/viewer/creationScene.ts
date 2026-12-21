import {constructionScore} from "@bluedraft/brain/construction-score.mjs";
import { lensDistance, creationMove, insertFrame, surveyArc } from "./creationFraming";
import { creationBrush, sweep, penPath, ramp, sat, type Section } from "./creationMotion";
import { takePlayer, type TakeCursor } from "./creationTake";
import { degrees, worldLight, screenLight, type LightAngles } from "./creationLights";
import {selectDetail} from "./creationDetail";
import { detailBorder,detailLens,detailPosition } from "./creationLens";
import {matchMesh} from "./kinematics.ts";
import { contactTexture, floorExtent, movingContact } from "./creationContact";
import {studyFinishes,localTime,type FinishGroup} from "./creationPalette.ts";
import {assemblyLayers} from "./creationAssembly.ts";
import {drawStudy,projectStudy,type Study} from "./creationStudy.ts";
import {creationDirection,type Direction} from "./creationDirection.ts";
import {fabricPattern,fabricPose,openFabric,type Pattern} from "./creationTextile.ts";
import {plateDrawing,platePose,renderPlate,drawPlate} from "./creationPlate.ts";
import { contours } from "./creationContours";
import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { createWebGPU, initWebGPU, createStudioLightTentEnv } from "./stageLighting";
import type { SolvedBlueprint } from "../../src/types";
import {CreationFinishes} from "./creationFinishes";
import { checkedBytes, creationCamera, type Asset } from "../../src/utils/creationTrack";

type Item={slot?:string;mask?:ReturnType<typeof cutout>; bounds:T.Box3; pour?:Section; finish?:Section; path?:ReturnType<typeof penPath>; eye?:T.Vector3;
    trace?:T.LineSegments; mesh:T.Mesh, original:T.Material|T.Material[], lines?:T.LineSegments,outline?:ReturnType<typeof contours>, size:number, center:T.Vector3, name:string}
type Model={pattern?:Pattern|null;plate?:ReturnType<typeof plateDrawing>|null;finishes:CreationFinishes;perform:ReturnType<typeof takePlayer>;palette?:ReturnType<typeof studyFinishes>;study?:Study|null;root:T.Group,items:Item[],box:T.Box3,contact?:T.DataTexture;detail?:Item}
export type CameraMatch={eye:number[],target:number[],fov:number}
const V=T.Vector3, clamp=(v:number)=>Math.max(0,Math.min(v,1));
const readable=(s:string)=>s.replace(/^([^_]+)__\1_/i,"$1_").replace(/[_-]+/g," ").replace(/\b\w/g,x=>x.toUpperCase()).trim();
const mix=(x:number,y:number,v:number)=>x+(y-x)*v;
// Coverage in a MASK material is part of the shape. Preserve it in clay
// and draw the cut edge instead of the outline of the supporting plane.
function cutout(mat:T.Material|T.Material[]){
  if(!(mat instanceof T.MeshStandardMaterial)||!mat.alphaTest||!mat.map?.image)return;
  const tex=mat.map, img=tex.image as ImageBitmap;
  if(!(img.width>0&&img.height>0))return;
  const mask=document.createElement("canvas");
  const k=Math.min(1,1024/Math.max(img.width,img.height));
  const width=mask.width=Math.max(1,Math.round(img.width*k));
  const height=mask.height=Math.max(1,Math.round(img.height*k));
  const ctx=mask.getContext("2d",{willReadFrequently:true})!;
  let pixels:ImageData;
  try{
    ctx.drawImage(img,0,0,width,height);
    pixels=ctx.getImageData(0,0,width,height);
  }catch{return}
  const a=pixels.data;
  const solid=new Uint8Array(width*height);
  let used=0;
  for(let f=0;f<solid.length;f++)used+=(solid[f]=+(a[4*f+3]*mat.opacity>=255*mat.alphaTest));
  if(used===solid.length)return;
  function map(canvas:HTMLCanvasElement) {
    const m=new T.CanvasTexture(canvas);
    m.flipY=tex.flipY;m.channel=tex.channel;
    m.wrapS=tex.wrapS;m.wrapT=tex.wrapT;
    m.offset.copy(tex.offset);m.repeat.copy(tex.repeat);m.center.copy(tex.center);m.rotation=tex.rotation;
    return m;
  }
  const border=Math.max(1,Math.round(Math.max(width,height)/360));
  const diagram=document.createElement("canvas");
  diagram.width=width;diagram.height=height;
  const ink=diagram.getContext("2d")!, pen=ink.createImageData(width,height);
  for(let i=0;i<solid.length;i++){
    const x=i%width,y=Math.floor(i/width),base=4*i;
    a[base]=a[base+1]=a[base+2]=solid[i]*255;
    a[base+3]=255;
    if(!solid[i])continue;
    const rim=x<border||y<border||x>=width-border||y>=height-border||
      !solid[i-border]||!solid[i+border]||!solid[i-border*width]||!solid[i+border*width];
    pen.data[base]=rim?245:16;pen.data[base+1]=rim?252:55;pen.data[base+2]=rim?255:107;
    pen.data[base+3]=255;
  }
  ctx.putImageData(pixels,0,0);ink.putImageData(pen,0,0);
  const edges=map(diagram),alpha=map(mask);
  edges.colorSpace=T.SRGBColorSpace;
  const drawn=new T.MeshBasicMaterial({map:edges,alphaTest:.4,side:T.DoubleSide});
  const solidClay=new T.MeshStandardMaterial({color:0xeeeae3,roughness:.78,alphaMap:alpha,alphaTest:.45,side:T.DoubleSide});
  const pending=new T.MeshBasicMaterial({map:edges,side:T.DoubleSide,transparent:true,opacity:.19,depthWrite:false});
  return {drawn,solidClay,pending,covers(uv?:T.Vector2){
    if(!uv)return false;
    const t=tex.transformUv(uv.clone());
    const x=Math.min(width-1,Math.max(0,Math.floor(t.x*width)));
    const y=Math.min(height-1,Math.max(0,Math.floor(t.y*height)));
    return !!solid[y*width+x];
  },dispose(){edges.dispose();alpha.dispose();drawn.dispose();solidClay.dispose();pending.dispose()}};
}
function freeModel(m:Model){
  m.finishes.dispose();
  m.perform.dispose();
  m.contact?.dispose();
  for(const i of m.items){
    i.mask?.dispose();
    i.path?.geometry.dispose();
    i.lines?.geometry.dispose();
    i.mesh.geometry.dispose();
    for (const mat of [i.original].flat()) {
      for(const t of Object.values(mat)) if(t instanceof T.Texture) t.dispose();
      mat.dispose();
    }
  }
}
function unit(bp: SolvedBlueprint|null){
  return ({mm:.001,cm:.01,m:1,in:.0254} as Record<string,number>)[bp?.units||"mm"]||.001;
}
function boxFor(bp:SolvedBlueprint|null){
  const a=bp?.envelope?.aabb;
  return a?new T.Box3(new V(...a.min).multiplyScalar(unit(bp)),new V(...a.max).multiplyScalar(unit(bp))):new T.Box3();
}

export async function createCreationScene(canvas:HTMLCanvasElement, overlay:HTMLCanvasElement, onOrbit?:()=>void) {
  const r=createWebGPU({canvas,antialias:true,alpha:true});
  await initWebGPU(r);
  r.setPixelRatio(Math.min(devicePixelRatio,2));
  r.toneMapping=T.ACESFilmicToneMapping;
  r.shadowMap.enabled=true;
  r.shadowMap.type=T.PCFShadowMap;
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(36,1,.001,1000);
  const orbit=new OrbitControls(camera,canvas);
  orbit.enableDamping=false;
  orbit.screenSpacePanning=true;
  const hemi=new T.HemisphereLight(0xf2f6ff,0xd7c7b4,1.9);
  const key=new T.DirectionalLight(0xffedd8,2);
  const rim=new T.DirectionalLight(0xd5ecff,1);
  // Keep the same rig across stages. The drawing hides its floor and
  // turns off mesh casters without rebuilding lighting and shadow nodes.
  key.castShadow=true;
  key.shadow.mapSize.set(1536,1536);
  key.shadow.bias=-.0003;
  key.shadow.radius=5;
  scene.add(hemi,key,rim,key.target,rim.target);
  const floor=new T.Mesh(new T.PlaneGeometry(1,1),new T.ShadowMaterial({opacity:.22}));
  floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;
  const grounding=new T.Mesh(floor.geometry,new T.MeshBasicMaterial({transparent:true,depthWrite:false,color:0x172536,toneMapped:false}));
  grounding.rotation.x=floor.rotation.x;
  grounding.renderOrder=-2;floor.renderOrder=-1;
  scene.add(floor,grounding);
  const clay=new T.MeshStandardMaterial({color:0xeeeae3,roughness:.78,side:T.DoubleSide});
  const brush=creationBrush();
  const navy=brush.drafting;
  const ink=new T.LineBasicMaterial({color:0xf7fbff,transparent:true,opacity:.97});
  const ghost=new T.LineBasicMaterial({color:0x9adeff,transparent:true,opacity:.12,depthWrite:false});
  const lens=detailLens(r);
  const release=(m:Model)=>{
    for(const item of m.items){
      if(item.mask)brush.release(item.mask.solidClay);
      for(const mat of [item.original].flat())brush.release(mat);
    }
    freeModel(m);
  }
  let env:T.Texture|undefined;
  let recorded:ReturnType<typeof constructionScore>;
  let model:Model|undefined, baseCount=0;
  let lift:ReturnType<typeof assemblyLayers>;
  let direction:Direction|null|undefined;
  let focusFinish=-1, highlighted=-1;
  const emptyPalette:FinishGroup[]=[];
  function patternFor(m:Model){
    if(m.pattern===undefined)m.pattern=fabricPattern(m.items)??null;
    return m.pattern;
  }
  function paletteFor(m:Model){
    if(!m.palette){
      const fabric=patternFor(m);
      m.palette=studyFinishes(fabric?m.items.map((item,k)=>({...item,name:fabric.pieces[k].name})):m.items);
    }
    return m.palette;
  }
  const models = new Map<string,Model>();
  let diagram=new T.Box3(), box=new T.Box3(),size=new V(),center=new V(),extent=1;
  let bp:SolvedBlueprint|null=null, fitted=false, manual=false, w=0,h=0;
  let chapter=1, progress=0, dirty=true, disposed=false, match=false;
  let titleSpace=0, projectionDirty=true;
  // Reserve room for the title with a lens shift. The canvas stays at
  // full resolution and ray-casting uses the same projection as the eye.
  function shiftLens(next:number){
    if(next===titleSpace&&!projectionDirty)return;
    titleSpace=next;
    if(!w||!h)return;
    projectionDirty=false;
    if(titleSpace)camera.setViewOffset(w,h,-.135*w*titleSpace,0,w,h);
    else if(camera.view?.enabled)camera.clearViewOffset();
    dirty=true;
  }
  const ctx=overlay.getContext("2d")!;
  let touching=false,driving=false;
  const mark=()=>{dirty=true};
  function updateOrbit(){
    driving=true;
    try{orbit.update()}finally{driving=false}
  }
  // Pointer down also fires for a tap. Taking over the camera on a tap
  // freezes portrait framing after rotation and disables the next dolly.
  orbit.addEventListener("change",()=>{
    if(touching&&!driving&&!match){manual=true;returnTrack=undefined;onOrbit?.()}
    mark();
  });
  orbit.addEventListener("start",()=>{touching=true;track=undefined});
  orbit.addEventListener("end",()=>{touching=false});
  const tempBox=new T.Box3();
  const motionArea=new T.Box3();
  let movement=new Set<T.Object3D>();
  let insertWeight=0;
  function frame(direction:T.Vector3,fov:number,focus:number,anchor:T.Vector3,draft=0,extraHeight=0,tighten=1,insert?:{box:T.Box3;weight:number;action:boolean}){
    camera.fov=fov;
    const dx=direction.normalize();
    const right=new V().crossVectors(camera.up,dx).normalize(),up=new V().crossVectors(dx,right);
    const aperture=Math.tan(fov*Math.PI/360);
    // Always fit both the transformed mesh and dimension leaders, including
    // the edge opposite the camera target when framing asymmetric objects.
    orbit.target.copy(center).lerp(anchor,focus*.25);
    orbit.target.y+=extraHeight*.5;
    const insetX=mix(w<600?.85:.88,Math.max(.56,1-96/w),draft);
    const insetY=mix(.84,.82,draft);
    const desired=1+focus*(w<750?.08:.17);
    const safeX=Math.min(.93,insetX*desired)*(1-.30*titleSpace);
    const safeY=Math.min(.914,insetY*desired,1-2*(11+draft*25)/Math.max(145,h));
    const required=lensDistance(orbit.target,dx,right,up,aperture,camera.aspect,safeX,safeY);
    tempBox.copy(box);tempBox.max.y+=extraHeight;
    let dist=required(tempBox);
    if(model&&model.items.length){
      let rest=0,current=0;
      for(const item of model.items){
        rest=Math.max(rest,required(item.bounds));
        if(model.perform.active){
          const revert=model.perform.undo(item.mesh);
          if(revert)current=Math.max(current,required(tempBox.copy(item.bounds).applyMatrix4(revert.invert())));
          else if(item.mesh.geometry.boundingBox)current=Math.max(current,required(tempBox.copy(item.mesh.geometry.boundingBox).applyMatrix4(item.mesh.matrixWorld)));
        }
      }
      dist=Math.max(current,mix(dist,rest,tighten));
    }
    if(insert)dist=insertFrame(dx,orbit.target,dist,insert.box,aperture,camera.aspect,insert.weight,insert.action);
    dist=Math.max(.01,dist);
    camera.position.copy(orbit.target).addScaledVector(dx,dist);
    camera.updateProjectionMatrix(); updateOrbit();
  }
  const focusPoint=new V();
  // Review cameras are in world metres. Both GLBs use one fixed eye/target
  // even if the changed part moved or vanished between checkpoints.
  let reviewEye:{eye:T.Vector3;target:T.Vector3;manual:boolean;fov:number}|undefined;
  let track:{start:number;eye:T.Vector3;target:T.Vector3;to:T.Vector3;direction:T.Vector3;distance:number}|undefined;
  function beginReview(){
    reviewEye??={eye:camera.position.clone(),target:orbit.target.clone(),manual,fov:camera.fov};
    manual=true;
  }
  function endReview(){
    if(!reviewEye)return;
    const old=reviewEye;reviewEye=undefined;track=undefined;
    manual=old.manual;
    orbit.target.copy(old.target); camera.position.copy(old.eye);
    camera.fov=old.fov;camera.updateProjectionMatrix();updateOrbit();dirty=true;
  }
  function examine(change:{centerMm:number[];sizeMm:number[];detailMm?:number[];posDeltaMm?:number[];sizeDeltaMm?:number[];maxSurfaceDeltaMm?:number}){
    if(!reviewEye||!change.centerMm||!change.sizeMm)return;
    const point=(v:number[])=>new V().fromArray(v).multiplyScalar(.001);
    const anchor=point(change.centerMm);
    const shift=point(change.posDeltaMm??[0,0,0]);
    const witness=change.detailMm&&point(change.detailMm);
    const subject=point(change.sizeMm);
    const span=subject.clone().max(subject.clone().sub(point(change.sizeDeltaMm??[0,0,0])));
    const direction=new V(-.42,.41,1);
    if(witness){
      const normal=witness.clone().sub(anchor);
      if(normal.lengthSq()>1e-12)direction.copy(normal.normalize()).add(new V(-.1,.46,.1));
    }
    const width=witness?Math.max(extent*.048,(change.maxSurfaceDeltaMm??0)*.028):
      Math.max(extent*.09,span.length()+shift.length());
    const to=witness??anchor.addScaledVector(shift,-.5);
    manual=true;camera.fov=34;
    const distance=width*.63/(Math.tan(camera.fov*Math.PI/360)*Math.min(1,camera.aspect));
    track={start:performance.now(),eye:camera.position.clone(),target:orbit.target.clone(),to,direction:direction.normalize(),distance};
    camera.updateProjectionMatrix();dirty=true;
  }
  function glide(still:boolean){
    if(!track)return;
    const {start,eye,target,to,direction,distance}=track;
    const f=still?1:ramp(0,675,performance.now()-start);
    const dir=eye.clone().sub(target);
    const length=mix(dir.length(),distance,f);
    const turn=new T.Quaternion().setFromUnitVectors(dir.normalize(),direction);
    const arc=new T.Quaternion().slerp(turn,f);
    orbit.target.copy(target).lerp(to,f);
    camera.position.copy(orbit.target).addScaledVector(dir.applyQuaternion(arc),length);
    updateOrbit();dirty=true;
    if(f>=1)track=undefined;
  }
  let returnTrack:{start:number;eye:T.Vector3;target:T.Vector3;fov:number}|undefined;
  function resumeTrack(smooth=false){
    returnTrack=smooth&&manual?{start:performance.now(),eye:camera.position.clone(),target:orbit.target.clone(),fov:camera.fov}:undefined;
    track=undefined;manual=false;dirty=true;
  }
  let survey=0;
  function direct(ch:number,t:number,still:boolean,take?:TakeCursor,press?:ReturnType<typeof platePose>,fabric?:Pattern,story?:Direction){
    insertWeight=0;
    if(manual||match||box.isEmpty()){returnTrack=undefined;return}
    if(still){returnTrack=undefined;frame(new V(-.42,.41,1),34,0,center);return}
    const {blueprint,close,drift}=creationCamera(ch,t,ch===3&&baseCount>0);
    const move=creationMove(ch,t,baseCount>0);
    const dx=new V(-.42-blueprint*.14+drift*.68+move.yaw,.41+blueprint*.22-close*.07+move.elevation,1);
    // Look squarely down on the cut lines, push in while the artwork is
    // traced, then join the normal clay camera with a tangent at each end.
    if(press&&story){
      // A fixed pen camera keeps the traced edge chains registered. Turn
      // onto the normal clay camera only once the paper is nearly inked.
      dx.x=mix(-.37,dx.x,press.turn);
      dx.y=mix(.32,dx.y,press.tilt);
    }else if(press){
      dx.x*=press.turn;
      dx.y*=press.tilt;
    }
    // Lower the eye while the layers open. This shows the vertical
    // clearance and returns to the exact next camera at the seam.
    if(lift&&ch===3&&t>.5){
      const arc=Math.sin(Math.PI*ramp(.50,1,t))**2;
      dx.x-=.31*arc;
      dx.y-=.19*arc;
    }
    if(survey>0&&(ch===3||ch===4)){
      const arc=surveyArc(survey);
      dx.x+=arc.yaw;dx.y+=arc.rise;
    }
    const feature=model?.detail;
    let insert:{box:T.Box3;weight:number;action:boolean}|undefined;
    if(ch===4&&story?.focusBounds&&!chosen){
      insertWeight=story.closeUp(t);
      dx.lerp(new V(-.42,.65,1),insertWeight);
      insert={box:story.focusBounds,weight:insertWeight,action:false};
    }else if(ch===4&&fabric?.print&&!chosen){
      // Face the artwork while the ink lands. Rejoin the default camera
      // exactly before the lighting pass.
      insertWeight=ramp(.31,.64,t)*(1-ramp(.865,.995,t));
      dx.lerp(new V(-.08,.07,1),insertWeight);
      insert={box:fabric.print.box,weight:insertWeight,action:false};
    }else if(move.detail && feature && focusFinish<0 && !chosen){
      // Use the visibility-tested detail from this exact baked model.
      insertWeight=move.detail;
      const across=move.detailAngle;
      const high=(feature.center.y-center.y)/extent;
      dx.lerp(new V(-.73+.57*across,.51+Math.max(0,high)*.74+.28*across,1),move.detail);
      insert={box:feature.bounds,weight:move.detail,action:false};
    }
    if(move.motion && model && movement.size && take && take.follow===undefined){
      motionArea.makeEmpty();
      for(const item of model.items){
        if(!movement.has(item.mesh))continue;
        const undo=model.perform.undo(item.mesh);
        motionArea.union(item.bounds);
        if(undo)motionArea.union(tempBox.copy(item.bounds).applyMatrix4(undo.invert()));
      }
      insert={box:motionArea,weight:move.motion*take.mix,action:true};
    }
    const extra=lift&&ch===3?lift.max*ramp(.5,.625,t)*(1-ramp(.76,.975,t)):0;
    const tighten=ch===3?ramp(.94,1,t)*.15:ch===4?mix(.15,.75,ramp(0,.84,t)):
      ch===5?.75:ch===6?mix(.75,1,ramp(0,.5,t)):0;
    // Settle lower towards the moving subject, then return to the
    // authored three-quarter view with a decelerating arc.
    if(ch===6){
      const arc=Math.sin(Math.PI*t)**2;
      dx.x+=.14*arc;dx.y-=.105*arc;
    }
    frame(dx,34-17*blueprint-6*insertWeight,press?.close??close,press?center:focusPoint,blueprint,extra,tighten,insert);
    if(returnTrack){
      const {start,target,eye,fov}=returnTrack;
      const f=ramp(0,580,performance.now()-start);
      const from=eye.clone().sub(target);
      const to=camera.position.clone().sub(orbit.target);
      const length=mix(from.length(),to.length(),f);
      const turn=new T.Quaternion().setFromUnitVectors(from.normalize(),to.normalize());
      const dir=from.applyQuaternion(new T.Quaternion().slerp(turn,f));
      camera.fov=mix(fov,camera.fov,f);
      orbit.target.lerp(target,1-f);
      camera.position.copy(orbit.target).addScaledVector(dir,length);
      camera.updateProjectionMatrix();updateOrbit();
      if(f>=1)returnTrack=undefined;
    }
  }
  function fit(){
    track=undefined;
    if(box.isEmpty()||!h||!w) return;
    frame(new V(-.42,.41,1),34,0,center);dirty=true;fitted=true;manual=!!reviewEye;
  }
  let saved:{eye:T.Vector3,target:T.Vector3,fov:number}|undefined;
  function compare(view?:CameraMatch,orient=false){
    if(view && !match) {
      saved={eye:camera.position.clone(),target:orbit.target.clone(),fov:camera.fov};
      // Authoring review cameras use Z up and -Y forward at the front view.
      const convert=(p:number[])=>new V(p[0],p[2],-p[1]);
      camera.position.copy(convert(view.eye));orbit.target.copy(convert(view.target));camera.fov=view.fov;
      match=true;orbit.enabled=false;
    } else if(!view && match && saved) {
      camera.position.copy(saved.eye);orbit.target.copy(saved.target);camera.fov=saved.fov;
      match=false;orbit.enabled=true;
    }
    orbit.enabled=!match||orient;
    camera.updateProjectionMatrix();updateOrbit();mark();
  }
  function resize(){
    const oldAspect=camera.aspect;
    w=canvas.clientWidth;h=canvas.clientHeight;
    if(!w||!h) return;
    r.setSize(w,h,false);
    overlay.width=w*r.getPixelRatio();overlay.height=h*r.getPixelRatio();
    ctx.setTransform(r.getPixelRatio(),0,0,r.getPixelRatio(),0,0);
    camera.aspect=w/h;projectionDirty=true;shiftLens(titleSpace);camera.updateProjectionMatrix();
    if(!manual&&!match)fit();
    else if(manual&&!reviewEye&&!match&&!box.isEmpty()&&Math.abs(Math.log(camera.aspect/oldAspect))>.4)
      frame(camera.position.clone().sub(orbit.target),camera.fov,0,center);
    mark();
  }
  const ro=new ResizeObserver(resize); ro.observe(canvas);
  resize();
  const lifetime=new AbortController();
  const pending=new Map<string,Promise<Model|undefined>>();
  async function decode(asset:Asset,signal:AbortSignal){
    const buf=await checkedBytes(asset,signal);
    if(signal.aborted)return;
    const loader=new GLTFLoader();
    const gltf=await loader.parseAsync(buf,"");
    const root=gltf.scene;
    root.updateMatrixWorld(true);
    const items:Item[]=[];
    root.traverse(o=>{
      if(!(o instanceof T.Mesh))return;
      const name=o.userData.name||o.name||o.parent?.name||"Part";
      if(/(^|[_ .-])(proxy|blockout|bbox)([_ .-]|$)/i.test(name)){o.visible=false;return}
      o.castShadow=true;o.receiveShadow=true;
      o.geometry.computeBoundingBox();
      const b=o.geometry.boundingBox!.clone().applyMatrix4(o.matrixWorld);
      // Rotating a local AABB can create a false floor well below the feet.
      const e=o.matrixWorld.elements;
      if((e[1]||e[2]||e[4]||e[6]||e[8]||e[9]) && !(o as T.SkinnedMesh).isSkinnedMesh){
        const attr=o.geometry.getAttribute("position");
        b.makeEmpty();
        const pt=new V();
        for(let v=0;v<attr.count;v++)b.expandByPoint(pt.fromBufferAttribute(attr,v).applyMatrix4(o.matrixWorld));
      }
      const binding=gltf.parser.associations.get(o) as {meshes?:number;primitives?:number}|undefined;
      const slot=binding?.meshes==null?undefined:binding.meshes+"/"+(binding.primitives??0);
      items.push({slot,bounds:b,mesh:o,mask:cutout(o.material),original:o.material,name:readable(name),size:b.getSize(new V()).length(),center:b.getCenter(new V())});
    });
    items.sort((a,b)=>b.size-a.size||a.center.y-b.center.y||a.name.localeCompare(b.name));
    const bounds=new T.Box3();
    for(const i of items) bounds.union(i.bounds);
    const next={root,items,box:bounds,finishes:new CreationFinishes(),perform:takePlayer(root,gltf.animations),contact:contactTexture(items,bounds),detail:undefined as Item|undefined};
    if(disposed||signal.aborted){freeModel(next);return}
    return next;
  }
  function remember(id:string,next:Model){
    models.delete(id);models.set(id,next);
    while(models.size>3){
      // A speculative load must never evict the model currently on screen.
      const victim=[...models.entries()].find(([key,m])=>key!==id && m.root!==model?.root);
      if(!victim)break;
      models.delete(victim[0]);release(victim[1]);
    }
  }
  function linesFor(m:Model,it:Item){
    if(it.lines||it.mask)return;
    it.outline=contours(it.mesh.geometry);
    it.lines=new T.LineSegments(it.outline.geometry,ink);
    it.lines.visible=false;
    it.lines.matrixAutoUpdate=false;it.lines.matrix.copy(it.mesh.matrixWorld);
    it.lines.renderOrder=1;m.root.add(it.lines);
    it.lines.matrix.premultiply(m.root.matrixWorld.clone().invert());
  }
  // Speculate only on a verified checkpoint in the selected playback. No
  // scene swaps, evidence updates, unpinned reads or discarded retry events.
  function prepare(asset:Asset){
    const id=asset.hash;
    if(!id||disposed||models.has(id)||pending.has(id)||pending.size>=2)return;
    const job=decode(asset,lifetime.signal).then(next=>{
      if(next&&!disposed)remember(id,next);
      return next;
    });
    pending.set(id,job);
    // Keep an error for the first actual load. Only Retry should re-fetch.
    job.then(()=>pending.delete(id),()=>{});
  }
  async function supportsLayers(asset:Asset,blueprint:SolvedBlueprint|null){
    if(!asset.hash||disposed)return false;
    prepare(asset);
    const candidate=models.get(asset.hash)??await pending.get(asset.hash);
    return !!candidate&&!disposed&&!!assemblyLayers(candidate.items,candidate.box,blueprint);
  }
  function prepareContours(asset:Asset){
    const next=models.get(asset.hash||asset.url);
    if(!next)return;
    // Spread this work across reference frames rather than blocking the cut.
    const until=performance.now()+2;
    for(const it of next.items){
      if(it.mask||it.lines)continue;
      linesFor(next,it);
      if(performance.now()>=until)break;
    }
  }
  // Build the expensive surface pipelines ahead of the wipe. Use the same
  // geometry, light rig and materials, without changing the displayed scene.
  // One material per frame, one compilation at a time, bounded by the model.
  const coated=new WeakSet<T.Material>(),lit=new WeakSet<T.Material>();
  let compiling:Promise<void>|undefined;
  function compile(probe:T.Group|T.Scene){
    compiling=r.compileAsync(probe,camera,scene).catch(()=>{
      // The real render remains authoritative, including error handling.
    }).finally(()=>{compiling=undefined});
  }
  let formsPrepared=false;
  function prepareForm(){
    if(disposed||compiling||formsPrepared)return;
    formsPrepared=true;
    const probe=new T.Group();
    const shape=floor.geometry;
    // The assembled geometry is still downloading on slow links. Compile the
    // shared drawing and section materials against their basic vertex layout.
    for(const material of [navy,clay,brush.ceramic]){
      const sample=new T.Mesh(shape,material);
      sample.frustumCulled=false;sample.receiveShadow=true;
      probe.add(sample);
    }
    for(const material of [ink,ghost,brush.contour]){
      const lines=new T.LineSegments(shape,material);
      lines.frustumCulled=false;
      probe.add(lines);
    }
    scene.environment=null;
    compile(probe);
  }
  function prepareFinish(asset:Asset,lighting:boolean){
    const id=asset.hash||asset.url;
    if(disposed||compiling||!key.castShadow)return;
    const m=models.get(id);
    if(!m)return;
    if(!lighting)paletteFor(m);
    else m.finishes.mount(asset,m.root,m.items);
    const prepared=lighting?lit:coated;
    for(const it of m.items){
      const src=lighting?m.finishes.map.get(it.mesh)??it.original:it.original;
      if(Array.isArray(src)||prepared.has(src))continue;
      prepared.add(src);
      // Let Three compile the exact shadow/render state for the next
      // stage. A separate lit scene leaves the current exposure untouched.
      const mix=lighting?undefined:brush.coat(src);
      const probe=new T.Scene();
      if(probe instanceof T.Scene){
        env??=createStudioLightTentEnv(r);
        probe.environment=env;
      }
      for(const material of mix?[mix,src]:[src]){
        const sample=new T.Mesh(it.mesh.geometry,material);
        sample.frustumCulled=false;sample.receiveShadow=it.mesh.receiveShadow;
        probe.add(sample);
      }
      compile(probe);
      break;
    }
  }
  async function load(asset:Asset|undefined, data:SolvedBlueprint|null, signal:AbortSignal, priorRoot?:Asset) {
    let next:Model|undefined;
    if(asset){
      const id=asset.hash||asset.url;
      next=models.get(id);
      if(!next){
        const job=pending.get(id);
        if(job){
          try { next=await job } finally { pending.delete(id) }
        }else next=await decode(asset,signal);
      }
      if(!next||disposed||signal.aborted)return;
      remember(id,next);
      next.finishes.mount(asset,next.root,next.items);
    }
    if(disposed||signal.aborted)return;
    // Preserve completed nodes when child geometry arrives. The same node
    // ordering must also work after jumping directly to the assembly beat.
    let carry=0;
    if(next && priorRoot) {
      const prev=models.get(priorRoot.hash||priorRoot.url);
      let names:string[];
      if(prev) names=prev.items.map(i=>i.name);
      else {
        const buf=await checkedBytes(priorRoot,signal);
        if(signal.aborted)return;
        const json=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,20,new DataView(buf).getUint32(12,true))));
        names=json.nodes.filter((n:{mesh?:number})=>n.mesh!=null).map((n:{name:string})=>readable(n.name||""));
      }
      const actual=new Set(names);
      const completed=next.items.filter(i=>actual.has(i.name));
      if(completed.length<next.items.length){
        carry=completed.length;
        next={...next,palette:undefined,pattern:undefined,items:[...completed,...next.items.filter(i=>!actual.has(i.name))]};
      }else carry=completed.length;
    }
    lift?.layout(0);lift=undefined;
    chosen=closeFinish=undefined;focusFinish=highlighted=-1;
    baseCount=carry;
    if(model){model.perform.clear();scene.remove(model.root)}
    model=next;
    recorded=model&&!baseCount?constructionScore(asset?.construction,model.items.map(i=>i.slot)):undefined;
    if(model)scene.add(model.root);
    direction=undefined;
    bp=data;diagram=boxFor(bp);
    motionFootprint?.dispose();motionFootprint=undefined;
    movingPart=undefined;movingIndex=-1;movement.clear();
    if(model)model.detail=selectDetail(model.items,model.box,new Set(bp?.joints?.flatMap(j=>j.part_ids)||[]));
    box=model?.box||diagram;
    if(!baseCount && model)lift=assemblyLayers(model.items,box,bp);
    if(!box.isEmpty()){
      box.getCenter(center);box.getSize(size);extent=Math.max(size.x,size.y,size.z,.0001);
      floor.position.copy(center);floor.position.y=box.min.y-extent*.00032;floor.scale.setScalar(10*extent);
      grounding.position.copy(floor.position);grounding.scale.setScalar(floorExtent*extent);
      if(model?.contact){
        grounding.material.map=model.contact;
        grounding.material.needsUpdate=true;
      }
      const c=key.shadow.camera;c.left=c.bottom=-extent*1.15;c.right=c.top=extent*1.15;
      c.near=extent*.03;c.far=extent*9;c.updateProjectionMatrix();
      key.shadow.normalBias=extent*.001;
      rim.position.copy(center).addScaledVector(new V(1,1,-2),extent);rim.target.position.copy(center);
      key.target.position.copy(center);
      camera.near=extent*.012;camera.far=extent*45;camera.updateProjectionMatrix();
      orbit.minDistance=extent*.06;orbit.maxDistance=extent*25;
      focusPoint.copy(center);
      if(model?.items.length){
        const sum=new V(); let total=0;
        for(const part of model.items){
          const weight=Math.sqrt(Math.min(.5,part.size/extent));
          sum.addScaledVector(part.center,weight);total+=weight;
        }
        if(total>0)focusPoint.lerp(sum.divideScalar(total),.95);
      }
      const sub=new T.Box3();
      if(model){
        for(const item of model.items.slice(baseCount))sub.union(item.bounds)
        for(const item of model.items){
          item.pour=sweep(item.bounds,sub.isEmpty()?box:sub,false);
          item.finish=sweep(item.bounds,box,true);
        }
      }
      if(!fitted)fit();
    }
    dirty=true;
  }
  function project(pt:T.Vector3){
    const p=pt.clone().project(camera);
    return [(1+p.x)*w/2,(1-p.y)*h/2];
  }
  function measure(t=1,alpha=1,inkTime=1){
    if(box.isEmpty())return;
    // A solved allowance can be larger than the result or be anchored at a
    // different origin. A leader on geometry measures that geometry only.
    const {min:a,max:b}=box;
    let dimIndex=0;
    const occupied:{x:number;y:number;w:number}[]=[];
    function place(x:number,y:number,width:number){
      if(width>w-8)return;
      const cx=Math.max(4+width/2,Math.min(w-width/2-4,x));
      for(const dy of [0,-25,25,-50,50,-75,75]){
        const cy=Math.min(h-13,Math.max(13,y+dy));
        if(occupied.some(r=>Math.abs(r.y-cy)<24&&Math.abs(r.x-cx)<(r.w+width)*.5+4))continue;
        occupied.push({x:cx,y:cy,w:width});
        return [cx,cy];
      }
    }
    const dims=(p:T.Vector3,q:T.Vector3)=>{
      const a0=.035+dimIndex++*.115;
      const growth=ramp(a0,a0+.24,t);
      if(!growth)return;
      ctx.globalAlpha=alpha*sat(growth*5);
      const [x,y]=project(p),[u,v]=project(q),l=Math.hypot(u-x,v-y);
      if(l<60||l>Math.max(w,h)*1.5)return;
      const mx=(x+u)/2,my=(y+v)/2;
      const sign=((mx-w/2)*(y-v)+(my-h/2)*(u-x))<0?-1:1;
      const dx=sign*(y-v)/l,dy=sign*(u-x)/l;
      const offset=Math.max(7,Math.min(22,mx, w-mx,my,h-my));
      ctx.strokeStyle="#6fd8ff";ctx.lineWidth=1;
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+dx*offset,y+dy*offset);ctx.lineTo(mix(x,u,growth)+dx*offset,mix(y,v,growth)+dy*offset);
      if(growth>.95)ctx.lineTo(u,v);
      for(const [i,j] of [[x,y],[mix(x,u,growth),mix(y,v,growth)]]){
        ctx.moveTo(i+dx*(offset-4)-dy*4,j+dy*(offset-4)+dx*4);
        ctx.lineTo(i+dx*(offset+4)+dy*4,j+dy*(offset+4)-dx*4);
      }
      ctx.stroke();
      ctx.globalAlpha=alpha*ramp(.55,1,growth);
      const label=+(p.distanceTo(q)/unit(bp)).toFixed(2)+" "+(bp?.units||"mm");
      ctx.font="500 12px ui-monospace,monospace";ctx.textAlign="center";
      const width=ctx.measureText(label).width+16;
      // On a narrow screen the middle of the height ruler crosses the
      // widest part of the print. Label it beside the hanger instead.
      const shift=w<560 && dimIndex===2 && model?.plate ? .32 : 0;
      const boxAt=place(mx+dx*offset+shift*(u-x),my+dy*offset+shift*(v-y),width);
      if(!boxAt)return;
      const [cx,cy]=boxAt;
      ctx.fillStyle="#0b315d";ctx.fillRect(cx-width/2,cy-10,width,20);
      ctx.save();
      ctx.fillStyle="#d2f5ff";ctx.fillText(label,cx,cy+4);ctx.restore();
    };
    const nearX=camera.position.x>center.x?b.x:a.x;
    const farX=nearX===b.x?a.x:b.x;
    const nearZ=camera.position.z>center.z?b.z:a.z;
    const floorY=camera.position.y>center.y?a.y:b.y;
    dims(new V(a.x,floorY,nearZ),new V(b.x,floorY,nearZ));
    dims(new V(farX,a.y,nearZ),new V(farX,b.y,nearZ));
    dims(new V(nearX,floorY,nearZ),new V(nearX,floorY,nearZ===b.z?a.z:b.z));
    const alignment=model?1-ramp(.115,.26,inkTime):1;
    if(alignment>0 && bp?.parts?.length){
      // Before geometry exists we know only the solved reference points.
      // Project each onto the real floor of this envelope, never draw
      // a guessed cuboid or pull outlines from another run.
      const units=unit(bp),reserved:Array<[number,number]>=[];
      // Distinct anchors may project onto the same row in a label column.
      const rows = {left:[] as number[], right:[] as number[]};
      let count=0;
      ctx.save();
      ctx.font="500 11px ui-monospace,monospace";
      for(const part of bp.parts){
        if(part.parent||!part.pos||count>=8)continue;
        const anchor=new V(...part.pos).multiplyScalar(units);
        const [x,y]=project(anchor),[x0,y0]=project(anchor.clone().setY(a.y));
        if(x<10||x>w-10||y<20||y>h-22)continue;
        if(reserved.some(([p,q])=>Math.hypot(x-p,y-q)<Math.min(54,w*.08)))continue;
        reserved.push([x,y]);
        const grow=ramp(.11+.055*count,.48+.055*count,t);count++;
        ctx.globalAlpha=alpha*grow*alignment;
        ctx.strokeStyle="#a2e7ffab";ctx.setLineDash([3,5]);
        ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(x,y);ctx.stroke();
        ctx.setLineDash([]);ctx.strokeStyle="#abecff";
        ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.stroke();
        if(w<760)continue;
        const text=readable(part.id),side=x>w*.54?1:-1;
        const left=side===1?w*.775:w*.205;
        const width=ctx.measureText(text).width;
        const near=Math.min(h-36,Math.max(42,y));
        const column=side===1?rows.right:rows.left;
        const targetY=[0,-18,18,-36,36,-54,54].map(offset=>near+offset)
          .find(row=>row>=42 && row<=h-36 && column.every(other=>Math.abs(row-other)>=16));
        if(targetY===undefined)continue;
        const endX=side===1?Math.min(w-width-12,left):Math.max(12+width,left);
        if(Math.abs(x-endX)<22)continue;
        column.push(targetY);
        ctx.globalAlpha=alpha*grow*alignment*.55;
        ctx.beginPath();ctx.moveTo(x+side*6,y);ctx.lineTo(endX-side*7,targetY);ctx.stroke();
        ctx.globalAlpha=alpha*grow*alignment;ctx.fillStyle="#cff3ff";ctx.textAlign=side===1?"left":"right";
        ctx.fillText(text,endX,targetY+4);
      }
      ctx.restore();
    }
    ctx.globalAlpha=model?alpha*ramp(.69,.88,inkTime):0;
    // The joint's own pivot and axis are in blueprint units.
    for (const j of (bp?.joints||[]).slice(0,4)){
      if(!j.pivot || !j.axis)continue;
      const from=new V(...j.pivot).multiplyScalar(unit(bp));
      const [x,y]=project(from),[u,v]=project(from.clone().addScaledVector(new V(...j.axis).normalize(),extent*.14));
      ctx.beginPath();ctx.strokeStyle="#ffcb75";ctx.arc(x,y,3,0,Math.PI*2);ctx.moveTo(x,y);ctx.lineTo(u,v);ctx.stroke();
      ctx.fillStyle="#ffdc92";ctx.textAlign="left";
      if(w>550){
        const tx=readable(j.id), tw=ctx.measureText(tx).width;
        const side=u>w/2?1:-1,tx0=side>0?Math.min(w-tw-12,u+42):Math.max(12,u-42-tw);
        const target=place(tx0+tw/2,v-25,tw+12);
        if(!target)continue;
        const ty=target[1];
        const endX=side>0?tx0-6:tx0+tw+6;
        ctx.beginPath();ctx.moveTo(u,v);ctx.lineTo(endX,ty);ctx.stroke();
        ctx.fillStyle="#092344";ctx.fillRect(tx0-6,ty-10,tw+12,21);
        ctx.fillStyle="#ffe3a1";ctx.fillText(tx,tx0,ty+4)
      }
    }
  }
  function nib(p:T.Vector3,building:boolean){
    const [x,y]=project(p);
    if(x<0||x>w||y<0||y>h)return;
    ctx.save();ctx.translate(x,y);
    const trail=ctx.createRadialGradient(0,0,2,0,0,18);
    trail.addColorStop(0,building?"#62e5ffc0":"#ffda9499");trail.addColorStop(1,"#5db8ff00");
    ctx.fillStyle=trail;ctx.fillRect(-18,-18,36,36);
    ctx.lineWidth=1;ctx.strokeStyle=building?"#0865b8":"#ffdd92";ctx.fillStyle=building?"#23b9ef":"#fff2ba";
    ctx.beginPath();ctx.arc(0,0,3,0,Math.PI*2);ctx.fill();
    ctx.beginPath();ctx.arc(0,0,6,0,Math.PI*2);ctx.stroke();
    for(let j=0;j<4;j++){ctx.rotate(Math.PI/2);ctx.beginPath();ctx.moveTo(9,0);ctx.lineTo(16,0);ctx.stroke()}
    ctx.restore();
  }
  let chosen:Item|undefined;
  let suppress=false;
  function clearSelection(){
    chosen=undefined;dirty=true;
  }
  function pick(x:number,y:number){
    if(!model||!w||!h||chapter<2||match)return;
    const ray=new T.Raycaster();
    ray.setFromCamera(new T.Vector2(2*x-1,1-2*y),camera);
    const objects=new Map<T.Object3D,Item>(model.items.filter(f=>f.mesh.visible).map(f=>[f.mesh,f]));
    for(const hit of ray.intersectObjects([...objects.keys()],false)){
      const item=objects.get(hit.object);
      if(!item||item.mask&&!item.mask.covers(hit.uv))continue;
      const name=item.mesh.userData.name||item.mesh.name||item.mesh.parent?.name||item.name;
      const {partId}=matchMesh(bp?.parts||[],name,item.mesh);
      const unitScale=1/unit(bp);
      const point=hit.point.clone();
      const normal=hit.face?.normal.clone().applyNormalMatrix(new T.Matrix3().getNormalMatrix(item.mesh.matrixWorld))||new V(0,1,0);
      // Pins belong to the source pose. Undo rigid world transforms,
      // and never convert a deformed/skinned selection by guessing.
      if(model.perform.active){
        const revert=model.perform.undo(item.mesh);
        if(!revert||"isSkinnedMesh" in item.mesh||item.mesh.morphTargetInfluences?.length)return;
        point.applyMatrix4(revert);
        normal.applyNormalMatrix(new T.Matrix3().getNormalMatrix(revert));
      }
      point.multiplyScalar(unitScale);
      chosen=item;dirty=true;
      return {name:item.name,part:partId,point:point.toArray(),normal:normal.toArray(),units:bp?.units||"mm",
        size:item.bounds.getSize(new V()).multiplyScalar(unitScale).toArray()};
    }
    clearSelection();
  }
  let shown=0, label="",detail="";
  const lighting=(v:number)=>v.toFixed(2);
  // Use a visible point of the selected colour for the macro camera.
  // Avoid aiming at the empty centre of a ring or through intervening parts.
  function colourDetail(index:number){
    if(!model||index<0||!model.palette)return;
    const items=model.items,group=model.palette.assignment;
    const samples=items.filter((p,i)=>group[i]===index).sort((a,b)=>b.size-a.size);
    const objects=items.map(x=>x.mesh);
    const ray=new T.Raycaster();
    for(const item of samples.slice(0,4)){
      const pos=item.mesh.geometry.getAttribute("position");
      if(!pos)continue;
      for(let i=0;i<4;i++){
        const point=i?new V().fromBufferAttribute(pos,Math.floor(pos.count*i/4)).applyMatrix4(item.mesh.matrixWorld):item.center;
        ray.set(camera.position,point.clone().sub(camera.position).normalize());
        const hit=ray.intersectObjects(objects,false)[0];
        if(hit?.object!==item.mesh||item.mask&&!item.mask.covers(hit.uv))continue;
        return {...item,center:hit.point.clone(),size:Math.min(.19*extent,.86*item.size)};
      }
    }
  }
  let closeFinish:Item|undefined;
  function layers(item:Item|undefined){
    if(!item)return "";
    const materials=[item.original].flat().filter(m=>m instanceof T.MeshStandardMaterial);
    const list:string[]=[];
    if(materials.some(m=>m.map))list.push("Colour");
    if(materials.some(m=>m.normalMap))list.push("Normal");
    if(materials.some(m=>m.roughnessMap))list.push("Roughness");
    if(materials.some(m=>m.metalnessMap))list.push("Metalness");
    return list.length?list.join(" · "):"Material parameters";
  }

  let previewLight:LightAngles|undefined;
  let lamp={az:0,elevation:0}, enabled=true;
  const cameraYaw=()=>Math.atan2(camera.position.x-orbit.target.x,camera.position.z-orbit.target.z);
  let lastStill=false;
  let motionFootprint:ReturnType<typeof movingContact>;
  let movingPart:Item|undefined,movingIndex=-1;
  // Keep the same subject across all frames, including when it crosses the
  // centre of the shot. Resolve visibility in the actual rest pose once.
  function motionSubject(index:number){
    if(!model||movingIndex===index)return movingPart;
    model.perform.clear();
    movingIndex=index;
    lift?.layout(0);
    model.root.updateMatrixWorld(true);
    motionFootprint?.dispose();motionFootprint=undefined;
    const owners=model.perform.bodies(index);
    if(model.contact)motionFootprint=movingContact(scene,grounding,model.items,model.box,owners);
    const candidates=new Set(owners.keys());
    movement=candidates;
    movingPart=selectDetail(model.items,model.box,new Set(),candidates);
    dirty=true;
    return movingPart;
  }
  let lastReplayTime:number|undefined;
  function render(ch:number,t:number,still=false,take?:TakeCursor,titleRoom=0,liveSeconds=0,replayTime?:number){
    if(replayTime!==lastReplayTime){lastReplayTime=replayTime;dirty=true}
    const time=replayTime??0;
    const replay=replayTime!==undefined&&!still&&!manual&&!match;
    const tailoring=replay&&ch>=2&&ch<=4&&!(ch===3&&baseCount>0)&&!(ch===4&&focusFinish>=0);
    const fabric=tailoring&&model?patternFor(model)??undefined:undefined;
    // The assembly tells us more than its silhouette. A slim shoulder
    // bag with raised clips can also pass the geometric relief test.
    if(model&&tailoring&&!fabric&&model.plate===undefined)
      model.plate=plateDrawing(model.items,model.box)??null;
    const batch=tailoring?(ch===4?recorded?.coat:recorded?.form):undefined;
    const passTime=ch===2?sat(time/.7):ch===4?sat(t/.91):sat((t-.035)/(lift?.435:.92));
    const passClock=ch===3?.65*passTime+.35*ramp(0,1,passTime):passTime;
    const passIndex=batch&&passClock<1?Math.floor(passClock*batch.times.length):-1;
    const plate=ch===2&&replay&&!batch&&!fabric?model?.plate:null;
    const interpret=model&&tailoring&&!fabric&&(!model.plate||batch)&&!baseCount;
    if(model&&interpret&&direction===undefined)direction=creationDirection(model.items,model.box,bp)??null;
    const story=interpret?direction??undefined:undefined;
    const press=ch===2?(plate?platePose(time):fabric?fabricPose(fabric,time):story?.pose(time)):undefined;
    if(liveSeconds!==survey){
      if(survey>0 && liveSeconds===0 && !manual&&!match&&!still&&!returnTrack){
        returnTrack={start:performance.now(),eye:camera.position.clone(),target:orbit.target.clone(),fov:camera.fov};
      }
      survey=liveSeconds;dirty=true;
    }
    shiftLens(ch===6&&!match?titleRoom:0);
    const subject=take&&ch===6&&!match?motionSubject(take.index):undefined;
    const following=take?.follow?subject:undefined;
    if(model?.perform.seek(ch===6&&!match?take:undefined)){
      dirty=true;
    }
    glide(still);
    if(still!==lastStill){lastStill=still;dirty=true}
    if(ch!==chapter||progress!==t){dirty=true;chapter=ch;progress=t}
    const drawn=!!(dirty||returnTrack) && ch>1 && w>0 && h>0;
    if(drawn){
      dirty=false;
      ctx.globalAlpha=1;
      ctx.clearRect(0,0,w,h);
      direct(ch,t,still,take,press,fabric,story);
      canvas.style.opacity=press?String(press.exposure):"";
      dirty=false;
      camera.updateMatrixWorld();
      let tip:T.Vector3|undefined;
      const drawing=ch===2,building=ch===3,finishing=ch===4;
      const light=ch===5?ramp(.10,.87,t):ch>5?1:0;
      const accent=ch===5?Math.sin(Math.PI*ramp(.01,.89,t))**2:0;
      const section=building&&baseCount>0?sat((t-.24)/.72):sat((t-.035)/(building && lift ? .435 : .92));
      const travel=.65*section+.35*ramp(0,1,section);
      if(ch>=5)model?.finishes.light(light);
      const styled=ch>=5?model?.finishes.map:undefined;
      canvas.dataset.surfaceCount=String(styled?.size||0);
      const stageLight=ch===5?ramp(.24,.96,t):ch>5?1:0;
      const list=model?.items||[];
      if(drawing&&!story&&model&&model.study===undefined&&w>=960&&h>=464){
        for(const item of list)linesFor(model,item);
        model.study=projectStudy(list,box)||null;
      }
      const n=list.length;
      const palette=finishing&&model?paletteFor(model):undefined;
      highlighted=-1;
      if(ch>=4&&!env)env=createStudioLightTentEnv(r);
      const spec=bp?.lighting;
      const sky=spec?.environment, sun=spec?.sun;
      // Keep enough diffuse reflection to distinguish dark fabric from
      // black metal during the sweep. Resolve to the recorded light rig.
      const bounce=finishing?.18*ramp(0,.23,t):ch===5?.18*(1-light):0;
      scene.environment=bounce>0||light>0?env!:null;
      scene.environmentIntensity=bounce+stageLight*(sky?.intensity??.64);
      const fill=finishing?ramp(.02,.56,t):ch===5?1-light:0;
      hemi.intensity=mix(1.11+1.24*fill,sky?.hemi_intensity??.62,light)*(1-.21*accent);
      const dest=new V(...(sun?.dir||[-.6,.58,.56] as [number,number,number])).normalize().multiplyScalar(3.1);
      const initial=new V(-2.34,3.45,2.10);
      // Swing a grazing key across the real materials, then settle exactly
      // on the project's authored lighting. Never affect exported geometry.
      initial.lerp(new V(-3.6,2.62,1.55),insertWeight).lerp(dest,light);
      initial.x+=4.95*accent;
      initial.z-=3.1*accent;
      enabled=!!(sun?.enabled!==false && (sun?.intensity??2.7)>0);
      if(ch===5&&previewLight)initial.set(...worldLight(previewLight)).multiplyScalar(3.1);
      lamp=screenLight(initial.x,initial.y,initial.z,cameraYaw());
      key.position.copy(center).addScaledVector(initial,extent);
      key.intensity=mix(2.35,sun?.enabled===false?0:sun?.intensity??2.7,light)*(1+.27*accent);
      key.color.set(0xffffff).lerp(new T.Color(sun?.color||"#ffedd3"),light);
      if(ch===5&&previewLight){
        // Preview only. Let the hand-held key read clearly over the tent.
        key.intensity=(sun?.intensity??2.7)*1.28;
        hemi.intensity*=.62;
        scene.environmentIntensity*=.72;
      }
      const contactFade=building&&!baseCount?ramp(.07,.46,t):1;
      floor.visible=!drawing;floor.material.opacity=contactFade*(.026+.048*accent);
      grounding.visible=!drawing&&!!model?.contact;
      grounding.material.opacity=contactFade*mix(.84,.75,light);
      if(motionFootprint&&model){
        motionFootprint.draw(model.perform.active&&take?take.mix:0,model.perform.undo);
      }
      rim.intensity=mix(.94,sky?.rim_intensity??1.25,stageLight)+accent*1.6+bounce*2.1;
      r.toneMappingExposure=mix(.98,spec?.exposure??.94,stageLight)*(1-.16*insertWeight);
      r.toneMapping=(spec?.tone_mapping==="agx")?T.AgXToneMapping:T.ACESFilmicToneMapping;
      // Until the compiler supplies contours, plot measured axes only.
      shown=0;label="";
      const prior=building?baseCount:0;
      if(lift&&building&&model)for(const item of list)linesFor(model,item);
      lift?.layout(building&&!still?sat((t-.5)*2):0,batch?.assembly??story?.pieces);
      const dynamic=building&&prior>0;
      const outlineAlpha=drawing?1:building&&!dynamic?1-ramp(.025,.34,t):0;
      ghost.opacity=story?.13:.075;
      const strokeTimes=(i:number)=>{
        const rank=(i-prior)/Math.max(n-prior,1);
        const begin=(dynamic?.02:.125)+(dynamic?.74:.64)*Math.pow(rank,.67);
        const span=.13+.18*Math.pow(1-rank,3);
        return sat(((dynamic?t*3.2:t)-begin)/span)
      };
      const patternTime=drawing&&press?press.ink:building&&fabric?travel*fabric.clayEnd:travel;
      const sweepTime=building?travel:passTime;
      const printCue=batch?.pieces[fabric?.pieces.findIndex(p=>p.ink)??-1];
      const printing=printCue&&finishing?ramp(printCue.start+.32*(printCue.end-printCue.start),printCue.end,passTime):fabric?.amount("print",patternTime)??0;
      let hot=-1, activeItem:Item|undefined;
      for(let k=0;k<n;k++){
        const it=list[k],o=it.mesh;
        const piece=fabric?.pieces[k];
        const stamp=piece?.ink;
        const step=story?.pieces[k];
        const sweepData=step?(finishing?step.coat:step.form):piece?(finishing?piece.finish:piece.section):building?it.pour!:it.finish!;
        const groupId=palette?.assignment[k]??-1;
        const group=palette?.groups[groupId];
        const focused=finishing&&focusFinish>=0;
        const cue=batch?.pieces[k];
        const observed=stamp&&cue?.base?cue.base:cue;
        const progress=observed?sat((sweepTime-observed.start)/(observed.end-observed.start)):step?sat((patternTime-step.cue.start)/(step.cue.end-step.cue.start)):0;
        const brushTime=observed||step?(drawing?sat((progress-.24)/.76):progress):piece&&fabric?fabric.amount(piece.role,patternTime):focused?(groupId===focusFinish?1:0):group?localTime(group,travel):travel;
        const fraction=building&&k<prior?1:sweepData.move(brushTime);
        if(building&&lift)sweepData.plane.w-=lift.records[k].band.offset*sweepData.plane.y;
        const card=it.mask?.solidClay;
        const pending=building&&fraction<1;
        if(drawing||pending)linesFor(model!,it);
        if(it.trace)it.trace.visible=false;
        const pathTime=(step||observed)&&drawing?sat(progress*1.22):press?1:strokeTimes(k);
        if(it.lines) {
          it.lines.visible=drawing||pending;
          if(it.lines.visible){
            const eye=o.worldToLocal(camera.position.clone());
            it.outline!.update(eye);
            const partial=(drawing||dynamic)&&pathTime<1;
            const traceable=!story||(n<160&&it.outline!.geometry.drawRange.count<60000);
            // A multiply tessellated zipper would look complete from the
            // first frame if every hidden edge contributed to the ghost.
            if(drawing&&piece){
              const guide=piece.role==="panel"||piece.role==="strap";
              it.lines.visible=fraction>0||guide;
              it.lines.material=piece.role==="panel"||fraction===1?ink:fraction===0?ghost:brush.stitch;
            }else it.lines.material=partial?ghost:drawing?ink:dynamic?brush.hatch:brush.contour;
            if(building||drawing&&piece)brush.set(it.lines,sweepData)
            if(partial&&pathTime>0&&traceable){
              if(!it.path||!it.eye?.equals(eye)){
                it.eye=eye.clone();
                it.path?.geometry.dispose();
                it.path=penPath(it.outline!.geometry);
                if(!it.trace){
                  it.trace=new T.LineSegments(it.path.geometry,ink);
                  it.trace.matrixAutoUpdate=false;it.trace.matrix.copy(it.lines.matrix);
                  it.trace.renderOrder=2; it.trace.frustumCulled=false;
                  model!.root.add(it.trace)
                }else it.trace.geometry=it.path.geometry;
              }
              it.trace!.material=dynamic?brush.pencil:ink;
              const last=it.path.write(pathTime);
              it.trace!.visible=true;
              if(last&&it.size>hot){
                tip=last.clone().applyMatrix4(o.matrixWorld);hot=it.size;label=it.name;
              }
            }
          }
        }
        o.visible=true;
        o.castShadow=!drawing&&(!pending||fraction>0);
        if(drawing){
          if(step){
            brush.set(o,sweepData);
            o.visible=!!it.mask||fraction>0;
            if(it.mask)o.material=fraction<.5?it.mask.pending:it.mask.drawn;
            else o.material=fraction>=1?navy:brush.cloth;
          }else if(piece){
            brush.set(o,sweepData);
            o.visible=fraction>0;
            if(stamp&&printing>0){
              stamp.section.move(printing);
              brush.set(o,stamp.section);
              o.material=brush.print(stamp.src,stamp.ground,false).ink;
            }else if(it.mask)o.material=fraction<.5?it.mask.pending:it.mask.drawn;
            else o.material=fraction>=1?navy:brush.cloth;
          }else o.material=it.mask?(pathTime<.5?it.mask.pending:it.mask.drawn):navy;
        }
        else if(building){
          brush.set(o,sweepData);
          o.visible=!dynamic||fraction>0;
          if(it.mask) {
            o.material=fraction>=1?it.mask.solidClay:fraction<=0?it.mask.drawn:
              brush.maskedClay(it.mask.solidClay,it.mask.drawn.map!);
          }else if(stamp&&fraction<1)o.material=brush.print(stamp.src,stamp.ground,false).clay;
          else o.material=fraction>=1?clay:dynamic?brush.addPart:fraction<=0?navy:brush.ceramic;
        }else if(finishing&&stamp&&fraction>0&&printing<1){
          if(printing>0)stamp.section.move(printing);
          brush.set(o,printing>0?stamp.section:sweepData);
          o.material=brush.print(stamp.src,stamp.ground,printing>0).material;
        }else if(finishing&&fraction<1){
          brush.set(o,sweepData);
          const mixed=fraction>0&&!Array.isArray(it.original)?brush.coat(it.original):undefined;
          o.material=mixed||(fraction<.5?(card||clay):it.original);
        }else o.material=styled?.get(o)??it.original;
        if(building||finishing){
          if(fraction>=1&&!(finishing&&stamp&&printing<1))shown++;
          const progress=finishing&&stamp&&printing>0?printing:fraction;
          const score=it.size**.3*(1-Math.abs(2*progress-1));
          if(progress>0&&progress<1&&score>hot){
            activeItem=it;label=piece?.name??it.name;hot=score;highlighted=groupId;
          }
        }
      }
      const activeFinish=palette?.groups[focusFinish];
      if(story&&building&&travel<1)label=story.caption(travel,3);
      else if(story&&finishing&&travel<1)label=story.caption(travel,4);
      else if(fabric&&finishing&&travel<1)label=fabric.label(travel,true);
      else if(activeFinish)label=activeFinish.name;
      else if(!story&&!fabric&&insertWeight>.4&&model?.detail&&palette){
        activeItem=model.detail;
        label=activeItem.name;
        highlighted=palette.assignment[list.indexOf(activeItem)]??-1;
      }
      if(lift&&building&&t>.50&&t<.97){
        const rising=lift.records.filter(r=>r.band.offset>extent*.0001);
        if(rising.length)label=rising.length+(rising.length===1?" piece in motion":" pieces in motion");
      }
      if(!drawing&&!label)label=shown===n?(building?"Form complete":"Surfaces applied"):dynamic?"Fitting new parts":building?"Forming clay":"Preparing surfaces";
      detail=activeFinish?"Similar colours · "+activeFinish.count+(activeFinish.count===1?" piece":" pieces"):
        finishing?layers(activeItem):ch===5?
        "Key "+lighting(key.intensity)+"  ·  Environment "+lighting(scene.environmentIntensity)+"  ·  Exposure "+lighting(r.toneMappingExposure):"";
      if(model?.perform.active){
        // Synchronous WebGPU renders must advance the skinning frame ID.
        const renderer=r as unknown as {inspector?:{nodeFrame?:{update?:()=>void}}};
        renderer.inspector?.nodeFrame?.update?.();
      }
      if(plate&&press){
        renderPlate(plate,time,()=>r.render(scene,camera));
        tip=drawPlate(ctx,plate,time,camera,w,h);
        label=press.label;
      }else if(fabric&&press&&model){
        openFabric(model.root,center,time,()=>r.render(scene,camera));
        label=press.label;
      }else{
        r.render(scene,camera);
        if(story&&press)label=press.label;
      }
      if(outlineAlpha>0){
        ctx.save();
        if(press)measure(ramp(0,.31,time),1,story?press.ink:1);
        else measure(drawing?ramp(0,model?.85:.145,t):1,outlineAlpha,drawing?t:1);
        ctx.restore();
      }
      if(!manual&&!match&&outlineAlpha>0&&model?.study&&!chosen&&!fabric&&!story){
        const p=model.detail?.center;
        const left=p&&(p.x-center.x)+.42*(p.z-center.z)>=0;
        drawStudy(ctx,model.study,camera,box,w,h,left?-1:1,drawing?t:1,outlineAlpha);
      }
      if(tip)nib(tip,building);
      const undo=following&&model?.perform.active?model.perform.undo(following.mesh):undefined;
      const tracked=following&&undo?{...following,center:following.center.clone().applyMatrix4(undo.invert())}:undefined;
      if(batch&&sweepTime<1){
        const i=batch.pieces.findIndex(c=>c&&sweepTime>=c.start&&sweepTime<c.end);
        if(i>=0)label=fabric?.pieces[i]?.ink&&finishing?"Applying the print":
            (fabric?.pieces[i]?.name??story?.pieces[i]?.cue.name??list[i].name);
      }
      const detailPart=tracked||chosen||(activeFinish?closeFinish:story?.focus?list[story.focusIndex]:model?.detail);
      const heightOffset=building&&lift&&detailPart?lift.records[list.indexOf(detailPart)]?.band.offset:0;
      const closeUp=detailPart&&heightOffset?{...detailPart,center:detailPart.center.clone().add(new V(0,heightOffset,0))}:detailPart;
      const focus=!!(activeFinish&&closeFinish&&h>360);
      const side=tracked&&following
        ? h<315&&w>=600?-1
        : w<740?(following.center.x>=center.x?-1:1)
        : (following.center.x>=center.x?1:-1)
        : focus?(model?.detail&&model.detail.center.x-center.x+.42*(model.detail.center.z-center.z)>=0?1:-1):undefined;
      const pin=closeUp&&!(drawing&&story)&&!(finishing&&(fabric?.print||story?.focus))&&!match&&(!model?.perform.active||tracked)&&(tracked||chosen||focus||(!manual&&!suppress&&!still))?detailPosition(w,h,closeUp,camera,box,ch,t,!!chosen||focus||!!tracked,side):undefined;
      // Retract the loupe as the clay settles. In Materials the
      // camera itself moves in, so a second crop would cover the action.
      if(pin&&!chosen&&!focus&&!tracked){
        const size=building?1-ramp(lift ? .39 : .72,lift ? .50 : .995,t):ch>=4?0:1;
        pin.radius*=size;
        if(size<.17)pin.opacity=0;
      }
      if(pin&&pin.opacity>.001&&detailPart&&closeUp){
        canvas.dataset.detail=detailPart.name;
        const paper=drawing?1:building&&!dynamic?1-ramp(.14,lift ? .455 : .79,t):0;
        lens.draw(scene,camera,closeUp.center,[w,h],pin.x,pin.y,pin.radius,detailPart.size*(tracked?1.42:.99),pin.opacity,paper,focus||!!tracked);
        const i=list.indexOf(detailPart);
        const caption=fabric?.pieces[i]?.name??story?.pieces[i]?.cue.name??detailPart.name;
        detailBorder(ctx,pin,chosen?"":caption,paper>.42);
      }else delete canvas.dataset.detail;
    }
    return {drawn,recordedPasses:batch?.times.length??0,passSeq:batch?.times[passIndex]??0,relief:!!press,layered:!!lift,lamp,enabled,shown,total:model?.items.length||0,label,detail,groups:ch===4&&model?.palette?model.palette.groups:emptyPalette,highlighted,drawerLeft:!!(model?.detail&&model.detail.center.x-center.x+.42*(model.detail.center.z-center.z)>=0),hasBounds:!diagram.isEmpty(),joints:bp?.joints?.length||0};
  }
  return {load,prepare,supportsLayers,prepareContours,prepareForm,prepareFinish,render,pick,clearSelection,
    beginReview,endReview,examine,
    setDetails(enabled:boolean){suppress=!enabled;dirty=true},
    motionSubject(index:number){return motionSubject(index)?.name},
    // WebKit may drop the first swapchain texture behind a covering layer.
    // Request a bounded redraw when revealing a stationary scene.
    refreshPresentation(){dirty=true},
    setFollowing(){dirty=true},
    takes(){return model?.perform.takes||[]},
    relight(angles?:LightAngles){
      previewLight=angles?{az:angles.az+cameraYaw()*degrees,elevation:angles.elevation}:undefined;
      dirty=true;
    },
    setFinish(group:number){focusFinish=group;closeFinish=colourDetail(group);dirty=true},
    resumeTrack,fit(){returnTrack=undefined;fit();manual=true},compare,dispose(){
    disposed=true;lifetime.abort();pending.clear();ro.disconnect();orbit.dispose();
    const finish=()=>{
      for(const m of models.values()) release(m);
      motionFootprint?.dispose();lens.dispose();brush.dispose();models.clear();env?.dispose();key.shadow.dispose();floor.geometry.dispose();
      [grounding.material,floor.material,clay,navy,ink,ghost].forEach(mat=>mat.dispose());r.dispose();
    };
    if(compiling)void compiling.then(finish);else finish();
  }};
}
