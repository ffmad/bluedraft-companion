import * as T from "three";
import {MeshBasicNodeMaterial,QuadMesh,type WebGPURenderer} from "three/webgpu";
import {mix as lerp,screenUV,smoothstep,texture,uniform,vec2,vec3,vec4} from "three/tsl";
import {ramp} from "./creationMotion.ts";

import type {Feature} from "./creationDetail";
const v=new T.Vector3();

// Live second camera in the same render pass chain. Re-use the mesh, its
// actual coat/lighting and frame data, not a magnified screenshot.
export function detailLens(renderer:WebGPURenderer){
  let target:T.RenderTarget|undefined,quad:QuadMesh|undefined;
  const center=uniform(new T.Vector2());
  const scale=uniform(new T.Vector2());
  const strength=uniform(0),paper=uniform(0);
  const lens=new T.PerspectiveCamera();
  const material=new MeshBasicNodeMaterial({transparent:true,depthWrite:false,depthTest:false});
  function prepare(){
    if(target)return;
    target=new T.RenderTarget(432,432,{type:T.HalfFloatType,samples:4});
    const tc=screenUV.sub(center).mul(scale).add(.5);
    const d=tc.sub(vec2(.5,.5)).length();
    const tex=texture(target.texture,tc);
    const base=lerp(vec3(.70,.78,.88),vec3(.005,.035,.115),paper);
    const rgba=vec4(tex.rgb.add(base.mul(tex.a.oneMinus())),strength.mul(smoothstep(.491,.499,d).oneMinus()));
    material.fragmentNode=rgba;
    quad=new QuadMesh(material);
  }
  function draw(scene:T.Scene,camera:T.PerspectiveCamera,pt:T.Vector3,viewport:[number,number],x:number,y:number,rad:number,diameter:number,opacity:number,blue:number,aligned=false){
    if(opacity<=.001||diameter<=0)return;
    prepare();
    const [w,h]=viewport;
    center.value.set(x/w,y/h);
    scale.value.set(.5*w/rad,.5*h/rad);
    strength.value=opacity;
    paper.value=blue;
    lens.copy(camera);
    lens.aspect=1;
    const dir=v.subVectors(camera.position,pt);
    const dist=dir.length();
    dir.normalize();
    // The linework was solved for the main eye. Crop from that eye
    // until clay has fully replaced the outlines, then tilt to catch a
    // different reflection on the material pass.
    if(!aligned)dir.y+=.42*ramp(.85,1,1-blue);
    lens.position.copy(pt).addScaledVector(dir.normalize(),dist);
    lens.lookAt(pt);
    lens.fov=360/Math.PI*Math.atan(.5*diameter/dist);
    lens.updateProjectionMatrix();
    const old=renderer.getRenderTarget(), auto=renderer.autoClear;
    try{
      renderer.setRenderTarget(target!);
      renderer.render(scene,lens);
      renderer.setRenderTarget(old);
      renderer.autoClear=false;
      quad!.render(renderer);
    }finally{
      renderer.autoClear=auto;
      renderer.setRenderTarget(old);
    }
  }
  function dispose(){target?.dispose();material.dispose()}
  return {draw,dispose};
}

export function detailPosition(w:number,h:number,feature:Feature,camera:T.Camera,box:T.Box3,chapter:number,t:number,selected:boolean,forceSide?:number){
  const compact=selected&&forceSide!=null&&h>=150&&h<315&&w>=600;
  if(h<315&&!compact||w<740&&!selected||chapter<2)return;
  const p=feature.center.clone().project(camera);
  const anchorX=(1+p.x)*w/2,anchorY=(1-p.y)*h/2;
  if(Math.abs(p.x)>.98||Math.abs(p.y)>.97||Math.abs(p.z)>1)return;
  const radius=Math.min(123,Math.max(w<500?44:52,w*.087),h*(compact?.30:.163));
  const relative=v.subVectors(feature.center,box.getCenter(new T.Vector3()));
  // A dolly across the center line must not throw the inset across the frame.
  const side=forceSide??(relative.x+.42*relative.z<0?-1:1);
  let left=w,right=0;
  for(let i=0;i<8;i++){
    v.set(i&1?box.max.x:box.min.x,i&2?box.max.y:box.min.y,i&4?box.max.z:box.min.z).project(camera);
    const x=(1+v.x)*w/2;
    left=Math.min(left,x);
    right=Math.max(right,x);
  }
  const room=side<0?left:w-right;
  const x=side<0?radius+w*.04:w-radius-w*.04;
  const y=Math.max(radius+9,h*(compact?.435:selected&&w<740?.125:.47));
  const fade=selected?1:chapter===2?ramp(.55,.79,t):chapter===6?1-ramp(.16,.78,t):1;
  const clearance=selected?1:ramp(-.15,.14,(room-radius*2-w*.04)/radius);
  const opacity=fade*clearance;
  if(opacity<=.001)return;
  return {x,y,anchorX,anchorY,radius,opacity,side};
}

export function detailBorder(ctx:CanvasRenderingContext2D,d:NonNullable<ReturnType<typeof detailPosition>>,name:string,blue:boolean){
  const {anchorX,anchorY,x,y,radius,opacity,side}=d;
  const r=radius-1;
  const color=blue?"#a0e8ff":"#376590";
  const ink=blue?"#edfaff":"#163755";
  ctx.save();ctx.translate(x,y);
  ctx.strokeStyle=color;ctx.lineWidth=1;
  ctx.globalAlpha=opacity*.72;
  ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.stroke();
  ctx.globalAlpha=opacity*.43;
  ctx.beginPath();ctx.arc(0,0,r+5,0,Math.PI*2);ctx.stroke();
  ctx.globalAlpha=opacity;
  ctx.beginPath();
  for(let k=0;k<4;k++){ctx.moveTo(0,r+2);ctx.lineTo(0,r+10);ctx.rotate(Math.PI/2)}
  ctx.stroke();
  const dx=anchorX-x,dy=anchorY-y;
  if(Math.abs(dx)>r+38){
    ctx.globalAlpha=.65*opacity;
    const elbow=dx+side*Math.min(Math.abs(dx)*.28,Math.abs(dy));
    ctx.beginPath();ctx.moveTo(-side*(r+12),0);ctx.lineTo(elbow,0);ctx.lineTo(dx,dy);ctx.stroke();
    ctx.fillStyle=color;
    ctx.beginPath();ctx.arc(dx,dy,3,0,Math.PI*2);ctx.fill();
    ctx.beginPath();ctx.arc(dx,dy,6,0,Math.PI*2);ctx.stroke();
  }
  ctx.globalAlpha=opacity;
  ctx.fillStyle=ink;
  ctx.font="600 13px -apple-system, sans-serif";ctx.textAlign="center";
  let caption=name;
  while(caption.length>3&&ctx.measureText(caption).width>2*r-7)caption=caption.slice(0,-1);
  const label=caption+(caption===name?"":"…");
  ctx.lineWidth=3;ctx.lineJoin="round";ctx.strokeStyle=blue?"#103367ee":"#f4f9ffee";
  ctx.strokeText(label,0,r+29);
  ctx.fillText(label,0,r+29);
  ctx.restore();
}
