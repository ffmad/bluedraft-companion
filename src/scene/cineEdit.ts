// Screen-plane motion uses the same rolled, Z-up camera as Stage. Edits change
// the selected track only. Whole-shot edits offset keys without flattening motion.
export type Value = number | number[];
export type Key = { t: number; v: Value; ease: "linear" | "step" | "catmull" | "smooth" };
export type Tracks = Record<string, Key[]>;
export type Shot = {
  token:string; workspaceId:string; shotId:string; title:string; frames:number; fps:number;
  size:[number,number]; actors:string[]; tracks:Tracks; external:boolean; engine:string; direct:boolean; lockFocus:boolean; subjectId:string;
};
export type Hint = { label:string; patch:{ focus?:number; fstop?:number; evDelta?:number; panX?:number; panY?:number } };
export type Preview = {
  image:string; width:number; height:number; frame:number; seq:number; engine:string; spp:number;
  backend:string; focus?:number; mounts?:number; depth:string|null;
  advice?:{score?:number; findings?:{message:string;code:string;severity:string}[]; suggestions?:Hint[]};
};
export function sample(track:Key[],time:number):Value {
  if(time<=track[0].t)return track[0].v;
  const end=track.length-1;
  if(time>=track[end].t)return track[end].v;
  const i=track.findIndex(k=>k.t>=time)-1;
  const a=track[i],b=track[i+1],span=b.t-a.t;
  if(span<=1e-9)return b.v;
  if(a.ease==="step")return a.v;
  let u=(time-a.t)/span;
  if(a.ease==="smooth")u=u*u*(3-2*u);
  const mix=(j:number)=>{
    const read=(idx:number)=>{
      const x=track[Math.max(0,Math.min(end,idx))].v;
      return typeof x==="number"?x:x[j];
    };
    const p=read(i),q=read(i+1);
    if(a.ease!=="catmull")return p+(q-p)*u;
    const l=read(i-1),r=read(i+2);
    return (2*p+(-l+q)*u+(2*l-5*p+4*q-r)*u*u+(-l+3*p-3*q+r)*u*u*u)/2;
  };
  return typeof a.v==="number" ? mix(0) : a.v.map((_,j)=>mix(j));
}

const limits:Record<string,[number,number]>={
  "camera.fov":[2,150],"camera.fstop":[0,64],"camera.focus":[.05,1e5],"camera.roll":[-720,720],
  "sun.power":[0,1e6],"sun.temp":[1000,25000],"ev":[-12,12],
};
export function edit(track:Key[],key:string,time:number,target:Value,animate:boolean):Key[] {
  const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,v));
  const scale=key.endsWith(".scale");
  const bound=(v:number)=>clamp(v,...(limits[key]??[-1e6,1e6] as [number,number]));
  const now=sample(track,time);
  function value(v:Value,relative:boolean):Value {
    if(typeof target==="number")return bound(target+(relative?(v as number)-(now as number):0));
    return target.map((x,i)=>{
      const n=(now as number[])[i],base=(v as number[])[i];
      if(scale)return clamp(relative && n!==0 ? base*x/n : x,1e-4,1e5);
      const next=x+(relative ? base-n : 0);
      return key==='camera.shift'?clamp(next,-1,1):next;
    });
  }
  if(!animate)return track.map(k=>({...k,v:value(k.v,true)}));
  const next=track.slice(),v=value(now,false);
  const i=track.findIndex(k=>Math.abs(k.t-time)<1e-6);
  if(i>=0)next[i]={...track[i],v};
  else next.push({t:time,v,ease:"smooth"});
  return next.sort((a,b)=>a.t-b.t);
}

export function axes(eye:number[],aim:number[],roll:number) {
  const norm=(v:number[])=>v.map(c=>c/(Math.hypot(...v)||1));
  const cross=([a,b,c]:number[],[d,e,f]:number[])=>[b*f-c*e,c*d-a*f,a*e-b*d];
  const forward=norm(aim.map((x,i)=>x-eye[i]));
  const horizontal=cross(forward,[0,0,1]);
  const x=Math.hypot(...horizontal)<1e-6?[1,0,0]:norm(horizontal);
  const y=norm(cross(x,forward)),r=roll*Math.PI/180;
  return {
    right:x.map((v,i)=>v*Math.cos(r)+y[i]*Math.sin(r)),
    up:y.map((v,i)=>v*Math.cos(r)-x[i]*Math.sin(r)),
  };
}

export function shiftInFrame(
  eye:number[],aim:number[],roll:number,fov:number,aspect:number,depth:number,dx:number,dy:number,
) {
  const {right,up}=axes(eye,aim,roll);
  const size=2*Math.tan(fov*Math.PI/360)*depth;
  return right.map((x,i)=>size*(x*aspect*dx-up[i]*dy));
}

export async function unpackDepth(encoded:string):Promise<Float32Array>{
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Float32Array(await new Response(stream).arrayBuffer());
}

export async function cineRequest<T>(action:string,payload:Record<string,unknown>={},signal?:AbortSignal):Promise<T> {
  const r=await fetch("/api/cine",{
    method:"POST",signal,keepalive:action==="close",
    headers:{"Content-Type":"application/json","X-Bluedraft-Build":"1"},
    body:JSON.stringify({action,...payload}),
  });
  const data=await r.json();
  if(!r.ok) throw Error(data.error||"Could not reach Bluedraft.");
  return data;
}
