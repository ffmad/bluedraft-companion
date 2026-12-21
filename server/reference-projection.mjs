// Reference comparison is a local, scale-free silhouette measurement.
// Accept isolated alpha or clean studio backdrops only. A busy background,
// incomplete contour or disjoint object is a reason to abstain.
import {readRefImage} from "./agent-inputs.mjs";
import {createHash} from "node:crypto";
import {projectReference,N} from "./studio-vision-render.mjs";

const count=N*N,margin=10;
function maskBounds(mask,w,h){
  let x0=w,x1=-1,y0=h,y1=-1,n=0;
  for(let i=0;i<mask.length;i++)if(mask[i]){
    const x=i%w,y=Math.floor(i/w);
    x0=Math.min(x,x0);x1=Math.max(x,x1);
    y0=Math.min(y,y0);y1=Math.max(y,y1);n++;
  }
  return {x0,y0,x1,y1,n};
}
function coherent(mask,w,n){
  const copy=mask.slice(),queue=new Int32Array(mask.length);
  let large=0;
  for(let i=0;i<copy.length;i++)if(copy[i]){
    let end=1;
    queue[0]=i;copy[i]=0;
    for(let k=0;k<end;k++)for(const offset of [-1,1,w,-w]){
      const j=queue[k]+offset;
      if(copy[j]){queue[end++]=j;copy[j]=0}
    }
    large=Math.max(large,end);
  }
  return large>=.96*n;
}
function outline(mask){
  const out=[];
  for(let i=N;i<count-N;i++)if(mask[i]&&(!mask[i-1]||!mask[i+1]||!mask[i-N]||!mask[i+N]))out.push(i);
  return out;
}
function distance(edges){
  const d=new Float32Array(count).fill(2*N);
  for(const i of edges)d[i]=0;
  for(const step of [1,-1])for(let i=step>0?N+1:count-N-2;i>=N+1&&i<count-N-1;i+=step){
    const j=i-N*step;
    d[i]=Math.min(d[i],1+d[j],1+d[i-step],1.414+d[j+1],1.414+d[j-1]);
  }
  return d;
}
export async function referenceTarget(work,row){
  const {default:sharp}=await import("sharp");
  const {data:bytes}=readRefImage(work,row.file);
  if(createHash("sha256").update(bytes).digest("hex")!==row.file_hash)throw Error("Reference changed. Reopen the review.");
  const {data,info:{width:w,height:h}}=await sharp(bytes,{limitInputPixels:24000000})
    .rotate().resize(600,600,{fit:"inside",withoutEnlargement:true}).toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
  if(Math.min(w,h)<64)return;
  const border=[];
  for(let i=0;i<w*h;i++)if(i%w<3||i%w>=w-3||i<3*w||i>=w*(h-3))border.push(i*4);
  const mean=[0,1,2,3].map(k=>border.reduce((v,i)=>v+data[i+k],0)/border.length);
  const alpha=mean[3]<5;
  const contrast=i=>Math.max(...[0,1,2].map(k=>Math.abs(data[i+k]-mean[k])));
  if(!alpha&&(mean[3]<250||border.some(i=>contrast(i)>14)))return;
  const mask=new Uint8Array(w*h);
  let unstable=0;
  for(let i=0;i<mask.length;i++){
    const value=alpha?data[i*4+3]:contrast(i*4);
    const threshold=alpha?128:32;
    if(value>threshold*.6&&value<threshold*1.4)unstable++;
    mask[i]=+(value>=threshold);
  }
  const {x0,x1,y0,y1,n}=maskBounds(mask,w,h);
  if(n<.04*w*h||n>.85*w*h||x0<3||y0<3||x1>w-4||y1>h-4||unstable>.1*n||!coherent(mask,w,n))return;
  const ratio=Math.max(x1-x0+1,y1-y0+1)/(N-2*margin);
  const normalized=new Uint8Array(count),rgb=Buffer.alloc(count*3,247);
  for(let i=0;i<count;i++){
    const x=Math.round((x1+x0)/2+(i%N-(N-1)/2)*ratio);
    const y=Math.round((y1+y0)/2+(Math.floor(i/N)-(N-1)/2)*ratio);
    if(x<0||x>=w||y<0||y>=h)continue;
    const j=y*w+x;
    if(mask[j]){normalized[i]=1;rgb.set(data.subarray(j*4,j*4+3),3*i)}
  }
  const edges=outline(normalized);
  return {mask:normalized,rgb,edges,d:distance(edges),row,method:alpha?"alpha":"uniform_backdrop"};
}

