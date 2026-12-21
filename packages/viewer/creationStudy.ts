import { Box3, Vector3, type Mesh, type Camera } from "three";
import type { contours } from "./creationContours.ts";
import { ramp } from "./creationMotion.ts";

type Part = {mesh:Mesh; mask?:unknown; outline?:ReturnType<typeof contours>};
export type Study = {plan:Float32Array; front:Float32Array};

// The small drawings are parallel projections of the same edges as the
// working view. No camera captures, concept geometry or orthographic proxy.
export function projectStudy(parts: Part[], box: Box3):Study|undefined{
  if (!parts.length || box.isEmpty() || parts.length>160) return;
  let count=0;
  for (const {mesh,mask,outline} of parts){
    if (mask || !outline || "isSkinnedMesh" in mesh || mesh.morphTargetInfluences?.length ||
        "isInstancedMesh" in mesh) return;
    count+=mesh.geometry.getAttribute("position").count;
    if(count>135000)return;
  }
  const scale=box.getSize(new Vector3()), mid=box.getCenter(new Vector3());
  const span=Math.max(scale.x,scale.y,scale.z);
  if(span<=0)return;
  function side(plan:boolean){
    const strokes:number[]=[], point=new Vector3();
    const eye=mid.clone();
    eye[plan?"y":"z"]+=span*1e6;
    for(const {mesh,outline} of parts){
      outline!.update(eye.clone().applyMatrix4(mesh.matrixWorld.clone().invert()));
      const geo=outline!.geometry, edges=geo.getIndex()!, pos=geo.getAttribute("position");
      const n=Math.min(edges.count,geo.drawRange.count);
      for(let j=0;j+1<n;j+=2){
        point.fromBufferAttribute(pos,edges.getX(j)).applyMatrix4(mesh.matrixWorld).sub(mid).divideScalar(span);
        const x=point.x, y=plan?point.z:-point.y;
        point.fromBufferAttribute(pos,edges.getX(j+1)).applyMatrix4(mesh.matrixWorld).sub(mid).divideScalar(span);
        const u=point.x,v=plan?point.z:-point.y;
        if((x-u)**2+(y-v)**2>1e-5)strokes.push(x,y,u,v);
        if(strokes.length>32000)return;
      }
    }
    if(strokes.length)return new Float32Array(strokes);
  }
  const plan=side(true),front=side(false);
  if(plan && front)return {plan,front};
}

export function drawStudy(ctx:CanvasRenderingContext2D,study:Study,camera:Camera,box:Box3,
                          width:number,height:number,side:number,t:number,alpha:number){
  if(width<960||height<464||t<=.12||alpha<=0)return;
  let gap=width;
  const v=new Vector3();
  for(let j=0;j<8;j++){
    v.set(j&1?box.max.x:box.min.x,j&2?box.max.y:box.min.y,j&4?box.max.z:box.min.z).project(camera);
    gap=Math.min(gap,width*.5*(1-side*v.x));
  }
  const size=Math.min(175,width*.157,height*.268,gap-90);
  if(size<85)return;
  const x=side===1?width-size*.5-48:size*.5+48;
  ctx.save();ctx.translate(x,height*.495);
  ctx.lineWidth=1;ctx.font="500 10px ui-monospace,monospace";ctx.textAlign="center";
  for(const plan of [true,false]){
    const draw=plan?study.plan:study.front;
    const travel=ramp(plan?.22:.36,plan?.68:.88,t);
    if(!travel)continue;
    ctx.save();ctx.translate(0,(plan?-1:1)*(size*.5+28));
    const a=alpha*ramp(0,.08,travel);
    const r=size*.5+5;
    ctx.strokeStyle="#98d9fe";
    ctx.globalAlpha=a*.45;ctx.beginPath();
    for(const sx of [-1,1])for(const sy of [-1,1]){
      ctx.moveTo(sx*r,sy*(r-5));ctx.lineTo(sx*r,sy*r);ctx.lineTo(sx*(r-5),sy*r);
    }
    ctx.stroke();ctx.globalAlpha=a*.22;
    ctx.setLineDash([7,4,1,4]);
    ctx.beginPath();ctx.moveTo(0,-r);ctx.lineTo(0,r);ctx.moveTo(-r,0);ctx.lineTo(r,0);ctx.stroke();ctx.setLineDash([]);
    ctx.strokeStyle="#c7efff";
    ctx.globalAlpha=a*.76;ctx.lineWidth=.85;
    ctx.beginPath();
    const last=Math.floor(draw.length/4*travel)*4;
    for(let j=0;j<last;j+=4){
      ctx.moveTo(draw[j]*size,draw[j+1]*size);ctx.lineTo(draw[j+2]*size,draw[j+3]*size);
    }
    ctx.stroke();
    ctx.fillStyle="#a7dcff";ctx.globalAlpha=a;
    ctx.fillText(plan?"PLAN":"FRONT",0,r+15);
    ctx.restore();
  }
  ctx.restore();
}
