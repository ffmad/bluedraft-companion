import {Box3,Color,SRGBColorSpace,Vector3} from "three";
import type {Mesh,Material,MeshStandardMaterial,Group} from "three";
import {sweep,ramp,sat} from "./creationMotion.ts";

type Part={mesh:Mesh;original:Material|Material[];bounds:Box3};
const stages=[
  ["panel",1.6,"Cutting the fabric panels","Laying the fabric"],
  ["trim",1.0,"Fitting the trim","Finishing the trim"],
  ["seam",.9,"Drawing the seams","Topstitching"],
  ["strap",1.35,"Attaching the straps","Weaving the straps"],
  ["zip",1.2,"Setting the zipper","Finishing the zipper"],
  ["hardware",.75,"Fitting the hardware","Polishing the hardware"],
  ["print",1.55,"Tracing the print","Applying the print"],
] as const;
type Stage=typeof stages[number][0];
const words=(s:string)=>s.replace(/([a-z])([A-Z])/g,"$1 $2").toLowerCase().replace(/[^a-z0-9]+/g," ");
const hasCarry=/\b(carry|straps?|handles?|shoulder|webbing)\b/;
const closure=/\b(zip|zipper|zips|teeth|slider)\b/;
const textile=/\b(fabric|textile|canvas|cloth|denim|nylon|webbing|leather)\b/;

function identify(part:Part){
  const {mesh,original}=part;
  const group=words([mesh.parent?.name,mesh.name].join(" "));
  const material=words(Array.isArray(original)?"":original.name);
  const tags=group+" "+material;
  return {part,tags,group};
}
function classify({group,tags}:ReturnType<typeof identify>,zipped:boolean):Stage{
  if(closure.test(tags)||zipped&&/\b(gun|pull)\b/.test(tags)&&!hasCarry.test(group))return "zip";
  if(hasCarry.test(group)||hasCarry.test(tags))return "strap";
  if(/\b(ring|alloy|buckle|clasp|metal|rivet|hardware)\b/.test(tags))return "hardware";
  if(/\b(piping|seam|thread|stitch)\b/.test(tags))return "seam";
  if(/\b(trim|pocket|lining|net|patch)\b/.test(tags))return "trim";
  return "panel";
}

// Estimate undyed stock from the border. A print slot may contain plain cloth.
// The small sample only locates the art. Drawing uses the real full-size UV map.
export function printArea(data:Uint8ClampedArray,n:number){
  const border:number[][]=[[],[],[]];
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    if(y&&x&&x<n-1&&y<n-1)continue;
    for(let c=0;c<3;c++)border[c].push(data[(y*n+x)*4+c]);
  }
  const rgb=border.map(a=>a.sort((x,y)=>x-y)[a.length>>1]);
  let count=0,x0=n,x1=0,y0=n,y1=0;
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const i=(y*n+x)*4;
    if(data[i+3]<128||Math.max(Math.abs(data[i]-rgb[0]),Math.abs(data[i+1]-rgb[1]),Math.abs(data[i+2]-rgb[2]))<46)continue;
    count++;x0=Math.min(x0,x);x1=Math.max(x1,x+1);y0=Math.min(y0,y);y1=Math.max(y1,y+1);
  }
  if(count<n*n*.003)return;
  return {ground:new Color().setRGB(rgb[0]/255,rgb[1]/255,rgb[2]/255,SRGBColorSpace),
    left:x0/n,right:x1/n,top:y0/n,bottom:y1/n};
}

function artwork({part,tags}:ReturnType<typeof identify>){
  if(!/\b(print|printed|graphic|artwork)\b/.test(tags)||Array.isArray(part.original))return;
  const src=part.original as MeshStandardMaterial,map=src.map;
  const {uv,position}=part.mesh.geometry.attributes;
  if(!src.isMeshStandardMaterial||"isNodeMaterial" in src||!map?.image||!uv||src.alphaTest||src.transparent||map.channel!==0||
     map.rotation||map.offset.lengthSq()||map.repeat.x!==1||map.repeat.y!==1)return;
  try{
    const n=128,c=document.createElement("canvas");
    c.width=c.height=n;
    const ctx=c.getContext("2d",{willReadFrequently:true});
    if(!ctx)return;
    ctx.drawImage(map.image as CanvasImageSource,0,0,n,n);
    const area=printArea(ctx.getImageData(0,0,n,n).data,n);
    if(!area)return;
    const box=new Box3(),v=new Vector3();
    for(let i=0;i<uv.count;i++){
      const x=uv.getX(i),y=map.flipY?1-uv.getY(i):uv.getY(i);
      if(x>=area.left-.02&&x<=area.right+.02&&y>=area.top-.02&&y<=area.bottom+.02)
        box.expandByPoint(v.fromBufferAttribute(position,i).applyMatrix4(part.mesh.matrixWorld));
    }
    if(box.isEmpty()||box.getSize(v).length()<.01*part.bounds.getSize(v).length())box.copy(part.bounds);
    return {src,ground:area.ground,box,section:sweep(box,box,true)};
  }catch{return} // Unreadable textures still get their original material pass.
}

