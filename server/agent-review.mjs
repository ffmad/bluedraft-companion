import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {neutralize} from "./clay-review.mjs";
import {roomLight,roomViews} from "./interior-review.mjs";
import {printPlan} from "./studio-prints.mjs";
import {localFile} from "./agent-source.mjs";

const valid=p=>p&&typeof p.id==="string"&&[p.size,p.pos].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite))&&Math.max(...p.size)>0;
export function detailViews(bp,requested=[],decals=[],limit=3){
  const scale={mm:.001,cm:.01,m:1}[bp.units];
  if(!scale||!Array.isArray(bp.parts))return [];
  const parts=bp.parts.filter(valid),out=[];
  const span=p=>Math.max(...p.size)*scale;
  function add(p,v={}){
    if(!p||out.length>=limit||out.some(d=>d.id===p.id))return;
    const size=span(p);
    if(size<.00001||size>1e4)return;
    const [x,h,z]=p.pos.map(n=>n*scale);
    const target=[x,-z,h];
    const el=Number.isFinite(v.el)?Math.max(-80,Math.min(v.el,86)):p.size[1]<Math.max(...p.size)*.24?62:22;
    const az=Number.isFinite(v.az)?v.az:0;
    const rad=Math.PI/180, a=az*rad,b=el*rad;
    const dist=size*(Number.isFinite(v.zoom)?Math.max(.35,Math.min(3,v.zoom)):1)*1.9;
    const eye=[x+dist*Math.sin(a)*Math.cos(b),-z-dist*Math.cos(a)*Math.cos(b),h+dist*Math.sin(b)];
    if([...target,...eye].every(q=>Number.isFinite(q)&&Math.abs(q)<1e5))out.push({id:p.id,target,eye});
  }
  for(const v of (Array.isArray(requested)?requested:[]).slice(0,limit))add(parts.find(p=>p.id===(v?.part||v)),v||{});
  for(const d of Array.isArray(decals)?decals.slice(0,8):[])add(parts.find(p=>p.id===d?.target_part));
  const ranked=parts.sort((a,b)=>span(b)-span(a));
  for(const i of [0,Math.floor(parts.length/2),Math.floor(parts.length*.75)])add(ranked[i]);
  return out;
}

// Separate images preserve the original references and the survey sheet.
// The provider can choose a part and viewing angle but never a render script.
export async function inspectDetails(job,phase,file,hash,invoke,signal){
  if(!job.model.images)return [];
  const {scope,photos,pins}=job.request;
  // The overview alone hides small, articulated and pin-targeted details.
  const root=job.work;
  const read=(name)=>{const f=localFile(root,name);return fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):{}};
  const bp=read("blueprint.json");
  const focus=[...(pins||[]).map(pin=>pin?.part),...(Array.isArray(job.focus)?job.focus:[])];
  const prints=printPlan(read("bake_config.json"),bp).map(v=>({target_part:v.part}));
  const entities=job.brainPlan?.entities||[];
  const observed=entities.filter(e=>e.surface_marks?.length||e.surfaces?.preserve_print||e.surfaces?.preserve_wear||
    Number.isFinite(e.surfaces?.roughness)||Number.isFinite(e.surfaces?.metalness)).map(e=>e.part_id);
  const held=job.correctionBaseline?.detailCameras||[];
  if(!held.length&&!observed.length&&!prints.length&&!photos?.length&&!focus.length&&scope?.detail!=="hero"&&scope?.motion!=="movable")return [];
  // Only the provider attachments are bounded here. Independent visibility
  // and surface sampling for every part lives in studio-vision-render.
  const priority=[...held.map(v=>v.id),...observed,...prints.map(v=>v.target_part),...focus].filter(Boolean);
  const planned=detailViews(bp,priority.map(id=>focus.find(v=>v?.part===id)||id),prints,Math.min(6,Math.max(3,priority.length)));
  const inside=roomViews(bp,scope).length>0;
  const views=inside?roomViews(bp,scope,planned):planned;
  // Retain the original world-space pose on trials. Recentring a crop on
  // every edit would hide drift and invalidate the before/after comparison.
  for(const v of views){
    const lock=held.find(c=>c.id===v.id&&[c.eye,c.target].every(a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite)));
    if(lock)Object.assign(v,{eye:lock.eye,target:lock.target});
  }
  const result=[];
  if(!views.length)return result;
  const model=path.join(root,".studio-detail.glb");
  // The overview is normalized to a studio floor. Close-up targets remain
  // in blueprint metres, so neutralize the original in that same space.
  if(phase==="clay")await neutralize(fs.readFileSync(localFile(root,file)),model,{preserveWorld:true});
  else fs.copyFileSync(localFile(root,file),model);
  try{
    for(const {id,target,eye} of views){
      signal.throwIfAborted();
      const rel="refs/agent-detail-"+phase+"-"+result.length+".png";
      if(job.request.photos.includes(rel))continue;
      const dst=localFile(root,rel),script="detail.jolt";
      const vec=xs=>"("+xs.map(v=>v.toFixed(9)).join(",")+")";
      const source='asset = import(".studio-detail.glb", as="asset")\n'+
        'rig = env("studio_soft", ev=0.1, rot=25)\n'+
        (inside?roomLight(eye,target):'  + area_light("key",size=(2.2,1.7),ev=3.35,temp=4900) | aim(asset, az=-37, el=50, dist=3.3)\n'+
        '  + area_light("rim",size=(1.4,2.0),ev=3.2,temp=6300) | aim(asset, az=138, el=36, dist=3.7)\n')+
        'camera(pos='+vec(eye)+', target='+vec(target)+', fov=39)\n'+
        'render(engine="pt", res=(600,600), spp=20, tone="agx_punchy", denoise="atrous")\n';
      fs.writeFileSync(localFile(root,script),source);
      if(fs.existsSync(dst))fs.unlinkSync(dst);
      try{
        await invoke("jolteon",["eval",script,"--no-strict","--backend","gpu","--out",rel]);
        const image=fs.readFileSync(dst);
        if(!image.length)throw Error("Missing view");
        const digest=createHash("sha256").update(image).digest("hex");
        job.audit.push({turn:job.turn,tool:"detail",phase,id,model:hash,image:digest,target,eye});
        result.push({id,rel,eye,target,image:digest});
      }catch{
        signal.throwIfAborted();
        job.audit.push({turn:job.turn,tool:"detail.unavailable",phase,id});
      }
    }
  }finally{fs.unlinkSync(model)}
  return result;
}
