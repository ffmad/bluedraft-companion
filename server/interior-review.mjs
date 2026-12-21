import fs from "node:fs";
import {localFile} from "./agent-source.mjs";

// Plan inside enclosed scenes in Jolteon's Z-up, metre space. The sampled
// boxes select viewpoints only. The original meshes determine visibility.
export function roomViews(bp,scope,details){
  if(scope?.photoTarget!=="scene"||scope.cutaway)return [];
  const scale={mm:.001,cm:.01,m:1}[bp.units];
  if(!scale)return [];
  const boxes=(bp.parts||[]).filter(p=>[p.pos,p.size].every(a=>a?.length===3&&a.every(Number.isFinite))).map(p=>{
    const c=[p.pos[0],-p.pos[2],p.pos[1]].map(n=>n*scale);
    const d=[p.size[0],p.size[2],p.size[1]].map(n=>n*scale/2);
    return {id:p.id,c,d};
  });
  const axes=[0,1,2];
  const walls=boxes.filter(({d:[x,y,z]})=>z>.8&&Math.max(x,y)>.8&&Math.min(x,y)<.35);
  const shell=boxes.find(b=>b.d.every(n=>n>.8)&&boxes.filter(t=>axes.every(i=>Math.abs(t.c[i]-b.c[i])<=b.d[i])).length>=3);
  const bounds=walls.length>=2?walls:shell?[shell]:[];
  if(!bounds.length)return [];
  const lo=axes.map(i=>Math.min(...bounds.map(b=>b.c[i]-b.d[i])));
  const hi=axes.map(i=>Math.max(...bounds.map(b=>b.c[i]+b.d[i])));
  const span=hi.map((v,i)=>v-lo[i]);
  if(span.some(d=>d<1.4||d>100))return [];
  const solids=boxes.filter(b=>b!==shell);
  const targets=solids.filter(b=>!walls.includes(b)&&Math.max(...b.d)<Math.max(...span)*.44);
  const free=eye=>axes.every(i=>eye[i]>lo[i]+.12&&eye[i]<hi[i]-.12)&&
    !solids.some(b=>axes.every(i=>Math.abs(eye[i]-b.c[i])<b.d[i]+.09));
  function clear(eye,t){
    return !solids.some(b=>{
      if(b===t)return false;
      let near=0,far=.97;
      for(const i of axes){
        const v=t.c[i]-eye[i],delta=b.c[i]-eye[i];
        if(Math.abs(v)<1e-8){if(Math.abs(delta)>b.d[i])return false;continue}
        near=Math.max(near,delta/v-b.d[i]/Math.abs(v));
        far=Math.min(far,delta/v+b.d[i]/Math.abs(v));
      }
      return near<far;
    });
  }
  const cameras=[];
  const grid=[.12,.27,.42,.58,.73,.88];
  for(const x of grid)for(const y of grid){
    const eye=[lo[0]+x*span[0],lo[1]+y*span[1],lo[2]+Math.min(1.58,.62*span[2])];
    if(!free(eye))continue;
    const visible=targets.filter(t=>clear(eye,t));
    if(details){
      for(const t of visible)cameras.push({eye,t});
      continue;
    }
    for(const target of targets.slice(0,80)){
      const angle=Math.atan2(target.c[1]-eye[1],target.c[0]-eye[0]);
      const seen=visible.filter(t=>{
        const [u,v,w]=t.c.map((n,i)=>n-eye[i]),forward=u*Math.cos(angle)+v*Math.sin(angle);
        return forward>.5&&Math.abs(w+.12*forward)<forward*.69&&Math.abs(v*Math.cos(angle)-u*Math.sin(angle))<forward*.73;
      });
      if(seen.length)cameras.push({eye,target:[eye[0]+Math.cos(angle),eye[1]+Math.sin(angle),eye[2]-.12],seen});
    }
  }
  if(details){
    return details.flatMap(v=>{
      const t=targets.find(t=>t.id===v.id);
      if(!t)return [];
      const distance=p=>Math.hypot(...p.map((x,i)=>x-t.c[i]));
      const ideal=distance(v.eye);
      const thin=t.d.indexOf(Math.min(...t.d));
      const options=cameras.filter(c=>c.t===t).map(c=>c.eye);
      if(free(v.eye)&&clear(v.eye,t))options.unshift(v.eye);
      function cost(p){
        const d=distance(p);
        const angle=Math.abs(p[thin]-t.c[thin])/d;
        return Math.abs(Math.log(d/ideal))+(1-angle)*2;
      }
      options.sort((a,b)=>cost(a)-cost(b));
      if(!options.length)return [];
      const best=options[0];
      const eye=best.map((n,i)=>t.c[i]+(n-t.c[i])*Math.min(1,ideal/distance(best)));
      return [{...v,eye:free(eye)?eye:best,target:t.c}];
    });
  }
  const covered=new Set(),out=[];
  while(cameras.length&&out.length<4){
    const score=c=>{
      const near=out.reduce((penalty,v)=>{
        const alignment=(v.target[0]-v.eye[0])*(c.target[0]-c.eye[0])+
          (v.target[1]-v.eye[1])*(c.target[1]-c.eye[1]);
        return Math.max(penalty,alignment);
      },0);
      return c.seen.reduce((n,b)=>n+(covered.has(b)?.24:1),0)*(1-.92*near**3);
    };
    for(const c of cameras)c.score=score(c);
    cameras.sort((a,b)=>b.score-a.score);
    const {eye,target,seen}=cameras[0];
    out.push({eye,target});
    seen.forEach(t=>covered.add(t));
    for(let i=cameras.length-1;i>=0;i--)if(cameras[i].eye===eye)cameras.splice(i,1);
  }
  // In tight spaces prefer multiple sight lines from a usable position.
  if(out.length&&out.length<4){
    for(const v of [...out])for(const turn of [1,-1,2]){
      if(out.length===4)break;
      const [x,y,z]=v.eye;
      const az=Math.atan2(v.target[1]-y,v.target[0]-x)+turn*Math.PI/2;
      out.push({eye:v.eye,target:[x+Math.cos(az),y+Math.sin(az),z-.12]});
    }
  }
  return out;
}
export function roomLight(eye,target,overview=false){
  const pos=eye.map((v,i)=>(i===2?v+.055:v).toFixed(8));
  const distance=Math.hypot(...eye.map((v,i)=>v-target[i]));
  const watts=overview?180:Math.max(1,Math.min(135,32*distance**2)).toFixed(3);
  return '  + point_light("interior",pos=('+pos.join(",")+'),power='+watts+',temp=6250,radius=0.045)\n';
}
export async function renderRoom(work,file,photo,views,invoke,signal){
  const {default:sharp}=await import("sharp");
  const images=[];
  const vec=v=>"("+v.map(x=>x.toFixed(8)).join(",")+")";
  if(!/^[a-zA-Z0-9_. ~-]+\.glb$/.test(file))throw Error("Invalid review model");
  const dst=localFile(work,"room-survey.png"),program=localFile(work,"room-survey.jolt");
  try{
    for(const {eye,target} of views){
      signal.throwIfAborted();
      const script='asset = import("'+file+'", as="asset")\n'+
        'rig = env("studio_soft", ev=0.7, rot=25)\n'+
        roomLight(eye,target,true)+
        'camera(pos='+vec(eye)+', target='+vec(target)+', fov=78)\n'+
        'render(engine="pt", res=(560,560), spp=64, tone="agx_punchy", denoise="atrous")\n';
      fs.writeFileSync(program,script);
      fs.rmSync(dst,{force:true});
      await invoke("jolteon",["eval","room-survey.jolt","--no-strict","--backend","gpu","--out","room-survey.png"]);
      const input=fs.readFileSync(dst);
      const stats=await sharp(input).greyscale().stats();
      if(stats.channels.every(c=>c.stdev<2))throw Error("Interior view lacks contrast. Check camera clearance and lighting. Preserve full walls.");
      images.push({input,left:images.length%2*560,top:Math.floor(images.length/2)*560});
    }
    await sharp({create:{width:1120,height:1120,channels:3,background:"#222"}}).composite(images).png().toFile(localFile(work,photo));
    return "Four interior views. Check enclosure, face orientation and detail visibility.";
  }finally{fs.rmSync(dst,{force:true});fs.rmSync(program,{force:true})}
}