export function fabricPattern(parts:Part[]){
  const items=parts.map(identify);
  if(!items.some(i=>textile.test(i.tags))||!items.some(i=>hasCarry.test(i.tags)))return;
  const zipped=items.some(i=>closure.test(i.tags));
  const pieces=items.map(i=>{
    const role=classify(i,zipped),b=i.part.bounds;
    const ink=role==="panel"?artwork(i):undefined;
    const strapName=/\b(alloy|metal|buckle)\b/.test(i.tags)?"Strap fittings":
      /\b(seam|thread)\b/.test(i.tags)?"Strap stitching":/\btrim\b/.test(i.tags)?"Strap trim":"Straps";
    const name=ink?"Printed fabric":role==="panel"?"Fabric":role==="strap"?strapName:
      role==="hardware"?"Hardware":role==="zip"?"Zipper":role==="seam"?"Stitching":
      /\bnet\b/.test(i.tags)?"Mesh":/\blining\b/.test(i.tags)?"Lining":"Trim";
    return {role,name,ink,section:sweep(b,b,role==="zip"||role==="hardware"),finish:sweep(b,b,true)};
  });
  const roles=new Set(pieces.map(p=>p.role));
  if(!roles.has("panel")||!roles.has("strap"))return;
  const print=pieces.find(p=>p.ink)?.ink;
  if(print)roles.add("print");
  const timeline=stages.filter(([key])=>roles.has(key));
  const length=timeline.reduce((sum,s)=>sum+s[1],0);
  let cursor=0;
  const spans=timeline.map(([key,duration,draft,coat])=>{
    const start=cursor;
    cursor+=duration/length;
    return {key,start,end:cursor,draft,coat};
  });
  function amount(role:Stage,t:number){
    const span=spans.find(s=>s.key===role);
    if(!span)return 0;
    const a=Math.max(0,span.start-.034),b=Math.min(1,span.end+.025);
    return sat((t-a)/(b-a));
  }
  function label(t:number,finish=false){
    const s=spans.find(s=>t<s.end)??spans[spans.length-1];
    return finish?s.coat:s.draft;
  }
  const clayEnd=spans.find(s=>s.key==="print")?.start;
  // The artwork is already on paper when clay starts, so spend the entire
  // clay chapter on making the physical pieces rather than replaying ink.
  return {pieces,amount,label,print,clayEnd:clayEnd===undefined?1:Math.min(1,clayEnd+.025)};
}
export type Pattern=NonNullable<ReturnType<typeof fabricPattern>>;
export function fabricPose(plan:Pattern,t:number){
  const ink=sat(t/.745);
  return {ink,turn:ramp(.62,.99,t),tilt:ramp(.72,.99,t),exposure:1,
    close:.38*ramp(.04,.39,t)*(1-ramp(.62,.97,t)),
    label:ink<1?plan.label(ink):"Shaping the bag"};
}

// The approved panel meshes and their outline passes share the same parent.
// Open their depth around the object centre, then restore even on a lost frame.
export function openFabric(root:Group,center:Vector3,t:number,draw:()=>void){
  const scale=.14+.86*ramp(.59,.96,t);
  if(scale===1||root.quaternion.w!==1||!root.matrixAutoUpdate)return draw();
  const z=root.position.z,depth=root.scale.z;
  try{
    root.position.z=center.z+(z-center.z)*scale;
    root.scale.z*=scale;
    root.updateMatrixWorld(true);
    draw();
  }finally{
    root.position.z=z;root.scale.z=depth;root.updateMatrixWorld(true);
  }
}