function score(target,mask,angles){
  const edges=outline(mask),d=distance(edges);
  if(!edges.length)throw Error("No visible reference contour");
  const loss=(e,field)=>e.reduce((sum,i)=>sum+Math.min(12,field[i]),0)/e.length;
  let common=0,union=0;
  for(let i=0;i<count;i++){common+=target.mask[i]&mask[i];union+=target.mask[i]|mask[i]}
  const iou=common/union;
  return {mask,angles,edges,iou,error:(loss(edges,target.d)+loss(target.edges,d))/2+5*(1-iou)};
}
// Signed distances retain the direction of a silhouette error. Estimate
// one free dimension at a time after fitting away camera pose, using only
// the fitting image. The estimate must still win after a native rebuild.
export function estimateStep(target,base,minus,plus,radius){
  const field=shot=>{
    const d=distance(shot.edges);
    return d.map((x,i)=>(shot.mask[i]?-1:1)*(x+.5));
  };
  const a=field(minus),b=field(plus),x=field(base);
  let xx=0,xy=0,yy=0,l=0,r=0,lr=0,n=0;
  for(let i=0;i<count;i++){
    if(Math.abs(x[i])>6||target.d[i]>12)continue;
    const outward=b[i]-x[i],inward=x[i]-a[i];
    const derivative=(outward+inward)/(2*radius);
    const residual=(target.mask[i]?-1:1)*(target.d[i]+.5)-x[i];
    const w=1/Math.max(1,Math.abs(residual)/5);
    l+=w*inward*inward;r+=w*outward*outward;lr+=w*inward*outward;
    xx+=w*derivative*derivative;xy+=w*derivative*residual;yy+=w*residual*residual;
    n++;
  }
  if(!n||!xx||!l||!r||lr<=0||!yy)return;
  const response=Math.sqrt(xx/n)*radius;
  if(response<.25)return;
  return {delta:Math.max(-radius,Math.min(radius,xy/xx)),support:n,
    rms_response:response,agreement:lr/Math.sqrt(l*r),correlation:xy/Math.sqrt(xx*yy)};
}
const nominal={front:[0,0],back:[180,0],side:[90,0],top:[0,90],bottom:[0,-90],oblique:[35,18],unknown:[0,0]};
export function fitView(scene,target,search=true){
  const [yaw,pitch]=nominal[target.row.view]||nominal.unknown;
  let best;
  const check=(y,p)=>{
    const shot=score(target,projectReference(scene,y,p,margin),[y,p]);
    if(!best||shot.error<best.error)best=shot;
  };
  check(yaw,pitch);
  const baseline=best;
  if(search){
    // Fixed search, including the unchanged camera. Same budget per trial.
    for(const step of [8,3,1]){
      const [y,p]=best.angles;
      for(const u of [-step,0,step])for(const v of [-step,0,step])if(u||v)check(y+u,p+v);
    }
  }
  return {baseline,best};
}
export async function overlay(target,shot){
  const {default:sharp}=await import("sharp");
  const rgb=Buffer.from(target.rgb);
  for(const i of shot.edges)rgb.set([28,77,250],i*3);
  for(const i of target.edges)if(shot.mask[i]===0)rgb.set([230,61,29],i*3);
  const png=await sharp(rgb,{raw:{width:N,height:N,channels:3}}).png().toBuffer();
  return "data:image/png;base64,"+png.toString("base64");
}
